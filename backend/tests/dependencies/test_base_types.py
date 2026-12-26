"""Every base of a type is an arrow, and it goes to the file that declares it, whatever that file is called."""
import sys
import tempfile
import time
import unittest
from pathlib import Path

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

from dependency_analysis_engine import _extract_targets, analyze_dependencies, analyze_file_dependencies  # noqa: E402


def bases(text, language):
    return [(kind[:3], value) for kind, value, _ in _extract_targets(text, language) if kind in ("inheritance", "implementation")]


class DeclarationTests(unittest.TestCase):
    """Only the first base of a type was read, and only in the line of its name."""

    def check(self, language, text, inherits="", implements=""):
        self.assertEqual(sorted(bases(text, language), key=lambda base: base[0], reverse=True), [("inh", name) for name in inherits.split()]
                         + [("imp", name) for name in implements.split()])

    def test_all_the_bases_of_a_type(self):
        self.check("Java", "class A<T extends Z> extends B<T> implements C, d.D<E, F>\n{}", "B", "C d.D")
        self.check("Java", "interface A extends B, C<D> {}", "B C")
        self.check("Kotlin", "class A(x: Int) : B(x), C, D<E> by x {\n  val f: F\n}", "B C D")
        self.check("C#", "public sealed class A<T>(int x) : B<T>(x), C, d.D where T : Z {", "B C d.D")
        self.check("Swift", "final class A: B, C & D, @unchecked Sendable where T: Z {", "B C D Sendable")
        self.check("PHP", "final class A extends B implements C, \\D\\E { use F; }", "B", "C \\D\\E")
        self.check("TypeScript", "interface A extends B<{ id: string; }>, Omit<C, 'x'> {}", "B Omit")
        self.check("TypeScript", "class A<T extends object = {}> extends b.B<T> implements C, D {}", "b.B", "C D")
        self.check("Dart", "class A extends B<C> with D, _$E implements F, G {", "B", "D _$E F G")
        self.check("C++", "class A final : public B<int>, private n::C {", "B n::C")
        self.check("Scala", "case class A(x: Int) extends B(x) with C with D[E] {", "B", "C D")

    def test_the_parameters_of_the_constructor_are_in_other_lines(self):
        self.check("Kotlin", "internal class A @Inject constructor(\n    private val x: X = f(\")\"), // a : b\n    y: Y,\n) : B,\n    C {", "B C")
        self.check("C#", "class A(\n    int x)\n    : B(x)\n#if NET\n    , C\n#endif\n{", "B C")
        self.check("Scala", "final class A[F[_]: Sync](\n  x: Int\n)(implicit y: Y)\n  extends B(x)\n  with C {", "B", "C")
        self.check("Dart", "class A\n    extends B\n    implements C,\n        D {", "B", "C D")

    def test_other_types_than_classes(self):
        self.check("Kotlin", "object A : B()\nenum class C(x: Int) : D { E }\nclass F {\n  companion object : G\n}", "B D G")
        self.check("Swift", "enum A: String, B {\nextension C: D {}\nactor E: F {}\nprotocol G: H, I {}", "B D F H I")
        self.check("C#", "public record A(int X) : B(X), C;\npublic record struct D(int X) : E;\nenum F : byte { }", "B C E")
        self.check("Java", "record A(int x) implements B {}\nenum C implements D { E }", "", "B D")
        self.check("PHP", "enum A: string implements B {}\n$x = new class($y) extends C implements D {};", "C", "B D")
        self.check("JavaScript", "const A = class extends B {};\nfoo(class extends C {});", "B C")

    def test_what_declares_no_base(self):
        self.check("Kotlin", "class A\nval x: B = c\ndata class D(val e: E)\nfun f(): G {\nval k = A::class\nval z: Z")
        self.check("Swift", "class func a(b: C) {\nclass var d: E {\nfunc f(x: X)")
        self.check("C++", "struct a *b(int c) { return d ? e : f; }\nfor (struct a *x : list) {}\nstruct a x = {1};\nenum class G : int {")
        self.check("C++", "template <class T, class U> void f() { g<T> : h; }")
        self.check("TypeScript", "const s = 'the class name'; // class A extends B\nlet x = 'class foo' + (a ? b : c);")
        self.check("Go", "// Foo implements the Bar interface\n")

    def test_a_long_text_does_not_stop_the_project(self):
        for words in ("class ", "class a(", "class a<", "class a : ", "class a, ", "class a\n", "interface a extends b, "):
            for language in ("Kotlin", "C++", "TypeScript", "Scala", "Swift", "PHP"):
                with self.subTest(words=words, language=language):
                    start = time.process_time()
                    _extract_targets(words * 8000, language)
                    self.assertLess(time.process_time() - start, 8)


