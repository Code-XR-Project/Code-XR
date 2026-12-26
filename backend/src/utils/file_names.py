"""The one rule for a call or a base type of which no import says where it comes from: the name of a file is no evidence.
`Trigger(` is of trigger.lua if that file declares `Trigger` for others to use, and of nobody if it does not.

It is asked in the languages where a file uses others without a word about it and that have no reader of their own of what
their files declare (shared_names.py, declared_names.py, c_functions.py, ruby_constants.py): Lua, R, Perl, Solidity, Fortran
and others, the scripts of a page, the files of one package of Go, and those that Nuxt imports by itself.
"""

from __future__ import annotations

import posixpath
import re
from collections import defaultdict
from typing import Iterable, NamedTuple

from metric_language_contract import get_metric_language
from project_texts import ProjectTexts
from script_imports import SCRIPT_EXPORT

_SCRIPTS = {"JavaScript", "TypeScript", "Vue"}
_KEYWORD = (r"(?:(?:export|default|declare|async|abstract|pub|public|external|final)[ \t]+)*"
            r"(?:function\*?|func|fn|sub|def|class|contract|library|interface|struct|type|enum|trait|module|package|namespace|var|let|const)")
# Not indented: what is inside of a function, of a class or of the wrapper of a script is not for others. And a value, `Cart = {}`.
_DECLARED = re.compile(rf"(?m)^{_KEYWORD}[ \t]+([\w$]+)(?![\w$])(?!::|[ \t]*[.:]\w)|^([\w$.]+)[ \t]*(?:<?<-|=(?!=))")
_GO = re.compile(r"(?m)^(?:func|type|var|const)[ \t]+(\w+)|^\t(\w+)[ \t]+(?:struct|interface|func)\b")
_GO_METHOD = re.compile(r"(?m)^func[ \t]*\([^()\n]*\)[ \t]*(\w+)[ \t]*\(|^\t(\w+)\(")
# Fortran does not tell capitals apart, and begins its lines with blanks.
_FORTRAN = re.compile(r"(?im)^(?![ \t]*end\b)[ \t]*(?:[\w*()=, \t]*[ \t])?(?:subroutine|function|module)[ \t]+(\w+)")
# `function string.trim(` adds to a table of the language, and `function zip.open(` to the one that the file gives with `return zip`.
_LUA_MEMBER = re.compile(r"(?m)^function[ \t]+([\w.]+)[ \t]*\(")
_LUA_LOCAL = re.compile(r"(?m)^local[ \t]+(?:function[ \t]+)?([\w, \t]+)")
# `window.Cart = `, and `this.Cart = class ` in the wrapper of a script. And of jQuery, `$.fn.cart = `.
_ON_THE_PAGE = re.compile(r"(?<![\w$.])(?:(?:window|root|global|globalThis|self)\.([\w$]+)|this\.([A-Z][\w$]*))[ \t]*=(?!=)")
_OF_JQUERY = re.compile(r"(?<![\w$.])(?:\$|jQuery)(?:\.fn)?\.([\w$]+)[ \t]*=(?!=)")
_NO_FUNCTION = re.compile(r"(?m)^(?:var|let|const)[ \t]+([a-z][\w$]*)(?![\w$])(?![ \t]*=[ \t]*(?:async\b|function\b|\())")
_EXPORTED = re.compile(rf"(?m)^(?=export\b){_KEYWORD}[ \t]+([\w$]+)")
_DEFAULT = re.compile(r"(?m)^export[ \t]+default\b")
# What a file has itself, for others or not. A parameter is not seen, and it is of no other file either way.
_OWN = re.compile(r"(?m)(?<![\w$.])(?:function|func|fn|sub|class|contract|library|var|let|const|local|my|our)[ \t]+(?:function[ \t]+)?([\w$]+)"
                  r"|^[ \t]*([\w$]+)[ \t]*:[ \t]*function\b|\blocal[ \t]+([\w, \t]*,[\w, \t]*)")
