"""Fine-tunes the failure predictor on ONE project's own history (story FP3, #1037).

Input: the samples the shared core exported for the analysed project
(exportFailureSamples) and a job file the host writes beside them:

  {"schema": 1, "samples": "samples.jsonl", "folds": [6, 7, 8], "windows": 10,
   "windowSize": 100, "head": "<sha>"}

Steps, reported as JSON lines on stdout ({"event": "progress", ...}):

  1. back-test: fine-tune on the windows before the first fold, score the
     folds, measure (same metrics and folds as the product's back-test), and
     fit a Platt calibration of the logits on those folds
  2. final: fine-tune on every labelled window
  3. predict: score the present window (the last), calibrated

Output (schema 1, read by core/forecast/forecastLearned.ts):

  {"schema": 1, "model": {...}, "backtest": {...}, "files": [{"path", "pFix", "pChange"}]}

  python -m failure_prediction.project --job job.json --base <model folder> --out failure-predictions.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import sys
import time
from pathlib import Path

from .metrics import all_metrics
from .samples import F, SAMPLES_SCHEMA, read_jsonl, to_text

PREDICTIONS_SCHEMA = 1
TARGETS = ('fix', 'change')


def emit(event: str, **fields) -> None:
    sys.stdout.write(json.dumps({'event': event, **fields}) + '\n')
    sys.stdout.flush()


def naive_score(record: dict, target: str) -> float:
    """The product's naive baseline (forecastBuilder.baselineScore)."""
    raw = record['raw']
    if target == 'change':
        return raw[F['changesRecent']] + raw[F['changes3w']] / 1000
    return raw[F['fixes3w']] + raw[F['changes3w']] / 1000


