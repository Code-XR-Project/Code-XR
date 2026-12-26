"""Decision counting shared by every parser family."""

from __future__ import annotations

from code_metrics.languages import Language
from code_metrics.lexer import Token

_MEMBER_ACCESS = {'.', '->', '::', '?.', '?->'}
# `a->if` is a member in these. In Kotlin and Java the arrow starts an expression: `{ x -> if (x) ... }`, `1 -> when (y)`
_ARROW_IS_ACCESS = {'C', 'C++', 'Objective-C', 'PHP', 'Perl'}
_TERNARY_NOT_AFTER = {':', '(', '<', ',', '=', '|', '&'}
_TERNARY_NOT_BEFORE = {':', '.', ')', ',', ']', '>', ';', '=', '}', '?'}


def is_member_access(lang: Language, text: str) -> bool:
    """What follows this operator is the name of a member, even when it is spelled like a keyword."""
    return text in _MEMBER_ACCESS and (text != '->' or lang.name in _ARROW_IS_ACCESS)


def is_optional_mark(lang: Language, tokens: list[Token], index: int) -> bool:
    """Swift: a `?` glued to what it follows (`Int?`, `as?`, `try?`) is never the conditional operator,
    which needs a space before it. No `;` ends the line there, so the `:` of the next declaration
    looked like its other half."""
    if not lang.glued_optionals or index == 0:
        return False
    prev, token = tokens[index - 1], tokens[index]
    return prev.end_line == token.line and prev.col + len(prev.source) == token.col


_TYPE_ARGUMENT_OPS = frozenset({',', '.', '?', '[', ']', '|', '&', '::', '*'})
_LONGEST_TYPE = 60            # tokens; a comparison that never closes is not followed to the end of the file


def _after_type_arguments(tokens: list[Token], index: int) -> int:
    """The index of the `>` that closes the `<` at index when only a type is in between, else index:
    `new Map<String, Integer>()` against `a < b`."""
    if index == 0 or tokens[index - 1].kind != 'id':
        return index
    depth = 0
    for later in range(index, min(index + _LONGEST_TYPE, len(tokens))):
        token = tokens[later]
        if token.kind != 'op':
            continue
        if token.text == '<':
            depth += 1
        elif token.text in ('>', '>>', '>>>'):
            depth -= len(token.text)
            if depth <= 0:
                return later if depth == 0 else index
        elif token.text not in _TYPE_ARGUMENT_OPS:
            break
    return index


def _is_conditional_type(tokens: list[Token], index: int) -> bool:
    """TypeScript's `T extends string ? A : B` is a type, not a branch; `config.extends ? a : b` is one."""
    depth = 0
    for before in range(index - 1, max(index - _LONGEST_TYPE, -1), -1):
        text = tokens[before].text
        if tokens[before].kind == 'op':
            if text in ')]}':
                if text == '}' and depth == 0 and tokens[before + 1].kind == 'id':
                    return False       # `class A extends B { }` and a statement after it
                depth += 1
            elif text in '([{':
                if depth == 0:
                    return False
                depth -= 1
            elif depth == 0 and text == '=>':
                return _extends_a_function_type(tokens, before)
            elif depth == 0 and text in (';', ',', '=', '?', ':', '&&', '||'):
                return False
        elif depth == 0 and text == 'extends' and tokens[before].kind == 'id':
            return before == 0 or tokens[before - 1].text not in _MEMBER_ACCESS
    return False


def _extends_a_function_type(tokens: list[Token], arrow: int) -> bool:
    """`T extends (...args: any[]) => infer R ? R : never`, at the `=>`; `(a) => a ? 1 : 2` is a function."""
    depth = 0
    for before in range(arrow - 1, max(arrow - _LONGEST_TYPE, 0), -1):
        text = tokens[before].text
        if tokens[before].kind == 'op' and text == ')':
            depth += 1
        elif tokens[before].kind == 'op' and text == '(':
            depth -= 1
        if depth == 0:
            return text == '(' and 'extends' in (
                tokens[before - 1].text, tokens[before - 2].text if tokens[before - 1].text == 'new' else '')
    return False


def _apart(token: Token, nxt: Token) -> bool:
    return nxt.line != token.end_line or nxt.col > token.col + len(token.source)


