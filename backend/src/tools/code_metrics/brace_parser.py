"""Function structure for curly-brace languages.

One forward pass over the tokens keeps three stacks:

* blocks: every open ``{`` with what it is (function body, class scope,
  control body, arm block, plain block) and the nesting depth inside it;
* headers: per block and per parenthesis level, the tokens since the last
  statement boundary, with each ``(...)``/``[...]`` folded into a ``Group``.
  Looking at the header when a ``{`` (or ``=>``/``=``) arrives tells a
  function from a class, an object literal or a lambda;
* virtual control bodies: the single statement after a braceless
  ``if``/``for``/``else``, which is one nesting level deeper.

Each token is attributed to the innermost open function, which owns its line
(NLOC, end line) and its decisions (CCN). Nesting depth counts control
structures only: a function body is depth 0, each ``if``/loop/``switch``/
``try`` body (and its ``else``/``catch``/``finally`` siblings) one more.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from code_metrics.common import is_decision, is_member_access
from code_metrics.languages import Language
from code_metrics.lexer import Token
from code_metrics.model import Function, join_tokens, split_params


@dataclass
class Group:
    open: int
    close: int


@dataclass
class Block:
    kind: str                      # root | func | exprfunc | scope | ctrl | arms | block
    depth: int                     # control depth of code directly inside
    func: Function | None = None
    name: str = ''
    headers: list = field(default_factory=lambda: [[]])
    opens: list = field(default_factory=list)
    arm_separators: frozenset = frozenset()
    expr_line: int = 0             # exprfunc: line of the `=`/`=>`
    indent: int = -1               # exprfunc of Scala: column where the line of its `def` starts
    cdepth: int = 0                # cognitive nesting inside (try/finally bodies do not nest)
    keyword: str = ''              # scope: class, enum, record...
    opened: int = -1               # fold: index of the `{`; its header goes on after the `}`
    is_type: bool = False          # TypeScript: a type literal, where nothing is a function
    owner: Function | None = None  # the innermost function here: its own, or the one around it
    after_condition: bool = False  # PowerShell's switch: the `{ $_ -gt 5 }` before a body was read
    is_operand: bool = False       # `c ? { ... } : other`: the expression around it goes on after the `}`


@dataclass
class Pending:
    keyword: str
    block_index: int
    level: int
    ready: bool


@dataclass
class Virtual:
    block_index: int
    level: int
    depth: int
    started_line: int = 0
    cdepth: int = 0


# Words that `word (...) {` never declares. The rest are the statements and operators of each language: `with`,
# `of`, `lock`, `delete` or `match` are ordinary method names where they are not.
_NEVER_A_NAME = frozenset({'if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'new', 'throw', 'else', 'do',
                           'try', 'case', 'super', 'this'})
_C_NOT_A_NAME = _NEVER_A_NAME | {'typeof', '__typeof__', 'defined', 'alignof', '_Alignof', '_Static_assert',
                                 'static_assert', '__attribute__', '__declspec', 'asm', '__asm__'}
NOT_A_NAME = {
    'C': _C_NOT_A_NAME,
    'C++': _C_NOT_A_NAME | {'decltype', 'delete', 'alignas', 'noexcept', 'requires', 'co_await', 'co_return',
                            'co_yield', 'typeid', 'using'},
    'Objective-C': _C_NOT_A_NAME | {'synchronized', 'autoreleasepool', 'available', 'in'},
    'Java': _NEVER_A_NAME | {'synchronized', 'instanceof', 'assert'},
    'C#': _NEVER_A_NAME | {'using', 'lock', 'fixed', 'foreach', 'typeof', 'nameof', 'checked', 'unchecked', 'when',
                           'await', 'yield', 'in', 'is', 'as', 'out', 'ref', 'default', 'stackalloc', 'base'},
    'Dart': _NEVER_A_NAME | {'assert', 'in', 'is', 'await', 'yield'},
    'JavaScript': _NEVER_A_NAME | {'with', 'function', 'import', 'await', 'yield', 'typeof', 'instanceof', 'in', 'of',
                                   'void'},
}
NOT_A_NAME['TypeScript'] = NOT_A_NAME['JavaScript']
TRAILER_STARTS = frozenset({
    'const', 'noexcept', 'override', 'final', 'throws', '->', ':', 'where', 'volatile', '&', '&&', 'mutable',
    'constexpr', 'try', 'throw', 'requires', 'return', 'runs', 'system', 'mtc', 'async', 'sync',
})
_C_FAMILY = frozenset({'C', 'C++', 'Objective-C'})
_C_STORAGE = frozenset({'static', 'extern', 'inline', '__inline', '__inline__', 'virtual', 'constexpr', 'friend'})
_C_TYPE_CALLS = frozenset({'decltype', 'typeof', 'alignas'})
_C_ATTRIBUTES = frozenset({'__attribute__', '__attribute', '__declspec', 'alignas'})
DECLARATION_BLOCKERS = frozenset({'=', '.', 'return', 'new', ',', '->', '?', ':', '!', '+', '-', '==',
                                  'throw', 'await', 'yield', 'else', 'case', '(', '&&', '||', '?.'})
NEWLINE_TERMINATED = frozenset({'Go', 'Kotlin', 'Scala', 'Swift', 'PowerShell', 'R'})
# JavaScript and TypeScript: a line that starts with one of these starts a statement...
_JS_STATEMENTS = frozenset({'const', 'let', 'var', 'function', 'class', 'export', 'import', 'return', 'if', 'for',
                            'while', 'switch', 'throw', 'try', 'break', 'continue', 'enum'})
# ... or one of these before a name, on the same line
_JS_CONTEXTUAL = frozenset({'type', 'interface', 'declare', 'abstract', 'namespace', 'module', 'async'})
# ... unless the line before ends in one of these
_JS_UNFINISHED = frozenset({'export', 'default', 'declare', 'abstract', 'async', 'const', 'return', 'new', 'typeof',
                            'case', 'extends', 'implements', 'in', 'of', 'instanceof', 'as', 'await', 'yield', 'else',
                            'do', 'delete', 'throw', 'function', 'class', 'keyof', 'satisfies', 'is'})
_BEFORE_ARROW = frozenset({'async', 'return', 'yield', 'await', 'in', 'of', 'typeof', 'default', 'case', 'else'})
_JS_MODIFIERS = frozenset({'static', 'public', 'private', 'protected', 'readonly', 'override', 'accessor', 'get', 'set',
                           'async', 'abstract', 'declare'})
_COMMA_IN_BRACES = frozenset({'Dart', 'Zig'})    # between the items of `{if (a) 'x': 1, 'y': 2}` and `.{ .a = if (b) c else d, .e = f }`
_SCALA_TYPED = frozenset({'def', 'val', 'var'})
_AT_ANNOTATIONS = frozenset({'Java', 'Kotlin', 'Scala', 'Dart', 'Swift', 'TypeScript', 'JavaScript'})
_CSHARP_MODIFIERS = frozenset({'public', 'private', 'protected', 'internal', 'static', 'async', 'virtual', 'override',
                               'sealed', 'abstract', 'readonly', 'unsafe', 'extern', 'partial', 'new', 'required'})
# An operator of a value: what was a `<` before it is a comparison, not the start of type arguments
_NOT_IN_A_TYPE = frozenset({'&&', '||', '===', '!==', '==', '!=', '>=', '<=', '+', '*', '/', '%', '??', 'return'})
# How far back a type is looked at, in items: a list of ten thousand objects is one long header
_TYPE_LENGTH = 200
# and the longest declaration, with each `(...)` as one item
_HEADER_LENGTH = 1000
_OBJC_CONTAINERS = frozenset({'interface', 'implementation', 'protocol'})
# The signature goes on in this line: `func f<T>(_ a: T)` / `where T: P {`
_CONTINUES_DECLARATION = {'Swift': frozenset({'where', 'throws', 'rethrows'}), 'Kotlin': frozenset({'where'}),
                          'Scala': frozenset({'extends', 'with', 'yield', 'derives'})}
ACCESS_LABELS = frozenset({'public', 'private', 'protected', 'internal', 'signals', 'slots', 'default'})


class BraceParser:
    def __init__(self, lang: Language, tokens: list[Token]):
        self.lang = lang
        self.t = tokens
        self.functions: list[Function] = []
        self.blocks: list[Block] = [Block('root', 0)]
        self.pending: Pending | None = None
        self.virtuals: list[Virtual] = []
        self.package = ''
        self._last_closed_keyword = ''
        self._scope_keyword = ''
        self._newline_index = 0
        self._before_semicolon: list = []      # Objective-C: the declaration that just ended
        self.not_a_name = NOT_A_NAME.get(lang.name, _NEVER_A_NAME)
        self.branches = _unbalanced_branches(tokens) if lang.lexer.preprocessor else frozenset()

    # -- helpers -------------------------------------------------------
    @property
    def block(self) -> Block:
        return self.blocks[-1]

    @property
    def header(self) -> list:
        return self.block.headers[-1]

    @property
    def level(self) -> int:
        return len(self.block.headers) - 1

    def text(self, index) -> str:
        if isinstance(index, Group):
            return '()' if self.t[index.open].text == '(' else '[]'
        return self.t[index].text if 0 <= index < len(self.t) else ''

    def source(self, index: int) -> str:
        """Spelling as written: PowerShell keywords are case-folded, names keep their case."""
        return self.t[index].source

    def kind(self, index) -> str:
        return 'group' if isinstance(index, Group) else self.t[index].kind

    def inner(self, group: Group) -> list[Token]:
        return self.t[group.open + 1:group.close]

    def _push(self, block: Block) -> None:
        block.owner = block.func or self.blocks[-1].owner
        self.blocks.append(block)

    def current_function(self) -> Function | None:
        return self.blocks[-1].owner

    def context_depth(self) -> int:
        top = len(self.blocks) - 1
        for virtual in reversed(self.virtuals):
            if virtual.block_index == top:
                return virtual.depth
        return self.block.depth

    def context_cdepth(self) -> int:
        top = len(self.blocks) - 1
        for virtual in reversed(self.virtuals):
            if virtual.block_index == top:
                return virtual.cdepth
        return self.block.cdepth

    def _in_class_body(self) -> bool:
        return self.block.kind == 'scope' and self.level == 0

    def scope_path(self) -> list[str]:
        names = [self.package] if self.package else []
        for block in self.blocks:
            if block.kind == 'scope' and block.name and not block.name.startswith('#'):
                names.append(block.name)
            if block.kind in ('func', 'exprfunc'):
                names = []
        return names

    # -- main loop -------------------------------------------------------
    def parse(self) -> list[Function]:
        tokens = self.t
        lang = self.lang
        control, separate_closures, expression_ops = lang.control, lang.separate_closures, lang.expression_body_ops
        previous_line = 0
        for index, token in enumerate(tokens):
            line_before, previous_line = previous_line, token.end_line
            if token.kind == 'pp' or index in self.branches:
                func = self.current_function()
                if func is not None:
                    func.own(token, self.context_cdepth())
                    if token.kind != 'pp' and is_decision(self.lang, tokens, index):
                        func.complexity += 1
                continue
            if token.line > line_before and index:
                self._on_newline(index)
            if self.pending is not None:
                self._before_token(index)

            func = self.blocks[-1].owner
            text = token.text
            if func is not None and self.block.kind == 'exprfunc':
                while token.kind == 'op' and self._ends_expression(text) and len(self.blocks) > 1:
                    self._close_expression_function()      # `f(x => x)`: the `)` is not part of the arrow
                func = self.current_function()
            block = self.blocks[-1]
            if func is not None:
                func.own(token, self.context_cdepth() if self.virtuals else block.cdepth)
                if is_decision(lang, tokens, index):
                    func.complexity += 1
                if text in block.arm_separators and self.level == 0 and self._opens_arm(index):
                    func.complexity += 1

            if token.kind == 'op':
                if text in ('(', '['):
                    block.headers.append([])
                    block.opens.append(index)
                    continue
                if text in (')', ']'):
                    self._close_group(index)
                    continue
                if text == '{':
                    self._open_brace(index)
                    continue
                if text == '}':
                    self._close_brace(index)
                    continue
                if text == ';':
                    self._end_statement(index)
                    continue
                if text == ',' and self.block.kind == 'exprfunc' and self.level == 0 and self.lang.separate_closures:
                    self._close_expression_function()
                    self.header.append(index)
                    continue
                if text == ',' and lang.name == 'Zig' and self.level == 0 and block.kind in ('block', 'scope'):
                    self.header.clear()        # `f: *const fn (u8) void,`: a field
                if text == ',' and self.virtuals and (self.level or (lang.name in _COMMA_IN_BRACES and self.pending is None)):
                    self._drop_virtuals(len(self.blocks) - 1, self.level)
                if text == ':' and self.level == 0 and self.text(index - 1) in ACCESS_LABELS \
                        and self.lang.declaration_functions:
                    self.header.clear()
                    continue
                if text in expression_ops or (text == '=>' and separate_closures):
                    if self._maybe_expression_function(index):
                        continue
            elif token.kind == 'id':
                if self.lang.name == 'Perl' and text == 'package' and self.level == 0:
                    parts, k = [], index + 1
                    while self.t[k].kind == 'id' if k < len(self.t) else False:
                        parts.append(self.text(k))
                        if self.text(k + 1) != '::':
                            break
                        k += 2
                    self.package = '::'.join(parts)
                if self.lang.objc_methods and text in ('implementation', 'interface', 'end', 'protocol') \
                        and self.text(index - 1) == '@':
                    self.header.clear()
                    continue
                if text in control:
                    self._control_keyword(index)
            self.block.headers[-1].append(index)

        while len(self.blocks) > 1:
            closed = self.blocks.pop()
            if closed.func is not None:
                self._finish_function(closed.func)
        return sorted(self.functions, key=lambda f: (f.start_line, f.name))

    def _opens_arm(self, index: int) -> bool:
        """An arm of a switch or a match that is not the default one."""
        before = self.text(index - 1)
        if self.t[index].text == '{' and (self.block.after_condition or before in ('{', '}', ';')):
            # PowerShell's `{ $_ -gt 5 } { ... }`: the condition is a block too, and does not count
            self.block.after_condition = not self.block.after_condition
            return not self.block.after_condition
        return before not in ('else', 'default', '_')

    def _ends_expression(self, text: str) -> bool:
        """The token closes what is around an expression-bodied function, so it is not part of it."""
        if self.block.kind != 'exprfunc' or self.level > 0:
            return False
        if text in (')', ']', '}'):
            return True
        # `c ? (x) => x : other`: the arrow ended
        return text == ':' and self.lang.ternary and self.lang.separate_closures \
            and self._ternary_balance(self.header) <= 0

    def _ternary_balance(self, items: list) -> int:
        balance = 0
        for item in items:
            if not isinstance(item, Group) and self.t[item].kind == 'op':
                balance += {'?': 1, ':': -1}.get(self.t[item].text, 0)
        return balance

    # -- control structures -------------------------------------------------
    def _control_keyword(self, index: int) -> None:
        lang = self.lang
        text = self.text(index)
        if text == 'try' and lang.name == 'C++' and self.current_function() is None:
            return                         # `A::A() noexcept try {`: the body of the function
        if self.text(index - 1) == '$' or is_member_access(lang, self.text(index - 1)):
            return
        if self.text(index - 1) in lang.function_keywords or (
                lang.method_shorthand and self.level == 0 and self.text(index + 1) == '('
                and (self._in_class_body() or (text in ('catch', 'finally') and self.text(index - 1) in (',', '{')))):
            return                         # a method spelled like a keyword: `catch(handler) {`
        if text == 'else' and self.text(index + 1) in ('if', 'elif', '->', '=>', ':', ','):
            return                         # `else if` chains; `else ->` / `else =>` default arms
        if text == 'else' and self.pending is not None and self.pending.keyword == 'guard':
            return
        if text in ('else', 'elsif', 'elseif', 'catch', 'finally') and self.virtuals:
            top = self.virtuals[-1]
            if top.block_index == len(self.blocks) - 1 and top.level == self.level:
                self.virtuals.pop()        # the braceless if-body ended; this is its sibling
        if lang.name == 'Perl' and text in lang.cond_keywords and text != 'elsif' and self.header:
            func = self.current_function()     # statement modifier: `die "x" if $bad;`
            if func is not None:
                func.note_depth(self.context_depth() + 1)
            return
        if text == 'if' and lang.name == 'Scala' and any(
                not isinstance(i, Group) and self.text(i) == 'case' for i in self.header[-_TYPE_LENGTH:]):
            return                         # `case p if guard =>`: a guard, not an if statement
        if text == 'switch' and lang.name == 'C#' and self.text(index + 1) == '{':
            self.pending = Pending('switch-expr', len(self.blocks) - 1, self.level, True)
            return                         # `value switch { pattern => result, ... }`
        if text in ('while', 'until') and lang.brace_required and self.text(index - 1) == '}' \
                and self._closed_block_was_do():
            return                         # `do { } while (c)`: the tail of a loop already open
        if text == 'if' and lang.name == 'Rust' and self.block.kind == 'arms' and self.level == 0:
            arm = self.header[-_TYPE_LENGTH:]
            commas = [pos for pos, i in enumerate(arm) if not isinstance(i, Group) and self.text(i) == ',']
            if commas:
                arm = arm[commas[-1] + 1:]
            if not any(not isinstance(i, Group) and self.text(i) == '=>' for i in arm):
                return                     # `Some(x) if x > 0 =>`: a match guard, not an if expression
        if text == 'for' and lang.name == 'Rust' and (self.text(index + 1) == '<' or any(
                not isinstance(i, Group) and self.text(i) == 'impl' for i in self.header[-_TYPE_LENGTH:])):
            return                         # `impl Trait for Type {`, `F: for<'a> Fn(&'a T)`
        if text == 'match' and lang.name == 'Scala':
            self.pending = Pending('match', len(self.blocks) - 1, self.level, True)
            return
        ready = text not in lang.cond_keywords
        self.pending = Pending(text, len(self.blocks) - 1, self.level, ready)

    def _closed_block_was_do(self) -> bool:
        return self._last_closed_keyword in ('do', 'repeat')      # Swift: `repeat { } while c`

    def _pending_here(self) -> bool:
        pending = self.pending
        return (pending is not None and pending.block_index == len(self.blocks) - 1
                and pending.level == self.level)

    def _before_token(self, index: int) -> None:
        """A ready control keyword followed by anything but `{` opens a braceless body."""
        if not self._pending_here() or not self.pending.ready:
            return
        text = self.text(index)
        if text == '{':
            return
        if self.lang.zig_captures:
            if text == '|' or self._in_zig_capture(index):
                return
            if text == ':' and self.text(index + 1) == '(':
                self.pending.ready = False
                return
        self.pending = None
        depth = self.context_depth() + 1
        self.virtuals.append(Virtual(len(self.blocks) - 1, self.level, depth, self.t[index].line,
                                     self.context_cdepth() + 1))
        func = self.current_function()
        if func is not None:
            func.note_depth(depth)

    def _in_zig_capture(self, index: int) -> bool:
        bars = 0
        j = index - 1
        while j >= 0 and self.text(j) != ')':
            if self.text(j) == '|':
                bars += 1
            j -= 1
        return bars % 2 == 1

    def _close_virtuals(self) -> None:
        top = len(self.blocks) - 1
        while self.virtuals and self.virtuals[-1].block_index == top and self.virtuals[-1].level >= self.level:
            self.virtuals.pop()

    def _drop_virtuals(self, block_index: int, level: int) -> None:
        """The braceless bodies in what has just closed: `fun f() = if (a) b else c`, `[if (a) b, c]`."""
        while self.virtuals and (self.virtuals[-1].block_index, self.virtuals[-1].level) >= (block_index, level):
            self.virtuals.pop()

    def _continues(self, prev: Token, nxt: Token) -> bool:
        """Does the statement on prev's line continue on nxt's line?"""
        if nxt.kind == 'id' and nxt.text in _CONTINUES_DECLARATION.get(self.lang.name, ()):
            return True
        if prev.kind == 'op' and prev.text not in (')', ']', '}', '++', '--', '!!'):
            # `fun f(): List<Int>?` ends there: the `>` or the `?` belongs to the type
            return prev.text not in ('>', '>>', '?', '!') or prev.col == 0 \
                or self.lang.name not in NEWLINE_TERMINATED or not self._closes_type(prev)
        if prev.kind == 'id' and prev.text in self.lang.control:
            return True
        if nxt.kind == 'op' and nxt.text not in ('{', '(', '[', '-', '+', '!', '++', '--', '@', '#', '}'):
            return True
        if nxt.kind == 'id' and nxt.text in ('else', 'catch', 'finally', 'match', 'orelse'):
            return True
        return False

    def _closes_type(self, token: Token) -> bool:
        index = self._newline_index - 1
        return self.t[index] is token and self._glued(index)

    def _on_newline(self, index: int) -> None:
        prev = self.t[index - 1]
        nxt = self.t[index]
        self._newline_index = index
        if self.lang.name in ('JavaScript', 'TypeScript') and self.level == 0 and self._starts_statement(index):
            if self.block.kind == 'exprfunc':
                self._close_expression_function()
            self.header.clear()            # no `;` at the end of the line before
        if self.lang.name == 'R' and self.block.kind == 'exprfunc' and self.level == 0 and not self.header \
                and prev.text == ')' and self.block.expr_line == prev.line \
                and self.block.func.tokens[-1][0] is prev:
            return                             # `f <- function(x)`, and its body on the next line
        while self.block.kind == 'exprfunc' and self.lang.name not in ('C#', 'Dart') and self.level == 0 and len(self.blocks) > 1 \
                and not self._continues(prev, nxt) and not nxt.col > self.block.indent >= 0:
            self._close_expression_function()
            if self.lang.name != 'Scala':
                break
        if (self.lang.name in NEWLINE_TERMINATED and self.level == 0 and nxt.text != '{'
                and not self._continues(prev, nxt) and not self._pending_here()):
            self.header.clear()            # a line break ends the statement: `case class A(x)` / `def f`
        if self.lang.name == 'Go' and self.level == 1 and self.text(self.block.opens[0] - 1) in ('var', 'const') \
                and self.text(self.block.opens[0]) == '(' and not self._continues(prev, nxt):
            self.header.clear()            # the next line of `var ( ... )`
        if prev.text == ':' and self.lang.name == 'Scala' and self.level == 0 and not any(
                self.text(item) in _SCALA_TYPED for item in self.header if not isinstance(item, Group)):
            self.header.clear()            # `class A:` opens its body, `def f(a: Int):` goes on with the type
        if not self.virtuals:
            return
        virtual = self.virtuals[-1]
        if virtual.block_index != len(self.blocks) - 1 or virtual.level != self.level:
            return
        if prev.line < virtual.started_line:
            return
        if self._continues(prev, nxt) and not (nxt.kind == 'id' and nxt.text == 'else'):
            return
        if self._pending_here():
            return                         # `for (...)` and its body on the next line: the statement goes on
        self._close_virtuals()

    def _starts_statement(self, index: int) -> bool:
        """JavaScript without semicolons: this line cannot be the rest of the one before."""
        prev, token = self.t[index - 1], self.t[index]
        if token.kind != 'id' and not (token.text in ('[', '@', '#', '*') and self._in_class_body()):
            return False
        if prev.kind == 'op' and prev.text not in (')', ']', '}', '++', '--', '>', '!'):
            return False
        if prev.kind == 'id' and prev.text in _JS_UNFINISHED:
            return False
        if self._in_class_body():
            return token.text not in ('extends', 'implements', 'in', 'instanceof', 'as', 'satisfies') \
                and prev.text not in _JS_MODIFIERS and not self._pending_here()
        if self._pending_here() or self.virtuals:
            return False
        if token.text in _JS_STATEMENTS:
            return True
        return token.text in _JS_CONTEXTUAL and index + 1 < len(self.t) and self.t[index + 1].kind == 'id' \
            and self.t[index + 1].line == token.line

    # -- groups -----------------------------------------------------------
    def _close_group(self, index: int) -> None:
        if self.level == 0:
            self.header.append(index)
            return
        self.block.headers.pop()
        open_index = self.block.opens.pop()
        self._drop_virtuals(len(self.blocks) - 1, self.level + 1)
        self.header.append(Group(open_index, index))
        if (self.lang.braceless_functions and self.text(open_index) == '('
                and self.text(open_index - 1) in self.lang.function_keywords and self.text(index + 1) != '{'):
            result = self._keyword_function(self._statement_items())
            if result is not None and result[0] == 'func':
                new, start_index = result[1]
                if self.level == 0:
                    self.header.clear()
                self._start_function(new, start_index, index, kind='exprfunc')
                return
        if (self._pending_here() and not self.pending.ready and not self.lang.brace_required
                and self.text(open_index) == '('):
            self.pending.ready = True

    def _end_statement(self, index: int) -> None:
        if self.level > 0 and self.lang.csharp_accessors and self.text(self.block.opens[0] - 1) != 'for':
            del self.block.headers[1:]         # a `(` that is not closed, in a file that is being written
            self.block.opens.clear()
        if self.level > 0:
            self.header.append(index)
            return
        if self.block.kind == 'exprfunc' and len(self.blocks) > 1:
            self._close_expression_function()
            self._end_statement(index)
            return
        if self.lang.objc_methods and self.block.kind in ('root', 'scope'):
            self._before_semicolon = list(self.header)
        self.header.clear()
        if self.pending is not None and not self.lang.brace_required:
            self.pending = None
        self._close_virtuals()

    # -- braces -------------------------------------------------------------
    def _open_brace(self, index: int) -> None:
        depth = self.context_depth()
        cdepth = self.context_cdepth()
        func = self.current_function()
        fold = self._folds(index)
        if fold:
            self._push(Block('fold', depth, cdepth=cdepth, opened=index, is_type=fold == 'type'))
            return
        if self._pending_here():
            pending = self.pending
            self.pending = None
            kind = 'arms' if pending.keyword in self.lang.arm_keywords else 'ctrl'
            nests = pending.keyword not in self.lang.try_keywords
            block = Block(kind, depth + 1, cdepth=cdepth + (1 if nests else 0), name=pending.keyword)
            if kind == 'arms':
                block.arm_separators = self.lang.arm_separators
            if self.level == 0:
                self.header.clear()
            self._push(block)
            if func is not None:
                func.note_depth(depth + 1)
            return

        result = self._classify(self._statement_items() or self._old_style_items(index), index)
        if result is None and self.block.kind == 'exprfunc' and self.lang.separate_closures \
                and self.text(index - 1) in ('?', ':'):
            self._push(Block('block', depth, cdepth=cdepth, is_operand=True))
            return
        if self.level == 0:
            self.header.clear()
        if result is None:
            self._push(Block('block', depth, cdepth=cdepth))
            return
        kind, payload = result
        if kind == 'scope':
            self._push(Block('scope', 0, name=payload, keyword=self._scope_keyword))
            return
        new, start_index = payload
        self._start_function(new, start_index, index)

    def _folds(self, index: int) -> str:
        """A `{` inside a declaration that is not its body: the header goes on after the `}`."""
        name = self.lang.name
        if self.block.is_type:
            return 'type'
        prev = self.text(index - 1)
        header = self.header
        if name == 'Zig':
            # `fn f() error{OutOfMemory}!void {`, `fn f() struct { a: u8 } {`
            return 'type' if prev in ('error', 'struct', 'enum', 'union') and any(isinstance(i, Group) for i in header) and any(
                not isinstance(i, Group) and self.text(i) == 'fn' for i in header) else ''
        if name == 'Go':
            # `func f() struct{} {`, `chan interface{}`
            result = len(header) > 2 and isinstance(header[-2], Group) and self.text(self._first(header[0])) == 'func'
            return 'type' if prev in ('struct', 'interface') and (result or self.text(index + 1) == '}') else ''
        if name in ('C++', 'Dart') and self.level == 0 and any(
                isinstance(item, Group) and not isinstance(after, Group) and (
                    self.text(after) == ':' or self.text(after) == 'noexcept' and self.text(after + 1) == ':')
                for item, after in zip(header[:_TYPE_LENGTH], header[1:_TYPE_LENGTH])):
            # constructor initializers: `A() : v_{1} {`, `A() : _m = {} {`
            if name == 'C++':
                return 'init' if self.t[index - 1].kind == 'id' or prev == '>' else ''
            return 'init' if prev in ('=', '>', ',', '(', ':', '??', '?') else ''
        if self.lang.name == 'TypeScript':
            return 'type' if self._opens_type_literal(index, prev) else ''
        return ''

    def _opens_type_literal(self, index: int, prev: str) -> bool:
        header = self.header[-_TYPE_LENGTH:]
        if prev in ('as', 'satisfies', 'keyof', 'is', 'extends') and (prev != 'extends' or self._in_generics(header)):
            return True
        if self._in_generics(header) and prev in ('<', ',', '|', '&', '=>'):
            return True                                    # `useState<{ a: string }>`, `Promise<A | {`
        outer = self.block.headers[0]
        words = [self.text(i) for i in outer[:4] if not isinstance(i, Group)]
        while words and words[0] in ('export', 'declare'):
            words.pop(0)
        if words[:1] == ['type'] and len(words) > 1 and words[1] not in ('=', '.', ':', ','):
            return True                                    # `type Props = {`
        colons = [pos for pos, i in enumerate(header) if not isinstance(i, Group) and self.text(i) == ':']
        if prev in ('|', '&') and colons:
            prev, header = ':', header[:colons[-1] + 1]    # `a: A | {`
        if prev != ':' or any(self.text(i) == '?' and not self._optional_mark(i) for i in header
                              if not isinstance(i, Group)):
            return False
        before = header[:-1]
        if self.level > 0:
            return self.t[self.block.opens[-1]].text == '('     # `(props: {`
        if before and isinstance(before[-1], Group) and self.text(before[-1]) == '()':
            return self.text(before[0]) not in ('case', 'default')               # `f(): {`
        return self.block.kind == 'scope' or any(
            self.text(i) in ('const', 'let', 'var') for i in before if not isinstance(i, Group))

    def _optional_mark(self, index: int) -> bool:
        """The `?` of `name?: T` and `name?(a: T)`, not the one of `c ? (a) : b`."""
        following = self.text(index + 1)
        return following in (':', ')', ',') or (following == '(' and self.lang.name == 'TypeScript'
                                                and self._glued(index))

    def _in_generics(self, items: list) -> bool:
        """Inside the `<...>` of a type: more `<` than `>`, the first one glued to a name."""
        angles = 0
        for item in items[-_TYPE_LENGTH:]:
            if isinstance(item, Group) or self.t[item].kind != 'op':
                continue
            text = self.t[item].text
            if text == '<' and item and (angles or (self.t[item - 1].kind == 'id' and self._glued(item))):
                angles += 1
            elif text in ('>', '>>') and angles:
                angles = max(angles - len(text), 0)
            elif text in _NOT_IN_A_TYPE:
                angles = 0                     # `i<n&&`: it compared
        return angles > 0

    def _glued(self, index: int) -> bool:
        prev, token = self.t[index - 1], self.t[index]
        return prev.end_line == token.line and prev.col + len(prev.source) == token.col

    def _statement_items(self) -> list:
        items = self.header[-_HEADER_LENGTH:]
        initializers = self.lang.name == 'C++' and self.block.kind in ('root', 'scope')
        if self.level > 0 or len(items) > _TYPE_LENGTH and not initializers \
                or (self.lang.name == 'Dart' and self.block.kind == 'block'):      # `{'a': (x) => x, ...}`
            tokens = self.t
            for pos in range(len(items) - 1, -1, -1):
                item = items[pos]
                if not isinstance(item, Group) and tokens[item].text == ',':
                    return items[pos + 1:]
        return items

    def _old_style_items(self, brace: int) -> list:
        """C before 1989: `int f(a, b) int a; char *b; {`. The header of the function, for the `{` at brace."""
        if self.level > 0 or self.current_function() is not None:
            return []
        if self.lang.objc_methods and self.text(brace - 1) == ';':
            method = self._before_semicolon         # `- (void)go; {`: the semicolon is allowed there
            return method if any(not isinstance(i, Group) and self.text(i) in ('-', '+') for i in method) else []
        if self.lang.name != 'C' or self.text(brace - 1) != ';':
            return []
        closed: list[int] = []
        last = brace - 1                       # the `;` of the declaration being read
        for index in range(brace - 2, max(brace - _HEADER_LENGTH, -1), -1):
            token = self.t[index]
            if token.kind == 'op' and token.text in (')', ']'):
                closed.append(index)
            elif token.kind == 'op' and token.text in ('(', '['):
                if not closed:
                    return []
                group = Group(index, closed.pop())
                if not closed and self._names_what_follows(group, last):
                    first = index - 1
                    while first >= 0 and (self.t[first].kind == 'id' or self.text(first) in ('*', '**')):
                        first -= 1
                    return [*range(first + 1, index), group]
            elif closed:
                continue
            elif token.text == ';':
                last = index
            elif token.kind not in ('id', 'num') and token.text not in ('*', '**', ','):
                return []
        return []

    def _names_what_follows(self, group: Group, end: int) -> bool:
        """`(a, b)` before `int a;`: names alone, and one of them declared before end."""
        names = self.inner(group)
        if self.text(group.open) != '(' or not names or any(
                (token.kind == 'id') == bool(pos % 2) or pos % 2 and token.text != ',' for pos, token in enumerate(names)):
            return False
        declared = self.t[group.close + 1:end]
        words = {token.text for token in names if token.kind == 'id'}
        return len(declared) > 1 and declared[0].kind == 'id' and declared[1].text != '(' and any(
            token.text in words for token in declared[1:])

    def _owned_since(self, start_index: int) -> set[int]:
        """The tokens (by id) of the functions that began after start_index, where they count apart."""
        owned: set[int] = set()
        if not self.lang.separate_closures:
            return owned
        start = self.t[start_index]
        for func in reversed(self.functions):
            first = func.tokens[0][0]
            if (first.line, first.col) <= (start.line, start.col):
                break
            owned.update(id(token) for token, _ in func.tokens)
        return owned

    def _start_function(self, new: Function, start_index: int, end_index: int, kind: str = 'func') -> None:
        in_parameters = False              # an operator can be the name: `func || (a: T)`
        inside = self._owned_since(start_index)
        for j in range(start_index, end_index + 1):
            if id(self.t[j]) in inside:
                continue                   # the function of a default value: `f(done = () => a || b)`
            new.own(self.t[j])
            in_parameters = in_parameters or self.t[j].text == '('
            if in_parameters and j < end_index and self.t[j].kind == 'op' and self.t[j].text != '&&' \
                    and is_decision(self.lang, self.t, j):
                new.complexity += 1        # a default value: `f(a = b ?? c)`; `&&` is a reference in C++
        self._push(Block(kind, 0, func=new, expr_line=self.t[end_index].line,
                         indent=self._line_indent(start_index) if kind == 'exprfunc' and self.lang.name == 'Scala' else -1))
        self.functions.append(new)

    def _line_indent(self, index: int) -> int:
        """Column of the line that declares a function: without braces, its body is every line further to the right."""
        first = index
        while first and self.t[first - 1].end_line == self.t[index].line and self.text(first - 1) not in ('{', '}', ';', '=', '=>'):
            first -= 1
        return self.t[first].col

    def _close_brace(self, index: int) -> None:
        while self.block.kind == 'exprfunc' and len(self.blocks) > 1:
            self._close_expression_function()
        if len(self.blocks) == 1:
            self.header.clear()
            return
        top = len(self.blocks) - 1
        self.virtuals = [v for v in self.virtuals if v.block_index < top]
        closed = self.blocks.pop()
        if closed.kind == 'fold':
            self.header.append(Group(closed.opened, index))
            return
        self._last_closed_keyword = closed.name if closed.kind == 'ctrl' else ''
        if closed.func is not None:
            self._finish_function(closed.func)
        if self.level == 0 and not closed.is_operand:
            self.header.clear()
        self._close_virtuals()
        if self.pending is not None and self.pending.block_index >= len(self.blocks):
            self.pending = None

    # -- expression-bodied functions --------------------------------------------
    def _maybe_expression_function(self, index: int) -> bool:
        if self.text(index + 1) == '{' and self.lang.name not in ('C#', 'Dart'):
            return False
        if self.block.kind == 'arms' and self.t[index].text == '=>':
            return False                       # `Circle(var r) => r * 2,` in a switch
        if self.lang.csharp_accessors and (self.level > 0 or len(self.header) > _TYPE_LENGTH or self._is_assignment(self.header)):
            return False                       # `items.Select(x => x.Id)`, `Func<int> f = () => 1`: lambdas
        items = self._statement_items()
        if not items:
            return False
        if self.t[index].text == '=' and not any(
                not isinstance(i, Group) and self.t[i].text in self.lang.function_keywords for i in items):
            return False                       # `val x = 1`
        if self.t[index].text == '=>' and self.lang.separate_closures:
            result = self._arrow(items)
        else:
            result = self._classify(items, index, expression=True)
        if result is not None and result[0] == 'scope' and result[1].startswith('#prop:') \
                and self.lang.csharp_accessors and self.t[index].text == '=>':
            name = self._qualified('get_' + result[1][6:])     # `bool IsRich => expr;`: a getter
            func = Function(name, self.t[index].line)
            func.parameter_count = 0
            func.long_name = name
            result = ('func', (func, index))
        if result is None or result[0] != 'func':
            return False
        new, start_index = result[1]
        if self.level == 0:
            self.header.clear()
        self._start_function(new, start_index, index, kind='exprfunc')
        return True

    def _is_assignment(self, items: list) -> bool:
        return any(not isinstance(i, Group) and self.text(i) in ('=', 'return', '+=') for i in items)

    def _close_expression_function(self) -> None:
        closed = self.blocks.pop()
        self._drop_virtuals(len(self.blocks), 0)
        if closed.func is not None:
            self._finish_function(closed.func)

    def _finish_function(self, func: Function) -> None:
        """Per-language extras once a function's tokens are all known."""
        outer = self.current_function()
        if outer is not None and func.end_line > outer.end_line:
            outer.end_line = func.end_line     # `(a) => (b) => {`: the outer one ends with the inner one
        if self.lang.name == 'PowerShell' and func.parameter_count == 0:
            func.parameter_count = self._powershell_param_block(func)
        elif self.lang.name == 'R':
            func.complexity += self._r_switch_arms(func)

    def _powershell_param_block(self, func: Function) -> int:
        """`function f { param([int]$a, $b) ... }`: the parameters live in the body's `param(...)`."""
        tokens = [token for token, _ in func.tokens]
        for pos, token in enumerate(tokens[:-1]):
            if token.text == 'param' and tokens[pos + 1].text == '(':
                inner, depth = [], 0
                for later in tokens[pos + 1:]:
                    if later.kind == 'op' and later.text in '([{':
                        depth += 1
                        if depth == 1:
                            continue
                    elif later.kind == 'op' and later.text in ')]}':
                        depth -= 1
                        if depth == 0:
                            break
                    inner.append(later)
                return len(split_params(inner))
            if token.text == '{' and pos > 2:
                break                      # `param` must open the body
        return 0

    def _r_switch_arms(self, func: Function) -> int:
        """R's `switch(x, a = ..., b = ..., default)`: each named alternative is one decision."""
        tokens = [token for token, _ in func.tokens]
        arms = 0
        for pos, token in enumerate(tokens[:-1]):
            if token.text != 'switch' or tokens[pos + 1].text != '(':
                continue
            depth = 0
            for later_pos in range(pos + 1, len(tokens)):
                later = tokens[later_pos]
                if later.kind == 'op' and later.text in '([{':
                    depth += 1
                elif later.kind == 'op' and later.text in ')]}':
                    depth -= 1
                    if depth == 0:
                        break
                elif depth == 1 and later.text == '=' and later_pos + 1 < len(tokens) \
                        and tokens[later_pos + 1].text not in (',', ')'):
                    arms += 1              # `a = value`; `a = ,` falls through to the next arm
        return arms

    # -- header classification ----------------------------------------------
    def _classify(self, items: list, brace_index: int, expression: bool = False):
        lang = self.lang
        items = self._declaration_items(items)
        if not items:
            return None
        texts = [self.text(i) for i in items]

        if lang.separate_closures and not expression and texts[-1] == '=>':
            return self._arrow(items[:-1])

        if lang.scope_keywords:
            scope = self._scope(items)
            if scope is not None:
                return scope

        if lang.objc_methods:
            for pos, item in enumerate(items):
                if not isinstance(item, Group) and self.text(item) in ('-', '+') and (
                        pos == 0 or self.t[item].line > self._last_line(items[pos - 1])):
                    return self._objc_method(items[pos:])

        if lang.name == 'PowerShell' and self.block.kind == 'scope' and not expression:
            result = self._powershell_method(items)
            if result is not None:
                return result

        if lang.name == 'Dart':
            result = self._dart_getter(items)
            if result is not None:
                return result

        if lang.function_keywords:
            result = self._keyword_function(items)
            if result is not None:
                return result

        if lang.method_shorthand and not expression:
            result = self._method_shorthand(items)
            if result is not None:
                return result

        if lang.declaration_functions:
            result = self._declaration(items)
            if result is not None:
                return result

        if lang.csharp_accessors:
            result = self._accessor(items)
            if not expression or result is not None:
                return result
        return None

    def _declaration_items(self, items: list) -> list:
        """The header without what decorates it: `@Foo(1)`, `[Attr]`, `#[derive(X)]`, `template <...>`."""
        name = self.lang.name
        if name in _AT_ANNOTATIONS:
            if not any(not isinstance(i, Group) and self.text(i) == '@' for i in items):
                return items
            kept, pos = [], 0
            while pos < len(items):
                if isinstance(items[pos], Group) or self.text(items[pos]) != '@' or pos + 1 >= len(items) \
                        or isinstance(items[pos + 1], Group) or self.text(items[pos + 1]) == 'interface':
                    kept.append(items[pos])
                    pos += 1
                    continue
                pos += 2
                while pos + 1 < len(items) and self.text(items[pos]) in ('.', ':') \
                        and not isinstance(items[pos + 1], Group):
                    pos += 2
                if pos < len(items) and isinstance(items[pos], Group) and self.text(items[pos]) == '()' \
                        and self._glued(items[pos].open):
                    pos += 1
            return kept
        if name in ('Rust', 'PHP'):
            while len(items) > 1 and self.text(items[0]) == '#':
                items = items[3:] if self.text(items[1]) == '!' else items[2:]
        elif name == 'C#':
            while items and isinstance(items[0], Group) and self.text(items[0]) == '[]':
                items = items[1:]
        elif name == 'C++':
            while len(items) > 1 and self.text(items[0]) == 'template' and self.text(items[1]) == '<':
                angle = 0
                for pos in range(1, len(items)):
                    if isinstance(items[pos], Group):
                        continue
                    text = self.text(items[pos])
                    angle += {'<': 1, '>': -1, '>>': -2}.get(text, 0)
                    if angle <= 0:
                        break
                items = items[pos + 1:]
        return items

    def _last_line(self, item) -> int:
        if isinstance(item, Group):
            return self.t[item.close].line
        return self.t[item].line

    def _scope(self, items: list):
        lang = self.lang
        for pos, item in enumerate(items):
            if isinstance(item, Group):
                if pos == 1 and self._is_macro(items, 0):
                    continue                   # `UCLASS(Blueprintable) class API A {`
                break
            word = self.text(item)
            if word not in lang.scope_keywords or self.text(item - 1) in ('.', '::'):
                continue
            if lang.name == 'Kotlin' and word == 'enum':
                continue
            if word == 'record' and pos + 1 < len(items) and isinstance(items[pos + 1], Group):
                return None                    # `void record(long amount) {`: a method, only a name makes a type
            if self.text(item - 1) in lang.function_keywords:
                return None                    # `function enum($x) {`: a name
            if lang.name == 'Swift' and self.text(item + 1) in ('func', 'var', 'let', 'subscript'):
                continue                       # `class func make() {`: a type method
            self._scope_keyword = word
            if lang.name == 'Rust' and word == 'impl':
                return ('scope', self._rust_impl_name(items[pos + 1:]))
            name = ''
            for later_pos in range(pos + 1, len(items)):
                later = items[later_pos]
                if isinstance(later, Group):
                    if self.text(later) == '()' and self._is_macro(items, later_pos - 1, _C_ATTRIBUTES):
                        continue               # `class __declspec(dllexport) Status {`
                    if lang.name == 'C++' and self.text(later) == '[]' and not name:
                        continue               # `struct [[nodiscard]] Status {`
                    break
                if self.t[later].kind == 'id':
                    if name and self.text(later) in ('final', 'sealed', 'abstract'):
                        break
                    name = self.source(later)
                    if lang.name not in ('C', 'C++', 'Objective-C') or self.text(item + 1) == ':':
                        break                  # else `class API_EXPORT Status {`: the last word names it
                elif name:
                    break
            if lang.name in _C_FAMILY and name:
                angle = 0
                for later_pos in range(pos + 1, len(items)):       # `struct Pair *A::f() {`, `struct V operator+() {`
                    if not isinstance(items[later_pos], Group):
                        angle += {'<': 1, '>': -1, '>>': -2}.get(self.text(items[later_pos]), 0)
                    if angle > 0:
                        continue               # `struct Function<int(int)> {`
                    if self.text(items[later_pos]) in (':', '='):
                        break                  # the base classes
                    if self.text(items[later_pos]) == 'operator' or self.text(items[later_pos]) == '()' \
                            and self.t[self._first(items[later_pos]) - 1].kind == 'id' \
                            and (not self._is_macro(items, later_pos - 1, _C_ATTRIBUTES) or (
                                later_pos == len(items) - 1 and later_pos > pos + 2
                                and self.text(items[later_pos - 1]) not in _C_ATTRIBUTES)):
                        return None            # `struct table *TABLE(VALUE hash) {`: a function too
            if lang.name == 'C#' and word == 'namespace':
                return ('scope', '#ns:' + name)    # Lizard qualifies C# members by class only
            return ('scope', name)
        if lang.name == 'Java' and any(not isinstance(i, Group) and self.text(i) == 'new' for i in items):
            return ('scope', '(anonymous)')     # anonymous class: Lizard names its methods `(anonymous)::m`
        return None

    def _rust_impl_name(self, items: list) -> str:
        """`impl<T> Trait for Type<T>` -> 'Type'; `impl Type` -> 'Type'; paths keep their last segment."""
        words = [i for i in items if not isinstance(i, Group)]
        texts = [self.text(i) for i in words]
        if 'for' in texts:
            words = words[texts.index('for') + 1:]
        name, angle = '', 0
        for item in words:
            t = self.text(item)
            if t in ('<', '>', '>>'):
                angle += {'<': 1, '>': -1, '>>': -2}[t]
                if angle <= 0 and name:
                    break
                continue
            if angle > 0:
                continue
            if t == 'where':
                break
            if self.t[item].kind == 'id' and t not in ('dyn', 'mut', 'unsafe'):
                name = t
        return name

    def _qualified(self, name: str) -> str:
        if not self.lang.qualify:
            return name
        path = self.scope_path()
        if not path:
            return name
        return '::'.join(path + [name])

    def _make(self, name: str, name_index: int, group: Group | None, start_index: int,
              trailer: list | None = None) -> tuple:
        func = Function(name, self.t[name_index].line)
        if group is not None:
            inner = self.inner(group)
            func.params = split_params(inner, ignore=('*', '/'), angles=self.lang.name != 'Go',
                                       named_groups=self.lang.name == 'Dart')
            if self.lang.ignored_params:
                func.params = [p for p in func.params if not self._is_receiver(p)]
            long = name
            if self.lang.name == 'C#':      # Lizard: `A::m` as the name, `Ns::A::m(...)` as the long name
                namespaces = [b.name[4:] for b in self.blocks if b.kind == 'scope' and b.name.startswith('#ns:')]
                long = '::'.join(namespaces + [name])
            func.long_name = f'{long}({join_tokens(inner)})'
            if trailer:
                func.long_name += ' ' + join_tokens(trailer)
        else:
            func.long_name = name
            if self.lang.paramless_functions:
                func.parameter_count = 0
        return ('func', (func, start_index))

    def _is_receiver(self, param: list[Token]) -> bool:
        """Rust `self`, `&self`, `&'a mut self`, `mut self`, `self: Box<Self>`."""
        words, skip = [], False
        for token in param:
            if skip:
                skip = False
                continue
            if token.text == "'":
                skip = True                # a lifetime: `'a`
                continue
            if token.text not in ('&', 'mut'):
                words.append(token.text)
        return bool(words) and words[0] in self.lang.ignored_params

    def _keyword_function(self, items: list):
        lang = self.lang
        for pos, item in enumerate(items):
            if isinstance(item, Group):
                continue
            word = self.text(item)
            if word not in lang.function_keywords or self.text(item - 1) in ('.', '::'):
                continue
            if lang.name == 'PowerShell' and self.text(item - 1) == '-' and self._glued(item):
                continue                       # `Get-ChildItem -Filter name`
            rest = items[pos + 1:]
            if lang.name == 'Go' and pos and (isinstance(items[pos - 1], Group) or self.text(items[pos - 1]) in (
                    'map', '*', 'chan', '<-')):
                return None                    # `[]func(int) error{`: a list of functions, not a function
            if word == 'constructor' and lang.name == 'Kotlin' and self.block.kind != 'scope':
                continue
            if word in ('init', 'deinit', 'subscript', 'constructor', 'fallback', 'receive'):
                if not rest or isinstance(rest[0], Group) or self.text(rest[0]) in ('?', '!', '<'):
                    group = next((r for r in rest if isinstance(r, Group)), None)
                    return self._make(self._qualified(word), item, group, item)
            if lang.name == 'Go' and rest and isinstance(rest[0], Group):
                if len(rest) > 2 and not isinstance(rest[1], Group) and self.t[rest[1]].kind == 'id' \
                        and self._first_group(rest[2:4]) == '()':
                    rest = rest[1:]                # method receiver `func (r *T) Name(`
                else:                              # a function literal, separate like Lizard does
                    name = self._assigned_name(items[:pos]) or '(anonymous)'
                    return self._make(name, item, rest[0], item)
            if lang.name in ('Swift', 'Scala') and rest and not isinstance(rest[0], Group) \
                    and (self.t[rest[0]].kind == 'op' or (self.text(rest[0]).endswith('_')
                                                          and self.text(rest[0] + 1) not in ('(', '[', ':', '=', '.')
                                                          and self._glued(rest[0] + 1))):
                symbol = self._symbol_name(rest)           # `static func == (`, `def +(`, `def unary_-`
                return self._symbolic_function(*symbol) if symbol else None
            name_parts: list[int] = []
            angle = 0
            group = None
            for later in rest:
                if isinstance(later, Group):
                    if angle:
                        continue
                    if self.text(later) == '[]' and lang.name in ('Scala', 'Go'):
                        continue                   # type parameters `def f[T](`, `func Map[T any](`
                    group = later
                    break
                t = self.text(later)
                if t == '<':
                    angle += 1
                    continue
                if t in ('>', '>>'):
                    angle = max(angle - len(t), 0)
                    continue
                if angle:
                    continue
                if t == '*' and lang.separate_closures or t == '&' and lang.name == 'PHP' and not name_parts:
                    continue
                if t in ('?', '?.') and lang.name == 'Kotlin':
                    name_parts = []            # `fun String?.orEmpty(`: a nullable receiver
                    continue
                if t == '@' and lang.name == 'Zig' and self.kind(later + 1) == 'str':
                    continue                   # `fn @"textDocument/hover"(`
                if self.t[later].kind == 'id' or (lang.name == 'Zig' and t[:1] == '"') or t in ('.', '::') or (lang.name == 'Perl' and t == "'"):
                    name_parts.append(later)
                    continue
                break
            idents = [i for i in name_parts if self.t[i].kind in ('id', 'str')]
            if lang.name in ('Kotlin', 'Swift', 'Scala', 'Zig', 'Go', 'Solidity', 'TTCN-3', 'PHP', 'Rust',
                             'PowerShell') and idents:
                name = self.source(idents[-1])
            elif idents:
                name = ''.join(self.text(i) for i in name_parts)
            else:
                name = ''
            if group is None and not lang.paramless_functions and not (lang.name == 'Scala' and name):
                continue
            if not name:
                if not lang.separate_closures:
                    return None
                name = self._assigned_name(items[:pos]) or '(anonymous)'
                name_index = item
            else:
                name_index = idents[-1]
            start = item if lang.separate_closures and name == '(anonymous)' else name_index
            trailer = None
            if lang.name == 'TTCN-3' and group is not None:
                after = items[items.index(group) + 1:]
                trailer = [self.t[i] for i in self._flat(after)] or None
            return self._make(self._qualified(name), name_index, group, start, trailer)
        return None

    def _first_group(self, items: list) -> str:
        """`()` for `(a int)` and for `[P any](a P)`, whose type parameters come before."""
        kinds = [self.text(i) if isinstance(i, Group) else '' for i in items]
        return kinds[1] if kinds[0] == '[]' and len(kinds) > 1 else kinds[0]

    def _symbol_name(self, items: list) -> tuple | None:
        """A function named by an operator: (its text, index of its first token, its parameters)."""
        first = items[0]
        if isinstance(first, Group):
            return None
        last = first
        for item in items[1:]:
            if isinstance(item, Group) or item != last + 1 or not self._glued(item) \
                    or (self.t[item].kind == 'id' and not self.text(last).endswith('_')):
                break
            if self.text(item) == '<' and self.t[item + 1].kind == 'id' and self._glued(item + 1):
                break                          # `==<T>(`: type parameters
            last = item
        group = next((i for i in items if isinstance(i, Group) and self.text(i) == '()'), None)
        name = ''.join(self.text(i) for i in range(first, last + 1))
        return (name, first, group) if group is not None or self.lang.name == 'Scala' else None

    def _symbolic_function(self, name: str, index: int, group: Group | None) -> tuple:
        return self._make(self._qualified(name), index, group, index)

    def _assigned_name(self, items: list) -> str:
        """`const h = function(` / `h: function(` / `this.h = (` -> 'h'."""
        items = list(items)
        while items and not isinstance(items[-1], Group) and self.text(items[-1]) in ('async', 'export', 'default'):
            items.pop()
        if len(items) >= 2 and not isinstance(items[-1], Group) and self.text(items[-1]) in ('=', ':', ':=', '<-',
                                                                                              '<<-'):
            target = items[-2]
            if self.text(items[-1]) == ':' and any(
                    not isinstance(i, Group) and self.text(i) == '?' for i in items[:-3]):
                return ''                          # `c ? f : (x) =>`: a ternary branch, not a key
            if self.text(items[-1]) == '=' and self.lang.separate_closures:
                # `name: (a) => T = (a) => ...`: the annotated name, not the last word of its type
                for pos, item in enumerate(items[:-1]):
                    if pos and not isinstance(item, Group) and self.text(item) == ':' \
                            and not isinstance(items[pos - 1], Group) and self.t[items[pos - 1]].kind == 'id':
                        target = items[pos - 1]
                        break
            if not isinstance(target, Group) and (self.t[target].kind == 'id'
                                                  or self.text(target) in self.lang.lexer.label_words):
                return self.text(target)
            if self.lang.name == 'R' and not isinstance(target, Group) and self.text(target).startswith('`'):
                return self.text(target).strip('`')     # `` `%+%` <- function(a, b) ``
        return ''

    def _arrow(self, items: list):
        """JS/TS arrow function: `(a, b) =>`, `x =>`, `async (a): T =>`."""
        items = list(items)
        if not items:
            return None
        # `(a): RetType =>`: drop the return type annotation, whatever is in it
        first = max((k for k, i in enumerate(items) if not isinstance(i, Group) and self.text(i) in ('=', '=>')),
                    default=-1)
        ternary = any(not isinstance(i, Group) and self.text(i) == '?' for i in items)
        for k in range(first + 2, len(items)):
            if isinstance(items[k], Group) or self.text(items[k]) != ':' or ternary \
                    or not isinstance(items[k - 1], Group) or self.text(items[k - 1]) != '()':
                continue
            if k >= 2 and k - 2 > first and not isinstance(items[k - 2], Group) \
                    and self.t[items[k - 2]].kind == 'id' and self.text(items[k - 2]) not in _BEFORE_ARROW:
                return None                    # `function f(a): (b) => T {`, `m(a): (b) => T;`: a type
            if isinstance(items[-1], Group) and k == len(items) - 2 \
                    and self._arrow_is_type(items[-1]):
                return None                    # `(a): (b) => T => {`: the arrow of the type
            items = items[:k]
            break
        last = items[-1]
        if isinstance(last, Group):
            if self.text(last) != '()':
                return None
            inner = self.inner(last)
            before = items[:-1]
            start = last.open
            if before and not isinstance(before[-1], Group) and self.t[before[-1]].kind == 'id' \
                    and self.text(before[-1]) not in _BEFORE_ARROW:
                return None                        # `call(x) =>` cannot start an arrow
        elif self.t[last].kind == 'id':
            inner = [self.t[last]]
            before = items[:-1]
            start = last
        else:
            return None
        if self._is_function_type(before):
            return None
        named = self._skip_generics(before, len(before) - 1)       # `const f = <T>(x: T) =>`
        name = self._assigned_name(before[:named + 1]) or '(anonymous)'
        func = Function(name, self.t[start].line)
        func.params = split_params(inner)
        func.long_name = name if name == '(anonymous)' else f'{name}({join_tokens(inner)})'
        return ('func', (func, start))

    def _in_type_parentheses(self) -> bool:
        """Inside the `(...)` or `[...]` of a type: `a: string | ((x: T) => void)`, `x as [T, (a: A) => B]`."""
        headers, opens = self.block.headers, self.block.opens
        for level in range(self.level, 0, -1):
            around = headers[level - 1][-_TYPE_LENGTH:]
            if not around or isinstance(around[-1], Group):
                continue
            prev = self.text(around[-1])
            if prev in ('as', 'satisfies', '|', '&') or self._in_generics(around):
                return True
            if prev == ':' and not any(self.text(i) == '?' and not self._optional_mark(i) for i in around
                                       if not isinstance(i, Group)):
                if level > 1 and self.text(opens[level - 2]) == '(':
                    return True
                if level == 1 and len(around) > 1 and isinstance(around[-2], Group) and self.text(around[-2]) == '()' \
                        and self.text(self._first(around[0])) not in ('case', 'default'):
                    return True                # `function f(): [string, (a: T) => void]`
                if level == 1 and (self.block.kind == 'scope' or any(
                        self.text(i) in ('const', 'let', 'var') for i in around if not isinstance(i, Group))):
                    return True
        return False

    def _arrow_is_type(self, group: Group) -> bool:
        """`(a): (b: B) => C => {`: one more arrow follows before the statement ends."""
        depth = 0
        for index in range(group.close + 2, len(self.t)):
            token = self.t[index]
            if token.kind != 'op':
                continue
            if token.text in ('(', '[', '{'):
                depth += 1
            elif token.text in (')', ']', '}'):
                depth -= 1
                if depth < 0:
                    return False
            elif depth == 0 and token.text in ('=>', ';', ',', '='):
                return token.text == '=>'
        return False

    def _is_function_type(self, before: list) -> bool:
        """TS `name: (a: T) => R` in a parameter list, class field or variable annotation is a type."""
        outer = [self.text(i) for i in self.block.headers[0][:4] if not isinstance(i, Group)]
        while outer and outer[0] in ('export', 'declare'):
            outer.pop(0)
        if self.block.is_type or (outer[:1] == ['type'] and len(outer) > 1 and outer[1] not in ('=', '.', ':')):
            return True                            # inside `type Handler = ...` or `{ onChange: (x) => void }`
        if self._in_type_parentheses():
            return True
        if not before or isinstance(before[-1], Group):
            return False
        prev = self.text(before[-1])
        if prev in ('<', '|', '&', 'extends', 'keyof'):
            return True                            # inside generics or a union of types
        angles = 0
        for item in before:
            if not isinstance(item, Group):
                text = self.t[item].text
                angles = 0 if text in _NOT_IN_A_TYPE else angles + {'<': 1, '>': -1}.get(text, 0)
        if angles > 0:
            return True                            # `Record<string, (x: T) => void>`
        if prev != ':':
            return False
        texts = [self.text(i) for i in before[:-1]]
        if any(self.text(i) == '?' and not self._optional_mark(i) for i in before[:-1] if not isinstance(i, Group)):
            return False                           # `cond ? a : (x) => y`: a ternary branch
        if self.level > 0:
            return self.t[self.block.opens[-1]].text == '('   # parameter annotation
        if self.block.kind == 'scope':
            return True                            # class field annotation
        return len(texts) >= 1 and any(t in ('let', 'const', 'var') for t in texts)

    def _method_shorthand(self, items: list):
        """`name(params) [: ReturnType] {` in a JS/TS class or object literal."""
        groups = [pos for pos in range(len(items) - 1, 0, -1)
                  if isinstance(items[pos], Group) and self.text(items[pos]) == '()']
        for nth, pos in enumerate(groups):
            # The last parentheses can be of the type: `on(f: F): () => void {`, `all(): (A | B)[] {`
            typed = pos + 1 < len(items) and not isinstance(items[pos + 1], Group) and self.text(items[pos + 1]) == ':'
            result = self._method_with_parameters(items, pos) if typed or nth == 0 else None
            if result is not None:
                return result
        return None

    def _method_with_parameters(self, items: list, group_pos: int):
        trailer = items[group_pos + 1:]
        if trailer and (isinstance(trailer[0], Group) or self.text(trailer[0]) != ':'):
            return None
        k = self._skip_generics(items, group_pos - 1)
        if k >= 0 and isinstance(items[k], Group) and self.text(items[k]) == '[]' and (
                k == 0 or self.text(items[k - 1]) in (',', '*', *_JS_MODIFIERS)):
            return self._make('[' + join_tokens(self.inner(items[k])) + ']', items[k].open, items[group_pos],
                              items[k].open)       # `[Symbol.iterator]() {`
        if k < 0 or isinstance(items[k], Group):
            return None
        name_index = items[k]
        name = self.text(name_index)
        # in a class body every word is a name: `delete(id) {`, `catch(handler) {`
        if self.t[name_index].kind not in ('id', 'str') or (
                name in self.not_a_name and not self._in_class_body()):
            return None
        before = items[:k]
        if before and self.text(before[-1]) == ',':
            before = []                        # `{ data, setup(props) {`: the member before it
        if before and (isinstance(before[-1], Group) or self.text(before[-1]) in DECLARATION_BLOCKERS):
            return None
        start = name_index
        if before and self.text(before[-1]) in ('get', 'set'):
            start = before[-1]
            name = f'{self.text(before[-1])} {name}'
        group = items[group_pos]
        func = Function(name, self.t[start].line)
        inner = self.inner(group)
        func.params = split_params(inner)
        func.long_name = f'{name}({join_tokens(inner)})'
        return ('func', (func, start))

    def _dart_getter(self, items: list):
        """Dart accessors, named like JavaScript's: `int get value {` / `get value =>` -> 'get value'
        (no parameter list), `set value(int v) {` -> 'set value'."""
        while items and not isinstance(items[-1], Group) and self.text(items[-1]) in ('async', 'sync', '*'):
            items = items[:-1]                 # `Future<int> get next async => ...`
        group = items[-1] if items and isinstance(items[-1], Group) and self.text(items[-1]) == '()' else None
        head = items[:-1] if group is not None else items
        if len(head) < 2 or any(isinstance(i, Group) for i in head[-2:]) or self.t[head[-1]].kind != 'id':
            return None
        keyword = self.text(head[-2])
        if keyword not in ('get', 'set') or (keyword == 'get') != (group is None):
            return None
        if any(not isinstance(i, Group) and self.text(i) in ('=', 'return') for i in head[:-2]):
            return None
        name = self._qualified(f'{keyword} {self.text(head[-1])}')
        func = Function(name, self.t[head[-1]].line)
        if group is None:
            func.parameter_count = 0
            func.long_name = name
        else:
            inner = self.inner(group)
            func.params = split_params(inner)
            func.long_name = f'{name}({join_tokens(inner)})'
        return ('func', (func, head[-2]))

    def _powershell_method(self, items: list):
        """PowerShell class member `[int] Add([int] $a) {` or constructor `Point() {`."""
        if not items or not isinstance(items[-1], Group) or self.text(items[-1]) != '()':
            return None
        if len(items) < 2 or isinstance(items[-2], Group) or self.t[items[-2]].kind != 'id':
            return None
        name_index = items[-2]
        name = self._qualified(self.source(name_index))
        func = Function(name, self.t[name_index].line)
        inner = self.inner(items[-1])
        func.params = split_params(inner)
        func.long_name = f'{name}({join_tokens(inner)})'
        start = name_index
        for pos in range(len(items) - 2, -1, -1):
            if self.t[self._first(items[pos])].line != self.t[name_index].line:
                break
            start = self._first(items[pos])
        return ('func', (func, start))

    def _first(self, item) -> int:
        return item.open if isinstance(item, Group) else item

    def _skip_generics(self, items: list, k: int) -> int:
        if k < 0 or isinstance(items[k], Group) or self.text(items[k]) not in ('>', '>>'):
            return k
        angle = 0
        while k >= 0:
            if not isinstance(items[k], Group):
                t = self.text(items[k])
                if t == '>':
                    angle += 1
                elif t == '>>':
                    angle += 2
                elif t == '<':
                    angle -= 1
                    if angle <= 0:
                        return k - 1
            k -= 1
        return -1

    def _declaration(self, items: list):
        """C-style `[modifiers] type name(params) [trailer] {`."""
        if self.lang.name == 'Java' and self.block.kind == 'scope' and self.level == 0:
            while items and self.text(items[0]) == ',':
                items = items[1:]              # `A { ... }, B("x") {`: the constant before it
            if self.block.keyword == 'enum' and len(items) == 2 and self.text(items[0]) != self.block.name:
                return None                    # `PLUS("+") {`: the body of a constant, not a method
            if self.block.keyword == 'record' and items and not isinstance(items[-1], Group) \
                    and self.text(items[-1]) == self.block.name and all(
                        self.text(i) in ('public', 'private', 'protected') for i in items[:-1]):
                name = self._qualified(self.block.name)       # `Range { ... }`: the compact constructor
                func = Function(name, self.t[items[-1]].line)
                func.parameter_count = 0
                func.long_name = f'{name}()'
                return ('func', (func, items[-1]))
        if self.lang.name == 'Objective-C' and self.text(self._first(items[0]) - 1) in _OBJC_CONTAINERS:
            if self.text(self._first(items[0]) - 1) != 'implementation':
                return None                    # `@interface Cache () {`: its variables
            items = items[1:]                  # `@implementation Cache (Disk)`, and then a function of C
            while items and isinstance(items[0], Group):
                items = items[1:]
            if not items:
                return None
        if self.lang.name == 'Objective-C' and any(
                self.text(i) == '^' for i in items if not isinstance(i, Group)) and self.current_function():
            return None                        # `^BOOL(id x) {`: a block, part of the method
        if self.lang.name in _C_FAMILY and self.text(items[0]) == 'typedef':
            return None                        # `typedef NS_ENUM(NSInteger, Status) {`
        if self.lang.name in _C_FAMILY and len(items) == 2 and self.block.kind != 'scope' and self.current_function():
            return None                        # `list_for_each_entry(p, head, list) {`: a loop, not a function
        for pos, item in enumerate(items):
            if not isinstance(item, Group) or self.text(item) != '()' or pos == 0:
                continue
            if self.lang.name == 'Dart' and self.text(items[pos - 1] if not isinstance(items[pos - 1], Group) else 0) \
                    == 'Function' and pos + 1 < len(items):
                continue                       # `void Function(int) handler(`: the type it returns
            operator = self._operator_name(items, pos)
            if operator is not None:
                k, operator_text = operator
            else:
                k = self._skip_generics(items, pos - 1)
                operator_text = ''
            if k < 0 or isinstance(items[k], Group):
                continue
            name_index = items[k]
            name_token = self.t[name_index]
            if name_token.kind != 'id' or name_token.text in self.not_a_name:
                continue
            start = k
            tilde = start >= 1 and not isinstance(items[start - 1], Group) and self.text(items[start - 1]) == '~'
            if tilde:
                start -= 1
            joiners = ('::', '.') if self.lang.name in ('Dart', 'C#') else ('::',)     # Dart `Point.origin(`, C# `IFoo.Go(`
            while start >= 2 and not isinstance(items[start - 1], Group) and self.text(items[start - 1]) in joiners:
                owner = self._skip_generics(items, start - 2)      # `List<T>::push(`
                if owner < 0 or isinstance(items[owner], Group) or self.t[items[owner]].kind != 'id':
                    break
                start = owner
            before = items[:start]
            if before:
                prev = before[-1]
                if isinstance(prev, Group) and self.text(prev) == '()' and not self._is_macro(before, -2) and not (
                        self.lang.name == 'C#' and all(not isinstance(i, Group) and self.text(i) in _CSHARP_MODIFIERS
                                                       for i in before[:-1])
                        or self.lang.name == 'C++' and self.text(before[0]) in ('requires', 'explicit')
                        or self.lang.name == 'Dart' and len(before) > 1 and not isinstance(before[-2], Group)
                        and self.text(before[-2]) == 'Function'):
                    continue                   # C#: `(int Min, int Max) Range(` returns a tuple
                nullable = self.lang.name in ('Dart', 'C#') and self.text(prev) == '?'     # `int? f(`
                if not isinstance(prev, Group) and not nullable:
                    if self.text(prev) in DECLARATION_BLOCKERS and not (
                            self.text(prev) == '&&' and self.lang.name == 'C++' and self.block.kind in ('root', 'scope')):
                        continue               # else `T&& take() {`
                    if self.t[prev].kind != 'id' and self.text(prev) not in ('*', '&', '>', '>>', '**', '&&', ']',
                                                                               '^'):
                        continue
            if any(not isinstance(b, Group) and self.text(b) in ('=', 'return') for b in before):
                continue
            trailer = items[pos + 1:]
            if self.lang.name in _C_FAMILY and trailer:
                if start == k and self._is_macro(items, k) and (
                            self.text(trailer[0]) not in TRAILER_STARTS or self.text(trailer[0]) in ('const', '&')) \
                        and any(self.text(i) == '()' for i in trailer) and all(
                            isinstance(b, Group) or self.text(b) in _C_STORAGE or self._is_macro([b], 0) for b in before):
                    continue                   # `API(int) f() {`: what comes later is the name
                skip = 0                       # `int f() EXCLUDES(mu) {`
                while self._is_macro(trailer, skip):
                    skip += 2 if skip + 1 < len(trailer) and self.text(trailer[skip + 1]) == '()' else 1
                trailer = trailer[skip:]
            if trailer and (isinstance(trailer[0], Group) or self.text(trailer[0]) not in TRAILER_STARTS):
                continue
            named = items[k:k + 1] if self.lang.name == 'C#' and '~' not in self.text(items[k - 1]) else items[start:k + 1]
            if any(isinstance(i, Group) or self.text(i) == '<' for i in named):
                named = [items[start]] + [i for i in items[start + 1:k + 1] if not isinstance(i, Group)]
                named = self._without_generics(named)
            name = ''.join(self.text(i) for i in named) + operator_text
            if operator is None and start and self.text(items[start - 1]) == 'operator' \
                    and self.lang.name in ('C++', 'C#'):
                name = 'operator ' + name      # `explicit operator bool()`
            if '::' not in name:
                name = self._qualified(name)
            keep = [self.t[i] for i in self._flat(trailer)] if self.lang.name == 'TTCN-3' else None
            if self.lang.name in ('C++', 'Objective-C') and trailer and self.text(trailer[0]) == 'const':
                keep = [self.t[trailer[0]]]        # `f() const` is part of the signature
            return self._make(name, name_index, item, name_index, keep)
        return None

    def _is_macro(self, items: list, pos: int, attributes: frozenset | None = None) -> bool:
        """Whether a word of a C declaration, out of any function, is a macro or an attribute and not a name."""
        if self.lang.name not in _C_FAMILY or not -len(items) <= pos < len(items) or isinstance(items[pos], Group) \
                or self.t[items[pos]].kind != 'id' or self.current_function() is not None and self.block.kind != 'scope':
            return False
        word = self.text(items[pos])
        if word == word.upper() and len(word) > 1:
            return True
        return word in attributes if attributes else word.startswith('__') or word in _C_TYPE_CALLS

    def _without_generics(self, items: list) -> list:
        kept, angle = [], 0
        for item in items:
            text = self.text(item)
            if text == '<':
                angle += 1
            elif text in ('>', '>>'):
                angle -= len(text)
            elif angle == 0:
                kept.append(item)
        return kept

    def _operator_name(self, items: list, pos: int):
        """C++ `operator+(`, `operator==(`, `operator()(`: (index of `operator`, ' +' text), Lizard spelling."""
        if not self.lang.qualify or self.lang.name not in ('C++', 'C', 'C#', 'Dart'):
            return None
        for k in range(pos - 1, max(pos - 4, -1), -1):
            item = items[k]
            if not isinstance(item, Group) and self.text(item) == 'operator':
                parts = []
                for between in items[k + 1:pos]:
                    if isinstance(between, Group):
                        parts.extend(t.text for t in self.t[between.open:between.close + 1])
                    elif self.t[between].kind == 'op' or self.text(between) in ('new', 'delete'):
                        parts.append(self.text(between))
                    else:
                        return None
                return (k, ' ' + ' '.join(parts)) if parts else None
        return None

    def _flat(self, items: list) -> list[int]:
        out: list[int] = []
        for item in items:
            if isinstance(item, Group):
                out.extend(range(item.open, item.close + 1))
            else:
                out.append(item)
        return out

    def _accessor(self, items: list):
        """C# property accessors: `get { }` / `set { }` inside `int P { ... }`."""
        texts = [self.text(i) for i in items]
        if len(items) <= 3 and texts[-1] in ('get', 'set', 'init', 'add', 'remove'):
            prop = next((b.name[6:] for b in reversed(self.blocks)
                         if b.kind == 'scope' and b.name.startswith('#prop:')), '')
            if not prop:
                return None
            name = self._qualified(f'{texts[-1]}_{prop}')
            func = Function(name, self.t[items[-1]].line)
            func.parameter_count = 0 if texts[-1] == 'get' else 1
            func.long_name = name
            return ('func', (func, items[-1]))
        if (len(items) >= 2 and self.block.kind == 'scope' and self.level == 0
                and not self.block.name.startswith('#prop:') and self._is_property(items)
                and not isinstance(items[-1], Group) and self.t[items[-1]].kind == 'id' and texts[-1] not in self.not_a_name
                and not ({'=', 'new', '=>', 'return', 'else', 'do', 'try', 'finally'} & set(texts))):
            self._scope_keyword = ''
            return ('scope', '#prop:' + texts[-1])
        if (len(items) >= 2 and self.block.kind == 'scope' and texts[-2:] == ['this', '[]'] and '=' not in texts):
            self._scope_keyword = ''
            return ('scope', '#prop:this')     # an indexer: `int this[int i] {`
        return None

    def _is_property(self, items: list) -> bool:
        """Only `string[] Names` and `(int A, int B) Pair` have brackets before the name."""
        angle = 0
        for pos, item in enumerate(items):
            if not isinstance(item, Group):
                angle += {'<': 1, '>': -1, '>>': -2}.get(self.text(item), 0)
            elif self.text(item) == '()' and angle <= 0 and not all(
                    not isinstance(i, Group) and self.text(i) in _CSHARP_MODIFIERS for i in items[:pos]):
                return False
        return True

    def _objc_method(self, items: list):
        """`- (Ret)name:(T)a part:(T)b {` -> 'name: part:', 2 parameters."""
        parts: list[str] = []
        long_parts: list[str] = []
        count = 0
        k = 1
        if k < len(items) and isinstance(items[k], Group):
            k += 1
        if k >= len(items) or isinstance(items[k], Group):
            return None
        start = items[k]
        while k < len(items):
            item = items[k]
            if isinstance(item, Group):
                k += 1
                continue
            if self.t[item].kind == 'id' and k + 1 < len(items) and self.text(items[k + 1]) == ':':
                type_text = ''
                step = 2
                if k + 2 < len(items) and isinstance(items[k + 2], Group):
                    type_text = '(' + join_tokens(self.inner(items[k + 2])) + ')'
                    step = 3
                parts.append(self.text(item) + ':')
                long_parts.append(self.text(item) + ':' + type_text)
                count += 1
                k += step + 1      # skip the parameter name
                continue
            if not parts and self.t[item].kind == 'id':
                parts.append(self.text(item))
                long_parts.append(self.text(item))
            k += 1
        if not parts:
            return None
        func = Function(' '.join(parts), self.t[start].line)
        func.parameter_count = count
        func.long_name = ' '.join(long_parts)
        return ('func', (func, items[0]))


