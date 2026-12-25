/**
 * Turns a shell command an agent ran into the step it really was. Agents that
 * only have a shell (Codex) read files with `cat`/`sed -n`, search with `rg`
 * and run tests with `npm test`; drawing all of that as "execute" would hide
 * most of what they look at. Pure.
 */
import type { AgentStepKind } from './agentFlowModels';
import { type FileEffects, LineEffects, noEffects } from './shellFileEffects';
import { joinPath, namedInFolder, pathsFrom, under } from './shellFolders';
import { simpleCommands, type SimpleCommand } from './shellWords';
import { separateTestLogs } from './testCommands';

export interface ClassifiedCommand {
    kind: AgentStepKind;
    /** File operands that look like paths (read/search targets). */
    paths: string[];
    /** Files a `mv`/`git mv` brings into being (the destination). */
    created?: string[];
    /** Files a `rm`/`git rm`/`mv` takes away. */
    deleted?: string[];
}

const READ_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'bat', 'wc', 'sed', 'awk', 'type', 'get-content']);
const SEARCH_COMMANDS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'ag', 'ack', 'find', 'fd', 'ls', 'tree', 'dir', 'git-grep', 'select-string']);

/** Searches whose output is `path:line:text` (or just the line when they search one file). */
const GREP_COMMANDS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'ag', 'ack', 'git-grep']);
/** Searches that print one path per line. */
const LISTING_COMMANDS = new Set(['find', 'fd']);
/** grep / rg options that take the next word as their value. */
const GREP_VALUE_OPTIONS = new Set([
    '-e', '--regexp', '-f', '--file', '-m', '--max-count', '-A', '-B', '-C', '--after-context', '--before-context', '--context',
    '-g', '--glob', '-t', '--type', '-T', '--type-not', '--include', '--exclude', '--exclude-dir', '-d', '--directories',
    '-D', '--devices', '--color', '--colour', '-M', '--max-columns', '-j', '--threads', '--label', '--max-depth',
]);
const MAX_SEARCH_HITS = 200;

interface GrepOperands { paths: string[]; listsFiles: boolean; recursive: boolean; counts: boolean; withNames: boolean }

/** A short-flag cluster (`-rnl`) or a long flag contains one of these. */
function hasFlag(flag: string, short: string, long: string[]): boolean {
    if (flag.startsWith('--')) { return long.includes(flag); }
    return new RegExp(`^-[a-zA-Z]*[${short}]`).test(flag);
}

/** What one option of a grep says about its output. */
function readGrepFlag(flag: string, found: GrepOperands): void {
    found.listsFiles ||= hasFlag(flag, 'lL', ['--files-with-matches', '--files', '--files-without-match']);
    found.recursive ||= hasFlag(flag, 'rR', ['--recursive', '--dereference-recursive']);
    found.counts ||= hasFlag(flag, 'c', ['--count', '--count-matches']);
    found.withNames ||= hasFlag(flag, 'H', ['--with-filename']);
}

/**
 * A grep's operands without its options: the pattern (the first operand,
 * unless `-e`/`-f` gave it) and the files or folders it searched.
 */
function grepOperands(args: string[]): GrepOperands {
    const found: GrepOperands = { paths: [], listsFiles: false, recursive: false, counts: false, withNames: false };
    let patternGiven = false;
    const end = args.indexOf('--');
    const options = end < 0 ? args : args.slice(0, end);
    for (let i = 0; i < options.length; i += 1) {
        const word = options[i];
        if (!word.startsWith('-') || word.length < 2) { found.paths.push(word); continue; }
        const flag = word.split('=')[0];
        patternGiven ||= ['-e', '--regexp', '-f', '--file'].includes(flag);
        readGrepFlag(flag, found);
        if (GREP_VALUE_OPTIONS.has(flag) && !word.includes('=')) { i += 1; }
    }
    if (end >= 0) { found.paths.push(...args.slice(end + 1)); }
    if (!patternGiven) { found.paths = found.paths.slice(1); }
    return found;
}

/** `C:\x\y.ts:12:text` -> `C:\x\y.ts`; `src/a.ts:12:text` -> `src/a.ts`; null when the line names no file. */
function hitPathOf(line: string, listsFiles: boolean): string | null {
    const text = line.trim();
    if (!text) { return null; }
    if (listsFiles) { return looksLikePath(text) ? text : null; }
    const match = /^((?:[A-Za-z]:[\\/])?[^:]+?):\d+[:-]/.exec(text) ?? /^((?:[A-Za-z]:[\\/])?[^:]+?):/.exec(text);
    return match && looksLikePath(match[1]) ? match[1] : null;
}

