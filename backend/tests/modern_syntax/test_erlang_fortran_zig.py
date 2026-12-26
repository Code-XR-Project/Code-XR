"""Where Erlang, Fortran and Zig functions start and end (holiday audit, round 2).
Lines, parameters and decisions are counted by hand.
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from measure import measure, parameter_count  # noqa: E402


def found(extension, source):
    return [(f.name, f.start_line, f.end_line, parameter_count(f), f.complexity) for f in measure(extension, source)]


class ErlangTest(unittest.TestCase):

    def check(self, source, expected):
        """`source` with one more function after it, which must stay on its own."""
        last = source.count('\n') + 2
        self.assertEqual(found('.erl', f'{source}\nlast(X) -> X.\n'), [*expected, ('last', last, last, 1, 1)])

    def test_the_dot_of_a_record_field_does_not_end_the_function(self):
        self.check('get(Server, S) ->\n    Host = S#state.host,\n    case Host of\n        a -> 1;\n        _ -> 2\n    end.',
                   [('get', 1, 6, 2, 2)])

    def test_a_function_type_opens_no_block(self):
        self.check('-type c() :: fun((term()) -> ok).\n-spec f(c()) -> fun(() -> ok).\nf(A) -> A.', [('f', 3, 3, 1, 1)])

    def test_quoted_atoms_are_words_not_code(self):
        self.check("f(A) ->\n    g(A, ['receive', 'case', 'Not. A (stop']).\n'GET'(R, S) -> R.",
                   [('f', 1, 2, 1, 1), ("'GET'", 3, 3, 2, 1)])

    def test_a_string_over_several_lines(self):
        self.check('f(A) ->\n    B = <<"One line.\nif case (two\n">>,\n    {A, B}.', [('f', 1, 5, 1, 1)])

    def test_the_text_between_triple_quotes_is_not_code(self):
        self.check('-doc """\nDon\'t "do" this (or that. A 5" one\n""".\nf(A) ->\n    B = ~"""\n      a "\n      case """ x\n'
                   '      \\\n      """,\n    {A, <<"""\n  "\n  """>>}.', [('f', 4, 12, 1, 1)])
        self.check('f(A) ->\n    B = """"\n  """\n  "\n  """",\n    [B, "", """"].', [('f', 1, 6, 1, 1)])

    def test_a_sigil_is_one_string(self):
        self.check("f(A) ->\n    [~b'{\"a\": \"it is\"', ~s(say \"no), ~B[C:\\], ~\"a. b\", ~S/\"/, ~S'a \"b'].",
                   [('f', 1, 2, 1, 1)])

    def test_a_binary_pattern_is_one_parameter(self):
        self.check('f(<<$\\s, Rest/binary>>, <<A, B>>, []) -> Rest.', [('f', 1, 1, 3, 1)])

    def test_named_funs_and_maybe(self):
        self.check('f(A) ->\n    case A of\n        1 -> G = fun Loop(X) -> Loop(X) end, G(1);\n        2 -> maybe {ok, B} ?= g(A), B end;\n'
                   '        maybe -> {maybe, A}\n    end.', [('f', 1, 6, 1, 3)])


class FortranTest(unittest.TestCase):

    def test_a_text_counted_by_its_letters(self):
        self.assertEqual(found('.f', '      subroutine a(x)\n      call w(\n     1  35h rwork is short (for subroutine odrv).,\n     1  1)\n'
                                     "      if (x) write (6, 10)\n 10   format(1x, 7hdon't (, i3, 2H,')\n      end\n"
                                     '      function b(y)\n      end\n'),
                         [('a', 1, 7, 1, 2), ('b', 8, 9, 1, 1)])

    def test_a_header_written_twice_for_the_preprocessor(self):
        self.assertEqual(found('.f90', 'module m\ncontains\n#if A\nsubroutine s(a)\n#else\nsubroutine s(a, b)\n#endif\n'
                                       '  if (a) then\n    b = 1\n  end if\nend subroutine\nsubroutine t\nend subroutine\nend module\n'),
                         [('m::s', 4, 11, 1, 2), ('m::t', 12, 13, 0, 1)])

    def test_an_interface_inside_a_function_does_not_end_it(self):
        self.assertEqual(found('.f90', 'logical function is_file(path)\n  character(len=*), intent(in) :: path\n  interface\n'
                                       '    logical function c_is_file(path) bind(C)\n      character :: path(*)\n    end function c_is_file\n'
                                       '  end interface\n  if (len(path) > 0) then\n    is_file = c_is_file(path)\n  end if\nend function is_file\n'),
                         [('is_file', 1, 11, 1, 2)])


class ZigTest(unittest.TestCase):

    def test_a_field_with_a_function_type_before_the_first_method(self):
        self.assertEqual(found('.zig', 'const S = struct {\n    f: *const fn (*anyopaque, u8) void,\n    fn go(a: u8) void {\n'
                                       '        x(a);\n    }\n};\nfn d(a: u8) enum { up, down } {\n    return .up;\n}\n'),
                         [('go', 3, 5, 1, 1), ('d', 7, 9, 1, 1)])

    def test_error_sets_and_types_in_the_result(self):
        self.assertEqual(found('.zig', 'fn dupe(a: u8, b: u8) error{ OutOfMemory, Bad }!void {\n    if (a > b) {\n        go();\n    }\n}\n'
                                       'fn pair() struct { u8, u8 } {\n    return .{ 1, 2 };\n}\nfn maybe() ?struct { a: u8 } {\n    return null;\n}\n'),
                         [('dupe', 1, 5, 2, 2), ('pair', 6, 8, 0, 1), ('maybe', 9, 11, 0, 1)])

    def test_quoted_names(self):
        self.assertEqual(found('.zig', 'pub fn @"workspace/symbol"(a: u8) void {\n    go(a);\n}\n'),
                         [('"workspace/symbol"', 1, 3, 1, 1)])


if __name__ == '__main__':
    unittest.main()
