"""Function structure for Erlang.

A function is every clause of one name in a top-level form (`name(...) -> ...;
name(...) -> ... .`). Branching constructs (`case`, `if`, `receive`, `try`,
multi-clause `fun`) add one decision per clause beyond the first, as do extra
function clauses; each `when` guard and each `andalso`/`orelse`/`and`/`or`
adds one. `case`/`if`/`receive`/`try` bodies nest; anonymous funs belong to
the enclosing function, like Lizard does.
"""

from __future__ import annotations

from code_metrics.lexer import Token
from code_metrics.model import Function, join_tokens

BRANCHING = frozenset({'case', 'if', 'receive', 'try', 'fun'})
NESTING = frozenset({'case', 'if', 'receive', 'try'})
OPENERS = BRANCHING | {'begin', 'maybe'}


# `>>` comes as two tokens, or as `>>=` in `<<A>>=B`
_BRACKETS = {'(': 1, '[': 1, '{': 1, '<<': 2, ')': -1, ']': -1, '}': -1, '>': -1, '>>=': -2}


def _opens(tokens: list[Token], pos: int) -> bool:
    """The word at `pos` opens a block that an `end` closes, and is not an atom, a field or a reference."""
    text = tokens[pos].text
    if text not in OPENERS or (pos and tokens[pos - 1].kind == 'op' and tokens[pos - 1].text in (':', '#', '?')):
        return False
    after = tokens[pos + 1] if pos + 1 < len(tokens) else None
    if after is None:
        return False
    if text == 'fun':                      # `fun(X) ->`, `fun Loop(X) ->`, but not `fun name/2`
        named = after.kind == 'id' and (after.text[0].isupper() or after.text[0] == '_') \
            and pos + 2 < len(tokens) and tokens[pos + 2].text == '('
        return after.text == '(' or named
    if text == 'maybe':                    # a common atom too: `{maybe, X}`
        return after.kind != 'op' or after.text in ('{', '[', '<<')
    return True


def _params(args: list[Token]) -> list[list[Token]]:
    """`<<A, Rest/binary>>` is one parameter."""
    params: list[list[Token]] = [[]]
    level = 0
    for token in args:
        if token.kind == 'op':
            level += _BRACKETS.get(token.text, 0)
            if token.text == ',' and level == 0:
                params.append([])
                continue
        params[-1].append(token)
    return [param for param in params if param]


def _forms(tokens: list[Token]) -> list[list[Token]]:
    forms: list[list[Token]] = []
    current: list[Token] = []
    blocks = 0
    brackets = 0
    for pos, token in enumerate(tokens):
        current.append(token)
        text = token.text
        if token.kind == 'id':
            if current[0].text == '-':
                pass                       # `-type t() :: fun((a) -> b).`: a type has no `end`
            elif _opens(tokens, pos):
                blocks += 1
            elif text == 'end':
                blocks = max(blocks - 1, 0)
        elif token.kind == 'op':
            if text in '([{':
                brackets += 1
            elif text in ')]}':
                brackets = max(brackets - 1, 0)
            elif text == '.' and blocks == 0 and brackets == 0 and _ends_form(tokens, pos):
                forms.append(current)
                current = []
    if current:
        forms.append(current)
    return forms


def _ends_form(tokens: list[Token], pos: int) -> bool:
    """A full stop, not the dot of a field: `State#state.host`."""
    token, after = tokens[pos], tokens[pos + 1] if pos + 1 < len(tokens) else None
    return after is None or after.line > token.line or after.col > token.col + 1


def _args(form: list[Token], open_pos: int) -> tuple[list[Token], int]:
    level = 0
    args: list[Token] = []
    for pos in range(open_pos, len(form)):
        text = form[pos].text
        if text in '([{' and form[pos].kind == 'op':
            level += 1
            if level == 1:
                continue
        elif text in ')]}' and form[pos].kind == 'op':
            level -= 1
            if level == 0:
                return args, pos
        args.append(form[pos])
    return args, len(form)


def parse_erlang(lang, tokens: list[Token]) -> list[Function]:
    functions: list[Function] = []
    for form in _forms(tokens):
        if (form[0].kind != 'id' and not form[0].text.startswith("'")) or len(form) < 2 or form[1].text != '(':
            continue
        name = form[0].text
        args, _ = _args(form, 1)
        func = Function(name, form[0].line)
        func.params = _params(args)
        func.long_name = f'{name}({join_tokens(args)})'
        functions.append(func)

        # stack of open blocks: [keyword, top-level `->` count, bracket level at open]
        stack: list[list] = []
        nesting = 0                    # how many of them nest
        brackets = 0
        clauses = 0
        for pos, token in enumerate(form):
            func.own(token, nesting)
            text = token.text
            if token.kind == 'op':
                if text in '([{':
                    brackets += 1
                elif text in ')]}':
                    brackets -= 1
                elif text == '->':
                    if stack and stack[-1][2] == brackets:
                        stack[-1][1] += 1
                    elif not stack and brackets == 0:
                        clauses += 1
                continue
            if token.kind != 'id' or (pos and form[pos - 1].text in (':', '#', '?')):
                continue
            if text in ('andalso', 'orelse', 'and', 'or', 'when'):
                func.complexity += 1
            elif _opens(form, pos):
                stack.append([text, 0, brackets])
                if text in NESTING:
                    nesting += 1
                    func.note_depth(nesting)
            elif text == 'end' and stack:
                keyword, arms, _ = stack.pop()
                nesting -= keyword in NESTING
                if keyword in BRANCHING and arms > 1:
                    func.complexity += arms - 1
        if clauses > 1:
            func.complexity += clauses - 1
    return sorted(functions, key=lambda f: (f.start_line, f.name))
