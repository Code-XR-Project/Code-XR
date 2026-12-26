"""The file that defines a constant of Ruby, as Ruby looks for it: `User` inside of `module Search` is Search::User if
there is one, and everywhere else the User of the models."""

from __future__ import annotations

import os
import posixpath
import re
from collections import defaultdict

from source_text import read_source_text     # in tools/, which the engine puts on the path

# Of Ruby itself: `String.new` is not of the file that adds a method to String.
_OF_RUBY = set(
    "Array BasicObject Class Comparable Data Date DateTime Dir ENV Encoding Enumerator Etc Exception FileUtils File Float GC Hash IO "
    "Integer JSON Kernel Logger Math Method Module Object Process Proc Queue Random Range Rational Regexp Set Signal StandardError "
    "String StringIO Struct Symbol Tempfile Thread Time URI YAML Zlib".split())
_OPENS = re.compile(r"(?m)^([ \t]*)(?:class|module)[ \t]+((?:::)?[A-Z]\w*(?:::[A-Z]\w*)*)([^\n]*)")
_CONSTANT = re.compile(r"\b[A-Z]\w*")
_CLOSED = re.compile(r";[ \t]*end\b")


def _constants(text: str) -> list[tuple[str, ...]]:
    """The whole names of the classes and modules of a file, which its indentation tells."""
    found: list[tuple[str, ...]] = []
    around: list[tuple[int, tuple[str, ...]]] = []
    for blanks, name, rest in _OPENS.findall(text):
        depth = len(blanks.expandtabs(2))
        while around and around[-1][0] >= depth:
            around.pop()
        whole = (*(() if name.startswith("::") or not around else around[-1][1]), *filter(None, name.split("::")))
        found.append(whole)
        if not _CLOSED.search(rest):
            around.append((depth, whole))
    return found


def _is_called(path: str, whole: tuple[str, ...]) -> int:
    """How many of the last names of the constant the path has: 2 of `search/user.rb` for Search::User."""
    parts = [re.sub(r"[_-]", "", part).lower() for part in posixpath.splitext(path)[0].split("/")]
    count = 0
    for part, name in zip(reversed(parts), reversed(whole)):
        if part != name.lower():
            break
        count += 1
    return count


class RubyConstants:
    def __init__(self, root: str, paths: list[str]):
        self._files: dict[tuple[str, ...], list[str]] = defaultdict(list)
        self._scopes: dict[str, list[tuple[str, ...]]] = {}     # file -> the modules around its code, the innermost first
        self._by_last: dict[str, list[tuple[str, ...]]] = defaultdict(list)
        self._words: dict[str, set[str]] = {}
        for path in paths:
            try:
                text = read_source_text(os.path.join(root, path), "replace")
            except OSError:
                continue
            names = _constants(text)
            self._words[path] = set(_CONSTANT.findall(text))
            for name in dict.fromkeys(names):
                self._files[name].append(path)
            self._scopes[path] = sorted(dict.fromkeys(names), key=lambda name: (-len(name), name))

        for name in self._files:
            self._by_last[name[-1]].append(name)

    def files_of(self, name: str, importer: str) -> list[str]:
        """The files that define the constant `name` as `importer` sees it, or LineItem for a variable `line_item`."""
        is_variable = name[0].islower()
        if is_variable:
            name = "".join(part[:1].upper() + part[1:] for part in name.split("_"))
        wanted = tuple(filter(None, name.split("::")))
        for scope in (*(() if name.startswith("::") else self._scopes.get(importer, ())), ()):
            if (*scope, *wanted) in self._files:
                return [] if not scope and len(wanted) == 1 and wanted[0] in _OF_RUBY else self._files_with((*scope, *wanted))
        # The only Site there is: `Site.new` where Jekyll is included, and a variable `site` if the file names Jekyll.
        words = self._words.get(importer, set())
        inside = [whole for whole in self._by_last.get(wanted[-1], ())
                  if whole[-len(wanted):] == wanted and (not is_variable or words.issuperset(whole[:-1]))]
        return self._files_with(inside[0]) if len(inside) == 1 and wanted[0] not in _OF_RUBY else []

    def _files_with(self, whole: tuple[str, ...]) -> list[str]:
        """A module is opened again in each file that puts something in it: it is of the file with its name, or of the
        only one that has it."""
        files = self._files[whole]
        most = max(_is_called(path, whole) for path in files)
        return [path for path in files if _is_called(path, whole) == most] if most or len(files) == 1 else []
