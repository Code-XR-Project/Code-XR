"""JSX inside JavaScript and TypeScript: what is between the tags is text, not code.

    <p>Don't wait for {name}, see http://x.y</p>

has no string that opens at the apostrophe, no loop, and no comment. The tokens of the tags, of the
attributes and of each `{...}` are the usual ones; the text gives one literal token per line.

A `<` can also open a type (`<T>(a: T) => a`, `<any>window`), so an element counts only when it is well
formed up to its closing tag. If it is not, the lexer goes back to its `<` and reads it like any operator.
"""

from __future__ import annotations

import re

# An element starts where an expression does. After a name or a `)`, `<` compares.
_BEFORE = frozenset({'(', ',', '=', '?', ':', '&&', '||', '??', '=>', '[', '{', '!',
                     'return', 'default', 'yield', 'await', 'case', 'else', 'of', 'in'})
_OPEN = re.compile(r'<[ \t]*(?:([A-Za-z_$][\w$.:-]*)|(?=>))')
_CLOSE = re.compile(r'</\s*([\w$.:-]*)\s*>')
_TYPE_PARAMETER = re.compile(r'<[ \t]*(?:const\s+)?\w+\s*(?:,|extends\s+[^\s=/>])')
_NAME = re.compile(r'[\w$]+|[.:-]')
_WORD = re.compile(r'[A-Za-z_$][\w$]*')
_TEXT_STOPS = re.compile('[<{}]')
_LINE = re.compile(r'\S(?:[^\n]*\S)?')
_READ_AGAIN = 8                # how many times the length of a file is read for elements that are none


class JsxReader:
    """Follows the elements that are open at the current position of the lexer."""

    def __init__(self, text: str, keywords: frozenset):
        self.text = text
        self.keywords = keywords           # they are plain names as an attribute: `<Show if={a}>`, `<p class="b">`
        self.open: list[list] = []         # ['tag' | 'types' | 'text' | 'code', the name or how deep]
        self.rejected: set[int] = set()
        self.start: tuple = ()             # where to go back to
        self.budget = _READ_AGAIN * len(text) if '</' in text or '/>' in text else 0

    def opens(self, i: int, previous) -> bool:
        if self.budget <= 0 or i in self.rejected \
                or previous is not None and (previous.text not in _BEFORE or previous.kind == 'str'):
            return False
        return _OPEN.match(self.text, i) is not None and _TYPE_PARAMETER.match(self.text, i) is None

    def reject(self, i: int) -> tuple:
        """The element that began at `start` is not one."""
        self.budget -= i - self.start[0] + 1
        self.rejected.add(self.start[0])
        self.open.clear()
        return self.start

    def read(self, i: int, previous) -> tuple[int, list]:
        """Read what is not code at `i`: (where it ends, its tokens as (text, kind, offset)).

        (i, []) leaves the character to the lexer, and (-1, []) says that this is not JSX.
        """
        c = self.text[i:i + 1]
        kind, value = self.open[-1] if self.open else ('code', 0)
        if not c:
            return -1, []
        if kind == 'text':
            return self._children(i, c, value)
        if c == '<' and kind != 'types' and self.opens(i, previous):
            return self._start_tag(i)
        if kind == 'code':
            if c == '{' and self.open:
                self.open[-1][1] += 1
            elif c == '}' and self.open:
                if value:
                    self.open[-1][1] -= 1
                else:
                    self.open.pop()
            return i, []
        if kind == 'types':                # `<Select<Item> value={a}>`
            self.open[-1][1] += {'<': 1, '>': -1}.get(c, 0)
            if self.open[-1][1] == 0:
                self.open.pop()
            return (-1, []) if c in ';' else (i, [])
        return self._in_tag(i, c, value)

    def _start_tag(self, i: int) -> tuple[int, list]:
        match = _OPEN.match(self.text, i)
        self.open.append(['tag', match.group(1) or ''])
        return match.end(), [('<', 'op', i), *self._name(match.start(1), match.group(1) or '')]

    def _name(self, start: int, name: str) -> list:
        return [(part.group(), 'op' if part.group() in '.:-' else 'str' if part.group() in self.keywords else 'id',
                 start + part.start()) for part in _NAME.finditer(name)]

    def _in_tag(self, i: int, c: str, name: str) -> tuple[int, list]:
        text = self.text
        if text.startswith('/>', i):
            self.open.pop()
            return i + 2, [('/', 'op', i), ('>', 'op', i + 1)]
        if c == '>':
            self.open[-1] = ['text', name]
            return i + 1, [('>', 'op', i)]
        if c in '"\'':                     # no escapes, and it may go on in the next lines
            end = text.find(c, i + 1)
            return (-1, []) if end < 0 else (end + 1, [(text[i:end + 1], 'str', i)])
        if c == '{':
            self.open.append(['code', 0])
            return i + 1, [('{', 'op', i)]
        if c == '<' and text[i - 1].isalnum():
            self.open.append(['types', 1])
            return i + 1, [('<', 'op', i)]
        word = _WORD.match(text, i)
        if word is not None:
            return (word.end(), [(word.group(), 'str', i)]) if word.group() in self.keywords else (i, [])
        return (i, []) if c in ' \t\r\n\f\v=-:.' or c.isalnum() or text.startswith(('/*', '//'), i) else (-1, [])

    def _children(self, i: int, c: str, name: str) -> tuple[int, list]:
        text = self.text
        stop = _TEXT_STOPS.search(text, i)
        if stop is None:
            return -1, []
        end = stop.start()
        if end > i:
            return end, [(line.group(), 'str', line.start()) for line in _LINE.finditer(text, i, end)]
        if c == '{':
            self.open.append(['code', 0])
            return i + 1, [('{', 'op', i)]
        if text.startswith('</', i):
            close = _CLOSE.match(text, i)
            if close is None or close.group(1) != name:
                return -1, []
            self.open.pop()
            return close.end(), [('<', 'op', i), ('/', 'op', i + 1), *self._name(close.start(1), name),
                                 ('>', 'op', close.end() - 1)]
        return self._start_tag(i) if c == '<' and _OPEN.match(text, i) else (-1, [])
