#!/usr/bin/env python3
"""
Class Counter Analyzer

This script analyzes a file and counts the number of class declarations.
It supports multiple programming languages with comprehensive pattern matching.
Imported by utils/file_analysis_engine.py; it has no command line of its own.
"""

from __future__ import annotations

import os
import re
from bisect import bisect_left
from typing import Any

from source_text import read_source_text
from vue_script import find_vue_script


# Python: dataclasses first (they would otherwise also match the plain class pattern)
_PYTHON_DATACLASS_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*@dataclass\s*\n\s*class\s+(\w+)', 'dataclass'),
    (r'^\s*@dataclasses\.dataclass\s*\n\s*class\s+(\w+)', 'dataclass'),
]

# JavaScript/TypeScript classes, interfaces, types
_JS_TS_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*export\s+class\s+(\w+)', 'exported_class'),
    (r'^\s*export\s+default\s+class\s+(\w+)', 'default_class'),
    (r'^\s*abstract\s+class\s+(\w+)', 'abstract_class'),
    (r'^\s*interface\s+(\w+)', 'interface'),
    (r'^\s*export\s+interface\s+(\w+)', 'exported_interface'),
    (r'^\s*type\s+(\w+)\s*=', 'type_alias'),
    (r'^\s*export\s+type\s+(\w+)\s*=', 'exported_type'),
    (r'^\s*enum\s+(\w+)', 'enum'),
    (r'^\s*export\s+enum\s+(\w+)', 'exported_enum'),
    (r'^\s*const\s+enum\s+(\w+)', 'const_enum'),
    (r'^\s*declare\s+class\s+(\w+)', 'declare_class'),
    (r'^\s*declare\s+interface\s+(\w+)', 'declare_interface'),
]

# Java classes, interfaces, enums, annotations, records
_JAVA_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*public\s+class\s+(\w+)', 'public_class'),
    (r'^\s*private\s+class\s+(\w+)', 'private_class'),
    (r'^\s*protected\s+class\s+(\w+)', 'protected_class'),
    (r'^\s*package\s+class\s+(\w+)', 'package_class'),
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*public\s+interface\s+(\w+)', 'public_interface'),
    (r'^\s*private\s+interface\s+(\w+)', 'private_interface'),
    (r'^\s*protected\s+interface\s+(\w+)', 'protected_interface'),
    (r'^\s*interface\s+(\w+)', 'interface'),
    (r'^\s*public\s+enum\s+(\w+)', 'public_enum'),
    (r'^\s*private\s+enum\s+(\w+)', 'private_enum'),
    (r'^\s*protected\s+enum\s+(\w+)', 'protected_enum'),
    (r'^\s*enum\s+(\w+)', 'enum'),
    (r'^\s*@interface\s+(\w+)', 'annotation'),
    (r'^\s*public\s+@interface\s+(\w+)', 'public_annotation'),
    (r'^\s*abstract\s+class\s+(\w+)', 'abstract_class'),
    (r'^\s*public\s+abstract\s+class\s+(\w+)', 'public_abstract_class'),
    (r'^\s*final\s+class\s+(\w+)', 'final_class'),
    (r'^\s*public\s+final\s+class\s+(\w+)', 'public_final_class'),
    (r'^\s*public\s+record\s+(\w+)', 'public_record'),
    (r'^\s*record\s+(\w+)', 'record'),
]

# Scala classes, objects, traits, case classes
_SCALA_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*abstract\s+class\s+(\w+)', 'abstract_class'),
    (r'^\s*case\s+class\s+(\w+)', 'case_class'),
    (r'^\s*sealed\s+class\s+(\w+)', 'sealed_class'),
    (r'^\s*final\s+class\s+(\w+)', 'final_class'),
    (r'^\s*object\s+(\w+)', 'object'),
    (r'^\s*case\s+object\s+(\w+)', 'case_object'),
    (r'^\s*trait\s+(\w+)', 'trait'),
    (r'^\s*sealed\s+trait\s+(\w+)', 'sealed_trait'),
    (r'^\s*type\s+(\w+)\s*=', 'type_alias'),
    (r'^\s*implicit\s+class\s+(\w+)', 'implicit_class'),
    (r'^\s*implicit\s+object\s+(\w+)', 'implicit_object'),
]

