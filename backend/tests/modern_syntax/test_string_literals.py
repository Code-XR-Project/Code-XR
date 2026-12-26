"""A string literal is data: its quotes, braces and keywords never move a function (holiday audit, round 2).

Each language has literals with rules of their own. Read as a plain "..." they
end at the wrong quote, and what is left of them, an apostrophe or a brace,
changes where the functions after it start and end. Every sample holds one
such literal between two functions and every value is counted by hand.
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from measure import measure, spans  # noqa: E402


# extension -> samples. In each one `a` is lines 1-6 and `b` lines 7-9.
SAMPLES = {
    '.php': [
        "<?php function a() {\n  $x = '<?php if (1) {\n it isn\\'t'; \n\n\n}\nfunction b() {\n return 1;\n}\n",
        "<?php function a() {\n  $x = <<<SQL\n    don't { $y\n    SQL;\n\n}\nfunction b() {\n return 1;\n}\n",
        "<?php function a() {\n  $x = \"{$y[\"}\"]} {\";\n\n\n\n}\nfunction b() {\n return 1;\n}\n",
        "<?php function a(#[\\SensitiveParameter] $x) {\n\n\n\n\n}\nfunction b() {\n return 1;\n}\n",
    ],
    '.cs': [
        'class C { void a() {\n  var x = @"c:\\temp\\";\n\n\n\n}\nvoid b() {\n x();\n} }\n',
        'class C { void a() {\n  var x = @"one "" {\n don\'t";\n\n\n}\nvoid b() {\n x();\n} }\n',
        'class C { void a() {\n  var x = $"{(y ? "{" : "it\'s")}";\n\n\n\n}\nvoid b() {\n x();\n} }\n',
        'class C { void a() {\n  var x = """\n    "json": { \'\n    """;\n\n}\nvoid b() {\n x();\n} }\n',
    ],
    '.cpp': [
        'void a() {\n  auto x = R"(it\'s "{" )";\n\n\n\n}\nvoid b() {\n x();\n}\n',
        'void a() {\n  auto x = R"sql(\n )" {\n)sql";\n\n}\nvoid b() {\n x();\n}\n',
        "void a() {\n  if (x == 1'000) { y(); }\n\n\n\n}\nvoid b() {\n x();\n}\n",
    ],
    '.kt': [
        'fun a() {\n  val x = "${if (y) "{" else "it\'s"}"\n\n\n\n}\nfun b() {\n x()\n}\n',
        'fun a() {\n  /* one /* two */ { */\n\n\n\n}\nfun b() {\n x()\n}\n',
    ],
    '.swift': [
        'func a() {\n  let x = "\\(y["{"] ?? "no")"\n\n\n\n}\nfunc b() {\n x()\n}\n',
        'func a() {\n  let x = #"a "quoted" {"#\n\n\n\n}\nfunc b() {\n x()\n}\n',
    ],
    '.rs': [
        'fn a() {\n  let x = "one {\n  don\'t\n";\n\n}\nfn b() {\n x();\n}\n',
    ],
    '.dart': [
        "void a() {\n  var x = r'c:\\{';\n\n\n\n}\nvoid b() {\n x();\n}\n",
    ],
    '.zig': [
        "fn a() void {\n  const x =\n    \\\\it's {\n    \\\\ \"\n  ;\n}\nfn b() void {\n x();\n}\n",
    ],
    '.lua': [
        'function a()\n  local x = [[\n   function if it\'s\n  ]]\n\nend\nfunction b()\n x()\nend\n',
        'function a()\n  local x = [==[ ]] do\n  ]==]\n\n\nend\nfunction b()\n x()\nend\n',
    ],
    '.rb': [
        'def a\n  x = "#{h["}"]} it\'s"\n\n\n\nend\ndef b\n  1\nend\n',
        "def a\n  x = foo(<<~SQL, 1)\n    if it's def {\n  SQL\n\nend\ndef b\n  1\nend\n",
        "def a\n  x = %w[if def isn't]\n  y = %{it's \" }\n  z = %q(a (b) ')\n\nend\ndef b\n  1\nend\n",
        "def a\n  x = 'one\n  if def\n '\n\nend\ndef b\n  1\nend\n",
        "def a\n  x = $' || $\"\n  y = \"#{$'} {\"\n  z = f($`, :$\")\n\nend\ndef b\n  1\nend\n",
        "def a\n  x = /\n    \"? if it's (\n  /x\n  y = `ls 'def`\nend\ndef b\n  1\nend\n",
        "def a\n  x.scan(%r%\\s*;'%xm)\n\n\n\nend\ndef b\n  1\nend\n",
        "def a\n  x = y % (z)\n  w = '%s' % [1]\n  x << y\n\nend\ndef b\n  1\nend\n",
    ],
    '.pl': [
        "sub a {\n  my $x = qq{can't {open} \"$f\"};\n  $x =~ s!'!{!g;\n  $x =~ s{a}{'}x;\n  my @w = qw(a ' {);\n}\nsub b {\n 1;\n}\n",
        "sub a {\n  my $x = <<'EOT', 1;\nit's { \"\nEOT\n\n}\nsub b {\n 1;\n}\n",
        "sub a {\n  for my $i (0 .. $#$x) { f($#{$x}) }\n  local $\" = ',';\n  my %h = (s => 1, y => 2);\n  $h{s} = -s $f;\n}\nsub b {\n 1;\n}\n__END__\nsub c { it's\n",
        "sub a {\n  $x =~ / ^ {1} ' /x;\n  $x =~ /=(a|b)\\s+\\S'/;\n  $x = / a\n    ( '\\# .* )?  $ /x;\n}\nsub b {\n 1;\n}\n",
        "sub a {\n  s,/,::',g;\n  f(m,/', ? 1 : 2);\n  $x = `echo '\n  {`;\n}\nsub b {\n 1;\n}\n",
        "sub a {\n  my $x = 'one\n  { two\n  ';\n\n}\nsub b {\n 1;\n}\n",
    ],
    '.sh': [
        "a() {\n  x=\"${x#[\\\"\\']}\"\n  y='it'\n\n\n}\nb() {\n x\n}\n",
        "a() {\n  awk '{ if (x) {\n    print \"it\"\n  }\n  ' f\n}\nb() {\n x\n}\n",
    ],
    '.ps1': [
        "function a {\n  $x = 'one {\n  \" two\n  '\n\n}\nfunction b {\n x\n}\n",
    ],
    '.r': [
        "a <- function() {\n  x <- 'one {\n  \" two\n  '\n\n}\nb <- function() {\n x()\n}\n",
    ],
}


