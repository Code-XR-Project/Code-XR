"""Epic #383 (WG2): the `heat` metric, from a real temporary git repository."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

PROJECT_ROOT = Path(__file__).resolve().parents[3]
PYTHON_ROOT = PROJECT_ROOT / 'backend' / 'src'
for extra_path in [PYTHON_ROOT, PYTHON_ROOT / 'utils', PYTHON_ROOT / 'tools', PYTHON_ROOT / 'summaryFiles']:
    if str(extra_path) not in sys.path:
        sys.path.insert(0, str(extra_path))

import git_heat  # noqa: E402
from directory_analysis_engine import analyze_directory_entries  # noqa: E402
from file_analysis_engine import build_file_payload  # noqa: E402
from file_reanalysis_coordinator import analyze_file_summary, analyze_multiple_files  # noqa: E402
from xr_field_schema import get_xr_schema  # noqa: E402

HAS_GIT = shutil.which('git') is not None
DAY = 86400
NOW = 1_800_000_000


def _git(repo, *args, when=None):
    env = dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@example.com',
               GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@example.com')
    if when is not None:
        env['GIT_AUTHOR_DATE'] = env['GIT_COMMITTER_DATE'] = f'@{when} +0000'
    subprocess.run(['git', *args], cwd=repo, env=env, check=True, capture_output=True)


def _commit(repo, files, when):
    for name, text in files.items():
        path = Path(repo) / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')
    _git(repo, 'add', '-A')
    _git(repo, 'commit', '-q', '-m', 'change', when=when)


OLD_A = 'def one():\n    return 1\n\n\ndef two():\n    return 2\n'
NEW_A = 'def one():\n    return 1\n\n\ndef two():\n    x = 2\n    return x\n'


@unittest.skipUnless(HAS_GIT, 'git is not installed')
class GitHeatTests(unittest.TestCase):
    def setUp(self):
        self.repo = tempfile.mkdtemp(prefix='codexr-heat-')
        _git(self.repo, 'init', '-q')
        # Old history, then a burst within the 90-day window before the last commit.
        _commit(self.repo, {'a.py': OLD_A, 'b.py': 'def b():\n    return 0\n', 'c.py': 'def c():\n    pass\n'},
                NOW - 400 * DAY)
        _commit(self.repo, {'b.py': 'def b():\n    return 1\n'}, NOW - 30 * DAY)
        _commit(self.repo, {'b.py': 'def b():\n    return 2\n'}, NOW - 20 * DAY)
        _commit(self.repo, {'a.py': NEW_A}, NOW - 10 * DAY)

    def tearDown(self):
        shutil.rmtree(self.repo, ignore_errors=True)

    def path(self, name):
        return os.path.join(self.repo, name)

    def test_files_count_commits_in_the_window_before_the_last_commit(self):
        counts = git_heat.recent_commit_counts([self.path('a.py'), self.path('b.py'), self.path('c.py')])
        self.assertEqual(counts, {self.path('a.py'): 1, self.path('b.py'): 2, self.path('c.py'): 0})

    def test_a_partial_clone_is_not_completed_from_the_network(self):
        _git(self.repo, 'config', 'uploadpack.allowFilter', 'true')
        for clone_filter in ('blob:none', 'tree:0'):
            with self.subTest(filter=clone_filter):
                folder = tempfile.mkdtemp(prefix='codexr-heat-partial-')
                self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
                clone = os.path.join(folder, 'clone')
                _git(folder, 'clone', '-q', f'--filter={clone_filter}', Path(self.repo).as_uri(), clone)

                def missing():
                    output = subprocess.run(['git', 'rev-list', '--objects', '--all', '--missing=print'], cwd=clone,
                                            capture_output=True, text=True, check=True).stdout
                    return sorted(line for line in output.splitlines() if line.startswith('?'))

                before = missing()
                self.assertTrue(before, 'the clone lacks old objects')
                file = os.path.join(clone, 'a.py')
                # Git only fetches objects from a remote on this disk when it is told so.
                with mock.patch.dict(os.environ, GIT_ALLOW_PROTOCOL='file'):
                    git_heat.recent_commit_counts([file])
                    git_heat.recent_function_lines(file, [(1, 2), (5, 7)])
                self.assertEqual(missing(), before)

    def test_asking_never_takes_the_index_a_checkout_of_the_person_needs(self):
        # A date newer than the index makes a plain `git status` lock and rewrite it.
        for name in ('a.py', 'b.py', 'c.py'):
            os.utime(self.path(name), (NOW, NOW))
        index = Path(self.repo, '.git', 'index')
        before = index.read_bytes()
        counts = git_heat.recent_commit_counts([self.path('a.py'), self.path('b.py'), self.path('c.py')])
        self.assertEqual(counts[self.path('b.py')], 2)
        self.assertEqual(index.read_bytes(), before)

    def test_names_that_git_would_quote_count_too(self):  # #1344
        names = ['src/ñandú.py', 'a "quoted" one.py'] if os.name != 'nt' else ['src/ñandú.py']
        _commit(self.repo, {name: 'x = 1\n' for name in names}, NOW - 5 * DAY)
        _commit(self.repo, {names[0]: 'x = 2\n'}, NOW - 4 * DAY)
        paths = [self.path(name) for name in names]
        self.assertEqual(list(git_heat.recent_commit_counts(paths).values()), [2, 1][:len(names)])

    def test_a_saved_file_is_measured_with_its_recent_commits(self):
        # #1233: the re-analysis of a save gives what the full analysis gives.
        names = ['a.py', 'b.py', 'c.py']
        full = {entry['fileName']: entry for entry in analyze_directory_entries(self.repo, recursive=True)}
        with mock.patch.object(git_heat, '_git', wraps=git_heat._git) as git:
            entries = analyze_multiple_files([self.path(name) for name in names], names)
        for name, entry in zip(names, entries):
            self.assertEqual((entry['recentCommits'], entry['heat']), (full[name]['recentCommits'], full[name]['heat']))
        logs = [call for call in git.call_args_list if call.args[0][0] == 'log' and '-1' not in call.args[0]]
        self.assertEqual(len(logs), 1)
        self.assertEqual(analyze_file_summary(self.path('b.py'))['recentCommits'], 2)

    def test_uncommitted_changes_count_as_one_more(self):
        Path(self.path('c.py')).write_text('def c():\n    return 3\n', encoding='utf-8')
        self.assertEqual(git_heat.recent_commit_counts([self.path('c.py')])[self.path('c.py')], 1)

    def test_directory_entries_carry_recent_commits_and_a_normalised_heat(self):
        entries = {Path(e['filePath']).name: e for e in analyze_directory_entries(self.repo, recursive=True)}
        self.assertEqual(entries['b.py']['recentCommits'], 2)
        self.assertEqual(entries['b.py']['heat'], 1.0)
        self.assertEqual(entries['a.py']['heat'], 0.5)
        self.assertEqual(entries['c.py']['heat'], 0.0)

    def test_functions_count_their_recent_lines(self):
        rows = {row['functionName']: row for row in build_file_payload(self.path('a.py'), with_heat=True)}
        self.assertEqual(rows['one']['recentLines'], 0)
        self.assertEqual(rows['one']['heat'], 0.0)
        self.assertEqual(rows['two']['recentLines'], 2)
        self.assertEqual(rows['two']['heat'], 1.0)

    def test_lines_being_written_now_are_the_hottest(self):
        Path(self.path('a.py')).write_text(NEW_A.replace('return 1', 'y = 1\n    return y'), encoding='utf-8')
        rows = {row['functionName']: row for row in build_file_payload(self.path('a.py'), with_heat=True)}
        self.assertEqual(rows['one']['recentLines'], 2)

    def test_bulk_payloads_skip_blame(self):
        rows = build_file_payload(self.path('a.py'))
        self.assertTrue(all(row['heat'] == 0 and row['recentLines'] == 0 for row in rows))

    def test_names_git_would_quote_are_measured(self):
        names = ['señal.py', 'con espacio.py', 'dir/[id].py', ':raro.py', "it's.py"]
        if os.name != 'nt':
            names += ['with "quotes".py', 'tab\there.py']
        else:
            names.remove(':raro.py')
        _commit(self.repo, {name: 'def f():\n    return 1\n' for name in names}, NOW - 5 * DAY)
        paths = [self.path(name) for name in names]
        self.assertEqual(git_heat.recent_commit_counts(paths), {path: 1 for path in paths})

    def test_a_repository_inside_the_folder_is_measured_with_its_own_history(self):
        # Only the repository of the first file used to be asked, about every file.
        inner = self.path('a_vendor')
        os.makedirs(inner)
        _git(inner, 'init', '-q')
        _commit(inner, {'v.py': 'def v():\n    return 1\n'}, NOW - 3 * DAY)
        _commit(inner, {'v.py': 'def v():\n    return 2\n'}, NOW - 2 * DAY)
        entries = analyze_directory_entries(self.repo, recursive=True)
        self.assertEqual({entry['relativePath'].replace(os.sep, '/'): entry['recentCommits'] for entry in entries},
                         {'a.py': 1, 'a_vendor/v.py': 2, 'b.py': 2, 'c.py': 0})

    @unittest.skipIf(os.name == 'nt', 'Windows folders do not end in a space')
    def test_a_repository_whose_folder_ends_in_a_space_has_heat(self):
        spaced = self.path('copy ')
        _git(self.repo, 'clone', '-q', self.repo, spaced)
        self.assertEqual(git_heat.recent_commit_counts([os.path.join(spaced, 'b.py')]), {os.path.join(spaced, 'b.py'): 2})

    @unittest.skipIf(os.name == 'nt', 'symbolic links need a permission on Windows')
    def test_a_link_to_a_file_outside_does_not_cost_the_others_their_heat(self):
        with tempfile.TemporaryDirectory() as outside:
            Path(outside, 'far.py').write_text('x = 1\n', encoding='utf-8')
            os.symlink(os.path.join(outside, 'far.py'), self.path('a_link.py'))
            os.symlink('b.py', self.path('z_twin.py'))
            paths = [self.path(name) for name in ('a_link.py', 'a.py', 'b.py', 'z_twin.py')]
            self.assertEqual(list(git_heat.recent_commit_counts(paths).values()), [0, 1, 2, 2])

    def test_the_command_line_fits_what_windows_accepts(self):
        root = os.path.realpath(self.repo)
        files = [os.path.join(root, 'src', 'main', 'java', 'x' * 180, f'File{index}.java') for index in range(190)]
        self.assertLess(sum(len(path) + 3 for path in git_heat._pathspec(root, files)), 30_000)


class GitHeatWithoutGitTests(unittest.TestCase):
    def test_outside_a_repository_everything_is_zero(self):
        folder = tempfile.mkdtemp(prefix='codexr-noheat-')
        try:
            Path(folder, 'x.py').write_text('def x():\n    return 1\n', encoding='utf-8')
            path = os.path.join(folder, 'x.py')
            self.assertEqual(git_heat.recent_commit_counts([path]), {path: 0})
            self.assertEqual(git_heat.recent_function_lines(path, [(1, 2)]), [0])
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def test_normalize_heat(self):
        self.assertEqual(git_heat.normalize_heat([0, 2, 4]), [0.0, 0.5, 1.0])
        self.assertEqual(git_heat.normalize_heat([0, 0]), [0.0, 0.0])
        self.assertEqual(git_heat.normalize_heat([]), [])

    def test_schema_marks_the_kinds_the_boats_windows_and_glow_accept(self):
        for target, count_field in (('file', 'maxNestingDepth'), ('directory', 'highComplexityFunctions')):
            fields = {f['id']: f for f in get_xr_schema(target)['fields']}
            self.assertEqual(fields['heat']['valueKind'], 'ratio')
            self.assertEqual(fields[count_field]['valueKind'], 'count')
            self.assertNotIn('valueKind', fields['fileName'])


if __name__ == '__main__':
    unittest.main()
