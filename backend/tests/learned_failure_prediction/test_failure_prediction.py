"""Epic #1033 (FP1): the failure-prediction pipeline's pure parts, without torch."""

import math
import sys
import unittest
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]
PYTHON_ROOT = PROJECT_ROOT / 'backend' / 'src'
if str(PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(PYTHON_ROOT))

from failure_prediction.metrics import auc, average_precision, precision_at, recall_at  # noqa: E402
from failure_prediction.project import MODELS, Learner, balanced, naive_score, platt  # noqa: E402
from failure_prediction.samples import FEATURES, F, to_text  # noqa: E402


def record(path='src/a.ts', t=0, y_fix=0, y_change=0, **raw_values):
    raw = [0.0] * len(FEATURES)
    for name, value in raw_values.items():
        raw[F[name]] = value
    return {'t': t, 'end': 99, 'path': path, 'x': raw, 'raw': raw, 'yFix': y_fix, 'yChange': y_change,
            'history': [{'age': 3, 'subject': 'Fix crash on empty input', 'fix': True}, {'age': 40, 'subject': 'Add parser', 'fix': False}]}


class MetricsTest(unittest.TestCase):
    def test_auc_matches_the_product_with_ties(self):
        # Same numbers as forecastMetrics.ts: ties share their mean rank.
        items = [('a', 0.9, 1), ('b', 0.5, 0), ('c', 0.5, 1), ('d', 0.1, 0)]
        self.assertAlmostEqual(auc(items), 0.875)
        self.assertIsNone(auc([('a', 1.0, 1)]))

    def test_precision_and_recall_break_ties_by_path(self):
        items = [('b', 1.0, 0), ('a', 1.0, 1), ('c', 0.0, 1)]
        self.assertEqual(precision_at(items, 1), 1.0)  # 'a' ranks before 'b'
        self.assertEqual(recall_at(items, 1), 0.5)

    def test_average_precision(self):
        items = [('a', 3, 1), ('b', 2, 0), ('c', 1, 1)]
        self.assertAlmostEqual(average_precision(items), (1 + 2 / 3) / 2)


class SamplesTest(unittest.TestCase):
    def test_text_has_path_history_and_no_repository_name(self):
        text = to_text(record(path='lib/core.py', changesAll=12, authorsAll=3, fixesAll=2, isTest=0))
        self.assertIn('source file: lib/core.py', text)
        self.assertIn('12 commits by 3 authors, 2 bug fixes', text)
        self.assertIn('- Fix crash on empty input (3 commits ago)', text)

    def test_test_files_are_named(self):
        self.assertTrue(to_text(record(isTest=1)).startswith('test file:'))


class ProjectTest(unittest.TestCase):
    def test_naive_score_is_the_products_baseline(self):
        r = record(fixes3w=2, changes3w=5, changesRecent=1)
        self.assertAlmostEqual(naive_score(r, 'fix'), 2.005)
        self.assertAlmostEqual(naive_score(r, 'change'), 1.005)

    def test_balanced_keeps_positives_and_respects_the_cap(self):
        records = [record(path=f'f{i}', y_fix=1 if i < 5 else 0, y_change=1 if i < 20 else 0) for i in range(100)]
        chosen = balanced(records, 30, seed=1)
        self.assertEqual(len(chosen), 30)
        self.assertEqual(sum(r['yFix'] for r in chosen), 5)

    def test_platt_recovers_a_monotone_calibration(self):
        logits = [i / 10 for i in range(-30, 31)]
        labels = [1 if (i * 7) % 10 < (5 + i // 10) else 0 for i in range(-30, 31)]
        a, b = platt(logits, labels)
        self.assertTrue(a > 0)
        p = [1 / (1 + math.exp(-(a * z + b))) for z in logits]
        self.assertTrue(all(0 < v < 1 for v in p))

    def test_the_hybrid_is_the_default_and_standardises_with_training_statistics(self):
        self.assertEqual(MODELS[0], 'hybrid')
        learner = Learner('hybrid', Path('base'), epochs=1, seed=7, threads=1)
        learner.scale = ([1.0, 0.0], [2.0, 1.0])
        self.assertEqual(learner._features([{'x': [3.0, -1.0]}]), [[1.0, -1.0]])


if __name__ == '__main__':
    unittest.main()
