"""The time to measure a file grows with its size, not with its square (audit of December 2026)."""

import io
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr
from pathlib import Path

SRC = Path(__file__).resolve().parents[2] / 'src'
for folder in (SRC / 'utils', SRC / 'tools'):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

from file_analysis_engine import build_file_snapshot  # noqa: E402

GROWTH = 8
# Linear work grows 8 times; what these files did before grew between 25 and 60 times.
MOST_GROWTH = 20


def cpu_seconds(name: str, text: str) -> float:
    with tempfile.TemporaryDirectory() as folder, redirect_stderr(io.StringIO()):
        path = Path(folder) / name
        path.write_text(text, encoding='utf-8')
        start = time.process_time()             # not the clock on the wall: the machine may be busy
        build_file_snapshot(str(path))
        return time.process_time() - start


class LargeFileTests(unittest.TestCase):
    def assert_linear(self, name: str, make):
        cpu_seconds(name, make(1))              # imports and compiled patterns
        small = min(cpu_seconds(name, make(1)) for _ in range(3))
        large = cpu_seconds(name, make(GROWTH))
        self.assertLess(large, max(small, 0.02) * MOST_GROWTH, f'{name}: {small:.3f}s, {GROWTH} times bigger: {large:.3f}s')

    def test_a_table_of_numbers(self):
        self.assert_linear('data.js', lambda k: 'var d=[' + ','.join(str(i % 97) for i in range(k * 40000)) + '];\n')

    def test_many_short_comments(self):
        self.assert_linear('notes.js', lambda k: ''.join(f'/* c */ let a{i}=b;\n' for i in range(k * 6000)))

    def test_a_minified_line_with_conditionals(self):
        self.assert_linear('bundle.js', lambda k: ''.join(f'function a{i}(b){{return b?1:c}}' for i in range(k * 2500)))

    def test_a_class_of_nullable_properties(self):
        self.assert_linear('dto.cs', lambda k: 'class A {\n' + 'public string? B { get; set; }\n' * (k * 500) + '}\n')

    def test_many_classes(self):
        self.assert_linear('types.ts', lambda k: ''.join(f'interface A{i} {{ a: B }}\n' + '\n' * 9 for i in range(k * 6000)))

    def test_many_blank_lines(self):
        self.assert_linear('blank.go', lambda k: 'package a\n' + '\n' * (k * 6000) + 'type A struct {}\n')

    def test_continued_lines_of_fortran(self):
        self.assert_linear('blanks.f90', lambda k: 'type, ' + '&  ' * (k * 2) + '\n')
        self.assert_linear('lines.f90', lambda k: 'type, &\n' * (k * 1500))


class MatchedLinesTests(unittest.TestCase):
    def test_comment_and_class_lines_are_the_right_ones(self):
        text = '/* a */ x\n\n/* b\nc */ y /* d */ z\nclass K {}\n// e\nclass L {}\n'
        with tempfile.TemporaryDirectory() as folder, redirect_stderr(io.StringIO()):
            path = Path(folder) / 'a.js'
            path.write_text(text, encoding='utf-8')
            snapshot = build_file_snapshot(str(path))
        self.assertEqual(snapshot['commentLines'], 4)
        self.assertEqual([(item['name'], item['line']) for item in snapshot['classes']], [('K', 5), ('L', 7)])


if __name__ == '__main__':
    unittest.main()
