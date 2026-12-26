#!/usr/bin/env python3
"""
Comment Analyzer

This script analyzes a source code file and counts comment lines,
including lines within multi-line comments or strings.
"""

import sys
import json
import os
import re
import tokenize
from io import StringIO

from source_text import read_source_text
from vue_script import find_vue_script


def analyze_comments(file_path):
    try:
        content = read_source_text(file_path)
    except Exception as e:
        print(json.dumps({"debug": f"Error reading file: {e!s}"}), file=sys.stderr)
        return {
            "file": file_path,
            "commentLines": 0,
            "error": str(e)
        }

    _, ext = os.path.splitext(file_path.lower())
    comment_lines = set()

    if ext == '.py':
        comment_lines = analyze_python_comments(content)
    elif ext in ['.rb', '.rbw']:
        comment_lines = analyze_ruby_comments(content)
    elif ext in LEXER_COMMENT_EXTENSIONS:
        comment_lines = analyze_lexer_comments(content, ext)
    elif ext == '.gd':
        comment_lines = analyze_hash_comments(content)
    elif ext in ['.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.c', '.cpp', '.cc', '.cxx', '.h', '.hpp', '.hh', '.hxx', '.cs', '.java', '.sol', '.m', '.mm', '.zig', '.ttcn', '.ttcn3', '.go', '.kt', '.kts', '.php', '.scala', '.sc', '.swift']:
        comment_lines = analyze_c_style_comments(content)
    elif ext == '.vue':
        comment_lines = analyze_vue_comments(content)
    elif ext in ['.erl', '.hrl']:
        comment_lines = analyze_erlang_comments(content)
    else:
        print(json.dumps({"debug": f"Extension '{ext}' not supported"}), file=sys.stderr)

    return {
        "file": file_path,
        "commentLines": len(comment_lines)
    }


# Languages added with the own analyzer (epic #219): their comments come from
# the same lexer that measures them, so strings, raw strings, here-documents,
# nested block comments and shell `$#` are never mistaken for comments.
# Perl and Lua follow them: Perl's documentation (`=pod ... =cut`) is a comment like
# Ruby's `=begin ... =end`, and a Lua `x = 1  -- why` counts as in every other language.
# Fortran: in the fixed form of `.f` a `C` or a `*` in the first column is a comment, `!` everywhere.
LEXER_COMMENT_EXTENSIONS = ('.rs', '.dart', '.sh', '.bash', '.ps1', '.psm1', '.r', '.pl', '.pm', '.lua',
                            '.f', '.f90', '.f95', '.f03', '.f08')


def analyze_lexer_comments(content, ext):
    from dataclasses import replace

    from code_metrics import FIXED_FORM_EXTENSIONS, language_for_extension
    from code_metrics.lexer import Lexer

    language = language_for_extension(ext)
    if language is None:
        return set()
    lexer = Lexer(replace(language.lexer, fixed_form_comments=ext in FIXED_FORM_EXTENSIONS))
    lexer.tokenize(content)
    return set(lexer.comment_lines)


_BETWEEN_STATEMENTS = (tokenize.COMMENT, tokenize.NL, tokenize.INDENT, tokenize.DEDENT)


def analyze_python_comments(content):
    comment_lines = set()

    try:
        # The text, not the bytes: a file in another encoding has comments too.
        all_tokens = list(tokenize.generate_tokens(StringIO(content).readline))

        statement = True                       # a string alone in its statement is documentation
        for tok in all_tokens:
            if tok.type == tokenize.COMMENT:
                comment_lines.add(tok.start[0])
            elif tok.type == tokenize.STRING:
                if tok.string.startswith(('"""', "'''")) \
                        or statement and tok.string.lstrip('rRuU').startswith(('"""', "'''")):
                    for line_num in range(tok.start[0], tok.end[0] + 1):
                        comment_lines.add(line_num)
            if tok.type not in _BETWEEN_STATEMENTS:
                statement = tok.type == tokenize.NEWLINE
    except Exception as e:
        print(json.dumps({"debug": f"Tokenizer failed: {e}, using fallback"}), file=sys.stderr)
        comment_lines = analyze_hash_comments(content)

    return comment_lines


