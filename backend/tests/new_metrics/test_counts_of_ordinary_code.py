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


class CognitiveSequenceTests(unittest.TestCase):
    """A run of like boolean operators is +1, however it is laid out and whatever its operands are."""

    def check(self, language, source, expected):
        self.assertEqual(only(language, source).cognitive_complexity, expected, source)

    def test_one_operand_per_line(self):
        self.check('Python', 'def f(a, b, c):\n    if (\n        a\n        and b\n        and c\n    ):\n        pass\n', 2)
        self.check('Java', 'class A { boolean f() {\n return a\n   && b\n   && c;\n } }', 1)
        self.check('Python', 'def f(a, b):\n    x = a and b\n    y = a and b\n', 2)

    def test_members_calls_and_keys_as_operands(self):
        self.check('C', 'int f(T *a) { return a->b && a->c && a->d; }', 1)
        self.check('PHP', '<?php function f($a) { return $a->b && $a->c && $a->d; }', 1)
        self.check('Perl', 'sub f { return $a->{x} && $a->{y} && $a->{z}; }', 1)
        self.check('Java', 'class A { boolean f() { return a && g(1, 2) && b; } }', 1)
        self.check('Rust', 'fn f() -> bool { a()? && b()? && c()? }', 1)

    def test_functions_as_operands(self):
        for callback in ('function (x) { return x; }', '(x) => { return x; }', '(x) => x'):
            func = next(func for func in analyze_source(
                f'function f() {{ return a && b.some({callback}) && c; }}', LANGUAGES['JavaScript'])[0] if func.name == 'f')
            self.assertEqual(func.cognitive_complexity, 1, callback)

    def test_commands_of_a_subshell(self):
        self.check('Shell', 'f() {\n  (\n    a || true\n    b || true\n    [ c ] &&\n      d && e\n  )\n}', 3)
        self.check('Shell', 'f() {\n  x=$(a && b\n    c && d)\n}', 2)

    def test_brackets(self):
        self.check('JavaScript', 'function f() { return a && (b && c); }', 1)
        self.check('JavaScript', 'function f() { return a && (b || c) && d; }', 3)
        self.check('JavaScript', 'function f() { return a && !(b && c); }', 2)
        self.check('JavaScript', 'function f() { return (a || 0) - (b || 0); }', 2)
        self.check('Python', 'def f(a, b, c):\n    if (a or b) or c:\n        pass\n', 2)
        self.check('C', 'void f() { if (a && b) c && d; }', 3)


class CognitiveKeywordTests(unittest.TestCase):
    def check(self, language, source, expected):
        self.assertEqual(only(language, source).cognitive_complexity, expected, source)

    def test_a_name_is_not_a_keyword_of_another_language(self):
        self.check('Python', 'def f(repeat):\n    loop = get_loop()\n    loop.run(repeat)\n    return trap\n', 0)
        self.check('JavaScript', 'function f(guard, until) { const loop = guard; return until + loop; }', 0)
        self.check('Erlang', 'f(L) -> lists:foreach(fun(X) -> g(X) end, L).', 0)

    def test_a_loop_or_a_handler_that_is_a_method(self):
        self.check('Ruby', 'def f(a)\n  loop do\n    break if a\n  end\nend\n', 2)
        self.check('Ruby', 'def f(loop)\n  loop.run\n  g(loop)\nend\n', 0)
        self.check('Perl', 'sub f { try { x(); } catch { y(); }; }', 1)
        self.check('Perl', 'sub f { try { x(); } catch ($e) { y(); } }', 1)
        self.check('Perl', 'sub f { my %h = (catch => 1); return catch(1); }', 0)

    def test_a_variable_named_end_before_an_if(self):
        self.check('Python', 'def f(end, start):\n    if start:\n        start = end\n    if end:\n        pass\n', 2)
        self.check('Lua', 'function f(a)\n  if a then x() end\n  if a then y() end\nend', 2)

    def test_else_of_a_conditional_expression_on_its_line(self):
        self.check('Python', 'def f(x):\n    return (\n        1\n        if x\n        else 2\n    )\n', 1)

    def test_an_if_inside_an_else_is_not_an_else_if(self):
        for language, source in (
                ('Ruby', 'def f(a)\n  if a\n    1\n  else\n    if b\n      2\n    end\n  end\nend\n'),
                ('Lua', 'function f(a)\n  if a then\n    x()\n  else\n    if b then\n      y()\n    end\n  end\nend\n'),
                ('Shell', 'f() {\n  if a; then\n    x\n  else\n    if b; then\n      y\n    fi\n  fi\n}\n'),
                ('Fortran', 'subroutine f(a)\n if (a) then\n  x = 1\n else\n  if (b) then\n   x = 2\n  end if\n end if\n'
                            'end subroutine\n')):
            self.check(language, source, 4)          # if, else, and an if one level down
        self.check('C', 'void f() { if (a) x(); else\n if (b) y(); }', 2)

    def test_conditional_operator_between_functions(self):
        source = 'function f(a) { return a ? () => 1 : () => 2; }'
        outer = next(func for func in analyze_source(source, LANGUAGES['JavaScript'])[0] if func.name == 'f')
        self.assertEqual((outer.complexity, outer.cognitive_complexity), (2, 1))


