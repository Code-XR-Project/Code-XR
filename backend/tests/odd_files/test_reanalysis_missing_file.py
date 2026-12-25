"""The re-analysis of several saved files when one of them is gone by the time it runs."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

COORDINATOR = (Path(__file__).resolve().parents[3] / 'backend' / 'src' / 'summaryFiles'
               / 'file_reanalysis_coordinator.py')


class ReanalysisMissingFileTests(unittest.TestCase):
    def run_coordinator(self, *paths):
        return subprocess.run([sys.executable, str(COORDINATOR), *map(str, paths)],
                              capture_output=True, text=True, encoding='utf-8', check=False)

    def test_a_deleted_file_does_not_cost_the_others_their_numbers(self):
        with tempfile.TemporaryDirectory() as folder:
            first, last = Path(folder, 'a.py'), Path(folder, 'c.py')
            first.write_text('def a():\n    return 1\n', encoding='utf-8')
            last.write_text('def c():\n    return 1\n\n\ndef d():\n    return 2\n', encoding='utf-8')
            completed = self.run_coordinator(first, Path(folder, 'gone.py'), last)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        rows = json.loads(completed.stdout.split('=== JSON_START ===')[1].split('=== JSON_END ===')[0])
        self.assertEqual([(row['fileName'], row['status'], row['functionCount']) for row in rows],
                         [('a.py', 'success', 1), ('gone.py', 'error', 0), ('c.py', 'success', 2)])

    def test_it_still_fails_when_nothing_is_left(self):
        with tempfile.TemporaryDirectory() as folder:
            completed = self.run_coordinator(Path(folder, 'gone.py'))
        self.assertEqual(completed.returncode, 1)
        self.assertIn('File not found', completed.stderr)


if __name__ == '__main__':
    unittest.main()