# C++ classes, structs, unions, templates
_ATTRIBUTES = r'(?:\[\[[^\]\n]*\]\]\s*)*'            # `class [[nodiscard]] A {`
_CPP_PATTERNS: list[tuple[str, str]] = [
    (rf'^\s*class\s+{_ATTRIBUTES}(\w+)', 'class'),
    (rf'^\s*struct\s+{_ATTRIBUTES}(\w+)', 'struct'),
    (rf'^\s*union\s+{_ATTRIBUTES}(\w+)', 'union'),
    (rf'^\s*template\s*<.*>[ \t]*class\s+{_ATTRIBUTES}(\w+)', 'template_class'),
    (rf'^\s*template\s*<.*>[ \t]*struct\s+{_ATTRIBUTES}(\w+)', 'template_struct'),
    (r'^\s*namespace\s+(\w+)', 'namespace'),
    (r'^\s*enum\s+class\s+(\w+)', 'enum_class'),
    (r'^\s*enum\s+struct\s+(\w+)', 'enum_struct'),
    (r'^\s*enum\s+(\w+)', 'enum'),
    (r'^\s*typedef\s+(?:class|struct|enum|union)\s+(\w+)', 'typedef_class'),
    (r'^\s*typedef\s+(?:struct|enum|union)\s*(?={)', 'typedef_unnamed'),
]

# C# classes, interfaces, structs, enums, delegates, records
_CSHARP_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*public\s+class\s+(\w+)', 'public_class'),
    (r'^\s*private\s+class\s+(\w+)', 'private_class'),
    (r'^\s*protected\s+class\s+(\w+)', 'protected_class'),
    (r'^\s*internal\s+class\s+(\w+)', 'internal_class'),
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*public\s+interface\s+(\w+)', 'public_interface'),
    (r'^\s*private\s+interface\s+(\w+)', 'private_interface'),
    (r'^\s*protected\s+interface\s+(\w+)', 'protected_interface'),
    (r'^\s*internal\s+interface\s+(\w+)', 'internal_interface'),
    (r'^\s*interface\s+(\w+)', 'interface'),
    (r'^\s*public\s+struct\s+(\w+)', 'public_struct'),
    (r'^\s*private\s+struct\s+(\w+)', 'private_struct'),
    (r'^\s*protected\s+struct\s+(\w+)', 'protected_struct'),
    (r'^\s*internal\s+struct\s+(\w+)', 'internal_struct'),
    (r'^\s*struct\s+(\w+)', 'struct'),
    (r'^\s*public\s+enum\s+(\w+)', 'public_enum'),
    (r'^\s*private\s+enum\s+(\w+)', 'private_enum'),
    (r'^\s*protected\s+enum\s+(\w+)', 'protected_enum'),
    (r'^\s*internal\s+enum\s+(\w+)', 'internal_enum'),
    (r'^\s*enum\s+(\w+)', 'enum'),
    (r'^\s*public\s+delegate\s+\w+\s+(\w+)', 'public_delegate'),
    (r'^\s*delegate\s+\w+\s+(\w+)', 'delegate'),
    (r'^\s*public\s+record\s+(\w+)', 'public_record'),
    (r'^\s*record\s+(\w+)', 'record'),
    (r'^\s*abstract\s+class\s+(\w+)', 'abstract_class'),
    (r'^\s*sealed\s+class\s+(\w+)', 'sealed_class'),
    (r'^\s*static\s+class\s+(\w+)', 'static_class'),
]

# Ruby classes, modules
_RUBY_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*module\s+(\w+)', 'module'),
    (r'^\s*class\s+<<\s*(\w+)', 'singleton_class'),
]

