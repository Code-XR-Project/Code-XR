"""Language-configurable tokenizer.

Produces the code tokens of a source file with their line numbers; comments
are dropped, string literals become one token. Nothing here knows about
functions or complexity: that is the parsers' job.

A token is ``Token(text, kind, line, end_line, col)``:

* ``kind`` is ``'id'`` (identifier or keyword), ``'num'``, ``'str'`` or ``'op'``;
* ``line``/``end_line`` are 1-based; they differ only for multi-line tokens
  (strings), whose every line counts as a code line;
* ``col`` is the 0-based column of the first character, used by the
  indentation-based languages.
"""

from __future__ import annotations

import re
from bisect import bisect_left
from dataclasses import dataclass, field
from functools import lru_cache

from code_metrics.jsx import JsxReader
from code_metrics.special_strings import STARTERS, heredoc_end, heredoc_opener, special_string_end


class Token:
    """A plain class with slots: a big project makes tens of millions of them."""

    __slots__ = ('col', 'end_line', 'kind', 'line', 'original', 'text')

    def __init__(self, text: str, kind: str, line: int, end_line: int, col: int, original: str = ''):
        self.text = text
        self.kind = kind
        self.line = line
        self.end_line = end_line
        self.col = col
        self.original = original       # source spelling when `text` was case-folded (Fortran)

    def __repr__(self) -> str:
        return f'Token({self.text!r}, {self.kind!r}, {self.line}, {self.end_line}, {self.col})'

    @property
    def source(self) -> str:
        return self.original or self.text


@dataclass
class LexerConfig:
    line_comments: tuple[str, ...] = ('//',)
    block_comments: tuple[tuple[str, str], ...] = (('/*', '*/'),)
    # Block comments delimited by whole lines starting at column 0 (=begin/=end, POD).
    line_block_comments: tuple[tuple[str, str], ...] = ()
    quotes: tuple[str, ...] = ('"', "'")
    triple_quotes: bool = False
    raw_triple_quotes: bool = False    # Kotlin, Scala: no escapes in them, and `""""` ends in a quote of the text
    backtick_strings: bool = False
    template_literals: bool = False
    regex_literals: bool = False
    char_literal_quote: str = ''      # quote that is a short char literal, not a string (Erlang has none)
    ident_extra_start: str = '_'
    ident_extra_part: str = '_'
    ident_suffixes: str = ''          # Ruby/Elixir style `empty?`, `save!`
    case_insensitive: bool = False
    operators: tuple[str, ...] = ()
    fixed_form_comments: bool = False  # Fortran 77: c/C/* in column 1
    erlang_chars: bool = False         # $x character literals
    lua_long_brackets: bool = False
    php_tags: bool = False
    nested_block_comments: bool = False
    raw_strings_prefix: str = ''       # Dart r"..": a backslash is a backslash, also before the closing quote
    string_prefixes: str = ''          # letters that may glue to a quote: f"..", b"..", @"..", L".."
    ruby_symbols: bool = False         # :name is one literal token
    preprocessor: bool = False         # C family: `#...` lines are one opaque token
    directives: frozenset = frozenset()    # Swift: only these are such lines (`#available` is an expression)
    # Epic #219 languages ----------------------------------------------
    rust_strings: bool = False         # r"..", r#".."#, br#".."#; `'a` lifetimes and loop labels
    interpolation: tuple[str, ...] = ()    # openers of code inside double-quoted strings: '${', '$('
    raw_quotes: str = ''               # quotes whose strings have no escapes (shell/PowerShell '...')
    plain_quotes: str = ''             # quotes that escape but do not interpolate (Ruby/PHP '...')
    escape_char: str = '\\'            # PowerShell escapes with a backtick
    hash_comment_word_start: bool = False  # shell: `#` starts a comment only at a word start ($#, ${#x})
    heredocs: bool = False             # shell <<EOF ... EOF bodies are data
    here_strings: bool = False         # PowerShell @" ... "@ and @' ... '@
    dash_operators: frozenset = frozenset()   # PowerShell -and, -or, -eq ... as one token
    dash_words: bool = False           # PowerShell command names: Get-ChildItem is one word
    r_raw_strings: bool = False        # R 4.0 r"(...)", r"[...]", r"{...}" with optional dashes
    special_strings: str = ''          # the rules of `special_strings.py` this language uses
    heredoc_strings: str = ''          # 'ruby', 'perl': `<<~SQL` opens a string made of the next lines
    multiline_regex: bool = False      # Perl, Ruby: `/ ... /x` on several lines
    multiline_quotes: str = ''         # quotes whose strings may run over several lines
    keep_continuations: bool = False   # Ruby: a backslash at the end of a line reaches the parser as a token
    # Keywords that `word:` turns into a name: Ruby `if: :active?`, JavaScript `{ for: id }`, Swift `f(for: x)`
    label_words: frozenset = frozenset()
    backtick_names: bool = False       # Kotlin, Swift, Scala: `a name` is one identifier
    digit_separator: str = ''          # C++ 14, C23: 1'000'000
    data_section: str = ''             # Perl, Ruby: what follows `__END__` is not code
    jsx: bool = False                  # JavaScript, TypeScript: `<p>Don't</p>`
    shell_escapes: bool = False        # shell: a backslash quotes the next character outside strings too
    extra: dict = field(default_factory=dict)


