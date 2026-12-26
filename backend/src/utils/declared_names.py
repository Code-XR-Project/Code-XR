"""What the files of a package declare, for Java, Kotlin, Scala and C#.

There an import does not name a file. `import shop.ui.CartScreen` can be a function of Screens.kt, and
`import shop.dto.*` or C#'s `using Shop.Dto;` is the whole package: the files it reaches are those whose
types or functions the importer uses.
"""

from __future__ import annotations

import os
import re
from collections import defaultdict
from typing import NamedTuple

from csharp_usings import CSharpUsings
from metric_language_contract import get_metric_language
from project_texts import ProjectTexts

_FAMILY = {"Java": "JVM", "Kotlin": "JVM", "Scala": "JVM", "C#": "C#"}
_PACKAGE = re.compile(r"(?m)^[ \t]*(?:package(?:[ \t]+object)?|namespace)[ \t]+([\w.`]+)")
# One after another, as a string can hold `/*` ("image/*", "/api/**") and a comment a quote. The forms of a string:
# """raw""", C#'s @"C:\", "text", one without its end, and the character '"'.
_COMMENT_OR_STRING = re.compile(
    r"""/\*.*?(?:\*/|\Z)|//[^\n]*|(\"{3}.*?\"{3}|@"[^"]*(?:""[^"]*)*"|"(?:[^"\\\n]|\\.)*"|"[^\n]*|'(?:[^'\\\n]|\\.)')""", re.S)
_IMPORT_LINE = re.compile(r"(?m)^[ \t]*(?:import|package|namespace|(?:global[ \t]+)?using)[ \t]+(?![\w.<>?]+[ \t]+\w+[ \t]*=)[^\n(]*$")
_ONE_NAME = re.compile(r"(?m)^[ \t]*import[ \t]+(?:static[ \t]+)?[\w.`]+\.`?(\w+)`?[ \t]*;?[ \t]*(?:as\b.*)?$")
_MODIFIERS = r"(?:@[\w.:]+(?:\([^()\n]*\))?[ \t]+|[a-z]+(?:\[[\w.]*\])?[ \t]+)*"
_KOTLIN = re.compile(rf"(?m)^({_MODIFIERS})(class|interface|object|typealias|fun|val|var)\b[ \t]*([^\n]{{1,300}})")
# `fun <T> List<T>.first2(`, `val Cart.total:`: what is before the last dot is the receiver.
_KOTLIN_MEMBER = re.compile(r"((?:[\w<>?, *.]|\[\])+?\.)?`?(\w+)`?[ \t]*(?:[(:=]|by\b|get\b|$)")
_SCALA = re.compile(rf"(?m)^{_MODIFIERS}(?:class|object|trait|enum|type)[ \t]+(\w+)")
_CSHARP = re.compile(r"(?m)^[ \t]*(?:\[[^\]\n]*\][ \t]*)*(?:[a-z]+[ \t]+)*(?:class|interface|struct|enum|record)[ \t]+(\w+)")
_CSHARP_BRACE_OR_TYPE = re.compile(_CSHARP.pattern + r"|[{};]")
# The other way to begin a class or a method: its brace is not a second one.
_CSHARP_ELSE = re.compile(r"(?ms)^[ \t]*#[ \t]*el(?:se|if)\b.*?^[ \t]*#[ \t]*endif\b")
_CSHARP_PARTIAL = re.compile(r"\bpartial[ \t]+(?:class|interface|struct|record(?:[ \t]+struct)?)[ \t]+(\w+)")
_GLOBAL_USING = re.compile(r"(?m)^[ \t]*global[ \t]+using[ \t]+(?:static[ \t]+)?([\w.]+)[ \t]*;")
_USING = re.compile(r"(?m)^[ \t]*using[ \t]+(?:static[ \t]+|\w+[ \t]*=[ \t]*)?([\w.]+)[ \t]*;")
_CSHARP_EXTENSION = re.compile(r"\b(\w+)(?:<[^()\n]{0,200}>)?\(\s*this\s")     # `static void AddCart(this IServices s)`
_KOTLIN_FUNCTION = re.compile(r"\bfun[ \t]+(?:<[^\n(]{0,200}>[ \t]*)?(?:[\w<>?, *]{1,200}\.)?`?(\w+)`?[ \t]*\(")
_WORD = re.compile(r"\w+")
_CALL = re.compile(r"(?<![\w.])(\w+)[ \t]*(?:<[^<>()\n]*>)?[ \t]*[({]")
_METHOD_CALL = re.compile(r"\.\s*(\w+)(?:<[^()\n]{0,200}>)?\(")


class _File(NamedTuple):
    package: str
    types: frozenset[str]
    functions: frozenset[str]       # called by their name alone
    extensions: frozenset[str]      # called after a dot
    all_functions: frozenset[str] = frozenset()     # of Kotlin, also the ones of a type and the private ones
    partial: frozenset[str] = frozenset()           # types of C# with a part in this file
    inside: dict[str, frozenset[str]] = {}          # type of C# that is only inside of others -> those
    usings: frozenset[str] = frozenset()            # of C#, written inside of the namespace


