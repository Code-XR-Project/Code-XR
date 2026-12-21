/**
 * Turns a shell command an agent ran into the step it really was. Agents that
 * only have a shell (Codex) read files with `cat`/`sed -n`, search with `rg`
 * and run tests with `npm test`; drawing all of that as "execute" would hide
 * most of what they look at. Pure, no imports.
 */
import type { AgentStepKind } from './agentFlowModels';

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

/** The search of a command line and the folder it ran in (`cd x && grep ...`); null when a pipe reshapes its output. */
function searchSegment(command: string): { words: string[]; dir: string } | null {
    const segments = allSegments(command);
    let dir = '';
    const index = segments.findIndex((segment) => {
        if (segment[0] === 'cd' && segment[1]) { dir = segment[1]; return false; }
        return segment[0] !== 'export' && segment[0] !== 'set';
    });
    if (index < 0) { return null; }
    // Piped into a count or anything else, the output names no paths.
    const reshaped = segments.slice(index + 1).some((next) => !['head', 'tail', 'sort', 'uniq'].includes(commandName(next).name));
    return reshaped ? null : { words: segments[index], dir };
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
    const { name, args } = commandName(search.words);
    let paths: string[] = [];
    if (GREP_COMMANDS.has(name)) { paths = grepHits(args, output); }
    if (LISTING_COMMANDS.has(name)) { paths = outputPaths(output, (line) => (looksLikePath(line.trim()) ? line.trim() : null)); }
    return paths.map((path) => {
        const clean = path.replace(/^\.[\\/]/, '');
        return search.dir && !/^([A-Za-z]:)?[\\/]/.test(clean) ? joinPath(search.dir, clean) : clean;
    });
}

/** Splits a command line into words, honouring simple quotes. Not a full shell parser. */
export function splitShellWords(command: string): string[] {
    const words: string[] = [];
    let current = '';
    let quote: string | null = null;
    // A quoted empty string ('') is still a word.
    let has = false;
    const flush = (): void => {
        if (has || current) { words.push(current); current = ''; has = false; }
    };
    for (const ch of command) {
        if (quote) {
            if (ch === quote) { quote = null; } else { current += ch; }
            continue;
        }
        if (ch === '"' || ch === '\'') { quote = ch; has = true; continue; }
        if (/\s/.test(ch)) { flush(); continue; }
        current += ch;
    }
    flush();
    return words;
}

/** The first simple command of a pipeline / list (`cd x && cat y | head` -> `cat y`). */
function primarySegment(command: string): string[] {
    const segments = command.split(/&&|\|\||;|\|/).map((part) => splitShellWords(part.trim())).filter((w) => w.length > 0);
    // `cd dir && cat file`: skip the cd, it says nothing about intent.
    const meaningful = segments.find((words) => words[0] !== 'cd' && words[0] !== 'export' && words[0] !== 'set');
    return meaningful ?? segments[0] ?? [];
}

function looksLikePath(word: string): boolean {
    if (!word || word.startsWith('-') || word.includes('$') || word.includes('*')) {
        return false;
    }
    if (/^\d+(,\d+)?p?$/.test(word)) { return false; }
    return /[./\\]/.test(word) && /[A-Za-z0-9_]/.test(word) && !/^[a-z]+:\/\//i.test(word);
}

/** Unwraps `bash -lc "..."`, `sh -c '...'`, `powershell -Command ...`. */
export function unwrapShell(words: string[]): string {
    if (words.length >= 3 && /(^|\/)(ba|z|)sh$/.test(words[0]) && /^-\w*c$/.test(words[1])) {
        return words.slice(2).join(' ');
    }
    if (words.length >= 3 && /^(pwsh|powershell)(\.exe)?$/i.test(words[0]) && /^-c(ommand)?$/i.test(words[1])) {
        return words.slice(2).join(' ');
    }
    return words.join(' ');
}

/** Every simple command of a pipeline / list, as words. */
function allSegments(command: string): string[][] {
    return command.split(/&&|\|\||;|\|/).map((part) => splitShellWords(part.trim())).filter((w) => w.length > 0);
}

