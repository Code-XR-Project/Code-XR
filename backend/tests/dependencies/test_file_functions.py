"""The functions drawn in the graph of one file: each once, and none that only a comment mentions."""
import sys
import tempfile
import unittest
from pathlib import Path

UTILS = Path(__file__).resolve().parents[3] / "backend" / "src" / "utils"
if str(UTILS) not in sys.path:
    sys.path.insert(0, str(UTILS))

from dependency_analysis_engine import analyze_file_dependencies  # noqa: E402

CASES = {
    "nested.py": ('def outer():\n    """The function is called by def example(): here.\n\n'
                  '        def in_a_docstring(self):\n    """\n    def inner():\n        return 1\n    return inner\n',
                  ["outer", "outer.inner"]),
    "cart.php": ("<?php\nclass Cart {\n  // the function adds an item\n  public function add(int $a): int { return $a; }\n"
                 "  abstract function total(): int;\n}\n", ["Cart::add", "total"]),
    "shape.rs": ("struct A;\nimpl A {\n    pub fn new(x: i32) -> A { A }\n}\ntrait T {\n    fn area(&self) -> i32;\n}\n",
                 ["A::new", "area"]),
    "stack.lua": ("function Stack.new(a)\n  return a\nend\n", ["Stack.new"]),
    "stats.f90": ("module m\ncontains\nfunction mean(v) result(r)\n  r = v\nend function mean\nend module\n", ["m::mean"]),
    # The comment is indented: a class member's, or the ` * ` lines of a documentation block.
    "docs.ts": ("/**\n * Calls the function add(a) once.\n */\nclass A {\n    /**\n     * This function save(x) stores.\n     */\n"
                "    run() { return 1; }\n}\n", ["run"]),
    "words.lua": ("  -- the function helper(x) is used\nfunction real(a)\n  return a\nend\n", ["real"]),
    "types.ts": ("/**\n * @param fn The function to mark\n */\n// This function is called (twice)\n"
                 "declare function plain(a: string): void;\nfunction real() { return 1; } // no function here (sorry)\n",
                 ["plain", "real"]),
}


class FileFunctionTests(unittest.TestCase):
    def test_every_function_is_drawn_once_and_prose_never(self):
        for name, (source, expected) in CASES.items():
            with self.subTest(file=name), tempfile.TemporaryDirectory() as folder:
                target = Path(folder, name)
                target.write_text(source, encoding="utf-8")
                nodes = analyze_file_dependencies(str(target), project_root=folder)["nodes"]
                self.assertEqual([node["label"] for node in nodes if node.get("symbolKind") in ("function", "method")],
                                 expected)

    def test_a_call_by_its_short_name_reaches_the_method(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder, "cart.php")
            target.write_text("<?php\nclass Cart {\n  function one() { return 1; }\n"
                              "  function two() { return $this->one(); }\n}\n", encoding="utf-8")
            graph = analyze_file_dependencies(str(target), project_root=folder)
        labels = {node["id"]: node["label"] for node in graph["nodes"]}
        self.assertIn(("Cart::two", "Cart::one"), [
            (labels[edge["source"]], labels[edge["target"]]) for edge in graph["edges"] if edge["kind"] == "call"])


if __name__ == "__main__":
    unittest.main()
