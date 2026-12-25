"""The dependency graph of long files and large projects: the cost and the depth it must stand."""
import sys
import tempfile
import unittest
from pathlib import Path

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

import dependency_analysis_engine as engine  # noqa: E402


class TextNotCounted(str):
    """A source whose line breaks must not be counted again from the start for every reference."""

    def count(self, *_args):
        raise AssertionError("the whole text before one reference was read again")


class LongFileTests(unittest.TestCase):
    def test_lines_of_references_are_found_without_reading_the_file_again(self):
        text = TextNotCounted("import a\n\n\nb(1)\nc(2); d(3)\n")
        found = engine._extract_targets_with_lines(text, "JavaScript")
        self.assertEqual([(value, line) for kind, value, _confidence, line in found if kind == "call"],
                         [("b", 4), ("c", 5), ("d", 5)])
        self.assertIn(("import", "a", "exact", 1), found)


class LongChainTests(unittest.TestCase):
    """A chain of imports longer than Python's own call depth (1000)."""

    def test_a_long_chain_of_files_still_gives_a_graph(self):
        with tempfile.TemporaryDirectory() as root:
            for index in range(1200):
                folder = Path(root, f"p{index // 400}")
                folder.mkdir(exist_ok=True)
                following = (index + 1) % 1200          # the last file closes the cycle
                (folder / f"m{index}.js").write_text(
                    f"import x from '../p{following // 400}/m{following}';\n", encoding="utf-8")
            result = engine.analyze_dependencies(root, recursive=True)
        self.assertEqual(len(result["edges"]), 1200)
        self.assertEqual({node["metrics"]["cycleSize"] for node in result["nodes"]}, {1200})

    def test_the_components_are_the_strongly_connected_ones(self):
        graph = {"a": {"b"}, "b": {"c", "d"}, "c": {"a"}, "d": {"e"}, "e": {"d", "f"}, "f": set()}
        components = engine._tarjan("abcdefg", graph)
        self.assertEqual(sorted(sorted(component) for component in components),
                         [["a", "b", "c"], ["d", "e"], ["f"], ["g"]])


if __name__ == "__main__":
    unittest.main()