/** The distinct paths an output names, line by line (at most MAX_SEARCH_HITS). */
function outputPaths(output: string, pathOf: (line: string) => string | null): string[] {
    const paths: string[] = [];
    for (const line of String(output || '').split(/\r?\n/)) {
        const hit = pathOf(line);
        if (hit && !paths.includes(hit)) { paths.push(hit); }
        if (paths.length >= MAX_SEARCH_HITS) { break; }
    }
    return paths;
}

/** The files named by `path:line:text` lines (a Grep tool's content mode prints those too). */
export function grepLinePaths(output: string): string[] {
    return outputPaths(output, (line) => hitPathOf(line, false));
}

/** Commands that say nothing about what a line is for. */
const NO_INTENT = new Set(['cd', 'export', 'set']);

/** The search of a command line and the folder it ran in (`cd x && grep ...`); null when a pipe reshapes its output. */
function searchSegment(command: string): SimpleCommand | null {
    const segments = simpleCommands(command).filter(({ words }) => words.length > 0);
    const index = segments.findIndex(({ words }) => !NO_INTENT.has(words[0]));
    if (index < 0) { return null; }
    // Piped into a count or anything else, the output names no paths.
    const reshaped = segments.slice(index + 1).some((next) => !['head', 'tail', 'sort', 'uniq'].includes(commandName(next.words).name));
    return reshaped ? null : segments[index];
}

/** A grep's hits: one file searched prints only the lines, otherwise each line names its file. */
function grepHits(args: string[], output: string): string[] {
    const parsed = grepOperands(args);
    if (parsed.counts) { return []; }
    const files = parsed.paths.filter((p) => !p.includes('*'));
    const oneFile = files.length === 1 && /\.[A-Za-z0-9]+$/.test(files[0]) && looksLikePath(files[0]);
    if (oneFile && !parsed.recursive && !parsed.listsFiles && !parsed.withNames) { return [files[0]]; }
    return outputPaths(output, (line) => hitPathOf(line, parsed.listsFiles));
}

/**
 * The files a shell search found, read from what it printed: `grep -rn`,
 * `rg`, `git grep` (`path:line:text`), `grep -l` / `rg -l` / `find` / `fd`
 * (one path per line), and a grep over one file (just the matching lines).
 * Paths are relative to where the command ran (`cd x &&` included), as the
 * other shell operands are. Empty for any other command or when nothing matched.
 */
export function searchHitsFromOutput(command: string, output: string): string[] {
    const search = output?.trim() ? searchSegment(command) : null;
    if (!search) { return []; }
    const { name, args, dir } = commandName(search.words);
    let paths: string[] = [];
    if (GREP_COMMANDS.has(name)) { paths = grepHits(args, output); }
    if (LISTING_COMMANDS.has(name)) { paths = outputPaths(output, (line) => (looksLikePath(line.trim()) ? line.trim() : null)); }
    return pathsFrom(search.dir, paths.map((path) => under(dir, path.replace(/^\.[\\/]/, ''))));
}

/** The first command that says what the line is for (`cd x && cat y | head` -> `cat y`). */
function primaryCommand(commands: SimpleCommand[]): SimpleCommand | undefined {
    const named = commands.filter(({ words }) => words.length > 0);
    return named.find(({ words }) => !NO_INTENT.has(words[0])) ?? named[0];
}

function looksLikePath(word: string): boolean {
    if (!word || word.startsWith('-') || word.includes('$') || word.includes('*')) {
        return false;
    }
    if (/^\d+(,\d+)?p?$/.test(word)) { return false; }
    return /[./\\]/.test(word) && /[A-Za-z0-9_]/.test(word) && !/^[a-z]+:\/\//i.test(word);
}

/** git's own options that take the next word (`git -c user.name=x rm a.ts`). */
const GIT_VALUE_OPTIONS = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

interface NamedCommand {
    name: string;
    args: string[];
    /** The folder its paths start from (`git -C apps/x rm a.ts`), or empty. */
    dir: string;
}

/** PowerShell lists (`Remove-Item a.ts, b.ts`), as operands of their own; a value (`-Value "x,y.z"`) is text. */
function withoutCommas(args: string[]): string[] {
    return args.flatMap((word, i) => (i > 0 && VALUE_PARAMETERS.test(args[i - 1]) ? [word] : word.split(',').filter(Boolean)));
}