BASE_OPERATORS = (
    '>>>=', '<<=', '>>=', '===', '!==', '...', '**=', '//=', '??=', '&&=', '||=',
    '&&', '||', '==', '!=', '<=', '>=', '->', '=>', '::', '++', '--', '+=', '-=', '*=',
    '/=', '%=', '&=', '|=', '^=', '<<', '**', '..', '?.', '??',
)

# After one of these a `/` starts a regular expression instead of dividing.
_REGEX_PRECEDERS = set('(,=:[!&|?{};+-*%<>~^') | {
    'return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw',
    '&&', '||', '??', '=>', '==', '!=', '===', '!==', '<=', '>=', '+=', '-=', '=~', '!~',
    'and', 'or', 'not', 'if', 'unless', 'when', 'split', 'grep',
}


# After these it cannot divide, whatever follows (`=~` is read as two tokens): `=~ / a /x`, `split /=/`, and the pattern may go on in the next lines.
_REGEX_CERTAIN = frozenset({'~', '(', ',', '=', '{', '[', '=>', '&&', '||', '!', 'split', 'grep', 'and', 'or',
                            'not', 'if', 'unless', 'when', 'return'})
_REGEX_LENGTH = 20_000
# After so many `${` that nothing closes in a file, or strings inside strings, the next ones are plain text
_UNCLOSED_HOLES = 20

# Every pattern is matched at a position of the whole text, never on a slice of
# it: `text[i:]` copies the rest of the file for each number or operator, which
# made a data file of a few MB take minutes.
_BLANKS = re.compile(r'[ \t\f\v]+')
_NUMBER = re.compile(r'0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[a-zA-Z]*')
_SEPARATED_DIGITS = re.compile(r"(?:'[0-9a-fA-F]+)*[a-zA-Z]*")
_PARAMETER_LABEL = re.compile(r'[ \t]+\w+[ \t]*:')
_LUA_LONG_COMMENT = re.compile(r'--\[(=*)\[')
_FORTRAN_DOT_OPERATOR = re.compile(r'\.(and|or|not|eqv|neqv|eq|ne|lt|le|gt|ge|true|false)\.', re.IGNORECASE)
_DASH_OPERATOR = re.compile(r'-([a-zA-Z]+)')
_BEFORE_A_PATTERN = re.compile(r'(?:[(,=:\[!&|?{;*%~]|=>|(?<!\+)\+|(?<!-)-|\b(?:return|typeof|case|in|of))\s*\Z')
_R_RAW_OPENER = re.compile(r'(-*)([(\[{])')


@lru_cache(maxsize=None)
def _string_stops(quote: str, escape: str, single_line: bool) -> re.Pattern:
    """What a scan inside a string has to look at: an escape, the closing quote, the end of a one-line string."""
    return re.compile('|'.join(re.escape(stop) for stop in (escape, quote, '\n' if single_line else '') if stop))


@lru_cache(maxsize=None)
def _either(first: str, second: str) -> re.Pattern:
    return re.compile(f'{re.escape(first)}|{re.escape(second)}')