def without_comments(text: str) -> str:
    """The text with its strings, which may have code inside, in the languages that comment as C does. Each line stays."""
    return _COMMENT_OR_STRING.sub(lambda match: match.group(1) or "\n" * match.group().count("\n") or " ", text)


def _after_generics(text: str) -> str:
    """`<T : Any> f(x)` -> `f(x)`."""
    depth = 0
    for index, character in enumerate(text):
        depth += {"<": 1, ">": -1}.get(character, 0)
        if depth <= 0:
            return text[index + 1:].lstrip() if index else text
    return text


def _csharp_types(text: str) -> tuple[set[str], dict[str, frozenset[str]]]:
    """All the types of a file, and the ones that are only inside of others -> those: `Rectangle` of `class Sdl {` is
    `Sdl.Rectangle` for the rest of the project."""
    outer: set[str] = set()
    inside: dict[str, set[str]] = defaultdict(set)
    around: list[str] = []      # for each open brace, the type that it is of, if any
    waiting = ""                # a type whose brace has not come yet
    for found in _CSHARP_BRACE_OR_TYPE.finditer(_CSHARP_ELSE.sub(" ", text)):
        if found.group(1):
            waiting = found.group(1)
            holders = {name for name in around if name}
            if holders:
                inside[waiting] |= holders
            else:
                outer.add(waiting)
        elif found.group() == "}":
            del around[-1:]
            waiting = ""
        else:
            if found.group() == "{":
                around.append(waiting)
            waiting = ""        # `record Cart(int Id);` has no braces
    return outer | set(inside) | set(_CSHARP.findall(text)), {name: frozenset(holders) for name, holders in inside.items() if name not in outer}


def _declarations(path: str, text: str) -> _File:
    language = get_metric_language(path)
    packages = _PACKAGE.findall(text) if language == "Scala" else _PACKAGE.findall(text)[:1]
    package = ".".join(packages).replace("`", "")
    inside: dict[str, frozenset[str]] = {}
    usings: list[str] = []
    types, functions, extensions = {os.path.splitext(os.path.basename(path))[0]}, set(), set()
    if language == "Kotlin":
        types = set()
        for modifiers, kind, rest in _KOTLIN.findall(text):
            if "private" in modifiers.split() or kind == "fun" and path.endswith(".kts"):
                continue        # a script of Gradle keeps its functions for itself
            if kind in ("fun", "val", "var"):
                member = _KOTLIN_MEMBER.match(_after_generics(rest))
                if member:
                    (extensions if member.group(1) else functions).add(member.group(2))
            else:
                types.update(_WORD.findall(rest)[:1])
    elif language == "Scala":
        types.update(_SCALA.findall(text))
    elif language == "C#":
        types, inside = _csharp_types(text)
        extensions.update(_CSHARP_EXTENSION.findall(text))
        namespace = _PACKAGE.search(text)
        usings = _USING.findall(text, namespace.end()) if namespace else []
    return _File(package, frozenset(types), frozenset(functions), frozenset(extensions),
                 frozenset(_KOTLIN_FUNCTION.findall(text)) if language == "Kotlin" else frozenset(),
                 frozenset(_CSHARP_PARTIAL.findall(text)) if language == "C#" else frozenset(), inside,
                 frozenset(usings))