# PHP classes, interfaces, traits
_PHP_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*abstract\s+class\s+(\w+)', 'abstract_class'),
    (r'^\s*final\s+class\s+(\w+)', 'final_class'),
    (r'^\s*interface\s+(\w+)', 'interface'),
    (r'^\s*trait\s+(\w+)', 'trait'),
    (r'^\s*enum\s+(\w+)', 'enum'),
]

# Swift classes, structs, protocols, enums (`class func` and `class var` are members)
_SWIFT_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(?!(?:func|var|let|subscript)\b)(\w+)', 'class'),
    (r'^\s*struct\s+(\w+)', 'struct'),
    (r'^\s*protocol\s+(\w+)', 'protocol'),
    (r'^\s*enum\s+(\w+)', 'enum'),
    (r'^\s*actor\s+(\w+)', 'actor'),
    (r'^\s*extension\s+(\w+)', 'extension'),
    (r'^\s*public\s+class\s+(?!(?:func|var|let|subscript)\b)(\w+)', 'public_class'),
    (r'^\s*private\s+class\s+(?!(?:func|var|let|subscript)\b)(\w+)', 'private_class'),
    (r'^\s*internal\s+class\s+(?!(?:func|var|let|subscript)\b)(\w+)', 'internal_class'),
    (r'^\s*open\s+class\s+(?!(?:func|var|let|subscript)\b)(\w+)', 'open_class'),
    (r'^\s*final\s+class\s+(?!(?:func|var|let|subscript)\b)(\w+)', 'final_class'),
]

# Go structs, interfaces, types
_GO_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*type\s+(\w+)\s+struct', 'struct'),
    (r'^\s*type\s+(\w+)\s+interface', 'interface'),
    (r'^\s*type\s+(\w+)\s+\w+', 'type_alias'),
]

# Rust structs, enums, traits, impl blocks
_RUST_PATTERNS: list[tuple[str, str]] = [
    # Type declarations only, with any visibility (`pub`, `pub(crate)`): an `impl` block adds
    # methods to a type declared elsewhere, so counting it would count the type twice.
    (r'^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+(\w+)', 'struct'),
    (r'^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+(\w+)', 'enum'),
    (r'^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+(\w+)', 'trait'),
    (r'^\s*(?:pub(?:\([^)]*\))?\s+)?union\s+(\w+)', 'union'),
]

# Dart classes (with Dart 3 modifiers), mixins, enums, named extensions
_DART_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*(?:(?:abstract|base|final|interface|sealed|mixin)\s+)*class\s+(\w+)', 'class'),
    (r'^\s*(?:base\s+)?mixin\s+(?!class\b)(\w+)', 'mixin'),
    (r'^\s*enum\s+(\w+)', 'enum'),
    (r'^\s*extension\s+(?!on\b)(\w+)', 'extension'),
]

# PowerShell 5+ classes and enums (keywords are case-insensitive)
_POWERSHELL_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*enum\s+(\w+)', 'enum'),
]

# R: S4, Reference and R6 class generators
_R_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*setClass\s*\(\s*["\'](\w+)', 's4_class'),
    (r'^\s*[\w.]+\s*(?:<-|=)\s*setRefClass\s*\(\s*["\']([\w.]+)', 'reference_class'),
    (r'^\s*([\w.]+)\s*(?:<-|=)\s*(?:R6::)?R6Class\s*\(', 'r6_class'),
]

# Shell has no classes: the empty list keeps it a supported extension.
_SHELL_PATTERNS: list[tuple[str, str]] = []

# Kotlin classes, interfaces, objects, data classes
_KOTLIN_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*data\s+class\s+(\w+)', 'data_class'),
    (r'^\s*sealed\s+class\s+(\w+)', 'sealed_class'),
    (r'^\s*abstract\s+class\s+(\w+)', 'abstract_class'),
    (r'^\s*open\s+class\s+(\w+)', 'open_class'),
    (r'^\s*final\s+class\s+(\w+)', 'final_class'),
    (r'^\s*interface\s+(\w+)', 'interface'),
    (r'^\s*object\s+(\w+)', 'object'),
    (r'^\s*enum\s+class\s+(\w+)', 'enum_class'),
    (r'^\s*annotation\s+class\s+(\w+)', 'annotation_class'),
    (r'^\s*inline\s+class\s+(\w+)', 'inline_class'),
    (r'^\s*value\s+class\s+(\w+)', 'value_class'),
    (r'^\s*(?:(?:inner|private|internal|open|abstract)[ \t]+){0,3}class[ \t]+`([^`\n]+)`', 'class'),
]

