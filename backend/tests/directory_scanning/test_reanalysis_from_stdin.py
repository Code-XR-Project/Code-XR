"""The files to analyze again can come on stdin: hundreds of paths do not fit in a Windows command line."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / 'src' / 'summaryFiles' / 'file_reanalysis_coordinator.py'


class ReanalysisFromStdinTest(unittest.TestCase):
    def _run(self, *args, **options):
        run = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, check=True, **options)
        text = run.stdout.decode('utf-8', errors='replace')
        return json.loads(text.split('=== JSON_START ===')[1].split('=== JSON_END ===')[0])

    def test_the_result_is_the_one_of_the_same_files_as_arguments(self):
        with tempfile.TemporaryDirectory() as folder:
            files = [str(Path(folder) / name) for name in ('a.py', 'con espacios.py', 'año.py')]
            for index, name in enumerate(files):
                Path(name).write_text('x = 1\n' * (index + 1), encoding='utf-8')
            from_stdin = self._run(
                '--files-from-stdin',
                input=json.dumps(files, ensure_ascii=False).encode('utf-8'),
                env=dict(os.environ, PYTHONIOENCODING='cp1252'),  # the console encoding of Windows
            )
            lines = [entry['totalLines'] for entry in from_stdin]
            self.assertEqual(lines, [entry['totalLines'] for entry in self._run(*files)])
            self.assertEqual(len(lines), 3)


if __name__ == '__main__':
    unittest.main()