class StringLiteralTest(unittest.TestCase):

    def test_a_backslash_is_a_backslash_in_the_triple_quotes_of_scala_and_kotlin(self):
        quotes = '"' * 3
        for end in ('\\', '\\\\', ' "x"', '"', ''):
            source = 'object A {\n  %s a() = {\n    val x = ' + quotes + 'one "two" ' + end + quotes + '\n  }\n  %s b() = {\n    c()\n  }\n}\n'
            for extension, word in (('.scala', 'def'), ('.kt', 'fun')):
                self.assertEqual([(line, last) for _, line, last in spans(extension, source % (word, word))],
                                 [(2, 4), (5, 7)], (extension, end))

    def test_the_text_blocks_of_java_and_swift_do_escape_their_quotes(self):
        quotes = '"' * 3
        source = 'class A {\n  %s a() {\n    var x = ' + quotes + '\n one \\' + quotes + ' {\n ' + quotes + ';\n  }\n  %s b() {\n  }\n}\n'
        for extension, word in (('.java', 'void'), ('.swift', 'func')):
            self.assertEqual([(line, last) for _, line, last in spans(extension, source % (word, word))],
                             [(2, 6), (7, 8)], extension)
    def test_a_literal_never_moves_the_functions_around_it(self):
        for extension, sources in SAMPLES.items():
            for source in sources:
                with self.subTest(extension=extension, source=source):
                    self.assertEqual(spans(extension, source), [('a', 1, 6), ('b', 7, 9)])

    def test_a_multi_line_string_is_code_on_each_of_its_lines(self):
        functions = measure('.rb', "def a\n  x(<<~SQL)\n    one\n    two\n  SQL\nend\n")
        self.assertEqual(len(functions[0].lines), 6)

    def test_a_name_between_backticks_is_a_function_name(self):
        source = 'class T {\n  fun `it works (twice)`() = 1\n  fun `if`() {\n    x()\n  }\n}\n'
        self.assertEqual(spans('.kt', source), [('it works (twice)', 2, 2), ('if', 3, 5)])


if __name__ == '__main__':
    unittest.main()