/** The command name, with `git rm` / `git mv` / `git grep` folded into one word. */
function commandName(words: string[]): { name: string; args: string[] } {
    let name = words[0].replace(/^.*[/\\]/, '').toLowerCase().replace(/\.exe$/, '');
    let args = words.slice(1);
    if (name === 'git' && ['grep', 'rm', 'mv'].includes(args[0])) { name = `git-${args[0]}`; args = args.slice(1); }
    return { name, args };
}

/** What one command did to the files: wrote to them, created them, removed them. */
interface FileEffects {
    written: string[];
    created: string[];
    deleted: string[];
}

export function classifyShellCommand(command: string): ClassifiedCommand {
    const effects: FileEffects = { written: [], created: [], deleted: [] };
    for (const words of allSegments(command)) { collectFileEffects(words, effects); }
    if (effects.written.length + effects.created.length + effects.deleted.length > 0) {
        return fileChange(effects);
    }
    const words = primarySegment(command);
    if (words.length === 0) {
        return { kind: 'execute', paths: [] };
    }
    const { name, args } = commandName(words);
    if (name === 'sed' && !args.some((a) => a === '-n' || /^\d+(,\d+)?p$/.test(a))) {
        return { kind: 'execute', paths: [] };
    }
    if (READ_COMMANDS.has(name)) {
        return { kind: 'read', paths: args.filter(looksLikePath) };
    }
    if (SEARCH_COMMANDS.has(name)) {
        // A grep's pattern (`backend\.utils\.validation`) is not a path.
        const operands = GREP_COMMANDS.has(name) ? grepOperands(args).paths : args;
        return { kind: 'search', paths: operands.filter(looksLikePath) };
    }
    return { kind: 'execute', paths: [] };
}

function unique(list: string[]): string[] { return [...new Set(list)]; }

/** A command that changed files is a write: the files it names are its locations. */
function fileChange(effects: FileEffects): ClassifiedCommand {
    const created = unique(effects.created);
    const deleted = unique(effects.deleted).filter((path) => !created.includes(path));
    const result: ClassifiedCommand = { kind: 'write', paths: unique([...effects.written, ...deleted, ...created]) };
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

function joinPath(dir: string, name: string): string {
    const trimmed = dir.replace(/[/\\]+$/, '');
    return trimmed === '.' ? name : `${trimmed}/${name}`;
}

/** Plain operands: no flags, no variables, no globs (a glob names no file we can know). */
function operandsOf(args: string[]): string[] {
    const operands: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
        const word = args[i];
        if (/^\d?>{1,2}|^&>/.test(word)) { if (!/[^>&\d]/.test(word)) { i += 1; } continue; }
        if (!word || word.startsWith('-') || word.includes('$') || word.includes('*')) { continue; }
        operands.push(word);
    }
    return operands;
}

/** `mv a b` / `cp a b` / `mv a b dir`: the destination of each source. */
function destinations(operands: string[]): { sources: string[]; targets: string[] } | null {
    if (operands.length < 2) { return null; }
    const target = operands[operands.length - 1];
    const sources = operands.slice(0, -1).filter(looksLikePath);
    if (sources.length === 0) { return null; }
    const targets = isFolderTarget(target, sources.length)
        ? sources.map((source) => joinPath(target, baseName(source)))
        : [target];
    return { sources, targets };
}

