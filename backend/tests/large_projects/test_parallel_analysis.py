"""A big folder is measured by several processes, with the same result as by one."""

import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

SRC = Path(__file__).resolve().parents[2] / 'src'
for folder in (SRC / 'utils', SRC / 'tools', SRC / 'summaryFiles'):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

import parallel_analysis  # noqa: E402
from directory_analysis_engine import analyze_directory_entries  # noqa: E402
from directory_scan_utils import scan_directory_files_for_analysis  # noqa: E402
from file_reanalysis_coordinator import analyze_multiple_files  # noqa: E402


def double(value):
    return value * 2


def fail_in_a_worker(value):
    if os.getpid() != PARENT:
        raise OSError('no worker')
    return value


PARENT = os.getpid()


def make_project(folder: str, files: int) -> None:
    for index in range(files):
        sub = Path(folder) / f'pkg{index % 7}'
        sub.mkdir(exist_ok=True)
        (sub / f'módulo {index}.py').write_text(f'def f{index}(a):\n    return a if a else {index}\n', encoding='utf-8')


class ParallelAnalysisTests(unittest.TestCase):
    def test_same_rows_in_the_same_order(self):
        with tempfile.TemporaryDirectory() as folder, redirect_stderr(io.StringIO()):
            make_project(folder, 40)
            alone = analyze_directory_entries(folder, recursive=True)
            seen = []
            with patch.object(parallel_analysis, 'worker_count', return_value=3):
                shared = analyze_directory_entries(folder, recursive=True, progress_callback=lambda *step: seen.append(step[0]))
        self.assertEqual(len(alone), 40)
        self.assertEqual(shared, alone)
        self.assertEqual(seen, list(range(1, 41)))

    def test_many_changed_files_are_shared_out_too(self):
        """After a change of branch, or when a folder is opened from the scene."""
        with tempfile.TemporaryDirectory() as folder:
            make_project(folder, 40)
            files = scan_directory_files_for_analysis(folder, recursive=True)
            alone = analyze_multiple_files(files)
            with patch.object(parallel_analysis, 'worker_count', return_value=3), \
                    patch.object(parallel_analysis, 'ProcessPoolExecutor', wraps=parallel_analysis.ProcessPoolExecutor) as pool:
                shared = analyze_multiple_files(files)
        self.assertEqual(len(alone), 40)
        self.assertEqual(shared, alone)
        self.assertEqual(pool.call_count, 1)

    def test_a_small_folder_starts_no_process(self):
        self.assertEqual(parallel_analysis.worker_count(parallel_analysis.MIN_ITEMS - 1), 1)

    def test_one_core_is_left_free(self):
        with patch.object(parallel_analysis.os, 'sched_getaffinity', return_value={0, 1, 2, 3}, create=True):
            self.assertEqual(parallel_analysis.worker_count(5000), 3)
        with patch.object(parallel_analysis.os, 'sched_getaffinity', return_value=set(range(64)), create=True):
            self.assertEqual(parallel_analysis.worker_count(5000), parallel_analysis.MAX_WORKERS)

    def test_where_processes_cannot_start_the_work_is_done_here(self):
        with patch.object(parallel_analysis, 'worker_count', return_value=2), \
                patch.object(parallel_analysis, 'ProcessPoolExecutor', side_effect=OSError('no semaphores')):
            self.assertEqual(list(parallel_analysis.map_in_order(double, [1, 2, 3])), [2, 4, 6])

    def test_what_the_workers_could_not_do_is_done_here(self):
        with patch.object(parallel_analysis, 'worker_count', return_value=2):
            self.assertEqual(list(parallel_analysis.map_in_order(fail_in_a_worker, list(range(20)))), list(range(20)))

    @unittest.skipUnless(sys.platform.startswith('linux'), 'reads /proc')
    def test_killing_the_analysis_leaves_no_worker(self):
        """What cancelling a launch does: the host kills only the process it started."""
        with tempfile.TemporaryDirectory() as folder:
            script = (
                'import sys, time\n'
                f'sys.path.insert(0, {str(SRC / "utils")!r})\n'
                'import parallel_analysis\n'
                'parallel_analysis.worker_count = lambda items: 2\n'
                'print("ready", flush=True)\n'
                'list(parallel_analysis.map_in_order(time.sleep, [0.2] * 1000))\n'
            )
            path = Path(folder) / 'run.py'
            path.write_text(script, encoding='utf-8')
            process = subprocess.Popen([sys.executable, str(path)], stdout=subprocess.PIPE)
            try:
                process.stdout.readline()
                workers = self._wait_for(lambda: self._children(process.pid), 10)
                self.assertTrue(workers, 'the workers started')
            finally:
                process.kill()
                process.wait()
                process.stdout.close()
            left = self._wait_for(lambda: not any(self._alive(pid) for pid in workers), 10)
            self.assertTrue(left, 'every worker left with the analysis')

    @staticmethod
    def _wait_for(check, seconds):
        limit = time.time() + seconds
        while time.time() < limit:
            result = check()
            if result:
                return result
            time.sleep(0.05)
        return check()

    @staticmethod
    def _children(pid):
        found = []
        for entry in os.listdir('/proc'):
            if entry.isdigit():
                try:
                    fields = (Path('/proc') / entry / 'stat').read_text().rsplit(')', 1)[1].split()
                except (OSError, IndexError):
                    continue
                if int(fields[1]) == pid:
                    found.append(int(entry))
        return found if len(found) >= 2 else []

    @staticmethod
    def _alive(pid):
        try:
            return (Path('/proc') / str(pid) / 'stat').read_text().rsplit(')', 1)[1].split()[0] != 'Z'
        except OSError:
            return False