def is_ternary(lang: Language, tokens: list[Token], index: int) -> bool:
    """`?` at index is a conditional operator: a matching `:` follows in the same expression."""
    if is_optional_mark(lang, tokens, index):
        return False
    if index and tokens[index - 1].kind == 'op' and tokens[index - 1].text in _TERNARY_NOT_AFTER:
        return False                       # no operand before it: PHP's `(?int $a): ?string`, Java's `List<? extends T>`
    nxt = tokens[index + 1] if index + 1 < len(tokens) else None
    if nxt is None or nxt.text in _TERNARY_NOT_BEFORE and not (nxt.text == '.' and _apart(tokens[index], nxt)):
        return False                       # apart: `isOn ? .red : .blue` of Swift; together: `a?.b`
    if lang.name == 'TypeScript' and _is_conditional_type(tokens, index):
        return False
    balance = 1
    depth = 0
    types_until = index
    # By position: copying the rest of the file at every `?` made a long file quadratic.
    for later in range(index + 1, len(tokens)):
        token = tokens[later]
        text = token.text
        if token.kind == 'op':
            if text in '([{':
                depth += 1
                continue
            if text in ')]}':
                if depth == 0:
                    return False
                depth -= 1
                continue
            if depth or later <= types_until:
                continue
            if text == '<':
                types_until = _after_type_arguments(tokens, later)
                continue
            if text in (';', ','):
                return False
            if text == '?':
                balance += 0 if is_optional_mark(lang, tokens, later) else 1
            elif text == ':':
                balance -= 1
                if balance == 0:
                    return True
    return False


_NOT_A_PATTERN = frozenset({'=', '.', ',', ')', ':', '+=', '-=', '*=', '==', '!='})
_NOT_OPERANDS = frozenset({'move', 'return', 'in', 'else', 'break', 'yield', 'mut', 'match', 'if', 'while'})


def is_binary_position(tokens: list[Token], index: int) -> bool:
    """An operator at index follows an operand. Rust's `||` opening a closure and `&&x`, a reference to a
    reference, follow an operator or a keyword instead."""
    if index == 0:
        return False
    prev = tokens[index - 1]
    if prev.kind in ('num', 'str'):
        return True
    if prev.kind == 'id':
        return prev.text not in _NOT_OPERANDS
    return prev.text in (')', ']', '}', '?')


_REFERENCES = frozenset({'C', 'C++', 'Objective-C'})
_AFTER_A_REFERENCE = frozenset({'>', '>>', ')', ',', ';', ']', '...', '{', '=', '->'})
_NOT_BEFORE_AND = frozenset({'(', '[', '{', ',', '=', ';', '&&', '||', '!', '?', ':'})
_QUALIFIERS = frozenset({'auto', 'const', 'volatile', 'return', 'goto', 'operator'})


def _is_reference(tokens: list[Token], index: int) -> bool:
    """C++: the `&&` of a type, `T&&` or `for (auto&& x : v)`, or GNU C's address of a label, `&&next`."""
    token = tokens[index]
    if index == 0 or index + 1 == len(tokens):
        return True
    prev, nxt = tokens[index - 1], tokens[index + 1]
    if prev.kind == 'op' and prev.text in _NOT_BEFORE_AND or prev.kind == 'id' and prev.text in _QUALIFIERS:
        return True
    if nxt.text == '...' and _apart(prev, token):
        return tokens[min(index + 2, len(tokens) - 1)].text != ')'      # `(args && ...)` is a condition
    if nxt.kind == 'op':
        return nxt.text in _AFTER_A_REFERENCE
    if nxt.text in ('noexcept', 'override', 'final') and prev.text == ')' and (
            index + 2 == len(tokens) or tokens[index + 2].text != '('):
        return True                                    # `T get() && noexcept {`
    if nxt.kind != 'id' or index + 2 == len(tokens) or prev.kind != 'id' and prev.text not in ('>', '>>', ')'):
        return False
    after = tokens[index + 2].text
    if after not in ('=', ':', ',', ')', '{', '(', '...'):
        return False
    start = _start_of_type(tokens, index)
    before = tokens[start - 1].text if start else ';'
    glued = _apart(prev, token) != _apart(token, nxt)  # `Foo&& x` or `Foo &&x`; it is `ready && go()`
    if before in (';', '{', '}'):
        return after == '=' or after in ('{', '(') and glued            # `Foo&& x = g();`
    if before == '(' and after == ':':
        return True                                    # `for (Row&& row : rows)`
    return before in ('(', ',') and glued and _in_lambda_parameters(tokens, start - 1)


