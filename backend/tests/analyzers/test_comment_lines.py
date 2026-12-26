"""Lines that count as comments (holiday audit, rounds 2 and 22), counted by hand."""

import sys
import tempfile
import unittest
from pathlib import Path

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


if __name__ == '__main__':
    unittest.main()
