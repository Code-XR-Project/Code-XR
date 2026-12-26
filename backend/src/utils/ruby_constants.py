"""The file that defines a constant of Ruby, as Ruby looks for it: `User` inside of `module Search` is Search::User if
there is one, and everywhere else the User of the models."""

from __future__ import annotations

import os
import posixpath
import re
from collections import defaultdict
from typing import Mapping

from project_texts import ProjectTexts

# Of Ruby itself: `String.new` is not of the file that adds a method to String.
_OF_RUBY = set(
    "Array Base64 BasicObject BigDecimal CSV Class Comparable Complex Data Date DateTime Digest Dir ENV ERB Encoding Enumerator Etc Exception "
    "FalseClass Fiber FileUtils File Float GC Hash IO IPAddr Integer JSON Kernel Logger Marshal Math Method Module Mutex NilClass Numeric "
    "Object ObjectSpace Open3 OpenSSL OpenStruct Pathname Process Proc Queue Ractor Random Range Rational Regexp SecureRandom Set Shellwords "
    "Signal StandardError String StringIO StringScanner Struct Symbol TCPSocket Tempfile Thread Time TrueClass URI YAML Zlib".split())
_INITIALIZERS = "config/initializers/"
_GEM = re.compile(r"""(?m)^(?:    ([\w.-]+) \(|[ \t]*gem[ \t(]+['"]([\w.-]+)['"])""")     # of a Gemfile.lock, and of a Gemfile
_OPENS = re.compile(r"(?m)^([ \t]*)(class|module)[ \t]+((?:::)?[A-Z]\w*(?:::[A-Z]\w*)*)([^\n]*)")
# `UI = Core::UI`, where the modules around it call UI what is Core::UI.
_IS_ANOTHER = re.compile(r"(?m)^([ \t]*)([A-Z]\w*)[ \t]*=[ \t]*((?:::)?[A-Z]\w*(?:::[A-Z]\w*)*)[ \t]*(?:#[^\n]*|\r)?$")
_CLOSED = re.compile(r";[ \t]*end\b")
# `include Jekyll`: the file sees the constants of Jekyll, and all of them do if it is of no module.
_INCLUDE = re.compile(r"(?m)^([ \t]*)include[ \t(]+(?:::)?([A-Z]\w*(?:::[A-Z]\w*)*)")
_METHOD = re.compile(r"\bdef[ \t]+(?:self\.)?(\w+)|\b(?:attr_\w+|alias\w*|define_method|delegate|scope)\b([^\n]*)")
_SYMBOL = re.compile(r":(\w+)")
# With a base class, or a module included in it, a class has methods that its file does not say. A module is of no variable.
_HAS_OTHERS = re.compile(r"(?m)^[ \t]*class[ \t]+[\w:]+(?:[ \t]*<(?!<)|(?=[^\0]*?^[ \t]*(?:include|prepend)\b))")
# Where a file says that it has something called so: `page =`, `@page`, `|page, i|`, `def show(page)`, `def page`, `let(:page)`.
_NAMED = re.compile(r"@([a-z_]\w*)|(?<![\w.])([a-z_]\w*)[ \t]*(?:\|\||&&)?=(?![=~])|(?m:^)[ \t]*([a-z_]\w*(?:,[ \t]*\*?[a-z_]\w*)+)[ \t]*=(?![=~])"
                    r"|\|([\w \t,*&:()]+)\||\bdef[ \t]+([^\n]*)|\b(?:let\w*|subject|attr_\w+|belongs_to|has_one|delegate|for)\b([^\n]*)")
_CONSTANT = re.compile(r"\b[A-Z]\w*")
_WORD = re.compile(r"[a-z_]\w*")
_FIRST_INSIDE = re.compile(r"\n([ \t]*)(?=[^\s#])")


def _is_only_around_others(text: str, blanks: str, start: int) -> bool:
    """Whether the module opened before `start` has nothing but classes and modules in it."""
    first = _FIRST_INSIDE.search(text, start)
    if not first or len(first.group(1).expandtabs(2)) <= len(blanks.expandtabs(2)):
        return False
    end = re.compile(rf"(?m)^{blanks}end\b").search(text, start)
    own = re.compile(rf"(?m)^{first.group(1)}(?!\s|#|end\b|module\b|class[ \t]+(?!<<))")
    return not own.search(text, start, end.start() if end else len(text))


