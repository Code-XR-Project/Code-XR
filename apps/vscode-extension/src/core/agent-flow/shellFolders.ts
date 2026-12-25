/**
 * Where each command of a shell line runs and the paths it names from there:
 * the folders its `cd`s go to, and the variables whose value the line itself
 * says (`R=/work/app; cd $R`). Pure, no imports.
 */

/** Marks a path as seen from where the line starts, whatever folder its command runs in (`$ROOT/a.ts`). */
const FROM_START = '\u0001';

/** `path` as seen from `dir`; an absolute one, or an empty `dir`, leaves it as it is. */
export function under(dir: string, path: string): string {
    if (!dir || path.startsWith(FROM_START) || /^([A-Za-z]:)?[\\/]|^~/.test(path)) { return path; }
    if (path === '.') { return dir; }
    const trimmed = dir.replace(/(?<=.)[/\\]+$/, '');
    if (trimmed === '.') { return path; }
    return trimmed === '/' ? `/${path}` : `${trimmed}/${path}`;
}

/** `paths` as seen from `dir`; the relative ones are left out when the folder is not known. */
export function pathsFrom(dir: string | null, paths: readonly string[]): string[] {
    const known = '\0';
    return paths.map((path) => under(dir ?? known, path)).filter((path) => !path.startsWith(known)).map(fromStart);
}

function fromStart(path: string): string {
    return path.startsWith(FROM_START) ? path.slice(FROM_START.length).replace(/^[\\/]+/, '') || '.' : path;
}

/** `NAME=value`, `NAME+=value`. */
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

