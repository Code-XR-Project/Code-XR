"""The dependency graph of long files, large projects and odd file names: what it must stand."""
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

import dependency_analysis_engine as engine  # noqa: E402
from declared_names import DeclaredNames  # noqa: E402
from project_texts import ProjectTexts  # noqa: E402
import ruby_constants  # noqa: E402


class TextNotCounted(str):
    """A source whose line breaks must not be counted again from the start for every reference."""

    def count(self, *_args):
        raise AssertionError("the whole text before one reference was read again")


class LongFileTests(unittest.TestCase):
    def test_lines_of_references_are_found_without_reading_the_file_again(self):
        text = TextNotCounted("import 'a'\n\n\nb(1)\nc(2); d(3)\n")
        found = engine._extract_targets_with_lines(text, "JavaScript")
        self.assertEqual([(value, line) for kind, value, _confidence, line in found if kind == "call"],
                         [("b", 4), ("c", 5), ("d", 5)])
        self.assertIn(("import", "a", "exact", 1), found)

    def test_a_file_of_blank_lines_does_not_stop_the_project(self):
        def seconds(lines):
            start = time.process_time()         # not the clock on the wall: the machine may be busy
            found = engine._extract_targets_with_lines("\n" * lines + "  import a\n", "Python")
            self.assertEqual({value for _kind, value, _confidence, _line in found}, {"a"})
            return time.process_time() - start

        seconds(1500)                           # compiled patterns
        small = min(seconds(1500) for _ in range(3))
        self.assertLess(seconds(12000), max(small, 0.02) * 20)      # 8 times the lines; it took 64 times as long

    def test_the_blanks_of_a_line_of_fortran_do_not_stop_the_project(self):
        start = time.process_time()
        self.assertEqual(engine._extract_targets_with_lines("use" + " " * 60_000 + "1\n  use :: a\n", "Fortran"),
                         [("import", "a", "exact", 2)])
        self.assertLess(time.process_time() - start, 5)     # 18 s

    def test_the_translations_of_qt_are_not_parsed_as_typescript(self):
        """45 files .ts of Mumble, half a megabyte of XML each, were 47 s of its 52 s of processor."""
        head = '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE TS>\n'
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(engine, "parser_available", return_value=True), \
                mock.patch.object(engine, "_parse", side_effect=ValueError) as parse:
            for text, parsed in ((f"{head}<TS version=\"2.1\"><source>Cart(1)</source></TS>\n", False), ("cart(1);\n", True)):
                Path(folder, "app_es.ts").write_text(text, encoding="utf-8")
                targets, *_rest, lines, warning = engine._extract_file_targets((str(Path(folder, "app_es.ts")), "TypeScript"))
                self.assertEqual((bool(targets), parse.called, lines, warning), (parsed, parsed, text.count("\n"), None))

    def test_each_pattern_has_the_word_that_it_needs(self):
        self.assertEqual(len(engine._WORD_OF), len(engine.IMPORT_PATTERNS) + len(engine.INHERITANCE_PATTERNS))
        for pattern, word in engine._WORD_OF.items():
            self.assertIn(word, pattern.pattern)

    def test_a_long_line_of_the_same_words_does_not_stop_the_project(self):
        """Generated code or data in one line: each `class` of it read the rest of the line again."""
        def seconds(text, language):
            start = time.process_time()
            engine._extract_targets_with_lines(text, language)
            return time.process_time() - start

        for words, language in (("class ", "Python"), ("class ", "C++"), ("class x: ", "C++"), ("a.", "Java"),
                                ("implements ", "JavaScript"), ("import a\n", "TypeScript"), ("import a,\n", "Kotlin")):
            with self.subTest(words=words, language=language):
                seconds(words * 500, language)
                small = min(seconds(words * 500, language) for _ in range(3))
                self.assertLess(seconds(words * 4000, language), max(small, 0.01) * 20)   # 8 times the words

    def test_a_long_line_does_not_stop_the_reading_of_what_a_package_declares(self):
        with tempfile.TemporaryDirectory() as root:
            def seconds(words, name):
                path = Path(root, name)
                path.write_text(words, encoding="utf-8")
                start = time.process_time()
                names = DeclaredNames(ProjectTexts(root), [str(path)])
                names._names_in(str(path))
                return time.process_time() - start

            for words in ("class ", "public ", "@A ", "@A(b) ", "fun a", "fun <T> a.", "import a.", "using a ", "a<b, ",
                          "a(this ", ".a<", '"', '"a" ', "'", "/*", "// ", '@"', '"""', "[a] ", "namespace a "):
                for name in ("A.kt", "A.java", "A.scala", "A.cs"):
                    with self.subTest(words=words, name=name):
                        small = min(seconds(words * 500, name) for _ in range(3))
                        self.assertLess(seconds(words * 4000, name), max(small, 0.01) * 20)   # 8 times the words

    def test_the_words_of_a_long_line_still_name_their_base(self):
        def bases(text, language="JavaScript"):
            return [target[1::2] for target in engine._extract_targets_with_lines(text, language)
                    if target[0] == "inheritance"]

        self.assertEqual(bases("template <class T, class U> class A : public B<T> {};", "C++"), [("B", 1)])
        self.assertEqual(bases("class A; return class extends B {}"), [("B", 1)])
        self.assertEqual(bases("class A {} class B extends C {}\n// class D extends E"), [("C", 1)])
        found = engine._extract_targets_with_lines("import {\n  a, // one\n  import as b,\n} from './c'\n", "TypeScript")
        self.assertIn(("import", "./c", "exact", 1), found)

    def test_an_import_that_is_still_being_written_does_not_hang(self):
        """Saved without its `from`, each name with a comment took the analysis twenty times as long."""
        text = "import {\n" + "  a, // the thing that it is\n" * 5 + "}\nlet x = 1\nimport { b, // it's b\n } from './b';\n"
        start = time.process_time()
        found = engine._extract_targets(text, "TypeScript")
        self.assertLess(time.process_time() - start, 1)
        self.assertIn(("import", "./b", "exact"), found)


