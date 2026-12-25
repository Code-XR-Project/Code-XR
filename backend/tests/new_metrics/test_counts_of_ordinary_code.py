"""Counts that went wrong in ordinary code, found by comparing the metrics of real projects with the syntax tree
of each language (Python's ast, the TypeScript compiler, gocyclo and gocognit). Counted by hand here.
"""

import sys
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[2] / 'src' / 'tools'
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

from code_metrics import LANGUAGES, analyze_source  # noqa: E402


def only(language, source):
    found = analyze_source(source, LANGUAGES[language])[0]
    assert len(found) == 1, [func.name for func in found]
    return found[0]


class ConditionalOperatorTests(unittest.TestCase):
    def test_type_arguments_with_a_comma_in_a_branch(self):
        for language, source in (
                ('TypeScript', 'function f(a) { return a ? b as Record<string, unknown> : {}; }'),
                ('Java', 'class A { Object f() { return a ? new HashMap<String, List<Integer>>() : b; } }'),
                ('C#', 'class A { object F() { return a ? new Dictionary<string, int>() : b; } }')):
            func = only(language, source)
            self.assertEqual((func.complexity, func.cognitive_complexity), (2, 1), source)

    def test_a_conditional_type_is_not_a_branch(self):
        func = only('TypeScript', 'function f<S>(a: { b: S extends string ? A : B }) { let c: S extends D ? 1 : 2; }')
        self.assertEqual((func.complexity, func.cognitive_complexity), (1, 0))

    def test_a_default_value_counts(self):
        self.assertEqual(only('JavaScript', 'function f(a = b ?? 1, c = d ? 1 : 2) { return a; }').complexity, 3)
        self.assertEqual(only('C++', 'A::A(int a) : b_(a ? 1 : 2) { }').complexity, 2)
        # neither a reference, a nullable type, nor the name of an operator
        self.assertEqual(only('C++', 'void f(T&& a, U&& b) { }').complexity, 1)
        self.assertEqual(only('PHP', '<?php function f(?int $a, ?A $b = null): ?string { return $a; }').complexity, 1)
        self.assertEqual(only('Swift', 'func || (a: T, b: T) -> T { return a }').complexity, 1)
        self.assertEqual(only('PHP', '<?php class A { function f(): ?A { return $a; } }').complexity, 1)

    def test_the_type_of_this_is_not_a_parameter(self):
        self.assertEqual(only('TypeScript', 'function f(this: Window, a: number) { }').to_record()['parameter_count'], 1)


class BracelessBodyTests(unittest.TestCase):
    def test_nesting_of_statements_one_per_line(self):
        for language in ('C', 'JavaScript', 'Java'):
            source = 'void f() {\n  if (a)\n    for (;;)\n      if (b)\n        c();\n  d();\n}'
            source = {'JavaScript': source.replace('void', 'function'), 'Java': f'class A {{ {source} }}'}.get(language, source)
            func = only(language, source)
            self.assertEqual((func.max_nesting, func.cognitive_complexity), (3, 6), language)


class ArmTests(unittest.TestCase):
    def test_arms_whose_pattern_ends_in_a_brace(self):
        for language, source in (
                ('Rust', 'fn f(e: E) -> i32 { match e { E::A { .. } => 1, E::B { x } => x, _ => 3 } }'),
                ('C#', 'class A { int F(string s) => s switch { { Length: > 3 } => 1, null => 2, _ => 3 }; }'),
                ('Kotlin', 'fun f(a: List<Int>) = when {\n a.any { it > 1 } -> 1\n a.isEmpty() -> 2\n else -> 3\n}'),
                ('PowerShell', 'function f($a) { switch ($a) {\n { $_ -gt 3 } { 1 }\n { $_ -gt 2 } { 2 }\n default { 4 } } }')):
            self.assertEqual(only(language, source).complexity, 3, language)


if __name__ == '__main__':
    unittest.main()