/** The command name, with `git rm` / `git mv` / `git grep` folded into one word. */
function commandName(words: string[]): NamedCommand {
    const name = words[0].replace(/^.*[/\\]/, '').toLowerCase().replace(/\.exe$/, '');
    if (name === 'git') { return gitCommand(words.slice(1)); }
    return { name, args: /^[a-z]+-[a-z]+$/.test(name) ? withoutCommas(words.slice(1)) : words.slice(1), dir: '' };
}

function gitCommand(args: string[]): NamedCommand {
    let dir = '';
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-C') { dir = under(dir, args[i + 1] ?? '.'); }
        i += args[i] === '-C' || GIT_VALUE_OPTIONS.has(args[i]) ? 2 : 1;
    }
    const folded = ['grep', 'rm', 'mv', 'checkout', 'restore'].includes(args[i]);
    return { name: folded ? `git-${args[i]}` : 'git', args: folded ? args.slice(i + 1) : args.slice(i), dir };
}

/** The system's folder for scratch files. */
const TEMP_FOLDER = /^(\/private)?\/(var\/)?tmp\/|[/\\]AppData[/\\]Local[/\\]Temp[/\\]/i;

/** `cwd` is where the line ran, when it is known: what it leaves in the temporary folder is then no work on the project. */
export function classifyShellCommand(command: string, cwd?: string): ClassifiedCommand {
    const { commands, logs } = separateTestLogs(simpleCommands(command));
    const testLogs = unique(outputFiles(logs));
    const effects = lineEffects(commands);
    const onProject = (path: string) => !cwd || !TEMP_FOLDER.test(path) || TEMP_FOLDER.test(`${cwd}/`);
    const written = effects.written.filter(onProject);
    const created = effects.created.filter(onProject);
    const deleted = effects.deleted.filter(onProject);
    if (written.length + created.length + deleted.length > 0) {
        // `cat src/a.ts; cat > t.mjs ...; node t.mjs; rm t.mjs`: with t.mjs of its own, what it did was to read.
        const own = new Set(effects.maybeOwn);
        const looked = written.length + created.length === 0 && deleted.every((path) => own.has(path)) ? lookedAt(commands) : null;
        if (looked && looked.paths.length > 0) { return { ...looked, deleted }; }
        return fileChange([...written, ...testLogs], created, deleted);
    }
    return testLogs.length > 0 ? { kind: 'execute', paths: testLogs } : lookedAt(commands);
}

/** The step of a line that changed nothing: what its first command was for. */
function lookedAt(commands: SimpleCommand[]): ClassifiedCommand {
    const primary = primaryCommand(commands);
    if (!primary) {
        return { kind: 'execute', paths: [] };
    }
    const { name, args, dir } = commandName(primary.words);
    const seen = (words: string[]) => pathsFrom(primary.dir, pathsUnder(dir, words));
    if (name === 'sed' && !args.some((a) => a === '-n' || /^\d+(,\d+)?p$/.test(a))) {
        return { kind: 'execute', paths: [] };
    }
    if (READ_COMMANDS.has(name)) {
        return { kind: 'read', paths: seen(withoutScript(name, operandsOf(args), args)) };
    }
    if (SEARCH_COMMANDS.has(name)) {
        return { kind: 'search', paths: seen(searchedPlaces(name, args)) };
    }
    return { kind: 'execute', paths: [] };
}

function lineEffects(commands: SimpleCommand[]): LineEffects {
    const effects = new LineEffects();
    for (const part of commands) { effects.add(effectsOf(part)); }
    return effects;
}

/** What only makes sense next to the files of the project and what happened to them before. */
export interface TreeChanges {
    /** What changed place, [from, to]. */
    moved: Array<[string, string]>;
    /** Removed or moved words that may be a file or a folder of the project, or not (`rm -rf build`). */
    bare: string[];
    /** Files and folders brought back from Git. */
    restored: string[];
    /** Git was told of the removals so far: it brings back none of them with their folder. */
    staged: boolean;
}

const TREE_COMMANDS = /\b(rm|del|erase|ri|unlink|remove-item|mv|mi|move|ren|rename|checkout|restore|git\b.*\b(add|commit))\b/i;

/** The changes of a line that a command alone cannot tell; null for the most, which have none. */
export function treeChanges(command: string | undefined): TreeChanges | null {
    if (!command || !TREE_COMMANDS.test(command)) { return null; }
    const { moved, bare, restored, toldGit } = lineEffects(simpleCommands(command));
    return moved.length + bare.length + restored.length > 0 || toldGit ? { moved, bare, restored, staged: toldGit } : null;
}

