"""What each language's own import statements add to the graph, and what must never look like one."""
import sys
import tempfile
import unittest
from pathlib import Path

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

from dependency_analysis_engine import analyze_dependencies, analyze_file_dependencies  # noqa: E402


class ImportFormsCase(unittest.TestCase):
    def graph(self, files, one_file=None):
        """(edges as (source, target) labels without calls, external labels) of a folder, or of one file in it."""
        with tempfile.TemporaryDirectory() as folder:
            for name, text in files.items():
                target = Path(folder, name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            if one_file:
                result = analyze_file_dependencies(str(Path(folder, one_file)), project_root=folder)
            else:
                result = analyze_dependencies(folder, recursive=True)
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        edges = {(names[edge["source"]], names[edge["target"]]) for edge in result["edges"]
                 if edge["kind"] not in ("call", "contains")}
        return edges, {node["label"] for node in result["nodes"] if node["external"]}


class NotAModuleTests(ImportFormsCase):
    def externals(self, name, text):
        return self.graph({name: text})[1]

    def test_keywords_are_not_modules(self):
        self.assertEqual(self.externals("A.java", "import static org.junit.Assert.*;\nimport java.util.List;\n"),
                         {"org", "java"})
        self.assertEqual(self.externals("a.cpp", "using namespace std;\nusing T = int;\nusing boost::any;\n"),
                         {"std", "boost"})
        self.assertEqual(self.externals("a.php", "<?php\nuse function App\\f;\nuse const Lib\\C;\n"), {"App", "Lib"})

    def test_a_csharp_using_declaration_is_not_an_import(self):
        source = ("using System;\nusing static Tools.Math;\nusing Json = Newton.Json;\nglobal using Company.Core;\n"
                  "class A { void F() {\n    using var s = Open();\n    using FileStream q = Open();\n} }\n")
        self.assertEqual(self.externals("A.cs", source), {"System", "Tools", "Newton", "Company"})

    def test_a_comment_declares_no_base_type(self):
        self.assertEqual(self.externals("a.go", "// Foo implements the Bar interface\n\n// class A extends B\ntype A int\n"),
                         set())
        self.assertEqual(self.externals("a.ts", "/**\n * A class that extends the base.\n */\n"
                                                "class A extends Base implements Shape {} // class X extends Y\n"),
                         {"Base", "Shape"})
        self.assertEqual(self.externals("a.py", '"""It implements the protocol."""\n# class A extends B\n'), set())


if __name__ == "__main__":
    unittest.main()
