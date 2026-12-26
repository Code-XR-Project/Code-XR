"""The base types that a type names where it is declared, all of them: `class Cart(a: Int) : Store(a), Closeable`.

The declaration is read from its keyword to its body, which may be lines below: Kotlin and C# put the parameters of
the constructor in between, and Java, Scala and Dart a line for each base.
"""

from __future__ import annotations

import re
from typing import Iterator, NamedTuple


class _Form(NamedTuple):
    keyword: re.Pattern[str]
    marks: dict[str, str]           # what comes before a list of bases -> the relation
    ends: frozenset[str]            # words after the last base
    needs_body: bool = False        # C: `struct a *b = ...` and `for (class a *b : list)` declare nothing
    one_line: bool = False          # the declaration may end with its line, without a body
    ignored: frozenset[str] = frozenset()


_EXTENDS = {"extends": "inheritance", "implements": "implementation"}


def _keyword(words: str, no_names: str = "extends", nameless: str = r"[ \t]+extends\b") -> re.Pattern[str]:
    """One of `words` that is no member (`Foo::class`, `a.class`) with its name, which none of `no_names` is, or with what
    follows a type without one: `const Cart = class extends Store {`."""
    return re.compile(rf"(?<![\w$.:@#-])(?:{words})(?:[ \t]+(?!(?:{no_names})\b)[A-Za-z_$`][\w$.`]*|(?={nameless}))")


_SCRIPT = _Form(_keyword(r"class|interface", "extends|implements"), _EXTENDS, frozenset())
_JAVA = _Form(_keyword(r"class|interface|record|enum"), _EXTENDS, frozenset({"permits"}))
_CPP = _Form(_keyword(r"(?<!enum )(?:class|struct)"), {":": "inheritance"}, frozenset(), needs_body=True,
             ignored=frozenset({"public", "protected", "private", "virtual"}))
_FORMS = {
    "Java": _JAVA,
    "PHP": _Form(_keyword(r"class|interface|enum", "extends|implements", r"[ \t]*\(|[ \t]+(?:extends|implements)\b"), _EXTENDS, frozenset()),
    "JavaScript": _SCRIPT, "TypeScript": _SCRIPT, "Vue": _SCRIPT,
    "Dart": _Form(_keyword(r"class|mixin|enum", "extends|class"), {**_EXTENDS, "with": "implementation"}, frozenset()),
    "Scala": _Form(_keyword(r"class|trait|object|enum", "extends|class"), {"extends": "inheritance", "with": "implementation"},
                   frozenset({"derives"}), one_line=True),
    "Kotlin": _Form(_keyword(r"class|interface|object|companion object", "extends", r"(?<=companion object)[ \t]*:"), {":": "inheritance"}, frozenset({"where"}), one_line=True),
    "C#": _Form(_keyword(r"class|interface|struct|record(?:[ \t]+(?:class|struct))?", "extends|class|struct"),
                {":": "inheritance"}, frozenset({"where"})),
    "Swift": _Form(_keyword(r"class|struct|enum|actor|protocol|extension", "extends|func|var|let|subscript|case|actor|override"),
                   {":": "inheritance"}, frozenset({"where"}), needs_body=True, ignored=frozenset({"unowned", "nonisolated"})),
    "C": _CPP, "C++": _CPP,
}
# Between a type and its body. Long ones are the constructors of data classes, with their comments.
_LONGEST = 20_000
_DEEPEST = 40
_TOKEN = re.compile(
    r"""(?://|\#(?:if|el|end|pragma|region|define))[^\n]*|/\*.*?(?:\*/|\Z)|\"{3}.*?\"{3}|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|@\w+(?:[.:]\w+)*|::|=>|->|&&"""
    r"""|\\?[A-Za-z_$`][\w$`]*(?:(?:[ \t]*\?)?(?:\.|::|\\)[A-Za-z_$`][\w$`]*)*|\n|[^\w\s]|\d+""", re.S)
_KEYWORDS = {"class", "interface", "struct", "trait", "protocol", "record", "extension"}
_QUOTES = ('"', "'")
_OPENS, _CLOSES = {"(": ")", "[": "]", "<": ">"}, {")", "]", ">"}
# The value of a Swift or C# enum, which is no type that it extends.
_VALUES = {"String", "Int", "UInt", "Int8", "UInt8", "Int16", "UInt16", "Int32", "UInt32", "Int64", "UInt64", "Character", "Double", "Float"}


def reads_bases(language: str) -> bool:
    return language in _FORMS


def base_types(text: str, language: str) -> Iterator[tuple[str, str, int]]:
    """(relation, the name of the base without its arguments, offset of the declaration), in the order of the text."""
    form = _FORMS[language]
    for match in form.keyword.finditer(text):
        values = _VALUES if match.group().startswith("enum") else ()
        for relation, name in _bases_after(text, match.end(), form, language):
            if name not in values:
                yield relation, name, match.start()


def _bases_after(text: str, start: int, form: _Form, language: str) -> list[tuple[str, str]]:
    """The bases between the name of a type and its body; none if what follows declares no type."""
    found: list[tuple[str, str]] = []
    relation, wants_name, last, open_marks = "", False, "", []
    square = "[" if language == "Scala" else "<"
    lines = 0
    for token_match in _TOKEN.finditer(text, start, start + _LONGEST):
        token = token_match.group()
        if token.startswith(("//", "/*")) or token[0] == "#" and len(token) > 1:
            continue
        if open_marks:
            if token == open_marks[-1]:
                open_marks.pop()
            elif token in ("(", "[") or (token == square and open_marks[-1] != ")"):
                open_marks.append(_OPENS[token])
                if len(open_marks) > _DEEPEST:
                    return []
            elif token == "{" and open_marks[-1] in (">", "}"):
                open_marks.append("}")      # `Store<{ id: string }>`
            elif token == ";" and open_marks[-1] == ">":
                return []       # it was "less than"
            continue
        if token == "\n":
            lines += 1
            continue
        if form.one_line and lines and last not in (":", ",") and token not in form.marks and token not in ("{", ",", "("):
            return found        # a declaration without a body, and the next line
        lines = 0
        if token in _OPENS and (token != "<" or square == "<"):
            open_marks.append(_OPENS[token])
            last = token
            continue
        if token == "{":
            return found
        if token in _CLOSES or token[0] in _QUOTES:
            return []           # words inside of a text
        if token in form.ends:
            return found
        if token in (";", "=", "=>", "}"):
            return [] if form.needs_body else found
        if token in _KEYWORDS and not (wants_name and language == "Swift"):
            return []           # generated data: each type of a line would read the rest of it
        if token in form.marks and not (token == ":" and relation):
            relation, wants_name = form.marks[token], True
        elif token == ":" and language == "Scala":
            return found        # Scala 3: the body, by its indentation
        elif relation and (token in (",", "&")):
            wants_name = True
        elif relation and wants_name and token not in form.ignored and (token[0].isalpha() or token[0] in "_$`\\"):
            name = re.sub(r"[\s?`]|^global::", "", token)
            # `: UIViewController, class`: the old way of `AnyObject`.
            if name != "class":
                found.append((relation, name))
            wants_name = False
        last = token
    return [] if form.needs_body or open_marks else found
