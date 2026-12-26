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

    def test_objective_c_method_with_a_semicolon_before_its_body(self):
        self.assertEqual([(f.name, f.start_line, f.end_line) for f in measure(
            '.m', '@interface A : B\n- (void)go;\n@end\n@implementation A\nstatic int helper(int a) {\n  return a;\n}\n'
                  '- (void)go;\n{\n  x();\n}\n- (int)of:(int)a and:(int)b; { return a; }\n@end\n')],
                         [('helper', 5, 7), ('go', 8, 11), ('of: and:', 12, 12)])

    def test_a_bare_block_after_the_declaration_of_an_objective_c_method_is_no_method(self):
        source = ('@interface A : B\n- (void)go:(int)a;\n@end\n@implementation A {\n  int b;\n}\n- (void)go:(int)a {\n  int x = 1;\n  {\n    if (a) x();\n  }\n'
                  '  y();\n  {\n    z();\n  }\n}\n@end\nvoid f(void) {\n  x();\n  { y(); }\n}\n')
        for extension in ('.m', '.mm'):
            self.assertEqual([(f.name, f.start_line, f.end_line, len(f.lines), f.complexity) for f in measure(extension, source)],
                             [('go:', 7, 16, 10, 2), ('f', 18, 21, 4, 1)])

    def test_an_else_branch_of_the_preprocessor_opens_no_second_block(self):
        self.assertEqual(found('.cpp', 'int pp(int a) {\n#if A\n  if (a) {\n#else\n  if (!a) {\n#endif\n    x();\n  }\n  return 0;\n}\n'
                                       'int after() { return 1; }\n'),
                         [('pp', 1, 10, 1), ('after', 11, 11, 0)])

    def test_parameters_declared_between_the_parentheses_and_the_body(self):
        source = ('static int\nlcp_nakci(f, p, len)\n    fsm *f;\n    u_char *p, buf[MAX];\n    int len, (*cb)();\n{\n'
                  '    return p && len;\n}\nint ZEXPORT deflate(strm)\n    z_streamp strm;\n{ return strm ? 1 : 0; }\n'
                  'main(argc, argv) char **argv; { return 0; }\nint proto(int a, size_t b);\nstruct S { int a; } s;\n'
                  'int now(int a) { return a; }\n')
        functions = measure('.c', source)
        self.assertEqual([(f.name, f.start_line, f.end_line, parameter_count(f), f.complexity) for f in functions],
                         [('lcp_nakci', 2, 8, 3, 2), ('deflate', 9, 11, 1, 2), ('main', 12, 12, 2, 1),
                          ('now', 15, 15, 1, 1)])

    def test_what_looks_like_old_parameters_but_is_not(self):
        self.assertEqual(found('.c', 'int f(size_t) NORETURN;\n{ }\nint g(a) = a;\n{ }\nint v; { }\nLIST(a, b);\n{ }\n'), [])

    def test_a_reference_to_an_rvalue_is_not_a_condition(self):
        for line in ('return g(static_cast<T&&>(x), std::forward<A &&>(y));', 'for (auto&& x : v) go(x);',
                     'for (const auto &&x : v) go(x);', 'for (Row&& row : rows) go(row);', 'Foo&& x = g();',
                     'ns::Foo<int> &&x = g();', 'const Foo &&x = g();', 'auto f = [](auto&& x, Foo&& y) { go(x); };',
                     'auto f = [](Foo&& y, Bar&&... z) { go(y); };', 'using F = void (*)(int&&, T&&);', 'g<T&&, U&&...>();',
                     'decltype(auto)&& x = g();', 'void *t[] = { &&one, &&two };'):
            loops = line.startswith('for')
            f = measure('.cpp', 'void f() {\n  ' + line + '\n}\n')[0]
            self.assertEqual((f.complexity, f.cognitive_complexity), (1 + loops, int(loops)), line)

    def test_the_references_of_a_header_are_not_conditions(self):
        for header in ('void A::set(B&& b)', 'A::A(A &&o) noexcept : b(o.b)', 'T&& get() &&', 'T get() const && noexcept', 'auto h(F && f, T &&... t) -> R&&',
                       'bool operator()(QString &&a, int b) const', 'bool operator&&(B b)', 'void f(const Fn<void()> &&done, U&& v MACRO)'):
            f = measure('.cpp', header + ' { go(); }\n')[0]
            self.assertEqual((f.complexity, f.cognitive_complexity), (1, 0), header)
            f = measure('.cpp', header + ' { return b && t && noexcept(x); }\n')[0]
            self.assertEqual((f.complexity, f.cognitive_complexity), (3, 1), header)

    def test_a_condition_with_any_spacing_is_one(self):
        for line in ('return a && b;', 'return a&&b;', 'if (a&& b) go();', 'if (a &&b) go();', 'x = f(a, b && c);',
                     'x = f(a, b&& c);', 'return std::is_same_v<A, B> && c;', 'return is<A>&&is<B>;', 'return (a) && !b;',
                     'return i++ && b;', 'return a[1] && b;', 'if (const auto x = g(); x && y) go();',
                     'x = a &&\n b;', 'a && b();', 'return (args && ...);', 'return sizeof(int) && 1;', 'assert(a && "text");'):
            f = measure('.cpp', 'void f() {\n  ' + line + '\n}\n')[0]
            self.assertEqual(f.complexity, 2 + line.startswith('if'), line)

    def test_initializers_with_braces_after_noexcept(self):
        self.assertEqual([(f.name, f.start_line, f.end_line, f.complexity) for f in measure(
            '.cpp', 'class A {\n  A(int a) noexcept : m {a}, n {}\n  {\n    if (a) go();\n  }\n  void f() { }\n};\n')],
                         [('A::A', 2, 5, 2), ('A::f', 6, 6, 1)])

    def test_a_constructor_with_a_hundred_initializers(self):
        members = ', '.join(f'm{i}(a)' for i in range(100))
        self.assertEqual(found('.cpp', f'A::A(int a)\n  : {members}\n{{\n  go();\n}}\nvoid f() {{ }}\n'),
                         [('A', 1, 5, 1), ('f', 6, 6, 0)])

    def test_a_function_that_is_one_try_block(self):
        self.assertEqual(found('.cpp', 'void A::f(int a) noexcept\ntry\n{\n  go();\n}\ncatch (...)\n{\n}\nvoid g() { }\n')[0][:2],
                         ('f', 1))

    def test_a_function_in_capitals_that_returns_a_struct(self):
        for before in ('ATTR()\nstatic inline struct t *GET(int h)', 'struct t *GET(int h)', 'static enum t GET(int h)'):
            for extension in ('.c', '.h', '.cpp'):
                self.assertEqual([f.name for f in measure(extension, before + '\n{\n  return h;\n}\n')], ['GET'], before)

    def test_an_attribute_before_the_name_of_a_class(self):
        for before in ('UCLASS(Blueprintable)\nclass GAME_API A : public B', 'struct [[nodiscard]] A', 'struct alignas(8) A',
                       'template <> struct A<int(int)>'):
            self.assertEqual([f.name for f in measure('.cpp', before + ' {\n  void f() { }\n};\n')], ['A::f'], before)

    def test_members_defined_outside_a_template_or_class(self):
        self.assertEqual([(f.name, f.start_line, f.end_line, parameter_count(f)) for f in measure(
            '.cpp', 'A::~A() {\n}\ntemplate <class K, class C>\nSkip<K, C>::Skip(C c) : c_{c} {\n}\n'
                    'template <class K, class C>\nvoid Skip<K, C>::go(int a, int b) {\n}\n')],
                         [('A::~A', 1, 2, 0), ('Skip::Skip', 4, 5, 1), ('Skip::go', 7, 8, 2)])

    def test_exported_classes_name_their_methods(self):
        self.assertEqual([f.name for f in measure('.cpp', 'class API_EXPORT X {\n  explicit operator bool() const { return ok; }\n'
                                                          '  void f() { }\n};\n')], ['X::operator bool', 'X::f'])

    def test_a_header_of_cpp_is_read_as_cpp(self):
        source = ('namespace y {\nclass API Out {\n public:\n  Out& operator=(const Out& o) { return *this; }\n'
                  '  int size() const { return n; }\n};\n'
                  'inline Out& operator<<(Out& o, bool v) {\n  return o.put(v);\n}\n'
                  'inline Out& operator<<(Out& o, int v) {\n  return o.put(v);\n}\n}\n')
        self.assertEqual(spans('.h', source), spans('.cpp', source))
        self.assertEqual(len(measure('.h', source)), 4)
        # One sign is enough, whichever it is.
        for source in ('inline bool operator==(A a, A b) {\n  return a.x == b.x;\n}\n',
                       'template <typename T>\nT operator+(T a, T b) {\n  return a;\n}\n'):
            self.assertEqual(len(measure('.h', source)), 1, source)

    def test_a_header_of_c_stays_c(self):
        # Words of C++ that C uses as names, and the guard for C++ of nearly every header.
        source = ('#ifdef __cplusplus\nextern "C" {\n#endif\nstruct class *class_of(struct class *class);\n'
                  'static inline int f(struct template *template, int namespace, int operator) {\n'
                  '  return template->private < namespace ? operator : 0;\n}\n#ifdef __cplusplus\n}\n#endif\n')
        self.assertEqual(found('.h', source), [('f', 5, 7, 3)])
        self.assertEqual(found('.h', source), found('.c', source))

    def test_macros_and_attributes_around_the_name(self):
        # cJSON, the Apache libraries, OpenSSL, GCC attributes, the lock annotations of Abseil and LevelDB.
        for source in ('API_PUBLIC(cJSON *) f(int a)\n{\n}\n', 'static void __attribute__((noinline)) f(int a)\n{\n}\n',
                       'int __declspec(dllexport) f(int a)\n{\n}\n', 'int f(int a) REQUIRES(mu)\n{\n}\n',
                       'int f(int a) NOEXCEPT\n{\n}\n', 'const char *f(int a) __attribute__((format(printf, 1, 2)))\n{\n}\n'):
            for extension in ('.c', '.cpp', '.m'):
                self.assertEqual(found(extension, source), [('f', 1, 3, 1)], source)
        # A macro that is the name stays so, and the ones that stand alone before a function are none.
        self.assertEqual(found('.c', 'TEST(a, b) {\n}\n'), [('TEST', 1, 2, 2)])
        self.assertEqual(found('.c', 'static MARK(1) MARK(2)\nconst char *g(int a) {\n}\n'), [('g', 2, 3, 1)])

    def test_functions_that_return_a_struct_or_an_enum(self):
        for returned in ('struct pair', 'static enum state', 'static inline union u', 'const struct pair', 'struct pair *'):
            for extension in ('.c', '.cpp', '.m'):
                self.assertEqual(found(extension, returned + ' f(int a)\n{\n}\n'), [('f', 1, 3, 1)], returned)
        self.assertEqual(found('.c', 'struct page *__alloc(int a)\n{\n}\n'), [('__alloc', 1, 3, 1)])
        self.assertEqual([f.name for f in measure('.cpp', 'struct A {\n  struct B g() { }\n  enum C h() { }\n};\n'
                                                          'class __declspec(dllexport) D : public E<int(int)> {\n  void f() { }\n};\n'
                                                          'struct V operator+(struct V a, struct V b) { }\n')],
                         ['A::g', 'A::h', 'D::f', 'operator +'])

    def test_a_loop_made_with_a_macro_is_part_of_its_function(self):
        source = ('int f(int a)\n{\n  list_for_each_entry(p, head, list) {\n    if (p) a++;\n  }\n'
                  '  for (;;) {\n    TAILQ_FOREACH(q, a, b) {\n      if (q) a++;\n    }\n  }\n  return a;\n}\n')
        for extension in ('.c', '.cpp', '.m'):
            self.assertEqual([(f.name, f.start_line, f.end_line, f.complexity) for f in measure(extension, source)],
                             [('f', 1, 12, 4)], extension)
        source = 'void f() {\n  struct Local {\n    Local() { }\n    void g() { }\n  };\n}\nBOOST_AUTO_TEST_CASE(x) {\n}\n'
        self.assertEqual([f.name.split('::')[-1] for f in measure('.cpp', source)], ['f', 'Local', 'g', 'BOOST_AUTO_TEST_CASE'])

    def test_an_enum_of_objective_c_is_no_function(self):
        source = ('typedef NS_ENUM(NSInteger, Status) {\n  StatusOne,\n};\ntypedef NS_OPTIONS(NSUInteger, Flags) {\n  FlagOne = 1 << 0,\n};\n'
                  'static int f(int a) {\n  return a;\n}\n')
        for extension in ('.h', '.m'):
            self.assertEqual(found(extension, source), [('f', 7, 9, 1)])

    def test_rvalue_references_and_operator_new_and_delete(self):
        source = ('T&& take(T& a) {\n}\nstruct A {\n  A&& move() && { }\n  void* operator new(size_t n) { }\n};\n'
                  'void operator delete[](void* p) noexcept {\n}\n')
        self.assertEqual([f.name for f in measure('.cpp', source)], ['take', 'A::move', 'A::operator new', 'operator delete [ ]'])

    def test_objective_c_blocks_and_ivars_are_not_functions(self):
        self.assertEqual(found('.m', '@interface Cache () {\n  int size;\n}\n@end\n@implementation Cache\n- (void)go:(int)a {\n'
                                     '  run(^BOOL(id x) {\n    return YES;\n  });\n}\n@end\n'),
                         [('go:', 6, 10, 1)])