def lines_of_matches(pattern, content):
    """The 1-based lines every match of `pattern` covers. The newlines are counted from the previous
    match, not from the start of the file: that took minutes on a file of 2 MB full of short comments."""
    lines = set()
    line = 1
    counted_to = 0
    for match in pattern.finditer(content):
        line += content.count('\n', counted_to, match.start())
        counted_to = match.start()
        lines.update(range(line, line + match.group(0).count('\n') + 1))
    return lines


def analyze_c_style_comments(content):
    comment_lines = set()
    string_pattern = re.compile(r'("(\\.|[^"\\])*"|\'(\\.|[^\'\\])*\')')
    content_wo_strings = []
    for line in content.split('\n'):
        content_wo_strings.append(string_pattern.sub('', line))
    content_wo_strings = '\n'.join(content_wo_strings)

    multiline_pattern = re.compile(r'/\*.*?\*/', re.DOTALL)
    comment_lines.update(lines_of_matches(multiline_pattern, content_wo_strings))

    content_no_multiline = multiline_pattern.sub(lambda m: '\n' * m.group(0).count('\n'), content_wo_strings)

    for i, line in enumerate(content_no_multiline.split('\n'), 1):
        if re.search(r'//', line):
            comment_lines.add(i)

    return comment_lines


def analyze_hash_comments(content):
    comment_lines = set()
    string_pattern = re.compile(r'("(\\.|[^"\\])*"|\'(\\.|[^\'\\])*\')')
    for i, line in enumerate(content.split('\n'), 1):
        line_wo_strings = string_pattern.sub('', line)
        if re.search(r'#', line_wo_strings):
            comment_lines.add(i)
    return comment_lines


def analyze_ruby_comments(content):
    comment_lines = set()
    in_multiline = False
    string_pattern = re.compile(r'("(\\.|[^"\\])*"|\'(\\.|[^\'\\])*\')')

    lines = content.split('\n')
    for i, line in enumerate(lines, 1):
        stripped = string_pattern.sub('', line.strip())

        if not stripped:
            continue

        if in_multiline:
            comment_lines.add(i)
            if re.match(r'^\s*=end\b', stripped):
                in_multiline = False
            continue

        if re.match(r'^\s*=begin\b', stripped):
            in_multiline = True
            comment_lines.add(i)
            continue

        if '#' in stripped:
            comment_lines.add(i)

    return comment_lines


def analyze_vue_comments(content):
    comment_lines = set()
    string_pattern = re.compile(r'("(\\.|[^"\\])*"|\'(\\.|[^\'\\])*\')')
    content_wo_strings = []
    for line in content.split('\n'):
        content_wo_strings.append(string_pattern.sub('', line))
    content_wo_strings = '\n'.join(content_wo_strings)

    html_comment_pattern = re.compile(r'<!--.*?-->', re.DOTALL)
    comment_lines.update(lines_of_matches(html_comment_pattern, content_wo_strings))

    script_match = find_vue_script(content)
    if script_match:
        script_start_line = content[:script_match.start('body')].count('\n') + 1
        for local_line in analyze_c_style_comments(script_match.group('body')):
            comment_lines.add(script_start_line + local_line - 1)

    return comment_lines


def analyze_erlang_comments(content):
    comment_lines = set()
    lines = content.split('\n')

    for line_num, line in enumerate(lines, 1):
        in_string = False
        escape_next = False

        for char in line:
            if escape_next:
                escape_next = False
                continue

            if char == '\\':
                escape_next = True
                continue

            if char == '"' and not in_string:
                in_string = True
            elif char == '"' and in_string:
                in_string = False
            elif char == '%' and not in_string:
                comment_lines.add(line_num)
                break

    return comment_lines


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No file path provided"}))
        sys.exit(1)

    file_path = sys.argv[1]
    result = analyze_comments(file_path)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