# Objective-C classes, protocols, categories
_OBJC_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*@interface\s+(\w+)', 'interface'),
    (r'^\s*@implementation\s+(\w+)', 'implementation'),
    (r'^\s*@protocol\s+(\w+)', 'protocol'),
    (r'^\s*@interface\s+(\w+)\s*\((\w+)\)', 'category'),
]

# Lua "classes" (tables with metatables, modules)
_LUA_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*local\s+(\w+)\s*=\s*\{\}', 'table_class'),
    (r'^\s*(\w+)\s*=\s*\{\}', 'global_table'),
    (r'^\s*function\s+(\w+):new', 'class_constructor'),
    (r'^\s*local\s+(\w+)\s*=\s*class\(', 'class_declaration'),
]

# Erlang modules, records
_ERLANG_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*-module\s*\(\s*(\w+)', 'module'),
    (r'^\s*-record\s*\(\s*(\w+)', 'record'),
    (r'^\s*-behaviour\s*\(\s*(\w+)', 'behaviour'),
    (r'^\s*-behavior\s*\(\s*(\w+)', 'behavior'),
]

# Perl packages, modules
_PERL_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*package\s+(\w+(?:::\w+)*)', 'package'),
    (r'^\s*use\s+Moose;.*?package\s+(\w+)', 'moose_class'),
    (r'^\s*use\s+Mouse;.*?package\s+(\w+)', 'mouse_class'),
]

# C files - detect structs and typedefs as "classes"
_C_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*typedef\s+struct\s+(\w+)', 'typedef_struct'),
    (r'^\s*struct\s+(\w+)\s*{', 'struct'),
    (r'^\s*typedef\s+enum\s+(\w+)', 'typedef_enum'),
    (r'^\s*enum\s+(\w+)\s*{', 'enum'),
    (r'^\s*typedef\s+union\s+(\w+)', 'typedef_union'),
    (r'^\s*union\s+(\w+)\s*{', 'union'),
    (r'^\s*typedef\s+.*\s+(\w+);', 'typedef'),
    # `typedef struct {`, unless the pattern above has it, all on one line
    (r'^\s*typedef\s+(?:struct|enum|union)\s*(?={)(?!.*\s\w+;)', 'typedef_unnamed'),
]

# Solidity contracts (equivalent to classes)
_SOLIDITY_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*contract\s+(\w+)', 'contract'),
    (r'^\s*interface\s+(\w+)', 'interface'),
    (r'^\s*library\s+(\w+)', 'library'),
    (r'^\s*abstract\s+contract\s+(\w+)', 'abstract_contract'),
]

# Fortran types (equivalent to classes/structs)
_FORTRAN_PATTERNS: list[tuple[str, str]] = [
    # `type, extends(shape), public :: circle`, `type :: point`, `type point`; not the `type is (integer)` of a
    # `select type`, nor `module procedure add` and `module subroutine s(a)`, which name a procedure.
    # An `&` goes on in the next line; each blank has one way to be read, and the length a limit, or a file of `&` hangs.
    (r'^\s*type[ \t]*(?:,(?:[^:\n&]|&(?:[ \t]*(?:![^\n]*)?\n)?){0,2000})?::[ \t]*(\w+)', 'type'),
    (r'^\s*type[ \t]+(\w+)[ \t]*(?=[!;\n]|$)', 'type'),
    (r'^\s*module[ \t]+(\w+)[ \t]*(?=[!;\n]|$)', 'module'),
    (r'^\s*interface[ \t]+(\w+)', 'interface'),
]

