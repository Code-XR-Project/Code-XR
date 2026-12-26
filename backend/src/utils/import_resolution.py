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
from collections import defaultdict
from pathlib import Path

from file_names import FileNames
from metric_language_contract import get_metric_language
from named_files import NamedFiles, language_family, nearest
from project_texts import ProjectTexts
from python_imports import PythonImports, python_imports
from rust_imports import RustImports
from script_imports import SCRIPT_REEXPORT, SCRIPT_SUFFIXES, ScriptImports

# A `part` is a piece of the library that names it.
_DART_EXPORT = re.compile(r'(?m)^[ \t]*(?:export|part)[ \t]+[\'"]([^\'"\n]+)[\'"]')
_C_INCLUDE = re.compile(r'(?m)^[ \t]*#[ \t]*(?:include|import)[ \t]*[<"]([^>"\n]+)[>"]')
_NUXT_CONFIG = re.compile(r'^(?:(.*)/)?nuxt\.config\.\w+$')
# What Nuxt imports by itself in every file of the application, below its folder or its `app` or `src`.
_NUXT_AUTOMATIC = re.compile(r'^(?:(.*?)/)??(?:(?:app|src)/)?(?:composables|utils|stores)/[^/]+$')
_GO_MODULE = re.compile(r'(?m)^\s*module\s+"?([^\s"]+)')
_GO_VERSION = re.compile(r'[./]v\d+$')
_SCRIPTS = {"JavaScript", "TypeScript", "Vue"}
# Files that are known by the name of their folder.
_FOLDER_FILES = {"__init__", "index", "mod", "lib"}


def go_package_name(import_path: str) -> str:
    """What the source calls an imported package: `yaml` for gopkg.in/yaml.v3."""
    return posixpath.basename(_GO_VERSION.sub("", import_path)).lower()


def names_of_path(relative_path: str) -> set[str]:
    without_suffix = relative_path.replace("\\", "/").rsplit(".", 1)[0]
    name = Path(relative_path.replace("\\", "/")).stem
    return {
        relative_path.replace("\\", "/").lower(),
        without_suffix.lower(),
        without_suffix.replace("/", ".").lower(),
        name.lower(),
    }


# After the name of a file without its `_` and `-`, which is another key than its name.
SPELLED_TOGETHER = "_-"


def spelled_together(relative_path: str) -> str:
    """basepage of base_page.dart or base-page.ts, as the class BasePage is written."""
    return re.sub(r"[_-]", "", Path(relative_path).stem.lower())


def names_of_file(relative_path: str) -> set[str]:
    """What a script or a module that imports the file may call it: the last names of its path, or its folder."""
    names = names_of_path(relative_path)
    if Path(relative_path).stem in _FOLDER_FILES or relative_path.endswith(".go"):
        names.add(posixpath.basename(posixpath.dirname(relative_path)).lower())
    return names


