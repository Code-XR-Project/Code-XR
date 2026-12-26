"""JavaScript and TypeScript functions in modern code (holiday audit, round 2): arrows, types,
decorators, files without semicolons. Names, lines and parameters are counted by hand.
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



class ArrowTest(unittest.TestCase):

    def test_a_generic_arrow_has_the_name_it_is_given(self):
        self.assertEqual(found('.ts', 'const f = <T>(x: T) => {\n  return x;\n};\nconst g = async <T extends A<B>>(x: T): Promise<T> => x;\n'
                                      'class A { m = <T,>(x: T) => 1; }\ngo(<T>(x: T) => x);\n'),
                         [('f', 1, 3, 1), ('g', 4, 4, 1), ('m', 5, 5, 1), ('(anonymous)', 6, 6, 1)])

    def test_a_quote_in_a_pattern_or_a_comment_inside_a_template(self):
        for hole in (r'''v.replace(/"/g, '""')''', r'''v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")''', r'''v.replace(/(["`])/g, '$1')''',
                     r'''v.replace(/[&<>"'/]/g, (c) => `&#${c};`)''', '''v /* it's */''', '''/^["{]/.test(v) ? 1 : 2''',
                     '''v // it's\n''', '''v / 2 + "/" + (v) / 3''', '''v++ / 2'''):
            for extension in ('.js', '.ts', '.tsx'):
                source = 'function f(v) { return `"${' + hole + '}"`; }\nfunction g() {\n  return 1;\n}\n'
                last = hole.count('\n')
                self.assertEqual(found(extension, source)[-1], ('g', 2 + last, 4 + last, 0), hole)
        self.assertEqual(found('.ts', 'const a = `${b[0] / c}` + d / e;\nfunction g() {}\n'), [('g', 2, 2, 0)])

    def test_a_tag_that_closes_itself_inside_a_template(self):
        for hole in ('render(<App {...props} />)', 'render(<App a={1}/>)', 'render(<p>{a}/{b}</p>)'):
            source = 'function f(props) {\n  return `<!doctype html>${' + hole + '}</html>`;\n}\nfunction g() {}\n'
            for extension in ('.js', '.tsx'):
                self.assertEqual(found(extension, source), [('f', 1, 3, 1), ('g', 4, 4, 0)], hole)

    def test_a_pattern_that_begins_with_a_blank_or_an_equals_sign(self):
        for pattern in ('/ {/', '/ `/g', "/ '/", '/ [[]/', '/="/', '/ \\/*/'):
            for extension in ('.js', '.ts', '.tsx'):
                source = 'function f(v) {\n  return v.split(' + pattern + ')[0];\n}\nfunction g() {}\n'
                self.assertEqual(found(extension, source), [('f', 1, 3, 1), ('g', 4, 4, 0)], pattern)
        self.assertEqual([f.complexity for f in measure('.js', "const f = (v) => v.replace(/ ?- ?/g, '-');\n")], [1])
        self.assertEqual(found('.js', 'const f = (split, b) => (split / 2 + b / 3) / (b) / 4;\nconst g = (o) => o / b /= 2;\n'),
                         [('f', 1, 1, 2), ('g', 2, 2, 1)])

    def test_an_arrow_ends_before_the_parenthesis_around_it(self):
        self.assertEqual(found('.tsx', 'const a = items.map((i) => (\n  i\n)\n)\n'), [('(anonymous)', 1, 3, 1)])
        self.assertEqual(found('.ts', 'a.then((r) =>\n  r\n)\n'), [('(anonymous)', 1, 2, 1)])
        self.assertEqual([f.to_record()['nloc'] for f in measure('.ts', 'a.then((r) =>\n  r\n)\n')], [2])

    def test_an_object_in_a_ternary_is_not_the_end_of_the_arrow(self):
        self.assertEqual(found('.ts', 'const f = (a) =>\n  a\n    ? { b: 1 }\n    : a\n\nconst g = () => 1\n'),
                         [('f', 1, 4, 1), ('g', 6, 6, 0)])

    def test_a_comparison_is_not_the_start_of_type_arguments(self):
        self.assertEqual(found('.js', 'i<n&&f.then((a)=>{b()})\nlist.every(o=>o<n||(()=>{throw 1})())\n'),
                         [('(anonymous)', 1, 1, 1), ('(anonymous)', 2, 2, 1), ('(anonymous)', 2, 2, 0)])

    def test_a_ternary_in_parentheses_is_not_an_optional_parameter(self):
        self.assertEqual(found('.tsx', 'const x = { a: n > 2 ? (\n  b\n) : (\n  c.map((d) => e)\n) }\n'),
                         [('(anonymous)', 4, 4, 1)])

    def test_an_arrow_in_each_branch_of_a_ternary(self):
        self.assertEqual(found('.ts', 'const t = c ?\n  (a) => 1 :\n  (b, d) => 2\n'),
                         [('(anonymous)', 2, 2, 1), ('(anonymous)', 3, 3, 2)])

    def test_an_arrow_that_returns_an_arrow(self):
        self.assertEqual(found('.ts', 'const f = (a) => (b) => {\n  go(a, b)\n}\n'),
                         [('(anonymous)', 1, 3, 1), ('f', 1, 3, 1)])

    def test_default_export(self):
        self.assertEqual(found('.js', 'export default () => 1\n'), [('(anonymous)', 1, 1, 0)])


class TypeTest(unittest.TestCase):

    def test_function_types_are_not_functions(self):
        for source in ("type A = { a: (x: number) => void; b: string }\n",
                       "interface I { a?: boolean\n  'on:x'?: (value: boolean) => void\n}\n",
                       "const { data } = useState<{ a: string; cb: (x: number) => void }>({ a: '' })\n",
                       "const c = x as { a: () => void }\n"):
            with self.subTest(source=source):
                self.assertEqual(found('.ts', source), [])

    def test_object_types_in_the_signature(self):
        self.assertEqual(found('.ts', 'async function big({ a, b }: { a: A; b: (x: string) => void }): Promise<{ r: string[] }> {\n'
                                      '  return a\n}\nfunction isX(a: unknown): a is { b: string } {\n  return !!a\n}\n'
                                      'function pair(k: string): [string, (n: string | null) => void] {\n  return k\n}\n'),
                         [('big', 1, 3, 1), ('isX', 4, 6, 1), ('pair', 7, 9, 1)])

    def test_a_vue_property_whose_key_is_type(self):
        self.assertEqual(found('.ts', "export default {\n  order: {\n    type: Array as PropType<Ctx<any>['order']>,\n"
                                      "    default: () => {\n      return [1]\n    },\n  },\n}\n"),
                         [('default', 4, 6, 0)])


class ClassTest(unittest.TestCase):

    def test_decorators_and_modifiers(self):
        self.assertEqual(found('.ts', "@Component({ selector: 'x' })\nclass K {\n"
                                      "  constructor(@Inject(X) private readonly a: A, public b: B) { }\n"
                                      "  @HostListener('x', ['$event']) onX(e) { return 1 }\n}\n"),
                         [('constructor', 3, 3, 2), ('onX', 4, 4, 1)])

    def test_methods_named_like_keywords(self):
        self.assertEqual(found('.js', 'class K {\n  delete(id) { return 1 }\n  catch(fn) { return 2 }\n  [Symbol.iterator]() { return 3 }\n}\n'
                                      'const o = { for: (y) => y }\n'),
                         [('delete', 2, 2, 1), ('catch', 3, 3, 1), ('[Symbol.iterator]', 4, 4, 0), ('for', 6, 6, 1)])

    def test_fields_without_semicolons(self):
        self.assertEqual(found('.ts', 'class K {\n  private x: string\n  cb: (x: number) => void\n  handler = (e: E): void => {\n    go(e)\n  }\n'
                                      '  over(a: string): void\n  run(a: number): { ok: boolean } { return { ok: true } }\n}\n'),
                         [('handler', 4, 6, 1), ('run', 8, 8, 1)])

    def test_methods_whose_return_type_has_parentheses(self):
        self.assertEqual(found('.ts', 'class K {\n  subscribe(listener: L): () => void {\n    this.all.add(listener)\n'
                                      '    return () => this.all.delete(listener)\n  }\n'
                                      '  all(a: A, b: B): (C | D)[] { return [a, b] }\n'
                                      '  static of(): ((n: N) => void) | null { return null }\n  abstract cut(): (A | B)\n}\n'
                                      'const o = { on(e: E): (x: X) => void { return e } }\nconst p = { a: c ? f(x) : d, off(y) { return y } }\n'),
                         [('subscribe', 2, 5, 1), ('(anonymous)', 4, 4, 0), ('all', 6, 6, 2), ('of', 7, 7, 0),
                          ('on', 10, 10, 1), ('off', 11, 11, 1)])


class JsxTextTest(unittest.TestCase):
    """What is between the tags is text: no string, no comment, no keyword. The code in `{...}` counts."""

    def counted(self, source, extension='.tsx'):
        return [(f.name, f.start_line, f.end_line, f.complexity) for f in measure(extension, source)]

    def test_words_and_marks_of_the_text_are_not_code(self):
        after = '\nfunction next() {\n  return 1;\n}\n'
        for body, complexity in (
                ("<p>Don't {a && b}</p>", 2), ('<p>Wait for it if you can, while it lasts</p>', 1),
                ('<p>see http://x.y {a && b}</p>', 2), ('<p>Don`t (a {b}</p>', 1), ('<p><b>a</b>{a ? 1 : 2}</p>', 2),
                ('<p>{a && <D v={b} />}</p>', 2), ('<ul>{a.map((i) => <D v={i} />)}</ul>', 1), ('<>a -> b {/* no */}</>', 1),
                ('<Show if={a} for="b" title="it\'s">x</Show>', 1), ('<A.B<T> c-d=<i/> {...b}>if</A.B>', 1)):
            for extension in ('.tsx', '.js'):
                rows = [r for r in self.counted(f'function f() {{\n  return {body};\n}}' + after, extension) if r[0] != '(anonymous)']
                self.assertEqual(rows, [('f', 1, 3, complexity), ('next', 4, 6, 1)], body)

    def test_the_lines_of_the_text_are_lines_of_the_function(self):
        source = "function f() {\n  return (\n    <p title='a\n b'>\n      It's\n\n      for {a}\n    </p>\n  );\n}\n"
        self.assertEqual([(f.end_line, f.to_record()['nloc'], f.complexity) for f in measure('.tsx', source)], [(10, 9, 1)])

    def test_what_only_looks_like_a_tag(self):
        self.assertEqual(self.counted('const f = <T,>(a: T) => { return a ? 1 : 2; };\nconst g = <T extends A>(a: T) => { return a && 1; };\n'
                                      'function h() { return <p/>; }\n')[2], ('h', 3, 3, 1))
        self.assertEqual(self.counted('function f(a) {\n  const b = (<any>a).c || a < 1;\n  return "</any>" && <A>b;\n}\n'
                                      'const g = <T>(a: T) => { return a && 1; };\n', '.ts')[0], ('f', 1, 4, 3))
        # being written: the tag that is not closed is read as code, and what follows is measured
        self.assertEqual(self.counted('function f() { return <p>a <b>c</p>; }\nfunction g() { return a && 1; }\n')[1], ('g', 2, 2, 2))


if __name__ == '__main__':
    unittest.main()