class LongChainTests(unittest.TestCase):
    """A chain of imports longer than Python's own call depth (1000)."""

    def test_a_long_chain_of_files_still_gives_a_graph(self):
        with tempfile.TemporaryDirectory() as root:
            for index in range(1200):
                folder = Path(root, f"p{index // 400}")
                folder.mkdir(exist_ok=True)
                following = (index + 1) % 1200          # the last file closes the cycle
                (folder / f"m{index}.js").write_text(
                    f"import x from '../p{following // 400}/m{following}';\n", encoding="utf-8")
            result = engine.analyze_dependencies(root, recursive=True)
        self.assertEqual(len(result["edges"]), 1200)
        self.assertEqual({node["metrics"]["cycleSize"] for node in result["nodes"]}, {1200})

    def test_the_components_are_the_strongly_connected_ones(self):
        graph = {"a": {"b"}, "b": {"c", "d"}, "c": {"a"}, "d": {"e"}, "e": {"d", "f"}, "f": set()}
        components = engine._tarjan("abcdefg", graph)
        self.assertEqual(sorted(sorted(component) for component in components),
                         [["a", "b", "c"], ["d", "e"], ["f"], ["g"]])


class OddNameTests(unittest.TestCase):
    def test_a_module_of_ruby_in_every_file_is_looked_for_once(self):
        """Each of the 4,575 files of Spree asked which of the 3,500 with `module Spree` is its file: 30 s of 36."""
        with tempfile.TemporaryDirectory() as folder:
            for number in range(200):
                Path(folder, f"part{number}.rb").write_text(
                    f"module Shop\n  class Part{number}\n    def f = Shop.open(1)\n  end\nend\n", encoding="utf-8")
            Path(folder, "shop.rb").write_text("module Shop\n  def self.open(a) = a\nend\n", encoding="utf-8")
            with mock.patch.object(ruby_constants, "_is_called", wraps=ruby_constants._is_called) as compared:
                result = engine.analyze_dependencies(folder, recursive=True)
        self.assertEqual(200, sum(edge["kind"] == "call" for edge in result["edges"]))
        self.assertLess(compared.call_count, 2_000)

    def test_a_name_that_is_not_utf8_does_not_cost_the_graph(self):
        with tempfile.TemporaryDirectory() as root:
            Path(root, "ok.py").write_text("import other\n", encoding="utf-8")
            Path(root, "other.py").write_text("x = 1\n", encoding="utf-8")
            try:
                with open(os.fsencode(root) + b"/caf\xe9.py", "wb") as file:
                    file.write(b"import other\n")
            except (OSError, UnicodeDecodeError):
                self.skipTest("this system accepts UTF-8 names only")
            result = engine.analyze_dependencies(root, cache_path=str(Path(root, ".cache", "c.json")))
        self.assertEqual(len(result["nodes"]), 3)
        self.assertEqual(len(result["edges"]), 2)


if __name__ == "__main__":
    unittest.main()
