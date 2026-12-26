"""The file that a call of C goes to: the one with the body of the function, which the caller knows by the declaration
of a header. `Curl_dyn_add(` of a file that includes dynbuf.h is of dynbuf.c."""

from __future__ import annotations

import posixpath
import re
from collections import defaultdict
from typing import Iterator

from declared_names import without_comments
from project_texts import ProjectTexts

# From the start of a line to its first parenthesis: `static int` may be in the line above.
_HEAD = re.compile(r"(?m)^([A-Za-z_][^\n(;={}\"#]*)\(")
# In a header of C, which has no class with methods, also `  int add(int, int);`.
_INDENTED_HEAD = re.compile(r"(?m)^([ \t]*[A-Za-z_][^\n(;={}\"#]*)\(")
_NAMESPACE = re.compile(r"\bnamespace[ \t]+([\w:]+)\s*\{")
_CLASS = re.compile(r"(?m)^[ \t]*(?:class|template|namespace)\b")
_NAME = re.compile(r"(?<![\w:~])(\w+)[ \t]*$")
# From the first parameter to the body or to the end of a declaration, which may have a macro: `... , ...) printf_format(2, 3);`.
_PARAMETERS = re.compile(r"[^;{}()]*(?:\([^()]*\)[^;{}()]*)*\)[^;{}()=]*(?:([{;])|(?:\([^()]*\)[^;{}()=]*)+;)")
_LONGEST = 5_000
_ATTRIBUTE = re.compile(r"__attribute__[ \t]*\(\([^\n]*?\)\)")
_NO_FUNCTIONS = {"if", "for", "while", "switch", "return", "sizeof", "do", "else", "defined"}


def _is_header(path: str) -> bool:
    return posixpath.splitext(path)[1].lower().startswith(".h")


class CFunctions:
    def __init__(self, texts: ProjectTexts, paths: list[str]):
        self._defined: dict[str, list[str]] = defaultdict(list)       # name -> the files with its body, for others to call
        self._inline: dict[str, list[str]] = defaultdict(list)        # name -> the headers with its body
        self._declared: dict[str, set[str]] = defaultdict(set)        # name -> the files that declare it
        self._own: dict[str, set[str]] = defaultdict(set)             # file -> all the functions that it has, also static ones
        self._namespaces: dict[str, set[str]] = {}
        for path in paths:
            try:
                text = _ATTRIBUTE.sub(" ", without_comments(texts.read(path)))
            except OSError:
                continue
            self._namespaces[path] = {part for name in _NAMESPACE.findall(text) for part in name.split("::")}
            head = _INDENTED_HEAD if _is_header(path) and not _CLASS.search(text) else _HEAD
            for name, is_body, is_static in _functions(text, head):
                if not is_body:
                    self._declared[name].add(path)
                    continue
                self._own[path].add(name)
                if _is_header(path):
                    self._inline[name].append(path)
                elif not is_static:
                    self._defined[name].append(path)

    def has_namespace(self, path: str, name: str) -> bool:
        return name in self._namespaces.get(path, ())

    def files_of(self, name: str, importer: str, included: set[str]) -> list[str]:
        """The files with the body of `name`, if `importer` has not one of its own and sees a declaration of it."""
        if _is_header(importer) or name in self._own.get(importer, ()):
            return []
        inline = [path for path in self._inline.get(name, ()) if path in included]
        if inline or name not in self._defined:
            return inline
        seen = [path for path in self._declared.get(name, ()) if path == importer or path in included]
        files = [path for path in self._defined[name] if path != importer] if seen else []
        called_so = {posixpath.splitext(posixpath.basename(path))[0].lower() for path in seen}
        return [path for path in files if posixpath.splitext(posixpath.basename(path))[0].lower() in called_so] or files


def _functions(text: str, head: re.Pattern[str]) -> Iterator[tuple[str, bool, bool]]:
    """(name, whether it has its body here, whether it is static) of the functions that begin at the start of a line."""
    for match in head.finditer(text):
        name = _NAME.search(match.group(1))
        if not name or name.group(1) in _NO_FUNCTIONS:
            continue
        end = _PARAMETERS.match(text, match.end(), match.end() + _LONGEST)
        before = match.group(1)[:name.start(1)]
        if end is None:
            continue
        above = text[text.rfind("\n", 0, max(0, match.start() - 1)) + 1:max(0, match.start() - 1)]
        if end.group(1) == "{" or before.strip():     # `foo(1);` at the start of a line is a call
            yield name.group(1), end.group(1) == "{", "static" in f"{'' if before.strip() else above} {before}".split()