def _constants(text: str) -> tuple[dict[tuple[str, ...], bool], dict[tuple[str, ...], str]]:
    """The whole names of the classes and modules of a file, which its indentation tells, and whether it defines each: `module
    Rails` just around the helpers of the console does not define what `Rails.env` is of. And the ones that are another."""
    found: dict[tuple[str, ...], bool] = {}
    around: list[tuple[int, tuple[str, ...]]] = []
    others: dict[tuple[str, ...], str] = {}
    lines = [*_OPENS.finditer(text), *_IS_ANOTHER.finditer(text)]
    for opened in sorted(lines, key=re.Match.start):
        blanks, kind, name, *after = opened.groups()
        depth = len(blanks.expandtabs(2))
        while around and around[-1][0] >= depth:
            around.pop()
        if not after:
            others.setdefault((*(around[-1][1] if around else ()), kind), name)
            continue
        whole = (*(() if name.startswith("::") or not around else around[-1][1]), *filter(None, name.split("::")))
        is_closed = bool(_CLOSED.search(after[0]))
        found[whole] = found.get(whole, False) or kind == "class" or is_closed or not _is_only_around_others(text, blanks, opened.end())
        if not is_closed:
            around.append((depth, whole))
    return found, others


def _is_called(path: str, whole: tuple[str, ...]) -> int:
    """How many of the last names of the constant the path has: 2 of `search/user.rb` for Search::User."""
    parts = [re.sub(r"[_-]", "", part).lower() for part in posixpath.splitext(path)[0].split("/")]
    count = 0
    for part, name in zip(reversed(parts), reversed(whole)):
        if part != name.lower():
            break
        count += 1
    return count


def _gems(folder: str) -> set[str]:
    """The names of the gems of an application, together and in small letters; none if it does not say them."""
    for name in ("Gemfile.lock", "Gemfile"):
        try:
            with open(os.path.join(folder, name), encoding="utf-8", errors="ignore") as file:
                found = {locked or asked for locked, asked in _GEM.findall(file.read(1_000_000))}
        except OSError:
            continue
        found.update(("i18n", "activerecord", "activesupport", "actionpack") if "rails" in found else ())
        return {re.sub(r"[_-]", "", part).lower() for gem in found for part in (gem, re.split(r"[_-]", gem)[0])}
    return set()


