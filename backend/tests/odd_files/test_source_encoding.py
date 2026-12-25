"""A file means the same whatever encoding it was saved in, for every analyzer at once."""
import sys
import tempfile
import unittest
from pathlib import Path

PYTHON_ROOT = Path(__file__).resolve().parents[3] / 'backend' / 'src'
for extra_path in [PYTHON_ROOT, PYTHON_ROOT / 'utils', PYTHON_ROOT / 'tools']:
    if str(extra_path) not in sys.path:
        sys.path.insert(0, str(extra_path))

from dependency_analysis_engine import analyze_dependencies  # noqa: E402
from file_analysis_engine import build_file_snapshot  # noqa: E402

SOURCES = {
    '.py': 'import os\n# año\nclass A:\n    """Año."""\n    def f(self, x):\n        return x if x else 1\n',
    '.cs': 'using System;\n// año\npublic class A\n{\n    public int F(int x) { return x > 0 ? 1 : 2; }\n}\n',
    '.ps1': 'class A {\n  [int] F([int] $x) { if ($x) { return 1 } return 2 }\n}\n# año\n',
    '.js': 'function first(x) { return x ? 1 : 2; }\n\n// año\nclass A { f(x) { return x; } }\n',
}
FIELDS = ('totalLines', 'codeLines', 'commentLines', 'blankLines', 'classCount', 'functionCount', 'maxComplexity')


class SourceEncodingTests(unittest.TestCase):
    def snapshot(self, extension, data):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder, f'sample{extension}')
            target.write_bytes(data)
            snapshot = build_file_snapshot(str(target))
            self.references = {node['label'] for node in analyze_dependencies(folder)['nodes'] if node['external']}
            return {field: snapshot[field] for field in FIELDS}

    def test_the_metrics_do_not_depend_on_the_encoding(self):
        for extension, text in SOURCES.items():
            expected = self.snapshot(extension, text.encode('utf-8'))
            references = self.references
            self.assertEqual((expected['classCount'], expected['functionCount']),
                             (1, 2 if extension == '.js' else 1), extension)
            self.assertGreater(expected['commentLines'], 0, extension)
            for name, data in {
                'Latin-1': text.encode('latin-1'),
                'UTF-8 with a byte order mark': b'\xef\xbb\xbf' + text.encode('utf-8'),
                'UTF-16 little endian': b'\xff\xfe' + text.encode('utf-16-le'),
                'UTF-16 big endian': b'\xfe\xff' + text.encode('utf-16-be'),
                'CRLF': text.replace('\n', '\r\n').encode('utf-8'),
            }.items():
                with self.subTest(extension=extension, encoding=name):
                    self.assertEqual(self.snapshot(extension, data), expected)
                    self.assertEqual(self.references, references)


if __name__ == '__main__':
    unittest.main()
