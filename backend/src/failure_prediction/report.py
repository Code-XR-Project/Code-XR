"""Markdown tables and plots from the experiment's results.json (docs/forecast/failure-prediction.md).

  python -m failure_prediction.report --results W/results.json --out docs/forecast/failure-prediction-eval
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

# Display order and names; anything not listed is left out of the main tables.
MODELS = [
    ('ts:naive', 'Naive (recent fixes)', 'per project'),
    ('ts:logistic-v1:rolling', 'v1 logistic', 'per project, rolling'),
    ('ts:blend-v2:rolling', 'v2 blend (product)', 'per project, rolling'),
    ('ts:blend-v2:frozen', 'v2 blend', 'per project, frozen'),
    ('pooled:logistic-features', 'Logistic, features', 'pooled, frozen'),
    ('pooled:gbdt-features', 'Gradient boosting, features', 'pooled, frozen'),
    ('pooled:tfidf-text', 'TF-IDF text', 'pooled, frozen'),
    ('pooled:tfidf-text+features', 'TF-IDF text + features', 'pooled, frozen'),
    ('pooled:lm-embeddings', 'LM embeddings + logistic', 'pooled, frozen'),
    ('pooled:lm-embeddings+features', 'LM embeddings + features', 'pooled, frozen'),
    ('pooled:lm-lora', 'LM fine-tuned (LoRA)', 'pooled, frozen'),
    ('pooled:lm-lora+features', 'LM fine-tuned + features (hybrid)', 'pooled, frozen'),
    ('fusion:lm-lora+v2-frozen', 'LoRA + v2 (z-score mean)', 'fusion, frozen'),
    ('fusion:lm-lora+v2-rolling', 'LoRA + v2 rolling', 'fusion'),
]
METRICS = [('auc', 'AUC'), ('ap', 'AP'), ('p10', 'P@10'), ('r10', 'R@10')]


def fmt(value, digits=3):
    return '-' if value is None else f'{value:.{digits}f}'


def summary_table(results: dict, target: str, role: str) -> str:
    summary = results['summary'][role]
    best = {}
    for key, _ in METRICS:
        values = [summary[m][target][key] for m, _, _ in MODELS if m in summary and target in summary[m] and summary[m][target][key] is not None]
        best[key] = max(values) if values else None
    lines = ['| Model | Training | ' + ' | '.join(label for _, label in METRICS) + ' |', '|---|---|' + '---|' * len(METRICS)]
    for model, label, regime in MODELS:
        row = summary.get(model, {}).get(target)
        if not row:
            continue
        cells = []
        for key, _ in METRICS:
            text = fmt(row[key])
            cells.append(f'**{text}**' if row[key] is not None and best[key] is not None and abs(row[key] - best[key]) < 5e-4 else text)
        lines.append(f'| {label} | {regime} | ' + ' | '.join(cells) + ' |')
    return '\n'.join(lines)


def per_repo_table(results: dict, target: str, metric: str, models: list[str]) -> str:
    repos = results['repositories']
    names = {m: label for m, label, _ in MODELS}
    lines = ['| Repository | Lang | ' + ' | '.join(names.get(m, m) for m in models) + ' |', '|---|---|' + '---|' * len(models)]
    for repo in repos:
        cells = []
        for m in models:
            value = results['per_repo'].get(m, {}).get(target, {}).get(repo['id'], {}).get(metric)
            cells.append(fmt(value))
        tag = ' (dev)' if repo['role'] == 'dev' else ''
        lines.append(f"| {repo['id']}{tag} | {repo['language']} | " + ' | '.join(cells) + ' |')
    return '\n'.join(lines)


def comparison_table(results: dict, target: str) -> str:
    names = {m: label for m, label, _ in MODELS}
    lines = ['| Comparison (A vs B) | Metric | Mean A-B | Wins / ties / losses | Wilcoxon p |', '|---|---|---|---|---|']
    for name, row in results['comparisons'].items():
        t, metric, pair = name.split('|', 2)
        if t != target:
            continue
        a, b = pair.split(' vs ')
        p = '-' if row['p'] is None else (f"{row['p']:.3f}" if row['p'] >= 0.001 else '<0.001')
        lines.append(f"| {names.get(a, a)} vs {names.get(b, b)} | {metric.upper()} | {fmt(row['mean_diff'])} | {row['wins']} / {row['ties']} / {row['losses']} | {p} |")
    return '\n'.join(lines)


def plots(results: dict, out: Path) -> list[str]:
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    written = []
    shown = [m for m, _, _ in MODELS if m in results['summary']['eval']]
    names = {m: label for m, label, _ in MODELS}
    for target in ('fix', 'change'):
        fig, axes = plt.subplots(1, 2, figsize=(12, 4.8))
        for ax, (metric, label) in zip(axes, (('auc', 'AUC'), ('ap', 'AP'))):
            data, labels = [], []
            for m in shown:
                vals = [v.get(metric) for v in results['per_repo'][m][target].values()]
                ids = list(results['per_repo'][m][target].keys())
                evals = [v for i, v in zip(ids, vals) if v is not None and next(r for r in results['repositories'] if r['id'] == i)['role'] == 'eval']
                data.append(evals)
                labels.append(names[m])
            ax.boxplot(data, orientation='horizontal', tick_labels=labels, showmeans=True)
            ax.set_xlabel(f'{label} per repository (mean of 3 folds; triangle = mean)')
            ax.grid(axis='x', alpha=0.3)
        fig.suptitle(f"{'Bug fix' if target == 'fix' else 'Change'} in the next 100 commits: 8 evaluation repositories")
        fig.tight_layout()
        path = out / f'boxplot-{target}.png'
        fig.savefig(path, dpi=130)
        plt.close(fig)
        written.append(path.name)
    return written


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--results', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args(argv)
    results = json.loads(args.results.read_text())
    args.out.mkdir(parents=True, exist_ok=True)
    images = plots(results, args.out)
    lm = results.get('lm_train') or {}
    sections = [
        '# Failure-prediction experiment: results',
        '',
        f"Generated by `python -m failure_prediction.report` from `results.json` (protocol: {results['protocol']}).",
        '',
        f"Fine-tuning: {lm.get('examples', '-')} examples, {lm.get('epochs', '-')} epoch(s), batch {lm.get('batch_size', '-')}, lr {lm.get('lr', '-')}, "
        f"LoRA rank {lm.get('rank', '-')}, {lm.get('trainable_params', '-')} trainable of {lm.get('total_params', '-')} parameters, "
        f"{(lm.get('train_seconds') or 0) / 60:.0f} min on 4 CPU cores.",
        '',
    ]
    hybrid = results.get('hybrid_train')
    if hybrid:
        sections += [f"Hybrid (LoRA encoder, mean-pooled, + the 20 features): {hybrid['examples']} examples, {hybrid['epochs']} epoch(s), "
                     f"lr {hybrid['lr']} (head {hybrid.get('head_lr', '-')}), {(hybrid.get('train_seconds') or 0) / 60:.0f} min.", '']
    for target, title in (('fix', 'Bug fix (primary)'), ('change', 'Change (secondary)')):
        sections += [f'## {title}', '', '### Mean of the 8 evaluation repositories', '', summary_table(results, target, 'eval'), '',
                     '### Mean of the 5 development repositories', '', summary_table(results, target, 'dev'), '',
                     '### Paired tests over the 24 evaluation repository-folds', '', comparison_table(results, target), '',
                     '### AUC per repository', '',
                     per_repo_table(results, target, 'auc', ['ts:naive', 'ts:blend-v2:rolling', 'pooled:gbdt-features', 'pooled:tfidf-text', 'pooled:lm-embeddings', 'pooled:lm-lora', 'pooled:lm-lora+features']), '',
                     '### Average precision per repository', '',
                     per_repo_table(results, target, 'ap', ['ts:naive', 'ts:blend-v2:rolling', 'pooled:gbdt-features', 'pooled:tfidf-text', 'pooled:lm-embeddings', 'pooled:lm-lora', 'pooled:lm-lora+features']), '']
    names = {m: label for m, label, _ in MODELS}
    for model, seeds in (results.get('seeds') or {}).items():
        sections += [f'## Seed variance: {names.get(model, model)}', '',
                     f"{len(seeds['models'])} runs ({', '.join(m.split('@')[1] for m in seeds['models'])}); each seed changes the pooled training sample and the "
                     'initialisation. Mean (standard deviation) of the 8 evaluation-repository means, and the range.', '',
                     '| Target | ' + ' | '.join(label for _, label in METRICS) + ' |', '|---|' + '---|' * len(METRICS)]
        for target in ('fix', 'change'):
            cells = []
            for key, _ in METRICS:
                cell = seeds[target].get(key)
                cells.append('-' if not cell else f"{cell['mean']:.3f} ({cell['sd']:.3f}), {cell['min']:.3f}-{cell['max']:.3f}")
            sections.append(f'| {target} | ' + ' | '.join(cells) + ' |')
        sections.append('')
    sections += ['## Plots', ''] + [f'![{name}]({name})' for name in images] + ['']
    (args.out / 'results.md').write_text('\n'.join(sections), encoding='utf-8')
    (args.out / 'results.json').write_text(json.dumps(results, separators=(',', ':')), encoding='utf-8')
    print(f'wrote {args.out}/results.md and {len(images)} plots')


if __name__ == '__main__':
    main()