class Lexer:
    def __init__(self, config: LexerConfig):
        self.config = config
        # The operators of each first character, longest first.
        self._ops: dict[str, list[str]] = {}
        for op in sorted(set(BASE_OPERATORS) | set(config.operators), key=len, reverse=True):
            self._ops.setdefault(op[0], []).append(op)
        # The rest of an identifier: what str.isalnum() accepts, plus the language's own characters.
        extra = re.escape(config.ident_extra_part)
        self._ident_part = re.compile(f'[\\w{extra}]*' if '_' in extra else f'(?:[^\\W_]|[{extra}])*' if extra
                                      else r'[^\W_]*')
        self._comment_starts = frozenset(
            [marker[0] for marker in config.line_comments]
            + [opener[0] for opener, _ in config.block_comments]
            + (['-'] if config.lua_long_brackets else []))
        self._not_interpolated = config.raw_quotes + config.plain_quotes
        self._interpolated_stops = re.compile('|'.join(
            re.escape(stop) for stop in (*config.interpolation, config.escape_char, '`', *config.quotes,
                                         *(() if '"' in config.multiline_quotes else ('\n',)))))
        # What follows a quote that opens a string, and hardly ever one that closes it. Erlang: `<<"a"/utf8>>`
        self._string_contents = '_%' if config.shell_escapes else '_$@#\\({<~^%' + ('' if config.erlang_chars else '/')
        self._special_starts = STARTERS[config.special_strings] if config.special_strings else frozenset()

    # ------------------------------------------------------------------
    def tokenize(self, text: str) -> list[Token]:
        cfg = self.config
        self.comment_lines: set[int] = set()
        self._unclosed_comment = False
        self._missed: list[int] = []           # literals and `${` that nothing closes
        self._absent: set = set()              # here-documents whose last line is not there
        text = text.replace('\r\n', '\n').replace('\r', '\n')
        if cfg.php_tags:
            text = _blank_outside_php(text)
        if cfg.fixed_form_comments:
            text = _blank_fixed_form_comments(text, self.comment_lines)
        if cfg.line_block_comments:
            text = _blank_line_blocks(text, cfg.line_block_comments, self.comment_lines)

        if cfg.heredocs:
            text = _blank_heredocs(text)
        if cfg.data_section:
            data = re.search(cfg.data_section, text, re.MULTILINE)
            text = text[:data.start()] if data else text
        tokens: list[Token] = []
        n = len(text)
        i = 0
        line = 1
        line_start = 0
        heredocs: list[tuple[str, bool]] = []      # opened on this line, their bodies follow it
        jsx = JsxReader(text, cfg.label_words) if cfg.jsx else None
        while i < n or jsx is not None and jsx.open:
            c = text[i:i + 1]
            if jsx is not None and (jsx.open or c == '<'):
                if not jsx.open:
                    jsx.start = (i, line, line_start, len(tokens), line in self.comment_lines,
                                 len(self.comment_lines))
                end, found = jsx.read(i, tokens[-1] if tokens else None)
                if end < 0:
                    i, line, line_start, count, commented, comments = jsx.reject(i)
                    del tokens[count:]
                    if len(self.comment_lines) > comments:
                        self.comment_lines = {number for number in self.comment_lines if number < line + commented}
                    continue
                if end > i:
                    for word, kind, start in found:
                        newlines = text.count('\n', i, start)
                        if newlines:
                            line += newlines
                            line_start = text.rfind('\n', 0, start) + 1
                        inside = word.count('\n')
                        tokens.append(Token(word, kind, line, line + inside, start - line_start))
                        line += inside
                        i = start + len(word)
                        if inside:
                            line_start = text.rfind('\n', 0, i) + 1
                    newlines = text.count('\n', i, end)
                    if newlines:
                        line += newlines
                        line_start = text.rfind('\n', 0, end) + 1
                    i = end
                    continue
            if c == '\n':
                line += 1
                line_start = i + 1
                i += 1
                while heredocs:
                    end = heredoc_end(text, i - 1, *heredocs.pop(0))
                    if end:
                        newlines = text.count('\n', i, end)
                        tokens.append(Token(text[i:end], 'str', line, line + newlines, 0))
                        line += newlines + 1
                        i = line_start = min(end + 1, n)
                continue
            if c in ' \t\f\v':
                i = _BLANKS.match(text, i).end()
                continue
            if c == '\\' and i + 1 < n and text[i + 1] == '\n':
                if cfg.keep_continuations:
                    tokens.append(Token('\\', 'op', line, line, i - line_start))
                i += 1
                continue
            if cfg.shell_escapes and c == '\\' and i + 1 < n:
                tokens.append(Token(text[i:i + 2], 'str', line, line, i - line_start))
                i += 2                     # shell `\$`, `\"`, `\#`, `\``: a quoted character
                continue

            # comments --------------------------------------------------
            if c in self._comment_starts:
                if cfg.lua_long_brackets and text.startswith('--', i):
                    m = _LUA_LONG_COMMENT.match(text, i)
                    if m:
                        close = ']' + m.group(1) + ']'
                        end = text.find(close, m.end())
                        end = n if end < 0 else end + len(close)
                        self.comment_lines.update(range(line, line + text.count('\n', i, end) + 1))
                        line += text.count('\n', i, end)
                        line_start = text.rfind('\n', 0, end) + 1 if '\n' in text[i:end] else line_start
                        i = end
                        continue
                matched_block = False
                for opener, closer in cfg.block_comments:
                    if text.startswith(opener, i):
                        end = self._find_block_end(text, i, opener, closer)
                        newlines = text.count('\n', i, end)
                        self.comment_lines.update(range(line, line + newlines + 1))
                        if newlines:
                            line += newlines
                            line_start = text.rfind('\n', 0, end) + 1
                        i = end
                        matched_block = True
                        break
                if matched_block:
                    continue
                if any(text.startswith(marker, i) for marker in cfg.line_comments) and not (
                        cfg.hash_comment_word_start and c == '#' and i > 0 and text[i - 1] not in ' \t\n;|&()') \
                        and not (cfg.php_tags and text.startswith('#[', i)):       # PHP 8 `#[Attribute]`
                    end = text.find('\n', i)
                    i = n if end < 0 else end
                    self.comment_lines.add(line)
                    continue

            col = i - line_start

            if cfg.preprocessor and c == '#' and text[line_start:i].strip() == '' and (
                    not cfg.directives or self._ident_part.match(text, i + 1).group() in cfg.directives):
                end = i
                while True:
                    nl = text.find('\n', end)
                    if nl < 0:
                        end = n
                        break
                    if nl > 0 and text[nl - 1] == '\\':
                        end = nl + 1
                        continue
                    end = nl
                    break
                newlines = text.count('\n', i, end)
                tokens.append(Token(text[i:end].strip(), 'pp', line, line + newlines, col))
                if newlines:
                    line += newlines
                    line_start = text.rfind('\n', 0, end) + 1
                i = end
                continue

            # strings ---------------------------------------------------
            if c in self._special_starts:
                end = special_string_end(cfg.special_strings, text, i, tokens[-1] if tokens else None,
                                         self._missed)
                if end:
                    newlines = text.count('\n', i, end)
                    tokens.append(Token(text[i:end], 'str', line, line + newlines, col))
                    if newlines:
                        line += newlines
                        line_start = text.rfind('\n', 0, end) + 1
                    i = end
                    continue
            if cfg.heredoc_strings and c == '<' and text.startswith('<<', i):
                opener = heredoc_opener(cfg.heredoc_strings, text, i, tokens[-1] if tokens else None,
                                        self._absent)
                if opener:
                    end, *heredoc = opener
                    heredocs.append(tuple(heredoc))
                    tokens.append(Token(text[i:end], 'str', line, line, col))
                    i = end
                    continue
            if cfg.here_strings and c == '@' and text[i + 1:i + 2] in ('"', "'") and \
                    text[i + 2:i + 3] in ('\n', '\r'):
                closer = '\n' + text[i + 1] + '@'
                end = text.find(closer, i + 2)
                end = n if end < 0 else end + len(closer)
                newlines = text.count('\n', i, end)
                tokens.append(Token(text[i:end], 'str', line, line + newlines, col))
                line += newlines
                line_start = text.rfind('\n', 0, end) + 1
                i = end
                continue
            if cfg.triple_quotes and (text.startswith('"""', i) or text.startswith("'''", i)):
                quote = text[i:i + 3]
                end = self._scan_string(text, i + 3, quote, escapes=not cfg.raw_triple_quotes)
                while cfg.raw_triple_quotes and text.startswith('"', end):
                    end += 1
                tokens.append(Token(text[i:end], 'str', line, line + text.count('\n', i, end), col))
                newlines = text.count('\n', i, end)
                if newlines:
                    line += newlines
                    line_start = text.rfind('\n', 0, end) + 1
                i = end
                continue
            if c in cfg.quotes or (c == '`' and (cfg.backtick_strings or cfg.template_literals)):
                if c == "'" and cfg.char_literal_quote == "'" and self._looks_like_lifetime(text, i):
                    pass
                else:
                    if c == '`' and cfg.template_literals:
                        end = self._scan_template(text, i + 1)
                    elif cfg.interpolation and c not in self._not_interpolated:
                        end = self._scan_interpolated(text, i + 1, c)
                    else:
                        end = self._scan_string(text, i + 1, c, escapes=(c != '`' and c not in cfg.raw_quotes),
                                                escape=cfg.escape_char, multiline=c in cfg.multiline_quotes)
                    newlines = text.count('\n', i, end)
                    if newlines and c != '`' and (self._opens_the_next(text, end, c) if c in cfg.multiline_quotes
                                                  else text[end - 1] != c):
                        # The quote that is missing is one of this line, as in a file that is being written.
                        end = self._scan_string(text, i + 1, c, escapes=c not in cfg.raw_quotes, escape=cfg.escape_char)
                        newlines = text.count('\n', i, end)
                    tokens.append(Token(text[i:end], 'str', line, line + newlines, col))
                    if newlines:
                        line += newlines
                        line_start = text.rfind('\n', 0, end) + 1
                    i = end
                    continue
            if cfg.erlang_chars and c == '$' and i + 1 < n:
                end = i + 2
                if text[i + 1] == '\\' and i + 2 < n:
                    end = i + 3
                tokens.append(Token(text[i:end], 'str', line, line, col))
                i = end
                continue
            if cfg.regex_literals and c == '/' and i + 1 < n and self._regex_allowed(tokens):
                certain = bool(tokens) and tokens[-1].text in _REGEX_CERTAIN
                multiline = certain and cfg.multiline_regex
                # `s.split(/ {/)`: in JavaScript the words of Perl (`split / 2`) may be names.
                certain = certain and (cfg.multiline_regex or tokens[-1].kind != 'id' or tokens[-1].text == 'return')
                end = self._scan_regex(text, i + 1, multiline) if text[i + 1] not in (
                    '/' if certain else ' =/*') else -1
                if end > 0:
                    newlines = text.count('\n', i, end)
                    tokens.append(Token(text[i:end], 'str', line, line + newlines, col))
                    if newlines:
                        line += newlines
                        line_start = text.rfind('\n', 0, end) + 1
                    i = end
                    continue

            if (cfg.ruby_symbols and c == ':' and i + 1 < n and (text[i + 1].isalpha() or text[i + 1] == '_')
                    and (i == 0 or not (text[i - 1].isalnum() or text[i - 1] in '_:'))):
                j = i + 1
                while j < n and (text[j].isalnum() or text[j] in '_?!'):
                    j += 1
                tokens.append(Token(text[i:j], 'str', line, line, col))
                i = j
                continue

            # identifiers -----------------------------------------------
            if c == '$' and cfg.special_strings == 'perl' and text.startswith('$#', i) \
                    and (text[i + 2:i + 3].isalpha() or text[i + 2:i + 3] in ('$', '{', '_')):
                tokens.append(Token('$#', 'op', line, line, col))     # the last index of an array, not a comment
                i += 2
                continue
            if c == '`' and cfg.backtick_names:
                end = text.find('`', i + 1)
                if end > 0 and '\n' not in text[i:end]:
                    tokens.append(Token(text[i:end + 1], 'id', line, line, col, text[i + 1:end]))
                    i = end + 1
                    continue
            if c.isalpha() or c in cfg.ident_extra_start:
                j = self._ident_part.match(text, i + 1).end()
                if cfg.ident_suffixes and j < n and text[j] in cfg.ident_suffixes and not (
                        j + 1 < n and text[j + 1] in '=:'):
                    j += 1
                if cfg.dash_words and text[i] != '$':
                    while j + 1 < n and text[j] == '-' and text[j + 1].isalpha():
                        j = self._ident_part.match(text, j + 2).end()
                if cfg.rust_strings and text[i:j] == 'r' and text.startswith('#', j) and (
                        text[j + 1:j + 2].isalpha() or text[j + 1:j + 2] == '_'):
                    j = self._ident_part.match(text, j + 1).end()      # `r#type`: a keyword as a name
                word = text[i:j]
                raw_end = self._raw_string_end(text, i, j, word)
                if raw_end:
                    newlines = text.count('\n', i, raw_end)
                    tokens.append(Token(text[i:raw_end], 'str', line, line + newlines, col))
                    if newlines:
                        line += newlines
                        line_start = text.rfind('\n', 0, raw_end) + 1
                    i = raw_end
                    continue
                # String prefix glued to a quote (f"..", r'..', b"..", @"..").
                if (cfg.string_prefixes and j < n and text[j] in cfg.quotes
                        and all(ch in cfg.string_prefixes for ch in word.lower())):
                    escapes = not (cfg.raw_strings_prefix and word in cfg.raw_strings_prefix)
                    if cfg.triple_quotes and text.startswith(text[j] * 3, j):
                        end = self._scan_string(text, j + 3, text[j] * 3, escapes=escapes)
                    else:
                        end = self._scan_string(text, j + 1, text[j], escapes=escapes,
                                                multiline=text[j] in cfg.multiline_quotes)
                    newlines = text.count('\n', i, end)
                    tokens.append(Token(text[i:end], 'str', line, line + newlines, col))
                    if newlines:
                        line += newlines
                        line_start = text.rfind('\n', 0, end) + 1
                    i = end
                    continue
                if word in cfg.label_words and self._is_label(text, i, j, tokens):
                    tokens.append(Token(word, 'str', line, line, col))
                    i = j
                    continue
                if cfg.case_insensitive and word.lower() != word:
                    tokens.append(Token(word.lower(), 'id', line, line, col, word))
                else:
                    tokens.append(Token(word, 'id', line, line, col))
                i = j
                continue
            if c.isdigit():
                m = _NUMBER.match(text, i)
                j = m.end() if m else i + 1
                if cfg.digit_separator and text.startswith(cfg.digit_separator, j):
                    j = _SEPARATED_DIGITS.match(text, j).end()
                tokens.append(Token(text[i:j], 'num', line, line, col))
                i = j
                continue
            if cfg.case_insensitive and c == '.':
                m = _FORTRAN_DOT_OPERATOR.match(text, i)
                if m:
                    tokens.append(Token(m.group(0).lower(), 'op', line, line, col))
                    i = m.end()
                    continue

            # operators -------------------------------------------------
            if cfg.dash_operators and c == '-':
                m = _DASH_OPERATOR.match(text, i)
                if m and m.group(1).lower() in cfg.dash_operators:
                    tokens.append(Token('-' + m.group(1).lower(), 'op', line, line, col))
                    i = m.end()
                    continue
            for op in self._ops.get(c, ()):
                if text.startswith(op, i):
                    if op == '?.' and i + 2 < n and text[i + 2].isdigit():
                        continue
                    tokens.append(Token(op, 'op', line, line, col))
                    i += len(op)
                    break
            else:
                tokens.append(Token(c, 'op', line, line, col))
                i += 1
        return tokens

    # ------------------------------------------------------------------
    def _find_block_end(self, text: str, start: int, opener: str, closer: str) -> int:
        if not self.config.nested_block_comments:
            end = text.find(closer, start + len(opener))
            return len(text) if end < 0 else end + len(closer)
        if not self._unclosed_comment:
            depth = 0
            for m in _either(opener, closer).finditer(text, start):
                depth += 1 if m.group() == opener else -1
                if depth == 0:
                    return m.end()
            self._unclosed_comment = True     # being written: from here on a comment ends at the first `*/`
        end = text.find(closer, start + len(opener))
        return len(text) if end < 0 else end + len(closer)

    @staticmethod
    def _scan_string(text: str, i: int, quote: str, escapes: bool, escape: str = '\\', multiline: bool = False) -> int:
        # An unterminated '...' or "..." stops at the end of its line rather than eat the file.
        single_line = len(quote) == 1 and quote in '"\'' and not multiline
        stops = _string_stops(quote, escape if escapes else '', single_line)
        while True:
            m = stops.search(text, i)
            if m is None:
                return len(text)
            if m.group() == quote:
                return m.end()
            if m.group() == '\n':
                return m.start()
            i = m.start() + 2          # an escaped character

    def _opens_the_next(self, text: str, end: int, quote: str) -> bool:
        """A string of several lines ended at `end` with a quote that opens another one: `"hello` closes nothing."""
        if end >= len(text):
            return text[-1] != quote
        if self.config.shell_escapes and quote == '"':
            return False                      # `"a"b` is one word
        if text[end] == quote:
            # In PowerShell `''` is a quote inside the string.
            return not self.config.dash_words and text[end - 2] in '=([{, '      # `x = ""`: the first quote of an empty string
        if self.config.r_raw_strings and text[end - 2] == '#' and quote == "'":
            return True                       # `#' @param x`: R documentation
        return text[end].isalnum() or text[end] in self._string_contents

    def _scan_interpolated(self, text: str, i: int, quote: str, nested_in: int = 0) -> int:
        """A string whose `${...}` / `$(...)` hold code, possibly with quotes of their own."""
        cfg = self.config
        n = len(text)
        while i < n:
            stop = self._interpolated_stops.search(text, i)
            if stop is None:
                return n
            i = stop.start()
            ch = text[i]
            if ch == '\n':
                if quote in cfg.multiline_quotes:
                    i += 1
                    continue
                return i                      # unclosed: it stops at the end of its line
            if ch == cfg.escape_char:
                i += 2
                continue
            if ch == quote:
                return i + 1
            opener = next((o for o in cfg.interpolation if text.startswith(o, i)), None)
            if opener and len(self._missed) < _UNCLOSED_HOLES:
                nested, close = '()' if '(' in opener else '{}'
                depth = 1
                i += len(opener)
                while i < n and depth:
                    if text[i] == cfg.escape_char or (text[i] == '$' and cfg.special_strings == 'ruby'):
                        i += 2                # `${v#[\"\']}`, `#{$'}`
                        continue
                    if text[i] in '"\'' and text[i] in cfg.quotes:
                        i = (self._scan_interpolated(text, i + 1, text[i], nested_in + 1)
                             if text[i] not in self._not_interpolated and nested_in < _UNCLOSED_HOLES
                             else self._scan_string(text, i + 1, text[i], escapes=text[i] in cfg.plain_quotes,
                                                    multiline=text[i] in cfg.multiline_quotes))
                        continue
                    if text[i] == nested:
                        depth += 1
                    elif text[i] == close:
                        depth -= 1
                    i += 1
                if depth:
                    self._missed.append(i)
                continue
            i += 1
        return n

    @staticmethod
    def _is_label(text: str, start: int, end: int, tokens: list[Token]) -> bool:
        if tokens and tokens[-1].text in ('.', '?.', '&.'):
            return False                      # already a member name
        if text.startswith(':', end) and not text.startswith('::', end):
            return True
        # Swift: `func title(for state: State)`, a label before the name of the parameter
        return bool(tokens and tokens[-1].text in ('(', ',') and _PARAMETER_LABEL.match(text, end))

    def _raw_string_end(self, text: str, start: int, word_end: int, word: str) -> int:
        """End of a Rust or R raw string starting at `start`, or 0."""
        cfg = self.config
        n = len(text)
        if cfg.rust_strings and word in ('r', 'br', 'cr') and word_end < n and text[word_end] in '#"':
            j = word_end
            while j < n and text[j] == '#':
                j += 1
            if j >= n or text[j] != '"':
                return 0
            closer = '"' + '#' * (j - word_end)
            end = text.find(closer, j + 1)
            return n if end < 0 else end + len(closer)
        if cfg.r_raw_strings and word in ('r', 'R') and word_end + 1 < n and text[word_end] in '"\'':
            m = _R_RAW_OPENER.match(text, word_end + 1)
            if not m:
                return 0
            closer = {'(': ')', '[': ']', '{': '}'}[m.group(2)] + m.group(1) + text[word_end]
            end = text.find(closer, m.end())
            return n if end < 0 else end + len(closer)
        return 0

    def _scan_template(self, text: str, i: int) -> int:
        n = len(text)
        while i < n:
            ch = text[i]
            if ch == '\\':
                i += 2
                continue
            if ch == '`':
                return i + 1
            if text.startswith('${', i):
                depth = 1
                i += 2
                while i < n and depth:
                    if text[i] in '"\'':
                        i = self._scan_string(text, i + 1, text[i], escapes=True)
                        continue
                    if text[i] == '`':
                        i = self._scan_template(text, i + 1)
                        continue
                    if text[i] == '/':
                        i = self._scan_slash(text, i)
                        continue
                    if text[i] == '{':
                        depth += 1
                    elif text[i] == '}':
                        depth -= 1
                    i += 1
                continue
            i += 1
        return n

    def _scan_slash(self, text: str, i: int) -> int:
        """Where the comment, the pattern or the division at i ends, in the `${...}` of a template:
        `"${value.replace(/"/g, '""')}"` has a quote that opens no string."""
        if text.startswith(('//', '/*'), i):
            end = text.find('\n' if text[i + 1] == '/' else '*/', i + 2)
            return len(text) if end < 0 else end + (0 if text[i + 1] == '/' else 2)
        if _BEFORE_A_PATTERN.search(text, max(i - 40, 0), i):
            return max(self._scan_regex(text, i + 1), i + 1)
        return i + 1

    @staticmethod
    def _scan_regex(text: str, i: int, multiline: bool = False) -> int:
        n = min(len(text), i + _REGEX_LENGTH) if multiline else len(text)
        in_class = False
        while i < n:
            ch = text[i]
            if ch == '\n' and not multiline:
                return -1
            if ch == '\\':
                i += 2
                continue
            if ch == '[':
                in_class = True
            elif ch == ']':
                in_class = False
            elif ch == '/' and not in_class:
                i += 1
                while i < n and text[i].isalpha():
                    i += 1
                return i
            i += 1
        return -1

    @staticmethod
    def _regex_allowed(tokens: list[Token]) -> bool:
        if not tokens:
            return True
        prev = tokens[-1]
        if prev.kind in ('num', 'str'):
            return False
        if prev.kind == 'id':
            return prev.text in _REGEX_PRECEDERS
        return prev.text in _REGEX_PRECEDERS

    def _looks_like_lifetime(self, text: str, i: int) -> bool:
        """Rust `'a` (lifetime) or `'outer:` (loop label), not the char literal `'a'`."""
        if not self.config.rust_strings:
            return False
        j = i + 1
        if j >= len(text) or not (text[j].isalpha() or text[j] == '_'):
            return False
        while j < len(text) and (text[j].isalnum() or text[j] == '_'):
            j += 1
        return j >= len(text) or text[j] != "'"