class DeclaredNames:
    def __init__(self, texts: ProjectTexts, paths: list[str]):
        self._texts = texts
        self._files: dict[str, _File] = {}
        self._using: tuple[str, set[str], set[str], set[str], set[str]] | None = None
        self._imported: tuple[str, dict[str, str]] = ("", {})
        self._words: tuple[str, set[str]] = ("", set())
        # family -> package -> name -> the files that declare it
        self._packages: dict[str, dict[str, dict[str, list[str]]]] = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
        # family -> name of a function -> how many packages have it
        self._shared: dict[str, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
        self._global_usings: list[str] = []
        self._project_usings: CSharpUsings | None = None
        for path in sorted(paths):
            family = self.family(path)
            if not family:
                continue
            text = self._read(path)
            declared = self._files[path] = _declarations(path, text)
            if family == "C#" and "global" in text:
                self._global_usings.extend(_GLOBAL_USING.findall(text))
            for name in declared.types | declared.functions | declared.extensions:
                self._packages[family][declared.package][name].append(path)
            for name in declared.functions:
                self._shared[family][name].add(declared.package)

    def _opened_for(self, importer: str) -> list[str]:
        """The namespaces that a file of C# sees without a word about them."""
        if self.family(importer) != "C#":
            return []
        if self._project_usings is None:
            self._project_usings = CSharpUsings(self._texts, [path for path in self._files if self.family(path) == "C#"])
        return [*self._global_usings, *self._project_usings.seen_by(importer)]

    @staticmethod
    def family(path: str) -> str:
        return _FAMILY.get(get_metric_language(path), "")

    def _read(self, path: str) -> str:
        try:
            return _COMMENT_OR_STRING.sub(lambda match: '""' if match.group(1) else " ", self._texts.read(path))
        except OSError:
            return ""

    def whole_name(self, reference: str, importer: str) -> str:
        """`using Internal;` inside of `namespace Shop.Web` is Shop.Web.Internal or Shop.Internal if the project has one, and
        `import Folder._` of Scala may be the Folder of the own package."""
        file = self._files.get(importer)
        if not file or not file.package or get_metric_language(importer) != "Scala" and reference not in file.usings:
            return reference
        packages = self._packages[self.family(importer)]
        around = file.package
        while around:
            whole = f"{around}.{reference}"
            package, _, name = re.sub(r"\._?$", "", whole).rpartition(".")
            if f"{package}.{name}" in packages or name in packages.get(package, ()):
                return whole
            around = around.rpartition(".")[0] if file.usings else ""
        return reference

    def named(self, reference: str, importer: str) -> list[str]:
        """The files that declare `a.b.name`, or the type of `a.b.Type.Companion.member`."""
        packages = self._packages[self.family(importer)]
        parts = reference.split(".")
        for length in range(len(parts), 1, -1):
            package = ".".join(parts[:length - 1])
            found = packages[package].get(parts[length - 1], []) if package in packages else []
            if length < len(parts):
                found = [path for path in found if parts[length - 1] in self._files[path].types]
            if found:
                return [path for path in found if path != importer] or [importer]
        return []

    def type_called(self, name: str, importer: str, imported: list[str], functions: bool = False) -> list[str]:
        """The files that declare the type `name`, or also the function, as `importer` writes it: with its package or
        without it, and then of its own package or of one that it imports whole."""
        packages = self._packages[self.family(importer)]
        parts = name.split(".")
        if self._imported[0] != importer:     # one file has many types and calls, one after another
            self._imported = (importer, {reference.rpartition(".")[2]: reference for reference in imported if "." in reference})
        whole = self._imported[1].get(parts[0])
        if whole and whole not in packages:
            return self.named(whole + name[len(parts[0]):], importer)
        own = self._files[importer].package if importer in self._files else ""
        around = [own]
        while around[-1] and self.family(importer) == "C#" or get_metric_language(importer) == "Scala" and around[-1]:
            around.append(around[-1].rpartition(".")[0])     # `namespace Shop.Web` sees the types of Shop
        visible = dict.fromkeys([*around, *imported, *self._opened_for(importer)])
        for package in visible:
            for length in reversed(range(len(parts))):     # `Basket.Item`: a type of the package, or of one inside of it
                inside = ".".join(filter(None, [package, *parts[:length]]))
                found = packages[inside].get(parts[length], []) if inside in packages else []
                found = [path for path in found if parts[length] in self._files[path].types
                         or functions and parts[length] in self._files[path].functions]
                if not length:
                    found = [path for path in found if self._is_seen(name, path, importer)]
                if found:
                    return found
        return self.named(name, importer) if len(parts) > 1 else []

    def used_of_package(self, package: str, importer: str) -> dict[str, list[str]] | None:
        """Name -> the files of `package` that declare it, for the names `importer` uses; None when the project
        has no such package."""
        names = self._packages[self.family(importer)]
        if package not in names:
            return None
        if self._using is None or self._using[0] != importer:     # one file has many imports, one after another
            self._using = (importer, *self._names_in(importer))
        _importer, imported, words, calls, methods = self._using
        own = self._files.get(importer)
        nearer = names[own.package] if own and own.package in names and own.package != package else {}
        found: dict[str, list[str]] = {}
        for name, paths in names[package].items():
            if name not in words or name in nearer or name in imported or importer in paths:
                continue
            declared = [path for path in paths if self._uses(name, path, calls, methods) and self._is_seen(name, path, importer)]
            if declared:
                found[name] = declared
        return found

    def _is_seen(self, name: str, path: str, importer: str) -> bool:
        """Whether `importer` sees the type `name` of `path`: one that is inside of another, only a file that names that one,
        as those of a partial class, of a class that extends it or with `using static` do."""
        holders = self._files[path].inside.get(name)
        if not holders or path == importer:
            return True
        if self._words[0] != importer:
            self._words = (importer, set(_WORD.findall(self._read(importer))))
        return not holders.isdisjoint(self._words[1])

    def has_function(self, path: str, name: str) -> bool:
        return path in self._files and name in self._files[path].all_functions

    def is_partial(self, path: str, name: str) -> bool:
        return path in self._files and name in self._files[path].partial

    def _names_in(self, importer: str) -> tuple[set[str], set[str], set[str], set[str]]:
        """(names it imports one by one, words, functions called, methods called)"""
        text = self._read(importer)
        imported = set(_ONE_NAME.findall(text))
        text = _IMPORT_LINE.sub("", text)
        return imported, set(_WORD.findall(text)), set(_CALL.findall(text)), set(_METHOD_CALL.findall(text))

    def _uses(self, name: str, path: str, calls: set[str], methods: set[str]) -> bool:
        """A type by its name. A function only if no other package has one so called, as nothing says which it is;
        an extension of Kotlin never, as the library has many with the same names."""
        file = self._files[path]
        if name in file.types:
            return True
        family = self.family(path)
        if name in file.functions:
            return name in calls and len(self._shared[family][name]) == 1
        return family == "C#" and name in methods
