"""Lines that count as comments (holiday audit, rounds 2 and 22), counted by hand."""

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

for extra in ('src', 'src/utils', 'src/tools'):
    path = str(Path(__file__).resolve().parents[2] / extra)
    if path not in sys.path:
        sys.path.insert(0, path)

from python_comment_analyzer import analyze_comments  # noqa: E402


class CommentLinesTest(unittest.TestCase):

    def count(self, extension, source):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / f'sample{extension}'
            target.write_text(source, encoding='utf-8')
            return analyze_comments(str(target))['commentLines']

    def test_perl_documentation(self):
        source = 'package A;\n# one\nsub f { 1 }  # two\n\n=head1 NAME\n\nA - a thing\n\n=cut\n\n' \
                 'my $s = "# no";\n$x =~ s#a#b#;\n1;\n__END__\n\n=head1 MORE\n\nText\n'
        self.assertEqual(self.count('.pm', source), 2 + 3 + 2)

    def test_lua_comments_after_code(self):
        source = 'local a = 1  -- one\n-- two\nlocal s = "-- no"\n--[[ three\nfour ]]\nlocal t = [[\n-- no\n]]\n' \
                 '--[==[ five\n ]] six\n]==]\n'
        self.assertEqual(self.count('.lua', source), 7)

    def test_fixed_form_fortran_has_its_comments_in_the_first_column(self):
        source = '*> \\brief A thing\n*  =====\nC     Old\nc\n      SUBROUTINE S( A )\n!     new\n' \
                 "      CALL T( 'a!b' )  ! two\n      cond = 1\n      END\n"
        self.assertEqual(self.count('.f', source), 6)
        self.assertEqual(self.count('.f90', 'call s()\n! one\nx = "!"\ny = 1 ! two\n'), 2)

    def test_raw_docstrings_of_python(self):
        source = 'def f():\n    r\"\"\"One.\n\n    Two\n    \"\"\"\n    return 1  # why\n'
        for prefix in ('r', 'R', 'u', ''):
            self.assertEqual(self.count('.py', source.replace('r\"', prefix + '\"')), 5, prefix)
        self.assertEqual(self.count('.py', 'r\"\"\"One\nTwo\"\"\"\nimport re\nA = re.compile(r\"\"\"\na\n\"\"\", re.X)\n'), 2)

    def test_a_block_comment_does_not_begin_in_a_string_or_in_a_line_comment(self):
        rest = '\nconst a = 1;\nconst b = 2;\n/** three */\nconst c = 3; /* four\n five */\n'
        for line, comments in (('// every /peer/* route', 1), ('const g = `**/*{${ext}}`;', 0), ("app.get(`${base}/v1/*`, go);", 0),
                               ("x = y.replace(/\\/*$/, '');", 0), ('const s = `\n  see /a/*\n`;', 0), ('// http://a.b/*', 1),
                               ("app.get('/v1/*', go);", 0), ('const css = `\n/* one */\n`;', 1)):
            for extension in ('.ts', '.js', '.jsx', '.mjs'):
                self.assertEqual(self.count(extension, line + rest), comments + 3, line)
        self.assertEqual(self.count('.vue', '<script>\n// a /b/* c' + rest + '</script>\n'), 4)
        self.assertEqual(self.count('.go', 'package a\n\n// all of /api/*\nvar p = `/v1/*`\nvar q = 1\n/* two */\n'), 2)
        self.assertEqual(self.count('.kt', 'val a = \"\"\"\n /*, x\n\"\"\"\nval b = 1\n/* one */\n'), 1)

    def test_a_name_between_backticks_opens_no_comment(self):
        source = 'val a = List(MediaRanges.`*/*`)\nval b = 1\n\n/* one */\nval c = `x/*y`\nval d = 2 // two\n/** three */\n'
        for extension in ('.scala', '.kt'):
            self.assertEqual(self.count(extension, source), 3, extension)

    def test_php_comments(self):
        source = '<?php\n# one\n#[Attribute]\nclass A { # two\n}\n$a = "# no"; $b = \'// no\';\n$c = <<<SQL\n  -- https://a.b # no\n  /* no\nSQL;\n' \
                 '/* three\n # four */\n$d = 1; // five\n?>\n<a href=https://a.b>#</a>\n'
        self.assertEqual(self.count('.php', source), 5)

    def test_the_functions_and_the_comments_of_a_file_read_it_once(self):
        from code_metrics.lexer import Lexer
        from code_metrics_analyzer import analyze_file
        with tempfile.TemporaryDirectory() as folder:
            for name, source in (('a.rb', 'def f # one\nend\n'), ('a.php', '<?php\nfunction f() {} # one\n'),
                                 ('a.f', 'C     one\n      SUBROUTINE F()\n      END\n'), ('a.ts', 'function f() {} // a/*\n')):
                target = Path(folder) / name
                target.write_text(source, encoding='utf-8')
                with mock.patch.object(Lexer, 'tokenize', autospec=True, side_effect=Lexer.tokenize) as tokenize:
                    self.assertEqual(len(analyze_file(str(target))['functions']), 1)
                    self.assertEqual(analyze_comments(str(target))['commentLines'], 1)
                self.assertEqual(tokenize.call_count, 1, name)

    def test_ruby_interpolation_is_no_comment(self):
        source = '# one\na = /\\A#{b}\\z/ # two\nsql = <<~SQL\n  SELECT #{c}\nSQL\nd = %w(#a b)\n=begin\nthree\n=end\ne = "#{f}"\n'
        self.assertEqual(self.count('.rb', source), 5)

    def test_erlang_characters_and_texts(self):
        source = '-doc \"\"\"\n100 % sure\n\"\"\".\nf() -> $". % one\ng() -> $%. \n%% two\nh() -> \"%\".\n'
        self.assertEqual(self.count('.erl', source), 2)


if __name__ == '__main__':
    unittest.main()
