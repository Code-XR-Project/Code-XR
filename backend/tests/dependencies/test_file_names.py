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

    def test_a_file_that_only_has_the_name_is_reached_in_no_language(self):
        """Each one: who uses it, its file, a text that declares the name for others, and others that do not."""
        cases = {
            "Lua": ("main.lua", "Trigger(1)\n", "trigger.lua",
                    ["Trigger = Object:extend()\n", "function Trigger(a) end\n"],
                    ["local Trigger = {}\nreturn Trigger\n", "-- Trigger(1)\nother = 1\n", "---@meta\nTrigger = {}\n"]),
            "R": ("plot.R", "p <- scale.x(1)\n", "scale.x.R", ["scale.x <- function(a) a\n"], ["other <- function(a) scale.x(a)\n"]),
            "Perl": ("main.pl", "print total(1);\n", "total.pm", ["package Shop;\nsub total { 1 }\n1;\n"], ["package Shop::total;\n1;\n"]),
            "Solidity": ("Token.sol", "contract Token { function f() public { Math.max(1, 2); } }\n", "Math.sol",
                         ["library Math { function max(uint a, uint b) internal {} }\n"], ["contract Other {}\n"]),
            "Fortran": ("main.f", "      program p\n      call DGEMM(a)\n      end\n", "dgemm.f",
                        ["      SUBROUTINE DGEMM(A)\n      END\n"], ["*     DGEMM(A) is here.\n      SUBROUTINE OTHER(A)\n      END\n"]),
            "Go": ("main.go", "package main\n\nfunc main() {\n\tserver.Run()\n}\n", "server.go",
                   ["package main\n\nfunc (s *Server) Run() {}\n", "package main\n\nvar server = 1\n"],
                   ["package main\n", "package main\n\nfunc other() { Run() }\n"]),
            "a page": ("main.js", "cart(1);\n", "cart.js", ["function cart(a) {}\n", "(function () {\n  window.cart = 1;\n})();\n"],
                       ["var cart = 1;\n", "$('.cart').hide();\n", "export function cart(a) {}\n"]),
            "Nuxt": ("pages/index.vue", "<script setup>\nuseCart(1)\n</script>\n", "composables/useCart.ts",
                     ["export const useCart = () => 1\n", "export default () => 1\n"], ["export const other = 1\n"]),
            "Swift": ("App.swift", "let a = Cart(1)\n", "Cart.swift", ["struct Cart {}\n"], ["struct Other {}\n"]),
            "Godot": ("main.gd", "func f():\n\tCart.open()\n", "cart.gd", ["class_name Cart\n"], ["func open():\n\tpass\n"]),
            "Ruby": ("main.rb", "Cart.open(1)\n", "cart.rb", ["class Cart\n  def self.open(a) = a\nend\n"],
                     ["module Shop\n  class Cart\n    def self.open(a) = a\n  end\nend\n"]),
            "C": ("main.c", '#include "cart.h"\nint main() { return cart(1); }\n', "cart.c", ['#include "cart.h"\nint cart(int a) {\n  return a;\n}\n'],
                  ["int other(int a) {\n  return a;\n}\n"]),
        }
        for language, (user, text, file, declare, only_called) in cases.items():
            others = {"nuxt.config.ts": ""} if language == "Nuxt" else {"cart.h": "int cart(int a);\n"} if language == "C" else {}
            for content in declare:
                with self.subTest(language, declares=content):
                    self.assertIn((user, file), self.links({user: text, file: content, **others}))
            for content in only_called:
                with self.subTest(language, only_called=content):
                    self.assertNotIn((user, file), self.links({user: text, file: content, **others}))

    def test_what_is_written_about_a_function_calls_nothing(self):
        for user, text, file, content in (
                ("a.lua", "-- see trigger(1)\n", "trigger.lua", "function trigger(a) end\n"),
                ("a.R", "#' aes(x) is of scale\n", "aes.R", "aes <- function(x) x\n"),
                ("a.pl", "# total(1) of all\n", "total.pm", "sub total { 1 }\n"),
                ("a.go", "package main\n\n// Start (the first) is app.go.\n", "start.go", "package main\n\nfunc Start() {}\n"),
                ("a.js", "// cart(1) adds\n/**\n * cart(2)\n */\n", "cart.js", "function cart(a) {}\n"),
                ("a.erl", "% cart:add(1)\n", "cart.erl", "-module(cart).\n")):
            with self.subTest(user):
                self.assertEqual(self.links({user: text, file: content}, ("call",)), set())
        self.assertEqual(self.links({"a.js": "load('http://a.b/' + cart(1));\n", "cart.js": "function cart(a) {}\n"}), {("a.js", "cart.js")})

    def test_the_function_of_a_file_is_its_own_before_the_one_of_another(self):
        """LAPACK has an LSAME in two folders, and each `LOGICAL FUNCTION LSAME(` was a call of the other one."""
        for name, text in (("lsame.f", "      LOGICAL FUNCTION LSAME(A)\n      LSAME = LSAME(1)\n      END\n"),
                           ("sum.x.R", "sum.x <- function(a) sum.x(a)\n"), ("Cart.lua", "function Cart(a) return Cart(1) end\n")):
            with self.subTest(name):
                self.assertEqual(self.links({f"a/{name}": text, f"b/{name}": text}), set())

    def test_a_method_that_a_file_of_go_declares_is_no_call(self):
        """Gin: every `func (r JSON) Render(w http.ResponseWriter)` was a call of render.go."""
        files = {"render.go": "package render\n\nfunc Render() {}\n", "json.go": "package render\n\nfunc (r JSON) Render(w int) error {\n\treturn nil\n}\n"}
        self.assertEqual(self.links(files), set())
        self.assertEqual(self.links({**files, "json.go": "package render\n\nfunc other() error { return Render() }\n"}), {("json.go", "render.go")})

    def test_a_function_of_powershell_is_called_without_parentheses(self):
        self.assertEqual(self.links({"Install.ps1": "function Install { }\n", "Main.ps1": "# Install (all)\nWrite-Host 'Install (all)'\n"}), set())

    def test_what_a_script_adds_to_jquery_is_called_with_a_dot(self):
        """Bootstrap has `$.fn.alert`, and every page says `alert('Saved')`."""
        files = {"alert.js": "+function ($) {\n  $.fn.alert = Plugin\n}(jQuery);\n", "remove.js": "function remove(a) {}\n",
                 "a.js": "alert('a');\n$('#a').remove();\n", "b.js": "$('#b').alert('close');\n", "c.js": "remove(1);\n"}
        self.assertEqual(self.links(files), {("b.js", "alert.js"), ("c.js", "remove.js")})

    def test_what_a_script_asks_requirejs_for(self):
        """Select2, whose files are all `define([`, was a graph of names: options.js had the `$options.first(` of 19 files."""
        files = {"js/select/cart.js": "define(['jquery', './options', \"../base\"], function ($, Options) {\n  options.first(1);\n});\n",
                 "js/select/options.js": "define([], function () {});\n", "js/base.js": "define(function () {});\n",
                 "js/select/all.js": "define('select/cart', ['jquery', './options'], function ($, Options) {});\n"}     # all of them in one file
        self.assertEqual(self.links(files, ("import",)), {("js/select/cart.js", "js/select/options.js"), ("js/select/cart.js", "js/base.js"),
                                                         ("js/select/cart.js", "jquery")})

    def test_the_scripts_that_a_project_of_godot_loads_for_all(self):
        files = {"game/project.godot": '[application]\nconfig/name="a"\n\n[autoload]\n\nMusic="*res://src/music.gd"\n\n[input]\n',
                 "game/src/music.gd": "func play():\n\tpass\n", "game/main.gd": "func f():\n\tMusic.play()\n",
                 "other/project.godot": "", "other/main.gd": "func f():\n\tMusic.play()\n"}
        self.assertEqual({link for link in self.links(files) if link[1].endswith(".gd")}, {("game/main.gd", "game/src/music.gd")})

    def test_a_module_or_package_is_no_file_called_so(self):
        """`import Account` of Swift is a target with its folder, and `library(shop)` of R what is installed."""
        kinds = ("import", "require")
        self.assertEqual(self.links({"App/Main.swift": "import Account\n", "App/Views/Account.swift": "struct Account {}\n"}, kinds), {("App/Main.swift", "Account")})
        self.assertIn(("App/Main.swift", "Sources/Account/Account.swift"),
                      self.links({"App/Main.swift": "import Account\n", "Sources/Account/Account.swift": "struct Account {}\n"}, kinds))
        self.assertEqual(self.links({"a.R": "library(shop)\n", "tests/shop.R": ""}, kinds), {("a.R", "shop")})
        self.assertEqual(self.links({"a.pl": "use Config;\n", "lib/Shop/Config.pm": "package Shop::Config;\n1;\n"}, kinds), {("a.pl", "Config")})
        self.assertEqual(self.links({"a.pl": "use Config;\n", "lib/Config.pm": "package Config;\n1;\n"}, kinds), {("a.pl", "lib/Config.pm")})

    def test_a_class_of_objective_c_has_a_base_that_the_prefix_header_brings(self):
        """No file says where BasePage is from: the .pch does, that is before each one. A class has one declaration in a program."""
        base = {"Base/BasePage.h": "@interface BasePage : NSObject\n@end\n", "Base/BasePage.m": '#import "BasePage.h"\n@implementation BasePage\n@end\n',
                "Cart.h": "class Cart {\n};\n"}
        self.assertEqual(self.links({**base, "Home.h": "@interface Home : BasePage\n@end\n", "Home.m": '#import "Home.h"\n@implementation Home\n@end\n',
                                     "Test.m": "@interface Test : BasePage <Other>\n@end\n@implementation Test\n@end\n",
                                     "Shop.h": "class Shop : public Cart {\n};\n"}, ("inheritance",)),
                         {("Home.h", "Base/BasePage.h"), ("Test.m", "Base/BasePage.h"), ("Base/BasePage.h", "NSObject"), ("Shop.h", "Cart")})

    def test_what_a_class_of_perl_extends_is_loaded_with_it(self):
        """`extends 'Shop::Cart';` of Moo and Moose needs no `use Shop::Cart;` before."""
        self.assertEqual(self.links({
            "lib/Shop/Cart.pm": "package Shop::Cart;\nuse Moo;\n1;\n", "lib/Shop/Tiny.pm": "package Shop::Tiny;\n1;\n",
            "lib/Shop/Order.pm": "package Shop::Order;\nuse Moo;\nextends 'Shop::Cart';\n1;\n",
            "lib/Shop/Other.pm": "package Shop::Other;\nuse Moo;\nextends 'Exporter::Tiny';\n1;\n"}, ("inheritance",)),
            {("lib/Shop/Order.pm", "lib/Shop/Cart.pm"), ("lib/Shop/Other.pm", "Exporter")})

    def test_a_module_of_perl_is_the_file_with_its_whole_path(self):
        """All that Dancer2 uses of Dancer2::Core:: was of its Core.pm, the first file of the project."""
        files = {"lib/Shop/Core.pm": "package Shop::Core;\n1;\n", "lib/Shop/Core/Types.pm": "package Shop::Core::Types;\n1;\n",
                 "lib/Shop/Web.pm": "package Shop::Web;\nuse Shop::Core::Types;\nuse Shop::Core::Gone;\nextends 'Shop::Core::Types';\n1;\n"}
        self.assertEqual(self.links(files, ("import",)), {("lib/Shop/Web.pm", "lib/Shop/Core/Types.pm"), ("lib/Shop/Web.pm", "Shop")})
        self.assertEqual(self.links(files, ("inheritance",)), {("lib/Shop/Web.pm", "lib/Shop/Core/Types.pm")})

    def test_a_constant_of_ruby_inside_of_a_module_is_seen_with_it_or_where_it_is_included(self):
        files = {"lib/site.rb": "module Jekyll\n  class Site\n    def read(a) = a\n  end\nend\n",
                 "lib/page.rb": "module Jekyll\n  class Page\n    def f = Site.new\n  end\nend\n",
                 "lib/other.rb": "class Other\n  def f = Site.new\nend\n", "test/a.rb": "class A\n  include Jekyll\n  def f = Site.new\nend\n"}
        self.assertEqual(self.links(files), {("lib/page.rb", "lib/site.rb"), ("test/a.rb", "lib/site.rb")})

    def test_a_variable_of_ruby_is_only_of_the_type_that_has_the_method(self):
        """Homebrew: any `path.join` was a call of the class Path of one script."""
        files = {"path.rb": "class Path\n  attr_reader :parts\n  def shorten(a) = a\nend\n", "a.rb": "path = b\npath.join(1)\n",
                 "b.rb": "@path.shorten(1)\n",
                 "c.rb": "def c(path) = path.parts.each(1)\n"}
        self.assertEqual(self.links(files), {("b.rb", "path.rb"), ("c.rb", "path.rb")})
        files["path.rb"] = "class Path < Pathname\n  def shorten(a) = a\nend\n"     # it does not say what it has
        self.assertIn(("a.rb", "path.rb"), self.links(files))
        files["path.rb"] = "module Path\n  extend T::Helpers\n  include Helpers\n  def f = 1\nend\n"     # and nothing is a module
        self.assertNotIn(("a.rb", "path.rb"), self.links(files))

    def test_a_variable_of_ruby_may_be_of_a_type_in_a_module_that_the_file_names(self):
        """Solidus: the `order.update(` of a test is of Spree::Order, whatever is around it."""
        files = {"app/order.rb": "module Spree\n  class Order < Base\n    def f = 1\n  end\nend\n",
                 "a.rb": "def f(order) = order.update(1)\n", "b.rb": "Spree::Config\ndef f(order) = order.update(1)\n"}
        self.assertEqual({link for link in self.links(files) if link[1].endswith(".rb")}, {("b.rb", "app/order.rb")})

    def test_what_no_file_says_what_it_is_is_no_variable_of_ruby(self):
        """The Page < ApplicationRecord of Forem had the `page.evaluate_script(` of 48 tests, which is of Capybara."""
        files = {"app/page.rb": "class Page < ApplicationRecord\n  def f = 1\nend\n", "spec/a_spec.rb": "it 'a' do\n  page.find(1)\nend\n"}
        self.assertEqual({link for link in self.links(files) if link[1].endswith(".rb")}, set())
        declares = {**files, "app/page.rb": files["app/page.rb"].replace("def f", "def find")}
        self.assertIn(("spec/a_spec.rb", "app/page.rb"), self.links(declares))
        for named in ("page = create(:page)", "@page", "a, page = b", "pages.each { |page| f }", "let!(:page) { a }", "let_it_be(:page) { a }", "def f(page)"):
            with self.subTest(named):
                files["spec/a_spec.rb"] = f"{named}\nit 'a' do\n  page.find(1)\nend\n"
                self.assertIn(("spec/a_spec.rb", "app/page.rb"), self.links(files))


if __name__ == "__main__":
    unittest.main()