class GoRustPhpTest(unittest.TestCase):

    def test_the_for_of_a_rust_impl_is_not_a_loop(self):
        source = 'fn f() {\n  impl<K: A> T for X {}\n  impl T for Y<K> {}\n  let a = for x in y {};\n}\n'
        self.assertEqual([f.complexity for f in measure('.rs', source)], [2])

    def test_functions_of_one_var_block_have_their_own_lines(self):
        self.assertEqual(found('.go', 'package a\nvar (\n\tone = func(a int) int {\n\t\treturn a\n\t}\n\tb = 1\n'
                                      '\ttwo = func() {\n\t\tgo1()\n\t}\n)\n'),
                         [('one', 3, 5, 1), ('two', 7, 9, 0)])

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

    def test_an_if_in_a_map_or_a_struct_nests_nothing_after_its_item(self):
        source = "f(a) {\n  return post(headers: {\n    if (a) 'x': 1,\n    if (b) 'y': 2,\n    if (c) 'z': 3,\n  });\n}\n"
        self.assertEqual([f.max_nesting for f in measure('.dart', source)], [1])
        source = ('fn f(a: u8) X {\n  g(.{\n    .a = if (a) 1 else 2,\n    .b = if (b) 1 else 2,\n  });\n  return switch (a) {\n'
                  '    1 => if (a) 1 else 2,\n    else => if (b) 1 else 2,\n  };\n}\n'
                  'fn g(a: u8) void {\n  if (a) for (b, 0..) |c, i| if (c) h(i);\n}\n')
        self.assertEqual([f.max_nesting for f in measure('.zig', source)], [2, 3])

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

    def test_scala_without_braces(self):
        source = ('object A:\n  def one(x: Int): Int =\n    val a = x + 1\n    if a > 2 then\n      a\n    else 4\n\n'
                  '  private def two(\n      x: Int\n  ): Int =\n    def inner(y: Int) =\n      val z = y\n      z + 1\n'
                  '    inner(x) match\n      case 1 => 2\n      case _ => 3\n\n'
                  '  def three = for\n    a <- b\n    c <- d\n  yield a\n  def four = 1\n')
        self.assertEqual([(f.name, f.start_line, f.end_line, f.complexity) for f in measure('.scala', source)],
                         [('one', 2, 6, 2), ('two', 8, 16, 2), ('inner', 11, 13, 1), ('three', 18, 21, 2), ('four', 22, 22, 1)])
        # With braces: the line of the first `def` is the one of the class, and the others are not inside it.
        self.assertEqual(found('.scala', 'class B { def f = 1\n  def g =\n    if (a) h()\n    else\n      k\n  def i = {\n    j\n  }\n}\n'),
                         [('f', 1, 1, 0), ('g', 2, 5, 0), ('i', 6, 8, 0)])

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