# GDScript classes and class_name declarations
_GDSCRIPT_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*class_name\s+(\w+)', 'class_name'),
    (r'^\s*extends\s+(\w+)', 'extends'),
    (r'^\s*enum\s+(\w+)', 'enum'),
]

# Vue.js files - extract classes from <script> blocks
_VUE_PATTERNS: list[tuple[str, str]] = [
    (r'^\s*class\s+(\w+)', 'class'),
    (r'^\s*export\s+class\s+(\w+)', 'exported_class'),
    (r'^\s*export\s+default\s+class\s+(\w+)', 'default_class'),
    (r'^\s*abstract\s+class\s+(\w+)', 'abstract_class'),
    (r'^\s*interface\s+(\w+)', 'interface'),
    (r'^\s*export\s+interface\s+(\w+)', 'exported_interface'),
    (r'^\s*type\s+(\w+)\s*=', 'type_alias'),
    (r'^\s*export\s+type\s+(\w+)\s*=', 'exported_type'),
    (r'^\s*enum\s+(\w+)', 'enum'),
    (r'^\s*export\s+enum\s+(\w+)', 'exported_enum'),
]

# Extension -> (ordered patterns, re flags). Order of extensions and patterns is the
# order of the former if/elif chain; .py and .vue are special-cased in analyze_classes.
_CLASS_PATTERN_ARMS: list[tuple[list[str], list[tuple[str, str]], int]] = [
    (['.js', '.ts', '.jsx', '.tsx'], _JS_TS_PATTERNS, re.MULTILINE),
    (['.java'], _JAVA_PATTERNS, re.MULTILINE),
    (['.scala', '.sc'], _SCALA_PATTERNS, re.MULTILINE),
    (['.cpp', '.cc', '.cxx', '.h', '.hpp'], _CPP_PATTERNS, re.MULTILINE),
    (['.cs'], _CSHARP_PATTERNS, re.MULTILINE),
    (['.rb'], _RUBY_PATTERNS, re.MULTILINE),
    (['.php', '.phtml', '.php3', '.php4', '.php5', '.phps'], _PHP_PATTERNS, re.MULTILINE),
    (['.swift'], _SWIFT_PATTERNS, re.MULTILINE),
    (['.go'], _GO_PATTERNS, re.MULTILINE),
    (['.rs'], _RUST_PATTERNS, re.MULTILINE),
    (['.kt', '.kts'], _KOTLIN_PATTERNS, re.MULTILINE),
    (['.m', '.mm'], _OBJC_PATTERNS, re.MULTILINE),
    (['.lua'], _LUA_PATTERNS, re.MULTILINE),
    (['.erl', '.hrl'], _ERLANG_PATTERNS, re.MULTILINE),
    (['.pl', '.pm', '.pod', '.t'], _PERL_PATTERNS, re.MULTILINE | re.DOTALL),
    (['.c'], _C_PATTERNS, re.MULTILINE),
    (['.sol'], _SOLIDITY_PATTERNS, re.MULTILINE),
    (['.f', '.f90', '.f95', '.f03', '.f08'], _FORTRAN_PATTERNS, re.MULTILINE | re.IGNORECASE),
    (['.gd'], _GDSCRIPT_PATTERNS, re.MULTILINE),
    (['.dart'], _DART_PATTERNS, re.MULTILINE),
    (['.ps1', '.psm1'], _POWERSHELL_PATTERNS, re.MULTILINE | re.IGNORECASE),
    (['.r'], _R_PATTERNS, re.MULTILINE),
    (['.sh', '.bash'], _SHELL_PATTERNS, re.MULTILINE),
]

# The same declarations with the modifiers the lists above do not name one by one
# (`private static final class`, `public sealed record`, `internal data class`, `@Suite struct`).
# Scanned after them, and only for a declaration none of them reported.
_ANNOTATION = r'@[\w.]+(?:\([^()\n]*\))?'


def _modified(modifiers: str, keywords: str) -> tuple[str, str]:
    return rf'^\s*(?:(?:{modifiers})[ \t]+)*(?:{keywords})\s+(\w+)', 'modified_type'