/** The names of the files a line wrote and then removed: they may have been there before it, or not. */
export function scratchNames(command: string): Set<string> {
    return new Set(lineEffects(simpleCommands(command)).maybeOwn.map(baseName));
}

/** Where a search looked. Its pattern (`backend\.utils\.validation`) and the tests of a `find` are not paths. */
function searchedPlaces(name: string, args: string[]): string[] {
    if (GREP_COMMANDS.has(name)) { return grepOperands(args).paths; }
    if (name === 'find') {
        const tests = args.findIndex((word) => word.startsWith('-') || word === '(' || word === '!');
        return tests < 0 ? args : args.slice(0, tests);
    }
    return name === 'fd' ? operandsOf(args).slice(1) : operandsOf(args);
}

/** The files a sed or an awk works on: its script (`/a.b/d`, `{print}`) is the first operand unless `-e` / `-f` gave it. */
function withoutScript(name: string, operands: string[], args: string[]): string[] {
    if (name !== 'sed' && name !== 'awk') { return operands; }
    const given = args.filter((_, i) => i > 0 && ['-e', '--expression', '-f', '--file'].includes(args[i - 1]));
    if (given.length > 0) { return operands.filter((word) => !given.includes(word)); }
    // A script with a variable or a glob in it (`$d`, `{print $1}`) is no operand already.
    const script = args.find((word, i) => word && !word.startsWith('-') && !(name === 'awk' && /^-[Fv]$/.test(args[i - 1] ?? '')));
    return operands.filter((word) => word !== script);
}

/**
 * True when a failed command changed nothing: one command alone, over one
 * file at most, that writes no output file. `rm a.ts missing.ts` and
 * `npm test > a.log` fail with their work done, and in `a && b` nobody
 * knows which one failed.
 */
export function failedWithoutEffect(command: string): boolean {
    const commands = simpleCommands(command);
    if (commands.length !== 1 || commands[0].outputs.length > 0) { return false; }
    const { paths, created } = classifyShellCommand(command);
    return paths.filter((path) => !created?.includes(path)).length <= 1;
}

function unique(list: string[]): string[] { return [...new Set(list)]; }

/** A command that changed files is a write: the files it names are its locations. */
function fileChange(written: string[], created: string[], deleted: string[]): ClassifiedCommand {
    const result: ClassifiedCommand = { kind: 'write', paths: unique([...written, ...deleted, ...created]) };
    if (created.length > 0) { result.created = created; }
    if (deleted.length > 0) { result.deleted = deleted; }
    return result;
}

function baseName(path: string): string {
    return path.replace(/[/\\]+$/, '').replace(/^.*[/\\]/, '');
}

/** A destination that names a folder (`dir/`, `.`, or a last segment without an extension). */
function isFolderTarget(target: string, sources: number): boolean {
    return sources > 1 || /[/\\]$/.test(target) || target === '.' || target === '..' || !baseName(target).includes('.');
}

function pathsUnder(dir: string, words: string[]): string[] {
    return words.filter(looksLikePath).map((path) => under(dir, path));
}

/** PowerShell parameters whose value is not a file (`Set-Content a.ts -Value "x.y"`). */
const VALUE_PARAMETERS = /^-(value|encoding|itemtype|type|filter|include|exclude|erroraction|pattern|width|inputobject|totalcount|head|tail)$/i;

/** What a `Set-Content` writes to: its `-Path`, or what it is given first; the next one is the text. */
function powershellTarget(args: string[]): string[] {
    const named = args.findIndex((word) => /^-(path|literalpath|filepath)$/i.test(word));
    if (named >= 0) { return args.slice(named + 1, named + 2); }
    return args.filter((word, i) => word && !word.startsWith('-') && !VALUE_PARAMETERS.test(args[i - 1] ?? '')).slice(0, 1);
}

/** Plain operands: no flags, no variables, no globs (a glob names no file we can know). */
function operandsOf(args: string[]): string[] {
    return args.filter((word, i) => word && !word.startsWith('-') && !word.includes('$') && !word.includes('*')
        && !(i > 0 && VALUE_PARAMETERS.test(args[i - 1])));
}

/** `mv a b` / `cp a b` / `mv a b dir`: the destination of each source. */
function destinations(operands: string[]): { sources: string[]; targets: string[] } | null {
    if (operands.length < 2) { return null; }
    const target = operands[operands.length - 1];
    const sources = operands.slice(0, -1);
    const targets = isFolderTarget(target, sources.length)
        ? sources.map((source) => joinPath(target, baseName(source)))
        : [target];
    return { sources, targets };
}

