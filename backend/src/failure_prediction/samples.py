"""Sample records written by the TypeScript miner (forecastSamples.ts), and their text form.

A record is one file at one window boundary: the v2 feature vector, both
labels (null for the present window) and the file's most recent commit
subjects, all read from commits up to the boundary.
"""
from __future__ import annotations

import json
from pathlib import Path

SAMPLES_SCHEMA = 1

# FORECAST_FEATURES_V2 order (apps/vscode-extension/src/core/forecast/forecastModels.ts).
FEATURES = [
    'changesRecent', 'changes3w', 'churn3w', 'authors3w', 'fixes3w', 'fixesAll', 'changesAll',
    'age', 'idle', 'size', 'coupling',
    'recency', 'fixDensity', 'ownership', 'authorsAll', 'churnTrend', 'coChangeMax',
    'coChangePartners', 'dirActivity', 'isTest',
]
F = {name: index for index, name in enumerate(FEATURES)}


def read_jsonl(path: str | Path) -> list[dict]:
    with open(path, encoding='utf-8') as handle:
        return [json.loads(line) for line in handle if line.strip()]


def write_jsonl(path: str | Path, rows) -> None:
    with open(path, 'w', encoding='utf-8') as handle:
        for row in rows:
            handle.write(json.dumps(row) + '\n')


def _n(value: float) -> str:
    return str(int(round(value)))


def to_text(record: dict, max_history: int = 8) -> str:
    """The file's history as short English text: what the language model reads.

    The repository name is deliberately absent, so a model trained on several
    projects cannot memorise one of them; the path stays (it carries the
    module and the file's role).
    """
    raw = record['raw']
    kind = 'test file' if raw[F['isTest']] >= 0.5 else 'source file'
    lines = [
        f"{kind}: {record['path']}",
        f"lifetime: {_n(raw[F['changesAll']])} commits by {_n(raw[F['authorsAll']])} authors, "
        f"{_n(raw[F['fixesAll']])} bug fixes, created {_n(raw[F['age']])} commits ago, "
        f"last changed {_n(raw[F['idle']])} commits ago, {_n(raw[F['size']])} lines",
        f"recently: {_n(raw[F['changesRecent']])} commits in the last window, "
        f"{_n(raw[F['changes3w']])} in the last three ({_n(raw[F['churn3w']])} lines churned, "
        f"{_n(raw[F['fixes3w']])} fixes, {_n(raw[F['authors3w']])} authors), "
        f"{_n(raw[F['coChangePartners']])} co-changing files active, "
        f"{_n(raw[F['dirActivity']])} sibling changes",
        'latest commits:',
    ]
    for touch in record.get('history', [])[:max_history]:
        lines.append(f"- {touch['subject']} ({touch['age']} commits ago)")
    if not record.get('history'):
        lines.append('- none')
    return '\n'.join(lines)


def label(record: dict, target: str):
    return record['yFix'] if target == 'fix' else record['yChange']