/** `> file`, `>> file`, `>file`, `1> file`, `&> file` (stderr-only `2>` and /dev/null write nothing). */
function redirectTargets(words: string[]): string[] {
    const targets: string[] = [];
    for (let i = 0; i < words.length; i += 1) {
        const match = /^(\d?|&)(>{1,2})(.*)$/.exec(words[i]);
        if (!match || match[1] === '2') { continue; }
        const target = match[3] || words[i + 1] || '';
        if (!match[3]) { i += 1; }
        if (looksLikePath(target) && !/^\/dev\//.test(target) && target.toLowerCase() !== 'nul') { targets.push(target); }
    }
    return targets;
}

const REMOVE_COMMANDS = new Set(['rm', 'git-rm', 'del', 'erase', 'remove-item', 'ri', 'unlink']);
const MOVE_COMMANDS = new Set(['mv', 'git-mv', 'move', 'move-item', 'mi', 'rename-item', 'ren', 'rename']);
const COPY_COMMANDS = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy']);
const CREATE_COMMANDS = new Set(['touch', 'new-item', 'ni']);
const WRITE_COMMANDS = new Set(['tee', 'set-content', 'add-content', 'out-file', 'sc', 'ac', 'truncate']);

/**
 * Collects what one simple command did to files. Every command that changes
 * the tree must be listed here (see docs/agent-flow/timeline.md): a change the
 * classifier misses is a change the timeline cannot replay.
 */
function collectFileEffects(words: string[], effects: FileEffects): void {
    effects.written.push(...redirectTargets(words));
    const { name, args } = commandName(words);
    const operands = operandsOf(args);
    const effect = FILE_EFFECTS.find((entry) => entry.names.has(name));
    effect?.apply(operands, args, effects);
}

/** Each command family and what it does to its operands. */
const FILE_EFFECTS: Array<{ names: Set<string>; apply: (operands: string[], args: string[], effects: FileEffects) => void }> = [
    {
        names: REMOVE_COMMANDS,
        // `git rm --cached` only untracks: the file stays on disk.
        apply: (operands, args, effects) => { if (!args.includes('--cached')) { effects.deleted.push(...operands.filter(looksLikePath)); } },
    },
    {
        names: MOVE_COMMANDS,
        apply: (operands, _args, effects) => {
            const moved = destinations(operands);
            if (moved) { effects.created.push(...moved.targets); effects.deleted.push(...moved.sources); }
        },
    },
    { names: COPY_COMMANDS, apply: (operands, _args, effects) => { effects.created.push(...(destinations(operands)?.targets ?? [])); } },
    { names: CREATE_COMMANDS, apply: (operands, _args, effects) => { effects.created.push(...operands.filter(looksLikePath)); } },
    { names: WRITE_COMMANDS, apply: (operands, _args, effects) => { effects.written.push(...operands.filter(looksLikePath)); } },
    { names: new Set(['sed']), apply: (operands, args, effects) => { effects.written.push(...sedInPlaceFiles(operands, args)); } },
];

/** sed -i 's/a/b/' file...: the script is the first operand, or each word after -e. */
function sedInPlaceFiles(operands: string[], args: string[]): string[] {
    if (!args.some((a) => /^-i/.test(a) || a === '--in-place')) { return []; }
    const scripts = args.filter((_, i) => i > 0 && (args[i - 1] === '-e' || args[i - 1] === '--expression'));
    const files = scripts.length > 0 ? operands.filter((word) => !scripts.includes(word)) : operands.slice(1);
    return files.filter(looksLikePath);
}

/**
 * The files an apply_patch body touches (`*** Update File: a/b.ts`, `*** Add
 * File:`, `*** Delete File:`), and the lines it adds/removes.
 */
type ApplyPatchFiles = { updated: string[]; added: string[]; deleted: string[]; plus: number; minus: number };

/** A `*** Update|Add|Delete File:` or `*** Move to:` header; false when the line is not one. */
function applyPatchHeader(line: string, result: ApplyPatchFiles): boolean {
    const header = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line);
    if (header) {
        const target = header[2].trim();
        const list = { Update: result.updated, Add: result.added, Delete: result.deleted }[header[1] as 'Update' | 'Add' | 'Delete'];
        list.push(target);
        return true;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (!move) { return false; }
    // The updated file is renamed: its old path goes away.
    const from = result.updated.pop();
    if (from !== undefined) { result.deleted.push(from); }
    result.added.push(move[1].trim());
    return true;
}

export function parseApplyPatch(patch: string): ApplyPatchFiles {
    const result: ApplyPatchFiles = { updated: [], added: [], deleted: [], plus: 0, minus: 0 };
    for (const line of patch.split(/\r?\n/)) {
        if (applyPatchHeader(line, result)) { continue; }
        if (line.startsWith('+') && !line.startsWith('+++')) { result.plus += 1; }
        else if (line.startsWith('-') && !line.startsWith('---')) { result.minus += 1; }
    }
    return result;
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

// ---- Test runs (the turn summary, #1127) -------------------------------------

/** Test runners that are a test run on their own (`pytest -k x`, `jest src`). */
const TEST_RUNNERS = new Set([
    'jest', 'vitest', 'mocha', 'ava', 'tap', 'jasmine', 'karma', 'pytest', 'py.test', 'nosetests', 'tox', 'nox',
    'rspec', 'phpunit', 'pest', 'ctest', 'bats', 'busted', 'prove', 'cypress', 'playwright',
]);
/** Package scripts and task names that run tests: `test`, `test:unit`, `unit-test`, `e2e`, `check:tests`. */
const TEST_SCRIPT = /^(test|tests|e2e|spec|unit|integration)([:\-_.].*)?$|^[\w.-]*[:\-_](test|tests|spec|e2e)([:\-_.].*)?$/i;
/** Build tools whose `test` subcommand runs the tests (`go test ./...`, `cargo test`, `mvn test`). */
const TEST_SUBCOMMAND_TOOLS = new Set(['go', 'cargo', 'dotnet', 'mvn', 'mvnw', 'gradle', 'gradlew', 'deno', 'bun', 'swift', 'mix', 'zig', 'flutter', 'dart', 'stack', 'cabal', 'sbt', 'lein', 'rake', 'make', 'just', 'nx', 'turbo']);
/** Package managers whose scripts (`npm run test:unit`, `yarn test`) may be test scripts. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx']);

/** The words after leading `VAR=1`, `env`, `time`, `sudo`, `nice`. */
function withoutPrefixes(words: string[]): string[] {
    let start = 0;
    while (start < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start]) || ['env', 'time', 'sudo', 'nice'].includes(words[start]))) { start += 1; }
    return words.slice(start);
}