/** `$(git rev-parse --show-toplevel)`, `$CLAUDE_PROJECT_DIR`: the project itself, where a line starts nearly always. */
const PROJECT_FOLDER = /^(\$+[({`]?git rev-parse --show-toplevel[)`]|\$\{?CLAUDE_PROJECT_DIR\}?)/;
/** The home folder, as bash, PowerShell and cmd write it. */
const HOME_FOLDER = /^(\$HOME|\$\{HOME\}|\$env:(HOME|USERPROFILE)|%USERPROFILE%)(?=[\\/]|$)/i;
/** The folder the shell is in. */
const CURRENT_FOLDER = /^(\$\(pwd\)|\$`pwd`|\$PWD|\$\{PWD\})(?=[\\/]|$)/;

/** No path is longer: `R=$R$R`, over and over, ends here. */
const MAX_PATH = 4096;
const MAX_EXPANDED = 16 * MAX_PATH;

/** The variables a line has set so far whose value is written in it (`R=/work/app; cd $R`). */
export class ShellVariables {
    private readonly values = new Map<string, string | null>();
    private readonly choices: Choices;

    constructor(line: string) { this.choices = new Choices(line); }

    /** `word` with what is known in its place; what is not stays as it is written. */
    public expand(word: string, dir: string | null): string {
        if (word.length > MAX_PATH || !/[$%]/.test(word)) { return word; }
        let added = 0;
        const known = word.replace(/\$\{(\w+)\}|\$(\w+)/g, (written, braced, plain) => {
            const value = this.values.get(braced ?? plain);
            added += value?.length ?? 0;
            return added > MAX_EXPANDED ? written : value ?? written;
        })
            .replace(HOME_FOLDER, '~').replace(PROJECT_FOLDER, FROM_START);
        return dir === null ? known : known.replace(CURRENT_FOLDER, dir ? under(`${FROM_START}/`, dir) : FROM_START);
    }

    /** What a command does to the variables; `words` as written, without prefixes. */
    public learn(words: string[], command: string[], dir: string | null, after: string): void {
        const maybe = this.choices.next(words, command, after);
        for (const [name, value] of assignments(words, command)) {
            const known = value === null ? '$' : this.expand(value, dir);
            // A value with a space, a glob or something unknown in it names no path, and of two nobody knows which one counts when the last may not run.
            const doubtful = known.length > MAX_PATH || /[$\s*?{]/.test(known) || maybe && this.values.has(name) && this.values.get(name) !== known;
            this.values.set(name, doubtful ? null : known);
        }
    }
}

/** Whether a command may be left out: inside an `if`, a `case` or a loop, after `||`, or after a test and its `&&`. */
class Choices {
    private open = 0;
    private tested = false;
    /** PowerShell ends its blocks with a brace, bash with a word. */
    private readonly worded: boolean;

    constructor(line: string) { this.worded = /(^|[\s;])(fi|done|esac)([\s;)]|$)/.test(line); }

    public next(words: string[], command: string[], after: string): boolean {
        const [name = ''] = command;
        // `then if x`: more than one keyword before a command.
        this.open += [...words.slice(0, words.length - command.length), name].filter((word) => word === '{' || this.worded && BLOCK_STARTS.has(word)).length;
        const maybe = this.open > 0 || after === '||' || after === '(' || after === '&&' && this.tested;
        this.tested = TESTS.has(name) || maybe && after === '&&';
        if (BLOCK_ENDS.has(name) || words.at(-1) === '}') { this.open = Math.max(0, this.open - 1); }
        return maybe;
    }
}

const BLOCK_STARTS = new Set(['if', 'case', 'for', 'select', 'while', 'until']);
const BLOCK_ENDS = new Set(['fi', 'esac', 'done']);
const TESTS = new Set(['[', '[[', 'test', 'grep', 'command', 'which']);

/** The variables a command sets, and to what; null when the line does not say (`for f in ...`, `read f`). */
function assignments(words: string[], command: string[]): Array<[string, string | null]> {
    const [name = '', ...rest] = command;
    const unknown = UNKNOWN_VALUES.get(name)?.(rest);
    if (unknown) { return unknown.map((variable) => [variable, null]); }
    const variable = /^\$(\w+)$/.exec(name)?.[1];
    if (variable) { return powershellAssignment(variable, rest); }
    // `R=x command` sets it for that command only.
    const set = command.length === 0 ? words : (DECLARATIONS.has(name) ? rest : []);
    return set.filter((word) => ASSIGNMENT.test(word)).map((word) => {
        const [, assigned, added, value] = /^(\w+)(\+?)=(.*)$/s.exec(word) as RegExpExecArray;
        return [assigned, added ? null : value];
    });
}

/** `$root = "C:\app"`, and the `$f in $files` of a foreach. */
function powershellAssignment(variable: string, rest: string[]): Array<[string, string | null]> {
    if (rest[0] !== '=' && rest[0] !== 'in') { return []; }
    return [[variable, rest[0] === '=' && rest.length === 2 ? rest[1] : null]];
}

/** The commands that give a variable a value the line does not say, and which variables. */
const UNKNOWN_VALUES = new Map<string, (args: string[]) => string[]>([
    ['for', (args) => args.slice(0, 1)], ['select', (args) => args.slice(0, 1)], ['read', (args) => args], ['mapfile', (args) => args], ['readarray', (args) => args], ['unset', (args) => args],
]);
const DECLARATIONS = new Set(['export', 'local', 'declare', 'readonly', 'typeset']);
const ENTER_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const RETURN_COMMANDS = new Set(['popd', 'pop-location']);

/** Where a shell is, where it was before (`cd -`), and the folders `pushd` left to come back to. */
interface Folder { at: string | null; before: string | null; pushed: ReadonlyArray<string | null> }

/** Where `words` leave a shell that is in `folder`; the same one when they are no `cd`. */
function folderAfter(words: string[], folder: Folder): Folder {
    const name = (words[0] ?? '').toLowerCase();
    if (RETURN_COMMANDS.has(name)) { return { at: folder.pushed.at(-1) ?? null, before: folder.at, pushed: folder.pushed.slice(0, -1) }; }
    if (!ENTER_COMMANDS.has(name)) { return folder; }
    const target = words.slice(1).find((word) => !/^(-[A-Za-z-]+|--|\/d)$/i.test(word)) ?? '~';
    return { at: target === '-' ? folder.before : folderNamed(target, folder.at), before: folder.at, pushed: name.startsWith('push') ? [...folder.pushed, folder.at] : folder.pushed };
}

/** The folder a `cd` names, from `at`; null when nobody can know it. */
function folderNamed(target: string, at: string | null): string | null {
    const path = /[$*%]/.test(target) ? undefined : pathsFrom(at, [target])[0];
    if (path === undefined || path.length > MAX_PATH) { return null; }
    return path === '.' ? '' : path;
}

/** The folder of every shell a line starts: the line's own, and one for each `(...)` and `... &`. */
export class ShellFolders {
    private readonly folders = new Map<number, Folder>();
    /** Where each loop that is open started. */
    private readonly loops: Folder[] = [];

    constructor(start: string | null) { this.folders.set(0, { at: start, before: null, pushed: [] }); }

    /** The folder of the innermost group, which starts where the one around it is. */
    public of(groups: readonly number[]): Folder {
        const known = [...groups].reverse().find((group) => this.folders.has(group)) ?? 0;
        return this.folders.get(known) as Folder;
    }

    public enter(groups: readonly number[], words: string[], command: string[]): void {
        // Also the groups in between: a later `cd` outside them is not theirs.
        const folder = this.of(groups);
        for (const group of groups) { if (!this.folders.has(group)) { this.folders.set(group, folder); } }
        this.folders.set(groups[groups.length - 1] ?? 0, this.afterLoop(words, command, folder) ?? folderAfter(command, folder));
    }

    /**
     * `for d in a b; do cd $d && npm test && cd ..; done`: a loop that goes to
     * a folder nobody knows ends where it started, or its second turn would fail.
     */
    private afterLoop(words: string[], command: string[], folder: Folder): Folder | null {
        if (LOOPS.has(command[0]) || words.slice(0, words.length - command.length).some((word) => LOOPS.has(word))) { this.loops.push(folder); }
        const start = command[0] === 'done' ? this.loops.pop() : undefined;
        return start && folder.at === null ? start : null;
    }
}

const LOOPS = new Set(['for', 'select', 'while', 'until']);

export function joinPath(dir: string, name: string): string {
    const trimmed = dir.replace(/[/\\]+$/, '');
    return trimmed === '.' ? name : `${trimmed}/${name}`;
}

/** `New-Item -Path src -Name a.ts` makes src/a.ts. */
export function namedInFolder(operands: string[], args: string[]): string[] {
    const name = args[args.findIndex((word) => /^-name$/i.test(word)) + 1];
    const folder = operands.find((word) => word !== name);
    return folder !== undefined && args.some((word) => /^-name$/i.test(word)) ? [joinPath(folder, name)] : operands;
}
