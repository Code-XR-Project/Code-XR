"""Which project file an import of JavaScript, TypeScript or Vue names.

A relative path is looked up as the TypeScript compiler does (`./cart` is cart.ts or cart/index.ts, and
`./cart.js` may be cart.ts). Any other name is a package from outside unless the project says it is its own:
the `paths` and `baseUrl` of a tsconfig.json, the name in a package.json of the project, or a path from a
source folder such as `@/lib/cart`. `import x from '@acme/common'` is never some file called common.ts.
"""

from __future__ import annotations

import json
import os
import posixpath
import re
from typing import Iterator

SCRIPT_SUFFIXES = (".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue")
# `export * from './cart'`, every index.ts.
SCRIPT_REEXPORT = re.compile(
    r'(?m)^[ \t]*export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^{}]*\})\s*from\s*[\'"]([^\'"\n]+)[\'"]')
# Not indented, as in a library that is also for a page: `if (typeof module !== 'undefined') module.exports = Cart`.
SCRIPT_EXPORT = re.compile(r'(?m)^(?:export\b[ \t]*(?=[{*\w])|module\.exports\b|exports\.\w)')
# What a line of an unfinished import may not go on to: the next import. Without it, each of thousands of them
# reads the rest of the file. `import as x` is a name inside braces.
NOT_THE_NEXT_IMPORT = r'\n(?![ \t]*import\b(?!\s+as\b))'
# The names that a script takes from others: `import a, { b as c } from`, `const { d } = require(`.
_TAKEN = re.compile(r'(?m)^[ \t]*import\s+(?:type\s+)?([\w$*{](?:[^\'"`;()=\n]|' + NOT_THE_NEXT_IMPORT + r')*?)\bfrom\s*[\'"]([^\'"\s]+)'
                    r'|\b(?:const|let|var)\s+([\w$]+|\{[^{}=()]*\})\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*[\'"]([^\'"\s]+)')
_TAKEN_NAME = re.compile(r'(?:[\w$*]+\s*(?:\bas\s|:)\s*)?([\w$]+)')
# `define(["jquery", "./cart"], function ($, cart) {` of RequireJS. With a name before, it is a piece of a file put together.
_AMD = re.compile(r'(?m)(?:^|[\s;.({])define\s*\(\s*\[([^\[\]]*)\]\s*,')
_AMD_NAME = re.compile(r'[\'"]([^\'"\s!]+)[\'"]')
_COMPILED_FROM = {
    ".js": (".ts", ".tsx", ".d.ts"), ".jsx": (".tsx",), ".mjs": (".mts", ".d.mts"), ".cjs": (".cts", ".d.cts"),
}
_NODE_MODULES = {
    "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "crypto", "dns", "events", "fs", "http",
    "http2", "https", "inspector", "module", "net", "os", "path", "perf_hooks", "process", "querystring", "readline",
    "repl", "stream", "string_decoder", "sys", "test", "timers", "tls", "tty", "url", "util", "v8", "vm",
    "worker_threads", "zlib",
}
_JSON_NOISE = re.compile(r'"(?:[^"\\\n]|\\.)*"|//[^\n]*|/\*.*?\*/', re.S)
_TRAILING_COMMA = re.compile(r'"(?:[^"\\\n]|\\.)*"|,(?=\s*[}\]])')
_CONFIG_NAMES = ("tsconfig.json", "jsconfig.json")
_SOURCE_FOLDERS = ("src", "app")
_MAX_FOLDERS_ABOVE = 8     # the analysed one


def names_taken(text: str) -> list[tuple[str, list[str]]]:
    """(module, the names that the script gives to what it takes from it) of each import."""
    return [(match.group(2) or match.group(4),
             [name for name in _TAKEN_NAME.findall(match.group(1) or match.group(3)) if name != "type"])
            for match in _TAKEN.finditer(text)]