/** `python -m pytest`, `python3 -m unittest`. */
function pythonModuleRunsTests(words: string[]): boolean {
    const module = words.indexOf('-m');
    return module >= 0 && ['pytest', 'unittest', 'nose', 'tox'].includes((words[module + 1] || '').toLowerCase());
}

/** `npm test`, `npm run test:unit`, `yarn test`, `npx jest`, `pnpm --filter x test`. */
function packageScriptRunsTests(name: string, args: string[]): boolean {
    const script = args[0] === 'run' || args[0] === 'run-script' ? args[1] : args[0];
    if (!script) { return false; }
    if (name.endsWith('x') && TEST_RUNNERS.has(script.toLowerCase())) { return true; }
    return TEST_SCRIPT.test(script) || script === 't';
}

/** True when one simple command (its words) runs tests. */
function segmentRunsTests(words: string[]): boolean {
    const rest = withoutPrefixes(words);
    if (rest.length === 0) { return false; }
    const name = rest[0].replace(/^.*[/\\]/, '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
    const args = rest.slice(1).filter((word) => !word.startsWith('-'));
    if (TEST_RUNNERS.has(name)) { return true; }
    if (name === 'node') { return rest.includes('--test'); }
    if (/^python[\d.]*$/.test(name) || name === 'py') { return pythonModuleRunsTests(rest); }
    if (PACKAGE_MANAGERS.has(name)) { return packageScriptRunsTests(name, args); }
    return TEST_SUBCOMMAND_TOOLS.has(name) && args.length > 0 && TEST_SCRIPT.test(args[0]);
}

/**
 * True when a shell command runs tests (any of its simple commands): the
 * test runs a turn summary lists. Best effort over the common runners of
 * JS/TS, Python, Go, Rust, JVM, .NET, Ruby and PHP; `npm run lint` or a
 * build is not a test.
 */
export function isTestCommand(command: string | undefined | null): boolean {
    if (!command) { return false; }
    const inner = unwrapShell(splitShellWords(command.trim()));
    return allSegments(inner).some(segmentRunsTests);
}