def _start_of_type(tokens: list[Token], index: int) -> int:
    """The first token of the type that ends before index: `const ns::Foo<int>`."""
    depth = 0
    start = index
    for start in range(index - 1, max(index - _LONGEST_TYPE, -1), -1):
        token = tokens[start]
        if token.kind == 'op':
            if token.text in ('>', '>>', ')'):
                depth += len(token.text)
            elif token.text in ('<', '(') and depth:
                depth -= 1
            elif not depth and token.text != '::':
                return start + 1
    return start


def _in_lambda_parameters(tokens: list[Token], index: int) -> bool:
    depth = 0
    for before in range(index, max(index - _LONGEST_TYPE, 0), -1):
        text = tokens[before].text
        if tokens[before].kind != 'op':
            continue
        if text == ')':
            depth += 1
        elif text == '(':
            if depth == 0:
                return tokens[before - 1].text == ']'
            depth -= 1
        elif text in (';', '{', '}'):
            return False
    return False


def end_of_parameters(lang: Language, tokens: list[Token]) -> int:
    """C and C++: where the parameters end in the tokens of a function, `f(T&& a, U && b) {`. No condition is there."""
    if lang.name not in _REFERENCES:
        return 0
    depth = 0
    for index, token in enumerate(tokens):
        if token.kind != 'op':
            continue
        if token.text == '(':
            depth += 1
        elif token.text == ')':
            depth -= 1
            if depth == 0 and not (index > 1 and tokens[index - 2].text == 'operator'):
                return index
        elif token.text in ('{', ';') and depth == 0:
            return 0                                   # Objective-C: `- (void)go {`
    return 0


def is_boolean(lang: Language, tokens: list[Token], index: int) -> bool:
    """The operator at index, spelled like one of the boolean ones of the language, joins two conditions."""
    if lang.prefix_bool_ops:
        return is_binary_position(tokens, index)
    return tokens[index].text != '&&' or lang.name not in _REFERENCES or not _is_reference(tokens, index)


def is_decision(lang: Language, tokens: list[Token], index: int) -> bool:
    token = tokens[index]
    text = token.text
    prev = tokens[index - 1].text if index > 0 else ''
    if token.kind == 'id':
        if is_member_access(lang, prev):
            return False
        if text in lang.case_keywords:
            if lang.family == 'indent' and index > 0 and tokens[index - 1].end_line == token.line:
                return False           # Python's soft keyword: only `case` opening a line is an arm
            nxt = tokens[index + 1] if index + 1 < len(tokens) else None
            if lang.family == 'indent' and (nxt is None or nxt.line != token.line or nxt.text in _NOT_A_PATTERN):
                return False           # `case = 1`, `case.name`: a variable of that name
            if nxt is not None and nxt.text in lang.default_markers:
                after = tokens[index + 2].text if index + 2 < len(tokens) else ''
                # `case _ =>`, `case _:`, `case else`, `case default`: the default arm.
                if nxt.text != '_' or after in ('=>', ':', '->'):
                    return False
            return True
        if text == 'for' and lang.name == 'Rust' and (
                index + 1 < len(tokens) and tokens[index + 1].text == '<'
                or index and (prev == '>' or tokens[index - 1].kind == 'id' and prev not in _NOT_OPERANDS)):
            return False                   # `dyn for<'a> Fn(&'a T)`, `impl Trait for Type`
        if text in lang.decisions:
            return True
        if text in lang.bool_ops:
            return True
        return False
    if token.kind == 'op':
        if text in lang.bool_ops:
            return is_boolean(lang, tokens, index)
        if text in lang.coalesce_ops:
            return True
        if text == '?' and lang.ternary:
            return is_ternary(lang, tokens, index)
    return False
