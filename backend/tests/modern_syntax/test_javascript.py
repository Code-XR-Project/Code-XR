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


if __name__ == '__main__':
    unittest.main()
