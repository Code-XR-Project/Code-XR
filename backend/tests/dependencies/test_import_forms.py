"""What each language's own import statements add to the graph, and what must never look like one."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

from dependency_analysis_engine import analyze_dependencies, analyze_file_dependencies  # noqa: E402
from script_imports import _read_json  # noqa: E402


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
            for name, text in {"lib/money.js": "", "app/a.js": "import x from 'lib/money';\nimport y from '../lib/money';\n"}.items():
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

    def test_a_php_use_of_several_names(self):
        self.assertEqual(self.targets(
            "index.php", "<?php\nuse App\\Models\\{User, Shop\\Cart as C,\n  Tax, // why\n};\nuse function App\\{f, g};\nuse Lib\\{A, B};\n",
            "app/Models/User.php", "app/Models/Shop/Cart.php", "app/Models/Tax.php", "app/Models/Other.php"),
            {"app/Models/User.php", "app/Models/Shop/Cart.php", "app/Models/Tax.php", "App", "Lib"})

    def test_ruby_dart_and_a_python_list(self):
        self.assertEqual(self.targets("main.rb", "require 'json'\nrequire_relative 'lib/cart'\n", "lib/cart.rb"),
                         {"json", "lib/cart.rb"})
        self.assertEqual(self.targets("main.dart", "export 'cart.dart';\npart 'main.g.dart';\n", "cart.dart",
                                      "main.g.dart"), {"cart.dart", "main.g.dart"})
        self.assertEqual(self.targets("main.py", "import os, cart as c, sys  # and, more\n", "cart.py"),
                         {"os", "cart.py", "sys"})


class ModuleNameTests(ImportFormsCase):
    """An import is resolved by the rules of its language, never by a file that happens to have the name."""

    def edges_to(self, files, source):
        """What `source` reaches, the same in the graph of the folder and in its own."""
        whole = {target for origin, target in self.graph(files)[0] if origin == source}
        alone = {target for _origin, target in self.graph(files, source)[0]}
        self.assertEqual(whole, alone)
        return whole

    def test_a_python_package_is_not_a_file_with_its_last_or_first_name(self):
        files = {
            "shop/__init__.py": "", "shop/http/__init__.py": "", "shop/db/__init__.py": "",
            "shop/template/__init__.py": "", "shop/template/backends/__init__.py": "",
            "shop/template/backends/shop.py": "", "shop/serializers/__init__.py": "", "shop/serializers/json.py": "",
            "shop/views.py": "import json\nimport copy, collections.abc\nfrom shop.http import Response\nimport shop.db\n",
        }
        self.assertEqual(self.edges_to(files, "shop/views.py"),
                         {"json", "copy", "collections", "shop/http/__init__.py", "shop/db/__init__.py"})

    def test_a_python_module_imported_from_its_package(self):
        files = {
            "app/__init__.py": "", "app/urls.py": "from . import views, forms as f\nfrom .api import (\n    Error,  # a class\n"
                                                  "    users,\n)\nfrom app import settings\n",
            "app/views.py": "", "app/forms.py": "", "app/settings.py": "", "app/api/__init__.py": "", "app/api/users.py": "",
        }
        self.assertEqual(self.edges_to(files, "app/urls.py"),
                         {"app/views.py", "app/forms.py", "app/settings.py", "app/api/__init__.py", "app/api/users.py"})

    def test_python_source_roots_scripts_and_a_folder_inside_a_package(self):
        self.assertEqual(self.edges_to({
            "src/shop/__init__.py": "", "src/shop/cart.py": "", "tests/helpers.py": "",
            "tests/test_cart.py": "import helpers\nfrom shop import cart\nfrom shop.cart import Cart\n",
        }, "tests/test_cart.py"), {"tests/helpers.py", "src/shop/cart.py"})
        with tempfile.TemporaryDirectory() as folder:
            for name, text in {"shop/__init__.py": "", "shop/db/__init__.py": "", "shop/db/json.py": "",
                               "shop/db/models.py": "import json\nfrom shop.db import fields\nfrom shop.http import x\n",
                               "shop/db/fields.py": ""}.items():
                Path(folder, name).parent.mkdir(parents=True, exist_ok=True)
                Path(folder, name).write_text(text, encoding="utf-8")
            result = analyze_dependencies(str(Path(folder, "shop", "db")), recursive=True)
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        self.assertEqual({names[edge["target"]] for edge in result["edges"]}, {"json", "fields.py", "shop"})

    def test_a_python_package_from_outside_is_not_an_example_with_its_name(self):
        """Celery has examples/pydantic, and `import pydantic` in celery/app is not that one."""
        files = {
            "shop/__init__.py": "", "shop/app.py": "import pydantic\nimport redis.client\n",
            "examples/pydantic/__init__.py": "", "examples/pydantic/tasks.py": "from pydantic import BaseModel\n",
            "tests/fakes/redis/client.py": "", "tests/unit/test_app.py": "import redis.client\nimport lib_cart\n",
            "packages/cart/lib_cart/__init__.py": "",
        }
        self.assertEqual(self.edges_to(files, "shop/app.py"), {"pydantic", "redis"})
        self.assertEqual(self.edges_to(files, "tests/unit/test_app.py"),
                         {"tests/fakes/redis/client.py", "packages/cart/lib_cart/__init__.py"})

    def test_python_text_is_not_an_import(self):
        self.assertEqual(self.graph({"a.py": '"""\nimport os\nfrom the shop import a cart\n"""\nimport re\n'
                                             "CODE = '''\nimport sys\n'''\n"})[1], {"re"})

    def test_a_scoped_package_is_not_a_file_with_its_last_name(self):
        files = {
            "ui/Sidebar/common.ts": "", "ui/react.ts": "", "ui/path.ts": "", "ui/fs/promises.ts": "",
            "ui/App.ts": ("import a from '@acme/common';\nimport React from 'react';\nimport path from 'path';\n"
                          "import { readFile } from 'fs/promises';\nimport './missing/common';\n"),
        }
        self.assertEqual(self.edges_to(files, "ui/App.ts"), {"@acme", "react", "path", "fs", "./missing/common"})

    def test_aliases_of_tsconfig_and_packages_of_the_repository(self):
        files = {
            "tsconfig.base.json": '{ // the aliases\n "compilerOptions": {"paths": {"@lib/*": ["./packages/lib/src/*"],},},}',
            "packages/web/tsconfig.json": '{"extends": "../../tsconfig.base.json"}',
            "packages/lib/package.json": '{"name": "@acme/lib", "main": "./dist/index.js"}',
            "packages/lib/src/index.ts": "", "packages/lib/src/money.ts": "", "packages/lib/src/tax.ts": "",
            "packages/web/src/lib/cart/index.tsx": "",
            "packages/web/src/main.ts": ("import '@lib/money';\nimport { a } from '@acme/lib';\nimport '@acme/lib/tax';\n"
                                         "import { b } from '@/lib/cart';\nimport './late.js';\n"
                                         "const c = import(/* webpackChunkName: \"c\" */ './chunk');\n"),
            "packages/web/src/late.ts": "", "packages/web/src/late.css": "", "packages/web/src/chunk.ts": "",
        }
        self.assertEqual(self.edges_to(files, "packages/web/src/main.ts"), {
            "packages/lib/src/money.ts", "packages/lib/src/index.ts", "packages/lib/src/tax.ts",
            "packages/web/src/lib/cart/index.tsx", "packages/web/src/late.ts", "packages/web/src/chunk.ts"})

    def test_projects_that_reference_each_other_are_read_once(self):
        """Following the references of the references read a repository of 8 packages for 17 s, and one of 12 for hours."""
        count = 9
        files = {}
        for index in range(count):
            others = ", ".join(f'{{"path": "../p{other}"}}' for other in range(count) if other != index)
            files[f"packages/p{index}/tsconfig.json"] = f'{{"compilerOptions": {{"composite": true}}, "references": [{others}]}}'
            files[f"packages/p{index}/a.ts"] = "import x from 'y';\n"
        read = []

        def counted(path):
            read.append(path)
            return {} if len(read) > 500 else _read_json(path)

        with mock.patch("script_imports._read_json", counted):
            self.graph(files)
        self.assertLess(len(read), 100)

    def test_the_tsconfig_that_many_packages_extend_is_read_once(self):
        """An Nx repository has the aliases of all its packages in one file, which was read again for each of them."""
        files = {"tsconfig.base.json": '{"extends": ["./tsconfig.base.json"], "compilerOptions": {"baseUrl": ".", '
                                       '"paths": {"@shop/cart": ["packages/p1/a.ts"]}}}'}
        for index in range(20):
            files[f"packages/p{index}/tsconfig.json"] = '{"extends": ["../../tsconfig.base.json"]}'
            files[f"packages/p{index}/a.ts"] = "import x from '@shop/cart';\n"
        read = []

        def counted(path):
            read.append(path)
            return _read_json(path)

        with mock.patch("script_imports._read_json", counted):
            edges, _externals = self.graph(files)
        self.assertEqual(edges, {(f"packages/p{index}/a.ts", "packages/p1/a.ts") for index in range(20) if index != 1})
        self.assertEqual(len([path for path in read if path.endswith("tsconfig.base.json")]), 1)

    def test_the_aliases_of_a_tsconfig_that_only_lists_others(self):
        self.assertEqual(self.edges_to({
            "tsconfig.json": '{"files": [], "references": [{"path": "./tsconfig.node.json"}, {"path": "./tsconfig.app.json"}]}',
            "tsconfig.app.json": '{"compilerOptions": {"paths": {"#ui/*": ["./src/ui/*"]}}, "include": ["src"]}',
            "tsconfig.node.json": "{}", "src/main.ts": "import '#ui/button';\n", "src/ui/button.ts": "",
        }, "src/main.ts"), {"src/ui/button.ts"})

    def test_aliases_that_only_the_bundler_knows(self):
        """Vite, webpack, Nuxt and SvelteKit, without a tsconfig.json; each application of a repository has its own."""
        source = ("import App from '@/App.vue';\nimport '@/router';\nimport '~/store';\nimport { get } from '$lib/api.js';\n"
                  "import H from '@components/Header';\nimport { x } from '@mui/material';\n")
        app = {"main.js": source, "views/router.js": "", "App.vue": "", "router/index.js": "", "store.js": "", "lib/api.js": "",
               "components/Header.vue": "", "material.js": ""}
        files = {f"apps/{name}/src/{file}": text for name in "ab" for file, text in app.items()}
        for name in "ab":
            self.assertEqual(self.edges_to(files, f"apps/{name}/src/main.js"), {"@mui", *(
                f"apps/{name}/src/{file}" for file in (
                    "App.vue", "router/index.js", "store.js", "lib/api.js", "components/Header.vue"))})

    def test_the_imports_of_a_package_json(self):
        self.assertEqual(self.edges_to({
            "package.json": '{"name": "shop", "imports": {"#lib/*": "./src/lib/*.js", "#db": {"node": "./src/db.js"}}}',
            "src/main.js": "import '#lib/tax';\nimport '#db';\nimport '#other';\n", "src/lib/tax.js": "", "src/db.js": "",
        }, "src/main.js"), {"src/lib/tax.js", "src/db.js", "#other"})

    def test_an_include_reaches_the_header_and_not_the_source_beside_it(self):
        files = {
            "src/server.c": '#include "sds.h"\n#include "util.h"\n#include "config.h"\n#include <string.h>\n#include <vector>\n',
            "src/sds.c": "", "src/sds.h": "", "src/util.c": "", "deps/lib/util.h": "", "deps/lua/util.h": "",
            "src/config.c": "", "src/util.sh": "", "deps/lib/string.h": "", "src/vector.c": "",
        }
        self.assertEqual(self.edges_to(files, "src/server.c"),
                         {"src/sds.h", "deps/lib/util.h", "config", "string", "vector"})

    def test_a_file_is_only_reached_from_its_own_language(self):
        others = {"lib/shared.gd": "", "lib/shared.lua": "", "lib/helper.py": "", "lib/cart.sh": "", "lib/json.rb": ""}
        self.assertEqual(self.edges_to({"main.lua": 'local a = require("shared")\nlocal b = require("helper")\n', **others},
                                       "main.lua"), {"lib/shared.lua", "helper"})
        self.assertEqual(self.edges_to({"main.sh": '. "$DIR/lib/cart.sh"\n', **others}, "main.sh"), {"lib/cart.sh"})

    def test_a_dotted_import_is_not_a_file_with_its_first_or_last_word(self):
        self.assertEqual(self.edges_to({
            "app/Main.kt": "import okio.Buffer\nimport kotlin.jvm.JvmName\nimport okio.Sink\n",
            "lib/okio/Okio.kt": "", "lib/okio/Sink.kt": "", "build/jvm.kt": "",
        }, "app/Main.kt"), {"okio", "kotlin", "lib/okio/Sink.kt"})

    def test_a_namespace_that_the_folders_do_not_repeat(self):
        """Composer says that `Acme\\Shop` is src/, and a Kotlin project leaves the common root out of its folders."""
        self.assertEqual(self.edges_to({
            "src/Shop.php": ("<?php\nnamespace Acme\\Shop;\n\nuse Acme\\Shop\\Error\\Refused;\nuse Acme\\Shop\\Tax;\n"
                             "use Other\\Shop\\Price;\n"),
            "src/Error/Refused.php": "<?php\nnamespace Acme\\Shop\\Error;\n", "src/Tax.php": "<?php namespace Acme\\Shop;\n",
            "tests/Tax.php": "<?php\nnamespace Acme\\Tests;\n", "src/Price.php": "<?php\nnamespace Acme\\Shop;\n",
        }, "src/Shop.php"), {"src/Error/Refused.php", "src/Tax.php", "Other"})
        self.assertEqual(self.edges_to({
            "app/Main.kt": "package com.acme\n\nimport com.acme.data.Repo\nimport com.acme.data.Repo.Companion.open\nimport java.util.List\n",
            "app/data/Repo.kt": "package com.acme.data\n", "app/List.kt": "package com.acme\n",
        }, "app/Main.kt"), {"app/data/Repo.kt", "com", "java"})

    def test_rust_paths(self):
        source = ("use std::path::Path;\npub use crate::{\n    error::Error, // why\n    glob::{Glob as G, set::Set},\n};\n"
                  "use super::walk;\nuse my_matcher::Matcher;\nfn use_it() { let used = 1; }\n")
        files = {
            "crates/app/src/lib.rs": "", "crates/app/src/path.rs": "", "crates/app/src/error.rs": "",
            "crates/app/src/walk.rs": "", "crates/app/src/glob/mod.rs": "", "crates/app/src/glob/set.rs": "",
            "crates/app/src/cli.rs": source, "crates/matcher/src/lib.rs": "",
            "crates/matcher/Cargo.toml": '[package]\nversion = "1"\nname = "my-matcher"\n',
        }
        self.assertEqual(self.edges_to(files, "crates/app/src/cli.rs"), {
            "std", "crates/app/src/error.rs", "crates/app/src/glob/mod.rs", "crates/app/src/glob/set.rs",
            "crates/app/src/walk.rs", "crates/matcher/src/lib.rs"})

    def test_the_super_of_a_rust_module_inside_the_file_is_the_file(self):
        """`mod tests { use super::*; }`, in nearly every file of Rust, is no import of the lib.rs above it."""
        tests = "\n#[cfg(test)]\nmod tests {\n    use super::*;\n    use super::super::tax;\n    mod deep {\n        use super::super::Cart;\n    }\n}\n"
        files = {"src/lib.rs": "mod cart;\n" + tests, "src/tax.rs": "", "src/cart.rs": "use super::Shop;\n" + tests,
                 "src/main.rs": "use self::Args;\nuse crate::run;\n", "src/stock.rs": tests}
        self.assertEqual(self.edges_to(files, "src/stock.rs"), {"src/tax.rs"})
        self.assertEqual(self.edges_to(files, "src/cart.rs"), {"src/lib.rs", "src/tax.rs"})
        self.assertEqual(self.edges_to(files, "src/main.rs"), set())

    def test_dart_and_ruby_packages(self):
        self.assertEqual(self.edges_to({
            "pubspec.yaml": "name: shop\n", "lib/cart.dart": "", "lib/material.dart": "", "lib/http.cpp": "",
            "tool/main.dart": "import 'package:shop/cart.dart';\nimport 'package:flutter/material.dart';\n",
        }, "tool/main.dart"), {"lib/cart.dart", "flutter"})
        self.assertEqual(self.edges_to({
            "lib/shop.rb": "require 'json'\nrequire 'shop/cart'\n", "lib/shop/cart.rb": "", "lib/shop/json.rb": "",
        }, "lib/shop.rb"), {"json", "lib/shop/cart.rb"})

    def test_a_ruby_file_of_a_folder_is_not_a_library_with_its_name(self):
        """`require 'json'` in lib/shop/json/encoder.rb is the library, not lib/shop/json.rb; `require_relative` is a path."""
        self.assertEqual(self.edges_to({
            "lib/shop/json/encoder.rb": "require 'json'\nrequire_relative 'decoder'\nrequire_relative '../tax'\nrequire 'shop/tax'\n",
            "lib/shop/json.rb": "", "lib/shop/json/decoder.rb": "", "lib/shop/json/lib/decoder.rb": "", "lib/shop/tax.rb": "",
        }, "lib/shop/json/encoder.rb"), {"json", "lib/shop/json/decoder.rb", "lib/shop/tax.rb"})

    def test_a_lua_module_is_the_init_file_of_its_folder(self):
        self.assertEqual(self.edges_to({
            "lua/shop/init.lua": "", "lua/shop/cart/init.lua": "", "plugin/shop.lua": "",
            "lua/shop/main.lua": "local a = require('shop')\nlocal b = require 'shop.cart'\n",
        }, "lua/shop/main.lua"), {"lua/shop/init.lua", "lua/shop/cart/init.lua"})

    def test_a_header_out_of_the_analysed_folder_is_not_another_with_its_name(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in {"config.h": "", "src/main.c": '#include "../config.h"\n#include "../sub/util.h"\n',
                               "src/lib/config.h": "", "src/lib/sub/util.h": ""}.items():
                Path(folder, name).parent.mkdir(parents=True, exist_ok=True)
                Path(folder, name).write_text(text, encoding="utf-8")
            result = analyze_dependencies(str(Path(folder, "src")), recursive=True)
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        self.assertEqual({names[edge["target"]] for edge in result["edges"]}, {"../config.h", "lib/sub/util.h"})

    def test_a_go_import_on_one_line_may_have_an_alias(self):
        self.assertEqual(self.edges_to({
            "go.mod": "module example.com/shop\n", "stock/take.go": "", "main.go": 'package main\n\nimport s "example.com/shop/stock"\n',
        }, "main.go"), {"stock/take.go"})


class NameTests(ImportFormsCase):
    """A call or a base type is only a name: it reaches a file the source can use, not any file called so."""

    def named(self, files):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in files.items():
                target = Path(folder, name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            result = analyze_dependencies(folder, recursive=True)
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        return {(names[edge["source"]], names[edge["target"]], edge["kind"]) for edge in result["edges"]
                if edge["kind"] in ("call", "inheritance")}

    def test_a_call_only_reaches_an_imported_file(self):
        self.assertEqual(self.named({
            "admin/models.py": "", "generic/list.py": "", "run.sh": "", "shop/__init__.py": "", "shop/models.py": "",
            "shop/db/__init__.py": "",
            "shop/views.py": "from . import models, db\nmodels.Cart()\ndb.connect()\nlist(run())\n",
        }), {("shop/views.py", "shop/models.py", "call"), ("shop/views.py", "shop/db/__init__.py", "call")})
        self.assertEqual(self.named({
            "lib/error.ts": "", "lib/base.ts": "", "lib/path.ts": "",
            "app.ts": "import { Base } from './lib/base';\nimport path from 'path';\nclass A extends Base {}\n"
                      "class B extends Error {}\npath.join('a');\n",
        }), {("app.ts", "lib/base.ts", "inheritance"), ("app.ts", "Error", "inheritance")})

    def test_a_name_taken_from_a_package_reaches_the_file_that_gives_it(self):
        """`export * from './cart'` in an index.ts, an __init__.py that imports it, a Dart library that exports it."""
        self.assertEqual(self.named({
            "shop/index.ts": "export * from './cart';\nexport { tax } from './money';\nexport * from './url';\n",
            "shop/cart.ts": "", "shop/url.ts": "", "shop/money/index.ts": "export * from './tax';\n", "shop/money/tax.ts": "",
            "app.ts": ("import { Cart, tax as rate } from './shop';\nimport type { Url } from './shop';\n"
                       "class A extends Cart {}\nCart.open(rate());\nurl('a');\n"),
        }), {("app.ts", "shop/cart.ts", "inheritance"), ("app.ts", "shop/cart.ts", "call")})
        self.assertEqual(self.named({
            "shop/__init__.py": "from .cart import Cart\nfrom .list import ListView\n", "shop/cart.py": "", "shop/list.py": "",
            "main.py": "from shop import Cart, ListView\nCart()\nlist(range(3))\n",
        }), {("main.py", "shop/cart.py", "call")})
        self.assertEqual(self.named({
            "pubspec.yaml": "name: shop\n", "lib/shop.dart": "export 'src/base.dart';\n", "lib/src/base.dart": "",
            "lib/main.dart": "import 'package:shop/shop.dart';\nclass A extends Base {}\n",
        }), {("lib/main.dart", "lib/src/base.dart", "inheritance")})

    def test_a_base_class_is_of_the_file_it_is_imported_from_whatever_its_name(self):
        """As in Angular and NestJS: PageComponent is in page.component.ts, and OnInit is no package."""
        files = {
            "shared/page.component.ts": "export abstract class PageComponent {}\n", "shared/index.ts": "export class Rows {}\n",
            "app.ts": ("import { OnInit } from '@angular/core'\nimport { PageComponent } from './shared/page.component'\n"
                       "import { Rows as Base } from './shared'\nimport * as events from 'events'\n"
                       "export class A extends PageComponent implements OnInit {}\nclass B extends Base {}\n"
                       "class C extends events.EventEmitter {}\nclass D extends Error {}\n"),
        }
        self.assertEqual(self.named(files), {
            ("app.ts", "shared/page.component.ts", "inheritance"), ("app.ts", "shared/index.ts", "inheritance"),
            ("app.ts", "events", "inheritance"), ("app.ts", "Error", "inheritance")})
        for name in ("", "app.ts"):
            edges, externals = self.graph(files, *filter(None, [name]))
            self.assertEqual(externals, {"@angular", "events", "Error"})
            self.assertEqual({target for source, target in edges if source == "app.ts"},
                             {"shared/page.component.ts", "shared/index.ts", *externals})

    def test_a_base_class_of_a_file_named_with_underscores(self):
        """Dart always names them so, and most of C++: BasePage is in base_page.dart."""
        self.assertEqual(self.named({
            "pubspec.yaml": "name: shop\n", "lib/base_page.dart": "class BasePage {}\n", "lib/src/rows_view.dart": "class RowsView {}\n",
            "lib/widgets.dart": "export 'src/rows_view.dart';\n",
            "lib/home.dart": ("import 'package:shop/base_page.dart';\nimport 'widgets.dart';\n"
                              "class Home extends BasePage {}\nclass List extends RowsView {}\n"),
        }), {("lib/home.dart", "lib/base_page.dart", "inheritance"), ("lib/home.dart", "lib/src/rows_view.dart", "inheritance")})
        self.assertEqual(self.named({
            "util/base_thing.h": "class BaseThing {};\n", "other/far_thing.h": "class FarThing {};\n",
            "a.cc": '#include "util/base_thing.h"\nclass A : public BaseThing {};\nclass B : public FarThing {};\n',
        }), {("a.cc", "util/base_thing.h", "inheritance"), ("a.cc", "FarThing", "inheritance")})

    def test_a_name_behind_a_package_is_the_file_and_of_that_package(self):
        """As in NestJS: server/index.ts beside server/server.ts, and two packages that both have a `module`."""
        self.assertEqual(self.named({
            "net/index.ts": "export * from './server/index';\nexport * from './module/index';\n",
            "net/server/index.ts": "export * from './server';\n", "net/server/server.ts": "", "net/module/index.ts": "",
            "core/index.ts": "export * from './deep/index';\n", "core/deep/index.ts": "",
            "app.ts": "import { Server } from './net';\nimport { Module } from './core';\nclass A extends Server {}\nModule();\n",
        }), {("app.ts", "net/server/server.ts", "inheritance")})

    def test_a_piece_of_a_dart_library_uses_its_names(self):
        """What json_serializable and freezed write: `class _User implements User` is not of a package called User."""
        files = {"lib/user.dart": "part 'user.g.dart';\nclass User {}\n",
                 "lib/user.g.dart": "part of 'user.dart';\n\nclass _User implements User {}\nclass _Other extends User {}\n"}
        self.assertEqual(self.named(files), {("lib/user.g.dart", "lib/user.dart", "inheritance")})
        edges, externals = self.graph(files)
        self.assertEqual(edges, {("lib/user.dart", "lib/user.g.dart"), ("lib/user.g.dart", "lib/user.dart")})
        self.assertEqual(externals, set())

    def test_the_files_of_a_go_package_and_what_nuxt_imports(self):
        self.assertEqual(self.named({
            "go.mod": "module example.com/shop\n", "main.go": 'package main\n\nimport "errors"\n\nfunc main() {\n'
                                                              "\tserver := New()\n\tserver.Start()\n\terrors.New(\"a\")\n}\n",
            "server.go": "package main\n\nfunc New() *Server { return nil }\nfunc (s *Server) Start() {}\n", "errors.go": "package main\n",
            "other/server.go": "package other\n\nfunc (s *Server) Start() {}\n",
        }), {("main.go", "server.go", "call")})
        self.assertEqual(self.named({
            "web/nuxt.config.ts": "", "web/app/composables/useCart.ts": "export const useCart = () => 1\n",
            "web/utils/price.ts": "export default function (a) {}\n", "tool/utils/price.ts": "export default function (a) {}\n",
            "web/app/pages/index.vue": "<script setup>\nimport { ref } from 'vue'\nconst cart = useCart()\nprice(cart)\n</script>\n",
        }), {("web/app/pages/index.vue", "web/app/composables/useCart.ts", "call"),
             ("web/app/pages/index.vue", "web/utils/price.ts", "call")})

    def test_the_words_of_go_are_no_calls_of_the_files_beside(self):
        """`import (`, `const (` and `string(b)` are in every file of a package that has an import.go or a const.go."""
        self.assertEqual(self.named({
            "go.mod": "module example.com/shop\n", "import.go": "package main\n", "const.go": "package main\n", "string.go": "package main\n",
            "close.go": "package main\n", "slug.go": "package main\n\nfunc slug(a string) {}\n",
            "main.go": ('package main\n\nimport (\n\t"os"\n)\n\nconst (\n\ta = 1\n)\n\n'
                        'func main() {\n\tdefer close(ch)\n\tslug(string(b))\n}\n'),
        }), {("main.go", "slug.go", "call")})

    def test_the_package_in_the_first_folder_of_a_go_module(self):
        """A library has its main package beside go.mod: it is the shop.go there, and `shop.Open()` is a call of it."""
        files = {"go.mod": "module example.com/shop/v2\n", "admin.go": "package shop\n", "shop.go": "package shop\n",
                 "cmd/main.go": 'package main\n\nimport "example.com/shop/v2"\n\nfunc main() {\n\tshop.Open()\n}\n'}
        self.assertEqual(self.named(files), {("cmd/main.go", "shop.go", "call")})
        self.assertEqual(self.graph(files)[0], {("cmd/main.go", "shop.go")})
        del files["shop.go"]
        self.assertEqual(self.named(files), {("cmd/main.go", "admin.go", "call")})

    def test_a_language_without_imports_between_neighbours_still_uses_names(self):
        self.assertEqual(self.named({"Cart.java": "class Cart {}\n", "cart.sh": "", "A.java": "class A { void f() { Cart.total(); } }\n"}),
                         {("A.java", "Cart.java", "call")})
        self.assertEqual(self.named({"js/slug.js": "function slug(s) {}\n", "js/form.js": "slug('a');\n"}),
                         {("js/form.js", "js/slug.js", "call")})
        self.assertEqual(self.named({"base/actor.gd": "extends Node\n", "hero.gd": 'extends "res://base/actor.gd"\n'}),
                         {("hero.gd", "base/actor.gd", "inheritance"), ("base/actor.gd", "Node", "inheritance")})

    def test_the_library_of_lua_and_the_methods_of_a_value_are_no_files_of_the_project(self):
        self.assertEqual(self.named({
            "tools/string.lua": "function string.trim(text) end\n", "tools/table.lua": "", "tools/type.lua": "", "grid/add.lua": "",
            "slug.lua": "function slug(a) end\n",
            "main.lua": "print(string.format('%s', type(1)))\ntable.insert(items, 1)\ngrid:add(1)\nslug(1)\n",
            "page.lua": "string.trim('a')\n",
        }), {("main.lua", "slug.lua", "call"), ("page.lua", "tools/string.lua", "call")})
        self.assertEqual(self.named({
            "lib/Command/get.pm": "package Command::get;\n1;\n", "lib/slug.pm": "package slug;\n1;\n",
            "lib/App.pm": "package App;\nsub run { my $self = shift; $self->get('/'); slug(1); }\n1;\n",
        }), {("lib/App.pm", "lib/slug.pm", "call")})

    def test_a_function_of_shell_is_no_call_of_the_file_called_so(self):
        self.assertEqual(self.named({"lib/log.sh": "log() {\n  echo a\n}\n", "build.sh": "#!/bin/bash\n", "dev.sh": "log() {\n  echo b\n}\nbuild () {\n  log c\n}\nbuild\n"}),
                         set())

    def test_the_names_of_the_page_and_of_jquery_are_no_scripts_of_the_project(self):
        """`$.extend({}, a)` made a test called extend.js the fourth file of jQuery UI."""
        names = self.named({
            "js/extend.js": "var extend = 1;\n", "js/error.js": "", "js/date.js": "", "js/event.js": "", "js/it.js": "", "js/css.js": "",
            "js/map.js": "Map = Class.extend({});\n", "js/toggle.js": "$.fn.toggle = function () {};\n", "js/slug.js": "function slug(a) {}\n",
            "js/set.js": "var a = 1;\n",
            "js/main.js": "$('#a').css('b', $.extend({}, c)).toggle(1); new Map(1); slug(1); new Error('a'); Date.now(); new Set(1);\n"
                          "$('#a').on('click', function (event) { event.preventDefault(); });\n",
            "spec/main.js": "describe('a', function () { it('b', function () {}); });\n",
        })
        self.assertEqual(names, {("js/main.js", f"js/{name}.js", "call") for name in ("map", "toggle", "slug")})

    def test_what_a_file_of_lua_requires_says_what_a_name_is(self):
        """In Lite XL commands/core.lua had the calls to `core.log(` of 30 files, which are of core/init.lua."""
        self.assertEqual(self.named({
            "core/init.lua": "", "core/commands/core.lua": "", "tools/json.lua": "", "tools/it.lua": "", "tools/log.lua": "log = {}\n",
            "main.lua": 'local core = require "core"\nlocal json = require("cjson.safe") -- fast\n'
                        "core.log(1)\njson.encode(1)\nlog.info(1)\n",
            "spec/main_spec.lua": "describe('a', function() it('b', function() end) end)\n",
        }), {("main.lua", "core/init.lua", "call"), ("main.lua", "tools/log.lua", "call")})

    def test_a_module_of_javascript_without_imports_is_no_script_of_a_page(self):
        """The util.js that every file imports made a cycle of 174 files in pdf.js: `document.createElement(` was a call of document.js."""
        page = "function draw() { throw new Error(document.createElement('a')); }\n"
        files = {"src/document.js": "import { draw } from './util.js';\nexport class Document {}\n", "src/error.js": "",
                 "src/util.js": page + "export { draw };\n"}
        self.assertEqual(self.named(files), set())
        for text in ("module.exports = { draw };\n", "exports.draw = draw;\n", "export default draw;\n"):
            with self.subTest(text):
                self.assertEqual(self.named({**files, "src/util.js": page + text}), set())
        # A library for both: it is a script of the page too.
        both = "(function () {\n  if (typeof module !== 'undefined') {\n    module.exports = draw;\n  }\n  slug(1);\n})();\n"
        self.assertEqual(self.named({"js/slug.js": "function slug(s) {}\n", "js/draw.js": both}), {("js/draw.js", "js/slug.js", "call")})

    def test_a_variable_of_dart_is_no_file_that_a_library_exports(self):
        """The editor.dart of AppFlowy Editor, which only exports others, had the calls of 93 tests to `editor.pressKey(`."""
        self.assertEqual({edge for edge in self.named({
            "lib/shop.dart": "export 'src/editor.dart';\nexport 'src/cart.dart';\nexport 'src/slug.dart';\nexport 'src/text.dart';\n",
            "lib/src/editor.dart": "export 'cart.dart';\n", "lib/src/text.dart": "class Label {}\n",
            "lib/src/cart.dart": "class Cart {}\n", "lib/src/slug.dart": "Slug<T> slug<T>(T a) => a;\n",
            "test/cart_test.dart": "import '../lib/shop.dart';\nvoid main() { editor.pressKey(1); Text('a'); cart.add(1); slug('a'); }\n",
        }) if edge[2] == "call"}, {("test/cart_test.dart", "lib/src/cart.dart", "call"), ("test/cart_test.dart", "lib/src/slug.dart", "call")})

    def test_a_whole_package_of_scala_from_outside_is_no_file_called_so(self):
        """A hundred files of Gatling imported its Java.scala."""
        edges, outside = self.graph({
            "util/Java.scala": "package shop.util\nobject Java { def f = 1 }\n", "util/Text.scala": "package shop.util\nobject Text\n",
            "web/Main.scala": "package shop.web\nimport java.{ util => ju }\nimport java.lang.{ Long => JLong }\nimport scala._\n"
                              "import shop.util.{ Text }\nclass Main { val a = Text }\n"})
        self.assertEqual((edges, outside), ({("web/Main.scala", "util/Text.scala"), ("web/Main.scala", "java"), ("web/Main.scala", "scala")},
                                            {"java", "scala"}))

    def test_one_import_is_counted_once_in_the_graph_of_a_file(self):
        """Two of the patterns read `import a.b.C`: each import of Kotlin, Java or Swift counted as two."""
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "Main.kt").write_text("import shop.Cart\nimport kotlin.math.abs\nimport kotlin.math.max\n", encoding="utf-8")
            Path(folder, "Cart.kt").write_text("package shop\n", encoding="utf-8")
            result = analyze_file_dependencies(str(Path(folder, "Main.kt")), project_root=folder)
        names = {node["id"]: node["label"] for node in result["nodes"]}
        self.assertEqual({(names[edge["target"]], edge["occurrences"]) for edge in result["edges"]}, {("Cart.kt", 1), ("kotlin", 2)})

    def test_a_base_type_of_the_same_file_is_not_outside(self):
        cases = {
            "a.ts": "/* The class Far (which see) */\nclass Base<T> {}\ntype Shape = {};\nclass A extends Base<number> implements Shape {}\n"
                    "class B extends Far {}\n",
            "A.java": "class A extends Base implements Shape {}\nclass C extends Far {}\ninterface Shape {}\nabstract class Base\n{\n}\n",
            "a.cpp": "class Far;\nstruct Far *far;\nstruct Base {\n};\nclass A : public Base {};\nclass B : public Far {};\n"
                     "template <class Policy> struct C : Policy {};\n",
            "a.kt": "open class Base(val a: Int)\nclass A : Base(1)\nclass B : Far()\n",
        }
        for name, text in cases.items():
            with self.subTest(name):
                self.assertEqual(self.graph({name: text}), ({(name, "Far")}, {"Far"}))
                self.assertEqual(self.graph({name: text}, name), ({(name, "Far")}, {"Far"}))
        # Also when another file has the name.
        self.assertEqual(self.named({"A.java": cases["A.java"], "other/Base.java": "class Base {}\n"}), {("A.java", "Far", "inheritance")})

    def test_a_class_named_like_an_extension_is_not_a_file_name(self):
        self.assertEqual(self.graph({"app/shop/R.java": "", "Main.java": "import app.shop.R;\nimport app.shop.C;\n",
                                     "app/shop.c": ""})[0], {("Main.java", "app/shop/R.java"), ("Main.java", "app")})


class WholePackageTests(ImportFormsCase):
    """Imports of Java, Kotlin, Scala and C# that name no file: a function, or all of a package."""

    def reached(self, files, name):
        folder, one_file = (self.graph(files, chosen) for chosen in (None, name))
        found = {target for source, target in folder[0] if source == name}
        self.assertEqual({target for source, target in one_file[0] if source == name}, found)
        return found

    def test_a_kotlin_import_of_a_function_or_a_type_of_another_file(self):
        self.assertEqual(self.reached({
            "app/Main.kt": "package shop.app\n\nimport shop.ui.CartScreen\nimport shop.ui.total as sum\nimport shop.ui.Item.Companion.of\n"
                           "import shop.R\n\nfun main() = CartScreen()\n",
            "ui/Screens.kt": "package shop.ui\n\n@Composable\nfun CartScreen() {}\nprivate fun total() = 1\n",
            "ui/Extensions.kt": "package shop.ui\n\ninternal val <T : Any> List<T>.total: Int get() = size\n",
            "ui/Models.kt": "package shop.ui\n\n/* class Item */\ndata class Item(val a: Int)\n",
            "ui/Others.kt": "package shop.other\n\nfun CartScreen() {}\nfun a() {\n    class Item\n}\n",
        }, "app/Main.kt"), {"ui/Screens.kt", "ui/Extensions.kt", "ui/Models.kt", "shop"})

    def test_a_whole_package_reaches_the_files_whose_names_are_used(self):
        dto = {f"dto/{name}.java": f"package shop.dto;\npublic class {name} {{}}\n" for name in ("Order", "Line", "Unused", "Date")}
        self.assertEqual(self.reached({
            **dto, "app/Date.java": "package shop.app;\nclass Date {}\n",
            "app/Main.java": "package shop.app;\nimport shop.dto.*;\nimport java.util.*;\n"
                             "// Unused\nclass Main { Order o; Date d; String s = \"Unused\"; List<Line> l; }\n",
        }, "app/Main.java"), {"dto/Order.java", "dto/Line.java", "java"})
        self.assertEqual(self.reached({
            "Main.kt": "import http.*\nimport nothing.*\n\nfun main() { serve(8080) { reply() }; x.send(); twice() }\n",
            "Server.kt": "package http\n\nfun serve(port: Int, run: () -> Unit) {}\n",
            "Reply.kt": "package http\n\nfun String.send() {}\nfun twice() {}\n",
            "Twice.kt": "package other\n\nfun twice() {}\n",
        }, "Main.kt"), {"Server.kt", "nothing"})
        self.assertEqual(self.reached({
            "Main.scala": "import shop.dto.{Order, Line => L}\nimport shop.tools._\nclass Main { val o: Order = new L; Tool() }\n",
            "All.scala": "package shop.dto\n\ncase class Order()\nclass Line\n", "Tool.scala": "package shop.tools\nobject Tool\n",
        }, "Main.scala"), {"All.scala", "Tool.scala"})

    def test_a_string_with_the_start_of_a_comment_hides_nothing(self):
        self.assertEqual(self.reached({
            "Main.kt": "package app\n\nimport ui.*\n\nfun main() {\n    launch(\"image/*\")\n    CartScreen()\n    val q = '\"'; Item()\n}\n",
            "Screens.kt": "package ui\n\nval kinds = \"\"\"\n  */*\n\"\"\"\n// don't \"\nfun CartScreen() {}\n",
            "Item.kt": "package ui\n\nval all = \"/api/**\"\nclass Item\n",
        }, "Main.kt"), {"Screens.kt", "Item.kt"})
        self.assertEqual(self.reached({
            "Main.cs": "using Shop;\nclass Main { string a = @\"C:\\\", b = \"~/js/*\"; Cart c; string d = \"Unused\"; }\n",
            "Cart.cs": "namespace Shop;\nclass Cart { }\n", "Unused.cs": "namespace Shop;\nclass Unused { }\n",
        }, "Main.cs"), {"Cart.cs"})

    def test_a_type_in_several_files_is_the_one_with_its_name(self):
        self.assertEqual(self.reached({
            "Main.cs": "using Shop;\nclass Main { Cart c; }\n",
            "ui/Cart.Async.cs": "namespace Shop;\npartial class Cart { }\n", "ui/Cart.cs": "namespace Shop;\npartial class Cart { }\n",
        }, "Main.cs"), {"ui/Cart.cs"})
        self.assertEqual(self.reached({
            "app/Main.kt": "import io.Channel\n\nval c: Channel = Channel(1)\n",
            "io/Builders.kt": "package io\n\nfun Channel(size: Int): Channel = Real(size)\n",
            "io/Channel.kt": "package io\n\ninterface Channel\n",
        }, "app/Main.kt"), {"io/Channel.kt"})

    def test_a_using_of_csharp_is_a_namespace(self):
        self.assertEqual(self.reached({
            "App/Program.cs": "using Shop.Models;\nusing Shop.Setup;\nusing Shop.Empty;\nusing Shop.Web;\nnamespace Shop.App;\n"
                              "class Program { void Main() { var c = new Cart(); services.AddShop(); } }\n",
            "Models/All.cs": "namespace Shop.Models\n{\n    public class Item { }\n    public sealed record Cart(int A);\n}\n",
            "Setup/Extensions.cs": "namespace Shop.Setup;\npublic static class Extensions {\n"
                                   "    public static IServices AddShop(this IServices s) => s;\n}\n",
            "Empty/None.cs": "namespace Shop.Empty;\nclass None { }\n",
        }, "App/Program.cs"), {"Models/All.cs", "Setup/Extensions.cs", "Shop"})      # Shop.Web is not in the folder

    def test_a_using_inside_of_a_namespace_and_an_import_of_scala_begin_there(self):
        self.assertEqual(self.graph({
            "Page.cs": "using Web;\nnamespace Shop.App\n{\n    using Models;\n    using System;\n    using static Models.Cart;\n    class Page { Cart a; Site b; }\n}\n",
            "Models/Cart.cs": "namespace Shop.Models;\nclass Cart {}\n", "Web/Site.cs": "namespace Shop.Web;\nclass Site {}\n",
        }), ({("Page.cs", "Models/Cart.cs"), ("Page.cs", "Web"), ("Page.cs", "System")}, {"Web", "System"}))
        self.assertEqual(self.graph({
            "Git.scala": "package shop.util\nimport Folder._\nimport Text.*\nimport other._\nobject Git\n",
            "Folder.scala": "package shop.util\nobject Folder\n", "Text.scala": "package shop.util\nobject Text\n",
            "far/Other.scala": "package shop.far\nobject Other\n",
        }), ({("Git.scala", "Folder.scala"), ("Git.scala", "Text.scala"), ("Git.scala", "other")}, {"other"}))