_MODIFIED_PATTERNS: dict[str, tuple[str, str]] = {
    '.java': _modified(rf'{_ANNOTATION}|public|protected|private|static|final|abstract|sealed|non-sealed|strictfp',
                       r'class|interface|enum|record(?=\s+\w+\s*[(<])|@interface'),
    '.cs': _modified(r'public|protected|private|internal|static|sealed|abstract|partial|readonly|ref|unsafe|new|file',
                     r'class|interface|struct|enum|record\s+struct|record\s+class|record(?=\s+\w+\s*[(<:{;\n])'),
    '.swift': _modified(rf'{_ANNOTATION}|public|private|fileprivate|internal|package|open|final|indirect|nonisolated|distributed',
                        r'class(?!\s+(?:func|var|let|subscript)\b)|struct|protocol|enum|actor|extension'),
    '.kt': _modified(rf'{_ANNOTATION}|public|private|protected|internal|open|abstract|final|sealed|data|inner|enum|annotation|inline'
                     r'|value|expect|actual|external', r'class|(?:fun\s+)?interface|object'),
    '.scala': _modified(r'(?:private|protected)(?:\[\w+\])?|final|sealed|abstract|implicit|case|open|inline|transparent',
                        r'class|object|trait|enum(?=\s+\w+\s*[(:{\[])'),
    '.php': _modified(r'abstract|final|readonly', 'class'),
    '.ts': (r'^\s*(?:(?:export|default|declare|abstract|const)[ \t]+)*(?:class|interface|enum|type(?=\s+\w+\s*[=<]))\s+(\w+)',
            'modified_type'),
}
for _extension, _same_as in (('.kts', '.kt'), ('.sc', '.scala'), ('.js', '.ts'), ('.jsx', '.ts'), ('.tsx', '.ts'),
                             ('.phtml', '.php'), ('.php3', '.php'), ('.php4', '.php'), ('.php5', '.php'),
                             ('.phps', '.php')):
    _MODIFIED_PATTERNS[_extension] = _MODIFIED_PATTERNS[_same_as]

CLASS_PATTERNS_BY_EXTENSION: dict[str, tuple[list[tuple[str, str]], int]] = {
    extension: (patterns, flags)
    for extensions, patterns, flags in _CLASS_PATTERN_ARMS
    for extension in extensions
}


# What can stand between the name of a C or C++ type and its body: words (an export macro comes before the name),
# the arguments of a macro or of `alignas`, `::`, the arguments of a template; then the bases, after one `:`.
_CPP_GAP = re.compile(r'(?:[^\S\n]+|\\\n|//[^\n]*|/\*(?:[^*]|\*(?!/))*\*/|\n[ \t]*#[^\n]*|\n)')
_CPP_WORD = re.compile(r'\w+|::|\[\[[^\]\n]*\]\]')
_AFTER_PARAMETERS = frozenset(('const', 'noexcept', 'override', 'final', 'volatile'))
_ANOTHER_CPP_DECLARATION = frozenset(('class', 'struct', 'union', 'enum', 'namespace', 'typedef', 'template'))
_LONGEST_CPP_HEAD = 4000
_DEEPEST_CPP_HEAD = 20


def _defines_a_cpp_type(content: str, position: int) -> bool:
    """Whether a `{` opens the body of the type whose name ends at `position`: `struct a;`, `struct a *f(struct a *)`
    and the field `struct a b;` only name it."""
    end = min(len(content), position + _LONGEST_CPP_HEAD)
    angles = rounds = 0                          # `<` is a comparison inside `(...)`
    bases = after_arguments = False
    while position < end:
        gap = _CPP_GAP.match(content, position, end)
        if gap:
            position = gap.end()
            continue
        char = content[position]
        word = _CPP_WORD.match(content, position, end)
        if char == '(' or (char == '{' and angles + rounds):
            rounds += 1
        elif rounds:
            if char == ';':
                return False
            rounds -= char in ')}'
            after_arguments = char == ')'
        elif char == '<':
            angles += 1
        elif char == '>':
            angles -= 1
            if angles < 0:
                return False
            after_arguments = False
        elif char == '{':
            return bases or not after_arguments  # `struct a f(int b) {` is a function
        elif char in ';})' or (angles == 0 and not bases and not word and char != ':'):
            return False
        elif angles == 0:
            if word and word.group() in _ANOTHER_CPP_DECLARATION and not (bases and word.group() == 'template'):
                return False
            bases = bases or (char == ':' and not word)
            after_arguments = after_arguments and bool(word) and word.group() in _AFTER_PARAMETERS
        if angles + rounds > _DEEPEST_CPP_HEAD:
            return False
        position = word.end() if word else position + 1
    return False