_NAME = re.compile(r"[\w$.]+")


class _File(NamedTuple):
    others: frozenset[str]          # what others see by its name
    methods: frozenset[str]         # what they only call with a dot before: a method of Go, and what a script adds to jQuery
    own: frozenset[str]
    is_module: bool = False         # a script that gives nothing to a page; but Nuxt imports what it exports


def _names(pattern: re.Pattern[str], text: str) -> set[str]:
    return {name for found in pattern.finditer(text) for group in found.groups() if group for name in _NAME.findall(group)}


def _read(path: str, text: str) -> _File:
    language = get_metric_language(path)
    methods: set[str] = set()
    is_module = language in _SCRIPTS and bool(SCRIPT_EXPORT.search(text))
    if is_module:
        others = _names(_EXPORTED, text)
        if _DEFAULT.search(text):
            others.add(posixpath.basename(path).split(".", 1)[0])
    elif language == "Go":
        others, methods = _names(_GO, text), _names(_GO_METHOD, text)
    elif language == "Fortran":
        others = {name.lower() for name in _names(_FORTRAN, text)}
    elif language == "Lua" and text.startswith("---@meta"):
        others = set()     # it tells an editor what a program in C has
    else:
        others = _names(_DECLARED, text)
        if language == "Lua":
            others = (others | _names(_LUA_MEMBER, text)) - _names(_LUA_LOCAL, text)
        elif language == "JavaScript":
            methods = _names(_OF_JQUERY, text)
            others = others - _names(_NO_FUNCTION, text) | {f"{name}." for name in others} | _names(_ON_THE_PAGE, text)
    return _File(frozenset(others), frozenset(methods), frozenset(_names(_OWN, text)), is_module)


class FileNames:
    def __init__(self, texts: ProjectTexts, paths: Iterable[str]):
        self._texts = texts
        self._files: dict[str, _File] = {}
        self._by_stem: dict[tuple[str, str], list[str]] = defaultdict(list)
        for path in sorted(paths):
            self._by_stem[get_metric_language(path), posixpath.splitext(posixpath.basename(path))[0].lower()].append(path)

    def _of(self, path: str) -> _File:
        if path not in self._files:
            try:
                text = self._texts.read(path)
            except OSError:
                text = ""
            self._files[path] = _read(path, text)
        return self._files[path]

    def _says(self, path: str, pattern: str) -> bool:
        try:
            return bool(re.search(pattern, self._texts.read(path)))
        except OSError:
            return False

    def files_with(self, reference: str, importer: str, among: Iterable[str] | None = None) -> list[str]:
        """The files called as the first name of `reference` that declare it, of those `among` which it may be."""
        language = get_metric_language(importer)
        head, _dot, member = reference.partition(".")
        # A dot is a letter in R: `data.frame(`. In a script, `cart.` may be any value and `cart` has to be a function.
        names = {"R": [reference], "Fortran": [reference.lower()], "JavaScript": [head, f"{head}."] if member else [head]}.get(
            language, [head, reference])
        stem = (reference if language == "R" else head).lower()
        called = among if among is not None else self._by_stem.get((language, stem), ())
        method = member.rpartition(".")[2] if language == "Go" else ""
        if language == "JavaScript" and not member and called:
            # `alert(1)` is not the `$.fn.alert` of Bootstrap, nor `$('#a').remove()` a function `remove`.
            method = head if self._says(importer, rf"\.{re.escape(head)}[ \t]*\(") else ""
            names = names if self._says(importer, rf"(?<![\w$.]){re.escape(head)}[ \t]*\(|\bextends[ \t]+{re.escape(head)}\b") else []
        files = [path for path in called if path != importer and (among is not None or not self._of(path).is_module) and (
            not self._of(path).others.isdisjoint(names) or method in self._of(path).methods)]
        if files and language != "Go":     # which has a name once in a package
            own = self._of(importer)
            if not own.others.isdisjoint(names) or head in own.own and language not in ("R", "Fortran"):
                return []
        return files
