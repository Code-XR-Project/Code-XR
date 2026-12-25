"""The dependency graph of long files and large projects: the cost and the depth it must stand."""
import sys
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


if __name__ == "__main__":
    unittest.main()
