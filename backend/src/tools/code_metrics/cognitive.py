"""Cognitive complexity (SonarSource, G. Ann Campbell 2017), from a function's own tokens.

Each parser hands every token it attributes to a function together with the
token's *cognitive nesting level*: the number of enclosing ``if``/``else``/
loop/``switch``/``catch`` bodies (``try`` and ``finally`` bodies do not nest).
On that stream the increments of the white paper are:

* **structural, +1 plus the nesting level**: ``if`` (and its statement-modifier
  forms), the conditional operator, ``switch``/``match``/``select``/Kotlin
  ``when``/Ruby and Erlang ``case``/``receive``, every loop, ``catch``/
  ``except``/``rescue``;
* **hybrid, +1 flat**: ``else if``/``elif``/``elsif``/``elseif`` and ``else``;
* **fundamental, +1 flat**: each *sequence* of like boolean operators
  (``a && b && c`` is +1, ``a && b || c`` is +2), ``goto``, a labelled
  ``break``/``continue``.

Never counted: ``case``/``when`` arms, default arms, ``try``, ``finally``,
null-coalescing, negation. Lambdas and nested functions do not add nesting
(they are separate functions in JavaScript/TypeScript, and part of the
enclosing body elsewhere), and recursion is not counted: both are recorded as
deviations from the white paper in docs/lizard-replacement/SPEC.md.
"""

from __future__ import annotations

from functools import lru_cache

from code_metrics.common import end_of_parameters, is_boolean, is_ternary
from code_metrics.keywords import reserved_words
from code_metrics.languages import LANGUAGES, Language
from code_metrics.lexer import Token

_MEMBER_ACCESS = {'.', '::', '?.', '?->', '$'}
_ARROW_MEMBER_ACCESS = {'C', 'C++', 'Objective-C', 'PHP'}     # elsewhere `->` is an arm or a clause arrow
_AND = {'&&', 'and', 'andalso', '.and.', '-and'}
_OR = {'||', 'or', 'orelse', '.or.', '-or'}
_LOOPS = {'for', 'foreach', 'while', 'until', 'loop', 'repeat'}
_CATCH = {'catch', 'except', 'rescue', 'trap'}
_FLAT_ELSE_IF = {'elif', 'elsif', 'elseif'}
_DO_LOOP_LANGUAGES = {'C', 'C++', 'Objective-C', 'Java', 'C#', 'JavaScript', 'TypeScript', 'Kotlin', 'PHP',
                      'Solidity', 'TTCN-3', 'Fortran', 'Dart', 'PowerShell'}
_SWITCH_BY_LANGUAGE = {
    'Kotlin': {'when'}, 'Ruby': {'case'}, 'Erlang': {'case', 'receive'}, 'Shell': {'case'},
    'Rust': {'match'}, 'Scala': {'match'}, 'PHP': {'switch', 'match'}, 'Go': {'switch', 'select'},
    'Fortran': {'select'}, 'TTCN-3': {'select', 'alt'}, 'R': {'switch'},
}
# Not reserved, but the way to write a loop or a handler when a block follows: `loop do`, `try { } catch { }`
_METHODS_OF_A_BLOCK = {'Ruby': {'loop'}, 'Perl': {'catch'}}
_BOOLEAN_RESET = {';', ',', '=', ':', '=>', '->', 'return', 'then', 'do'}
_NEW_CONDITION = _LOOPS | _CATCH | _FLAT_ELSE_IF | {'if', 'else', 'unless', 'when', 'case', 'match', 'end'}
_NEGATION = {'!', 'not', '.not.', '-not'}
_BEFORE_A_GROUP = {'(', '[', '{', '}', '=', ',', ':', '?', ';', '=>', '->'}
_CLOSED_BY = {')': '(', ']': '[', '}': '{'}


def _switch_keywords(lang: Language) -> set[str]:
    return _SWITCH_BY_LANGUAGE.get(lang.name, {'switch'})


@lru_cache(maxsize=None)
def _keywords(name: str) -> frozenset:
    """The words that are keywords here: `repeat`, `loop`, `trap` or `guard` are names in most languages."""
    lang = LANGUAGES[name]
    return reserved_words(name) | lang.control | lang.decisions | _METHODS_OF_A_BLOCK.get(name, set()) \
        | ({'goto'} if name == 'Perl' else set())


def _first_on_line(tokens: list[Token], index: int) -> bool:
    return index == 0 or tokens[index - 1].end_line < tokens[index].line


def _takes_a_block(tokens: list[Token], index: int) -> bool:
    """`loop do`, `loop {`, `catch {`, `catch ($error) {`."""
    after = index + 1
    if after < len(tokens) and tokens[after].text == '(':
        after = next((i + 1 for i in range(after, min(after + 20, len(tokens))) if tokens[i].text == ')'), after)
    return after < len(tokens) and tokens[after].text in ('do', '{')


