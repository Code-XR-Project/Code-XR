"""Per-language rules: how to tokenize, which constructs are decisions, which nest.

The decision sets implement the CCN convention fixed in
``docs/lizard-replacement/SPEC.md``: 1 + one per branching construct, with the
short-circuit boolean operators, ternaries and null-coalescing operators
counted, every non-default ``case``/arm counted, and ``else``/``default``/
``finally`` never counted.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from code_metrics.lexer import LexerConfig

C_OPS = ('&&', '||')
WORD_BOOL = ('and', 'or')


@dataclass
class Language:
    name: str
    family: str                                   # brace | indent | ruby | lua | fortran | erlang | shell
    lexer: LexerConfig
    decisions: frozenset = frozenset()            # keywords, each occurrence +1
    bool_ops: frozenset = frozenset(C_OPS)
    coalesce_ops: frozenset = frozenset()
    ternary: bool = False
    glued_optionals: bool = False                 # Swift: `Int?`, `as?`, `try?` are not ternaries
    case_keywords: frozenset = frozenset({'case'})
    default_markers: frozenset = frozenset({'default', 'else', '_'})
    # Brace family ------------------------------------------------------
    control: frozenset = frozenset()              # keywords whose body is one nesting level deeper
    cond_keywords: frozenset = frozenset()        # control keywords followed by a condition
    brace_required: bool = False                  # Go/Swift: `if cond {` without parentheses
    arm_keywords: frozenset = frozenset()         # blocks whose arms (`->`/`=>`) are decisions
    arm_separators: frozenset = frozenset()
    function_keywords: frozenset = frozenset()    # `function name(`, `fun name(`...
    declaration_functions: bool = False           # C-style `type name(params) {`
    method_shorthand: bool = False                # JS/TS `name(params) {` in classes/objects
    separate_closures: bool = False               # JS/TS: function expressions and arrows are functions
    expression_body_ops: frozenset = frozenset()  # `fun f() = x`, `int F() => x;`
    scope_keywords: frozenset = frozenset()
    qualify: bool = False                         # prefix methods with their class: A::f
    paramless_functions: bool = False             # Perl `sub name {`
    objc_methods: bool = False
    csharp_accessors: bool = False
    zig_captures: bool = False
    prefix_bool_ops: bool = False                 # Rust: `||` opening a closure, `&&x` a double reference
    ignored_params: frozenset = frozenset()       # receivers that are not parameters (Rust `self`)
    braceless_functions: bool = False             # R: `function(x) x + 1` has no braces
    try_keywords: frozenset = frozenset({'try', 'finally'})   # bodies that are not nesting (cognitive)
    # Indentation family -------------------------------------------------
    match_arm_keyword: str = ''
    extra: dict = field(default_factory=dict)


C_CONTROL = frozenset({'if', 'else', 'for', 'while', 'do', 'switch', 'try', 'catch', 'finally'})
C_COND = frozenset({'if', 'for', 'while', 'switch', 'catch'})
C_DECISIONS = frozenset({'if', 'for', 'while', 'case', 'catch'})
C_SCOPES = frozenset({'class', 'struct', 'union', 'namespace', 'interface', 'enum'})


def _c_lexer(**kwargs) -> LexerConfig:
    return LexerConfig(string_prefixes=kwargs.pop('string_prefixes', 'lLuU8R'), preprocessor=True,
                       special_strings='c', digit_separator="'", **kwargs)


def _brace(name, **kwargs) -> Language:
    kwargs.setdefault('control', C_CONTROL)
    kwargs.setdefault('cond_keywords', C_COND)
    kwargs.setdefault('decisions', C_DECISIONS)
    kwargs.setdefault('ternary', True)
    return Language(name=name, family='brace', **kwargs)


PS_DASH_OPERATORS = frozenset({
    'and', 'or', 'xor', 'not', 'band', 'bor', 'bxor', 'bnot', 'shl', 'shr', 'eq', 'ne', 'gt', 'ge', 'lt', 'le',
    'like', 'notlike', 'match', 'notmatch', 'contains', 'notcontains', 'in', 'notin', 'replace', 'split', 'join',
    'is', 'isnot', 'as', 'f', 'ceq', 'cne', 'cgt', 'clt', 'cge', 'cle', 'ieq', 'ine', 'clike', 'cmatch',
    'imatch', 'creplace', 'csplit',
})

# Keywords these languages also take as names: a hash key, a property, a named argument.
RUBY_LABELS = frozenset({'if', 'elsif', 'unless', 'while', 'until', 'for', 'when', 'rescue', 'case', 'begin', 'do',
                         'def', 'class', 'module', 'end', 'and', 'or'})
JS_LABELS = frozenset({'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'try', 'catch', 'finally', 'class',
                       'function'})
PHP_LABELS = frozenset({'if', 'for', 'foreach', 'while', 'switch', 'case', 'catch', 'match', 'class', 'function',
                        'and', 'or'})
SWIFT_LABELS = frozenset({'if', 'else', 'for', 'while', 'repeat', 'switch', 'guard', 'do', 'catch', 'case', 'func',
                          'class', 'struct', 'enum', 'protocol', 'extension', 'subscript', 'init'})

JS_LEXER = dict(jsx=True, label_words=JS_LABELS, quotes=('"', "'"), template_literals=True, regex_literals=True,
                ident_extra_start='_$', ident_extra_part='_$')

LANGUAGES: dict[str, Language] = {
    'C': _brace('C', lexer=_c_lexer(), declaration_functions=True, scope_keywords=C_SCOPES),
    'C++': _brace('C++', lexer=_c_lexer(), declaration_functions=True, scope_keywords=C_SCOPES, qualify=True),
    'Objective-C': _brace('Objective-C', lexer=_c_lexer(string_prefixes='@'), declaration_functions=True,
                          scope_keywords=C_SCOPES, objc_methods=True),
    'Java': _brace('Java', lexer=LexerConfig(triple_quotes=True, ident_extra_start='_$', ident_extra_part='_$'), declaration_functions=True,
                   scope_keywords=frozenset({'class', 'interface', 'enum', 'record'}), qualify=True),
    'C#': _brace('C#', lexer=LexerConfig(special_strings='csharp', preprocessor=True), declaration_functions=True,
                 decisions=C_DECISIONS | {'foreach', 'when'}, control=C_CONTROL | {'foreach'},
                 arm_keywords=frozenset({'switch-expr'}), arm_separators=frozenset({'=>'}),
                 cond_keywords=C_COND | {'foreach'}, coalesce_ops=frozenset({'??', '??='}),
                 scope_keywords=frozenset({'class', 'struct', 'interface', 'enum', 'record', 'namespace'}),
                 qualify=True, csharp_accessors=True, expression_body_ops=frozenset({'=>'})),
    'JavaScript': _brace('JavaScript', lexer=LexerConfig(**JS_LEXER), coalesce_ops=frozenset({'??', '??='}),
                         function_keywords=frozenset({'function'}), method_shorthand=True,
                         separate_closures=True, scope_keywords=frozenset({'class'})),
    'TypeScript': _brace('TypeScript', lexer=LexerConfig(**JS_LEXER), coalesce_ops=frozenset({'??', '??='}),
                         function_keywords=frozenset({'function'}), method_shorthand=True,
                         separate_closures=True, ignored_params=frozenset({'this'}),      # `f(this: T, a)` declares `a`
                         scope_keywords=frozenset({'class', 'interface', 'enum', 'namespace', 'module'})),
    'Go': _brace('Go', lexer=LexerConfig(backtick_strings=True, operators=(':=',)), ternary=False, brace_required=True,
                 decisions=frozenset({'if', 'for', 'case'}),
                 control=frozenset({'if', 'else', 'for', 'switch', 'select'}),
                 cond_keywords=frozenset({'if', 'for', 'switch', 'select'}),
                 function_keywords=frozenset({'func'}), separate_closures=False),
    'Kotlin': _brace('Kotlin', lexer=LexerConfig(triple_quotes=True, raw_triple_quotes=True, interpolation=('${',), plain_quotes="'", backtick_names=True,
                                               nested_block_comments=True,
                                               operators=('?:', '!!')), ternary=False,
                     decisions=frozenset({'if', 'for', 'while', 'catch'}),
                     control=C_CONTROL | {'when'}, cond_keywords=C_COND | {'when'},
                     coalesce_ops=frozenset({'?:'}), arm_keywords=frozenset({'when'}),
                     arm_separators=frozenset({'->'}), function_keywords=frozenset({'fun', 'constructor'}),
                     expression_body_ops=frozenset({'='}),
                     scope_keywords=frozenset({'class', 'interface', 'object', 'enum'})),
    'Scala': _brace('Scala', lexer=LexerConfig(triple_quotes=True, raw_triple_quotes=True, nested_block_comments=True, backtick_names=True), ternary=False,
                    decisions=frozenset({'if', 'for', 'while', 'case'}),
                    control=C_CONTROL | {'match'}, cond_keywords=frozenset({'if', 'for', 'while'}),
                    function_keywords=frozenset({'def'}), expression_body_ops=frozenset({'='}),
                    scope_keywords=frozenset({'class', 'object', 'trait'})),
    'Swift': _brace('Swift', lexer=LexerConfig(triple_quotes=True, nested_block_comments=True, special_strings='swift',
                                             preprocessor=True, directives=frozenset({'if', 'elseif', 'else', 'endif'}),
                                             backtick_names=True, label_words=SWIFT_LABELS),
                    brace_required=True, glued_optionals=True,
                    decisions=frozenset({'if', 'for', 'while', 'guard', 'case', 'catch'}),
                    control=frozenset({'if', 'else', 'for', 'while', 'repeat', 'switch', 'guard', 'do', 'catch'}),
                    cond_keywords=frozenset({'if', 'for', 'while', 'switch', 'guard', 'catch'}),
                    coalesce_ops=frozenset({'??'}), function_keywords=frozenset({'func', 'init', 'deinit',
                                                                                  'subscript'}),
                    try_keywords=frozenset({'do'}),
                    scope_keywords=frozenset({'class', 'struct', 'enum', 'protocol', 'extension', 'actor'})),
    'Solidity': _brace('Solidity', lexer=LexerConfig(ident_extra_start='_$', ident_extra_part='_$'), decisions=frozenset({'if', 'for', 'while', 'catch'}),
                       function_keywords=frozenset({'function', 'modifier', 'constructor', 'fallback', 'receive'}),
                       scope_keywords=frozenset({'contract', 'library', 'interface', 'struct', 'enum'})),
    'PHP': _brace('PHP', lexer=LexerConfig(php_tags=True, special_strings='php', multiline_quotes='"\'', interpolation=('{$',),
                                         plain_quotes="'", label_words=PHP_LABELS,
                                          line_comments=('//', '#'), ident_extra_start='_$',
                                          ident_extra_part='_', operators=('?->', '?:', '<=>')),
                  decisions=C_DECISIONS | {'foreach', 'elseif'}, control=C_CONTROL | {'foreach', 'elseif', 'match'},
                  cond_keywords=C_COND | {'foreach', 'elseif', 'match'}, bool_ops=frozenset(C_OPS + WORD_BOOL),
                  coalesce_ops=frozenset({'??', '??=', '?:'}), arm_keywords=frozenset({'match'}),
                  arm_separators=frozenset({'=>'}), function_keywords=frozenset({'function'}),
                  scope_keywords=frozenset({'class', 'interface', 'trait', 'enum'}), qualify=True),
    'Zig': _brace('Zig', lexer=LexerConfig(line_comments=('//',), block_comments=(), special_strings='zig'),
                  ternary=False, decisions=frozenset({'if', 'for', 'while', 'catch', 'try'}),
                  bool_ops=frozenset({'and', 'or', 'orelse'}), control=frozenset({'if', 'else', 'for', 'while',
                                                                                  'switch'}),
                  cond_keywords=frozenset({'if', 'for', 'while', 'switch'}), arm_keywords=frozenset({'switch'}),
                  arm_separators=frozenset({'=>'}), function_keywords=frozenset({'fn'}), zig_captures=True),
    'Perl': _brace('Perl', lexer=LexerConfig(line_comments=('#',), block_comments=(), regex_literals=True,
                                            special_strings='perl', heredoc_strings='perl', multiline_quotes='"\'', multiline_regex=True,
                                            data_section=r'^__(?:END|DATA)__\b',
                                            line_block_comments=((r'=[a-zA-Z]', r'=cut\b'),),
                                            ident_extra_start='_$@%', ident_extra_part='_', operators=('//',)),
                   decisions=frozenset({'if', 'elsif', 'unless', 'while', 'until', 'for', 'foreach', 'when'}),
                   bool_ops=frozenset(C_OPS + WORD_BOOL + ('//',)),
                   control=frozenset({'if', 'elsif', 'else', 'unless', 'while', 'until', 'for', 'foreach', 'do'}),
                   cond_keywords=frozenset({'if', 'elsif', 'unless', 'while', 'until', 'for', 'foreach'}),
                   function_keywords=frozenset({'sub'}), paramless_functions=True, qualify=True),
    'TTCN-3': _brace('TTCN-3', lexer=LexerConfig(), ternary=False,
                     decisions=frozenset({'if', 'for', 'while', 'case'}),
                     bool_ops=frozenset({'and', 'or'}),
                     control=frozenset({'if', 'else', 'for', 'while', 'do', 'select', 'alt', 'interleave'}),
                     cond_keywords=frozenset({'if', 'for', 'while', 'select'}),
                     function_keywords=frozenset({'function', 'testcase', 'altstep'}),
                     scope_keywords=frozenset({'module'})),
    'Rust': _brace('Rust', lexer=LexerConfig(rust_strings=True, char_literal_quote="'", nested_block_comments=True,
                                            string_prefixes='bc', multiline_quotes='"', operators=('..=',)),
                   ternary=False, brace_required=True, decisions=frozenset({'if', 'for', 'while'}),
                   control=frozenset({'if', 'else', 'for', 'while', 'loop', 'match'}),
                   cond_keywords=frozenset({'if', 'for', 'while', 'match'}), arm_keywords=frozenset({'match'}),
                   arm_separators=frozenset({'=>'}), function_keywords=frozenset({'fn'}),
                   scope_keywords=frozenset({'impl', 'trait'}), qualify=True, prefix_bool_ops=True,
                   ignored_params=frozenset({'self'})),
    'Dart': _brace('Dart', lexer=LexerConfig(ident_extra_start='_$', ident_extra_part='_$',
                                            triple_quotes=True, interpolation=('${',), string_prefixes='r',
                                            raw_strings_prefix='r',
                                            nested_block_comments=True, operators=('??=', '?..', '...?', '~/')),
                   declaration_functions=True, decisions=C_DECISIONS, coalesce_ops=frozenset({'??', '??='}),
                   arm_keywords=frozenset({'switch'}), arm_separators=frozenset({'=>'}),
                   expression_body_ops=frozenset({'=>'}),
                   scope_keywords=frozenset({'class', 'mixin', 'extension', 'enum'}), qualify=True),
    'PowerShell': _brace('PowerShell', lexer=LexerConfig(
                             line_comments=('#',), block_comments=(('<#', '#>'),), case_insensitive=True,
                             ident_extra_start='_$', ident_extra_part='_:', interpolation=('$(',), raw_quotes="'",
                             multiline_quotes='"\'', escape_char='`', here_strings=True, dash_words=True, dash_operators=PS_DASH_OPERATORS),
                         ternary=False, brace_required=True,
                         decisions=frozenset({'if', 'elseif', 'for', 'foreach', 'while', 'until', 'catch', 'trap'}),
                         bool_ops=frozenset(C_OPS + ('-and', '-or')), coalesce_ops=frozenset({'??', '??='}),
                         control=frozenset({'if', 'elseif', 'else', 'for', 'foreach', 'while', 'until', 'do',
                                            'switch', 'try', 'catch', 'finally', 'trap'}),
                         cond_keywords=frozenset({'if', 'elseif', 'for', 'foreach', 'while', 'until', 'switch',
                                                  'catch', 'trap'}),
                         arm_keywords=frozenset({'switch'}), arm_separators=frozenset({'{'}),
                         function_keywords=frozenset({'function', 'filter', 'workflow'}), paramless_functions=True,
                         scope_keywords=frozenset({'class', 'enum'}), qualify=True),
    'R': _brace('R', lexer=LexerConfig(line_comments=('#',), block_comments=(), backtick_strings=True, multiline_quotes='"\'',
                                      ident_extra_start='._', ident_extra_part='._', r_raw_strings=True,
                                      operators=('<<-', '<-', '->>', '|>', '%>%', '%in%', '%%', '%/%', '%*%', '%o%')),
                ternary=False, decisions=frozenset({'if', 'for', 'while'}),
                control=frozenset({'if', 'else', 'for', 'while', 'repeat'}),
                cond_keywords=frozenset({'if', 'for', 'while'}), function_keywords=frozenset({'function', '\\'}),
                separate_closures=True, braceless_functions=True),
    'Python': Language('Python', 'indent', LexerConfig(line_comments=('#',), block_comments=(),
                                                       triple_quotes=True, string_prefixes='rbfuRBFU',
                                                       keep_continuations=True),
                       decisions=frozenset({'if', 'elif', 'for', 'while', 'except', 'case'}),
                       bool_ops=frozenset(WORD_BOOL), match_arm_keyword='case'),
    'GDScript': Language('GDScript', 'indent', LexerConfig(line_comments=('#',), block_comments=(),
                                                           triple_quotes=True, keep_continuations=True),
                         decisions=frozenset({'if', 'elif', 'for', 'while'}),
                         bool_ops=frozenset(C_OPS + WORD_BOOL), case_keywords=frozenset(),
                         match_arm_keyword='*'),
    'Ruby': Language('Ruby', 'ruby', LexerConfig(line_comments=('#',), block_comments=(), regex_literals=True,
                                                 label_words=RUBY_LABELS, keep_continuations=True,
                                                 special_strings='ruby', heredoc_strings='ruby',
                                                 interpolation=('#{',), plain_quotes="'", multiline_quotes='"\'', multiline_regex=True,
                                                 data_section=r'^__END__$',
                                                 line_block_comments=((r'=begin\b', r'=end\b'),),
                                                 ident_extra_start='_@$', ident_suffixes='?!', ruby_symbols=True),
                     decisions=frozenset({'if', 'elsif', 'unless', 'while', 'until', 'for', 'when', 'rescue'}),
                     bool_ops=frozenset(C_OPS + WORD_BOOL), ternary=True, case_keywords=frozenset()),
    'Lua': Language('Lua', 'lua', LexerConfig(line_comments=('--',), block_comments=(), lua_long_brackets=True, special_strings='lua'),
                    decisions=frozenset({'if', 'elseif', 'for', 'while', 'until'}),
                    bool_ops=frozenset(WORD_BOOL), case_keywords=frozenset()),
    'Fortran': Language('Fortran', 'fortran', LexerConfig(line_comments=('!',), block_comments=(),
                                                          case_insensitive=True, special_strings='fortran'),
                        decisions=frozenset({'if', 'do', 'case'}),
                        bool_ops=frozenset({'.and.', '.or.'})),
    'Shell': Language('Shell', 'shell', LexerConfig(line_comments=('#',), block_comments=(), quotes=('"', "'"),
                                                    backtick_strings=True, interpolation=('$(', '${'), raw_quotes="'",
                                                    multiline_quotes='"\'',
                                                    hash_comment_word_start=True, heredocs=True, shell_escapes=True, special_strings='shell',
                                                    ident_extra_start='_', ident_extra_part='_-',
                                                    operators=(';;', ';&', ';;&', '[[', ']]', '$(', '${')),
                      decisions=frozenset({'if', 'elif', 'while', 'until', 'for', 'select'}), case_keywords=frozenset()),
    'Erlang': Language('Erlang', 'erlang', LexerConfig(line_comments=('%',), block_comments=(), quotes=('"', "'"),
                                                       multiline_quotes='"', erlang_chars=True, special_strings='erlang', operators=('=:=', '=/=', '<-', '||')),
                       decisions=frozenset(), bool_ops=frozenset({'and', 'or', 'andalso', 'orelse'})),
}

# Vue single-file components are analysed as the language of their <script>.
EXTENSION_LANGUAGE = {
    '.py': 'Python', '.pyw': 'Python', '.pyi': 'Python',
    '.rb': 'Ruby', '.rbw': 'Ruby',
    '.java': 'Java',
    '.c': 'C', '.h': 'C',
    '.cpp': 'C++', '.cxx': 'C++', '.cc': 'C++', '.hpp': 'C++', '.hxx': 'C++',
    '.cs': 'C#',
    '.erl': 'Erlang', '.hrl': 'Erlang',
    '.f90': 'Fortran', '.f95': 'Fortran', '.f03': 'Fortran', '.f08': 'Fortran', '.f': 'Fortran',
    '.gd': 'GDScript',
    '.go': 'Go',
    '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript',
    '.kt': 'Kotlin', '.kts': 'Kotlin',
    '.lua': 'Lua',
    '.m': 'Objective-C', '.mm': 'Objective-C',
    '.php': 'PHP', '.phtml': 'PHP', '.php3': 'PHP', '.php4': 'PHP', '.php5': 'PHP',
    '.pl': 'Perl', '.pm': 'Perl',
    '.scala': 'Scala', '.sc': 'Scala',
    '.sol': 'Solidity',
    '.swift': 'Swift',
    '.ts': 'TypeScript', '.tsx': 'TypeScript',
    '.ttcn': 'TTCN-3', '.ttcn3': 'TTCN-3',
    '.zig': 'Zig',
    '.rs': 'Rust',
    '.dart': 'Dart',
    '.sh': 'Shell', '.bash': 'Shell',
    '.ps1': 'PowerShell', '.psm1': 'PowerShell',
    '.r': 'R',
}

FIXED_FORM_EXTENSIONS = {'.f'}
