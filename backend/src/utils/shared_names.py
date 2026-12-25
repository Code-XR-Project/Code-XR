"""Names that every file of a project sees, whatever file declares them: Godot's `class_name`, the modules of Fortran and Erlang."""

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


class SharedNames:
    def __init__(self, root: str, paths: list[str]):
        self._root = root
        self._paths = paths
        self._files: dict[str, dict[str, list[str]]] = {}     # language -> name -> the files that declare it

    def declared_in(self, name: str, importer: str) -> list[str]:
        """The files that declare `name`, in the language of `importer`. Fortran does not tell capitals apart."""
        language = get_metric_language(importer)
        if language not in _DECLARES:
            return []
        if language not in self._files:
            self._files[language] = self._read(language)
        return self._files[language].get(name.lower() if language == "Fortran" else name, [])

    def _read(self, language: str) -> dict[str, list[str]]:
        found: dict[str, list[str]] = defaultdict(list)
        for path in self._paths:
            if get_metric_language(path) != language:
                continue
            try:
                text = read_source_text(os.path.join(self._root, path), "replace")
            except OSError:
                continue
            for name in dict.fromkeys(_DECLARES[language].findall(text)):
                found[name.lower() if language == "Fortran" else name].append(path)
        return found
