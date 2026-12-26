"""String literals with rules of their own: raw strings, here-documents, quote-like operators.

The lexer asks here first, at the characters a language can start one with. An
answer is the end of the literal, or 0 when what stands there is something else.
A literal read wrongly is not a local mistake: a quote or a brace in it changes
where every function after it starts and ends.
"""

from __future__ import annotations

import re
from functools import lru_cache

_CLOSERS = {'(': ')', '[': ']', '{': '}', '<': '>'}

# The characters that can start such a literal, by the name a language gives in `special_strings`.
STARTERS = {
    'c': frozenset('RuUL'),
    'csharp': frozenset('@$"'),
    'swift': frozenset('#"'),
    'zig': frozenset('\\'),
    'php': frozenset('<'),
    'lua': frozenset('['),
    'perl': frozenset('qmsty$`'),
    'ruby': frozenset('%?$`'),
    'erlang': frozenset('~"'),
    'fortran': frozenset('0123456789'),
    'shell': frozenset('$'),
}

_CPP_RAW = re.compile(r'(?:u8|[uUL])?R"([^()\\\s"]{0,16})\(')
_CSHARP_OPENER = re.compile(r'([$@]{0,20})("+)')
_SWIFT_RAW = re.compile(r'(#+)("""|")')
_PHP_HEREDOC = re.compile(r'<<<[ \t]*(["\']?)([A-Za-z_]\w*)\1[ \t]*\n')
_LUA_LONG = re.compile(r'\[(=*)\[')
_PERL_QUOTE_LIKE = re.compile(r'(qq|qw|qr|qx|q|m|s|tr|y)(?![\w])(\s*)([^\w\s;)=]|=(?![>=\s~]))')
_RUBY_PERCENT = re.compile(r'%(?:([wWiIqQrxs])([(\[{<|!/^+\-%\'"~@#,:;*$&])|()([(\[{<|!]))')
_ERLANG_TEXT = re.compile(r'~?[a-zA-Z]{0,2}("{3,20})[ \t]*\n')
_ERLANG_SIGIL = re.compile(r'~([a-zA-Z]*)([(\[{</|\'"`#])')
_FORTRAN_COUNTED = re.compile(r'(\d{1,3})[hH]')
_FLAGS = re.compile(r'[a-zA-Z]*')

HEREDOC_OPENERS = {
    'ruby': re.compile(r'<<([~-]?)(["\'`]?)([A-Za-z_]\w*)\2'),
    'perl': re.compile(r'<<(~?)(?:(["\'])(.*?)\2|([A-Za-z_]\w*))'),
}


# A literal that nothing closes is looked for until the end of the file: only so many times, or a file full of
# them takes minutes. After that, only in the next characters.
_MISSES = 50
_NEAR = 200


def special_string_end(language: str, text: str, i: int, previous, missed: list) -> int:
    """End of the literal that starts at `i`, or 0. `previous` is the token before it, or None.

    `missed` is one list per file, where the literals that nothing closes are noted.
    """
    return _SCANNERS[language](text, i, previous, missed)


def _find(text: str, closer: str, start: int, missed: list) -> int:
    end = text.find(closer, start) if len(missed) < _MISSES else text.find(closer, start, start + _NEAR)
    if end < 0:
        missed.append(start)
    return end


def heredoc_opener(language: str, text: str, i: int, previous, absent: set) -> tuple[int, str, bool] | None:
    """`<<~SQL` at `i`: (end of the opener, terminator, whether the terminator may be indented)."""
    m = HEREDOC_OPENERS[language].match(text, i)
    if not m:
        return None
    if language == 'ruby':
        indented, quote, name = m.group(1) != '', m.group(2), m.group(3)
        if not indented and not quote and not name[0].isupper():
            return None
        if not indented and _is_operand(previous) and previous.kind != 'id':
            return None                       # `1 <<WIDTH`: a shift
    else:
        indented, name = m.group(1) != '', m.group(3) if m.group(2) else m.group(4)
        if previous is not None and previous.kind == 'num':
            return None
    if (name, indented) in absent:
        return None
    if not heredoc_end(text, text.find('\n', i), name, indented):
        absent.add((name, indented))          # nor after this line
        return None                           # nothing closes it: an operator after all
    return m.end(), name, indented


def heredoc_end(text: str, newline: int, name: str, indented: bool) -> int:
    """End of the line that closes the here-document whose body starts after `newline`, or 0."""
    if newline < 0:
        return 0
    m = re.compile(r'^' + (r'[ \t]*' if indented else '') + re.escape(name) + r'[ \t]*$',
                   re.MULTILINE).search(text, newline + 1)
    return m.end() if m else 0


def _is_operand(token) -> bool:
    if token is None:
        return False
    return token.kind in ('num', 'str', 'id') or token.text in (')', ']', '}')


