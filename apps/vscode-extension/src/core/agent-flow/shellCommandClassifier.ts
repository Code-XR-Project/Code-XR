/**
 * Turns a shell command an agent ran into the step it really was. Agents that
 * only have a shell (Codex) read files with `cat`/`sed -n`, search with `rg`
 * and run tests with `npm test`; drawing all of that as "execute" would hide
 * most of what they look at. Pure.
 */
import type { AgentStepKind } from './agentFlowModels';
import { baseName, commandName, lineEffects, looksLikePath, operandsOf, outputFiles, withoutScript } from './shellCommandEffects';
import { pathsFrom, under } from './shellFolders';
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

function pathsUnder(dir: string, words: string[]): string[] {
    return words.filter(looksLikePath).map((path) => under(dir, path));
}

/** What a command that gives no answer of its own leaves (`cd src && grep foo a.ts`). */
function saysNothing({ words }: SimpleCommand): boolean {
    return words.length === 0 || NO_INTENT.has(words[0]);
}

/**
 * A `grep` or an `rg` that ends with 1 found nothing: that is an answer, not
 * a failure. In `npm run build && grep foo a.log` the 1 may be the build's.
 */
export function foundNothing(command: string, exitCode: number): boolean {
    const commands = simpleCommands(command);
    let at = commands.length - 1;
    if (exitCode !== 1 || at < 0 || saysNothing(commands[at])) { return false; }
    while (at >= 0) {
        if (!saysNothing(commands[at]) && !GREP_COMMANDS.has(commandName(commands[at].words).name)) { return false; }
        while (commands[at].piped && at > 0) { at -= 1; }
        if (!commands[at].needsPrevious) { return true; }
        at -= 1;
    }
    return true;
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
