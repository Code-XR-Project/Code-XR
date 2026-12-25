"""C++, Objective-C, Go, Rust, PHP, Kotlin, Swift, Scala, Dart and Solidity functions in modern
code (holiday audit, round 2). Names, lines and parameters are counted by hand.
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



class CFamilyTest(unittest.TestCase):

    def test_an_else_branch_of_the_preprocessor_opens_no_second_block(self):
        self.assertEqual(found('.cpp', 'int pp(int a) {\n#if A\n  if (a) {\n#else\n  if (!a) {\n#endif\n    x();\n  }\n  return 0;\n}\n'
                                       'int after() { return 1; }\n'),
                         [('pp', 1, 10, 1), ('after', 11, 11, 0)])

    def test_members_defined_outside_a_template_or_class(self):
        self.assertEqual([(f.name, f.start_line, f.end_line, parameter_count(f)) for f in measure(
            '.cpp', 'A::~A() {\n}\ntemplate <class K, class C>\nSkip<K, C>::Skip(C c) : c_{c} {\n}\n'
                    'template <class K, class C>\nvoid Skip<K, C>::go(int a, int b) {\n}\n')],
                         [('A::~A', 1, 2, 0), ('Skip::Skip', 4, 5, 1), ('Skip::go', 7, 8, 2)])

    def test_exported_classes_name_their_methods(self):
        self.assertEqual([f.name for f in measure('.cpp', 'class API_EXPORT X {\n  explicit operator bool() const { return ok; }\n'
                                                          '  void f() { }\n};\n')], ['X::operator bool', 'X::f'])

    def test_objective_c_blocks_and_ivars_are_not_functions(self):
        self.assertEqual(found('.m', '@interface Cache () {\n  int size;\n}\n@end\n@implementation Cache\n- (void)go:(int)a {\n'
                                     '  run(^BOOL(id x) {\n    return YES;\n  });\n}\n@end\n'),
                         [('go:', 6, 10, 1)])


class GoRustPhpTest(unittest.TestCase):

    def test_go_types_with_braces(self):
        self.assertEqual(found('.go', 'package a\nfunc iface(a, b int, c string) interface{} {\n\treturn nil\n}\n'
                                      'func st() struct{ a int } {\n\treturn x\n}\n'
                                      'var fs = []func(int) error{one, two}\nfunc Map[T, U any](xs []T, f func(T) U) []U { return nil }\n'),
                         [('iface', 2, 4, 3), ('st', 5, 7, 0), ('Map', 9, 9, 2)])

    def test_go_type_parameters(self):
        self.assertEqual(found('.go', 'package a\nfunc (l List[E]) apply[P any](f func(E) P) List[P] {\n\treturn nil\n}\n'
                                      'func Map[T, U any](s []T, f func(T) U) []U {\n\treturn nil\n}\n'),
                         [('apply', 2, 4, 1), ('Map', 5, 7, 2)])

    def test_go_parameters_after_a_receive_only_channel(self):
        self.assertEqual(found('.go', 'package a\nfunc w(in <-chan int, out chan<- int, n int) {\n}\n'), [('w', 2, 3, 3)])

    def test_rust_higher_ranked_types_are_not_loops(self):
        source = "fn a<F>(f: F) -> i32\nwhere\n    F: for<'a> Fn(&'a str) -> i32,\n{\n    f(\"\")\n}\nfn b() {}\n"
        self.assertEqual(found('.rs', source), [('a', 1, 6, 1), ('b', 7, 7, 0)])
        self.assertEqual([f.complexity for f in measure('.rs', source)], [1, 1])

    def test_php_references_and_words(self):
        self.assertEqual(found('.php', '<?php\nclass A {\n  public function &ref(array $a) { return $a; }\n'
                                       '  public function list($a, $b) { return 1; }\n  public function print() { }\n}\n'),
                         [('ref', 3, 3, 1), ('list', 4, 4, 2), ('print', 5, 5, 0)])


class KotlinSwiftScalaDartTest(unittest.TestCase):

    def test_a_ternary_of_members_without_their_type(self):
        source = ('func a() { colour = isOn ? .red : .blue }\n'
                  'func b() { x = y?\n  .first\n  z = y?.first }\n')
        self.assertEqual([f.complexity for f in measure('.swift', source)], [2, 1])
        self.assertEqual([f.complexity for f in measure('.dart', 'a(x) { return x ? .start : x?.end; }\n')], [2])

    def test_what_follows_an_arrow_of_kotlin_counts(self):
        # The arrow is no `a->if` of PHP: a lambda or an arm that starts with `when`, `if` or `for`.
        source = ('fun a() { on { call, result ->\n  when (call) {\n    is A -> 1\n    is B -> 2\n    else -> 3\n  }\n} }\n'
                  'fun b(x: X) = x.map { y ->\n  if (y > 1 && z) 1 else 2\n}\n'
                  'fun c(x: X) = when (x) {\n  1 -> if (q) 2 else 3\n  else -> for (i in x) { go(i) }\n}\n')
        self.assertEqual([(f.name, f.complexity, f.max_nesting) for f in measure('.kt', source)],
                         [('a', 3, 1), ('b', 3, 1), ('c', 4, 2)])
        self.assertEqual([f.complexity for f in measure('.php', '<?php\nfunction a($x) { return $x->if + $x->for; }\n')], [1])

    def test_an_if_without_braces_nests_nothing_after_its_expression(self):
        body = 'fun a(x: B) = if (x) 1 else 2\nfun b(x: B) = if (x) 1 else 2\nfun c(x: B) { if (x) { go() } }\n'
        self.assertEqual([f.max_nesting for f in measure('.kt', body)], [1, 1, 1])
        # The children of a Flutter widget: each one is beside the others, not inside the `if` of the one before.
        source = 'build(c) {\n  return Column(children: [\n    if (a) A(),\n    if (b) Row(children: [if (d) D() else E(), F()]),\n' \
                 '    G(onTap: () { if (z) go(); }),\n  ]);\n}\n'
        self.assertEqual([f.max_nesting for f in measure('.dart', source)], [2])

    def test_kotlin_nullable_receivers_and_constructors(self):
        self.assertEqual(found('.kt', 'fun String?.orEmpty2(): String = this ?: ""\nfun f(): List<Int>?\nfun g(a: Int) { }\n'
                                      'class P(val a: Int) {\n  constructor(q: Int, r: Int) : this(q) { go() }\n}\n'),
                         [('orEmpty2', 1, 1, 0), ('g', 3, 3, 1), ('constructor', 5, 5, 2)])

    def test_the_condition_of_a_swift_repeat_opens_nothing(self):
        source = 'func f() {\n  repeat {\n    a()\n  } while b != nil\n  g { c in\n    if c { d() }\n  }\n}\n'
        self.assertEqual([f.max_nesting for f in measure('.swift', source)], [1])

    def test_swift_operators_class_methods_and_where(self):
        self.assertEqual([(f.name, f.start_line, f.end_line) for f in measure(
            '.swift', 'class V {\n  override class func cls(_ a: Int) -> Bool { false }\n  func after() { }\n'
                      '  static func == (l: V, r: V) -> Bool {\n    l.x == r.x\n  }\n'
                      '  func get<T>(_ key: String) -> T?\n  where T: Decodable {\n    return nil\n  }\n}\n')],
                         [('cls', 2, 2), ('after', 3, 3), ('==', 4, 6), ('get', 7, 10)])

    def test_scala_operators(self):
        self.assertEqual([(f.name, f.start_line, f.end_line, parameter_count(f)) for f in measure('.scala', 'class A {\n  def +(o: A): A = new A\n  def ::[T](x: T): L = x\n  def unary_- : A = this\n'
                                         '  def go(a: Int) { }\n}\n')],
                         [('+', 2, 2, 1), ('::', 3, 3, 1), ('unary_-', 4, 4, 0), ('go', 5, 5, 1)])

    def test_dart_functions(self):
        self.assertEqual([(f.name.split('::')[-1], f.start_line, f.end_line) for f in measure(
            '.dart', 'class A {\n  A.body(int a) : x = <int>[], y = {1} { go(); }\n  static A of(Ctx c) { return a; }\n'
                     '  Future<void> delete(int id) async { }\n  void Function(int) cb(String s) { return x; }\n'
                     '  Map<String, dynamic> toJson() => <String, dynamic>{\n    "a": 1,\n  };\n}\n')],
                         [('A.body', 2, 2), ('of', 3, 3), ('delete', 4, 4), ('cb', 5, 5), ('toJson', 6, 8)])


if __name__ == '__main__':
    unittest.main()
