"""Which project file an include or an import names in the languages without a module resolver of their own here.

`#include "sds.h"` is the file called so, never the sds.c beside it; `import okio.Buffer` is a path or the end of
one, never a file that has only the first or the last word; and a file is only ever reached from its own language
(C, C++ and Objective-C count as one, and Java, Kotlin and Scala too). Where several files have the name, the
nearest to the importer is taken; an end of a dotted path that several share is not guessed.
"""

from __future__ import annotations

import os
import posixpath
import re
from collections import defaultdict

from c_functions import CFunctions
from declared_names import DeclaredNames
from metric_language_contract import EXTENSION_LANGUAGE_MAP, get_metric_language
from project_texts import ProjectTexts
from ruby_constants import RubyConstants
from shared_names import SharedNames

_FAMILIES = {"C": "C", "C++": "C", "Objective-C": "C", "Java": "JVM", "Kotlin": "JVM", "Scala": "JVM",
             "JavaScript": "script", "TypeScript": "script", "Vue": "script"}
_SEPARATOR = re.compile(r'[./\\]+|::')
# `namespace Acme\Shop;` or `package com.acme.shop`: what the files of a folder are called, whatever the folder is.
_NAMESPACE = re.compile(r'(?m)^[ \t]*(?:<\?php[ \t]+)?(?:package|namespace)[ \t]+([\w.\\]+)')
_PUBSPEC_NAME = re.compile(r'(?m)^name:\s*["\']?(\w+)')
_RUBY_FOLDERS = ("lib", "", "test", "spec", "app")
# Headers of the C library: the project's own time.h is only the one beside the file or given with its folder.
_C_LIBRARY = {f"{name}.h" for name in (
    "assert ctype errno fcntl fenv float inttypes limits locale math pthread setjmp signal stdarg stdbool stddef "
    "stdint stdio stdlib string strings time unistd wchar").split()}


# `List {` is of SwiftUI also in a file that sees the `struct List` that another module of the project has: only a call that
# the module of the file itself can answer is not.
_OF_SWIFTUI = set(
    "Alert Animation Button Canvas Capsule Chart Circle Color Divider Font Form Gauge Grid Group Image Label Link List Map Menu Path Picker "
    "Rectangle Section Slider Spacer Stepper Tab Table Text Toggle View".split())
_SWIFT_MODULE = re.compile(r"(?:^|/)(?:Sources|Tests)/[^/]+/")


def _swift_module(path: str) -> str:
    """`Packages/Models/Sources/Models/` of a file there; '' out of a package."""
    found = _SWIFT_MODULE.search(path)
    return path[:found.end()] if found else ""


def language_family(file_path: str) -> str:
    language = get_metric_language(file_path)
    return _FAMILIES.get(language, language)


def is_file_name(reference: str, importer: str) -> bool:
    """Whether `reference` ends as the source files of the importer's language do: `lib/sds.h`, but not Java's `a.R`."""
    extension = posixpath.splitext(reference)[1].lower()
    return extension in EXTENSION_LANGUAGE_MAP and language_family(reference) == language_family(importer)


def _is_called(path: str, name: str) -> bool:
    """Whether CartItem is the type of cart_item.rb, cart-item.h or CartItem.cpp."""
    return re.sub(r"[_-]", "", posixpath.splitext(posixpath.basename(path))[0]).lower() == name.lower()


def nearest(paths: list[str], importer: str, name: str = "") -> str:
    """The one with most folders in common with the importer, then the one called `name`, the least deep, and by name:
    of a C# class in several files, Cart.cs and not Cart.Async.cs nor Cart.Designer.cs."""
    own = importer.split("/")[:-1]

    def distance(path: str) -> tuple[int, bool, int, str]:
        shared = 0
        for mine, other in zip(own, path.split("/")[:-1]):
            if mine != other:
                break
            shared += 1
        return -shared, posixpath.splitext(posixpath.basename(path))[0] != name, path.count("/"), path

    return min(paths, key=distance)