class PhpGlobalNameTests(ImportFormsCase):
    def test_a_class_of_php_is_no_file_of_another_namespace(self):
        self.assertEqual(self.graph({
            "app/Errors/Exception.php": "<?php\nnamespace App\\Errors;\nclass Exception {}\n",
            "app/Models/Loggable.php": "<?php\nnamespace App\\Models;\ntrait Loggable {}\n",
            "app/Models/Cart.php": "<?php\nnamespace App\\Models;\nuse Exception;\nclass Cart {\n    use Loggable;\n}\n",
            "old/helper.php": "<?php\nclass Helper {}\n", "old/a.php": "<?php\nuse Helper;\n",
        }), ({("app/Models/Cart.php", "Exception"), ("app/Models/Cart.php", "app/Models/Loggable.php"),
              ("old/a.php", "old/helper.php")}, {"Exception"}))

    def test_a_trait_that_a_class_uses_is_the_one_imported_above(self):
        self.assertEqual(self.graph({
            "app/Concerns/Rated.php": "<?php\nnamespace App\\Concerns;\ntrait Rated {}\n",
            "app/Models/Song.php": "<?php\nnamespace App\\Models;\nuse App\\Concerns\\Rated;\nuse Laravel\\Scout\\Searchable as Found;\n"
                                   "class Song {\n    use Found;\n    use Rated;\n}\n",
        }), ({("app/Models/Song.php", "app/Concerns/Rated.php"), ("app/Models/Song.php", "Laravel")}, {"Laravel"}))


