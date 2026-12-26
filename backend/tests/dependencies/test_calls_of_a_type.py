"""Where nothing is imported by file, a call goes to the file that declares what it names, and not to one that is called so."""
import sys
import tempfile
import unittest
from pathlib import Path

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

from dependency_analysis_engine import analyze_dependencies  # noqa: E402


class CallsOfATypeTests(unittest.TestCase):
    def calls(self, files):
        with tempfile.TemporaryDirectory() as folder:
            for name, text in files.items():
                target = Path(folder, name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            result = analyze_dependencies(folder, recursive=True)
        names = {node["id"]: node.get("relativePath") or node["label"] for node in result["nodes"]}
        return {(names[edge["source"]], names[edge["target"]]) for edge in result["edges"] if edge["kind"] == "call"}

    def test_rails(self):
        self.assertEqual(self.calls({
            "config/initializers/i18n.rb": "I18n.enforce_available_locales = true\n",
            "app/models/user.rb": "class User < ApplicationRecord\nend\n",
            "app/models/line_item.rb": "class LineItem\n  def cost(x) = x\nend\n",
            "app/lib/tags.rb": "class Tags\nend\n", "app/lib/pub/tags.rb": "module Pub\n  class Tags\n  end\nend\n",
            "app/lib/render/file.rb": "class Render\n  class File\n  end\nend\n",
            "app/lib/pub.rb": "module Pub\nend\n",
            "app/controllers/cart_controller.rb": "class CartController\n  def show\n    I18n.t('a')\n    LineItem.where(a: 1)\n    user.save(1)\n"
                                                  "    Pub::Tags.new(1)\n    File.join('a')\n    Gem::Tags.new(1)\n  end\nend\n",
        }), {("app/controllers/cart_controller.rb", target)
             for target in ("app/models/line_item.rb", "app/models/user.rb", "app/lib/pub/tags.rb")})

    def test_laravel(self):
        self.assertEqual(self.calls({
            "app/Models/View.php": "<?php\nnamespace App\\Models;\nclass View {}\n", "config/session.php": "<?php\nreturn [];\n",
            "app/Models/User.php": "<?php\nnamespace App\\Models;\nclass User {}\n",
            "app/Jobs/Send.php": "<?php\nnamespace App\\Jobs;\nclass Send {}\n",
            "app/Http/CartController.php": "<?php\nnamespace App\\Http;\nuse App\\Models\\User;\nuse App\\Jobs;\nclass CartController {\n"
                                           "  function show() { session('a'); $u = new User(); new Jobs\\Send(1); return view('cart'); }\n}\n",
        }), {("app/Http/CartController.php", "app/Models/User.php"), ("app/Http/CartController.php", "app/Jobs/Send.php")})

    def test_java_and_csharp_take_the_type_of_their_own_module(self):
        self.assertEqual(self.calls({
            "admin/Order.java": "package a.admin;\nclass Order {}\n", "portal/Order.java": "package a.portal;\nclass Order {}\n",
            "portal/Config.java": "package a.portal;\nclass Config {}\n",
            "portal/Cart.java": "package a.portal;\nclass Cart { Order order; void f() { order.pay(1); new Order(2); config.get(3); } }\n",
        }), {("portal/Cart.java", "portal/Order.java")})
        self.assertEqual(self.calls({
            "App/Order.cs": "namespace Mobile;\nclass Order { }\n", "Domain/Orders.cs": "namespace Shop.Domain;\nclass Order { }\n",
            "Domain/Read.cs": "namespace Shop.Samples;\nclass Read { }\n",
            "Domain/Pay.cs": "namespace Shop.Domain;\nclass Pay { void F() { new Order(1); Read(2); } }\n",
        }), {("Domain/Pay.cs", "Domain/Orders.cs")})

    def test_kotlin_and_swift(self):
        self.assertEqual(self.calls({
            "ui/CartScreen.kt": "package ui\n@Composable\nfun CartScreen(a: Int) {}\n", "ui/Close.kt": "package ui\nclass Close\n",
            "ui/Main.kt": "package ui\nfun main() {\n  CartScreen(1)\n  x.y().close(2)\n}\n",
        }), {("ui/Main.kt", "ui/CartScreen.kt")})
        self.assertEqual(self.calls({
            "Font.swift": "extension Font {}\n", "Rows.swift": "struct CartRow {}\n",
            "View.swift": "struct CartView { var body: some View { CartRow(1).font(.title) } }\n",
        }), {("View.swift", "Rows.swift")})

    def test_c(self):
        self.assertEqual(self.calls({
            "src/shop.c": '#include "shop_alloc.h"\nint main(void) { return malloc(shop_alloc(8)); }\n',
            "src/shop_alloc.c": "void *shop_alloc(size_t size) {\n  return malloc(size);\n}\n", "src/shop_alloc.h": "void *shop_alloc(size_t);\n",
            "test/malloc.c": "int main(void) { return 0; }\n", "test/main.c": "int main(void) { return 0; }\n",
        }), {("src/shop.c", "src/shop_alloc.c")})
        self.assertEqual(self.calls({
            "a/Text.hpp": "class API Text\n{\n};\n", "demo/Text.cpp": "int main() {}\n",
            "b/Label.cpp": '#include "a/Text.hpp"\nvoid f() { Text text(1); text.draw(2); }\n',
        }), {("b/Label.cpp", "a/Text.hpp")})


if __name__ == "__main__":
    unittest.main()