/** The files a command's output goes to (`/dev/null` and `nul` are no files). */
function outputFiles(outputs: string[]): string[] {
    return outputs.filter((target) => looksLikePath(target) && !/^\/dev\//.test(target) && baseName(target).toLowerCase() !== 'nul');
}

/** The folders a command line makes (`mkdir -p a/b`), as it writes them: what is moved there later goes inside. */
export function foldersMade(command: string | undefined): string[] {
    if (!command || !/\b(mkdir|md)\b/i.test(command)) { return []; }
    return simpleCommands(command)
        .filter(({ words }) => words.length > 0 && ['mkdir', 'md'].includes(commandName(words).name))
        .flatMap(({ words, dir }) => pathsFrom(dir, operandsOf(words.slice(1))))
        .map((folder) => folder.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''));
}

/** A `grep` or an `rg` that ends with 1 found nothing: that is an answer, not a failure. */
export function foundNothing(command: string, exitCode: number): boolean {
    if (exitCode !== 1) { return false; }
    // Alone or at the end of its pipe: in `npm run build && grep foo a.log`, the 1 may be the build's.
    const commands = simpleCommands(command).filter(({ words }) => words.length > 0 && !NO_INTENT.has(words[0]));
    const last = commands[commands.length - 1];
    return last !== undefined && commands.slice(1).every((next) => next.piped) && GREP_COMMANDS.has(commandName(last.words).name);
}

const REMOVE_COMMANDS = new Set(['rm', 'git-rm', 'del', 'erase', 'remove-item', 'ri', 'unlink']);
const MOVE_COMMANDS = new Set(['mv', 'git-mv', 'move', 'move-item', 'mi', 'rename-item', 'ren', 'rename']);
const COPY_COMMANDS = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy']);
const CREATE_COMMANDS = new Set(['touch', 'new-item', 'ni']);
const WRITE_COMMANDS = new Set(['tee', 'truncate']);
/** Their second operand is the text. */
const POWERSHELL_WRITE_COMMANDS = new Set(['set-content', 'add-content', 'out-file', 'sc', 'ac']);

/** Commands that fail without their input. `ls`, `cat` or `git log` may only ask whether a file is there. */
const NEEDY_COMMANDS = new Set(['sed', 'awk', 'jq', 'yq', 'sort', 'perl']);
/** `head -5 a.ts > b.ts`; `ls a.ts > /dev/null` only asks. */
function readsIntoFile(name: string, outputs: string[]): boolean {
    return !TALKING_COMMANDS.has(name) && outputFiles(outputs).length > 0;
}

/** What they are given is text, and not what they read into their output (`grep -v x a.ts > b.ts`). */
const TALKING_COMMANDS = new Set(['echo', 'printf', 'write-output', 'write-host']);

/**
 * What one simple command did to files. Every command that changes the tree
 * must be listed here (see docs/agent-flow/timeline.md): a change the
 * classifier misses is a change the timeline cannot replay.
 */
function effectsOf(command: SimpleCommand): FileEffects {
    const own = noEffects();
    if (command.words.length > 0) {
        const { name, args, dir } = commandName(command.words);
        const operands = operandsOf(args);
        const changes = FILE_EFFECTS.find((entry) => entry.names.has(name));
        changes?.apply(operands, args, own);
        if (NEEDY_COMMANDS.has(name) || !changes && readsIntoFile(name, command.outputs)) { own.needed.push(...withoutScript(name, operands, args).filter(looksLikePath)); }
        own.staged = ['git-rm', 'git-mv'].includes(name) || name === 'git' && ['add', 'commit'].includes(args[0]);
        own.fromCommit = ['git-checkout', 'git-restore'].includes(name) && namesCommit(args);
        const seen = (paths: string[]) => pathsFrom(command.dir, paths.map((path) => under(dir, path)));
        for (const list of ['written', 'created', 'deleted', 'bare', 'restored', 'cleared', 'needed'] as const) { own[list] = seen(own[list]); }
        own.moved = own.moved.map((pair) => seen(pair)).filter((pair): pair is [string, string] => pair.length === 2);
    }
    own.written.unshift(...outputFiles(command.outputs));
    return own;
}

