"""Which project files an import or an include names.

* Python, JavaScript, TypeScript, Vue and Rust have their own rules: python_imports.py, script_imports.py and
  rust_imports.py. The other languages look for a path, the end of one or a file name: named_files.py.
* A Go import names a folder, and only `go.mod` says which imports are of this
  project; any other is a package from outside, whatever its last word is.
"""

from __future__ import annotations

import os
import posixpath
import re

from named_files import NamedFiles
from python_imports import PythonImports
from rust_imports import RustImports
from script_imports import SCRIPT_SUFFIXES, ScriptImports

_GO_MODULE = re.compile(r'(?m)^\s*module\s+"?([^\s"]+)')


class ProjectImports:
    """Looks an import up among the project's files (node id -> path relative to `root`)."""

    def __init__(self, root: str, path_by_node: dict[str, str]):
        self.root = os.path.abspath(root)
        self.path_by_node = path_by_node
        self._go_modules: list[tuple[str, str]] | None = None
        self._go_packages: dict[str, str] = {}
        self._python: PythonImports | None = None
        self._scripts: ScriptImports | None = None
        self._rust: RustImports | None = None
        self._named: NamedFiles | None = None

    def files_of(self, reference: str, importer: str) -> tuple[list[str], bool]:
        """(files an import or include names, whether that is certain); none for one from outside."""
        if importer.endswith((".py", ".pyi", ".pyw")):
            if self._python is None:
                self._python = PythonImports(self.root, self._node_by_path())
            return self._python.resolve(reference, importer)
        if importer.endswith(SCRIPT_SUFFIXES):
            if self._scripts is None:
                self._scripts = ScriptImports(self.root, self._node_by_path())
            target, certain = self._scripts.resolve(reference, importer)
            return [target] if target else [], certain
        if importer.endswith(".go") and self.go_modules():
            package = self.go_package(reference)
            return [package] if package else [], True
        if importer.endswith(".rs"):
            if self._rust is None:
                self._rust = RustImports(self.root, self._node_by_path())
            target, certain = self._rust.resolve(reference, importer)
            return [target] if target else [], certain
        if self._named is None:
            self._named = NamedFiles(self.root, self._node_by_path())
        target, certain = self._named.find(reference, importer)
        return [target] if target else [], certain

    def _node_by_path(self) -> dict[str, str]:
        return {path: node for node, path in self.path_by_node.items()}

    def go_modules(self) -> list[tuple[str, str]]:
        """(module path, its folder relative to `root`), the longest module path first. Read once."""
        if self._go_modules is None:
            self._go_modules = self._read_go_modules()
            self._go_packages = self._choose_package_files()
        return self._go_modules

    def go_package(self, import_path: str) -> str | None:
        """The file of the project's package `import_path` names; None for a package from outside."""
        for name, folder in self.go_modules():
            if import_path == name or import_path.startswith(name + "/"):
                return self._go_packages.get(posixpath.join(folder, import_path[len(name) + 1:]).rstrip("/"))
        return None

    def _read_go_modules(self) -> list[tuple[str, str]]:
        folders = set()
        for relative in self.path_by_node.values():
            folder = posixpath.dirname(relative)
            while relative.endswith(".go") and folder not in folders:
                folders.add(folder)
                folder = posixpath.dirname(folder)
        if not folders:
            return []
        named = [(_module_name(os.path.join(self.root, *folder.split("/"))), folder) for folder in folders]
        found = [(name, folder) for name, folder in named if name]
        if all(folder for _name, folder in found):
            found.extend(self._module_above())
        return sorted(found, key=lambda item: (-len(item[0]), item[0]))

    def _module_above(self) -> list[tuple[str, str]]:
        """The module that holds `root`, when a folder inside a module is the one analysed."""
        inside: list[str] = []
        folder = self.root
        while True:
            parent, last = os.path.split(folder)
            if parent == folder:
                return []
            inside.insert(0, last)
            folder = parent
            name = _module_name(folder)
            if name:
                return [("/".join([name, *inside]), "")]

    def _choose_package_files(self) -> dict[str, str]:
        """Folder -> the file that stands for its package: the one named like it, else the first one."""
        packages: dict[str, tuple[bool, str, str]] = {}
        for node_id, relative in self.path_by_node.items():
            if relative.endswith(".go") and not relative.endswith("_test.go"):
                folder, name = posixpath.split(relative)
                candidate = (name != f"{posixpath.basename(folder)}.go", name, node_id)
                packages[folder] = min(packages.get(folder, candidate), candidate)
        return {folder: chosen[2] for folder, chosen in packages.items()}


def _module_name(folder: str) -> str:
    try:
        with open(os.path.join(folder, "go.mod"), encoding="utf-8", errors="ignore") as file:
            match = _GO_MODULE.search(file.read(65_536))
    except OSError:
        return ""
    return match.group(1) if match else ""