def amd_imports(text: str) -> Iterator[tuple[str, int]]:
    """(module, offset) of what a script asks RequireJS for."""
    for found in _AMD.finditer(text):
        for name in _AMD_NAME.finditer(found.group(1)):
            if name.group(1) not in ("exports", "require", "module"):
                yield name.group(1), found.start(1) + name.start(1)


def _keep_strings(found: re.Match) -> str:
    return found.group() if found.group()[0] == '"' else ""


def _read_json(path: str) -> dict:
    """A JSON file with comments and trailing commas, as tsconfig.json allows; {} when it cannot be read."""
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as file:
            value = json.loads(_TRAILING_COMMA.sub(_keep_strings, _JSON_NOISE.sub(_keep_strings, file.read(1_000_000))))
    except (OSError, ValueError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


def _strings(value: object) -> list[str]:
    """Every string inside `value`, in order: the files an `exports` entry may lead to."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        value = list(value.values())
    return [text for item in value for text in _strings(item)] if isinstance(value, list) else []


class ScriptImports:
    """Looks an import up among the project's files (path relative to `root` -> node id)."""

    def __init__(self, root: str, node_by_path: dict[str, str]):
        self._root = os.path.abspath(root).replace("\\", "/").rstrip("/")
        self._nodes = {path: node for path, node in node_by_path.items() if path.endswith(SCRIPT_SUFFIXES)}
        self._any_case: dict[str, str] = {}
        for path in sorted(self._nodes):
            self._any_case.setdefault(path.lower(), self._nodes[path])
        self._aliases: dict[str, list[tuple[str, list[str]]]] = {}
        self._configs: dict[tuple[str, bool], list[tuple[str, list[str]]]] = {}
        self._subpaths: dict[str, list[tuple[str, list[str]]]] = {}
        self._packages: dict[str, tuple[str, dict] | None] | None = None
        self._endings: dict[str, str | None] | None = None
        self._words: set[str] | None = None

    def resolve(self, reference: str, importer: str) -> tuple[str | None, bool]:
        """(the file, whether that is certain); no file for a package from outside."""
        name = reference.split("?", 1)[0].replace("\\", "/")
        folder = posixpath.dirname(importer)
        if name.startswith(("./", "../")) or name in (".", ".."):
            return self._file(f"{self._root}/{folder}/{name}"), True
        found = self._aliased(self._aliases_for(folder), name) or self._own_package(name)
        if found or name.startswith("node:") or name.split("/", 1)[0] in _NODE_MODULES:
            return found, True
        if name.startswith("#"):
            return self._subpath_import(name, folder), True
        # `@/cart`, `~/cart`, `$lib/cart` and `@components/cart` are set in Vite, webpack, Nuxt or SvelteKit, not in a
        # file read here. The last one looks like a package, so nothing but a folder of the sources is tried for it.
        path = re.sub(r"^(?:[@~]|~~)?/|^[@$]", "", name)
        if path == name and "/" not in path:
            return None, True
        scoped = name.startswith("@") and not name.startswith("@/")
        found = self._from_sources(path, folder, only_sources=scoped)
        return found if found or scoped or "/" not in path else self._by_ending(path), False

    def _from_sources(self, path: str, folder: str, only_sources: bool) -> str | None:
        """`path` from the source folder of the application that the importer is in, else from any folder above it."""
        if self._words is None:
            self._words = {word for file in self._any_case for word in re.split(r"[/.]", file)}
        if re.split(r"[/.]", path, maxsplit=1)[0].lower() not in self._words:
            return None     # most packages from outside end here
        above = [folder]
        while above[-1]:
            above.append(posixpath.dirname(above[-1]))
        sources = [posixpath.join(here, name) for here in above for name in _SOURCE_FOLDERS]
        return next((found for here in [*sources, "", *([] if only_sources else above)]
                     for found in [self._file(f"{self._root}/{posixpath.join(here, path)}")] if found), None)

    def _subpath_import(self, name: str, folder: str) -> str | None:
        """`#lib/cart`, from the `imports` of the nearest package.json that has them."""
        if folder not in self._subpaths:
            imports = _read_json(posixpath.join(self._root, folder, "package.json")).get("imports")
            self._subpaths[folder] = [
                (pattern, [posixpath.join(self._root, folder, target) for target in _strings(targets)])
                for pattern, targets in imports.items()] if isinstance(imports, dict) else []
        found = self._aliased(self._subpaths[folder], name)
        return found or (self._subpath_import(name, posixpath.dirname(folder)) if folder else None)

    def _aliased(self, aliases: list[tuple[str, list[str]]], name: str) -> str | None:
        for pattern, targets in aliases:
            middle = self._middle(pattern, name)
            for target in targets if middle is not None else ():
                found = self._file(target.replace("*", middle, 1))
                if found:
                    return found
        return None

    def _file(self, path: str) -> str | None:
        """The file a path without its suffix, or with the one of its compiled form, stands for."""
        path = posixpath.normpath(path)
        if path == self._root:
            path = ""
        elif path.startswith(self._root + "/"):
            path = path[len(self._root) + 1:]
        else:
            return None
        stem, suffix = posixpath.splitext(path)
        candidates = [path, *(stem + source for source in _COMPILED_FROM.get(suffix, ()))] if path else []
        candidates += [path + suffix for suffix in SCRIPT_SUFFIXES] if path else []
        candidates += [posixpath.join(path, "index" + suffix) for suffix in SCRIPT_SUFFIXES]
        return next((self._nodes[candidate] for candidate in candidates if candidate in self._nodes), None) or next(
            (self._any_case[candidate.lower()] for candidate in candidates if candidate.lower() in self._any_case), None)

    @staticmethod
    def _middle(pattern: str, name: str) -> str | None:
        """What the `*` of `pattern` stands for in `name`; None when it does not match."""
        start, star, end = pattern.partition("*")
        if not star:
            return "" if name == pattern else None
        matches = name.startswith(start) and name.endswith(end) and len(name) >= len(start) + len(end)
        return name[len(start):len(name) - len(end)] if matches else None

    # The aliases of a tsconfig.json

    def _aliases_for(self, folder: str) -> list[tuple[str, list[str]]]:
        """(pattern, absolute targets) of the nearest tsconfig.json with aliases, the most specific pattern first."""
        if folder not in self._aliases:
            here = f"{self._root}/{folder}" if folder else self._root
            found = next((found for name in _CONFIG_NAMES
                          for found in [self._read_aliases(f"{here}/{name}")] if found), [])
            if not found:
                found = self._aliases_for(posixpath.dirname(folder)) if folder else self._aliases_above()
            self._aliases[folder] = found
        return self._aliases[folder]

    def _aliases_above(self) -> list[tuple[str, list[str]]]:
        """Those of the project the analysed folder is a part of: `src` has its tsconfig.json beside it."""
        folder = self._root
        for _level in range(_MAX_FOLDERS_ABOVE):
            if os.path.exists(f"{folder}/.git") or posixpath.dirname(folder) == folder:
                break
            folder = posixpath.dirname(folder)
            for name in _CONFIG_NAMES:
                found = self._read_aliases(f"{folder}/{name}")
                if found:
                    return found
        return []

    def _read_aliases(self, path: str, extended: bool = False) -> list[tuple[str, list[str]]]:
        """Those of one file, or of the ones it extends. All the packages of a repository may extend the same."""
        if (path, extended) not in self._configs:
            self._configs[path, extended] = []     # one that extends itself has no more to give
            self._configs[path, extended] = self._aliases_in(path, extended)
        return self._configs[path, extended]

    def _aliases_in(self, path: str, extended: bool) -> list[tuple[str, list[str]]]:
        config = _read_json(path) if os.path.isfile(path) else {}
        folder = posixpath.dirname(path)
        options = config.get("compilerOptions")
        options = options if isinstance(options, dict) else {}
        base = options.get("baseUrl")
        base_folder = posixpath.join(folder, base) if isinstance(base, str) else folder
        aliases: list[tuple[str, list[str]]] = []
        paths = options.get("paths")
        for pattern, targets in paths.items() if isinstance(paths, dict) else ():
            aliases.append((pattern, [posixpath.join(base_folder, target) for target in _strings(targets)]))
        aliases.sort(key=lambda alias: ("*" in alias[0], -len(alias[0].partition("*")[0])))
        if isinstance(base, str):
            aliases.append(("*", [posixpath.join(base_folder, "*")]))
        if not isinstance(paths, dict):
            others = _strings(config.get("extends"))
            # A tsconfig.json with no files of its own only lists the ones that have them (Vite's tsconfig.app.json).
            # The references of any other are separate projects, and following theirs too never ends in a monorepo.
            if not extended and config.get("files") == [] and not config.get("include"):
                references = config.get("references")
                others += [str(item.get("path", "")) for item in (references if isinstance(references, list) else [])
                           if isinstance(item, dict)]
            for other in others:
                if other.startswith("."):
                    target = posixpath.normpath(posixpath.join(folder, other))
                    if not target.endswith(".json"):
                        target = f"{target}/tsconfig.json" if os.path.isdir(target) else f"{target}.json"
                    aliases.extend(self._read_aliases(target, extended=True))
        return aliases

    # The packages of the project itself

    def _own_package(self, name: str) -> str | None:
        """The file a package of the same repository gives for `name`."""
        if self._packages is None:
            self._packages = self._read_packages()
        parts = name.split("/")
        length = 2 if name.startswith("@") else 1
        package = self._packages.get("/".join(parts[:length]))
        if not package:
            return None
        folder, manifest = package
        inside = "/".join(parts[length:])
        exports = manifest.get("exports")
        entries = []
        if isinstance(exports, dict) and any(key.startswith(".") for key in exports):
            entries = _strings(exports.get(f"./{inside}" if inside else "."))
        elif not inside:
            entries = _strings(exports)
        if inside:
            entries += [inside, f"src/{inside}"]
        else:
            entries += [value for key in ("source", "module", "main", "types") for value in _strings(manifest.get(key))]
            entries += ["src/index", "index", "lib/index"]
        return next((found for entry in entries for found in [self._file(f"{self._root}/{folder}/{entry}")] if found), None)

    def _read_packages(self) -> dict[str, tuple[str, dict] | None]:
        """Package name -> (its folder, its package.json); None when two folders have the name."""
        folders = {""}
        for path in self._nodes:
            folder = posixpath.dirname(path)
            while folder not in folders:
                folders.add(folder)
                folder = posixpath.dirname(folder)
        packages: dict[str, tuple[str, dict] | None] = {}
        for folder in sorted(folders):
            path = f"{self._root}/{folder}/package.json"
            manifest = _read_json(path) if os.path.isfile(path) else {}
            name = manifest.get("name")
            if isinstance(name, str) and name:
                packages[name] = None if name in packages else (folder, manifest)
        return packages

    def _by_ending(self, path: str) -> str | None:
        """The only file whose path ends as `path`, of two names or more."""
        if self._endings is None:
            self._endings = {}
            for file, node in self._nodes.items():
                stem = file[:-len(next(suffix for suffix in (".d.ts", *SCRIPT_SUFFIXES) if file.endswith(suffix)))]
                parts = stem.split("/")
                if parts[-1] == "index":
                    parts.pop()
                for start in range(max(len(parts) - 1, 0)):
                    ending = "/".join(parts[start:])
                    self._endings[ending] = node if self._endings.get(ending, node) == node else None
        return self._endings.get(path) or self._endings.get(posixpath.splitext(path)[0])
