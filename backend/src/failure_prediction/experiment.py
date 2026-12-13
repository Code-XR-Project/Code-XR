"""The failure-prediction experiment (docs/forecast/failure-prediction.md).

Reads the export of run-failure-prediction-export.cjs (samples + the
TypeScript models' scores on the same folds) and compares, per repository and
back-test fold, every model on identical rows:

  ts:*        the product's models (naive, v1 logistic, v2 blend, ablations),
              per project, in the rolling and the frozen regime
  pooled:*    models trained once on the past windows of ALL thirteen
              projects (windows before each project's first fold):
              logistic and gradient boosting on the features, TF-IDF over the
              text, frozen LM embeddings + logistic, the LoRA fine-tuned LM,
              and two fusions of the LM with the per-project v2 model

Stages are cached in --work so the expensive ones (fine-tuning, embedding,
inference) run once:

  python -m failure_prediction.experiment --data D --work W --base M --stage all
"""
from __future__ import annotations

import argparse
import json
import math
import random
import time
from collections import defaultdict
from pathlib import Path

from .metrics import all_metrics
from .samples import label, read_jsonl, to_text

TARGETS = ('fix', 'change')
HORIZON = 'short'


def log(message: str) -> None:
    print(f'[fp {time.strftime("%H:%M:%S")}] {message}', flush=True)


# ---------------------------------------------------------------- data


def load(data: Path, horizon: str = HORIZON):
    manifest = json.loads((data / 'manifest.json').read_text())
    repos = []
    for repo in manifest['repositories']:
        info = repo['horizons'][horizon]
        if len(info['folds']) == 0:
            continue
        samples = read_jsonl(data / f"{repo['id']}.{horizon}.samples.jsonl")
        scores = read_jsonl(data / f"{repo['id']}.{horizon}.scores.jsonl")
        repos.append({**repo, **info, 'samples': samples, 'scores': scores})
    return manifest, repos


def training_records(repo: dict) -> list[dict]:
    """Labelled records strictly before the first back-test fold (labels end at that fold's boundary)."""
    t0 = repo['folds'][0]
    return [r for r in repo['samples'] if r['t'] < t0 and r['yFix'] is not None]


def test_records(repo: dict) -> list[dict]:
    folds = set(repo['folds'])
    return [r for r in repo['samples'] if r['t'] in folds]