class FileOfBaseTests(unittest.TestCase):
    def edges(self, files, one_file=None):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in files.items():
                target = Path(folder, name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            result = (analyze_file_dependencies(str(Path(folder, one_file)), project_root=folder) if one_file
                      else analyze_dependencies(folder, recursive=True))
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        return {(names[edge["source"]], names[edge["target"]]) for edge in result["edges"]
                if edge["kind"] in ("inheritance", "implementation")}

    def test_kotlin(self):
        files = {
            "data/Contracts.kt": "package shop.data\ninterface Syncable\ninterface Store<T>\n",
            "data/CartStore.kt": "package shop.data\nclass CartStore(\n  val a: Int,\n) : Store<Int>, Syncable {\n}\n",
            "ui/CartScreen.kt": "package shop.ui\nimport shop.data.Syncable as Sync\nimport androidx.lifecycle.ViewModel\n"
                                "class CartScreen : ViewModel(), Sync, Closeable\n",
            # The project has a type called so, and this one is of another package that is not imported.
            "io/Closeable.kt": "package shop.io\ninterface Closeable\n",
        }
        self.assertEqual(self.edges(files), {
            ("data/CartStore.kt", "data/Contracts.kt"), ("ui/CartScreen.kt", "data/Contracts.kt"),
            ("ui/CartScreen.kt", "androidx"), ("ui/CartScreen.kt", "Closeable")})
        self.assertEqual(self.edges(files, "data/CartStore.kt"), {("data/CartStore.kt", "data/Contracts.kt")})

    def test_csharp(self):
        self.assertEqual(self.edges({
            "Core/Abstractions.cs": "namespace Shop.Core;\npublic interface IStore { }\npublic abstract class Entity { }\n",
            "Core/Items/Cart.cs": "namespace Shop.Core.Items;\npublic class Cart : Entity, IStore, IDisposable { }\n",
            "Web/Page.cs": "namespace Web;\npublic class Page : Shop.Core.Entity { }\n",
            "Api/Usings.cs": "global using Shop.Core;\n", "Api/Order.cs": "namespace Api;\npublic record Order(int Id) : IStore;\n",
        }), {("Core/Items/Cart.cs", "Core/Abstractions.cs"), ("Core/Items/Cart.cs", "IDisposable"),
             ("Web/Page.cs", "Core/Abstractions.cs"), ("Api/Order.cs", "Core/Abstractions.cs")})

    def test_swift(self):
        self.assertEqual(self.edges({
            "Net/Protocols.swift": "public protocol Endpoint: Sendable {}\npublic enum Space {}\nenum Own { case error\n  enum Error {} }\n",
            "Net/Accounts.swift": "enum Accounts: Endpoint {}\nextension Space.Item: Endpoint {}\nstruct Failure: Error {}\nstruct A: Space.B {}\n",
            "App/App.swift": "enum Version {}\n", "Main.swift": "import SwiftUI\n@main struct Main: App {}\n",
        }), {("Net/Protocols.swift", "Sendable"), ("Net/Accounts.swift", "Net/Protocols.swift"), ("Net/Accounts.swift", "Error"),
             ("Main.swift", "App")})

    def test_php_reads_the_namespace_and_the_uses(self):
        self.assertEqual(self.edges({
            "app/Model.php": "<?php\nnamespace App;\nuse Illuminate\\Database\\Eloquent\\Model as Eloquent;\n"
                             "abstract class Model extends Eloquent {}\n",
            "app/Cart.php": "<?php\nnamespace App;\nclass Cart extends Model implements \\JsonSerializable, Contracts\\Sellable {}\n",
            "app/Log.php": "<?php\nnamespace App;\nuse Illuminate\\Database\\Eloquent\\{Model, Builder};\nclass Log extends Model {}\n",
            "app/Contracts/all.php": "<?php\nnamespace App\\Contracts;\ninterface Other {}\ninterface Sellable {}\n",
            "old/class-shop-page.php": "<?php\nclass Shop_Page {}\n", "old/cart.php": "<?php\nclass Shop_Cart extends Shop_Page {}\n",
        }), {("app/Model.php", "Illuminate"), ("app/Cart.php", "app/Model.php"), ("app/Cart.php", "JsonSerializable"),
             ("app/Cart.php", "app/Contracts/all.php"),
             ("app/Log.php", "Illuminate"), ("old/cart.php", "old/class-shop-page.php")})

    def test_dart(self):
        self.assertEqual(self.edges({
            "lib/theme.dart": "part 'theme.g.dart';\nclass Style with _$Style {}\n",
            "lib/theme.g.dart": "part of 'theme.dart';\nmixin _$Style {}\nabstract class Palette {}\n",
            "lib/all.dart": "export 'theme.dart';\n",
            "lib/main.dart": "import 'all.dart' as all;\nimport 'package:flutter/widgets.dart';\n"
                             "class Dark extends all.Palette implements Widget {}\n",
        }), {("lib/theme.dart", "lib/theme.g.dart"), ("lib/main.dart", "lib/theme.g.dart"), ("lib/main.dart", "Widget")})

    def test_cpp_reaches_the_header_and_not_its_source(self):
        self.assertEqual(self.edges({
            "src/Context.cpp": '#include "Context.hpp"\n', "src/Context.hpp": "#pragma once\nclass SHOP_API Context\n{\n};\n",
            "src/Base.hpp": '#include "Context.hpp"\nnamespace a {\nstruct Reader {\n  struct Reporter {};\n};\n}\n',
            "src/Egl.hpp": '#include "Base.hpp"\nclass Egl : public Context, a::Reader::Reporter, std::vector<int> {};\n',
        }), {("src/Egl.hpp", "src/Context.hpp"), ("src/Egl.hpp", "src/Base.hpp"), ("src/Egl.hpp", "std")})

    def test_a_base_imported_in_java_is_of_its_package(self):
        self.assertEqual(self.edges({
            "a/Serializable.java": "package a;\ninterface Serializable {}\n",
            "b/Cart.java": "package b;\nimport java.io.Serializable;\nclass Cart implements Serializable, Runnable {}\n",
        }), {("b/Cart.java", "java"), ("b/Cart.java", "Runnable")})


if __name__ == "__main__":
    unittest.main()
