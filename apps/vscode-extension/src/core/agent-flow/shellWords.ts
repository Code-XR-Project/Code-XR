/**
 * Reads a shell command line the way a shell does, as far as Agent Flow needs
 * it: which simple commands it runs (`cd x && cat y | head` is three), their
 * words without quotes, the folder each one runs in, and the files their
 * output is redirected to. Words
 * inside a quote, a here-document or a `$(...)` are text, not commands:
 * `git commit -m "remove; rm old.ts"` removes nothing. Bash and PowerShell
 * lines alike; Windows paths keep their backslashes. Pure.
 */
import { ASSIGNMENT, pathsFrom, ShellFolders, ShellVariables } from './shellFolders';

export interface SimpleCommand {
    /** The command and its arguments, unquoted and without redirections. */
    words: string[];
    /** Files its standard output is written to (`> a.log`, `>> a.log`, `&> a.log`), seen from where the line starts. */
    outputs: string[];
    /** The folder it runs in, seen from where the line starts ('' there); null when nobody can know it (`cd $DIR`). */
    dir: string | null;
    /** It reads what the command before it printed (`npm test | tee a.log`). */
    piped?: boolean;
    /** It runs only when the command before it went well (`a && b`). */
    needsPrevious?: boolean;
    /** It runs only when the command before it failed (`a || b`). */
    otherwise?: boolean;
}

/** A command as it is written, and the `(...)` and `... &` it is in: a `cd` there changes nothing outside. */
interface WrittenCommand {
    words: string[];
    outputs: string[];
    groups: readonly number[];
    /** What joins it to the one before (`&&`, `||`, `;`...). */
    after: string;
}