class RubyConstants:
    def __init__(self, texts: ProjectTexts, paths: list[str]):
        self._files: dict[tuple[str, ...], list[str]] = defaultdict(list)
        self._scopes: dict[str, list[tuple[str, ...]]] = {}     # file -> the modules around its code, the innermost first
        self._defined: set[tuple[str, ...]] = set()
        self._others: dict[tuple[str, ...], str] = {}     # `UI = Core::UI` of `module Shop` -> Shop::UI: Core::UI
        self._methods: dict[str, set[str]] = {}     # file -> the methods of its types
        self._has_others: set[str] = set()     # files with a type that has more methods than its file says
        self._included: dict[str, list[tuple[str, ...]]] = defaultdict(list)     # file -> the modules that it includes
        self._root = texts.root
        self._chosen: dict[tuple[str, ...], list[str]] = {}     # `module Spree` is in 3,500 files, and each one asks for it
        self._texts = texts
        self._named: tuple[str, set[str]] = ("", set())     # the last importer, and what it calls something
        self._words: tuple[str, set[str]] = ("", set())     # the last one, and its constants
        self._by_last: dict[str, list[tuple[str, ...]]] = defaultdict(list)
        self._gems: dict[str, set[str]] = {}     # folder of an application -> its gems
        for path in paths:
            try:
                text = texts.read(path)
            except OSError:
                continue
            names, others = _constants(text)
            for whole, other in others.items():
                self._others.setdefault(whole, other)
            for blanks, module in _INCLUDE.findall(text):
                self._included[path if blanks else ""].append(tuple(module.split("::")))
            if _HAS_OTHERS.search(text):
                self._has_others.add(path)
            self._methods[path] = {
                name for method, symbols in _METHOD.findall(text) for name in (method, *_SYMBOL.findall(symbols)) if name}
            for name, is_defined in names.items():
                self._files[name].append(path)
                if is_defined:
                    self._defined.add(name)
            self._scopes[path] = sorted(names, key=lambda name: (-len(name), name))
        for whole in self._files:
            self._by_last[whole[-1]].append(whole)

    def files_of(self, name: str, importer: str, method: str = "") -> list[str]:
        """The files that define the constant `name` as `importer` sees it, or LineItem for a variable `line_item`, of which
        a `method` is called: it is one if LineItem has the method. If only its base class may have it, the file has to say that
        it has a `line_item`: the `page` of Capybara, that every test has, is no Page < ApplicationRecord."""
        if not name[0].islower():
            return self._visible(tuple(filter(None, name.split("::"))), importer, name.startswith("::"), self._others)
        variable, name = name, "".join(part[:1].upper() + part[1:] for part in name.split("_"))
        files = self._visible((name,), importer, False)
        if not files and name in self._by_last:     # an `order` may be a Spree::Order anywhere, if the file says Spree and there is no other Order
            inside = [whole for whole in self._by_last[name] if self._constants_of(importer).issuperset(whole[:-1])]
            files = self._files_with(inside[0]) if len(inside) == 1 else []
        return [path for path in files if method in self._methods[path] or path in self._has_others and variable in self._named_in(importer)]

    def _read(self, path: str) -> str:
        try:
            return self._texts.read(path)
        except OSError:
            return ""

    def _named_in(self, importer: str) -> set[str]:
        if self._named[0] != importer:
            self._named = (importer, {word for found in _NAMED.finditer(self._read(importer))
                                      for part in found.groups() if part for word in _WORD.findall(part)})
        return self._named[1]

    def _constants_of(self, importer: str) -> set[str]:
        if self._words[0] != importer:
            self._words = (importer, set(_CONSTANT.findall(self._read(importer))))
        return self._words[1]

    def _visible(self, wanted: tuple[str, ...], importer: str, is_whole: bool, others: Mapping[tuple[str, ...], str] = {}) -> list[str]:
        scopes = () if is_whole else self._scopes.get(importer, ())
        for scope in (*scopes, ()):
            if (*scope, *wanted) in self._files:
                return [] if not scope and len(wanted) == 1 and wanted[0] in _OF_RUBY else self._files_with((*scope, *wanted))
            for length in range(1, len(wanted) + 1):
                other = others.get((*scope, *wanted[:length]))
                if other:
                    return self._behind((*scope, *wanted[:length - 1]), other, wanted[length:])
        included = () if is_whole else (*self._included.get(importer, ()), *self._included.get("", ()))
        return next((self._files_with((*module, *wanted)) for module in included if (*module, *wanted) in self._files), [])

    def _behind(self, scope: tuple[str, ...], other: str, inside: tuple[str, ...]) -> list[str]:
        """The files of `other`, or of what is `inside` of it, as the module `scope` sees it."""
        whole = (*filter(None, other.split("::")), *inside)
        for length in range(0 if other.startswith("::") else len(scope), -1, -1):
            if (*scope[:length], *whole) in self._files:
                return self._files_with((*scope[:length], *whole)) if length or len(whole) > 1 or whole[0] not in _OF_RUBY else []
        return []

    def _files_with(self, whole: tuple[str, ...]) -> list[str]:
        if whole not in self._chosen:
            self._chosen[whole] = self._choose(whole)
        return self._chosen[whole]

    def _choose(self, whole: tuple[str, ...]) -> list[str]:
        """A module is opened again in each file that puts something in it: it is of the file with its name, or of the
        only one that has it, if that one defines it."""
        files = [path for path in self._files[whole] if not self._is_patch(path, whole)]
        if not files:
            return []
        most = max(_is_called(path, whole) for path in files)
        return [path for path in files if _is_called(path, whole) == most] if most or len(files) == 1 and whole in self._defined else []

    def _is_patch(self, path: str, whole: tuple[str, ...]) -> bool:
        """`class Delayed::Job` in config/initializers/delayed_job.rb adds something to the one of a gem."""
        folder, is_initializer, _name = path.rpartition(_INITIALIZERS)
        if not is_initializer:
            return False
        if folder not in self._gems:
            self._gems[folder] = _gems(os.path.join(self._root, folder))
        return whole[0].lower() in self._gems[folder]
