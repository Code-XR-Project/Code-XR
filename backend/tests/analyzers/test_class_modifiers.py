"""A type is counted whatever its modifiers (holiday audit, round 2).

The counter knew `public class` and `public final class` but not
`private static class`: over real projects 27 % of the C# types, 36 % of the
Java ones, 34 % of the Swift ones and 26 % of the Kotlin ones were missing.
"""

import sys
import tempfile
import unittest
from pathlib import Path

for extra in ('src', 'src/utils', 'src/tools'):
    path = str(Path(__file__).resolve().parents[2] / extra)
    if path not in sys.path:
        sys.path.insert(0, path)

from class_counter_analyzer import analyze_classes  # noqa: E402

CASES = {
    '.java': '@Suite\npublic class A {\n  private static final class B { }\n  static class C { }\n  public sealed interface D permits E { }\n'
             '  private record E(int a) { }\n  @Deprecated public static enum F { X }\n  int record = 1;\n  record = 2;\n}\n',
    '.cs': 'public sealed class A { }\npublic static class B { }\ninternal sealed partial class C { }\npublic readonly struct D { }\n'
           'public record E(int X);\npublic readonly record struct F(int X);\nfile class G { }\n',
    '.swift': '@Suite struct A { }\npublic struct B { }\nprivate final class C {\n  class func make() { }\n  public class var x: Int { 1 }\n}\n'
              'public protocol D { }\nfileprivate enum E { }\npublic actor F { }\npublic extension G { }\n',
    '.kt': 'internal class A\nprivate data class B(val a: Int)\nsealed interface C\nfun interface D { fun a() }\ndata object E\n'
           'internal sealed class F\nclass G { companion object { } }\n',
    '.scala': 'final case class A(a: Int)\nprivate[play] class B\nsealed abstract class C\nenum D:\n  case X\nprivate object E\nprivate trait F\ntrait G\n',
    '.ts': 'export abstract class A { }\nexport default abstract class B { }\nexport type C<T> = T[]\nexport declare class D { }\n'
           'export const enum E { X }\nclass F { }\nexport default interface G { }\ntype = 1\n',
    '.php': '<?php\nfinal readonly class A { }\nreadonly class B { }\nabstract class C { }\ninterface D { }\n'
            'trait E { }\nenum F { }\nclass G { }\n',
    '.f90': 'module A\n  type, extends(G), public :: B\n  end type B\n  type :: C\n  end type\n  type D   ! a point\n  end type D\n'
            '  interface\n    module subroutine s(x)\n    end subroutine\n  end interface\n  interface E\n    module procedure e1, e2\n'
            '  end interface\ncontains\n  subroutine q(v)\n    select type (v)\n    type is (integer)\n    end select\n  end subroutine\n'
            'end module A\nMODULE F\n  TYPE, ABSTRACT, &  ! open\n    PUBLIC :: G\n  END TYPE G\nEND MODULE F\n',
}