/** `bash -c "sh -c '...'"`: how deep a wrapper inside a wrapper is read. */
const MAX_WRAPPER_DEPTH = 4;
/** `$($($(...)))`: deeper than any real line, and safe for the stack. */
const MAX_NESTING = 100;
/** Characters a backslash escapes outside quotes; before any other one it is part of a Windows path. */
const ESCAPABLE = /[\s"'`$&|;<>()#*?!{}[\]~=%\\]/;

/** Index just after the quote that opens at `start`. */
function skipQuote(text: string, start: number, depth = 0): number {
    const quote = text[start];
    let i = start + 1;
    while (i < text.length && text[i] !== quote) {
        if (quote === '"' && text[i] === '\\') { i += 2; continue; }
        if (quote === '"' && text.startsWith('$(', i)) { i = skipSubstitution(text, i + 1, depth + 1); continue; }
        i += 1;
    }
    return Math.min(text.length, i + 1);
}

/** Index just after the parenthesis that closes the one at `open`. */
function skipSubstitution(text: string, open: number, depth = 0, inSum = false): number {
    if (depth > MAX_NESTING) { return text.length; }
    // `$((1 << 3))` is a sum: no here-document in it.
    const sum = inSum || text[open + 1] === '(';
    let i = open + 1;
    while (i < text.length) {
        const ch = text[i];
        if (ch === ')') { return i + 1; }
        if (ch === '(') { i = skipSubstitution(text, i, depth + 1, sum); continue; }
        if (ch === '\\') { i += 2; continue; }
        if ('"\''.includes(ch)) { i = skipQuote(text, i, depth); continue; }
        const heredoc = sum ? null : hereDocumentAt(text, i);
        if (heredoc) { i = skipHereDocuments(text, lineEnd(text, heredoc.end), [heredoc]); continue; }
        i += 1;
    }
    return text.length;
}

interface HereDocument { delimiter: string; indented: boolean; end: number }

/** The here-document that starts at `i` (`<<EOF`, `<<-'EOF'`); null for anything else (`<<<` too). */
function hereDocumentAt(text: string, i: number): HereDocument | null {
    if (!text.startsWith('<<', i) || text[i + 2] === '<') { return null; }
    const match = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([^\s;&|<>()'"]+))/.exec(text.slice(i, i + 200));
    if (!match) { return null; }
    return { delimiter: match[2] ?? match[3] ?? match[4], indented: match[1] === '-', end: i + match[0].length };
}

function lineEnd(text: string, from: number): number {
    const at = text.indexOf('\n', from);
    return at < 0 ? text.length : at;
}

/** Index of the line break that ends the bodies of `pending`, whose line ends at `newline`. */
function skipHereDocuments(text: string, newline: number, pending: readonly HereDocument[]): number {
    let at = newline;
    for (const document of pending) {
        while (at < text.length) {
            const end = lineEnd(text, at + 1);
            const line = text.slice(at + 1, end).replace(/\r$/, '');
            at = end;
            if ((document.indented ? line.replace(/^\t+/, '') : line) === document.delimiter) { break; }
        }
    }
    return at;
}

/** Longer than any list of names a person or an agent writes in braces. */
const MAX_BRACED = 2000;

/** `src/{a,b}.ts` is two words, and `${D}/{a,b}.ts` too. One with a `$(...)`, or with more than a person types, stays as it is. */
function expandBraces(word: string): string[] {
    let words = [word];
    for (let round = 0; round < 4 && word.length <= MAX_BRACED && !/\$[(`]|\$\{(?!\w+\})/.test(word); round += 1) {
        const next = words.flatMap((one) => {
            const list = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(one);
            return list ? list[2].split(',').map((part) => list[1] + part + list[3]) : [one];
        });
        if (next.length > 200) { return [word]; }
        words = next;
    }
    return words;
}

class ShellReader {
    private readonly commands: WrittenCommand[] = [];
    private command: WrittenCommand = { words: [], outputs: [], groups: [], after: '' };
    private groups: readonly number[] = [];
    private groupCount = 0;
    /** Parentheses that are open: past MAX_NESTING they are no groups of their own. */
    private depth = 0;
    /** The first command of the list being read: a `&` at its end sends it all to the background. */
    private listStart = 0;
    /** The word has a `{` that no quote covers. */
    private hasBrace = false;
    private word = '';
    /** A quoted empty string ('') is still a word. */
    private hasWord = false;
    /** The redirection whose target is the next word: `keep` when it is standard output. */
    private redirect: { keep: boolean } | null = null;
    private hereDocuments: HereDocument[] = [];
    private i = 0;

    constructor(private readonly text: string) {}

    public read(): WrittenCommand[] {
        while (this.i < this.text.length) { this.step(); }
        this.endCommand();
        return this.commands;
    }

    private step(): void {
        const ch = this.text[this.i];
        switch (ch) {
            case '\\': this.escape(); return;
            case '\'': this.singleQuote(); return;
            case '"': this.doubleQuote(); return;
            case '$': case '`': this.expansion(ch); return;
            case '\n': this.newline(); return;
            case '<': case '>': this.redirection(); return;
            default: this.plain(ch);
        }
    }

    /** Anything that opens no quote, expansion or redirection. */
    private plain(ch: string): void {
        if (ch === '#' && !this.hasWord) { this.i = lineEnd(this.text, this.i); return; }
        if (/\s/.test(ch)) { this.endWord(); this.i += 1; return; }
        if (this.text.startsWith('&>', this.i)) { this.redirection(); return; }
        if (';|&()'.includes(ch)) { this.control(ch); return; }
        if (ch === '{') { this.hasBrace = true; }
        this.add(ch, 1);
    }

    /** What ends a command: `;`, `|`, `||`, `&&`, `&` and the parentheses of a subshell. */
    private control(ch: string): void {
        // `|&` pipes the errors too.
        const operator = /^(\|\||&&|\|&)/.exec(this.text.slice(this.i, this.i + 2))?.[0] ?? ch;
        this.endCommand(operator);
        if (operator === '&') { this.toBackground(); }
        if (operator === '(') { this.openGroup(); }
        if (operator === ')') { this.closeGroup(); }
        if ('&();'.includes(operator)) { this.listStart = this.commands.length; }
        this.i += operator.length;
    }

    private openGroup(): void {
        this.depth += 1;
        if (this.depth <= MAX_NESTING) { this.groups = [...this.groups, this.groupCount += 1]; }
    }

    private closeGroup(): void {
        if (this.depth <= MAX_NESTING) { this.groups = this.groups.slice(0, -1); }
        this.depth = Math.max(0, this.depth - 1);
    }

    /** `cd server && npm start &`: a shell of its own runs the list. */
    private toBackground(): void {
        const depth = this.groups.length;
        const group = this.groupCount += 1;
        for (const command of this.commands.slice(this.listStart)) {
            command.groups = [...command.groups.slice(0, depth), group, ...command.groups.slice(depth)];
        }
    }

    /** Adds `text` to the current word and moves past `length` characters. */
    private add(text: string, length: number): void {
        this.word += text;
        this.hasWord = true;
        this.i += length;
    }

    private endWord(): void {
        if (!this.hasWord) { return; }
        if (!this.redirect) {
            this.command.words.push(...(this.hasBrace ? expandBraces(this.word) : [this.word]));
        } else if (this.redirect.keep) {
            this.command.outputs.push(this.word);
        }
        this.redirect = null;
        this.word = '';
        this.hasWord = false;
        this.hasBrace = false;
    }

    private endCommand(operator?: string): void {
        this.endWord();
        this.redirect = null;
        const empty = this.command.words.length + this.command.outputs.length === 0;
        if (!empty) { this.commands.push({ ...this.command, groups: this.groups }); }
        // `a |` and the rest on the next line, or in parentheses: it still waits for its command.
        const waits = empty && (operator === undefined || operator === '(');
        this.command = { words: [], outputs: [], groups: this.groups, after: waits ? this.command.after : operator ?? ';' };
    }

    private newline(): void {
        this.endCommand();
        this.listStart = this.commands.length;
        this.i = skipHereDocuments(this.text, this.i, this.hereDocuments) + 1;
        this.hereDocuments = [];
    }

    private escape(): void {
        const lineBreak = /^\\\r?\n/.exec(this.text.slice(this.i, this.i + 3));
        if (lineBreak) { this.i += lineBreak[0].length; return; }
        if (this.windowsFolder()) { return; }
        const next = this.text[this.i + 1];
        // `\\server\share`: a path of the network keeps both.
        const network = next === '\\' && !this.hasWord;
        if (next !== undefined && ESCAPABLE.test(next) && !network) { this.add(next, 2); return; }
        this.add(network ? '\\\\' : '\\', network ? 2 : 1);
    }

    /**
     * The separator of a Windows path, where a shell would read an escape:
     * `app\[id]\page.tsx`, `src\(group)\page.tsx`, `src\old\ -Recurse`. A shell's
     * own `\[id\]` escapes the closing one too.
     */
    private windowsFolder(): boolean {
        if (!this.hasWord || this.word.includes('/')) { return false; }
        const bracketed = /^\\(\[[^\s\\\]]*\]|\([^\s\\)]*\)|\{[^\s\\}]*\})/.exec(this.text.slice(this.i, this.i + 200));
        if (bracketed) { this.raw(this.i + bracketed[0].length); return true; }
        // `Move-Item src\a.ts lib\ -Force`, `move a.ts lib\ && dir`: no name goes on like that.
        const ends = this.word.includes('\\') ? /^\\\s/ : /^\\\s+(-[A-Za-z]{3}|[&|;])/;
        if (!ends.test(this.text.slice(this.i, this.i + 20))) { return false; }
        this.add('\\', 1);
        return true;
    }

    private singleQuote(): void {
        const end = skipQuote(this.text, this.i);
        const closed = this.text[end - 1] === '\'' && end - 1 > this.i;
        this.add(this.text.slice(this.i + 1, closed ? end - 1 : end), end - this.i);
    }

    private doubleQuote(): void {
        const start = this.i + 1;
        this.add('', 1);
        while (this.i < this.text.length && this.text[this.i] !== '"') {
            if (this.windowsQuoteEnds(start)) { this.add('\\', 1); break; }
            // `"\\server"`: a path of the network keeps both.
            const escaped = /^\\(["$`\n\\])/.exec(this.text.slice(this.i, this.i + 2))?.[1];
            if (escaped && !(escaped === '\\' && this.i === start)) {
                this.add(escaped === '\n' ? '' : escaped, 2);
            } else if (this.text.startsWith('$(', this.i)) {
                this.raw(skipSubstitution(this.text, this.i + 1));
            } else {
                this.add(this.text[this.i], 1);
            }
        }
        this.i += 1;
    }

    /** `"C:\x\"; next`: the backslash ends a Windows folder, the quote is not escaped. */
    private windowsQuoteEnds(start: number): boolean {
        return /^\\"(?=[\s;|&)]|$)/.test(this.text.slice(this.i, this.i + 3)) && /^([A-Za-z]:|\.{1,2})?\\/.test(this.text.slice(start, start + 4));
    }

    /** `$(...)`, `${...}` and backquotes: their text stays in the word as it is, a value nobody can know here. */
    private expansion(ch: string): void {
        if (this.text.startsWith('$(', this.i)) { this.raw(skipSubstitution(this.text, this.i + 1)); return; }
        const close = this.text.startsWith('${', this.i) ? '}' : (ch === '`' ? '`' : '');
        const end = close ? this.text.indexOf(close, this.i + 1) : -1;
        if (end < 0) { this.add(ch, 1); return; }
        // The `$` marks the word as one whose value is unknown.
        if (ch === '`') { this.word += '$'; }
        this.raw(end + 1);
    }

    private raw(end: number): void {
        this.add(this.text.slice(this.i, end), end - this.i);
    }

    private redirection(): void {
        const document = hereDocumentAt(this.text, this.i);
        if (document) {
            this.endWord();
            this.hereDocuments.push(document);
            this.i = document.end;
            return;
        }
        if (/^[<>]\(/.test(this.text.slice(this.i, this.i + 2))) {
            this.word += '$';
            this.raw(skipSubstitution(this.text, this.i + 1));
            return;
        }
        // `2> err.log`: the number is the redirection's, not a word.
        const stream = /^\d$/.test(this.word) ? this.word : '';
        if (stream) { this.word = ''; this.hasWord = false; }
        this.endWord();
        const operator = /^(&>>|&>|>>|>\||>&|>|<<<|<>|<&|<)/.exec(this.text.slice(this.i, this.i + 3))?.[0] ?? '>';
        this.i += operator.length;
        // `2>&1`, `>&-`: one stream into another, no file.
        const duplicated = operator.endsWith('&') ? /^(\d+|-)/.exec(this.text.slice(this.i, this.i + 3))?.[0] : undefined;
        if (duplicated) { this.i += duplicated.length; return; }
        this.redirect = { keep: operator.includes('>') && operator !== '<>' && stream !== '2' };
    }
}

/** Words before a command that only say how to run it, and shell keywords (`do rm a.ts`). */
const PLAIN_PREFIXES = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', 'time', 'nohup', 'command', 'builtin', 'exec']);
/** Prefixes with options of their own, and the options that take the next word. */
const OPTION_PREFIXES = new Map<string, RegExp>([
    ['sudo', /^-[ughpCrtTD]$/], ['env', /^-[uSC]$/], ['nice', /^-n$/], ['ionice', /^-[cnp]$/], ['stdbuf', /^-[ioe]$/], ['timeout', /^-[sk]$/],
]);
function afterOptions(words: string[], start: number, takesValue: RegExp): number {
    let i = start;
    while (i < words.length && (words[i].startsWith('-') || ASSIGNMENT.test(words[i]))) { i += takesValue.test(words[i]) ? 2 : 1; }
    return i;
}

/** The command itself: without `VAR=1`, `sudo -u me`, `env`, `time`, `timeout 60`, `do`... */
function withoutPrefixes(words: string[]): string[] {
    let i = 0;
    while (i < words.length) {
        const word = words[i];
        const options = OPTION_PREFIXES.get(word);
        if (options) {
            i = afterOptions(words, i + 1, options) + (word === 'timeout' ? 1 : 0);
        } else if (PLAIN_PREFIXES.has(word) || ASSIGNMENT.test(word)) {
            i += 1;
        } else {
            break;
        }
    }
    return words.slice(i);
}

/** `bash -lc "..."`: the text after the flag. `bash run.sh -c x` runs a script: only options may come before. */
function posixCommand(words: string[]): string | null {
    const flag = words.findIndex((word) => /^-[a-z]*c$/.test(word));
    const options = words.slice(1, Math.max(1, flag)).every((word, i, list) => word.startsWith('-') || list[i - 1] === '-o');
    return flag > 0 && options ? words[flag + 1] ?? null : null;
}

/** The command line a shell was given to run (`bash -lc "..."`, `powershell -Command ...`, `cmd /c ...`); null when it is not one. */
function wrappedCommand(words: string[]): string | null {
    const name = (words[0] ?? '').replace(/^.*[/\\]/, '').toLowerCase().replace(/\.exe$/, '');
    if (/^(ba|z|da|k)?sh$/.test(name)) { return posixCommand(words); }
    // PowerShell and cmd take the rest of the line.
    const option = WINDOWS_SHELL_COMMAND.get(name);
    const flag = option ? words.findIndex((word) => option.test(word)) : -1;
    if (flag <= 0 || flag + 1 >= words.length) { return null; }
    const line = words.slice(flag + 1).join(' ');
    // In cmd a `&` only separates two commands.
    return name === 'cmd' ? line.replace(/(?<![&>])&(?![&>])/g, ';') : line;
}

const WINDOWS_SHELL_COMMAND = new Map([['pwsh', /^-c(ommand)?$/i], ['powershell', /^-c(ommand)?$/i], ['cmd', /^\/{1,2}[ck]$/i]]);

/** What a simple command learns from the ones before it: the folder they left and the variables they set. */
interface ShellState { folders: ShellFolders; variables: ShellVariables }

/** Every simple command a line runs, in order, those of a shell inside the shell included. */
export function simpleCommands(line: string, depth = 0, start: string | null = ''): SimpleCommand[] {
    const out: SimpleCommand[] = [];
    const state = { folders: new ShellFolders(start), variables: new ShellVariables(line) };
    for (const written of new ShellReader(line).read()) { out.push(...commandsOf(written, state, depth)); }
    return out;
}

/** What the sign before a command says of it. */
const JOINED: Record<string, Pick<SimpleCommand, 'piped' | 'needsPrevious' | 'otherwise'>> = {
    '|': { piped: true }, '|&': { piped: true }, '&&': { needsPrevious: true }, '||': { otherwise: true },
};

/** The command that was written, or those of the shell it starts (`bash -c "..."`). */
function commandsOf({ words, outputs: written, groups, after }: WrittenCommand, { folders, variables }: ShellState, depth: number): SimpleCommand[] {
    const plain = withoutPrefixes(words);
    const dir = folders.of(groups).at;
    const command = plain.map((word) => variables.expand(word, dir));
    const outputs = pathsFrom(dir, written.map((word) => variables.expand(word, dir)));
    variables.learn(words, plain, dir, groups.length > 0 ? '(' : after);
    folders.enter(groups, words, command);
    const piped = JOINED[after] ?? {};
    const inner = depth < MAX_WRAPPER_DEPTH ? wrappedCommand(command) : null;
    if (inner === null) { return command.length + outputs.length > 0 ? [{ words: command, outputs, dir, ...piped }] : []; }
    return [...simpleCommands(inner, depth + 1, dir), ...(outputs.length > 0 ? [{ words: [], outputs, dir, ...piped }] : [])];
}

/** A command given as a list of words, as the line a person would type. */
export function commandLineOf(words: readonly string[]): string {
    const list = [...words];
    const wrapped = wrappedCommand(list);
    if (wrapped !== null) { return wrapped; }
    // Quoted only when a shell would read something else into it.
    return list.map((word) => (word === '' || /[\s"'`$&|;<>()#]/.test(word) ? `'${word.replace(/'/g, '\'\\\'\'')}'` : word)).join(' ');
}