/** Each command family and what it does to its operands. */
const FILE_EFFECTS: Array<{ names: Set<string>; apply: (operands: string[], args: string[], effects: FileEffects) => void }> = [
    {
        names: REMOVE_COMMANDS,
        // `git rm --cached` only untracks: the file stays on disk.
        apply: (operands, args, effects) => {
            if (args.includes('--cached')) { return; }
            effects.deleted.push(...operands.filter(looksLikePath));
            effects.cleared.push(...operands);
            effects.bare.push(...operands.filter((word) => !looksLikePath(word)));
            // `rm -f` says nothing of a file that is not there.
            if (!args.some((word) => /^-\w*f/i.test(word))) { effects.needed.push(...operands.filter(looksLikePath)); }
        },
    },
    {
        names: MOVE_COMMANDS,
        apply: (operands, _args, effects) => {
            const moved = destinations(operands);
            moved?.sources.forEach((source, i) => {
                effects.moved.push([source, moved.targets[i]]);
                if (!looksLikePath(source)) { effects.bare.push(source); return; }
                effects.created.push(moved.targets[i]);
                effects.deleted.push(source);
                effects.needed.push(source);
            });
        },
    },
    {
        names: COPY_COMMANDS,
        apply: (operands, _args, effects) => {
            const copied = destinations(operands);
            copied?.sources.forEach((source, i) => {
                if (looksLikePath(source)) { effects.created.push(copied.targets[i]); effects.needed.push(source); }
            });
        },
    },
    { names: CREATE_COMMANDS, apply: (operands, args, effects) => { effects.created.push(...namedInFolder(operands, args).filter(looksLikePath)); } },
    { names: WRITE_COMMANDS, apply: (operands, _args, effects) => { effects.written.push(...operands.filter(looksLikePath)); } },
    { names: POWERSHELL_WRITE_COMMANDS, apply: (_operands, args, effects) => { effects.written.push(...powershellTarget(args).filter(looksLikePath)); } },
    { names: new Set(['git-checkout', 'git-restore']), apply: (operands, args, effects) => { if (restoresFiles(args)) { effects.restored.push(...operands); } } },
    { names: new Set(['sed']), apply: (operands, args, effects) => { effects.written.push(...sedInPlaceFiles(operands, args)); } },
];

/** `git checkout -b name` makes a branch, and `git restore --staged` leaves the files as they are. */
function restoresFiles(args: string[]): boolean {
    const staged = args.some((word) => word === '--staged' || word === '-S');
    return !args.some((word) => /^(-b|-B|--orphan)$/.test(word)) && (!staged || args.some((word) => word === '--worktree' || word === '-W'));
}

/** `git checkout HEAD -- src`: from a commit, what was staged as removed comes back too. */
function namesCommit(args: string[]): boolean {
    const [first = ''] = args.filter((word) => word !== '-f' && word !== '-q');
    return args.indexOf('--') > 0 && !first.startsWith('-') || args.length > 1 && /^(HEAD|[0-9a-f]{7,40}$)/.test(first) || args.some((word) => /^(-s|--source)/.test(word));
}

/** `sed -i 's/a/b/' file...` */
function sedInPlaceFiles(operands: string[], args: string[]): string[] {
    if (!args.some((a) => /^-i/.test(a) || a === '--in-place')) { return []; }
    return withoutScript('sed', operands, args).filter(looksLikePath);
}

/**
 * The files a search tool's text result names (#323), when no command line
 * says how to read it (Claude Code's Grep over ACP): `grep -rn` / `rg` lines
 * (`path:12:text`, `path-12-context`, `path:text`), `grep -l` / Claude Code's
 * Grep tool lists (one path per line, a `Found N files` header) and count
 * lines (`path:3`). Windows paths keep their drive letter. Only words that look
 * like a file (a name with an extension) are kept; the caller checks them
 * against the analysed files, so a stray match draws nothing.
 */
export function searchHitsFromText(output: string): string[] {
    const hits: string[] = [];
    for (const raw of output.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('```') || /^(Found \d+|No (files|matches)|--$)/i.test(line)) { continue; }
        const match = /^((?:[A-Za-z]:[\\/])?[^:*?"<>|]+?\.[A-Za-z0-9_]{1,12})(?=$|[:-]\d+[:-]|:)/.exec(line);
        if (!match) { continue; }
        const path = match[1].trim();
        if (/\s{2,}/.test(path) || /^[a-z]+:\/\//i.test(path)) { continue; }
        if (!hits.includes(path)) { hits.push(path); }
        if (hits.length >= MAX_SEARCH_HITS) { break; }
    }
    return hits;
}
