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
            "app/controllers/cart_controller.rb": "class CartController\n  def show(user)\n    I18n.t('a')\n    LineItem.where(a: 1)\n    user.save(1)\n"
                                                  "    Pub::Tags.new(1)\n    File.join('a')\n    Gem::Tags.new(1)\n  end\nend\n",
        }), {("app/controllers/cart_controller.rb", target)
             for target in ("app/models/line_item.rb", "app/models/user.rb", "app/lib/pub/tags.rb")})

    def test_a_constant_of_ruby_that_is_another_one(self):
        """Fastlane says `UI = FastlaneCore::UI` once in each of its modules, and 300 files call `UI.message`."""
        files = {
            "core/ui.rb": "module Core\n  class UI\n    def self.message(a) = a\n  end\nend\n",
            "lane/module.rb": "module Lane\n  UI = Core::UI # short\n  Client = Faraday\n  Loop = Loop\nend\n",
            "lane/run.rb": "module Lane\n  class Run\n    def go\n      UI.message(1)\n      Client.new(1)\n      Loop.new(1)\n    end\n  end\nend\n",
            "client.rb": "class Client\nend\n", "far.rb": "Lane::UI.message(1)\n",
            "lane/text.rb": "module Lane\n  def f(ui)\n    ui.message(1)\n  end\nend\n", "other.rb": "module Other\n  UI.message(1)\nend\n",
        }
        self.assertEqual(self.calls(files), {("lane/run.rb", "core/ui.rb"), ("far.rb", "core/ui.rb")})

    def test_a_constant_of_ruby_from_the_top_is_not_the_one_of_the_module(self):
        """Sidekiq has a Process of its own, and asks `::Process` for the time."""
        self.assertEqual(self.calls({
            "api.rb": "module Kiq\n  class Process\n  end\nend\n", "top.rb": "class Top\nend\n", "kiq/top.rb": "module Kiq\n  class Top\n  end\nend\n",
            "a.rb": "module Kiq\n  class A\n    ::Process.clock(1)\n    ::Top.new(1)\n  end\nend\n",
            "b.rb": "module Kiq\n  class B\n    Process.new(1)\n    ::Kiq::Top.new(1)\n  end\nend\n",
        }), {("a.rb", "top.rb"), ("b.rb", "api.rb"), ("b.rb", "kiq/top.rb")})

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

    def test_a_csharp_project_opens_namespaces_for_all_its_files(self):
        self.assertEqual(self.calls({
            "src/Shop/Shop.csproj": '<Project>\n  <ItemGroup>\n    <Using Include="Shop.Utils" />\n    <!-- <Using Include="Shop.Old" /> -->\n'
                                    '    <Using Remove="Shop.Gone" />\n  </ItemGroup>\n</Project>\n',
            "Directory.Build.props": '<Project>\n<ItemGroup><Using Static="false"\n  Include="Shop.Money;Shop.Text"/></ItemGroup>\n</Project>\n',
            "src/Shop/Utils/Guard.cs": "namespace Shop.Utils;\nstatic class Guard { }\n",
            "src/Shop/Old/Trace.cs": "namespace Shop.Old;\nstatic class Trace { }\n",
            "src/Shop/Gone/Clock.cs": "namespace Shop.Gone;\nstatic class Clock { }\n",
            "src/Money/Price.cs": "namespace Shop.Money;\nclass Price { }\n",
            "src/Shop/Orders/Order.cs": "namespace Shop.Orders;\nclass Order { void F() { Guard.NotNull(1); new Price(2); Trace.Say(3); Clock.Now(4); } }\n",
            "src/Web/Page.cs": "namespace Web;\nclass Page { void F() { Guard.NotNull(1); new Price(2); } }\n",
        }), {("src/Shop/Orders/Order.cs", "src/Shop/Utils/Guard.cs"), ("src/Shop/Orders/Order.cs", "src/Money/Price.cs"),
             ("src/Web/Page.cs", "src/Money/Price.cs")})

    def test_a_type_of_csharp_inside_of_another_is_not_of_the_whole_namespace(self):
        """`class Sdl {` of MonoGame, with a Rectangle and an Attribute inside, was the first of its Fan-In."""
        files = {
            "SDL2.cs": "internal static class Sdl\n{\n    public struct Rectangle { public int X; }\n    public enum Kind { A = '{' }\n"
                       "    public class Attribute\n    {\n    }\n}\n",
            "Shop.cs": "namespace Shop\n{\n    public record Line(int Id);\n    public partial class Cart\n    {\n        public class Item { }\n    }\n"
                       "    public class Total { }\n}\n",
            "Cart.cs": "namespace Shop;\npublic partial class Cart { object F() { return new Item(1); } }\n",
            "Page.cs": "using System;\nusing System.Drawing;\nnamespace Shop;\nclass PageAttribute : Attribute { object F() { return new Rectangle(1, 2); } }\n",
            "Text.cs": "namespace Shop;\nclass Text { object F() { return new Item(1); } }\n",
            "Area.cs": "namespace Shop;\nclass Area { object F() { new Total(1); new Line(2); return new Sdl.Rectangle(1); } }\n",
            "Fast.cs": "using static Sdl;\nclass Fast { object F() { return new Rectangle(1); } }\n",
        }
        self.assertEqual(self.calls(files), {("Cart.cs", "Shop.cs"), ("Area.cs", "Shop.cs"), ("Area.cs", "SDL2.cs"), ("Fast.cs", "SDL2.cs")})

    def test_a_using_of_csharp_inside_of_a_namespace_begins_there(self):
        """FluentValidation writes `using Internal;` after its `namespace FluentValidation;`. Before it, that is one from outside."""
        cart = {"Internal/Cart.cs": "namespace Shop.Internal;\npublic class Cart {}\n"}
        for text in ("namespace Shop.Web;\nusing System;\nusing Internal;\nclass Page { object a = new Cart(); }\n",
                     "namespace Shop {\n    using Internal;\n    class Page { object a = new Cart(); }\n}\n"):
            self.assertEqual(self.calls({"Page.cs": text, **cart}), {("Page.cs", "Internal/Cart.cs")}, text)
        self.assertEqual(self.calls({"Page.cs": "using Internal;\nnamespace Shop.Web;\nclass Page { object a = new Cart(); }\n", **cart}), set())

    def test_a_type_of_csharp_after_two_ways_to_begin_another_is_not_inside_of_it(self):
        self.assertEqual(self.calls({
            "Json.cs": "namespace Shop;\npublic class Json\n{\n#if NET8_0_OR_GREATER\n    void Write(Span<char> a) {\n#else\n    void Write(string a) {\n#endif\n"
                       "    }\n}\npublic class JsonError { }\n",
            "Page.cs": "namespace Shop;\nclass Page { void F() { throw new JsonError(1); } }\n",
        }), {("Page.cs", "Json.cs")})

    def test_a_partial_class_is_of_the_file_with_its_name(self):
        files = {
            "Shop/Policy.cs": "namespace Shop;\npublic abstract partial class Policy { }\n",
            "Shop/Cache/CacheSyntax.cs": "namespace Shop;\npublic partial class Policy { }\n",
            "Shop/Cache/CachePolicy.cs": "namespace Shop.Cache;\nclass CachePolicy { void F() { Policy.Wrap(1); } }\n",
        }
        self.assertEqual(self.calls(files), {("Shop/Cache/CachePolicy.cs", "Shop/Policy.cs")})
        whole = {name: text.replace("partial ", "") for name, text in files.items()}     # two projects with the same names
        self.assertEqual(self.calls(whole), {("Shop/Cache/CachePolicy.cs", "Shop/Cache/CacheSyntax.cs")})

    def test_a_method_of_what_a_call_gives_is_no_function_nor_type(self):
        self.assertEqual(self.calls({
            "strings.h": "std::string ToString(int value);\nbool any_of(int value);\nint now();\n",
            "strings.cpp": '#include "strings.h"\nstd::string ToString(int value) {\n}\nbool any_of(int value) {\n}\nint now() {\n}\n',
            "main.cpp": '#include "strings.h"\nint main() { return hash(1).ToString() + std::any_of(2) + std::chrono::clock::now(); }\n',
            "util.cpp": '#include "strings.h"\nint run() { return util::ToString(3); }\n',
        }), {("util.cpp", "strings.cpp")})
        self.assertEqual(self.calls({
            "Retry.cs": "namespace Shop;\nclass Retry { }\n",
            "Main.cs": "namespace Shop;\nclass Main { void F() { Handle(1).Retry(3); } }\n",
        }), set())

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

    def test_a_function_of_c_is_of_the_file_with_its_body(self):
        self.assertEqual(self.calls({
            "include/shop/cart.h": "/* total() */\n#ifdef __cplusplus\nextern \"C\" {\n#endif\nstruct cart;\nint cart_total(struct cart *);\n"
                                   "  void cart_log(const char *format, ...) printf_like(1, 2);\nint cart_open(void);\n",
            "src/basket.c": '#include "shop/cart.h"\n\nint\ncart_total(struct cart *cart)\n{\n  return size(cart);\n}\n'
                            "static int size(struct cart *cart) { return 1; }\n",
            "src/messages.c": '#include "shop/cart.h"\nvoid cart_log(const char *format, ...) {\n}\n',
            "src/other.c": "int size(void) {\n  return 2;\n}\nint cart_open(void) {\n  return 3;\n}\n",
            "src/main.c": '#include "shop/cart.h"\n/* see cart_open() */\nint main(void) {\n  cart_log("size(1)");\n  item->cart_open(1);\n'
                          "  return cart_total(0) + size(1);\n}\n",
            "test/mock.c": "static int cart_total(struct cart *cart) { return 0; }\nint run(void) { return cart_total(0); }\n",
        }), {("src/main.c", "src/basket.c"), ("src/main.c", "src/messages.c")})

    def test_a_method_of_a_class_of_cpp_is_no_function(self):
        """`Global::get(` made the Version.h of Mumble its first file, with 118 instead of 31."""
        self.assertEqual(self.calls({
            "Version.h": "namespace Version {\nconstexpr int get() {\n  return 1;\n}\n}\n",
            "text.h": "namespace shop::text {\nint trim(int a);\n}\n",
            "text.cpp": '#include "text.h"\nnamespace shop::text {\nint trim(int a) {\n  return a;\n}\n}\n',
            "Global.h": '#include "Version.h"\nclass Global {\n  static Global &get();\n};\n',
            "Audio.cpp": '#include "Global.h"\n#include "text.h"\nint f() { return Global::get().a + Box<int>::get() + QFile::trim(1); }\n',
            "Reader.cpp": '#include "text.h"\nint g() { return shop::text::trim(1); }\n',
            "Main.cpp": '#include "Global.h"\nint main() { return Version::get(); }\n',
        }), {("Main.cpp", "Version.h"), ("Reader.cpp", "text.cpp"), ("Audio.cpp", "Global.h")})

    def test_the_constant_of_ruby_is_the_one_that_the_modules_around_see(self):
        self.assertEqual(self.calls({
            "app/models/user.rb": "class User < ApplicationRecord\nend\n",
            "app/services/search/user.rb": "module Search\n  class User\n  end\nend\n",
            "app/services/ai/result.rb": "module Ai\n  class Result\n  end\nend\n",
            "app/services/orders/send.rb": "module Orders\n  class Send\n    def call(user, result)\n      user.save(1)\n"
                                           "      result.keep(1)\n    end\n  end\nend\n",
            "app/services/search/all.rb": "module Search\n  class All\n    def call = User.first\n  end\nend\n",
            "app/services/people.rb": "class People\n  def call = User.active.first\n  # Ai::Result.new\n  TEXT = 'Ai::Result.new'\nend\n",
        }), {("app/services/orders/send.rb", "app/models/user.rb"), ("app/services/people.rb", "app/models/user.rb"),
             ("app/services/search/all.rb", "app/services/search/user.rb")})

    def test_a_module_of_ruby_opened_only_around_others_is_of_nobody(self):
        self.assertEqual(self.calls({
            "config/initializers/console.rb": "module Rails\n  # For the console.\n  module ConsoleMethods\n    def admin = 1\n  end\n\n"
                                              "  class Prompt\n  end\nend\n",
            "lib/setup.rb": "module Shop\n  class Error < StandardError; end\n\n  def self.setup(a) = a\nend\n",
            "lib/tools.rb": "module Kit\n  class << self\n    def call(a) = a\n  end\nend\n",
            "app/models/user.rb": "class User\n  def f\n    Rails.env.production?\n    Rails.logger.info('a')\n    Rails::Prompt.new\n"
                                  "    Shop.setup(1)\n    Kit.call(1)\n  end\nend\n",
            "app/models/cart.rb": "class Cart\n  def f = Rails.cache.fetch('a')\nend\n",
        }), {("app/models/user.rb", "lib/setup.rb"), ("app/models/user.rb", "lib/tools.rb"),
             ("app/models/user.rb", "config/initializers/console.rb")})

    def test_the_rails_and_the_i18n_of_a_module_are_not_the_gems(self):
        """Any `Rails.root` was a call of the Dotenv::Rails that Huginn has in vendor, and `I18n.t` one of Redmine::I18n."""
        self.assertEqual(self.calls({
            "lib/dotenv/rails.rb": "module Dotenv\n  class Rails < ::Rails::Railtie\n    def self.load(a) = a\n  end\nend\n",
            "lib/redmine/i18n.rb": "module Redmine\n  module I18n\n    def l(a) = a\n  end\nend\n",
            "lib/redmine/menu.rb": "module Redmine\n  class Menu\n    def self.map(a) = a\n  end\nend\n",
            "app/models/user.rb": "class User\n  include Redmine::I18n\n  def f = I18n.t('a') + Rails.root.join('b') + Redmine::Menu.map(1)\nend\n",
            "spec/env_spec.rb": "Dotenv::Rails.load(1)\n::I18n.t('a')\nRails.logger.info('a')\n",
        }), {("app/models/user.rb", "lib/redmine/menu.rb"), ("spec/env_spec.rb", "lib/dotenv/rails.rb")})

    def test_an_initializer_that_adds_to_the_class_of_a_gem_is_not_its_file(self):
        files = {
            "config/initializers/delayed_job.rb": "class Delayed::Job\n  scope :pending, -> { all }\nend\n",
            "config/initializers/tags.rb": "module ActsAsTaggableOn\n  class Tag\n    def self.clean(a) = a\n  end\nend\n",
            "config/initializers/i18n.rb": "module I18n\n  class Raise < Handler\n  end\nend\n",
            "config/initializers/shop.rb": "class Shop\n  def self.open(a) = a\nend\n",
            "app/models/user.rb": "class User\n  def f\n    Delayed::Job.create(1)\n    ActsAsTaggableOn::Tag.find(1)\n    I18n.t('a')\n"
                                  "    Shop.open(1)\n  end\nend\n",
        }
        for name, text in (("Gemfile.lock", "GEM\n  specs:\n    acts-as-taggable-on (9.0)\n    delayed_job (4.1)\n    i18n (1.14)\n"),
                           ("Gemfile", "gem 'rails', '~> 7'\n  gem \"delayed_job_active_record\"\ngem('acts-as-taggable-on')\n")):
            with self.subTest(name):
                self.assertEqual(self.calls({**files, name: text}), {("app/models/user.rb", "config/initializers/shop.rb")})

    def test_a_file_that_adds_to_a_class_of_ruby_is_not_its_file(self):
        """`class BigDecimal` in a file for the specs of Spree had the calls to `BigDecimal.new` of 158 files."""
        self.assertEqual(self.calls({
            "spec/support/big_decimal.rb": "class BigDecimal\n  def inspect = to_s\nend\n", "lib/ext/pathname.rb": "class Pathname\n  def f = 1\nend\n",
            "lib/money.rb": "class Money\nend\n",
            "app/models/cart.rb": "class Cart\n  def f\n    BigDecimal.new('1')\n    Pathname.new('a')\n    Money.new(1)\n  end\nend\n",
        }), {("app/models/cart.rb", "lib/money.rb")})

    def test_a_type_inside_of_another_of_swift_is_of_its_file(self):
        self.assertEqual(self.calls({
            "Tests/ObserverTests.swift": "final class Parent {\n  func start() {}\n}\nstruct Options {\n}\n",
            "Sources/Scan.swift": "final class ScanSink<Element> {\n  typealias Parent = Scan<Element>\n  private let parent: Parent\n"
                                  "  func run() { parent.start(1) }\n}\n",
            "Sources/Load.swift": "private struct Options {\n}\nfunc load() { Options(1) }\n",
            "Sources/Save.swift": "/// The struct Options of the tests.\nfunc save() { Options(1) }\n",
        }), {("Sources/Save.swift", "Tests/ObserverTests.swift")})

    def test_the_list_of_swiftui_is_not_the_one_of_another_module(self):
        """The views of Ice Cubes, `List { ... }`, were calls of the model List: 23 files."""
        self.assertEqual(self.calls({
            "Packages/Models/Sources/Models/List.swift": "public struct List: Codable {\n}\n",
            "Packages/Models/Sources/Models/Status.swift": "public struct Status: Codable {\n}\n",
            "Packages/Models/Sources/Models/Read.swift": "func read() { let list = List(1) }\n",
            "Packages/Lists/Sources/Lists/ListsView.swift": "import Models\nimport SwiftUI\nstruct ListsView: View {\n  var body: some View {\n"
                                                            "    List {\n      List(items) { a in Status(1) }\n    }\n  }\n}\n",
            "Packages/Lists/Sources/Lists/Load.swift": "import Models\nfunc load() { List.fetch(1) }\n",
        }), {("Packages/Models/Sources/Models/Read.swift", "Packages/Models/Sources/Models/List.swift"),
             ("Packages/Lists/Sources/Lists/ListsView.swift", "Packages/Models/Sources/Models/Status.swift"),
             ("Packages/Lists/Sources/Lists/Load.swift", "Packages/Models/Sources/Models/List.swift")})

    def test_a_function_of_kotlin_and_swift_that_no_type_holds(self):
        self.assertEqual(self.calls({
            "shop/Prices.kt": "package shop\ninternal fun <T> priceOf(item: T) = 1\nfun close() {}\nprivate fun hide() {}\n",
            "shop/Dsl.kt": "package shop\nfun cart(block: () -> Unit) {}\n@Composable\nfun ShopTheme(content: () -> Unit) {}\n",
            "other/Names.kt": "package other\nfun nameOf(a: Int) = 1\n",
            "shop/Main.kt": "package shop\nclass Main {\n  fun close() {}\n  fun run() {\n    priceOf(1)\n    hide(2)\n    close()\n    nameOf(1)\n  }\n}\n",
            "shop/Screen.kt": "package shop\nfun screen() {\n  ShopTheme {\n    cart {\n    }\n  }\n}\n",
        }), {("shop/Main.kt", "shop/Prices.kt"), ("shop/Screen.kt", "shop/Dsl.kt")})
        self.assertEqual(self.calls({
            "Support/withApp.swift": "public func withApp(_ run: () -> Void) {}\nprivate func hide() {}\n",
            "Fixtures.swift": "func fixturesPath() -> String { \"\" }\nextension App {\n  func start() {}\n}\n",
            "CartTests.swift": "class CartTests {\n  func open() {\n    withApp { app in\n      app.fixturesPath()\n    }\n    start()\n    hide()\n  }\n}\n",
            "ShopTests.swift": "class ShopTests {\n  func open() { let path = fixturesPath() }\n}\n",
        }), {("CartTests.swift", "Support/withApp.swift"), ("ShopTests.swift", "Fixtures.swift")})

    def test_a_static_method_of_php_is_of_its_class(self):
        self.assertEqual(self.calls({
            "app/Models/Cart.php": "<?php\nnamespace App\\Models;\nclass Cart { static function make() { return self::make(1) ?: parent::Find(1); } }\n",
            "app/Models/Find.php": "<?php\nnamespace App\\Models;\nclass Find {}\n",
            "app/Models/Order.php": "<?php\nnamespace App\\Models;\n/** @see Find::all() */\nclass Order { function cart() { $this->Find(1); return Cart::make(1); } }\n",
        }), {("app/Models/Order.php", "app/Models/Cart.php")})


if __name__ == "__main__":
    unittest.main()