class ProjectImports:
    """Looks an import up among the project's files (node id -> path relative to `root`)."""

    def __init__(self, root: str, path_by_node: dict[str, str], texts: ProjectTexts | None = None):
        self.root = os.path.abspath(root)
        self._texts = texts or ProjectTexts(self.root)
        self.path_by_node = path_by_node
        self._go_modules: list[tuple[str, str]] | None = None
        self._go_packages: dict[str, str] = {}
        self._python: PythonImports | None = None
        self._scripts: ScriptImports | None = None
        self._rust: RustImports | None = None
        self._named: NamedFiles | None = None
        self._reexports: dict[str, list[str]] = {}
        self._behind: dict[str, set[str]] = {}
        self._included: tuple[str, set[str]] = ("", set())
        self._by_name: dict[str, list[str]] | None = None
        self._file_names: FileNames | None = None
        self._nodes: dict[str, str] | None = None
        self._go_folders: dict[str, dict[str, str]] | None = None
        self._nuxt: dict[str, dict[str, str]] | None = None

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
            package = self.go_package(reference, importer)
            return [package] if package else [], True
        if importer.endswith(".rs"):
            if self._rust is None:
                self._rust = RustImports(self.root, self._node_by_path())
            target, certain = self._rust.resolve(reference, importer)
            return [target] if target else [], certain
        return self._named_files().find_all(reference, importer)

    def shared_name(self, reference: str, importer: str) -> str | None:
        """The file that declares the first name of `reference` for the whole project, as Godot's `class_name` does."""
        return self._named_files().shared(reference, importer)

    def file_of_type(self, name: str, importer: str, imports: dict[str, list[str]]) -> str | None:
        """The file that declares the base type `name` of `importer`, whatever the file is called."""
        if importer.endswith(".dart"):
            seen = {file for files in imports.values() for file in files}
            seen.update(*[self._behind_of(file) for file in seen])
            return self._named_files().type_among(name.rpartition(".")[2], importer, seen, "." not in name)
        if language_family(importer) == "C":
            parts = name.split("::")
            files = self._includes_of(importer, imports)
            named = (self._named_files().type_among(part, importer, files, len(parts) == 1) for part in reversed(parts))
            found = next(filter(None, named), None) if parts[0] != "std" else None
            if found or len(parts) > 1 or not self._is_objective_c(importer):
                return found
            # A prefix header, that is before every file, brings the others, and a class has one declaration in a whole program.
        return self._named_files().file_of_type(name, importer, imports)

    def _is_objective_c(self, path: str) -> bool:
        """Also a .h of it."""
        try:
            return "@interface" in self._texts.read(path)
        except OSError:
            return False

    def file_of_call(self, name: str, importer: str, imports: dict[str, list[str]]) -> str | None:
        """The file with the type `Cart` of `Cart(1)` or `Cart.of(1)`, or in C with the body of the function."""
        if language_family(importer) != "C":
            return self._named_files().file_of_call(name, importer, imports)
        owner, qualified, name = name.rpartition("::")
        head = name.partition(".")[0]
        included = self._includes_of(importer, imports)
        return (self._named_files().type_among(head, importer, included, True) or (self._named_files().c_function(
            name, importer, {self.path_by_node[node] for node in included}, owner if qualified else None) if head == name else None))

    def _includes_of(self, importer: str, imports: dict[str, list[str]]) -> set[str]:
        """All that a file of C includes, itself or through others. Its base types are asked for one after another."""
        if self._included[0] != importer:
            seen = {file for files in imports.values() for file in files}
            waiting = list(seen)
            while waiting:
                found = [node for node in self._reexports_of(waiting.pop()) if node not in seen]
                seen.update(found)
                waiting.extend(found)
            self._included = (importer, seen)
        return self._included[1]

    def _named_files(self) -> NamedFiles:
        if self._named is None:
            self._named = NamedFiles(self.root, self._node_by_path(), self._texts)
        return self._named

    def file_declaring(self, reference: str, importer: str, on_a_page: bool = False) -> str | None:
        """The file called as the first name of `reference` that declares it, where it is seen without an import: in the
        package of a file of Go, among what Nuxt adds, and in the whole project for the scripts `on_a_page` and for the languages
        that do not import by name."""
        if self._file_names is None:
            self._file_names = FileNames(self._texts, self.path_by_node.values())
        language = get_metric_language(importer)
        head = reference.partition(".")[0].lower()
        among = None
        if language == "Go":
            neighbour = self._go_neighbours(posixpath.dirname(importer)).get(head)
            among = [neighbour] if neighbour else []
        elif language in _SCRIPTS and not on_a_page:
            added = self._nuxt_files(importer).get(head)
            among = [added] if added else []
        files = self._file_names.files_with(reference, importer, among)
        return self._node_by_path()[nearest(files, importer)] if files else None

    def passed_on(self, imported: list[str], importer: str, names: list[str], declared: str = "") -> str | None:
        """The file with one of `names` that an imported one exports again: `import { Cart } from './shop'` takes it
        from the cart.ts that shop/index.ts names in `export * from './cart'`. With `declared`, only one that has it."""
        if self._by_name is None:
            self._by_name = defaultdict(list)
            # server/server.ts goes before server/index.ts, which has the name of its folder.
            for node, path in sorted(self.path_by_node.items(), key=lambda item: (Path(item[1]).stem in _FOLDER_FILES, item[1])):
                for name in (*names_of_file(path), f"{spelled_together(path)}{SPELLED_TOGETHER}"):
                    self._by_name[name].append(node)
        return next((node for name in names for node in self._by_name.get(name, ()) if node != importer
                     and any(node in self._behind_of(file) for file in imported) and (not declared or self._declares(node, declared))), None)

    def _declares(self, node: str, name: str) -> bool:
        """Whether a file of Dart has the type of `Cart(1)` or `cart.add(1)`, or the function `cart`. An import of a whole
        library says nothing of its names: `editor.pressKey(` is not of an editor.dart that only exports others."""
        path = self.path_by_node[node]
        type_name = name[0].upper() + name[1:]
        if path in self._named_files().files_with_type(type_name, path):
            return True
        try:
            return bool(re.search(rf"(?m)^[A-Za-z][^\n]*\b(?:{name}|{type_name})\b(?:<[^\n(]*>)?[ \t]*[(=;]", self._texts.read(path)))
        except OSError:
            return False

    def _behind_of(self, file: str) -> set[str]:
        """All that `file` exports again, itself or through others."""
        if file not in self._behind:
            seen: set[str] = set()
            waiting = [file]
            while waiting:
                found = [node for node in self._reexports_of(waiting.pop()) if node not in seen]
                seen.update(found)
                waiting.extend(found)
            self._behind[file] = seen
        return self._behind[file]

    def _reexports_of(self, node: str) -> list[str]:
        if node not in self._reexports:
            path = self.path_by_node.get(node, "")
            references: list[str] = []
            of_c = bool(path) and language_family(path) == "C"
            if of_c or path.endswith((*SCRIPT_SUFFIXES, ".dart", "/__init__.py")):
                try:
                    text = self._texts.read(path)
                except OSError:
                    text = ""
                if of_c:
                    references = _C_INCLUDE.findall(text)
                elif path.endswith(".py"):
                    references = [reference for reference, _offset in python_imports(text)]
                else:
                    references = (_DART_EXPORT if path.endswith(".dart") else SCRIPT_REEXPORT).findall(text)
            self._reexports[node] = [found for reference in references for found in self.files_of(reference, path)[0]]
        return self._reexports[node]

    def _go_neighbours(self, folder: str) -> dict[str, str]:
        if self._go_folders is None:
            self._go_folders = {}
            for path in sorted(self.path_by_node.values()):
                if path.endswith(".go"):
                    own, name = posixpath.split(path)
                    self._go_folders.setdefault(own, {}).setdefault(name[:-3].lower(), path)
        return self._go_folders.get(folder, {})

    def _nuxt_files(self, importer: str) -> dict[str, str]:
        if self._nuxt is None:
            configs = [_NUXT_CONFIG.match(path) for path in self.path_by_node.values()]
            self._nuxt = {match.group(1) or "": {} for match in configs if match}
            for path in sorted(self.path_by_node.values()) if self._nuxt else ():
                match = _NUXT_AUTOMATIC.match(path)
                if match and (match.group(1) or "") in self._nuxt:
                    self._nuxt[match.group(1) or ""].setdefault(Path(path).stem.lower(), path)
        folder = posixpath.dirname(importer) if self._nuxt else ""
        while folder and folder not in self._nuxt:
            folder = posixpath.dirname(folder)
        return self._nuxt.get(folder, {})

    def _node_by_path(self) -> dict[str, str]:
        if self._nodes is None:
            self._nodes = {path: node for node, path in self.path_by_node.items()}
        return self._nodes

    def go_modules(self) -> list[tuple[str, str]]:
        """(module path, its folder relative to `root`), the longest module path first. Read once."""
        if self._go_modules is None:
            self._go_modules = self._read_go_modules()
            self._go_packages = self._choose_package_files()
        return self._go_modules

    def go_package(self, import_path: str, importer: str) -> str | None:
        """The file of the project's package `import_path` names; None for a package from outside. Two examples may have
        a module of one name, and each one sees its own."""
        found = [(name, folder) for name, folder in self.go_modules() if import_path == name or import_path.startswith(name + "/")]
        if not found:
            return None
        name, folder = next((module for module in found if module[0] == found[0][0] and importer.startswith(f"{module[1]}/")), found[0])
        return self._go_packages.get(posixpath.join(folder, import_path[len(name) + 1:]).rstrip("/"))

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
        return sorted(found, key=lambda item: (-len(item[0]), item))     # two examples may have one name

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
        modules = {folder: go_package_name(name) for name, folder in self._go_modules or ()}
        packages: dict[str, tuple[bool, str, str]] = {}
        for node_id, relative in self.path_by_node.items():
            if relative.endswith(".go") and not relative.endswith("_test.go"):
                folder, name = posixpath.split(relative)
                package = modules.get(folder, posixpath.basename(folder))
                candidate = (name != f"{package}.go", name, node_id)
                packages[folder] = min(packages.get(folder, candidate), candidate)
        return {folder: chosen[2] for folder, chosen in packages.items()}


def _module_name(folder: str) -> str:
    try:
        with open(os.path.join(folder, "go.mod"), encoding="utf-8", errors="ignore") as file:
            match = _GO_MODULE.search(file.read(65_536))
    except OSError:
        return ""
    return match.group(1) if match else ""