def _is_else_if(lang: Language, tokens: list[Token], index: int) -> bool:
    """`else if` at the `if`: one more branch of the chain. Where an `if` has an `end` of its own (Ruby, Lua,
    `fi` in a shell), or on the next line in Fortran, it is an `if` inside the `else`."""
    if index == 0 or tokens[index].text != 'if' or tokens[index - 1].text != 'else':
        return False
    if lang.family == 'fortran':
        return tokens[index - 1].line == tokens[index].line
    return lang.family not in ('ruby', 'lua', 'shell')


def _python_soft_match(tokens: list[Token], index: int) -> bool:
    """`match subject:` opening a statement (Python's `match` is a soft keyword)."""
    if index == 0 or not _first_on_line(tokens, index):   # a function's own tokens begin with its name
        return False
    nxt = tokens[index + 1] if index + 1 < len(tokens) else None
    if nxt is None or nxt.line != tokens[index].line or nxt.text in ('=', '.', ',', ')', ':'):
        return False
    last = index
    while last + 1 < len(tokens) and tokens[last + 1].line == tokens[index].line:
        last += 1
    return tokens[last].text == ':'


def _is_do_while_tail(tokens: list[Token], index: int) -> bool:
    """`} while (cond);` closing a do/repeat loop: the loop was counted at `do`/`repeat`."""
    if index == 0 or tokens[index - 1].text != '}':
        return False
    depth = 0
    for later in range(index + 1, len(tokens)):    # by position: no copy of the rest per `while`
        token = tokens[later]
        if token.kind == 'op' and token.text in '([':
            depth += 1
        elif token.kind == 'op' and token.text in ')]':
            depth -= 1
        elif depth == 0 and token.text == '{':
            return False
        elif depth == 0 and (token.text == ';' or token.line != tokens[index].line):
            return True
    return True


def _structural(lang: Language, tokens: list[Token], index: int) -> bool:
    token = tokens[index]
    text = token.text
    prev = tokens[index - 1].text if index > 0 else ''
    family = lang.family
    after_end = prev == 'end' and family == 'fortran'      # `end if`, `end do`; elsewhere `end` is a name or its own word
    if text == 'if':
        return not after_end and not _is_else_if(lang, tokens, index)
    if text in ('unless', 'guard'):
        return True
    if text in _LOOPS:
        if text == 'until' and lang.name == 'Lua':
            return False                       # `repeat ... until c`: counted at `repeat`
        if text == 'while' and family == 'fortran' and prev == 'do':
            return False                       # `do while (c)`: counted at `do`
        if text in ('while', 'until') and family == 'brace' and _is_do_while_tail(tokens, index):
            return False
        if text == 'for' and family == 'erlang':
            return False
        return True
    if text == 'do':
        if lang.name not in _DO_LOOP_LANGUAGES or after_end:
            return False
        return True
    if text in _CATCH:
        return True
    if text in _switch_keywords(lang):
        if after_end:
            return False
        if lang.name == 'Python':
            return False
        return True
    if text == 'match' and lang.name == 'Python':
        return _python_soft_match(tokens, index)
    return False


def _flat(lang: Language, tokens: list[Token], index: int) -> bool:
    text = tokens[index].text
    nxt = tokens[index + 1].text if index + 1 < len(tokens) else ''
    if text in _FLAT_ELSE_IF:
        return True
    if _is_else_if(lang, tokens, index):
        return True                            # `else if`: one hybrid increment for the pair
    if text == 'else':
        if nxt in ('->', '=>', ',') or (nxt == 'if' and _is_else_if(lang, tokens, index + 1)):
            return False                       # `else if` (counted at the `if`), default arms
        if lang.family == 'indent' and nxt != ':':
            return False                       # Python's `a if c else b`: part of the conditional expression
        return True
    if text == 'goto':
        return True
    if text in ('break', 'continue') and lang.family == 'brace':
        label = tokens[index + 1] if index + 1 < len(tokens) else None
        if label is not None and label.text == "'" and lang.name == 'Rust':
            return label.line == tokens[index].line     # `break 'outer`
        return (label is not None and label.kind == 'id' and label.line == tokens[index].line
                and label.text not in lang.control)
    return False


def _boolean_kind(lang: Language, token: Token) -> str:
    text = token.text
    if text not in lang.bool_ops:
        return ''
    if text == '//' or (lang.name == 'Zig' and text == 'orelse'):
        return ''                              # null-coalescing, not a boolean operator
    if text in _AND:
        return 'and'
    if text in _OR:
        return 'or'
    return text


