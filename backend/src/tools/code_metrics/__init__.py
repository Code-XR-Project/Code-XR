"""Code-XR's own per-function metrics: function list, NLOC, CCN, parameters, nesting depth,
cognitive complexity, Halstead and the maintainability index (epic #219).

Replaces Lizard (epic #140). Pure Python, no network, no native code. The
definitions are in docs/lizard-replacement/SPEC.md; the public entry point for
the backend is ``code_metrics_analyzer.analyze_file``.
"""

from __future__ import annotations

from dataclasses import replace

from code_metrics.brace_parser import parse_brace
from code_metrics.cognitive import ConditionalOperators, cognitive_complexity
from code_metrics.halstead import halstead, maintainability_index
from code_metrics.end_parser import parse_end
from code_metrics.erlang_parser import parse_erlang
from code_metrics.fortran_parser import parse_fortran
from code_metrics.indent_parser import parse_indent
from code_metrics.shell_parser import parse_shell
from code_metrics.languages import EXTENSION_LANGUAGE, FIXED_FORM_EXTENSIONS, LANGUAGES, Language
from code_metrics.lexer import Lexer
from code_metrics.model import Function

PARSERS = {
    'brace': parse_brace,
    'indent': parse_indent,
    'ruby': parse_end,
    'lua': parse_end,
    'fortran': parse_fortran,
    'erlang': parse_erlang,
    'shell': parse_shell,
}

_CPP_SIGNS = frozenset({'namespace', 'using', 'class', 'operator', 'template', 'public', 'protected', 'private'})
_AFTER_A_NAME = frozenset({',', ';', ':', '?', '.', '->', '=', '(', ')', '[', ']', '{', '}'})
_STARTS_A_DECLARATION = frozenset({';', '{', '}', ':', '>'})


def language_for_extension(extension: str) -> Language | None:
    name = EXTENSION_LANGUAGE.get(extension.lower())
    return LANGUAGES.get(name) if name else None


def _written_in_cpp(tokens: list) -> bool:
    """Whether a source read as C is C++: a `.h` can be either. C has these words too, as names."""
    for i in range(len(tokens) - 1):
        word = tokens[i].text
        if word not in _CPP_SIGNS or tokens[i].kind != 'id':
            continue
        following = tokens[i + 1]
        before = tokens[i - 1].text if i else ';'
        if word in ('namespace', 'using', 'class'):
            if before != 'struct' and (following.kind == 'id' or word == 'namespace' and following.text == '{'):
                return True
        elif word == 'operator':
            if following.kind == 'op' and following.text not in _AFTER_A_NAME \
                    and (before in ('&', '*', '>') or i and tokens[i - 1].kind == 'id' and before != 'return'):
                return True
        elif before in _STARTS_A_DECLARATION and following.text == ('<' if word == 'template' else ':'):
            return True
    return False


_last_read: list = []                      # one (key, result) of `read_tokens`


def read_tokens(text: str, language: Language, fixed_form: bool = False) -> tuple[list, set[int]]:
    """The tokens of a source text and its comment lines. The last text is kept, because the functions and the
    comments of a file are asked for one after the other and reading it is most of the work."""
    key = (language.name, fixed_form, text)
    if not _last_read or _last_read[0] != key:
        _last_read.clear()                     # before the next one, or two files are in memory
        config = language.lexer
        if fixed_form and not config.fixed_form_comments:
            config = replace(config, fixed_form_comments=True)
        lexer = Lexer(config)
        tokens = lexer.tokenize(text)
        _last_read[:] = key, (tokens, lexer.comment_lines)
    return _last_read[1]


def forget_tokens() -> None:
    """The file is done: its tokens can be many times larger than its text."""
    _last_read.clear()


def analyze_source(text: str, language: Language, fixed_form: bool = False) -> tuple[list[Function], int]:
    """Return (functions, file NLOC) for one source text."""
    tokens, _ = read_tokens(text, language, fixed_form)
    if language.name == 'C' and _written_in_cpp(tokens):
        language = LANGUAGES['C++']           # the same lexer, so the tokens stand
    code_lines: set[int] = set()
    for token in tokens:
        code_lines.update(range(token.line, token.end_line + 1))
    functions = PARSERS[language.family](language, tokens)
    conditionals = ConditionalOperators(language, tokens)
    for func in functions:
        func.tokens.sort(key=lambda item: (item[0].line, item[0].col))
        func.cognitive_complexity = cognitive_complexity(language, func.tokens, conditionals)
        func.halstead = halstead(language, func.tokens)
    return functions, len(code_lines)


__all__ = ['analyze_source', 'language_for_extension', 'maintainability_index', 'read_tokens', 'forget_tokens', 'FIXED_FORM_EXTENSIONS', 'LANGUAGES']
