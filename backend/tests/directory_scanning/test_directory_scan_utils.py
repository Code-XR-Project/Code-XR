import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).resolve().parents[3]
UTILS_ROOT = PROJECT_ROOT / 'backend' / 'src' / 'utils'
SCAN_UTILS_PATH = UTILS_ROOT / 'directory_scan_utils.py'

# directory_scan_utils imports its sibling metric_language_contract by bare name,
# exactly as main.py arranges at runtime.
if str(UTILS_ROOT) not in sys.path:
    sys.path.insert(0, str(UTILS_ROOT))

scan_spec = importlib.util.spec_from_file_location('directory_scan_utils', SCAN_UTILS_PATH)
scan_module = importlib.util.module_from_spec(scan_spec)
scan_spec.loader.exec_module(scan_module)

filter_explicit_files_for_analysis = scan_module.filter_explicit_files_for_analysis
scan_directory_files_for_analysis = scan_module.scan_directory_files_for_analysis


class DirectoryScanUtilsTests(unittest.TestCase):
    def test_recursive_scan_prunes_ignored_and_hidden_directories(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            (root / 'src').mkdir()
            (root / 'src' / 'feature.ts').write_text('export const feature = true\n', encoding='utf-8')
            (root / 'main.py').write_text('print("ok")\n', encoding='utf-8')

            (root / '.git').mkdir()
            (root / '.git' / 'config.js').write_text('ignored\n', encoding='utf-8')
            (root / 'node_modules').mkdir()
            (root / 'node_modules' / 'index.js').write_text('ignored\n', encoding='utf-8')
            (root / 'build').mkdir()
            (root / 'build' / 'bundle.ts').write_text('ignored\n', encoding='utf-8')
            (root / '.hidden').mkdir()
            (root / '.hidden' / 'secret.py').write_text('ignored\n', encoding='utf-8')

            result = scan_directory_files_for_analysis(temp_dir, recursive=True, max_total_files=50)
            relative_paths = {Path(file_path).relative_to(root).as_posix() for file_path in result}

            self.assertEqual(relative_paths, {'main.py', 'src/feature.ts'})

    def test_folders_the_person_leaves_out_are_pruned_at_any_depth(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            for name in ('src/a.py', 'src/Vendor/b.py', 'docs/c.py', 'vendored/d.py'):
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_text('x = 1\n', encoding='utf-8')

            with patch.dict(os.environ, {'CODEXR_EXCLUDED_FOLDERS': 'vendor, docs'}):
                result = scan_directory_files_for_analysis(temp_dir, recursive=True)

            self.assertEqual({Path(file_path).relative_to(root).as_posix() for file_path in result}, {'src/a.py', 'vendored/d.py'})
            self.assertEqual(len(scan_directory_files_for_analysis(temp_dir, recursive=True)), 4)

    def test_single_level_scan_only_returns_top_level_analyzable_files(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            (root / 'index.ts').write_text('export const value = 1\n', encoding='utf-8')
            (root / 'README.md').write_text('# ignored\n', encoding='utf-8')
            (root / '.env').write_text('SECRET=yes\n', encoding='utf-8')
            (root / 'nested').mkdir()
            (root / 'nested' / 'feature.ts').write_text('export const nested = true\n', encoding='utf-8')

            result = scan_directory_files_for_analysis(temp_dir, recursive=False)
            relative_paths = [Path(file_path).relative_to(root).as_posix() for file_path in result]

            self.assertEqual(relative_paths, ['index.ts'])

    def test_a_scene_exported_into_the_project_is_none_of_it(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            exported = root / 'demo' / 'assets'
            exported.mkdir(parents=True)
            (root / 'app.js').write_text('let a;\n', encoding='utf-8')
            (root / 'demo' / 'codexr-export-manifest.json').write_text('{}', encoding='utf-8')
            for name in ('main.js', 'assets/room.js'):
                (root / 'demo' / name).write_text('let b;\n', encoding='utf-8')

            for folder, expected in ((root, ['app.js']), (root / 'demo', ['main.js', 'room.js'])):
                found = scan_directory_files_for_analysis(str(folder), recursive=True)
                self.assertEqual(sorted(Path(file_path).name for file_path in found), expected)

    def test_explicit_file_filter_keeps_only_existing_analyzable_files(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            valid = root / 'module.ts'
            valid.write_text('export const value = 1\n', encoding='utf-8')
            hidden = root / '.secret.py'
            hidden.write_text('print("ignored")\n', encoding='utf-8')
            invalid = root / 'notes.md'
            invalid.write_text('ignored\n', encoding='utf-8')
            missing = root / 'missing.py'

            result = filter_explicit_files_for_analysis([
                str(valid),
                str(hidden),
                str(invalid),
                str(missing),
            ])

            self.assertEqual(result, [str(valid)])

    @unittest.skipUnless(hasattr(os, 'mkfifo'), 'named pipes need a POSIX system')
    def test_neither_mode_lists_what_is_not_a_file(self):
        # Reading a named pipe never ends; a broken link has nothing to measure.
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            (root / 'real.py').write_text('x = 1\n', encoding='utf-8')
            (root / 'link.py').symlink_to(root / 'real.py')
            (root / 'broken.py').symlink_to(root / 'gone.py')
            (root / 'loop.py').symlink_to(root / 'loop.py')
            os.mkfifo(root / 'pipe.py')
            for recursive in (False, True):
                with self.subTest(recursive=recursive):
                    result = scan_directory_files_for_analysis(temp_dir, recursive=recursive)
                    self.assertEqual([Path(file_path).name for file_path in result], ['link.py', 'real.py'])


if __name__ == '__main__':
    unittest.main()
