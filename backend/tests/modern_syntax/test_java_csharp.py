"""Java and C# functions in modern code (holiday audit, round 2): records, sealed types, properties,
expression bodies, tuples. Names, lines and parameters are counted by hand.
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from measure import measure, parameter_count, spans  # noqa: E402


def found(extension, source):
    """[(name without its class, first line, last line, parameters)]"""
    return [(name, start, end, parameter_count(f)) for (name, start, end), f in zip(
        spans(extension, source), measure(extension, source))]



class JavaTest(unittest.TestCase):

    def test_methods_named_like_words_of_another_language(self):
        self.assertEqual(found('.java', 'interface Shape {\n  static Shape of(double r) { return null; }\n'
                                        '  default void with(String a) { a.trim(); }\n  void match(int a, int b) {\n  }\n}\n'),
                         [('of', 2, 2, 1), ('with', 3, 3, 1), ('match', 4, 5, 2)])

    def test_a_method_called_record(self):
        self.assertEqual(found('.java', 'class Timer {\n  void record(long a, Unit b) {\n    if (a > 0) add(a);\n  }\n'
                                        '  public <T> T record(Supplier<T> f) { return f.get(); }\n  void add(long a) { }\n}\n'),
                         [('record', 2, 4, 2), ('record', 5, 5, 1), ('add', 6, 6, 1)])

    def test_the_compact_constructor_of_a_record(self):
        self.assertEqual(found('.java', 'record Range(int lo, int hi) {\n  Range {\n    if (lo > hi) throw new E();\n  }\n'
                                        '  int size() { return hi - lo; }\n}\n'),
                         [('Range', 2, 4, 0), ('size', 5, 5, 0)])

    def test_a_record_is_a_type_not_a_function(self):
        self.assertEqual(found('.java', '@Json("x")\nrecord P(@NotNull String a) {\n}\nclass B {\n  @Bean("b") A make(int c) { return d; }\n}\n'),
                         [('make', 5, 5, 1)])

    def test_enum_constants_with_a_body_are_not_methods(self):
        self.assertEqual(found('.java', 'enum Op {\n  PLUS("+") { int go(int a) { return a; } },\n  MINUS("-") { int go(int a) { return -a; } };\n'
                                        '  Op(String s) { }\n}\n'),
                         [('go', 2, 2, 1), ('go', 3, 3, 1), ('Op', 4, 4, 1)])


class CSharpTest(unittest.TestCase):

    def test_a_property_whose_type_has_a_tuple_in_it(self):
        self.assertEqual([(name, start, end) for name, start, end in spans(
            '.cs', 'class A {\n  Dictionary<(A, B), C> P => x;\n  Dictionary<(A, B), C> Q { get { return 1; } }\n}\n')],
                         [('get_P', 2, 2), ('get_Q', 3, 3)])

    def check(self, members, expected):
        self.assertEqual(sorted(found('.cs', f'public class A\n{{\n{members}\n}}\n')), sorted(expected))

    def test_nullable_and_tuple_results(self):
        self.check('  public int? F(int a) { return a; }\n  private (int A, string? B) Tup(string s) { return (1, s); }\n'
                   '  public string? Name(int a) => null;',
                   [('F', 3, 3, 1), ('Tup', 4, 4, 1), ('Name', 5, 5, 1)])

    def test_explicit_interface_implementations(self):
        self.check('  void IDisposable.Dispose() { x(); }\n  void ICollection<int>.Clear() { x(); }',
                   [('Dispose', 3, 3, 0), ('Clear', 4, 4, 0)])

    def test_properties_and_indexers(self):
        self.check('  [Attr(1)]\n  public string[] Names { get { return n; } }\n  public int this[int i] { get => d[i]; set { d[i] = value; } }',
                   [('get_Names', 4, 4, 0), ('get_this', 5, 5, 0), ('set_this', 5, 5, 1)])

    def test_lambdas_and_switch_arms_are_not_accessors(self):
        self.check('  Func<int> f = () => 1;\n  int G(object o) => o switch\n  {\n    int i when i > 0 => 1,\n    _ => 0\n  };\n'
                   '  int H() { return list.Select(e => e.Id).Count(); }',
                   [('G', 4, 8, 1), ('H', 9, 9, 0)])

    def test_an_expression_body_on_the_next_line(self):
        self.check('  Task<int> Q<A, B>(int a, int b) =>\n    Run<A, B>(a,\n      b);\n  void H() { }',
                   [('Q', 3, 5, 2), ('H', 6, 6, 0)])

    def test_conversion_operators(self):
        self.check('  public static implicit operator int(A a) => a.x;\n  public static A operator +(A a, A b) { return a; }',
                   [('operator int', 3, 3, 1), ('operator +', 4, 4, 2)])


if __name__ == '__main__':
    unittest.main()