class FileLimitTests(unittest.TestCase):
    def test_a_folder_with_more_than_a_thousand_entries_keeps_its_sources(self):
        """The first 1,000 names of a folder were taken before looking at their extension."""
        with tempfile.TemporaryDirectory() as folder:
            for index in range(1100):
                (Path(folder) / f'image{index}.png').write_bytes(b'')
            for index in range(1200):
                (Path(folder) / f'case{index}.ts').write_text('let a = 1\n', encoding='utf-8')
            self.assertEqual(len(scan_directory_files_for_analysis(folder, recursive=True)), 1200)
            self.assertEqual(len(scan_directory_files_for_analysis(folder, recursive=False)), 1200)

    def test_the_limit_is_told_and_always_keeps_the_same_files(self):
        with tempfile.TemporaryDirectory() as folder:
            make_project(folder, 30)
            told = []
            kept = scan_directory_files_for_analysis(
                folder, recursive=True, max_total_files=12, on_limit=lambda *counts: told.append(counts))
            self.assertEqual(told, [(12, 30)])
            everything = scan_directory_files_for_analysis(folder, recursive=True)
            self.assertEqual(kept, everything[:12])

            told.clear()
            scan_directory_files_for_analysis(folder, recursive=True, max_total_files=30, on_limit=lambda *counts: told.append(counts))
            self.assertEqual(told, [])

    def test_the_analysis_and_the_dependency_graph_report_the_limit(self):
        with tempfile.TemporaryDirectory() as folder:
            make_project(folder, 9)
            for mode in ('xr', 'dependencies'):
                script = (
                    f'import sys; sys.path.insert(0, {str(SRC / "utils")!r}); sys.path.insert(0, {str(SRC)!r})\n'
                    'import directory_scan_utils; directory_scan_utils.MAX_ANALYZED_FILES = 4\n'
                    'import main\n'
                    f'sys.argv = ["main.py", "--mode", {mode!r}, "--type", "directory", "--deep", "--target", {folder!r}]\n'
                    'main.main()\n'
                )
                run = subprocess.run([sys.executable, '-c', script], capture_output=True, text=True, encoding='utf-8', check=True)
                limits = [json.loads(line)['fileLimit'] for line in run.stderr.splitlines() if '"fileLimit"' in line]
                self.assertEqual(limits, [{'kept': 4, 'found': 9}], mode)


if __name__ == '__main__':
    unittest.main()