_BRACE_WEIGHT = {'{': 1, '}': -1}


def _unbalanced_branches(tokens: list[Token]) -> frozenset:
    """The tokens of `#else`/`#elif` branches that open or close braces the `#if` branch also does.

        #if A
          if (x) {
        #else
          if (y) {
        #endif

    is one `{`: only the first branch counts for the structure. Branches that close what they open, or
    that go on with it (`} else {`), are read like any other code, and so are two branches that differ:
    a brace is missing in one of them, which may be the whole file.
    """
    skipped: list[int] = []
    stack: list[list] = []                     # per `#if`: [(start, end, balance) of each branch]
    start, balance = 0, 0
    for index, token in enumerate(tokens):
        if token.kind != 'pp':
            if token.kind == 'op':
                balance += _BRACE_WEIGHT.get(token.text, 0)
            continue
        words = token.text[1:].split(None, 1)
        word = words[0] if words else ''
        if word.startswith('if'):
            stack.append([[], start, balance])
            start, balance = index + 1, 0
        elif (word.startswith('el') or word == 'endif') and stack:
            branches, outer_start, outer_balance = stack[-1]
            branches.append((start, index, balance))
            start, balance = index + 1, 0
            if word != 'endif':
                continue
            stack.pop()
            repeated = [branch for branch in branches[1:] if branch[2] and branch[2] == branches[0][2]]
            for first, last, _ in repeated:
                skipped.extend(range(first, last))
            start = outer_start
            balance = outer_balance + sum(branch[2] for branch in branches if branch not in repeated)
    return frozenset(skipped)


def parse_brace(lang: Language, tokens: list[Token]) -> list[Function]:
    return BraceParser(lang, tokens).parse()
