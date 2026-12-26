#!/usr/bin/env python3
"""Static dependency extraction for CodeXR directory analyses.

Tree-sitter is used as the structured parser availability layer. Language
adapters deliberately keep lexical fallbacks so every metric language reports
capabilities and warnings instead of failing silently when a grammar cannot be
loaded on a particular platform.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import time
from bisect import bisect_left
from collections import defaultdict
from itertools import accumulate
from pathlib import Path
from typing import Callable, Iterable, Iterator, Sequence, Tuple

TOOLS_DIR = Path(__file__).resolve().parent.parent / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from base_types import base_types, reads_bases
from declared_names import without_comments
from directory_scan_utils import MAX_ANALYZED_FILES, is_analyzable_file_path, scan_directory_files_for_analysis
from import_resolution import SPELLED_TOGETHER, ProjectImports, go_package_name, names_of_file, names_of_path, spelled_together
from metric_language_contract import get_metric_language, get_metric_language_names
from named_files import is_file_name, language_family
from parallel_analysis import map_in_order
from progress_logger import emit_file_limit
from project_texts import ProjectTexts, text_hash
from python_imports import python_code, python_imports
from rust_imports import rust_imports
from script_imports import NOT_THE_NEXT_IMPORT, SCRIPT_EXPORT, SCRIPT_REEXPORT, amd_imports, names_taken
from source_text import read_source_text
from source_text import source_lines as split_lines
from tree_sitter_parsers import LONGEST_PARSED, grammar_for, with_deep_stack
from tree_sitter_parsers import is_available as parser_available

RELATIONS = ("import", "include", "require", "inheritance", "implementation", "call", "contains")
# 4: inheritance targets no longer carry generic constraints, Python `class X: pass`
# bodies or C++ access specifiers (#110), so a version-3 cache holds stale targets.
# 5: keywords (`import static`, `using namespace`) and words of comments are no modules.
# 6: a Python import carries the names it takes (`shop:cart`), and strings and comments import nothing.
# 7: the names that a script takes from its imports are a target of their own.
# 8: `super` in a module written inside a file of Rust is that file.
#    And a base type that its own file declares is no target.
# 9: `#import` of Objective-C, `mod:f()` of Erlang, `USE` of Fortran, and what a script of Godot loads.
# 10: `# import "x"` is only an import in Objective-C, and a commented `preload(` in Godot is none.
# 11: the `//` of "res://a.gd" comments nothing in Godot.
# 12: `import (` and `string(b)` of Go are no calls.
# 13: `owner.pets(` is `Owner.pets(` in a file that names that type. And
#     every base of a type and not the first one, also below its line, with the package it is imported from.
# 14: `Cart::of(` of PHP and `Cart.all` of Ruby are calls, and so is `render {` of Kotlin and Swift; what a comment
#     mentions is none.
# 15: `hash(1).ToString()` and `std::any_of(` of C++ are no functions of the project, nor `Handle(1).Retry(3)` of C# a type.
# 16: a module of JavaScript that imports nothing says that it is one.
# 17: `string.format(` and `grid:add(` of Lua, and `$self->get(` of Perl, are no calls of other files.
# 18: `Global::get(` of C++ says that it is of Global, and `local core = require("core")` of Lua what core is.
#     `log() {` of Shell is no call.
# 19: `define(["./cart"], ` of a script is an import.
CACHE_VERSION = 19

CAPABILITIES = {
    language: {
        relation: (
            "exact" if relation in {"import", "include", "require", "contains"}
            else "best-effort"
        )
        for relation in RELATIONS
    }
    for language in get_metric_language_names()
}

# JavaScript inside a file of another language (a template of Ruby or PHP): `import React from 'react'` names no
# module React, and the quoted specifier is read by the pattern below instead (DEPGRAPH-3).
_NOT_JS_IMPORT = r'(?!type\b|typeof\b)(?![^\n]*\bfrom\s*[\'"])'

# For the languages without a reader of their own: not Python, Go, Rust, JavaScript, TypeScript nor Vue.
# They start with the blanks of one line, `[^\S\n]*`: with `\s*`, a file with thousands of blank lines
# is read again from each of them and stops the analysis of the whole project.
IMPORT_PATTERNS = [
    ("include", re.compile(r'(?m)^[^\S\n]*#\s*include\s*[<"]([^>"]+)[>"]')),
    ("import", re.compile(r'(?m)^[^\S\n]*(?:from\s+([\w.]+)\s+import|import\s+' + _NOT_JS_IMPORT + r'(?:static\s+)?([\w.]+))')),
    ("import", re.compile(
        r'(?m)^[^\S\n]*import(?:\s+|\s(?:[\w.*{},]|[^\S\n]|' + NOT_THE_NEXT_IMPORT + r')+\sfrom\s+)[\'"]([^\'"]+)[\'"]')),
    # Not the string 'require' (`'import' | 'require'`), and the specifier starts
    # with a non-blank: the gap between two quoted strings is no module (#110).
    ("require", re.compile(r'(?m)(?<![\w\'"`$.])require\s*\(?\s*[\'"]([^\'"\s][^\'"]*)[\'"]')),
    ("import", re.compile(r'(?m)^[^\S\n]*use\s+(?:(?:function|const)\s+)?\\?([A-Za-z_][\w.:/\\]*)')),
    # `using System;`, `using static A.B;`, `using namespace std;`, `using X = A.B;`. Not the C# declaration
    # `using var file = ...` nor the C++ alias `using T = int;`, which name no module.
    ("import", re.compile(
        r'(?m)^[^\S\n]*(?:global\s+)?using\s+(?:(?:static|namespace)\s+)?([A-Za-z_][\w.:/]*)[ \t]*(?:;|$|//)')),
    ("import", re.compile(r'(?m)^[^\S\n]*(?:global\s+)?using\s+\w+\s*=\s*([A-Za-z_]\w*(?:\.\w+)+)\s*;')),
    ("import", re.compile(r'(?m)^[^\S\n]*import\s+' + _NOT_JS_IMPORT + r'(?:static\s+)?([A-Za-z_][\w.:/]*)')),
    ("import", re.compile(r'(?m)^[^\S\n]*import\s+from\s+([A-Za-z_][\w.:/]*)')),
    # Ada's `with Pkg;` / `with A, B;`, not Python's `with open(...)`.
    ("import", re.compile(r'(?m)^[^\S\n]*with\s+([A-Za-z_][\w.]*)(?=\s*[;,])')),
    ("import", re.compile(r'(?m)^[^\S\n]*-include(?:_lib)?\s*\(\s*"([^"]+)"\s*\)')),
    ("import", re.compile(r'(?m)^[^\S\n]*uses\s+([A-Za-z_][\w.]*)')),
    ("import", re.compile(r'(?m)^[^\S\n]*friend\s+module\s+([A-Za-z_][\w.]*)')),
    ("import", re.compile(r'@import\s*\(\s*"([^"]+)"\s*\)')),
    # Shell and PowerShell dot-sourcing (`source ./lib.sh`, `. ./lib.ps1`), PowerShell modules,
    # R packages and scripts (epic #219).
    ("include", re.compile(r'(?m)^[ \t]*(?:source|\.)[ \t]+["\']?([\w./\\$-]+?\.(?:sh|bash|ps1|psm1))\b')),
    ("import", re.compile(r'(?mi)^[ \t]*(?:Import-Module|using[ \t]+module)[ \t]+["\']?([\w.\\/-]+)')),
    ("import", re.compile(r'(?m)\b(?:library|requireNamespace)\s*\(\s*["\']?([A-Za-z][\w.]*)')),
    ("include", re.compile(r'(?m)\bsource\s*\(\s*["\']([^"\']+\.[Rr])["\']')),
]

# A generic parameter list (up to three levels of nesting) right after the type name.
# Its `extends` is a constraint (`class A<T extends B>`), not the declared base: skipping
# the list keeps `string>`, `any` and `object` from becoming external packages (#110).
_TYPE_PARAMETERS = r'(?:[ \t]*<(?:[^<>\n]|<(?:[^<>\n]|<[^<>\n]*>)*>)*>)?'
# Kotlin/Scala primary constructor: `class A(val x: Int) : B()`.
_CONSTRUCTOR = r'(?:[ \t]*\([^()\n]*\))?'
# A base type name. `<...>` is not part of it: a generic suffix is a type argument.
_TYPE_NAME = r'([A-Za-z_][\w.]*(?:::[A-Za-z_]\w*)*)'
# From a type to its base, in the same line and before the next type of it: a line of generated code or
# data may name thousands of them, and each one would read the rest of the line.
# (`class extends Base` has no name, and its base is taken from the type before it.)
_TYPE = r'\b(?:class|interface|struct)[ \t]+'
_DECLARED = (
    _TYPE + r'\w+\b' + _TYPE_PARAMETERS + _CONSTRUCTOR
    + r'(?:(?!' + _TYPE + r'(?!extends[ \t]+[A-Za-z_])\w)[^{:\n<(])*?'
)
# Declaration-line modifiers, so a mixin pattern only fires on a declaration.
_DECLARATION_START = (
    r'(?m)^[ \t]*(?:(?:export|default|public|private|protected|internal|abstract|final|'
    r'sealed|open|data|case|implicit|static|partial)[ \t]+)*'
)

# For the languages that base_types.py does not read: Objective-C, PowerShell, Solidity, and the scripts of Godot.
INHERITANCE_PATTERNS = [
    # `class A extends B`, and `:` bases (C++, C#, Swift, Kotlin, Objective-C). The `:`
    # branch is off for Python and GDScript, where `class X: pass` opens a body.
    ("inheritance", re.compile(
        _DECLARED + r'\bextends[ \t]+' + _TYPE_NAME
    )),
    ("inheritance", re.compile(
        _DECLARED + r'(?<!:):(?!:)[ \t]*(?:(?:public|protected|private|virtual)[ \t]+)*' + _TYPE_NAME
    )),
    # A mixin (`class A extends B with C`) only on a declaration line: a bare `with`
    # also matched Python's `with open(`, and "object with scheme" in a comment (#110).
    ("implementation", re.compile(
        _DECLARATION_START + r'(?:class|object|trait|enum|mixin)\b[^\n{;]*?\bwith[ \t]+' + _TYPE_NAME
    )),
    ("inheritance", re.compile(r'(?m)^[^\S\n]*extends\s+[\'"]?([^\'"\s]+)')),
]
_COLON_BASE_PATTERN = INHERITANCE_PATTERNS[1][1]
# What precedes a declaration on its line when it is only written about: "// Foo implements the Bar interface".
_COMMENTED = re.compile(r'^\s*(?:/?\*|#(?!\[)|--|%)|//')
# Godot: a `#` out of a string. The `//` of `[preload("res://a.gd"), preload("res://b.gd")]` is no comment.
_GODOT_COMMENTED = re.compile(r'^(?:[^"\'#]|"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\')*#')
# A type that the file has itself, with a body or a base: not C++'s `class A;` nor `struct A *a`.
_DECLARED_TYPE = re.compile(
    r'\b(?:class|interface|struct|trait|protocol|mixin|enum|record|object|type)[ \t]+([A-Za-z_]\w*)'
    r'(?=[ \t]*(?:$|[{:<>(=]|(?:extends|implements|with|final)\b))', re.M)
# Languages whose `class X:` line ends the header: no base follows the colon.
_NO_COLON_BASES = {"Python", "GDScript"}

# The lookahead asks once for a whole `a.b.c`, and not again from each of its names.
CALL_PATTERN = re.compile(r'(?<![\w.])(?=[\w.]+\s*\()[\w.]*?\b([A-Za-z_][\w.]*)\s*\(')
CALL_KEYWORDS = {
    "if", "for", "while", "switch", "catch", "return", "sizeof", "typeof",
    "function", "func", "def", "class", "new", "print", "echo", "match",
    # Keywords and receivers that look like calls but name no module (DEPGRAPH-2).
    "this", "super", "self", "constructor", "async", "await", "yield", "elif",
    "else", "and", "or", "not", "in", "is", "with", "assert", "lambda", "except",
    "instanceof", "void", "delete", "throw", "raise", "foreach", "until", "unless",
    "library", "source", "requireNamespace",
}
# `address(token)` of Solidity is a conversion and not the Address.sol that many projects have, and `require(` of Lua
# is no require.lua. In Go every file has `import (`, `const (` or `string(b)`, and a package may have an import.go.
_NO_CALLS = {
    "Solidity": {"address", "bytes", "string", "payable"},
    "Lua": {"require"},
    **dict.fromkeys(("C", "C++", "Objective-C"), {"main"}),
    "Go": {
        "import", "const", "var", "type", "case", "range", "defer", "go", "interface", "struct", "chan", "map",
        "append", "cap", "clear", "close", "complex", "copy", "imag", "len", "make", "max", "min", "panic", "println", "real", "recover",
        "any", "bool", "byte", "error", "rune", "string", "uintptr",
        *(f"{kind}{bits}" for kind in ("int", "uint") for bits in ("", 8, 16, 32, 64)), "float32", "float64", "complex64", "complex128",
    },
}
# Of Lua itself: `string.format(` is not of the tools/string.lua that a project has, whose `string.trim(` is.
_OF_LUA = set(
    # Of busted, which runs the tests.
    "after_each before_each describe finally insulate it lazy_setup lazy_teardown pending setup teardown "
    "assert collectgarbage dofile error getfenv getmetatable ipairs load loadfile loadstring module next pairs pcall print rawequal rawget "
    "rawlen rawset select setfenv setmetatable tonumber tostring type unpack xpcall".split()
) | {f"{library}.{name}" for library, names in {
    "string": "byte char dump find format gmatch gsub len lower match pack packsize rep reverse sub unpack upper",
    "table": "concat getn insert maxn move pack remove sort unpack",
    "math": "abs acos asin atan atan2 ceil cos cosh deg exp floor fmod frexp ldexp log log10 max min modf pow rad random randomseed sin "
            "sinh sqrt tan tanh tointeger type ult",
    "io": "close flush input lines open output popen read tmpfile type write",
    "os": "clock date difftime execute exit getenv remove rename setlocale time tmpname",
    "coroutine": "close create isyieldable resume running status wrap yield",
    "debug": "debug gethook getinfo getlocal getmetatable getregistry getupvalue sethook setlocal setmetatable setupvalue traceback",
    "utf8": "char codepoint codes len offset",
}.items() for name in names.split()}
# Of JavaScript, the page, jQuery and what runs the tests. A script that imports nothing says `$.extend({}, a)` or `new Error(`,
# which is of an extend.js or an error.js only if that one declares it.
_OF_A_PAGE = set(
    "Array ArrayBuffer Audio Boolean Buffer Date Error Event File FormData Function Image JSON Map Math Node Number Object Option Promise "
    "Proxy Range ReferenceError RegExp Request Response Set String Symbol SyntaxError Text TypeError URL WeakMap Worker XMLHttpRequest "
    "document window console navigator location history localStorage sessionStorage screen process event alert confirm prompt fetch "
    "setTimeout setInterval clearTimeout clearInterval parseInt parseFloat isNaN import "
    "describe it test expect before after beforeEach afterEach suite assert "
    "add addClass ajax animate append apply attr bind blur call change children click clone close closest concat css data delay each empty "
    "eq extend fadeIn fadeOut filter find first focus get has height hide hover html index indexOf insert is join keys last load map match "
    "next not off offset on one open parent pop position post prepend prev prop push ready reduce remove removeClass render replace reset "
    "resize reverse scroll select send set shift show size slice sort splice split stop submit text then toggle toggleClass toString trigger "
    "trim unbind update val values width wrap write".split())
_LUA_REQUIRED = re.compile(r"""(?m)^[ \t]*local[ \t]+(\w+)[ \t]*=[ \t]*require[ \t]*\(?[ \t]*['"]([^'"\s]+)['"][ \t]*\)?[ \t]*(?:;|--|\r?$)""")
# `grid:add(`, `$self->get(`: a method of what a variable holds, which nothing says, and not the add.lua nor the get.pm.
_METHOD_OF_A_VALUE = {"Lua": ":", "Perl": "->"}
# `cowboy_req:reply(`: the module is the file of that name.
_ERLANG_REMOTE_CALL = re.compile(r"(?<![\w:?#@'])([a-z][\w@]*:)[a-z][\w@]*[ \t]*\(")
# Languages where a file uses others without a word about it, so a call has to name what the other declares: `I18n.t(` of
# Rails is not the config/initializers/i18n.rb, nor `view(` of Laravel the model View. But `owner.pets(` is of the
# Owner.java, in a file that names the type `Owner`.
_CALLS_WHAT_IS_DECLARED = {"Java", "Kotlin", "Scala", "C#", "PHP", "Swift", "Ruby", "C", "C++", "Objective-C"}
_C_FAMILY = {"C", "C++", "Objective-C"}
_TYPE_WORD = re.compile(r'(?<!\w)[A-Z]\w*')
_SPACES = {"PHP": re.compile(r'(?:[\w\\]*\\)?$'), "Ruby": re.compile(r'(?:\w+::)*$')}
# `::Shop::Cart.all`, and not the text "Cart.all": Ruby calls without parentheses.
_RUBY_CONSTANT_CALL = re.compile(r"""(?<![\w:.'"])((?:::)?[A-Z]\w*(?:::[A-Z]\w*)*\.[a-z_]\w*)""")
_RUBY_COMMENT = re.compile(r"""(?m)^[ \t]*\#[^\n]*$|[ \t]\#(?!\{)[^\n"'}]*$""")
# A comment of PHP, or a text, which stays: `'http://shop'`.
_PHP_COMMENT_OR_TEXT = re.compile(
    r"""/\*.*?(?:\*/|\Z)|(?m:^[ \t]*(?://|\#(?!\[)))[^\n]*|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")""", re.S)
# `perfModule { ... }`: a call whose last argument is its block.
_BLOCK_CALL = re.compile(r"(?m)(?:^[ \t]*|[{(=][ \t]*|\b(?:return|try|await)[ \t]+)([A-Za-z]\w*)[ \t]*\{")
_PHP_STATIC = re.compile(r"([\w\\]+)::$")
# Of `Global::get(` and `Cart<int>::get(`, what is before: Global and nothing.
_C_OWNER = re.compile(r"(?:(\w+)|>)[ \t]*::[ \t]*$")
_OF_STD = re.compile(r"(?<![\w:])std::(?:\w+::)*$")
# `def f(`, `function f(`, `fn f(`... are definitions, not calls.
DEFINITION_PREFIX = re.compile(r'\b(?:def|function|func|fn|fun|sub|proc|method)\s+$')

SYMBOL_TYPE_MAP = {
    "interface": "interface", "trait": "trait", "struct": "struct",
    "record": "record", "enum": "enum",
}


def _portable_relative(root: str, file_path: str) -> str:
    return os.path.relpath(file_path, root).replace("\\", "/")


def _node_id(kind: str, value: str) -> str:
    # A file name that is not UTF-8 (an old archive unpacked on Linux) holds lone surrogates.
    digest = hashlib.sha256(f"{kind}\0{value}".encode("utf-8", "surrogatepass")).hexdigest()[:16]
    return f"{kind}:{digest}"


_NOT_UTF8 = "invalid UTF-8 replaced"


def _read_text(file_path: str) -> tuple[str, str | None]:
    try:
        return read_source_text(file_path, "strict"), None
    except UnicodeDecodeError:
        try:
            return read_source_text(file_path, "replace"), _NOT_UTF8
        except OSError as error:
            return "", str(error)
    except OSError as error:
        return "", str(error)


def _parse(text: str, grammar: str) -> object:
    from tree_sitter_language_pack import ProcessConfig, process
    return process(
        text,
        ProcessConfig(
            language=grammar,
            structure=False,
            imports=True,
            exports=False,
            comments=False,
            docstrings=False,
            symbols=False,
            diagnostics=False,
        ),
    )


def _extract_structured_targets(language: str, text: str) -> tuple[bool, list[tuple[str, str, str]]]:
    # Only a parser already downloaded by the environment set-up is used:
    # asking the pack for any other would make it fetch one from GitHub.
    grammar = grammar_for(language)
    if not parser_available(grammar):
        return False, []
    if len(text) > LONGEST_PARSED:
        return True, []
    try:
        result = with_deep_stack(lambda: _parse(text, grammar), len(text))
        structured: list[tuple[str, str, str]] = []
        for import_info in result.imports or []:
            source = str(getattr(import_info, "source", "") or "")
            structured.extend(
                target
                for target in _extract_targets(source, language)
                if target[0] in {"import", "include", "require"}
                # Alone, a line of Rust does not say which module of the file its `super` is written in.
                and not (language == "Rust" and target[1].startswith("super::"))
            )
        return True, structured
    except Exception:
        return False, []


_REQUIRE_PATTERN = IMPORT_PATTERNS[3]
# Forms that only mean an import in their own language.
_JS_IMPORTS = [
    ("import", re.compile(
        r'(?m)^[ \t]*import\s*(?:(?:type\s+)?[\w$*{](?:[^\'"`;()=/\n]|' + NOT_THE_NEXT_IMPORT
        + r'|/\*[^*]*\*/|//[^\n]*$)*?\bfrom\s*)?[\'"]([^\'"\n]+)[\'"]')),
    ("import", SCRIPT_REEXPORT),
    # `import('./page')`.
    ("import", re.compile(r'(?<![\w$.])import\s*\(\s*(?:/\*[^*]*\*/\s*)*[\'"]([^\'"\n]+)[\'"]\s*\)')),
    _REQUIRE_PATTERN,
]
_SCRIPT_LANGUAGES = {"JavaScript", "TypeScript", "Vue"}
# The file is a piece of that one and uses its names. It is no import: that one already names this file.
_DART_PART_OF = re.compile(r'(?m)^[ \t]*part[ \t]+of[ \t]+[\'"]([^\'"\n]+)[\'"]')
_RUBY_RELATIVE = re.compile(r'(?m)^[ \t]*require_relative[ \t(]+[\'"]([^\'"\n]+)[\'"]')
# `#import "Cart.h"`: a comment in Ruby, PHP, Shell, R...
_OBJECTIVE_C_IMPORT = ("import", re.compile(r'(?m)^[^\S\n]*#\s*import\s*[<"]([^>"\n]+)[>"]'))
_LANGUAGE_IMPORTS = {
    "Objective-C": [_OBJECTIVE_C_IMPORT],
    **dict.fromkeys(("C", "C++"), [_OBJECTIVE_C_IMPORT, ("inheritance", re.compile(     # a header of Objective-C
        r'(?m)^[ \t]*@interface[ \t]+\w+[ \t]*:[ \t]*(\w+)'))]),
    "PHP": [
        # `require_once 'a.php'`, `include __DIR__ . '/a.php'`; a bare `require 'a.php'` is read for every language.
        ("require", re.compile(
            r'(?m)^[ \t]*(?:(?:require|include)_once|include)\b[ \t]*\(?[ \t]*(?:__DIR__[ \t]*\.[ \t]*)?'
            r'[\'"]/?([^\'"\n]+)[\'"]')),
        ("require", re.compile(r'(?m)^[ \t]*require[ \t]*\(?[ \t]*__DIR__[ \t]*\.[ \t]*[\'"]/?([^\'"\n]+)[\'"]')),
    ],
    "Ruby": [("require", _RUBY_RELATIVE)],
    "GDScript": [
        ("require", re.compile(r'(?<![\w.])(?:pre)?load[ \t]*\([ \t]*[\'"]([^\'"\n]+\.gd)[\'"]')),
        ("inheritance", re.compile(r'(?m)^[ \t]*(?:@[^\n]*?[ \t])?class_name[ \t]+\w+[ \t]+extends[ \t]+[\'"]?([^\'"\s#]+)')),
    ],
    "Fortran": [("import", re.compile(
        r'(?im)^[ \t]*use\b[ \t]*(?:,[ \t]*(?:non_)?intrinsic[ \t]*)?(?:::[ \t]*)?([a-z]\w*)(?=[ \t]*(?:[,!;\r\n]|$))'))],
    "Dart": [("import", re.compile(r'(?m)^[ \t]*(?:export|part)[ \t]+[\'"]([^\'"\n]+)[\'"]'))],
}
_PHP_GROUP_USE = re.compile(r'(?m)^[ \t]*use[ \t]+(?:(?:function|const)[ \t]+)?\\?(\w[\w\\]*\\)[ \t]*\{([^{}]*)\}')
_PHP_GROUP_NAME = re.compile(r'(?:^|,)\s*(?:(?:function|const)\s+)?([\w\\]+)')
_PHP_COMMENT = re.compile(r'(?://|#)[^\n]*|/\*.*?\*/', re.S)
# Go: `import (` ... `)` with one quoted path per line, an alias before it and a comment after it at most.
_GO_IMPORT_BLOCK = re.compile(r'(?ms)^import[ \t]*\((.*?)^[ \t]*\)')
_GO_ONE_IMPORT = re.compile(r'(?m)^import[ \t]+(?:[\w.]+[ \t]+)?"([^"\n]+)"')
_GO_IMPORT_LINE = re.compile(r'(?m)^[ \t]*(?:[\w.]+[ \t]+)?"([^"\n]+)"')


# `import a.b.Cart as C`, `import a.b.Cart;`: what the file calls C or Cart is of that package.
_JVM_IMPORT = re.compile(r'(?m)^[ \t]*import[ \t]+([\w.`]+\.`?(\w+)`?)[ \t]*(?:(?:as|=>)[ \t]+(\w+))?[ \t]*(?:;|//|\r?$)')
_PHP_USE = re.compile(r'(?m)^[ \t]*use[ \t]+([^;(){}]+)(?:\{([^{}]*)\})?[ \t]*;')
_PHP_USE_NAME = re.compile(r'\\?((?:\w+\\)*(\w+))(?:\s+as\s+(\w+))?\s*(?:,|$)')


def _imported_types(text: str, language: str) -> dict[str, str]:
    """The name of each type that a file of the JVM or of PHP imports by its name -> its whole name."""
    if language in {"Java", "Kotlin", "Scala"}:
        return {alias or name: whole.replace("`", "") for whole, name, alias in _JVM_IMPORT.findall(text)}
    found: dict[str, str] = {}
    for start, group in _PHP_USE.findall(text) if language == "PHP" else ():
        for whole, name, alias in _PHP_USE_NAME.findall(_PHP_COMMENT.sub("", group or start)):
            # A class says `use Loggable;` after `use App\\Loggable;`: the first one has the whole name.
            found.setdefault(alias or name, "\\" + (start.strip().lstrip("\\") if group else "") + whole)
    return found


def _iter_bases(text: str, language: str, is_commented: Callable[[int], bool]) -> Iterator[tuple[str, str, str, int]]:
    """Each base that is not of the file itself; of `import a.b.Store`, a.b.Store and not Store."""
    own_types: set[str] | None = None
    imported: dict[str, str] = {}
    for relation, name, offset in base_types(text, language):
        if is_commented(offset):
            continue
        if own_types is None:
            own_types, imported = _declared_types(text), _imported_types(text, language)
        head = re.split(r"[.:\\]", name, maxsplit=1)[0]
        if head and head in imported:
            yield relation, imported[head] + name[len(head):], "probable", offset
        elif head not in own_types:
            yield relation, name, "probable", offset


def _iter_go_block_imports(text: str) -> Iterator[tuple[str, int]]:
    for block in _GO_IMPORT_BLOCK.finditer(text):
        for line in _GO_IMPORT_LINE.finditer(text, block.start(1), block.end(1)):
            yield line.group(1), line.start(1)


def _iter_php_group_uses(text: str) -> Iterator[tuple[str, int]]:
    """`use A\\{B, C as D}` names A\\B and A\\C."""
    for group in _PHP_GROUP_USE.finditer(text):
        for name in _PHP_GROUP_NAME.finditer(_PHP_COMMENT.sub("", group.group(2))):
            yield group.group(1) + name.group(1), group.start()


def _comment_finder(text: str, commented: re.Pattern[str] = _COMMENTED) -> Callable[[int], bool]:
    """Whether an offset of `text` comes after the start of a comment in its line. Each line is read once."""
    start, end, code_end = 0, -1, 0

    def is_commented(offset: int) -> bool:
        nonlocal start, end, code_end
        if not start <= offset <= end:
            start = text.rfind("\n", 0, offset) + 1
            end = text.find("\n", offset)
            end = len(text) if end < 0 else end
            comment = commented.search(text[start:end])
            code_end = start + comment.end() if comment else end + 1
        return offset >= code_end

    return is_commented


def _declared_types(text: str) -> set[str]:
    is_commented = _comment_finder(text)
    return {match.group(1) for match in _DECLARED_TYPE.finditer(text) if not is_commented(match.start())}


def _iter_calls_of_others(text: str, language: str) -> Iterator[tuple[str, str, str, int]]:
    """The calls that only matter between files, as the file itself does not say more of them."""
    for match in _RUBY_CONSTANT_CALL.finditer(text) if language == "Ruby" else ():
        yield "call", match.group(1), "ambiguous", match.start(1)
    for match in _BLOCK_CALL.finditer(text) if language in {"Kotlin", "Swift"} else ():
        if match.group(1) not in CALL_KEYWORDS:
            yield "call", match.group(1), "ambiguous", match.start(1)


def _is_of_a_value(text: str, start: int, name: str, language: str) -> bool:
    """`hash(1).ToString(`, whose value nothing says: a method in C and C#, where Kotlin may have a function. And `std::move(`."""
    if language not in _C_FAMILY and language != "C#":
        return False
    return text[start - 1:start] == "." and "." not in name or bool(_OF_STD.search(text, max(0, start - 100), start))


def _iter_raw_targets(text: str, language: str = "", between_files: bool = False) -> Iterator[tuple[str, str, str, int]]:
    """Yield (kind, value, confidence, match offset) in source-pattern order. A call `between_files` is one that can be
    of another file: not `item->close(`, nor what a comment mentions."""
    if language == "Go":
        for value, offset in _iter_go_block_imports(text):
            yield "import", value, "exact", offset
        for match in _GO_ONE_IMPORT.finditer(text):     # `import v1 "k8s.io/api"`
            yield "import", match.group(1), "exact", match.start(1)
        imports = []
    elif language == "Python":
        for value, offset in python_imports(text):
            yield "import", value, "exact", offset
        text = python_code(text)
        imports = []
    elif language == "Rust":
        for value, offset in rust_imports(text):
            yield "import", value, "exact", offset
        imports = []
    elif language in _SCRIPT_LANGUAGES:
        imports = _JS_IMPORTS
        for value, offset in amd_imports(text):
            yield "import", value, "exact", offset
        for reference, taken in names_taken(text):
            yield _TAKEN_NAMES, f"{reference}\t{' '.join(taken)}", "exact", 0
        if language == "JavaScript" and SCRIPT_EXPORT.search(text):
            yield _TAKEN_NAMES, _IS_MODULE, "exact", 0
    else:
        imports = _LANGUAGE_IMPORTS.get(language, []) + IMPORT_PATTERNS
        for match in _DART_PART_OF.finditer(text) if language == "Dart" else ():
            yield _TAKEN_NAMES, f"{match.group(1)}\t", "exact", match.start(1)
        for match in _LUA_REQUIRED.finditer(text) if language == "Lua" else ():
            yield _TAKEN_NAMES, f"{match.group(2)}\t{match.group(1)}", "exact", match.start(1)
        for value, offset in _iter_php_group_uses(text) if language == "PHP" else ():
            yield "import", value, "exact", offset
    named = _imported_types(text, language) if language == "PHP" else {}
    own_types: set[str] | None = None
    is_commented = _comment_finder(text, _GODOT_COMMENTED if language == "GDScript" else _COMMENTED)
    for kind, pattern in imports + ([] if reads_bases(language) else INHERITANCE_PATTERNS):
        if pattern is _COLON_BASE_PATTERN and language in _NO_COLON_BASES:
            continue
        is_base = kind in {"inheritance", "implementation"}
        for match in pattern.finditer(text):
            if (is_base or imports is _JS_IMPORTS or language == "GDScript") and is_commented(match.start()):
                continue
            if is_base:
                own_types = _declared_types(text) if own_types is None else own_types
                if match.group(1) in own_types:
                    continue
            value = next((group for group in match.groups() if group), "")
            if pattern is _RUBY_RELATIVE and not value.startswith((".", "/")):
                value = f"./{value}"     # the file beside this one, and not one of the load path
            for part in re.split(r"\s*,\s*", value):
                normalized = re.split(r"[<({\[]" if is_base else "<", part.strip().strip("\"'"), maxsplit=1)[0]
                if language == "PHP" and (normalized.endswith("\\")     # of `use A\{B, C}`
                                          or kind == "import" and named.get(normalized, f"\\{normalized}") != f"\\{normalized}"):
                    continue     # the trait of a class, imported above
                if normalized:
                    confidence = "exact" if kind in {"import", "include", "require"} else "probable"
                    yield kind, normalized, confidence, match.start()
    if reads_bases(language):
        yield from _iter_bases(text, language, is_commented)
    for match in _ERLANG_REMOTE_CALL.finditer(text) if language == "Erlang" else ():
        if not is_commented(match.start()):
            yield "call", match.group(1), "ambiguous", match.start()
    if between_files and language == "Shell":
        return     # `log() {` is a function that the file has itself: a call of one has no parentheses
    method_sign = _METHOD_OF_A_VALUE.get(language) if between_files else None
    of_the_language = _OF_LUA if between_files and language == "Lua" else ()
    between_files = between_files and language in _CALLS_WHAT_IS_DECLARED
    if between_files:
        text = (_RUBY_COMMENT.sub("", text) if language == "Ruby"
                else _PHP_COMMENT_OR_TEXT.sub(lambda match: match.group(1) or " ", text) if language == "PHP"
                else without_comments(text))
        yield from _iter_calls_of_others(text, language)
    types = set(_TYPE_WORD.findall(text)) if language in _CALLS_WHAT_IS_DECLARED else set()
    for match in CALL_PATTERN.finditer(text):
        value = match.group(1)
        head, leaf = value.split(".", 1)[0], value.rsplit(".", 1)[-1]
        made = language == "Ruby" and leaf == "new" and head[0].isupper()     # `Cart.new(1)` is how Ruby makes one
        if leaf.lower() in CALL_KEYWORDS and not made or value in _NO_CALLS.get(language, ()) or (head != value and head.lower() in {"this", "self", "super"}):
            continue
        start = match.start(1)
        if value in of_the_language or method_sign and text.endswith(method_sign, 0, start):
            continue
        if between_files and (text[max(0, start - 2):start] == "->" or _is_of_a_value(text, start, value, language)):
            continue
        if DEFINITION_PREFIX.search(text, max(0, start - 16), start):
            continue
        if language in _CALLS_WHAT_IS_DECLARED and head != value and head[0].islower():
            named = head[0].upper() + head[1:]
            value = named + value[len(head):] if named in types and language != "Ruby" else value
        elif between_files and language == "PHP" and text[max(0, start - 2):start] == "::":
            owner = _PHP_STATIC.search(text, max(0, start - 200), start)
            if not owner or owner.group(1) in {"self", "static", "parent"}:
                continue
            value = f"{owner.group(1)}::{value}"
        elif between_files and language in _C_FAMILY and text[start - 1:start] == ":":
            owner = _C_OWNER.search(text, max(0, start - 100), start)
            value = f"{owner.group(1) or ''}::{value}" if owner else value
        elif text[start - 1:start] in ("\\", ":") and language in _SPACES:     # `new Command\Show(`, `Pub::Tags.of(`
            value = _SPACES[language].search(text, max(0, start - 200), start).group() + value
        yield "call", value, "ambiguous", start


def _extract_targets(text: str, language: str = "", between_files: bool = False) -> list[tuple[str, str, str]]:
    return [(kind, value, confidence) for kind, value, confidence, _offset in _iter_raw_targets(text, language, between_files)]


def _extract_targets_with_lines(text: str, language: str = "") -> list[tuple[str, str, str, int]]:
    newlines = [match.start() for match in re.finditer("\n", text)]
    return [
        (kind, value, confidence, bisect_left(newlines, offset) + 1)
        # Two patterns may read the same import.
        for kind, value, confidence, offset in dict.fromkeys(_iter_raw_targets(text, language))
    ]


def _empty_metrics(**values: object) -> dict[str, object]:
    metrics: dict[str, object] = {
        "totalLines": 0, "fanIn": 0, "fanOut": 0, "degree": 0,
        "dependentCount": 0, "cycleSize": 0, "relationCount": 0,
    }
    metrics.update(values)
    return metrics


def _symbol_type(raw_type: str) -> str:
    lowered = str(raw_type or "").lower()
    for token, normalized in SYMBOL_TYPE_MAP.items():
        if token in lowered:
            return normalized
    return "class"


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _owner_by_qualified_name(class_ids: dict[str, str], qualified_name: str) -> str | None:
    """First class (in ``class_ids`` order) whose lowercase name occurs in the qualified name."""
    qualified_lower = qualified_name.lower()
    return next((class_id for class_name, class_id in class_ids.items() if class_name in qualified_lower), None)


def _indented_body_open(source_lines: list[str], class_line: int, line_start: int) -> bool:
    """Python/GDScript: the function is indented past the class and no line between closes it.

    Blank, comment and decorator lines never close a body.
    """
    class_indent = _indent(source_lines[class_line - 1])
    function_line = source_lines[line_start - 1] if line_start <= len(source_lines) else ""
    if _indent(function_line) <= class_indent:
        return False
    for line in source_lines[class_line:line_start - 1]:
        stripped = line.strip()
        if stripped and not stripped.startswith(("#", "@")) and _indent(line) <= class_indent:
            return False
    return True


def _brace_balance(source_lines: list[str]) -> list[int]:
    """Open minus closed braces after each line; item 0 is the start of the file."""
    return [0, *accumulate(line.count("{") - line.count("}") for line in source_lines)]


def _braced_body_open(balance: list[int], class_line: int, line_start: int) -> bool:
    """Brace languages: more "{" than "}" from the class line THROUGH the function line.

    Counting the function line itself makes a top-level function whose brace opens on
    its declaration line a method of the class above it (known quirk, pinned by
    test_class_owner_inference).
    """
    return balance[min(line_start, len(balance) - 1)] > balance[class_line - 1]


def _infer_class_owner(
    classes: list[dict[str, object]],
    class_ids: dict[str, str],
    source_lines: list[str],
    line_start: int,
    qualified_name: str,
    language: str,
    balance: list[int] | None = None,
) -> str | None:
    owner = _owner_by_qualified_name(class_ids, qualified_name)
    if owner is not None:
        return owner
    indented = language in {"Python", "GDScript"}
    if not indented and balance is None:
        balance = _brace_balance(source_lines)
    candidates = [
        item for item in classes
        if int(item.get("line", 0) or 0) < line_start
    ]
    # The closest open class answers, even when its name is missing from class_ids.
    for class_info in reversed(candidates):
        class_line = int(class_info.get("line", 0) or 0)
        if class_line <= 0 or class_line > len(source_lines):
            continue
        body_open = (_indented_body_open(source_lines, class_line, line_start) if indented
                     else _braced_body_open(balance, class_line, line_start))
        if body_open:
            return class_ids.get(str(class_info.get("name") or "").lower())
    return None


def _resolve_project_root(file_path: str, project_root: str | None) -> str:
    target = os.path.realpath(file_path)
    if project_root:
        candidate = os.path.realpath(project_root)
        try:
            if os.path.commonpath([candidate, target]) == candidate:
                return candidate
        except ValueError:
            pass
    current = os.path.dirname(target)
    while True:
        if os.path.isdir(os.path.join(current, ".git")):
            return current
        parent = os.path.dirname(current)
        if parent == current:
            return os.path.dirname(target)
        current = parent


def _find_block_end(source_lines: list[str], line_number: int, line: str, language: str) -> int:
    """Last line of an indentation-delimited body (Python, GDScript); else the start line."""
    line_end = line_number
    if language in {"Python", "GDScript"}:
        function_indent = len(line) - len(line.lstrip())
        for candidate_number, candidate in enumerate(
            source_lines[line_number:], start=line_number + 1
        ):
            stripped = candidate.strip()
            if stripped and not stripped.startswith(("#", "@")):
                indent = len(candidate) - len(candidate.lstrip())
                if indent <= function_indent:
                    break
            line_end = candidate_number
    return line_end


def _lexical_function_entry(name: str, line_start: int, line_end: int) -> dict[str, object]:
    return {
        "functionName": name,
        "qualifiedName": name,
        "lineStart": line_start,
        "lineEnd": line_end,
        "lineCount": max(1, line_end - line_start + 1),
        "complexity": 0,
        "parameters": 0,
        "maxNestingDepth": 0,
    }


# A function declared without a body, which the analyzer does not measure: `declare function f(a): T;`, an
# interface or trait method. In code only: "the function is called (twice)" in a comment declares nothing.
_BODILESS_FUNCTION = re.compile(
    r'^(?![ \t]*(?://|/?\*|#|--|%|!|;|end\b))[^"\'`/#]*?\b(?:def|function|func|fn|sub)[ \t]+([A-Za-z_]\w*)[ \t]*[(<\[]'
)


def _build_file_dependency_snapshot(file_path: str, text: str) -> tuple[dict[str, object], str | None]:
    try:
        from file_analysis_engine import build_file_snapshot
        snapshot = build_file_snapshot(file_path)
        language = str(snapshot.get("language") or get_metric_language(file_path))
        source_lines = split_lines(text)
        measured_lines = {int(item.get("lineStart", 0) or 0) for item in snapshot.get("functions", [])}
        # The analyzer finds every Python function; what is left is an example in a docstring.
        undeclared = [] if language == "Python" else source_lines
        for line_number, line in enumerate(undeclared, start=1):
            function_match = _BODILESS_FUNCTION.search(line)
            if not function_match or line_number in measured_lines:
                continue
            line_end = _find_block_end(source_lines, line_number, line, language)
            snapshot.setdefault("functions", []).append(
                _lexical_function_entry(function_match.group(1), line_number, line_end)
            )
        snapshot["functions"] = sorted(
            snapshot.get("functions", []),
            key=lambda item: (int(item.get("lineStart", 0) or 0), str(item.get("functionName") or "")),
        )
        return snapshot, None
    except ModuleNotFoundError as error:
        language = get_metric_language(file_path)
        functions = []
        classes = []
        source_lines = split_lines(text)
        for line_number, line in enumerate(source_lines, start=1):
            class_match = re.search(
                r'\b(?:class|interface|trait|struct|record|enum)[ \t]+([A-Za-z_]\w*)',
                line,
            )
            if class_match:
                token = line[:class_match.start()].strip().split()
                raw_type = token[-1] if token else line[class_match.start():].split()[0]
                classes.append({
                    "name": class_match.group(1),
                    "type": raw_type,
                    "line": line_number,
                })
            function_match = re.search(
                r'\b(?:def|function|func|fn|sub)[ \t]+([A-Za-z_]\w*)',
                line,
            )
            if function_match:
                line_end = _find_block_end(source_lines, line_number, line, language)
                functions.append(_lexical_function_entry(function_match.group(1), line_number, line_end))
        return {
            "language": language,
            "classes": classes,
            "functions": functions,
        }, f"Metrics analyzer unavailable ({error}); lexical symbol fallback used"


def _add_graph_metrics(nodes: list[dict[str, object]], edges: list[dict[str, object]]) -> None:
    node_by_id = {str(node["id"]): node for node in nodes}
    adjacency: dict[str, set[str]] = defaultdict(set)
    reverse: dict[str, set[str]] = defaultdict(set)
    relation_counts: dict[object, int] = defaultdict(int)
    for edge in edges:
        source = str(edge["source"])
        target = str(edge["target"])
        adjacency[source].add(target)
        reverse[target].add(source)
        # An edge touches its source and its target; a self-edge counts once,
        # exactly like the per-node `source == id or target == id` test it replaces.
        relation_counts[edge["source"]] += 1
        if edge["target"] != edge["source"]:
            relation_counts[edge["target"]] += 1
    internal_ids = [str(node["id"]) for node in nodes if not node.get("external")]
    components = _tarjan(internal_ids, adjacency)
    cycle_sizes = {
        node_id: len(component)
        for component in components if len(component) > 1
        for node_id in component
    }
    for node_id, node in node_by_id.items():
        outgoing = adjacency.get(node_id, set())
        incoming = reverse.get(node_id, set())
        node["metrics"].update({
            "fanIn": len(incoming),
            "fanOut": len(outgoing),
            "degree": len(incoming | outgoing),
            "dependentCount": len(incoming),
            "cycleSize": cycle_sizes.get(node_id, 0),
            "relationCount": relation_counts.get(node_id, 0),
        })


def _first_match(reference: str, lookup: dict[str, str]) -> str | None:
    """Node id of the first candidate key of ``reference`` found in ``lookup``."""
    return next((lookup[key] for key in _normalize_reference(reference) if key in lookup), None)


def _ensure_external_node(
    reference: str,
    external_nodes: dict[str, str],
    nodes: list[dict[str, object]],
) -> str:
    """Id of the external node named by ``reference``'s first segment.

    The node is appended to ``nodes`` the first time its (case-folded) name is seen.
    """
    # Dart: `package:flutter/material.dart` is flutter. PHP: `\Exception`.
    reference = re.sub(r"^(?:package:|\\)", "", reference)
    external_key = re.split(r"[/.:\\]", reference.strip())[0] or reference.strip().split(":", 1)[0]
    target_id = external_nodes.get(external_key.lower())
    if not target_id:
        target_id = _node_id("external", external_key.lower())
        external_nodes[external_key.lower()] = target_id
        nodes.append({
            "id": target_id, "kind": "external", "label": external_key,
            "external": True, "metrics": _empty_metrics(),
        })
    return target_id


def _contains_edge(owner_id: str, symbol_id: str) -> dict[str, object]:
    return {
        "id": _node_id("edge", f"{owner_id}\0{symbol_id}\0contains"),
        "source": owner_id, "target": symbol_id, "kind": "contains",
        "confidence": "exact", "occurrences": 1,
    }


def _add_class_symbols(
    classes: list[dict[str, object]],
    relative: str,
    language: str,
    module_id: str,
    nodes: list[dict[str, object]],
    edges: list[dict[str, object]],
    symbol_lookup: dict[str, str],
) -> dict[str, str]:
    """One symbol node and one module->class contains edge per class; returns name -> id."""
    class_ids: dict[str, str] = {}
    for class_info in classes:
        name = str(class_info.get("name") or "anonymous")
        line = int(class_info.get("line", 0) or 0)
        symbol_kind = _symbol_type(str(class_info.get("type") or "class"))
        symbol_id = _node_id("symbol", f"{relative.lower()}\0{symbol_kind}\0{name}\0{line}")
        class_ids[name.lower()] = symbol_id
        nodes.append({
            "id": symbol_id, "kind": "symbol", "symbolKind": symbol_kind,
            "label": name, "relativePath": relative, "language": language,
            "external": False, "ownerId": module_id, "lineStart": line,
            "metrics": _empty_metrics(),
        })
        edges.append(_contains_edge(module_id, symbol_id))
        symbol_lookup[name.lower()] = symbol_id
    return class_ids


def _add_function_symbols(
    functions: list[dict[str, object]],
    classes: list[dict[str, object]],
    class_ids: dict[str, str],
    source_lines: list[str],
    relative: str,
    language: str,
    module_id: str,
    nodes: list[dict[str, object]],
    edges: list[dict[str, object]],
    symbol_lookup: dict[str, str],
) -> list[tuple[int, int, str]]:
    """One function/method node and its contains edge per function; returns the line ranges."""
    function_ranges: list[tuple[int, int, str]] = []
    balance = _brace_balance(source_lines)
    leaves: list[tuple[str, str]] = []
    for ordinal, function in enumerate(functions):
        name = str(function.get("functionName") or "unknown")
        qualified = str(function.get("qualifiedName") or name)
        line_start = int(function.get("lineStart", 0) or 0)
        line_end = int(function.get("lineEnd", line_start) or line_start)
        owner_id = _infer_class_owner(
            classes, class_ids, source_lines, line_start, qualified, language, balance,
        ) or module_id
        symbol_kind = "method" if owner_id != module_id else "function"
        symbol_id = _node_id(
            "symbol",
            f"{relative.lower()}\0{symbol_kind}\0{qualified}\0{line_start}\0{ordinal}",
        )
        nodes.append({
            "id": symbol_id, "kind": "symbol", "symbolKind": symbol_kind,
            "label": name, "relativePath": relative, "language": language,
            "external": False, "ownerId": owner_id,
            "lineStart": line_start, "lineEnd": line_end,
            "metrics": _empty_metrics(
                totalLines=int(function.get("lineCount", 0) or 0),
                complexity=float(function.get("complexity", 0) or 0),
                parameters=int(function.get("parameters", 0) or 0),
                nestingDepth=int(function.get("maxNestingDepth", 0) or 0),
            ),
        })
        edges.append(_contains_edge(owner_id, symbol_id))
        symbol_lookup.setdefault(name.lower(), symbol_id)
        symbol_lookup.setdefault(qualified.lower(), symbol_id)
        function_ranges.append((line_start, line_end, symbol_id))
        leaves.append((re.split(r"::|\.", name)[-1].lower(), symbol_id))
    # `add(` in the source calls `Cart::add`; a function of exactly that name goes first.
    for leaf, symbol_id in leaves:
        symbol_lookup.setdefault(leaf, symbol_id)
    return function_ranges


def _project_file_paths(root: str, target: str) -> dict[str, str]:
    """File node id -> relative path of the project's other files."""
    try:
        project_files = scan_directory_files_for_analysis(
            root, recursive=True, max_total_files=MAX_ANALYZED_FILES,
        )
    except Exception:
        project_files = []
    relatives = [_portable_relative(root, path) for path in project_files if os.path.realpath(path) != target]
    return {_node_id("file", relative): relative for relative in relatives}


def _resolve_file_edge_counts(
    text: str,
    module_id: str,
    function_ranges: list[tuple[int, int, str]],
    symbol_lookup: dict[str, str],
    local_paths: dict[str, str],
    nodes: list[dict[str, object]],
    importer_relative: str,
    language: str,
    project: ProjectImports,
) -> tuple[dict[tuple[str, str, str, str], int], dict[str, dict[str, object]]]:
    """Edge counts for one file, plus the project files it reaches.

    A call goes from its enclosing function (else the module) to a known symbol and is
    dropped when none matches. Any other relation goes from the module to a project file
    or, failing that, to an external node (appended to ``nodes``). Self-references are dropped.
    """
    external_nodes: dict[str, str] = {}
    local_nodes: dict[str, dict[str, object]] = {}
    edge_counts: dict[tuple[str, str, str, str], int] = defaultdict(int)
    enclosing: dict[int, str] = {}     # line -> the first function that holds it
    for start, end, symbol_id in function_ranges:
        for line in range(start, end + 1):
            enclosing.setdefault(line, symbol_id)
    found = _extract_targets_with_lines(text, language)
    resolved = _resolve_targets(found, module_id, importer_relative, project, _names_by_family(local_paths))
    packages = _packages_of_bases(found)
    for (relation, reference, confidence, line), (targets, beside_importer) in zip(found, resolved):
        if relation == _TAKEN_NAMES:
            continue
        if relation == "call":
            source_id = enclosing.get(line, module_id)
            target_id = _first_match(reference, symbol_lookup)
            if target_id and source_id != target_id:
                edge_counts[(source_id, target_id, relation, confidence)] += 1
            continue
        if targets and not beside_importer and confidence == "exact":
            confidence = "probable"
        outside = [] if targets else [_ensure_external_node(_external_reference(relation, reference, packages), external_nodes, nodes)]
        for target_id in targets or outside:
            if targets and target_id != module_id and target_id not in local_nodes:
                local_relative = local_paths.get(target_id, reference)
                local_nodes[target_id] = {
                    "id": target_id, "kind": "file",
                    "label": Path(local_relative).name,
                    "relativePath": local_relative,
                    "external": False, "metrics": _empty_metrics(),
                }
            if target_id != module_id:
                edge_counts[(module_id, target_id, relation, confidence)] += 1
    return edge_counts, local_nodes


def analyze_file_dependencies(
    file_path: str,
    project_root: str | None = None,
    cache_path: str | None = None,
) -> dict[str, object]:
    target = os.path.realpath(file_path)
    if not os.path.isfile(target) or not is_analyzable_file_path(target):
        raise ValueError(f"Dependency target is not an analyzable file: {file_path}")
    root = _resolve_project_root(target, project_root)
    try:
        relative = _portable_relative(root, target)
    except ValueError:
        root = os.path.dirname(target)
        relative = Path(target).name

    text, warning = _read_text(target)
    snapshot, snapshot_warning = _build_file_dependency_snapshot(target, text)
    language = str(snapshot.get("language") or get_metric_language(target))
    source_lines = split_lines(text)
    module_id = _node_id("symbol", f"{relative.lower()}\0module")
    nodes: list[dict[str, object]] = [{
        "id": module_id,
        "kind": "symbol",
        "symbolKind": "module",
        "label": Path(relative).name,
        "relativePath": relative,
        "language": language,
        "external": False,
        "lineStart": 1,
        "lineEnd": max(1, len(source_lines)),
        "metrics": _empty_metrics(totalLines=max(1, len(source_lines))),
    }]
    edges: list[dict[str, object]] = []
    symbol_lookup: dict[str, str] = {}

    classes = sorted(snapshot.get("classes", []), key=lambda item: int(item.get("line", 0) or 0))
    class_ids = _add_class_symbols(classes, relative, language, module_id, nodes, edges, symbol_lookup)
    function_ranges = _add_function_symbols(
        snapshot.get("functions", []), classes, class_ids, source_lines,
        relative, language, module_id, nodes, edges, symbol_lookup,
    )
    local_paths = _project_file_paths(root, target)
    edge_counts, local_nodes = _resolve_file_edge_counts(
        text, module_id, function_ranges, symbol_lookup, local_paths, nodes,
        relative, language, ProjectImports(root, {**local_paths, module_id: relative}),
    )
    nodes.extend(local_nodes.values())
    edges.extend(_build_edges(edge_counts))
    _add_graph_metrics(nodes, edges)

    warnings = []
    if warning:
        warnings.append(f"{relative}: {warning}")
    if snapshot_warning:
        warnings.append(f"{relative}: {snapshot_warning}")
    return {
        "schemaVersion": 2, "revision": 0, "targetType": "file",
        "targetRelativePath": relative, "nodes": nodes, "edges": edges,
        "warnings": warnings, "capabilities": CAPABILITIES, "generatedAt": "",
    }


def _normalize_reference(reference: str) -> list[str]:
    """Lookup keys for ``reference``, most specific first, in a fixed order.

    It used to be a set, so the key tried first (and so the file an ambiguous
    stem resolved to) changed with PYTHONHASHSEED from one run to the next.
    """
    value = reference.strip().replace("\\", "/")
    value = re.sub(r"^(?:crate|self|super|root)::", "", value)
    value = value.replace("::", "/")
    value = re.sub(r"^\./", "", value)
    without_suffix = value.rsplit(".", 1)[0] if "/" in value and "." in Path(value).name else value
    return list(dict.fromkeys([
        value.lower(),
        without_suffix.lower(),
        value.replace(".", "/").lower(),
        Path(value).stem.lower(),
    ]))


_IMPORT_RELATIONS = {"import", "include", "require"}
# Languages where a file only calls or extends what it imports by name.
_IMPORTS_WHAT_IT_USES = {"Python", "JavaScript", "TypeScript", "Vue", "Go", "Rust", "Dart"}
# Languages where the file that declares a base type is known, whatever its name.
_DECLARES_TYPES = {"Java", "Kotlin", "Scala", "C#", "PHP", "Swift", "Dart", "C", "C++", "Objective-C"}
# Not a relation: the names that a script takes from its imports, and the library that a piece of Dart is of.
_TAKEN_NAMES = "names"
_IS_MODULE = "\t"     # it takes nothing from nobody


def _names_by_family(relative_by_node: dict[str, str]) -> dict[str, dict[str, str]]:
    """The keys a call or a base type can match, for each group of languages that can use each other's files."""
    names: dict[str, dict[str, str]] = defaultdict(dict)
    for node_id, relative in sorted(relative_by_node.items(), key=lambda item: item[1]):
        for key in names_of_path(relative):
            names[language_family(relative)].setdefault(key, node_id)
    return names


def _names_of_files(files: Iterable[str], relative_by_node: dict[str, str]) -> dict[str, str]:
    names: dict[str, str] = {}
    for node_id in files:
        for key in names_of_file(relative_by_node.get(node_id, "")):
            names.setdefault(key, node_id)
    return names


def _names_taken(targets: Sequence[tuple], imported: dict[str, tuple[list[str], bool]], language: str) -> dict[str, list[str]]:
    """Each name that a file takes from others of the project -> the files it asks for it.

    `list(...)` is not the list.py that a package also reads, nor a name of one package the file that another has.
    """
    if language == "Python":
        listed = [(reference, reference.partition(":")[2].split(",")) for reference in imported]
    else:
        pairs = [value.split("\t", 1) for relation, value, *_rest in targets if relation == _TAKEN_NAMES]
        listed = [(reference, names.split(" ")) for reference, names in pairs]
    return {name: imported[reference][0] for reference, names in listed if reference in imported and imported[reference][0]
            for name in names}


def _packages_of_bases(targets: Sequence[tuple]) -> dict[str, str]:
    """Each name that a script imports -> the module: `implements OnInit` is of @angular/core, not of a package OnInit."""
    pairs = [value.split("\t", 1) for relation, value, *_rest in targets if relation == _TAKEN_NAMES]
    return {name: reference for reference, names in pairs for name in names.split(" ") if name}


def _external_reference(relation: str, reference: str, packages: dict[str, str]) -> str:
    return reference if relation in _IMPORT_RELATIONS else packages.get(reference.split(".", 1)[0], reference)


def _file_of_base(reference: str, source_id: str, taken: dict[str, list[str]], project: ProjectImports) -> str | None:
    """The file of a base type that a script takes from another whose name is not that one: `PageComponent` from
    './page.component'."""
    files = [node_id for node_id in taken.get(reference.split(".", 1)[0], ()) if node_id != source_id]
    spelled = re.split(r"[.:\\/]", reference)[-1].lower()
    direct = next((node_id for node_id in files if spelled_together(project.path_by_node.get(node_id, "")) == spelled), None)
    return (direct or project.passed_on(files, source_id, [f"{spelled}{SPELLED_TOGETHER}"])
            or (files[0] if files else None))


def _resolve_targets(
    targets: Sequence[tuple],
    source_id: str,
    importer: str,
    project: ProjectImports,
    names_by_family: dict[str, dict[str, str]],
) -> list[tuple[list[str], bool]]:
    """(the files each target of one file reaches, whether that is certain).

    What the rules of its language say of an import is final. A call or a base type is only
    a name: it is the file with that name among the imported ones and those that they export again,
    or among those of the language where nothing has to be imported (Java's own package, C).
    """
    imported = {
        reference: project.files_of(reference, importer)
        for relation, reference, *_rest in targets if relation in _IMPORT_RELATIONS
    }
    language = get_metric_language(importer)
    # A script without a single import shares its names with the page's other scripts, unless it is a module: `new Error(` of
    # an util.js that only exports is no error.js.
    is_module = language != "JavaScript" or bool(imported) or any(target[:2] == (_TAKEN_NAMES, _IS_MODULE) for target in targets)
    if language in _IMPORTS_WHAT_IT_USES and is_module:
        used = [files for files, _certain in imported.values()]
        if language == "Dart":
            used += [project.files_of(value.partition("\t")[0], importer)[0]
                     for relation, value, *_rest in targets if relation == _TAKEN_NAMES]
        reached = dict.fromkeys(node_id for files in used for node_id in files)
        reached.pop(source_id, None)
        names = _names_of_files(reached, project.path_by_node)
        automatic = project.used_without_import(importer, language)
    else:
        reached, automatic, names = {}, {}, names_by_family.get(language_family(importer), {})
    # In Go `errors.New` is of the imported package and not of the errors.go beside it.
    packages = {go_package_name(reference): files for reference, (files, _certain) in imported.items()} if language == "Go" else {}
    names.update({name: files[0] for name, files in packages.items() if files and files[0] != source_id})
    taken = _names_taken(targets, imported, language)
    # `core.log(` after `local core = require("core")` is not of another core.lua.
    required = {name: imported.get(reference, ([], True))[0] for name, reference in _packages_of_bases(targets).items()} if language == "Lua" else {}
    reached_by = {reference: files for reference, (files, _certain) in imported.items()}
    if language == "Dart":
        reached_by[""] = list(reached)
    resolved: list[tuple[list[str], bool]] = []
    for relation, reference, *_rest in targets:
        if relation in _IMPORT_RELATIONS:
            resolved.append(imported[reference])
        elif relation != "call" and is_file_name(reference, importer):     # GDScript: extends "res://base.gd"
            resolved.append(project.files_of(reference, importer))
        elif language == "GDScript" and (relation != "call" or project.shared_name(reference, importer)):
            base = project.shared_name(reference, importer)     # none: `extends Control` is Godot's, not a control.gd
            resolved.append(([base] if base else [], True))
        elif relation == "call" and language in _CALLS_WHAT_IS_DECLARED:
            called = project.file_of_call(reference, importer, reached_by)
            resolved.append(([called] if called else [], True))
        elif relation != "call" and language in _DECLARES_TYPES:
            base = project.file_of_type(reference, importer, reached_by)
            if not base and language == "Dart":
                keys = _normalize_reference(reference)
                base = _first_match(reference, names) or project.passed_on(list(reached), source_id, keys)
            resolved.append(([base] if base else [], True))
        elif language == "Erlang" and reference.endswith(":"):
            module = project.shared_name(reference[:-1], importer)
            resolved.append(([module] if module else [], True))
        else:
            target_id = _first_match(reference, names)
            name = reference.split(".", 1)[0]
            if not target_id and name.lower() not in packages:
                target_id = _first_match(reference, automatic)
            behind = list(reached) if language == "Dart" else taken.get(name)
            if not target_id and behind:
                target_id = project.passed_on(
                    behind, source_id, _normalize_reference(reference), name if language == "Dart" and relation == "call" else "")
            if target_id and not is_module and name in _OF_A_PAGE and not project.has_of_script(target_id, name, is_called=name == reference):
                target_id = None
            if name in required and target_id not in required[name]:
                target_id = None
            if not target_id and relation != "call":
                target_id = _file_of_base(reference, source_id, taken, project)
            resolved.append(([target_id] if target_id else [], True))
    return resolved


def _tarjan(nodes: Iterable[str], adjacency: dict[str, set[str]]) -> list[list[str]]:
    """Strongly connected components. Iterative: a chain of imports can be longer than Python's call depth."""
    index = 0
    stack: list[str] = []
    indices: dict[str, int] = {}
    lowlink: dict[str, int] = {}
    on_stack: set[str] = set()
    components: list[list[str]] = []

    for root in nodes:
        if root in indices:
            continue
        indices[root] = lowlink[root] = index
        index += 1
        stack.append(root)
        on_stack.add(root)
        path = [(root, iter(adjacency.get(root, ())))]
        while path:
            node, targets = path[-1]
            descended = False
            for target in targets:
                if target not in indices:
                    indices[target] = lowlink[target] = index
                    index += 1
                    stack.append(target)
                    on_stack.add(target)
                    path.append((target, iter(adjacency.get(target, ()))))
                    descended = True
                    break
                if target in on_stack:
                    lowlink[node] = min(lowlink[node], indices[target])
            if descended:
                continue
            path.pop()
            if path:
                parent = path[-1][0]
                lowlink[parent] = min(lowlink[parent], lowlink[node])
            if lowlink[node] == indices[node]:
                component = []
                while stack:
                    current = stack.pop()
                    on_stack.remove(current)
                    component.append(current)
                    if current == node:
                        break
                components.append(component)
    return components


def _load_cache(cache_path: str | None) -> dict[str, object]:
    if not cache_path:
        return {"version": CACHE_VERSION, "files": {}}
    try:
        payload = json.loads(Path(cache_path).read_text(encoding="utf-8"))
        if payload.get("version") == CACHE_VERSION and isinstance(payload.get("files"), dict):
            return payload
    except (OSError, ValueError, TypeError):
        pass
    return {"version": CACHE_VERSION, "files": {}}


def _write_cache(cache_path: str | None, cache: dict[str, object]) -> None:
    if not cache_path:
        return
    target = Path(cache_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(target.suffix + ".tmp")
    temporary.write_text(json.dumps(cache, separators=(",", ":")), encoding="utf-8")
    temporary.replace(target)


def _load_refresh_request(root: str, request_path: str | None) -> dict[str, object] | None:
    if not request_path:
        return None
    try:
        payload = json.loads(Path(request_path).read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError) as error:
        raise ValueError(f"Invalid dependency refresh request: {error}") from error

    normalized: dict[str, object] = {
        "sourceRevision": int(payload.get("sourceRevision", 0)),
        "forceFullScan": bool(payload.get("forceFullScan", False)),
    }
    for key in ("changedFiles", "addedFiles", "removedFiles"):
        paths: list[str] = []
        for candidate in payload.get(key, []):
            resolved = os.path.realpath(str(candidate))
            if os.path.commonpath([root, resolved]) != root:
                raise ValueError(f"Dependency refresh path escapes analysis root: {candidate}")
            paths.append(resolved)
        normalized[key] = paths
    return normalized


# A rebase or a checkout there and back leaves a file away for less than this.
AWAY_SECONDS = 2.0


def _wait_for_files(file_paths: list[str]) -> None:
    """Waits a moment for the files that are not there: they came back the same, and nobody would ask again."""
    until = time.monotonic() + AWAY_SECONDS
    while not all(os.path.exists(file_path) for file_path in file_paths) and time.monotonic() < until:
        time.sleep(0.1)


def _wait_for_texts(texts: ProjectTexts) -> None:
    until = time.monotonic() + AWAY_SECONDS
    while not texts.are_back() and time.monotonic() < until:
        time.sleep(0.1)


# An antivirus of Windows holds a file that was just written for less than this.
LOCKED_SECONDS = 0.5


def _wait_for_locks(file_paths: list[str]) -> None:
    """Waits a moment for the files that are there and cannot be read. Not for one of another user, which never can."""
    waiting = [file_path for file_path in file_paths if os.access(file_path, os.R_OK)]
    until = time.monotonic() + LOCKED_SECONDS
    while waiting and time.monotonic() < until:
        waiting = [file_path for file_path in waiting if _read_text(file_path)[1] not in (None, _NOT_UTF8)]
        if waiting:
            time.sleep(0.05)


TargetTuple = Tuple[str, str, str]


def _resolve_scan_set(
    root: str,
    recursive: bool,
    refresh: dict[str, object] | None,
    cached_files: dict[str, object],
    unread: list[str],
) -> tuple[dict[str, str], set[str], set[str]]:
    """Files to put in the graph (relative -> absolute), the ones that must be re-read, and the ones to read later.

    A full scan re-reads everything; an incremental refresh starts from the cached
    files, drops the removed ones and re-reads the changed and added ones, and those
    the last run could not (``unread``). Only the request says that a file is gone:
    a rebase takes files away and brings them back the same, which is no change for
    anybody, so one that is not there now keeps what is known of it.
    """
    files_by_relative: dict[str, str] = {}
    refresh_relative: set[str] = set()
    missing: set[str] = set()
    full_scan = refresh is None or bool(refresh.get("forceFullScan")) or not cached_files

    if full_scan:
        files = scan_directory_files_for_analysis(
            root,
            recursive=recursive,
            max_total_files=MAX_ANALYZED_FILES,
            on_limit=emit_file_limit,
        )
        files_by_relative = {_portable_relative(root, file_path): file_path for file_path in files}
        refresh_relative = set(files_by_relative)
    else:
        for relative in cached_files:
            files_by_relative[relative] = os.path.realpath(os.path.join(root, relative))
        removed = {_portable_relative(root, str(file_path)) for file_path in refresh.get("removedFiles", [])}
        for relative in removed:
            files_by_relative.pop(relative, None)
        still_unread = [os.path.join(root, relative) for relative in unread if relative not in removed]
        to_read = [str(file_path) for key in ("changedFiles", "addedFiles") for file_path in refresh.get(key, [])]
        _wait_for_files(to_read)
        for file_path in [*to_read, *still_unread]:
            relative = _portable_relative(root, file_path)
            if is_analyzable_file_path(file_path):
                files_by_relative[relative] = file_path
                refresh_relative.add(relative)
            elif not os.path.exists(file_path):
                missing.add(relative)

    return files_by_relative, refresh_relative, missing


def _cached_targets(cached_entry: object, language: str) -> tuple[list[TargetTuple], bool, str, int] | None:
    """(targets, parserAvailable, hash, totalLines) from a usable cache entry, else None."""
    usable = (
        isinstance(cached_entry, dict)
        and cached_entry.get("language") == language
        and isinstance(cached_entry.get("targets"), list)
        and isinstance(cached_entry.get("totalLines"), int)
    )
    if not usable:
        return None
    targets = [tuple(item) for item in cached_entry["targets"] if isinstance(item, list) and len(item) == 3]
    parser_available = bool(cached_entry.get("parserAvailable"))
    content_hash = str(cached_entry.get("hash", ""))
    total_lines = int(cached_entry.get("totalLines", 0))
    return targets, parser_available, content_hash, total_lines


def _extract_file_targets(source: tuple[str, str]) -> tuple[list[TargetTuple], bool, str, int, str | None]:
    """Read one file (path, language) and extract its (sorted, de-duplicated) dependency targets.

    The last value says what was wrong with its text, if anything.
    """
    file_path, language = source
    text, warning = _read_text(file_path)
    content_hash = text_hash(text)
    parser_available, structured_targets = _extract_structured_targets(language, text)
    targets = sorted({
        target
        for target in [*structured_targets, *_extract_targets(text, language, between_files=True)]
    })
    total_lines = len(split_lines(text))
    return targets, parser_available, content_hash, total_lines, warning


def _file_node(node_id: str, relative: str, language: str, total_lines: int) -> dict[str, object]:
    return {
        "id": node_id,
        "kind": "file",
        "label": Path(relative).name,
        "relativePath": relative,
        "language": language,
        "external": False,
        "metrics": _empty_metrics(totalLines=total_lines),
    }


def _resolve_edge_counts(
    parsed: list[str],
    extracted_by_node: dict[str, list[TargetTuple]],
    nodes: list[dict[str, object]],
    project: ProjectImports,
) -> dict[tuple[str, str, str, str], int]:
    """Resolve every target to a file node or an external node (appended to ``nodes``).

    Self-references are dropped. A call that names no project file is
    dropped, as in file scope: ``this(``, ``String(`` or a local helper is not an
    external package (DEPGRAPH-2).
    """
    edge_counts: dict[tuple[str, str, str, str], int] = defaultdict(int)
    external_nodes: dict[str, str] = {}
    names_by_family = _names_by_family(project.path_by_node)
    for source_id in parsed:
        targets_of_file = extracted_by_node[source_id]
        resolved = _resolve_targets(
            targets_of_file, source_id, project.path_by_node[source_id], project, names_by_family)
        packages = _packages_of_bases(targets_of_file)
        for (relation, reference, confidence), (targets, beside_importer) in zip(targets_of_file, resolved):
            if relation == _TAKEN_NAMES:
                continue
            if not targets and relation != "call":
                targets = [_ensure_external_node(_external_reference(relation, reference, packages), external_nodes, nodes)]
            elif not beside_importer and confidence == "exact":
                confidence = "probable"
            for target_id in targets:
                if target_id != source_id:
                    edge_counts[(source_id, target_id, relation, confidence)] += 1
    return edge_counts


_CONFIDENCE_ORDER = ("exact", "probable", "ambiguous")


def _build_edges(edge_counts: dict[tuple[str, str, str, str], int]) -> list[dict[str, object]]:
    """One edge per source, target and kind, which make its id: found with two confidences, the better one stays."""
    edges: list[dict[str, object]] = []
    by_id: dict[str, dict[str, object]] = {}
    for (source, target, kind, confidence), occurrences in edge_counts.items():
        edge_id = _node_id("edge", f"{source}\0{target}\0{kind}")
        known = by_id.get(edge_id)
        if known:
            known["occurrences"] += occurrences
            known["confidence"] = min(known["confidence"], confidence, key=_CONFIDENCE_ORDER.index)
            continue
        edges.append({
            "id": edge_id,
            "source": source,
            "target": target,
            "kind": kind,
            "confidence": confidence,
            "occurrences": occurrences,
        })
        by_id[edge_id] = edges[-1]
    return edges


def analyze_dependencies(
    directory_path: str,
    recursive: bool = False,
    cache_path: str | None = None,
    refresh_request_path: str | None = None,
) -> dict[str, object]:
    root = os.path.realpath(directory_path)
    refresh = _load_refresh_request(root, refresh_request_path)
    file_nodes: dict[str, dict[str, object]] = {}
    warnings: list[str] = []
    parser_availability: dict[str, bool] = {}
    cache = _load_cache(cache_path)
    cached_files = cache["files"] if cache.get("root") == root else {}
    next_cached_files: dict[str, object] = {}
    extracted_by_node: dict[str, list[TargetTuple]] = {}
    relative_by_node: dict[str, str] = {}
    files_by_relative, refresh_relative, missing = _resolve_scan_set(
        root, recursive, refresh, cached_files, cache.get("unread", []))

    files = [
        (relative, file_path, get_metric_language(file_path))
        for relative, file_path in sorted(files_by_relative.items())
    ]
    cached_by_file = {
        relative: None if relative in refresh_relative else _cached_targets(cached_files.get(relative), language)
        for relative, _file_path, language in files
    }
    read_now = map_in_order(_extract_file_targets, [
        (file_path, language) for relative, file_path, language in files if cached_by_file[relative] is None
    ])

    def add_file(relative: str, language: str, extracted: Sequence) -> None:
        # The exact path: `Util.ts` and `util.ts` are two files (DEPGRAPH-10).
        node_id = _node_id("file", relative)
        targets, parser_available, content_hash, total_lines = extracted
        parser_availability.setdefault(language, parser_available)
        extracted_by_node[node_id] = targets
        next_cached_files[relative] = {
            "hash": content_hash,
            "language": language,
            "parserAvailable": parser_available,
            "targets": [list(item) for item in targets],
            "totalLines": total_lines,
        }
        file_nodes[node_id] = _file_node(node_id, relative, language, total_lines)
        relative_by_node[node_id] = relative

    locked: list[tuple[str, str, str]] = []
    for relative, file_path, language in files:
        cached = cached_by_file[relative]
        if cached is None:
            *cached, warning = next(read_now)
            if warning and not os.path.exists(file_path):
                missing.add(relative)
                cached = _cached_targets(cached_files.get(relative), language) or cached
            elif warning == _NOT_UTF8:
                warnings.append(f"{relative}: {warning}")
            elif warning:
                locked.append((relative, file_path, language))
        add_file(relative, language, cached)
    # One that the last run could not read either is not waited for in each save.
    _wait_for_locks([file_path for relative, file_path, _language in locked if relative not in cache.get("unread", [])])
    for relative, file_path, language in locked:
        *extracted, warning = _extract_file_targets((file_path, language))
        if warning:
            warnings.append(f"{relative}: {warning}")
        if warning and warning != _NOT_UTF8:
            missing.add(relative)     # the next run reads it
        add_file(relative, language, extracted)

    for is_last in (False, True):
        texts = ProjectTexts(root, {relative: str(entry["hash"]) for relative, entry in next_cached_files.items()})
        nodes = list(file_nodes.values())
        edge_counts = _resolve_edge_counts(
            list(file_nodes), extracted_by_node, nodes, ProjectImports(root, relative_by_node, texts))
        if is_last or not texts.others:
            break
        # They are away for a moment, or changed and the next request says it.
        _wait_for_texts(texts)
        for relative in sorted(texts.others):
            file_path, language = files_by_relative[relative], get_metric_language(relative)
            *extracted, warning = _extract_file_targets((file_path, language))
            if warning in (None, _NOT_UTF8):
                add_file(relative, language, extracted)
            else:
                missing.add(relative)
    edges = _build_edges(edge_counts)
    _add_graph_metrics(nodes, edges)

    for language, available in parser_availability.items():
        if not available:
            warnings.append(f"{language}: structured parser unavailable; lexical adapter used")

    _write_cache(cache_path, {
        "version": CACHE_VERSION,
        "root": root,
        "files": next_cached_files,
        **({"unread": sorted(missing)} if missing else {}),
    })

    return {
        "schemaVersion": 2,
        "revision": 0,
        "targetType": "directory",
        "targetRelativePath": "",
        "nodes": nodes,
        "edges": edges,
        "warnings": sorted(set(warnings)),
        "capabilities": CAPABILITIES,
        "generatedAt": "",
    }