def _c(text, i, previous, missed):
    m = _CPP_RAW.match(text, i)
    if not m:
        return 0
    closer = ')' + m.group(1) + '"'
    end = text.find(closer, m.end())
    return len(text) if end < 0 else end + len(closer)


_NESTED_STRINGS = 20       # `$"{$"{...` that nothing closes: no real string holds so many inside each other,
_HOLE_LENGTH = 1000        # nor so much code between two braces


def _csharp(text, i, previous, missed, depth=0):
    m = _CSHARP_OPENER.match(text, i)
    if not m:
        return 0
    prefix, quotes = m.group(1), len(m.group(2))
    if quotes >= 3 and '@' not in prefix:
        end = text.find('"' * quotes, m.end())       # C# 11 raw string, closed by as many quotes
        if end < 0:
            return len(text)
        while end + quotes < len(text) and text[end + quotes] == '"':
            end += 1
        return end + quotes
    if not prefix:
        return 0
    end = _csharp_body(text, i + len(prefix) + 1, '@' in prefix, '$' in prefix, depth)
    if depth == 0 and '@' not in prefix and text[end - 1] != '"' and '\n' in text[i:end]:
        return text.find('\n', i)                    # `$"{a"`: being written, it ends with its line
    return end


def _csharp_body(text, i, verbatim, interpolated, depth=0):
    n = len(text)
    while i < n:
        c = text[i]
        if c == '"':
            if verbatim and text.startswith('""', i):
                i += 2
                continue
            return i + 1
        if c == '\\' and not verbatim:
            i += 2
            continue
        if c == '\n' and not verbatim:
            return i
        if c == '{' and interpolated:
            if text.startswith('{{', i):
                i += 2
                continue
            i = _csharp_hole(text, i + 1, depth + 1)
            continue
        i += 1
    return n


def _csharp_hole(text, i, level):
    """`{ ... }` of an interpolated string: code, with strings of its own."""
    n, depth = min(len(text), i + _HOLE_LENGTH), 1
    while i < n and depth:
        c = text[i]
        if c in '"$@':
            m = _CSHARP_OPENER.match(text, i)
            if m and level < _NESTED_STRINGS:
                i = _csharp(text, i, None, (), level) or _csharp_body(text, i + 1, False, False)
                continue
        elif c == "'":
            end = i + 3 if text[i + 1:i + 2] == '\\' else i + 2
            if text[end:end + 1] == "'":
                i = end + 1
                continue
        elif c == '{':
            depth += 1
        elif c == '}':
            depth -= 1
        i += 1
    return i


def _swift(text, i, previous, missed):
    m = _SWIFT_RAW.match(text, i)
    if m:
        closer = m.group(2) + m.group(1)
        end = _find(text, closer, m.end(), missed)
        return 0 if end < 0 else end + len(closer)
    if text[i] != '"' or text.startswith('"""', i):
        return 0
    return _swift_body(text, i + 1)


def _swift_body(text, i):
    n = len(text)
    while i < n:
        c = text[i]
        if c == '\\':
            if text[i + 1:i + 2] != '(':
                i += 2
                continue
            i, depth = i + 2, 1
            while i < n and depth and text[i] != '\n':
                if text[i] == '"':
                    i = _swift_body(text, i + 1)
                    continue
                depth += {'(': 1, ')': -1}.get(text[i], 0)
                i += 1
            continue
        if c == '"':
            return i + 1
        if c == '\n':
            return i
        i += 1
    return n


def _zig(text, i, previous, missed):
    if not text.startswith('\\\\', i):
        return 0
    end = text.find('\n', i)
    return len(text) if end < 0 else end


def _php(text, i, previous, missed):
    m = _PHP_HEREDOC.match(text, i)
    if not m or len(missed) >= _MISSES:
        return 0
    end = re.compile(r'^[ \t]*' + m.group(2) + r'\b', re.MULTILINE).search(text, m.end())
    if not end:
        missed.append(i)
    return end.end() if end else 0


def _lua(text, i, previous, missed):
    m = _LUA_LONG.match(text, i)
    if not m:
        return 0
    closer = ']' + m.group(1) + ']'
    end = _find(text, closer, m.end(), missed)
    return 0 if end < 0 else end + len(closer)


@lru_cache(maxsize=None)
def _delimiters(opener: str, closer: str) -> re.Pattern:
    return re.compile('[' + re.escape(opener + closer + '\\') + ']')


def _delimited(text, i, missed):
    """End of `(...)`, `{...}`, `/.../`: from the opening delimiter at `i`. Brackets nest."""
    opener = text[i]
    closer = _CLOSERS.get(opener, opener)
    n, depth = len(text) if len(missed) < _MISSES else min(len(text), i + _NEAR), 1
    search = _delimiters(opener, closer).search
    i += 1
    while True:
        m = search(text, i, n)
        if m is None:
            missed.append(i)
            return 0
        c, i = m.group(), m.end()
        if c == closer:
            depth -= 1
            if depth == 0:
                return i
        elif c == opener:
            depth += 1
        else:
            i += 1                                # an escaped character


