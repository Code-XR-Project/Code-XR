"""Which project file a Python import names, with the rules of Python and no guess by file name.

`import json` is the standard library, also when the project has a `serializers/json.py`: a module is
found from a source root (a folder that is not itself a package) and never by its last name alone.
`from . import views` and `from shop import cart` name the module `views` or `cart`, when there is one.
"""

from __future__ import annotations

import os
import posixpath
import re
import sys

_NAMES = r'(?:\w+|\*)(?:\s+as\s+\w+)?(?:\s*,\s*\w+(?:\s+as\s+\w+)?)*\s*,?'
_FROM = re.compile(
    r'(?m)^[ \t]*from[ \t]*(\.*[ \t]*[\w.]*)[ \t]+import\b[ \t]*(?:\(\s*(' + _NAMES + r')\s*\)|(' + _NAMES
    + r')[ \t]*(?:$|;))'
)
_IMPORT = re.compile(
    r'(?m)^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)[ \t]*(?:$|;)'
)
# Strings and comments: an example in a docstring imports nothing.
_NOT_CODE = re.compile(
    r'#[^\n]*|"""(?:[^\\]|\\.)*?"""|\'\'\'(?:[^\\]|\\.)*?\'\'\''
    r'|"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\'', re.S)
_NOT_A_LINE_BREAK = re.compile(r'[^\n]')
_CONTINUED = re.compile(r'\\\n')
_PACKAGE = "__init__"
# Only what is inside one of these imports what is inside it.
_ASIDE = re.compile(r'^(?:.*?/)??(?:examples?|samples?|demos?|docs?|tests?)/')


def python_code(text: str) -> str:
    """`text` with blanks for its strings and comments, every other character in its place."""
    blanked = _NOT_CODE.sub(lambda found: _NOT_A_LINE_BREAK.sub(" ", found.group()), text)
    return _CONTINUED.sub("  ", blanked) if "\\\n" in blanked else blanked


def python_imports(text: str) -> list[tuple[str, int]]:
    """(reference, offset) of each import: `a.b`, or `a.b:x,y` for `from a.b import x, y`."""
    found = []
    code = python_code(text)
    for match in _FROM.finditer(code):
        module = re.sub(r"\s", "", match.group(1))
        if module:
            names = [part.split()[0] for part in (match.group(2) or match.group(3)).split(",") if part.strip()]
            found.append((f"{module}:{','.join(names)}", match.start(1)))
    for match in _IMPORT.finditer(code):
        found.extend((part.split()[0], match.start(1)) for part in match.group(1).split(","))
    return found


def _standard_library() -> frozenset[str]:
    names = getattr(sys, "stdlib_module_names", None)
    if names is None:     # Python 3.9
        folder = os.path.dirname(os.__file__)
        listed = [*os.listdir(folder), *_listdir(os.path.join(folder, "lib-dynload"))]
        names = {*sys.builtin_module_names, *(name.split(".", 1)[0] for name in listed)} - {"site-packages"}
    return frozenset(names)


def _listdir(folder: str) -> list[str]:
    try:
        return os.listdir(folder)
    except OSError:
        return []


class PythonImports:
    """Looks an import up among the project's Python files (path relative to `root` -> node id)."""

    def __init__(self, root: str, node_by_path: dict[str, str]):
        self._modules: dict[str, str] = {}     # `a/b` -> the file of module a.b
        self._packages: set[str] = set()
        for path in sorted(node_by_path):
            stem, suffix = posixpath.splitext(path)
            if suffix not in (".py", ".pyi", ".pyw"):
                continue
            folder, name = posixpath.split(stem)
            if name == _PACKAGE:
                self._packages.add(folder)
                self._modules[folder] = node_by_path[path]
            else:
                self._modules.setdefault(stem, node_by_path[path])
        self._standard = _standard_library()
        self._path_by_node = {node: path for path, node in node_by_path.items()}
        self._above = self._package_of(os.path.abspath(root)) if self._modules else ""
        self._endings = self._read_endings()

    @staticmethod
    def _package_of(folder: str) -> str:
        """The dotted place of the analysed folder in the package that holds it, as a path; '' outside one."""
        names: list[str] = []
        while os.path.isfile(os.path.join(folder, "__init__.py")):
            folder, name = os.path.split(folder)
            if not name:
                break
            names.insert(0, name)
        return "/".join(names)

    def _read_endings(self) -> dict[str, str | None]:
        """The names a module may have from a source root nobody told us of -> its file; None when two share one."""
        endings: dict[str, str | None] = {}
        for module, node in self._modules.items():
            parts = module.split("/") if module else []
            for start in range(1, len(parts)):
                if start == len(parts) - 1 and "/".join(parts[:start]) in self._packages:
                    continue     # `views` alone names no module of a package
                ending = "/".join(parts[start:])
                endings[ending] = node if endings.get(ending, node) == node else None
        return endings

    def resolve(self, reference: str, importer: str) -> tuple[list[str], bool]:
        """(files the import reads, whether that is certain); no file for a package from outside."""
        module, _, listed = reference.partition(":")
        names = [name for name in listed.split(",") if name and name != "*"]
        path = module.lstrip(".").replace(".", "/")
        level = len(module) - len(module.lstrip("."))
        own_folder = posixpath.dirname(importer)
        if level:
            up = own_folder.split("/") if own_folder else []
            if level - 1 > len(up):
                return [], True
            folder = "/".join(up[:len(up) - level + 1])
            return self._read(posixpath.join(folder, path) if path else folder, names, self._modules), True
        if self._above and (path + "/").startswith(self._above + "/"):
            return self._read(path[len(self._above) + 1:], names, self._modules), True
        itself = self._modules.get(importer.rsplit(".", 1)[0])
        for folder in self._source_roots(own_folder):
            found = self._read(posixpath.join(folder, path), names, self._modules)
            if found and itself not in found:
                return found, True
        if path.split("/", 1)[0] in self._standard:
            return [], True
        # A script beside this one, in a folder that somebody made a package of.
        found = self._read(posixpath.join(own_folder, path), names, self._modules)
        if not found or itself in found:
            found = [node for node in self._read(path, names, self._endings) if self._may_import(importer, node)]
        return found, False

    def _may_import(self, importer: str, node: str) -> bool:
        """Not celery/app the examples/pydantic of its repository: that `import pydantic` is of the package outside."""
        aside = _ASIDE.match(self._path_by_node[node])
        return not aside or importer.startswith(aside.group())

    def _source_roots(self, folder: str) -> list[str]:
        """The folders above the importer, nearest first, that are no package; and the analysed one."""
        roots = []
        while folder:
            if folder not in self._packages:
                roots.append(folder)
            folder = posixpath.dirname(folder)
        return roots if self._above else [*roots, ""]

    @staticmethod
    def _read(path: str, names: list[str], modules: dict[str, str | None]) -> list[str]:
        """The files `from path import names` reads: a module for each name that is one, else `path` itself."""
        submodules = [modules.get(f"{path}/{name}" if path else name) for name in names]
        own = modules.get(path)
        found = [node for node in submodules if node]
        if own and (not names or not all(submodules)):
            found.append(own)
        return list(dict.fromkeys(found))