def _blank_outside_php(text: str) -> str:
    """Keep only what lies between <?php / <?= and ?>; HTML around it becomes spaces."""
    out = []
    i = 0
    inside = False
    missed: list[int] = []
    n = len(text)
    while i < n:
        if not inside:
            m = re.compile(r'<\?(?:php|=)?', re.IGNORECASE).search(text, i)
            end = m.start() if m else n
            out.append(re.sub(r'[^\n]', ' ', text[i:end]))
            if not m:
                break
            out.append(' ' * (m.end() - m.start()))
            i = m.end()
            inside = True
        else:
            end = _find_php_close(text, i, missed)
            out.append(text[i:end])
            if end >= n:
                break
            out.append('  ')
            i = end + 2
            inside = False
    return ''.join(out)


def _find_php_close(text: str, i: int, missed: list) -> int:
    n = len(text)
    while i < n:
        ch = text[i]
        if ch in '"\'':
            i = Lexer._scan_string(text, i + 1, ch, escapes=True, multiline=True)
            continue
        if ch == '<':
            i = special_string_end('php', text, i, None, missed) or i + 1
            continue
        if text.startswith('//', i) or (ch == '#' and not text.startswith('#[', i)):
            nl = text.find('\n', i)
            close = text.find('?>', i)
            if close >= 0 and (nl < 0 or close < nl):
                return close
            i = n if nl < 0 else nl
            continue
        if text.startswith('/*', i):
            end = text.find('*/', i + 2)
            i = n if end < 0 else end + 2
            continue
        if text.startswith('?>', i):
            return i
        i += 1
    return n