class PythonStatementTests(unittest.TestCase):
    def test_the_block_of_a_condition_with_a_walrus_or_a_backslash(self):
        for condition in ('found := g()', 'a and \\\n            b'):
            func = only('Python', f'def f(a, b):\n    if {condition}:\n        for x in a:\n            pass\n')
            self.assertEqual(func.max_nesting, 2, condition)
            self.assertEqual(func.cognitive_complexity, 4 if 'and' in condition else 3, condition)

    def test_variables_named_case_and_match(self):
        func = only('Python', 'def f(x):\n    case = x\n    match: str = case\n    case.strip()\n    return match\n')
        self.assertEqual((func.complexity, func.cognitive_complexity, func.max_nesting), (1, 0, 0))
        func = only('Python', 'def match(self):\n    return 1\n')
        self.assertEqual(func.cognitive_complexity, 0)

    def test_a_function_with_only_a_docstring_ends_with_it(self):
        func = only('Python', 'def f():\n    """One.\n\n    Two.\n    """\n')
        self.assertEqual((func.start_line, func.end_line, len(func.lines)), (1, 5, 1))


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

    def test_what_looks_like_a_conditional_type_or_a_wildcard(self):
        for expected, language, source in (
                (2, 'TypeScript', 'function f(config) { return config.extends ? 1 : 2; }'),
                (2, 'TypeScript', 'function f(a) {\n  class B extends C { }\n  return a ? 1 : 2;\n}'),
                (1, 'TypeScript', 'function f<T>(a: T extends (...b: any[]) => infer R ? R : never) { }'),
                (1, 'TypeScript', 'function f<T>(a: T extends new (b: any) => infer R ? R : never) { }'),
                (2, 'Java', 'class A { Object f() { return a ? new ArrayList<? extends B>() : c; } }')):
            func = only(language, source)
            self.assertEqual((func.complexity, func.cognitive_complexity), (expected, expected - 1), source)

    def test_a_default_value_counts(self):
        self.assertEqual(only('JavaScript', 'function f(a = b ?? 1, c = d ? 1 : 2) { return a; }').complexity, 3)
        self.assertEqual(only('C++', 'A::A(int a) : b_(a ? 1 : 2) { }').complexity, 2)
        # neither a reference, a nullable type, nor the name of an operator
        self.assertEqual(only('C++', 'void f(T&& a, U&& b) { }').complexity, 1)
        self.assertEqual(only('PHP', '<?php function f(?int $a, ?A $b = null): ?string { return $a; }').complexity, 1)
        self.assertEqual(only('Swift', 'func || (a: T, b: T) -> T { return a }').complexity, 1)
        self.assertEqual(only('PHP', '<?php class A { function f(): ?A { return $a; } }').complexity, 1)

    def test_the_function_of_a_default_value_counts_apart(self):
        for source in ('function f(done = () => a || b, c = d ?? 1) { return c; }',
                       'const f = ({ done = () => { return a || b }, c = d ?? 1 }) => c;',
                       'const f = (done = function () { return a || b }, c = d ?? 1) => { return c; };'):
            found = {func.name: (func.complexity, func.cognitive_complexity)
                     for func in analyze_source(source, LANGUAGES['JavaScript'])[0]}
            self.assertEqual(found, {'f': (2, 0), 'done': (2, 1)}, source)

    def test_the_type_of_this_is_not_a_parameter(self):
        self.assertEqual(only('TypeScript', 'function f(this: Window, a: number) { }').to_record()['parameter_count'], 1)


class PowerShellSwitchTests(unittest.TestCase):
    def test_conditions_in_braces_however_they_are_laid_out(self):
        for arms in ('{ $_ -gt 3 }\n {\n 1 }\n { $_ -gt 2 }\n {\n 2 }\n default\n {\n 4 }',
                     '{ $_ -gt 3 } { 1 } { $_ -gt 2 } { 2 } default { 4 }',
                     '"a" { 1 } { $_ -gt 2 } { if ($b) { 2 } }',
                     '{ $_ -gt 3 } { 1 }; { $_ -gt 2 } { 2 }'):
            expected = 4 if 'if' in arms else 3
            self.assertEqual(only('PowerShell', f'function f($a) {{ switch ($a) {{\n {arms} }} }}').complexity, expected, arms)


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
