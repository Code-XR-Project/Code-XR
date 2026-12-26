"""The one rule for a call or a base type that no import explains: the name of a file is no evidence of what is in it."""
import sys
import tempfile
import unittest
from pathlib import Path

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

from dependency_analysis_engine import analyze_dependencies  # noqa: E402


class FileNamesTests(unittest.TestCase):
    def links(self, files, kinds=("call", "inheritance")):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in files.items():
                target = Path(folder, name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            result = analyze_dependencies(folder, recursive=True)
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        return {(names[edge["source"]], names[edge["target"]]) for edge in result["edges"] if edge["kind"] in kinds}

    def test_what_a_script_asks_requirejs_for(self):
        """Select2, whose files are all `define([`, was a graph of names: options.js had the `$options.first(` of 19 files."""
        files = {"js/select/cart.js": "define(['jquery', './options', \"../base\"], function ($, Options) {\n  options.first(1);\n});\n",
                 "js/select/options.js": "define([], function () {});\n", "js/base.js": "define(function () {});\n",
                 "js/select/all.js": "define('select/cart', ['jquery', './options'], function ($, Options) {});\n"}     # all of them in one file
        self.assertEqual(self.links(files, ("import",)), {("js/select/cart.js", "js/select/options.js"), ("js/select/cart.js", "js/base.js"),
                                                         ("js/select/cart.js", "jquery")})


if __name__ == "__main__":
    unittest.main()
