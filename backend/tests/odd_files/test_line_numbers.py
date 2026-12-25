"""Only a line break ends a line: form feeds and U+2028 must not move the ones after them."""
import sys
import tempfile
import unittest
from pathlib import Path

PYTHON_ROOT = Path(__file__).resolve().parents[3] / 'backend' / 'src'
for extra_path in [PYTHON_ROOT, PYTHON_ROOT / 'utils', PYTHON_ROOT / 'tools']:
    if str(extra_path) not in sys.path:
        sys.path.insert(0, str(extra_path))

from code_metrics_analyzer import analyze_file  # noqa: E402
from dependency_analysis_engine import analyze_dependencies, analyze_file_dependencies  # noqa: E402

# A page break between sections, as the GNU and the Python standard library sources have them.
PAGED = ('import os\n\f\nclass A:\n    def first(self):\n        return 1\n\f\n'
         "TEXT = 'a\u2028b'\n\ndef second():\n    return os.getcwd()\n")


class LineNumberTests(unittest.TestCase):
    def test_the_graph_of_a_file_with_form_feeds_has_each_function_once(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder, 'paged.py')
            target.write_text(PAGED, encoding='utf-8')
            graph = analyze_file_dependencies(str(target), project_root=folder)
            whole = analyze_dependencies(folder)
        functions = [(node['label'], node['lineStart'], node['lineEnd']) for node in graph['nodes']
                     if node.get('symbolKind') in ('function', 'method')]
        self.assertEqual(functions, [('first', 4, 5), ('second', 9, 10)])
        total = PAGED.count('\n')
        self.assertEqual(next(node for node in graph['nodes'] if node.get('symbolKind') == 'module')['lineEnd'], total)
        self.assertEqual(next(node for node in whole['nodes'] if node['kind'] == 'file')['metrics']['totalLines'], total)

    def test_a_class_is_on_the_line_of_its_declaration_and_owns_its_methods(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder, 'shapes.py')
            target.write_text('import os\n\n\nclass Shape:\n    def area(self):\n        return 0\n', encoding='utf-8')
            nodes = {node['label']: node for node in analyze_file_dependencies(str(target), project_root=folder)['nodes']}
        self.assertEqual(nodes['Shape']['lineStart'], 4)
        self.assertEqual((nodes['area']['symbolKind'], nodes['area']['ownerId']), ('method', nodes['Shape']['id']))

    def test_a_perl_function_after_a_form_feed_keeps_its_parameters(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder, 'paged.pl')
            target.write_text('\f\n' * 8 + 'sub add {\n  my ($a, $b) = @_;\n  return $a + $b;\n}\n', encoding='utf-8')
            self.assertEqual([item['parameters'] for item in analyze_file(str(target))['functions']], [2])


if __name__ == '__main__':
    unittest.main()