class ClassModifiersTest(unittest.TestCase):

    def test_every_type_is_counted_once(self):
        with tempfile.TemporaryDirectory() as folder:
            for extension, source in CASES.items():
                with self.subTest(extension=extension):
                    target = Path(folder) / f'sample{extension}'
                    target.write_text(source, encoding='utf-8')
                    result = analyze_classes(str(target))
                    expected = 'ABCDEF' if extension == '.java' else 'ABCDEFG'
                    self.assertEqual(''.join(sorted(c['name'] for c in result['classes'])), expected)
                    self.assertEqual(result['classCount'], len(expected))

    def test_a_kotlin_class_named_by_a_sentence(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / 'SampleSpec.kt'
            target.write_text('class A {\n  @Nested\n  inner class `an empty list` {\n  }\n  class `x`\n}\n', encoding='utf-8')
            self.assertEqual([(c['name'], c['line']) for c in analyze_classes(str(target))['classes']],
                             [('A', 1), ('an empty list', 3), ('x', 5)])

    def test_c_types_with_an_expression_before_their_body(self):
        source = ('struct A<long double> : B<(sizeof(long double) >= 10)> { };\ntemplate <class T>\nstruct C<T, enable_if_t<(sizeof(T) > 4 && T() <= 8)>> { };\n'
                  'struct D : T::template Q<int> { };\nstruct E<T, void_t<decltype(f().insert({}, g()->h))>> { };\nclass [[nodiscard]] F { };\n'
                  'struct [[deprecated("; {")]] G : H { };\nstruct A<int> a = f({1});\nstruct B b(int c = (1 > 2)) { return {}; }\n')
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / 'sample.hpp'
            target.write_text(source, encoding='utf-8')
            self.assertEqual([(c['name'], c['line']) for c in sorted(analyze_classes(str(target))['classes'], key=lambda c: c['line'])],
                             [('A', 1), ('C', 3), ('D', 4), ('E', 5), ('F', 6), ('G', 7)])

    def test_a_name_of_a_c_type_is_no_type(self):
        """A header of C names its types in fields, parameters and forward declarations far more often than it defines them."""
        used = ('class Ahead;\nstruct ahead;\nenum Small : int;\nunion any;\ntypedef struct ahead ahead_t;\ntemplate <class T> class Later;\n'
                'struct item *next(struct item *,\n    struct item *);\nstruct item make(int a) {\n  struct item it = { 1 };\n'
                '  struct item other;\n}\n')
        defined = ('struct item {\n  struct item *next;\n  struct other by_value;\n  union any u;\n  enum kind k;\n};\n'
                   'class API_EXPORT Widget final : public Base<int, 2>, // the first\n                private Other\n{\n};\n'
                   'struct alignas(16) Wide { };\ntemplate <class T> struct Of<T *> { };\nstruct A::Inner { };\nenum kind { ONE };\n'
                   'class Plain /* { ; */\n#if NEW\n  : public New\n#endif\n{ };\ntypedef struct tag { int a; } tag_t;\nnamespace n { }\n')
        with tempfile.TemporaryDirectory() as folder:
            for extension in ('.h', '.hpp', '.cpp', '.cc', '.cxx'):
                with self.subTest(extension=extension):
                    target = Path(folder) / f'sample{extension}'
                    target.write_text(used + defined, encoding='utf-8')
                    first = used.count('\n')
                    self.assertEqual(sorted(c['line'] - first for c in analyze_classes(str(target))['classes']),
                                     [1, 7, 11, 12, 13, 14, 15, 20, 21])

    def assert_lines(self, source, lines, extensions):
        with tempfile.TemporaryDirectory() as folder:
            for extension in extensions:
                with self.subTest(extension=extension):
                    target = Path(folder) / f'sample{extension}'
                    target.write_text(source, encoding='utf-8')
                    self.assertEqual(sorted(c['line'] for c in analyze_classes(str(target))['classes']), lines)

    def test_a_template_with_its_class_on_the_next_line_is_one_class(self):
        self.assert_lines('template <typename T>\nclass A {\n};\n\ntemplate <typename T, int N>\nstruct B : A<T> {\n};\n'
                          'template <class T> struct C { };\ntemplate <class T>\nclass Ahead;\n', [2, 6, 8], ('.h', '.hpp', '.cpp'))

    def test_a_typedef_of_a_type_without_a_name(self):
        self.assert_lines('typedef struct {\n  int a;\n} point_t;\ntypedef enum\n{\n  ONE\n} kind_t;\ntypedef union {\n  int a;\n} any_t;\n'
                          'typedef struct named {\n  int a;\n} named_t;\n', [1, 4, 8, 11], ('.c', '.h', '.cpp'))
        self.assert_lines('typedef struct { int a; } one_line;\n', [1], ('.c', '.h'))


if __name__ == '__main__':
    unittest.main()