class _BooleanSequences:
    """Tells which boolean operators begin a sequence of like operators.

    An expression in brackets of its own (the arguments of a call, an index, a block, a negated group) has
    its own sequences, and the one around it goes on afterwards. Parentheses that only group do not:
    `a && (b && c)` is one sequence, `a && (b || c) && d` is three.
    """

    def __init__(self, lang: Language, tokens: list[Token]):
        self.lang = lang
        self.tokens = tokens
        self.keywords = reserved_words(lang.name)
        self.last = ''
        self.open: list[list] = []        # [bracket, operator before it, whether it only groups]
        self.breaks = _BOOLEAN_RESET - ({'->'} if lang.name in _ARROW_MEMBER_ACCESS or lang.name == 'Perl' else set())

    def cut(self) -> None:
        self.last = ''
        if self.open:
            self.open[-1][2] = False

    def _only_groups(self, index: int) -> bool:
        prev = self.tokens[index - 1] if index else None
        if prev is None or prev.text in _NEGATION:
            return False
        if prev.kind == 'op':
            return prev.text in self.lang.bool_ops or prev.text in _BEFORE_A_GROUP
        if prev.text in self.lang.control:
            return self.lang.family != 'brace' or self.lang.brace_required    # `if (a or b) or c:`; C's condition ends there
        return prev.text in self.lang.bool_ops or prev.text in self.keywords

    def _goes_on(self, index: int) -> bool:
        """After the group at index comes a boolean operator, or the end of the group around it."""
        after = self.tokens[index + 1].text if index + 1 < len(self.tokens) else ''
        return after == ')' or after in self.lang.bool_ops

    def _starts_line(self, index: int) -> bool:
        """The token begins a line that does not continue the expression of the line before."""
        token, prev = self.tokens[index], self.tokens[index - 1]
        if token.line <= prev.end_line:
            return False
        if self.open and self.open[-1][0] != '{' and self.lang.family != 'shell':
            return False                       # but `( a || b` in a shell is a command, and the next line another
        if token.text in _MEMBER_ACCESS or token.text == '->' or token.text in self.lang.bool_ops:
            return False
        return prev.text not in self.lang.bool_ops and (prev.kind != 'op' or prev.text in (')', ']', '}'))

    def follow(self, index: int) -> None:
        token = self.tokens[index]
        text = token.text
        if index and self._starts_line(index):
            self.cut()
        if token.kind == 'op' and text[-1] in '([{':
            self.open.append([text[-1], self.last, text == '(' and self._only_groups(index)])
            if not self.open[-1][2]:
                self.last = ''
        elif token.kind == 'op' and text[0] in _CLOSED_BY:
            if self.lang.separate_closures:    # the `{` of a function inside is here, and its `}` is not
                while len(self.open) > 1 and self.open[-1][0] == '{' and text[0] != '}':
                    self.open.pop()
            if self.open and self.open[-1][0] == _CLOSED_BY[text[0]]:
                _, before, groups = self.open.pop()
                if not groups or not self._goes_on(index):
                    self.last = before
        elif text in self.breaks:
            self.cut()

    def begins(self, kind: str) -> bool:
        begins = kind != self.last
        self.last = kind
        return begins


class ConditionalOperators:
    """Tells whether a `?` is the conditional operator. From the whole file: a function does not own the tokens
    of the functions inside it, and `a ? () => b : c` would be left as `a ? : c`. Only the ones of a function are
    looked at: in a class of 4,000 `string? Name { get; set; }` each search goes to the end of the class."""

    def __init__(self, lang: Language, tokens: list[Token]):
        self.lang = lang
        self.tokens = tokens
        self.index_of = {id(token): index for index, token in enumerate(tokens)
                         if token.text == '?' and token.kind == 'op'} if lang.ternary else {}

    def __contains__(self, token: Token) -> bool:
        index = self.index_of.get(id(token))
        return index is not None and is_ternary(self.lang, self.tokens, index)


def cognitive_complexity(lang: Language, items: list[tuple[Token, int]], conditionals: ConditionalOperators) -> int:
    """`conditionals`: the ones of the file."""
    tokens = [token for token, _ in items]
    total = 0
    sequences = _BooleanSequences(lang, tokens)
    keywords = _keywords(lang.name)
    parameters = end_of_parameters(lang, tokens)
    for index, (token, level) in enumerate(items):
        text = token.text
        prev = tokens[index - 1] if index else None
        if prev is not None and token.kind == 'id' and (
                prev.text in _MEMBER_ACCESS or (prev.text == '->' and lang.name in _ARROW_MEMBER_ACCESS)):
            continue
        sequences.follow(index)
        kind = _boolean_kind(lang, token)
        if kind and (index < parameters or not is_boolean(lang, tokens, index)):
            kind = ''                          # Rust closure `||`, double reference `&&x`, C++ `T&&`
        if kind:
            if sequences.begins(kind):
                total += 1
            continue
        if token.kind == 'op':
            if token in conditionals:
                sequences.cut()
                total += 1 + level
            continue
        if token.kind != 'id' or text not in keywords or index == 0:      # first comes the name: a method `catch(`
            continue
        if text in _METHODS_OF_A_BLOCK.get(lang.name, ()) and not _takes_a_block(tokens, index):
            continue
        if text in lang.control or text in _NEW_CONDITION:
            sequences.cut()
        if _flat(lang, tokens, index):
            total += 1
        elif _structural(lang, tokens, index):
            total += 1 + level
    return total