def _scan(content: str, patterns: list[tuple[str, str]], flags: int) -> list[dict[str, Any]]:
    """Every match of every pattern, pattern by pattern, with its 1-based line."""
    newlines = [match.start() for match in re.finditer('\n', content)]
    class_details = []
    for pattern, class_type in patterns:
        # Only the blanks of its own line: with `\s*`, thousands of blank lines are read again from each of them.
        pattern = pattern.replace(r'^\s*', r'^[^\S\n]*', 1)
        for match in re.finditer(pattern, content, flags):
            if patterns is _CPP_PATTERNS and class_type != 'namespace' and not _defines_a_cpp_type(content, match.end()):
                continue
            class_name = match.group(1) if match.groups() else 'Unknown'
            start = match.end() - len(match.group().lstrip())
            class_details.append({
                'name': class_name,
                'type': class_type,
                'line': bisect_left(newlines, start) + 1
            })
    return class_details


def _with_modifiers(content: str, class_details: list[dict[str, Any]], ext: str, flags: int) -> list[dict[str, Any]]:
    """`class_details` plus the declarations only their modifiers kept out of it."""
    if ext not in _MODIFIED_PATTERNS:
        return class_details
    seen = {(detail['line'], detail['name']) for detail in class_details}
    return class_details + [detail for detail in _scan(content, [_MODIFIED_PATTERNS[ext]], flags)
                            if (detail['line'], detail['name']) not in seen]


def _python_classes(content: str) -> list[dict[str, Any]]:
    """Python classes; a @dataclass class is reported once, as 'dataclass'."""
    class_details = _scan(content, _PYTHON_DATACLASS_PATTERNS, re.MULTILINE)
    dataclass_classes = {detail['name'] for detail in class_details}
    for detail in _scan(content, [(r'^\s*class\s+(\w+)', 'class')], re.MULTILINE):
        if detail['name'] not in dataclass_classes:  # Don't double-count dataclasses
            class_details.append(detail)
    return class_details


def _vue_classes(content: str) -> list[dict[str, Any]]:
    """Vue single-file components: the first <script> block, lines relative to it."""
    script = find_vue_script(content)
    script_content = script.group('body').strip() if script else ''
    if not script_content:
        return []
    return _with_modifiers(script_content, _scan(script_content, _VUE_PATTERNS, re.MULTILINE), '.ts', re.MULTILINE)


def analyze_classes(file_path):
    """Analyze a file to count class declarations."""
    try:
        content = read_source_text(file_path)
    except Exception as e:
        return {"error": f"Error reading file: {e!s}"}

    _, ext = os.path.splitext(file_path.lower())

    if ext == '.py':
        class_details = _python_classes(content)
    elif ext == '.vue':
        class_details = _vue_classes(content)
    elif ext in CLASS_PATTERNS_BY_EXTENSION:
        patterns, flags = CLASS_PATTERNS_BY_EXTENSION[ext]
        class_details = _with_modifiers(content, _scan(content, patterns, flags), ext, flags)
    else:
        # Unsupported file type
        return {
            "file": file_path,
            "classCount": 0,
            "classes": [],
            "warning": f"Unsupported file extension: {ext}"
        }

    return {
        "file": file_path,
        "classCount": len(class_details),
        "classes": class_details
    }
