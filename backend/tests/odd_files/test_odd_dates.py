"""One file with an odd date must not cost the rest of the folder."""
import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

PYTHON_ROOT = Path(__file__).resolve().parents[3] / 'backend' / 'src'
for extra_path in [PYTHON_ROOT, PYTHON_ROOT / 'utils', PYTHON_ROOT / 'tools']:
    if str(extra_path) not in sys.path:
        sys.path.insert(0, str(extra_path))

import file_analysis_engine  # noqa: E402


class OddDateTests(unittest.TestCase):
    def test_a_date_past_the_year_9999_does_not_stop_the_analysis(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder, 'future.py')
            target.write_text('def f():\n    return 1\n', encoding='utf-8')
            with mock.patch.object(file_analysis_engine.os.path, 'getmtime', return_value=1e12):
                snapshot = file_analysis_engine.build_file_snapshot(str(target))
        self.assertEqual((snapshot['status'], snapshot['functionCount']), ('success', 1))
        datetime.fromisoformat(snapshot['modifiedAtIso'])

    def test_a_date_the_platform_refuses_is_written_in_utc(self):
        # Windows raises OSError for local times around 1970.
        class Refusing(datetime):
            def astimezone(self, tz=None):
                raise OSError(22, 'Invalid argument')

        with mock.patch.object(file_analysis_engine, 'datetime', Refusing):
            self.assertEqual(file_analysis_engine._iso_time(0), '1970-01-01T00:00:00+00:00')

    def test_a_usual_date_is_written_in_local_time(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder, 'now.py')
            target.write_text('x = 1\n', encoding='utf-8')
            os.utime(target, (1_700_000_000, 1_700_000_000))
            snapshot = file_analysis_engine.build_file_snapshot(str(target))
        self.assertEqual(snapshot['modifiedAtMs'], 1_700_000_000_000)
        self.assertEqual(snapshot['modifiedAtIso'],
                         datetime.fromtimestamp(1_700_000_000).astimezone().isoformat(timespec='seconds'))


if __name__ == '__main__':
    unittest.main()
