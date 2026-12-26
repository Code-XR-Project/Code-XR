"""Names that every file of a project sees, whatever file declares them: Godot's `class_name`, the modules of Fortran and
Erlang. And the types of the languages where a file may be called otherwise."""

from __future__ import annotations

import os
import re
from collections import defaultdict

from metric_language_contract import get_metric_language
from source_text import read_source_text     # in tools/, which the engine puts on the path

_DECLARES = {
    # What follows tells it from a template in a string: `class_name Dialogic"""+name` of the add-on Dialogic.
    "GDScript": re.compile(r'(?m)^[ \t]*(?:@\w+(?:\([^()\n]*\))?[ \t]+)*class_name[ \t]+(\w+)(?=[ \t]*(?:[,;#\r]|$)|[ \t]+extends\b)'),
    "Fortran": re.compile(r'(?im)^[ \t]*module[ \t]+(\w+)[ \t]*(?:!.*)?\r?$'),
    # Not the name of the file: the include/store.hrl of store.erl has the same.
    "Erlang": re.compile(r"(?m)^[ \t]*-[ \t]*module[ \t]*\([ \t]*'?([\w@]+)"),
}
_WORDS = r"(?:@\w+(?:\([^()\n]*\))?[ \t]+|[a-z]+(?:\([a-z]+\))?[ \t]+)*"
_C_TYPES = re.compile(
    r"(?m)^[ \t]*(?:template[^\n]*>[ \t]*)?(?:(?:class|struct)(?:[ \t]+[A-Z_][A-Z0-9_]*(?:\([^()\n]*\))?)?|@interface|@protocol)"
    r"[ \t]+(\w+)(?=(?:[ \t]+final)?[ \t]*(?:\{|:(?!:)|\r?\n[ \t]*[{:]|<[^\n]*>[ \t]*(?:\{|$)|$))")
_TYPES = {
    # Not indented: a type inside of another is `Outer.Inner` for the others.
    "Swift": re.compile(rf"(?m)^(?!(?:file)?private\b){_WORDS}(?:class|struct|enum|protocol|actor|typealias)[ \t]+(\w+)"),
    "Dart": re.compile(r"(?m)^(?:(?:abstract|base|final|sealed|interface|mixin)[ \t]+)*(?:class|mixin|enum)[ \t]+([\w$]+)"),
    "PHP": re.compile(r"(?m)^[ \t]*(?:<\?php[ \t]+)?(?:(?:abstract|final|readonly)[ \t]+)*(?:class|interface|trait|enum)[ \t]+(\w+)"),
    "Ruby": re.compile(r"(?m)^[ \t]*(?:class|module)[ \t]+(?:\w+::)*([A-Z]\w*)"),
    **dict.fromkeys(("C", "C++", "Objective-C"), _C_TYPES),
}
_ONE_LANGUAGE = {"C": "C++", "Objective-C": "C++"}


class SharedNames:
    def __init__(self, root: str, paths: list[str]):
        self._root = root
        self._paths = paths
        self._files: dict[str, dict[str, list[str]]] = {}     # language -> name -> the files that declare it
        self._types: dict[str, dict[str, list[str]]] = {}

    def declared_in(self, name: str, importer: str) -> list[str]:
        """The files that declare `name`, in the language of `importer`. Fortran does not tell capitals apart."""
        language = get_metric_language(importer)
        if language not in _DECLARES:
            return []
        if language not in self._files:
            self._files[language] = self._read(language, _DECLARES[language])
        return self._files[language].get(name.lower() if language == "Fortran" else name, [])

    def types_called(self, name: str, importer: str) -> list[str]:
        """The files that declare a type `name` in Swift, Dart, PHP, Ruby, or C and its family."""
        language = get_metric_language(importer)
        language = _ONE_LANGUAGE.get(language, language)
        if language not in self._types:
            self._types[language] = self._read(language, _TYPES[language])
        return self._types[language].get(name, [])

    def _read(self, language: str, declares: re.Pattern[str]) -> dict[str, list[str]]:
        found: dict[str, list[str]] = defaultdict(list)
        for path in self._paths:
            own = get_metric_language(path)
            if _ONE_LANGUAGE.get(own, own) != language:
                continue
            try:
                text = read_source_text(os.path.join(self._root, path), "replace")
            except OSError:
                continue
            for name in dict.fromkeys(declares.findall(text)):
                found[name.lower() if language == "Fortran" else name].append(path)
        return found
