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


class GoImportTests(ImportFormsCase):
    FILES = {
        "go.mod": "module example.com/shop\n\ngo 1.22\n",
        "main.go": ('package main\n\nimport (\n\t"errors" // from (the) library\n\tstock "example.com/shop/internal/stock"\n'
                    '\t_ "github.com/lib/pq"\n)\n\nfunc main() { stock.Take() }\n'),
        "internal/stock/take.go": 'package stock\n\nimport "example.com/shop/pkg/errors"\n\nfunc Take() {}\n',
        "internal/stock/a_test.go": "package stock\n",
        "pkg/errors/errors.go": "package errors\n",
    }
    EDGES = {("main.go", "internal/stock/take.go"), ("main.go", "errors"), ("main.go", "github"),
             ("internal/stock/take.go", "pkg/errors/errors.go")}

    def test_a_grouped_import_reaches_the_packages_of_the_module_and_no_others(self):
        # `errors` is the library's, although the project has an errors.go.
        self.assertEqual(self.graph(self.FILES), (self.EDGES, {"errors", "github"}))

    def test_the_graph_of_one_file_has_the_same_imports(self):
        edges, _externals = self.graph(self.FILES, "main.go")
        self.assertEqual(edges, {edge for edge in self.EDGES if edge[0] == "main.go"})

    def test_a_folder_inside_a_module_knows_its_module(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in self.FILES.items():
                target = Path(folder, name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text.replace("shop/pkg/errors", "shop/internal/audit"), encoding="utf-8")
            Path(folder, "internal/audit").mkdir()
            Path(folder, "internal/audit/audit.go").write_text("package audit\n", encoding="utf-8")
            result = analyze_dependencies(str(Path(folder, "internal")), recursive=True)
        self.assertEqual([edge["kind"] for edge in result["edges"]], ["import"])
        self.assertFalse(any(node["external"] for node in result["nodes"]))


class SourceRootTests(ImportFormsCase):
    """Imports that start at a source root and not at the analysed folder."""

    def test_a_java_import_reaches_its_class(self):
        root = "app/src/main/java/com/shop"
        edges, externals = self.graph({
            f"{root}/Main.java": ("import com.shop.cart.Cart;\nimport static com.shop.cart.Prices.total;\n"
                                  "import java.util.List;\nimport com.other.Cart;\nclass Main {}\n"),
            f"{root}/cart/Cart.java": "class Cart {}\n",
            f"{root}/cart/Prices.java": "class Prices {}\n",
        })
        self.assertEqual(edges, {(f"{root}/Main.java", f"{root}/cart/Cart.java"),
                                 (f"{root}/Main.java", f"{root}/cart/Prices.java"),
                                 (f"{root}/Main.java", "java"), (f"{root}/Main.java", "com")})
        self.assertEqual(externals, {"java", "com"})

    def test_a_python_package_is_its_init_file(self):
        edges, externals = self.graph({
            "src/shop/__init__.py": "",
            "src/shop/db/__init__.py": "",
            "src/shop/db/models.py": "import os.path\n",
            "src/shop/views.py": "from shop.db import connection\nfrom shop.db.models import Model\n",
        })
        self.assertEqual(edges, {("src/shop/views.py", "src/shop/db/__init__.py"),
                                 ("src/shop/views.py", "src/shop/db/models.py"), ("src/shop/db/models.py", "os")})
        self.assertEqual(externals, {"os"})

    def test_an_end_that_two_files_share_is_not_guessed(self):
        edges, _externals = self.graph({"a/lib/tool.py": "", "b/lib/tool.py": "", "main.py": "import x.lib\n"})
        self.assertEqual(edges, {("main.py", "x")})

    def test_one_edge_when_a_file_is_imported_in_two_ways(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in {"lib/money.js": "", "app/a.js": "import x from 'lib/money';\nimport y from './money';\n"}.items():
                Path(folder, name).parent.mkdir()
                Path(folder, name).write_text(text, encoding="utf-8")
            edges = analyze_dependencies(folder, recursive=True)["edges"]
        self.assertEqual([(edge["confidence"], edge["occurrences"]) for edge in edges], [("exact", 2)])


class OtherFormsTests(ImportFormsCase):
    def targets(self, name, text, *others):
        edges, _externals = self.graph({name: text, **{other: "" for other in others}})
        return {target for _source, target in edges}

    def test_javascript_reexports_and_dynamic_imports(self):
        text = ("export * from './cart';\nexport { a,\n  b } from './prices';\nexport type { T } from './types';\n"
                "const page = () => import('./page');\nexport const from = './no';\n")
        for extension in ("ts", "js"):
            files = [f"{name}.{extension}" for name in ("cart", "prices", "types", "page", "no")]
            self.assertEqual(self.targets(f"index.{extension}", text, *files), set(files[:-1]))

    def test_php_namespaces_and_included_files(self):
        self.assertEqual(self.targets(
            "index.php", "<?php\nuse App\\Models\\User;\nuse \\Monolog\\Logger;\nrequire_once __DIR__ . '/lib/db.php';\n"
            "include 'menu.php';\nrequire('foot.php');\n",
            "app/Models/User.php", "lib/db.php", "menu.php", "foot.php"),
            {"app/Models/User.php", "Monolog", "lib/db.php", "menu.php", "foot.php"})

    def test_ruby_dart_and_a_python_list(self):
        self.assertEqual(self.targets("main.rb", "require 'json'\nrequire_relative 'lib/cart'\n", "lib/cart.rb"),
                         {"json", "lib/cart.rb"})
        self.assertEqual(self.targets("main.dart", "export 'cart.dart';\npart 'main.g.dart';\n", "cart.dart",
                                      "main.g.dart"), {"cart.dart", "main.g.dart"})
        self.assertEqual(self.targets("main.py", "import os, cart as c, sys  # and, more\n", "cart.py"),
                         {"os", "cart.py", "sys"})


if __name__ == "__main__":
    unittest.main()