def pooled_training_set(repos, per_repo_cap: int, seed: int):
    """Every project's pre-fold records, capped per project so the big ones do not dominate.

    Positives of either target are kept first (they are scarce), then a random
    sample of the rest fills the cap. Ranking metrics are insensitive to the
    resulting shift in base rate.
    """
    rng = random.Random(seed)
    chosen = []
    for repo in repos:
        records = training_records(repo)
        positive = [r for r in records if r['yFix'] == 1]
        changed = [r for r in records if r['yFix'] == 0 and r['yChange'] == 1]
        rest = [r for r in records if r['yFix'] == 0 and r['yChange'] == 0]
        for group in (positive, changed, rest):
            rng.shuffle(group)
        cap_pos = min(len(positive), per_repo_cap // 3)
        cap_chg = min(len(changed), per_repo_cap // 3)
        take = positive[:cap_pos] + changed[:cap_chg]
        take += rest[:max(0, per_repo_cap - len(take))]
        for record in take:
            chosen.append((repo['id'], record))
    rng.shuffle(chosen)
    return chosen


def key(repo_id: str, record: dict) -> str:
    return f"{repo_id}|{record['t']}|{record['path']}"


# ---------------------------------------------------------------- pooled classical models


def fit_pooled_classical(train, tests, emb_train=None, emb_tests=None, seed=7):
    """Returns {model: {target: {key: score}}} for the cheap pooled models."""
    import numpy as np
    from sklearn.ensemble import HistGradientBoostingClassifier
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler
    from scipy.sparse import hstack, csr_matrix

    out = defaultdict(lambda: defaultdict(dict))
    x_train = np.array([r['x'] for _, r in train], dtype=float)
    texts_train = [to_text(r) for _, r in train]
    test_keys = [key(repo_id, r) for repo_id, r in tests]
    x_test = np.array([r['x'] for _, r in tests], dtype=float)
    texts_test = [to_text(r) for _, r in tests]
    tfidf = TfidfVectorizer(token_pattern=r'[A-Za-z_][A-Za-z0-9_]+', ngram_range=(1, 2), min_df=3, max_features=50000, sublinear_tf=True)
    t_train = tfidf.fit_transform(texts_train)
    t_test = tfidf.transform(texts_test)
    scaler = StandardScaler().fit(x_train)
    xs_train, xs_test = scaler.transform(x_train), scaler.transform(x_test)
    for target in TARGETS:
        y = np.array([label(r, target) for _, r in train])
        models = {
            'pooled:logistic-features': (make_pipeline(StandardScaler(), LogisticRegression(C=1.0, max_iter=2000)), x_train, x_test),
            'pooled:gbdt-features': (HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0, random_state=seed), x_train, x_test),
            'pooled:tfidf-text': (LogisticRegression(C=1.0, max_iter=3000), t_train, t_test),
            'pooled:tfidf-text+features': (LogisticRegression(C=1.0, max_iter=3000), hstack([t_train, csr_matrix(xs_train)]).tocsr(), hstack([t_test, csr_matrix(xs_test)]).tocsr()),
        }
        if emb_train is not None:
            models['pooled:lm-embeddings'] = (make_pipeline(StandardScaler(), LogisticRegression(C=0.1, max_iter=3000)), np.array(emb_train), np.array(emb_tests))
            models['pooled:lm-embeddings+features'] = (make_pipeline(StandardScaler(), LogisticRegression(C=0.1, max_iter=3000)),
                                                       np.hstack([np.array(emb_train), x_train]), np.hstack([np.array(emb_tests), x_test]))
        for name, (model, a, b) in models.items():
            model.fit(a, y)
            proba = model.decision_function(b) if hasattr(model, 'decision_function') else model.predict_proba(b)[:, 1]
            for k, score in zip(test_keys, proba):
                out[name][target][k] = float(score)
            log(f'{name} {target}: fitted on {len(y)} ({int(y.sum())} positive)')
    return out


# ---------------------------------------------------------------- evaluation


def ts_scores(repos):
    """{model: {target: {key: score}}} from the TypeScript export, models named ts:<id>:<regime>."""
    out = defaultdict(lambda: defaultdict(dict))
    for repo in repos:
        for line in repo['scores']:
            name = 'ts:naive' if line['model'] == 'naive' else f"ts:{line['model']}:{line['regime']}"
            out[name][line['target']][f"{repo['id']}|{line['t']}|{line['path']}"] = line['score']
    return out


def zscores(values: dict) -> dict:
    if not values:
        return {}
    vals = list(values.values())
    mean = sum(vals) / len(vals)
    sd = math.sqrt(sum((v - mean) ** 2 for v in vals) / len(vals)) or 1.0
    return {k: (v - mean) / sd for k, v in values.items()}


def fuse(a: dict, b: dict, repos) -> dict:
    """Mean of z-scored scores per repository-fold (no weights are fitted, so nothing is tuned on test)."""
    out = {}
    groups = defaultdict(list)
    for k in a:
        if k in b:
            repo_id, t, _ = k.split('|', 2)
            groups[(repo_id, t)].append(k)
    for keys in groups.values():
        za = zscores({k: a[k] for k in keys})
        zb = zscores({k: b[k] for k in keys})
        for k in keys:
            out[k] = (za[k] + zb[k]) / 2
    return out


def evaluate(repos, scores):
    """Per model/target: per repo per fold metrics, per repo means."""
    results = defaultdict(lambda: defaultdict(dict))
    for name, by_target in scores.items():
        for target, values in by_target.items():
            for repo in repos:
                folds = {}
                for t in repo['folds']:
                    items = []
                    missing = 0
                    for r in repo['samples']:
                        if r['t'] != t:
                            continue
                        k = f"{repo['id']}|{t}|{r['path']}"
                        if k not in values:
                            missing += 1
                            continue
                        items.append((r['path'], values[k], int(label(r, target))))
                    if items and not missing:
                        folds[t] = all_metrics(items)
                if folds:
                    mean = {m: _mean([f[m] for f in folds.values()]) for m in ('p10', 'r10', 'auc', 'ap')}
                    results[name][target][repo['id']] = {'folds': folds, 'mean': mean}
    return results


def _mean(values):
    known = [v for v in values if v is not None]
    return sum(known) / len(known) if known else None


def summarise(results, repos, role='eval'):
    ids = [r['id'] for r in repos if r['role'] == role]
    summary = defaultdict(dict)
    for name, by_target in results.items():
        for target, by_repo in by_target.items():
            if not all(i in by_repo for i in ids):
                continue
            summary[name][target] = {m: _mean([by_repo[i]['mean'][m] for i in ids]) for m in ('p10', 'r10', 'auc', 'ap')}
    return summary


def paired_test(results, a, b, target, repos, metric='auc', role='eval'):
    """Wilcoxon signed-rank over repository-folds, plus wins/ties/losses."""
    from scipy.stats import wilcoxon
    xs, ys = [], []
    for repo in repos:
        if repo['role'] != role:
            continue
        ra = results[a][target].get(repo['id'])
        rb = results[b][target].get(repo['id'])
        if not ra or not rb:
            continue
        for t in repo['folds']:
            if t in ra['folds'] and t in rb['folds']:
                va, vb = ra['folds'][t][metric], rb['folds'][t][metric]
                if va is not None and vb is not None:
                    xs.append(va)
                    ys.append(vb)
    diffs = [x - y for x, y in zip(xs, ys)]
    wins = sum(1 for d in diffs if d > 1e-9)
    losses = sum(1 for d in diffs if d < -1e-9)
    try:
        p = float(wilcoxon(xs, ys).pvalue) if any(abs(d) > 1e-12 for d in diffs) else 1.0
    except ValueError:
        p = None
    return {'n': len(diffs), 'mean_diff': _mean(diffs), 'wins': wins, 'losses': losses, 'ties': len(diffs) - wins - losses, 'p': p}


# ---------------------------------------------------------------- stages


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--data', required=True, type=Path)
    parser.add_argument('--work', required=True, type=Path)
    parser.add_argument('--base', type=Path, help='local folder of the pretrained model (Hugging Face layout)')
    parser.add_argument('--stage', default='all', choices=['all', 'lm-train', 'lm-predict', 'embed', 'hybrid-train', 'hybrid-predict', 'report'])
    parser.add_argument('--cap', type=int, default=700, help='training records per project')
    parser.add_argument('--epochs', type=float, default=1.0)
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--seed', type=int, default=7)
    parser.add_argument('--horizon', default=HORIZON)
    parser.add_argument('--seed-runs', type=Path, nargs='*', default=[],
                        help='work folders of the same LoRA run with other seeds (report stage: seed variance)')
    args = parser.parse_args(argv)
    args.work.mkdir(parents=True, exist_ok=True)
    manifest, repos = load(args.data, args.horizon)
    train = pooled_training_set(repos, args.cap, args.seed)
    tests = [(repo['id'], r) for repo in repos for r in test_records(repo)]
    log(f'{len(repos)} repositories, {len(train)} pooled training records, {len(tests)} test records')
    stages = ['lm-train', 'lm-predict', 'embed', 'report'] if args.stage == 'all' else [args.stage]
    adapter = args.work / 'adapter'
    if 'lm-train' in stages:
        from . import lm
        texts = [to_text(r) for _, r in train]
        labels = [[float(r['yFix']), float(r['yChange'])] for _, r in train]
        model, tokenizer, stats = lm.fine_tune(str(args.base), texts, labels, epochs=args.epochs, seed=args.seed, threads=args.threads, log=log)
        lm.save_adapter(model, tokenizer, str(adapter))
        stats['positives'] = {'fix': sum(lab[0] for lab in labels), 'change': sum(lab[1] for lab in labels)}
        (args.work / 'lm-train.json').write_text(json.dumps(stats, indent=2))
    if 'lm-predict' in stages:
        from . import lm
        model, tokenizer = lm.load_adapter(str(args.base), str(adapter))
        started = time.time()
        logits = lm.predict(model, tokenizer, [to_text(r) for _, r in tests])
        rows = [{'key': key(i, r), 'fix': lg[0], 'change': lg[1]} for (i, r), lg in zip(tests, logits)]
        (args.work / 'lm-scores.json').write_text(json.dumps(rows))
        log(f'lm-predict: {len(rows)} records in {time.time() - started:.0f}s')
    if 'embed' in stages:
        from . import lm
        started = time.time()
        emb = lm.embed(str(args.base), [to_text(r) for _, r in train] + [to_text(r) for _, r in tests], threads=args.threads)
        import numpy as np
        np.save(args.work / 'embeddings.npy', np.array(emb, dtype=np.float32))
        log(f'embed: {len(emb)} records in {time.time() - started:.0f}s')
    if 'hybrid-train' in stages or 'hybrid-predict' in stages:
        hybrid_stages(args, stages, train, tests)
    if 'report' in stages:
        report(args, manifest, repos, train, tests)


def standardiser(train):
    """Mean and spread of the 20 features over the pooled training set (fitted on training records only)."""
    import statistics
    columns = list(zip(*[r['x'] for _, r in train]))
    return [statistics.fmean(c) for c in columns], [statistics.pstdev(c) or 1.0 for c in columns]


def hybrid_stages(args, stages, train, tests):
    from . import lm
    mean, spread = standardiser(train)
    scale = lambda r: [(v - m) / s for v, m, s in zip(r['x'], mean, spread)]  # noqa: E731
    folder = args.work / 'hybrid'
    if 'hybrid-train' in stages:
        labels = [[float(r['yFix']), float(r['yChange'])] for _, r in train]
        model, _, stats = lm.fine_tune_hybrid(str(args.base), [to_text(r) for _, r in train], [scale(r) for _, r in train], labels,
                                              epochs=args.epochs, seed=args.seed, threads=args.threads, log=log)
        folder.mkdir(parents=True, exist_ok=True)
        lm.save_hybrid(model, str(folder))
        (args.work / 'hybrid-train.json').write_text(json.dumps(stats, indent=2))
    if 'hybrid-predict' in stages:
        model, tokenizer = lm.load_hybrid(str(args.base), str(folder), len(mean))
        started = time.time()
        logits = lm.predict_hybrid(model, tokenizer, [to_text(r) for _, r in tests], [scale(r) for _, r in tests])
        rows = [{'key': key(i, r), 'fix': lg[0], 'change': lg[1]} for (i, r), lg in zip(tests, logits)]
        (args.work / 'hybrid-scores.json').write_text(json.dumps(rows))
        log(f'hybrid-predict: {len(rows)} records in {time.time() - started:.0f}s')


SEED_FAMILIES = (('pooled:lm-lora', 'lm-scores.json', 'lm-train.json'), ('pooled:lm-lora+features', 'hybrid-scores.json', 'hybrid-train.json'))


def seed_run_scores(args, scores) -> dict:
    """Adds every seed's scores as `<model>@seed<n>` for both fine-tuned families; returns {model: [names]} (this run's included)."""
    families = {}
    for model, scores_file, stats_file in SEED_FAMILIES:
        names = []
        if model in scores:
            name = f'{model}@seed{args.seed}'
            scores[name] = scores[model]
            names.append(name)
        for folder in args.seed_runs:
            path = folder / scores_file
            if not path.exists():
                continue
            stats = folder / stats_file
            seed = json.loads(stats.read_text()).get('seed', folder.name) if stats.exists() else folder.name
            name = f'{model}@seed{seed}'
            for row in json.loads(path.read_text()):
                for target in TARGETS:
                    scores.setdefault(name, defaultdict(dict))[target][row['key']] = row[target]
            names.append(name)
        families[model] = names
    return families


def seed_spread(summary, families) -> dict | None:
    """Per fine-tuned model: mean and standard deviation, across seeds, of the evaluation-repository means."""
    import statistics
    out = {}
    for model, names in families.items():
        if len(names) < 2:
            continue
        entry = {'models': names}
        for target in TARGETS:
            entry[target] = {}
            for metric in ('auc', 'ap', 'p10', 'r10'):
                values = [summary['eval'][n][target][metric] for n in names if summary['eval'].get(n, {}).get(target, {}).get(metric) is not None]
                entry[target][metric] = ({'mean': statistics.fmean(values), 'sd': statistics.stdev(values), 'min': min(values), 'max': max(values), 'n': len(values)}
                                         if len(values) > 1 else None)
        out[model] = entry
    return out or None


def report(args, manifest, repos, train, tests):
    import numpy as np
    scores = ts_scores(repos)
    emb_path = args.work / 'embeddings.npy'
    emb_train = emb_tests = None
    if emb_path.exists():
        emb = np.load(emb_path)
        if len(emb) == len(train) + len(tests):
            emb_train, emb_tests = emb[:len(train)], emb[len(train):]
    for name, by_target in fit_pooled_classical(train, tests, emb_train, emb_tests, args.seed).items():
        scores[name] = by_target
    lm_path = args.work / 'lm-scores.json'
    if lm_path.exists():
        for row in json.loads(lm_path.read_text()):
            for target in TARGETS:
                scores.setdefault('pooled:lm-lora', defaultdict(dict))[target][row['key']] = row[target]
        for target in TARGETS:
            scores.setdefault('fusion:lm-lora+v2-frozen', {})[target] = fuse(scores['pooled:lm-lora'][target], scores['ts:blend-v2:frozen'][target], repos)
            scores.setdefault('fusion:lm-lora+v2-rolling', {})[target] = fuse(scores['pooled:lm-lora'][target], scores['ts:blend-v2:rolling'][target], repos)
    hybrid_path = args.work / 'hybrid-scores.json'
    if hybrid_path.exists():
        for row in json.loads(hybrid_path.read_text()):
            for target in TARGETS:
                scores.setdefault('pooled:lm-lora+features', defaultdict(dict))[target][row['key']] = row[target]
    seed_models = seed_run_scores(args, scores)
    results = evaluate(repos, scores)
    summary = {role: summarise(results, repos, role) for role in ('eval', 'dev')}
    comparisons = {}
    pairs = [
        ('pooled:lm-lora', 'ts:blend-v2:frozen'), ('pooled:lm-lora', 'ts:blend-v2:rolling'), ('pooled:lm-lora', 'ts:naive'),
        ('pooled:lm-lora', 'pooled:tfidf-text'), ('pooled:lm-lora', 'pooled:lm-embeddings'), ('pooled:lm-lora', 'pooled:gbdt-features'),
        ('fusion:lm-lora+v2-rolling', 'ts:blend-v2:rolling'), ('fusion:lm-lora+v2-frozen', 'ts:blend-v2:frozen'),
        ('ts:blend-v2:rolling', 'ts:naive'), ('pooled:gbdt-features', 'ts:blend-v2:frozen'),
        ('pooled:tfidf-text+features', 'pooled:logistic-features'),
        ('pooled:lm-embeddings+features', 'pooled:logistic-features'), ('pooled:lm-lora+features', 'pooled:logistic-features'),
        ('pooled:lm-lora+features', 'ts:blend-v2:frozen'), ('pooled:lm-lora+features', 'pooled:lm-lora'),
        ('pooled:lm-lora+features', 'ts:blend-v2:rolling'), ('pooled:lm-lora+features', 'pooled:tfidf-text+features'),
    ]
    for target in TARGETS:
        for a, b in pairs:
            if a in results and b in results:
                for metric in ('auc', 'ap', 'p10'):
                    comparisons[f'{target}|{metric}|{a} vs {b}'] = paired_test(results, a, b, target, repos, metric)
    out = {
        'protocol': {'horizon': args.horizon, 'folds': manifest['folds'], 'cap_per_repo': args.cap, 'seed': args.seed,
                     'train_records': len(train), 'test_records': len(tests), 'fixLabels': manifest['fixLabels']},
        'repositories': [{k: repo[k] for k in ('id', 'url', 'sha', 'language', 'role', 'commits', 'windows', 'windowSize', 'folds')} for repo in repos],
        'lm_train': json.loads((args.work / 'lm-train.json').read_text()) if (args.work / 'lm-train.json').exists() else None,
        'hybrid_train': json.loads((args.work / 'hybrid-train.json').read_text()) if (args.work / 'hybrid-train.json').exists() else None,
        'summary': summary,
        'per_repo': {name: {t: {r: v['mean'] for r, v in by_repo.items()} for t, by_repo in by_t.items()} for name, by_t in results.items()},
        'per_fold': {name: {t: {r: {str(f): m for f, m in v['folds'].items()} for r, v in by_repo.items()} for t, by_repo in by_t.items()} for name, by_t in results.items()},
        'comparisons': comparisons,
        'seeds': seed_spread(summary, seed_models),
    }
    (args.work / 'results.json').write_text(json.dumps(out, indent=2))
    log(f"results -> {args.work / 'results.json'}")
    for target in TARGETS:
        log(f'--- {target} (mean of eval repos: P@10 / R@10 / AUC / AP)')
        for name in sorted(summary['eval']):
            s = summary['eval'][name].get(target)
            if s:
                log(f"{name:32s} {s['p10']:.3f} / {s['r10']:.3f} / {s['auc']:.3f} / {s['ap']:.3f}")


if __name__ == '__main__':
    main()