def balanced(records: list[dict], cap: int, seed: int) -> list[dict]:
    """At most `cap` training records: fix positives first, then changed files, then the rest."""
    rng = random.Random(seed)
    fix = [r for r in records if r['yFix'] == 1]
    changed = [r for r in records if r['yFix'] == 0 and r['yChange'] == 1]
    rest = [r for r in records if r['yFix'] == 0 and r['yChange'] == 0]
    for group in (fix, changed, rest):
        rng.shuffle(group)
    take = fix[:cap // 3] + changed[:cap // 3]
    take += rest[:max(0, cap - len(take))]
    rng.shuffle(take)
    return take


def platt(logits: list[float], labels: list[int]):
    """1-D logistic calibration (a, b) of p = sigmoid(a * logit + b), by Newton steps."""
    a, b = 1.0, 0.0
    for _ in range(50):
        ga = gb = haa = hab = hbb = 0.0
        for z, y in zip(logits, labels):
            p = 1 / (1 + math.exp(-(a * z + b)))
            w = p * (1 - p) + 1e-9
            ga += (p - y) * z
            gb += p - y
            haa += w * z * z
            hab += w * z
            hbb += w
        haa += 1e-3
        hbb += 1e-3
        det = haa * hbb - hab * hab
        if abs(det) < 1e-12:
            break
        da = (hbb * ga - hab * gb) / det
        db = (haa * gb - hab * ga) / det
        a, b = a - da, b - db
        if abs(da) + abs(db) < 1e-7:
            break
    return a, b


MODELS = ('hybrid', 'lora')


class Learner:
    """The two fine-tuned models of the experiment behind one interface.

    hybrid (default): the LoRA encoder reads the text and the 20 process
    features go straight to the head; it ties the product's v2 in the pooled
    experiment (docs/forecast/failure-prediction.md). lora: text only, the
    first model of the experiment, kept for comparison.
    """

    def __init__(self, kind: str, base: Path, *, epochs: float, seed: int, threads: int | None):
        self.kind, self.base, self.epochs, self.seed, self.threads = kind, str(base), epochs, seed, threads
        self.model = self.tokenizer = None
        self.scale = None

    def _features(self, records):
        mean, spread = self.scale
        return [[(v - m) / s for v, m, s in zip(r['x'], mean, spread)] for r in records]

    def fit(self, lm, records, log) -> dict:
        texts = [to_text(r) for r in records]
        labels = [[float(r['yFix']), float(r['yChange'])] for r in records]
        if self.kind == 'lora':
            self.model, self.tokenizer, stats = lm.fine_tune(self.base, texts, labels, epochs=self.epochs, seed=self.seed,
                                                             threads=self.threads, log_every=5, log=log)
            return stats
        columns = list(zip(*[r['x'] for r in records]))
        self.scale = ([sum(c) / len(c) for c in columns], [_spread(c) for c in columns])
        self.model, self.tokenizer, stats = lm.fine_tune_hybrid(self.base, texts, self._features(records), labels, epochs=self.epochs,
                                                                seed=self.seed, threads=self.threads, log_every=5, log=log)
        return stats

    def predict(self, lm, records):
        texts = [to_text(r) for r in records]
        if self.kind == 'lora':
            return lm.predict(self.model, self.tokenizer, texts)
        return lm.predict_hybrid(self.model, self.tokenizer, texts, self._features(records))

    def save(self, lm, folder: Path) -> Path:
        """Saves the adapter; returns the weights file (for the digest)."""
        if self.kind == 'lora':
            lm.save_adapter(self.model, self.tokenizer, str(folder))
            return folder / 'adapter_model.safetensors'
        folder.mkdir(parents=True, exist_ok=True)
        lm.save_hybrid(self.model, str(folder))
        (folder / 'feature_scale.json').write_text(json.dumps({'mean': self.scale[0], 'spread': self.scale[1]}), encoding='utf-8')
        return folder / 'adapter_model.safetensors'


def _spread(values) -> float:
    mean = sum(values) / len(values)
    return math.sqrt(sum((v - mean) ** 2 for v in values) / len(values)) or 1.0


def run(job_path: Path, base: Path, out: Path, *, cap: int, epochs: float, threads: int | None, seed: int, skip_backtest: bool,
        model_kind: str = 'hybrid') -> dict:
    from . import lm  # optional deps: imported only when a job runs

    job = json.loads(job_path.read_text(encoding='utf-8'))
    if job.get('schema') != SAMPLES_SCHEMA:
        raise SystemExit(f"unsupported job schema {job.get('schema')}")
    records = read_jsonl(job_path.parent / job['samples'])
    folds = list(job['folds'])
    present_t = job['windows'] - 1
    labelled = [r for r in records if r['yFix'] is not None]
    present = [r for r in records if r['t'] == present_t]
    if not folds or not labelled or not present:
        raise SystemExit('not enough history to train and check the model')
    started = time.time()
    backtest = None
    calibration = {'fix': (1.0, 0.0), 'change': (1.0, 0.0)}
    steps = 2 if skip_backtest else 3

    def progress(phase: str, index: int):
        def log(message: str) -> None:
            emit('progress', phase=phase, step=index, steps=steps, message=message)
        return log

    if not skip_backtest:
        train = balanced([r for r in labelled if r['t'] < folds[0]], cap, seed)
        emit('progress', phase='backtest', step=1, steps=steps, message=f'fine-tuning on {len(train)} past samples')
        learner = Learner(model_kind, base, epochs=epochs, seed=seed, threads=threads)
        learner.fit(lm, train, progress('backtest', 1))
        test = [r for r in labelled if r['t'] in folds]
        logits = learner.predict(lm, test)
        backtest = {'folds': folds, 'model': {}, 'naive': {}}
        for ti, target in enumerate(TARGETS):
            per_fold, per_fold_naive = [], []
            for t in folds:
                rows = [(r['path'], lg[ti], int(r['yFix'] if target == 'fix' else r['yChange'])) for r, lg in zip(test, logits) if r['t'] == t]
                base_rows = [(r['path'], naive_score(r, target), int(r['yFix'] if target == 'fix' else r['yChange'])) for r in test if r['t'] == t]
                per_fold.append(all_metrics(rows))
                per_fold_naive.append(all_metrics(base_rows))
            backtest['model'][target] = _average(per_fold)
            backtest['naive'][target] = _average(per_fold_naive)
            calibration[target] = platt([lg[ti] for lg in logits], [int(r['yFix'] if target == 'fix' else r['yChange']) for r in test])
        del learner

    train = balanced(labelled, cap, seed)
    emit('progress', phase='final', step=steps - 1, steps=steps, message=f'fine-tuning on {len(train)} samples')
    learner = Learner(model_kind, base, epochs=epochs, seed=seed, threads=threads)
    stats = learner.fit(lm, train, progress('final', steps - 1))
    emit('progress', phase='predict', step=steps, steps=steps, message=f'scoring {len(present)} files')
    logits = learner.predict(lm, present)
    files = []
    for r, lg in zip(present, logits):
        entry = {'path': r['path']}
        for ti, target in enumerate(TARGETS):
            a, b = calibration[target]
            entry['pFix' if target == 'fix' else 'pChange'] = round(1 / (1 + math.exp(-(a * lg[ti] + b))), 6)
        files.append(entry)
    adapter = out.parent / 'failure-predictor-adapter'
    weights = learner.save(lm, adapter)
    digest = hashlib.sha256(weights.read_bytes()).hexdigest()[:16] if weights.exists() else None
    result = {
        'schema': PREDICTIONS_SCHEMA,
        'model': {
            # The id stays 'lm-lora' for both kinds: consumers key on it (learnedRiskFor); `kind` says which.
            'id': 'lm-lora', 'kind': model_kind,
            'label': f"{base.name} + LoRA{' + process features' if model_kind == 'hybrid' else ''}, fine-tuned on this project",
            'base': base.name, 'adapter': digest, 'examples': stats['examples'], 'epochs': epochs,
            'rank': stats['rank'], 'trainableParams': stats['trainable_params'], 'seconds': round(time.time() - started, 1),
            'trainedAt': int(time.time() * 1000), 'calibration': {k: list(v) for k, v in calibration.items()},
        },
        'head': job.get('head'),
        'scopePrefix': job.get('scopePrefix', ''),
        'windows': job['windows'], 'windowSize': job.get('windowSize'),
        'backtest': backtest,
        'files': files,
    }
    out.write_text(json.dumps(result), encoding='utf-8')
    emit('done', out=str(out), files=len(files), seconds=result['model']['seconds'])
    return result


def _average(folds: list[dict]) -> dict:
    out = {}
    for metric in ('p10', 'r10', 'auc', 'ap'):
        known = [f[metric] for f in folds if f[metric] is not None]
        out[metric] = sum(known) / len(known) if known else None
    out['samples'] = sum(f['n'] for f in folds)
    out['positives'] = sum(f['positives'] for f in folds)
    return out


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description='Fine-tune the failure predictor on one project.')
    parser.add_argument('--job', required=True, type=Path)
    parser.add_argument('--base', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--cap', type=int, default=1200)
    parser.add_argument('--epochs', type=float, default=1.0)
    parser.add_argument('--threads', type=int, default=None)
    parser.add_argument('--seed', type=int, default=7)
    parser.add_argument('--skip-backtest', action='store_true')
    parser.add_argument('--model', choices=MODELS, default='hybrid', help='hybrid (text + features, default) or lora (text only)')
    args = parser.parse_args(argv)
    try:
        run(args.job, args.base, args.out, cap=args.cap, epochs=args.epochs, threads=args.threads, seed=args.seed, skip_backtest=args.skip_backtest,
            model_kind=args.model)
    except SystemExit as error:
        if isinstance(error.code, str):
            emit('error', message=error.code)
            raise SystemExit(2)
        raise


if __name__ == '__main__':
    main()
