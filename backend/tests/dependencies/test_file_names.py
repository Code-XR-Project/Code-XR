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