_HEREDOC = re.compile(r'<<(-?)[ \t]*(?:([\'"])([^\'"\n]+)\2|\\?([A-Za-z_][\w.-]*))')


def _blank_heredocs(text: str) -> str:
    """Shell here-documents: the lines between `<<EOF` and `EOF` are data, not code."""
    lines = text.split('\n')
    at: dict[str, list[int]] | None = None      # where each line is, to look for a closer once
    index = 0
    while index < len(lines):
        found = [] if lines[index].lstrip().startswith('#') else [
            m for m in _HEREDOC.finditer(lines[index]) if not lines[index][:m.start()].endswith('<')]
        index += 1
        for match in found:
            if at is None:
                at = {}
                for number, line in enumerate(lines):
                    at.setdefault(line.strip(), []).append(number)
            closers = at.get((match.group(3) or match.group(4)).strip(), ())
            next_closer = bisect_left(closers, index)
            if next_closer == len(closers):
                continue                        # no closer: a shift, `$((1 << bits))`, or words in a comment
            end = closers[next_closer] + 1
            lines[index:end] = [''] * (end - index)
            index = end
    return '\n'.join(lines)


def _blank_fixed_form_comments(text: str, found: set[int]) -> str:
    """Fortran 77: a `C` or a `*` in the first column. `found` gets those lines."""
    lines = text.split('\n')
    for index, line in enumerate(lines):
        if not line:
            continue
        first = line[0]
        if first in '*!' or (first in 'cCdD' and (len(line) == 1 or not (line[1].isalnum() or line[1] == '_'))):
            lines[index] = ''
            found.add(index + 1)
    return '\n'.join(lines)


def _blank_line_blocks(text: str, pairs: tuple[tuple[str, str], ...], found: set[int]) -> str:
    """The text without its `=pod ... =cut` blocks; `found` gets their lines that are not blank."""
    lines = text.split('\n')
    inside: str | None = None
    for index, line in enumerate(lines):
        if inside is None:
            for opener, closer in pairs:
                if re.match(opener, line):
                    inside = closer
                    found.add(index + 1)
                    lines[index] = ''
                    break
        else:
            if re.match(inside, line):
                inside = None
            if line.strip():
                found.add(index + 1)
            lines[index] = ''
    return '\n'.join(lines)
