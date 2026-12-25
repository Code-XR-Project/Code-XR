"""Which project file a `use` of Rust names: `crate::`, `self::` and `super::` paths, the modules beside the
file and the other crates of the workspace. `use std::path::Path` is never a file called path.rs."""

from __future__ import annotations

import os
import posixpath
import re

_USE = re.compile(r'(?m)^[ \t]*(?:pub(?:\([^)\n]*\))?[ \t]+)?use\s+([^;"\'()]+);')
# `mod tests {` in the file itself, whose `super` is the file.
_INNER_MODULE = re.compile(r'(?m)^([ \t]*)(?:pub(?:\([^)\n]*\))?[ \t]+)?mod[ \t]+\w+[ \t]*\{[^}\n]*$')
_COMMENT = re.compile(r'//[^\n]*|/\*.*?\*/', re.S)
_CRATE_NAME = re.compile(r'(?ms)^\[package\][^\[]*?^name\s*=\s*"([^"]+)"')
_CRATE_FILES = ("lib.rs", "main.rs", "mod.rs")


def rust_imports(text: str) -> list[tuple[str, int]]:
    """(path, offset) of each name a `use` takes: `use a::{b, c::d}` gives `a::b` and `a::c::d`."""
    inner = [(match.end(), text.find(f"\n{match.group(1)}}}", match.end())) for match in _INNER_MODULE.finditer(text)]
    return [(_from_the_file(path, sum(start <= match.start() < end for start, end in inner)), match.start(1))
            for match in _USE.finditer(text) for path in _paths(_COMMENT.sub("", match.group(1)))]


def _from_the_file(path: str, depth: int) -> str:
    """`path` as it would be written out of the `depth` modules of the file it is in."""
    while depth and path.startswith("super::"):
        path, depth = path[len("super::"):], depth - 1
        if not path.startswith("super::"):
            return f"self::{path}"
    return path


def _paths(tree: str) -> list[str]:
    """The paths of a `use` tree. Walks it with a stack, so its depth has no limit."""
    paths: list[str] = []
    prefixes = [""]
    current = ""
    for token in re.findall(r'::|[{},]|\w+|\*', re.sub(r'\bas\s+\w+', "", tree)):
        if token == "{":
            prefixes.append(prefixes[-1] + current)
            current = ""
        elif token in "},":
            if current:
                paths.append(prefixes[-1] + current)
            current = ""
            if token == "}" and len(prefixes) > 1:
                prefixes.pop()
        else:
            current += token
    return [path.lstrip(":") for path in ([*paths, current] if current else paths)]


class RustImports:
    def __init__(self, root: str, node_by_path: dict[str, str]):
        self._root = root
        self._nodes = {path: node for path, node in node_by_path.items() if path.endswith(".rs")}
        self._crates: dict[str, str] | None = None

    def resolve(self, reference: str, importer: str) -> tuple[str | None, bool]:
        names = [name for name in reference.split("::") if name and name != "*"]
        folder, file = posixpath.split(importer)
        own = folder if file in _CRATE_FILES else posixpath.join(folder, file[:-3])
        if names and names[0] in ("crate", "self", "super"):
            itself = own
            if names[0] == "crate":
                own = self._crate_folder(folder)
            while names and names[0] in ("crate", "self", "super"):
                own = posixpath.dirname(own) if names.pop(0) == "super" else own
            file_itself = self._nodes.get(importer) if own == itself else None
            return self._module(own, names) or file_itself or self._module_file(own), True
        if not names or names[0] in ("std", "core", "alloc"):
            return None, True
        beside = self._module(own, names)
        if beside:
            return beside, True
        crate = self._crate_folders().get(names[0])
        if crate is None:
            return None, True
        source = posixpath.join(crate, "src")
        return self._module(source, names[1:]) or self._module_file(source), True

    def _crate_folder(self, folder: str) -> str:
        """The folder of the crate's root file: the nearest above with a lib.rs or a main.rs."""
        here = folder
        while True:
            if any(posixpath.join(here, name) in self._nodes for name in _CRATE_FILES[:2]):
                return here
            if not here:
                return folder
            here = posixpath.dirname(here)

    def _module(self, folder: str, names: list[str]) -> str | None:
        """The deepest module `names` leads to from `folder`: what is left names something inside it."""
        for length in range(len(names), 0, -1):
            path = posixpath.join(folder, *names[:length])
            found = self._nodes.get(path + ".rs") or self._nodes.get(path + "/mod.rs")
            if found:
                return found
        return None

    def _module_file(self, folder: str) -> str | None:
        """The file of the module whose children live in `folder`."""
        paths = [posixpath.join(folder, name) for name in _CRATE_FILES] + [folder + ".rs"]
        return next((self._nodes[path] for path in paths if path in self._nodes), None)

    def _crate_folders(self) -> dict[str, str]:
        """Crate name as `use` writes it -> its folder."""
        if self._crates is None:
            self._crates = {}
            folders = {""}
            for path in self._nodes:
                folder = posixpath.dirname(path)
                while folder not in folders:
                    folders.add(folder)
                    folder = posixpath.dirname(folder)
            for folder in sorted(folders):
                try:
                    with open(os.path.join(self._root, folder, "Cargo.toml"), encoding="utf-8", errors="ignore") as file:
                        name = _CRATE_NAME.search(file.read(65_536))
                except OSError:
                    continue
                if name:
                    self._crates.setdefault(name.group(1).replace("-", "_"), folder)
        return self._crates