class OtherLanguagesTests(ImportFormsCase):
    """How Objective-C, Erlang, Godot, Fortran, Scala and Solidity name other files."""

    def edges(self, files):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in files.items():
                target = Path(folder, name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            result = analyze_dependencies(folder, recursive=True)
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        return {(names[edge["source"]], names[edge["target"]], edge["kind"]) for edge in result["edges"]}

    def test_an_import_of_objective_c(self):
        self.assertEqual(self.graph({"Cart.h": "#import <Foundation/Foundation.h>\n", "Kit/Item.h": "", "Old.h": "",
                                     "Cart.m": '#import "Cart.h"\n# import <Kit/Item.h>\n// #import "Old.h"\n'}),
                         ({("Cart.h", "Foundation"), ("Cart.m", "Cart.h"), ("Cart.m", "Kit/Item.h")}, {"Foundation"}))
        # Where `#` starts a comment, it is one.
        for extension, start in ((".rb", ""), (".php", "<?php\n"), (".sh", ""), (".R", ""), (".pl", ""), (".ps1", ""), (".gd", "")):
            with self.subTest(extension):
                self.assertEqual(self.graph({f"a{extension}": f'{start}# import "b{extension}"\n', f"b{extension}": ""}), (set(), set()))

    def test_a_call_of_erlang_names_its_module(self):
        self.assertEqual(self.edges({
            "src/app.erl": "-module(app).\nstart(X) -> store:get(X), lists:map(X), app:stop(), ?MODULE:stop().\n%% old:get()\n",
            "src/store.erl": "-module(store).\nget(X) -> X.\n", "src/old.erl": "-module(old).\n",
        }), {("src/app.erl", "src/store.erl", "call")})
        # The records of a module are in a header of the same name.
        self.assertEqual(self.edges({
            "src/app.erl": '-module(app).\n-include("store.hrl").\nstart(X) -> store:get(X).\n',
            "src/store.erl": "-module(store).\nget(X) -> X.\n", "include/store.hrl": "-record(item, {id}).\n",
        }), {("src/app.erl", "src/store.erl", "call"), ("src/app.erl", "include/store.hrl", "import")})

    def test_a_class_name_of_godot_is_known_in_every_script(self):
        self.assertEqual(self.edges({
            "core/actor_base.gd": "@icon(\"a.svg\") class_name Actor\nextends Control\n", "ui/control.gd": "extends Node\n",
            "hero.gd": 'extends Actor\nconst UI = preload("res://ui/control.gd")\nfunc f():\n\tActor.make()\n',
            "foe.gd": "class_name Foe extends Actor\n#var old = preload(\"res://hero.gd\")\n\t# load('res://hero.gd')\n",
        }), {("core/actor_base.gd", "Control", "inheritance"), ("ui/control.gd", "Node", "inheritance"),
             ("hero.gd", "core/actor_base.gd", "inheritance"), ("hero.gd", "core/actor_base.gd", "call"),
             ("hero.gd", "ui/control.gd", "require"), ("foe.gd", "core/actor_base.gd", "inheritance")})

    def test_two_scripts_that_a_line_of_godot_loads_are_two_arrows(self):
        self.assertEqual(self.edges({
            "a.gd": "", "b.gd": "", "c.gd": "", "old.gd": "",
            "main.gd": 'var all = [preload("res://a.gd"), preload("res://b.gd")]\n'
                       'var one = {"#fff": load("res://c.gd")}  # preload("res://old.gd")\n',
        }), {("main.gd", f"{name}.gd", "require") for name in "abc"})

    def test_a_class_name_in_a_template_declares_nothing(self):
        self.assertEqual(self.edges({
            "make.gd": 'extends Node\nvar t = \"\"\"\nclass_name Talk\"\"\" + name + \"\"\"Event\n\"\"\"\n',
            "use.gd": "func f():\n\tTalk.start()\n\tIcon.go()\n", "icon_file.gd": 'class_name Icon, "res://a.svg"\n',
        }), {("make.gd", "Node", "inheritance"), ("use.gd", "icon_file.gd", "call")})

    def test_a_module_of_fortran_is_not_the_name_of_its_file(self):
        self.assertEqual(self.graph({
            "kinds.f90": "module my_kinds\nend module my_kinds\n",
            "main.f90": "MODULE Shapes\n  USE MY_KINDS, ONLY: dp\nEND MODULE\nprogram p\n  use shapes\n"
                        "  use, intrinsic :: iso_c_binding\n  use mpi ! x\nend program\n",
        }), ({("main.f90", "kinds.f90"), ("main.f90", "iso_c_binding"), ("main.f90", "mpi")}, {"iso_c_binding", "mpi"}))

    def test_a_base_type_ends_where_its_arguments_start(self):
        self.assertEqual(self.graph({"Variant.scala": "abstract class Variant(a: Int)\n",
                                     "Chess.scala": "case object Chess\n    extends Variant(1)\n"})[0],
                         {("Chess.scala", "Variant.scala")})

    def test_a_conversion_of_solidity_calls_no_file(self):
        self.assertEqual(self.edges({
            "Address.sol": "library Address {}\n", "Price.sol": "function Price(uint a) pure returns (uint) { return a; }\n",
            "Token.sol": "contract Token { function f() public { g(address(this)); Price(1); } }\n",
        }), {("Token.sol", "Price.sol", "call")})
        self.assertEqual(self.edges({"require.lua": "", "main.lua": 'local a = require("socket")\n'}),
                         {("main.lua", "socket", "require")})


if __name__ == "__main__":
    unittest.main()
