"""A file that is being written, or that is hostile, still has its functions (holiday audit, review of round 2).

The analysis runs on every save, so a quote, a brace or a comment without its
other half is an ordinary input: what is lost must be near it, not the rest of
the file. And a file full of them must not take minutes.
"""

import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from measure import measure, names  # noqa: E402

# extension -> (a function with a hole for the broken line, one more function; {n} is its name)
FUNCTIONS = {
    '.rb': ('def {n}\n{x}\n  y = "it"\n  z = \'b\'\nend\n', ['x = "', "x = 'a", 'x = `a', 'x = "#{a']),
    '.pl': ('sub {n} {{\n{x}\n  $y = "it"; $z = \'b\';\n}}\n', ['$x = "', "$x = 'a", '$x = `a']),
    '.php': ('function {n}() {{\n{x}\n  $y = "it"; $z = \'\';\n}}\n', ['$x = "', "$x = 'a"]),
    '.r': ("#' Title of {n}\n#' @param x a\n{n} <- function(x) {{\n{x}\n  y <- \"it\"\n}}\n", ['x <- "', "x <- 'a"]),
    '.sh': ("{n}() {{\n{x}\n  y='it'\n  z=''\n}}\n", ["x='a"]),
    '.ps1': ('function {n} {{\n{x}\n  $y = "it"; $z = \'b\'\n}}\n', ['$x = "', "$x = 'a", '$x = "$(a']),
    '.kt': ('fun {n}() {{\n{x}\n  val y = "it"\n}}\n', ['val x = "', 'val x = "${a']),
    '.dart': ('void {n}() {{\n{x}\n  var y = "it"; /* b */\n}}\n', ['var x = "', "var x = 'a", 'var x = "${a', '/* a']),
    '.erl': ('{n}() ->\n{x}\n  y("it", <<"">>).\n', ['X = "']),
}


class HalfWrittenTest(unittest.TestCase):
    def test_an_open_quote_or_comment_costs_no_more_than_the_function_it_is_in(self):
        for extension, (function, broken_lines) in FUNCTIONS.items():
            for broken in broken_lines:
                with self.subTest(extension=extension, broken=broken):
                    source = ''.join(function.format(n=f'f{i}', x=broken if i == 2 else '') for i in range(12))
                    if extension == '.php':
                        source = '<?php\n' + source
                    found = [name.split('::')[-1] for name in names(extension, source)]
                    lost = {f'f{i}' for i in range(12)} - set(found) - {'f2', 'f3'}
                    self.assertEqual(lost, set())

    def test_a_missing_brace_does_not_drop_the_else_branch_that_is_the_whole_file(self):
        source = '#ifdef A\nint a(void) { return 0; }\n#else\nint b(void) {\n  if (x) {\n  return 1;\n}\n' \
                 'int c(void) {\n  return 2;\n}\n#endif\n'
        self.assertEqual(names('.c', source), ['a', 'b', 'c'])
        repeated = 'int f(int a) {\n#if A\n  if (a) {\n#else\n  if (!a) {\n#endif\n    g();\n  }\n}\nint h(void) { return 1; }\n'
        self.assertEqual(names('.c', repeated), ['f', 'h'])

    def test_an_open_parenthesis_in_csharp_ends_with_its_statement(self):
        source = 'class A {\n  void F() {}\n  foo(\n  int G() => 1;\n  int H() => 2;\n  int I() => 3;\n}\n'
        self.assertEqual(names('.cs', source), ['A::F', 'A::H', 'A::I'])


class HostileFileTest(unittest.TestCase):
    """40 KB of each took from ten seconds to minutes, or ended in a RecursionError."""

    SAMPLES = [
        ('.js', 'f({'), ('.js', 'if (a) {'), ('.java', 'f(x -> {'), ('.go', '{ '), ('.cs', 'a => b,\n'), ('.cs', '(a)=>'),
        ('.cs', 'x = $"{a\n'), ('.kt', 'a = '), ('.scala', 'if (a) '), ('.rb', 'f({'), ('.rb', 'x = "#{a\n'),
        ('.rb', 'x <<A\n'), ('.rb', 'x %w(\n'), ('.pl', 'x; s/a\n'), ('.lua', 'x = [[a\n'), ('.ps1', 'x = "$(a\n'),
        ('.rs', '/* /* a */\n'), ('.erl', 'case (a) '),
    ]

    def test_time_does_not_explode(self):
        for extension, piece in self.SAMPLES:
            with self.subTest(extension=extension, piece=piece):
                started = time.process_time()
                measure(extension, piece * (40_000 // len(piece)))
                self.assertLess(time.process_time() - started, 5)


if __name__ == '__main__':
    unittest.main()