def _backquoted(text, i, missed):
    end = _delimited(text, i, missed)
    # A lone one ends at the next `word` of a comment, whose first quote closes nothing.
    return 0 if '\n' in text[i:end] and (text[end:end + 1].isalnum() or text[end:end + 1] in ('_', '$', '@', '#')) else end


def _perl(text, i, previous, missed):
    if text[i] == '$':
        return i + 2 if text[i + 1:i + 2] in ('"', "'", '`', ';') and text[i - 1:i] not in ('$', '\\') else 0
    if text[i] == '`':
        return _backquoted(text, i, missed)
    m = _PERL_QUOTE_LIKE.match(text, i)
    if not m or (m.group(3) == '#' and m.group(2)):
        return 0
    if previous is not None and (previous.text in ('->', 'sub', '&', '::', '\\') or (
            previous.text == '-' and text[i - 1] == '-')):
        return 0                              # a method, a sub or the file test `-s`
    if previous is not None and previous.text == '{' and re.compile(r'\s*\}').match(text, m.end(1)):
        return 0                              # `$h{s}`
    end = _delimited(text, m.start(3), missed)
    if not end or (m.group(3) == ',' and (m.group(2) or '\n' in text[i:end])):
        return 0                              # `(x, y, z)`: only a glued `s,a,b,` is one
    if m.group(1) in ('s', 'tr', 'y'):
        if m.group(3) in _CLOSERS:
            gap = re.compile(r'\s*').match(text, end).end()
            end = _delimited(text, gap, missed) if gap < len(text) else 0
        else:
            end = _delimited(text, end - 1, missed)
        if not end:
            return 0
    return _FLAGS.match(text, end).end() if m.group(1) in ('m', 'qr', 's', 'tr', 'y') else end


def _ruby(text, i, previous, missed):
    if text[i] == '$':                        # `$'`, `$"`, `$;`: what a match left, the loaded files...
        return i + 2 if text[i + 1:i + 2] in ('"', "'", '`', ';', '/', ',') else 0
    if text[i] == '`':
        return 0 if previous is not None and previous.text in ('def', '.', ':') else _backquoted(text, i, missed)
    spaced = i == 0 or text[i - 1] in ' \t\n'
    if text[i] == '?':
        # `?"`: a character. Only the ones that would open something else.
        if text[i + 1:i + 2] in ('"', "'", '#', '/', '`') and not text[i + 2:i + 3].isalnum() \
                and not _is_operand(previous):
            return i + 2
        return 0
    m = _RUBY_PERCENT.match(text, i)
    if not m or (previous is not None and previous.text in ('def', '.')):
        return 0
    kind, opener = m.group(1), m.start(2) if m.group(1) else m.start(4)
    if _is_operand(previous) and not (previous.kind == 'id' and spaced and (kind or text[opener] in '([{')):
        return 0                              # `a % (b)`, `"%s" %[x]`: the operator
    end = _delimited(text, opener, missed)
    return _FLAGS.match(text, end).end() if end and kind == 'r' else end


def _erlang(text, i, previous, missed):
    m = _ERLANG_TEXT.match(text, i)
    if m and len(missed) < _MISSES:           # OTP 27: up to as many quotes alone at the start of a line
        closer = re.compile(r'^[ \t]*' + m.group(1), re.MULTILINE).search(text, m.end())
        if closer:
            return closer.end()
        missed.append(i)
    m = _ERLANG_SIGIL.match(text, i)
    if not m:
        return 0
    if m.group(1) in ('S', 'B'):              # no escapes in these
        return _find(text, _CLOSERS.get(m.group(2), m.group(2)), m.end(), missed) + 1
    return _delimited(text, m.start(2), missed)


def _fortran(text, i, previous, missed):
    m = _FORTRAN_COUNTED.match(text, i)       # `5hhello`, the strings of FORTRAN 66
    if not m:
        return 0
    end, newline = m.end() + int(m.group(1)), text.find('\n', i)
    return min(end, len(text) if newline < 0 else newline)


def _shell(text, i, previous, missed):
    if text[i + 1:i + 2] != "'" or text[i - 1:i] == '$':
        return 0
    return _delimited(text, i + 1, missed)    # `$'it\'s'`: unlike '...', with escapes


_SCANNERS = {'c': _c, 'csharp': _csharp, 'swift': _swift, 'zig': _zig, 'php': _php, 'lua': _lua,
             'perl': _perl, 'ruby': _ruby, 'erlang': _erlang,
             'fortran': _fortran, 'shell': _shell}