class NamedFiles:
    def __init__(self, root: str, node_by_path: dict[str, str], texts: ProjectTexts):
        self._root = root
        self._texts = texts
        self._node_by_path = node_by_path
        self._by_lower_path: dict[str, str] = {}
        self._extensions: dict[str, list[str]] = defaultdict(list)     # family -> those of its languages
        for extension in EXTENSION_LANGUAGE_MAP:
            self._extensions[language_family(f"a{extension}")].append(extension)
        self._by_name: dict[str, list[str]] = defaultdict(list)
        self._by_stem: dict[tuple[str, str], list[str]] = defaultdict(list)
        for path in sorted(node_by_path):
            lowered = path.lower()
            name = posixpath.basename(lowered)
            self._by_lower_path.setdefault(lowered, path)
            self._by_name[name].append(path)
            self._by_stem[(language_family(path), posixpath.basename(self._module_path(path)))].append(path)
        self._dart_packages: dict[str, str] | None = None
        self._namespaces: dict[str, str] = {}
        self._declared: DeclaredNames | None = None
        self._called: dict[tuple[str, str], str | None] = {}
        self._packages: tuple[str, list[str]] = ("", [])
        self._c_functions: CFunctions | None = None
        self._ruby_constants: RubyConstants | None = None
        self._shared = SharedNames(texts, sorted(node_by_path))

    def find_all(self, reference: str, importer: str) -> tuple[list[str], bool]:
        """(node ids, whether that is certain) of the files `reference` names; none for one from outside. The importer
        itself stands for a package of the project of which nothing is seen in use: it is not from outside."""
        if DeclaredNames.family(importer):
            reference = self._read_declared().whole_name(reference.strip(), importer)
            paths, certain = self._declarations(reference.strip(), importer)
            if paths:
                return [self._node_by_path[path] for path in paths], certain
            if re.fullmatch(r"\w+\.[_*]?", reference.strip()):
                return [], True     # `import java.{util => ju}` of Scala is a package from outside, not a Java.scala
        shared = self.shared(reference, importer)
        if shared:
            return [shared], True
        if get_metric_language(importer) == "PHP" and re.fullmatch(r"\w+", reference):
            # `use Exception;` is PHP's own, not the Exception.php of some folder; and a class says `use Loggable;`.
            paths = self._php_type(reference, importer) or self._php_type(f"\\{reference}", importer)
            return ([self._node_by_path[nearest(paths, importer)]] if paths else []), True
        node, certain = self.find(reference, importer)
        return [node] if node else [], certain

    def shared(self, reference: str, importer: str) -> str | None:
        """The node id of the file that declares `reference` for the whole project; in Godot, its first name."""
        name = reference.strip()
        paths = self._shared.declared_in(name.split(".", 1)[0] if get_metric_language(importer) == "GDScript" else name, importer)
        return self._node_by_path[importer if importer in paths else nearest(paths, importer)] if paths else None

    def file_of_type(self, name: str, importer: str, imports: dict[str, list[str]], functions: bool = False) -> str | None:
        """The node id of the file that declares the base type `name`, as `importer` writes it. `imports` are its own ones,
        with the files that they reach."""
        language = get_metric_language(importer)
        if DeclaredNames.family(importer):
            if self._packages[0] != importer:
                self._packages = (importer, [
                    re.sub(r"\._?$", "", self._read_declared().whole_name(reference, importer)) for reference in imports])
            paths = self._read_declared().type_called(name, importer, self._packages[1], functions)
        elif language == "PHP":
            paths = self._php_type(name, importer)
        else:
            paths = self._shared.types_called(name.split(".", 1)[0], importer)
        if importer in paths:
            return self._node_by_path[importer]
        if language == "Swift" and functions and name.split(".", 1)[0] in _OF_SWIFTUI:
            paths = [path for path in paths if _swift_module(path) == _swift_module(importer)]
        last = re.split(r"[.:\\]", name)[-1]
        if language == "C#" and len(paths) > 1 and self._read_declared().is_partial(nearest(paths, importer, last), last):
            # One class in several files, and not one of each project: it is of the Policy.cs above a CacheSyntax.cs beside.
            paths = [path for path in paths if _is_called(path, last)] or paths
        return self._node_by_path[nearest(paths, importer, last)] if paths else None

    def file_of_call(self, name: str, importer: str, imports: dict[str, list[str]]) -> str | None:
        """The node id of the file that declares the type that a call begins with, `Cart(1)`, `Cart.of(1)` or `Cart::of(1)` of
        PHP, or in Kotlin and Swift the function."""
        language = get_metric_language(importer)
        head = name.partition("::" if language == "PHP" else ".")[0]
        if language == "Ruby" and head == name:
            return None     # `Integer(1)` is a method, and `an URL (short)` a text
        if not (head[0].isupper() or head[0] == "\\" or language == "Ruby"):
            return self._function_called(name, importer, imports) if head == name else None
        if (importer, name) not in self._called:
            if self._called and next(iter(self._called))[0] != importer:
                self._called.clear()     # of the last importer
            if language == "Ruby":
                if self._ruby_constants is None:
                    self._ruby_constants = RubyConstants(self._texts, [
                        path for path in sorted(self._node_by_path) if get_metric_language(path) == "Ruby"])
                paths = [path for path in self._ruby_constants.files_of(head, importer, name.split(".")[1]) if path != importer]
                self._called[importer, name] = self._node_by_path[nearest(paths, importer)] if paths else None
            else:
                first, *rest = head.split("\\", 1)
                whole = next((reference for reference in imports if first and reference.endswith(f"\\{first}")), None)
                head = "\\".join(["", whole, *rest]) if whole else head
                self._called[importer, name] = self.file_of_type(head, importer, imports, functions=head == name)
        return self._called[importer, name]

    def files_with_type(self, name: str, importer: str) -> list[str]:
        return self._shared.types_called(name, importer)

    def c_function(self, name: str, importer: str, included: set[str], owner: str | None = None) -> str | None:
        """The node id of the file with the body of the function `name`, which one of the files `included` declares. The
        `Global::get(` of C++ is a method, and not a function `get`, unless Global is a namespace of that file."""
        if self._c_functions is None:
            self._c_functions = CFunctions(self._texts, [path for path in sorted(self._node_by_path) if language_family(path) == "C"])
        paths = self._c_functions.files_of(name, importer, included)
        if owner is not None and (not owner or owner[0].isupper() or self._shared.types_called(owner, importer)):
            inside = [path for path in paths if self._c_functions.has_namespace(path, owner)]
            if paths and owner and not inside:
                return self.type_among(owner, importer, {self._node_by_path[path] for path in included}, True)
            paths = inside
        return self._node_by_path[nearest(paths, importer, name)] if paths else None

    def _function_called(self, name: str, importer: str, imports: dict[str, list[str]]) -> str | None:
        """The node id of the file with the function `name` that no type holds: in Swift every file sees it."""
        language = get_metric_language(importer)
        if language == "Kotlin" and not self._read_declared().has_function(importer, name):
            return self.file_of_type(name, importer, imports, functions=True)
        paths = self._shared.functions_called(name, importer) if language == "Swift" else []
        return self._node_by_path[nearest(paths, importer)] if paths else None

    def type_among(self, name: str, importer: str, files: set[str], own: bool) -> str | None:
        """The node id of the one of `files`, or with `own` of `importer` itself, that declares the type `name`:
        `Iterator` is of iterator.h before skiplist.h, which has one inside of another type."""
        paths = self._shared.types_called(name, importer)
        if own and importer in paths:
            return self._node_by_path[importer]
        paths = [path for path in paths if self._node_by_path[path] in files]
        called_so = [path for path in paths if _is_called(path, name)]
        paths = called_so or paths
        return self._node_by_path[nearest(paths, importer)] if paths else None

    def _php_type(self, name: str, importer: str) -> list[str]:
        """`Cart` and `Items\\Cart` are of the namespace of `importer`, and `\\Shop\\Cart` is the whole name."""
        space, _, last = name.replace("\\", "/").rpartition("/")
        space = space.lower()
        wanted = space.lstrip("/") if name.startswith("\\") else "/".join(filter(None, [self._namespace(importer), space]))
        return [path for path in self._shared.types_called(last, importer) if self._namespace(path) == wanted]

    def _read_declared(self) -> DeclaredNames:
        if self._declared is None:
            self._declared = DeclaredNames(self._texts, list(self._node_by_path))
        return self._declared

    def _declarations(self, reference: str, importer: str) -> tuple[list[str], bool]:
        declared = self._read_declared()
        package = re.sub(r"\._?$", "", reference)
        if package != reference or DeclaredNames.family(importer) == "C#":
            used = declared.used_of_package(package, importer)
            if used is not None:
                return sorted({nearest(paths, importer, name) for name, paths in used.items()}) or [importer], False
        if package != reference:
            return [], True
        named = declared.named(reference, importer)
        return ([nearest(named, importer, reference.rpartition(".")[2])] if named else []), True

    def find(self, reference: str, importer: str) -> tuple[str | None, bool]:
        """(node id, whether that is certain) of the file `reference` names; None for one from outside."""
        value = reference.strip().replace("\\", "/")
        if value.startswith("package:"):
            path, certain = self._dart_package(value[len("package:"):]), True
        elif is_file_name(value, importer):
            path, certain = self._file(value, importer)
        elif language_family(importer) == "C":
            path, certain = None, True     # `#include <vector>`
        elif language_family(importer) == "Ruby":
            path, certain = self._ruby(value, importer)
        elif value.startswith(("./", "../")):
            path, certain = self._beside(value, importer), True
        else:
            path, certain = self._module(value, importer)
        return self._node_by_path.get(path) if path else None, certain

    @staticmethod
    def _module_path(path: str) -> str:
        """`path` in lower case and without its extension; in Lua `shop/init.lua` is the module `shop`."""
        lowered = path.lower()
        return lowered[:-len("/init.lua")] if lowered.endswith("/init.lua") else posixpath.splitext(lowered)[0]

    def _at(self, path: str, importer: str) -> str | None:
        """The file at `path`, as it is or without the extension its language has."""
        path = posixpath.normpath(path)
        if path in self._node_by_path:
            return path
        lowered = path.lower()
        for candidate in (lowered, *(lowered + extension for extension in self._extensions[language_family(importer)])):
            if candidate in self._by_lower_path:
                return self._by_lower_path[candidate]
        return None

    def _beside(self, value: str, importer: str) -> str | None:
        return self._at(posixpath.join(posixpath.dirname(importer), value), importer)

    def _file(self, value: str, importer: str) -> tuple[str | None, bool]:
        """A name with its extension: beside the importer, from the analysed folder, or the end of a path."""
        value = re.sub(r"^\w+:/+", "", value)     # Godot's res://
        value = "/".join(part for part in value.split("/") if not part.startswith("$"))     # `$DIR/lib.sh`
        outside = posixpath.join(posixpath.dirname(importer), value)
        if posixpath.normpath(outside).startswith("../") and os.path.isfile(os.path.join(self._root, outside)):
            return None, True     # it is there, out of the analysed folder
        found = self._beside(value, importer) or self._at(value, importer)
        if found or value.lower() in _C_LIBRARY:
            return found, True
        ending = posixpath.normpath(value).lower()
        while ending.startswith("../"):
            ending = ending[3:]
        same = [path for path in self._by_name.get(posixpath.basename(ending), ())
                if path != importer and ("/" + path.lower()).endswith("/" + ending)]
        return (nearest(same, importer) if same else None), False

    def _module(self, value: str, importer: str) -> tuple[str | None, bool]:
        """`a.b.C`, `a::b` or `a`: a path from the analysed folder, the end of one, or a file called `a`."""
        parts = [part.lower() for part in _SEPARATOR.split(value) if part and part != "*"]
        if not parts:
            return None, True
        found = self._at("/".join(parts), importer)
        if found or len(parts) == 1:
            others = [path for path in self._by_stem.get((language_family(importer), parts[0]), ())
                      if path != importer and self._is_module(path, value, importer)]
            return found or (nearest(others, importer) if others else None), bool(found)
        if get_metric_language(importer) == "Perl":     # `Shop::Core::Types` is Shop/Core/Types.pm in some folder, and nothing of a Core.pm
            same = [path for path in self._by_stem.get((language_family(importer), parts[-1]), ())
                    if ("/" + self._module_path(path)).endswith("/" + "/".join(parts))]
            return (nearest(same, importer) if same else None), False
        # The folders need not repeat the namespace: Composer says that `Acme\\Shop` is src/, and Kotlin leaves out the root.
        for length in range(len(parts), max(len(parts) - 2, 1), -1):
            same = [path for path in self._by_stem.get((language_family(importer), parts[length - 1]), ())
                    if self._namespace(path) == "/".join(parts[:length - 1])]
            if same:
                return nearest(same, importer), True
        # `import a.b.C.member` names a member of a.b.C.
        for length in range(len(parts), max(len(parts) - 2, 1), -1):
            ending = "/" + "/".join(parts[:length])
            same = [path for path in self._by_stem.get((language_family(importer), parts[length - 1]), ())
                    if ("/" + self._module_path(path)).endswith(ending)]
            if same:
                return (same[0] if len(same) == 1 else None), False
        return None, True

    def _is_module(self, path: str, name: str, importer: str) -> bool:
        """Whether the file `path`, called `name`, may be all that `import name` says. In Swift that is a whole module, whose
        folder is called so; in Perl the file says `package Config;`, and not Shop::Config; and `library(shop)` of R is
        a package that is installed."""
        language = get_metric_language(importer)
        if language == "Swift":
            return name in path.split("/")[:-1]
        if language == "Perl":
            try:
                return bool(re.search(rf"(?m)^[ \t]*package[ \t]+{re.escape(name)}[ \t]*[;{{]", self._texts.read(path)))
            except OSError:
                return False
        return language != "R"

    def _namespace(self, path: str) -> str:
        """The namespace that a file declares, as a path in lower case; '' when it has none."""
        if path not in self._namespaces:
            try:
                found = _NAMESPACE.search(self._texts.read(path), 0, 65_536)
            except OSError:
                found = None
            self._namespaces[path] = "/".join(part for part in _SEPARATOR.split(found.group(1).lower()) if part) if found else ""
        return self._namespaces[path]

    def _ruby(self, value: str, importer: str) -> tuple[str | None, bool]:
        """`require 'json'` is a gem or the library's, unless a folder of the load path has it."""
        if value.startswith(("./", "../")):
            return self._beside(value, importer), True
        beside = self._beside(value, importer) if "/" in value else None
        folder = posixpath.dirname(importer)
        while not beside:
            for name in _RUBY_FOLDERS:
                # The json.rb of lib/shop is `shop/json`; only a script of the analysed folder may mean the file beside it.
                if name or "/" in value or not folder:
                    beside = beside or self._at(posixpath.join(folder, name, value), importer)
            if not folder:
                break
            folder = posixpath.dirname(folder)
        return (beside, True) if beside or "/" not in value else self._module(value, importer)

    def _dart_package(self, value: str) -> str | None:
        """`package:shop/cart.dart` is lib/cart.dart of the package a pubspec.yaml calls shop."""
        if self._dart_packages is None:
            self._dart_packages = {}
            folders = {""}
            for path in self._node_by_path:
                folder = posixpath.dirname(path)
                while path.endswith(".dart") and folder not in folders:
                    folders.add(folder)
                    folder = posixpath.dirname(folder)
            for folder in sorted(folders):
                try:
                    with open(os.path.join(self._root, folder, "pubspec.yaml"), encoding="utf-8", errors="ignore") as file:
                        name = _PUBSPEC_NAME.search(file.read(65_536))
                except OSError:
                    continue
                if name:
                    self._dart_packages.setdefault(name.group(1), folder)
        package, _, inside = value.partition("/")
        if package not in self._dart_packages:
            return None
        path = posixpath.join(self._dart_packages[package], "lib", inside)
        return path if path in self._node_by_path else None
