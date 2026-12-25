/**
 * Turns a shell command an agent ran into the step it really was. Agents that
 * only have a shell (Codex) read files with `cat`/`sed -n`, search with `rg`
 * and run tests with `npm test`; drawing all of that as "execute" would hide
 * most of what they look at. Pure.
 */
import type { AgentStepKind } from './agentFlowModels';
import { simpleCommands, type SimpleCommand } from './shellWords';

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
    const segments = simpleCommands(command).map((part) => part.words).filter((words) => words.length > 0);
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
    const { name, args, dir } = commandName(search.words);
    let paths: string[] = [];
    if (GREP_COMMANDS.has(name)) { paths = grepHits(args, output); }
    if (LISTING_COMMANDS.has(name)) { paths = outputPaths(output, (line) => (looksLikePath(line.trim()) ? line.trim() : null)); }
    const from = under(search.dir, dir || '.');
    return paths.map((path) => under(from, path.replace(/^\.[\\/]/, '')));
}

/** The first command that says what the line is for (`cd x && cat y | head` -> `cat y`). */
function primaryCommand(commands: SimpleCommand[]): string[] {
    const named = commands.map((command) => command.words).filter((words) => words.length > 0);
    // `cd dir && cat file`: skip the cd, it says nothing about intent.
    return named.find((words) => !['cd', 'export', 'set'].includes(words[0])) ?? named[0] ?? [];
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

/** The command name, with `git rm` / `git mv` / `git grep` folded into one word. */
function commandName(words: string[]): NamedCommand {
    const name = words[0].replace(/^.*[/\\]/, '').toLowerCase().replace(/\.exe$/, '');
    const args = words.slice(1);
    if (name !== 'git') { return { name, args, dir: '' }; }
    let dir = '';
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
        if (args[i] === '-C') { dir = under(dir, args[i + 1] ?? '.'); }
        i += args[i] === '-C' || GIT_VALUE_OPTIONS.has(args[i]) ? 2 : 1;
    }
    const folded = ['grep', 'rm', 'mv'].includes(args[i]);
    return { name: folded ? `git-${args[i]}` : name, args: folded ? args.slice(i + 1) : args.slice(i), dir };
}

/** What one command did to the files: wrote to them, created them, removed them. */
interface FileEffects {
    written: string[];
    created: string[];
    deleted: string[];
}

export function classifyShellCommand(command: string): ClassifiedCommand {
    const commands = simpleCommands(command);
    const effects: FileEffects = { written: [], created: [], deleted: [] };
    for (const part of commands) { collectFileEffects(part, effects); }
    if (effects.written.length + effects.created.length + effects.deleted.length > 0) {
        return fileChange(effects);
    }
    const words = primaryCommand(commands);
    if (words.length === 0) {
        return { kind: 'execute', paths: [] };
    }
    const { name, args, dir } = commandName(words);
    if (name === 'sed' && !args.some((a) => a === '-n' || /^\d+(,\d+)?p$/.test(a))) {
        return { kind: 'execute', paths: [] };
    }
    if (READ_COMMANDS.has(name)) {
        return { kind: 'read', paths: pathsUnder(dir, withoutScript(name, operandsOf(args), args)) };
    }
    if (SEARCH_COMMANDS.has(name)) {
        return { kind: 'search', paths: pathsUnder(dir, searchedPlaces(name, args)) };
    }
    return { kind: 'execute', paths: [] };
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
    const script = args.find((word, i) => !word.startsWith('-') && !(name === 'awk' && /^-[Fv]$/.test(args[i - 1] ?? '')));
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

/** `path` as seen from `dir` (absolute ones and an empty `dir` leave it as it is). */
function under(dir: string, path: string): string {
    if (!dir || /^([A-Za-z]:)?[\\/]/.test(path)) { return path; }
    return path === '.' ? dir : joinPath(dir, path);
}

function pathsUnder(dir: string, words: string[]): string[] {
    return words.filter(looksLikePath).map((path) => under(dir, path));
}

/** PowerShell parameters whose value is not a file (`Set-Content a.ts -Value "x.y"`). */
const VALUE_PARAMETERS = /^-(value|encoding|itemtype|type|filter|include|exclude|erroraction|pattern|totalcount|head|tail)$/i;

/** Plain operands: no flags, no variables, no globs (a glob names no file we can know). */
function operandsOf(args: string[]): string[] {
    return args.filter((word, i) => word && !word.startsWith('-') && !word.includes('$') && !word.includes('*')
        && !(i > 0 && VALUE_PARAMETERS.test(args[i - 1])));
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

/** The files a command's output goes to (`/dev/null` and `nul` are no files). */
function outputFiles(outputs: string[]): string[] {
    return outputs.filter((target) => looksLikePath(target) && !/^\/dev\//.test(target) && target.toLowerCase() !== 'nul');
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
function collectFileEffects(command: SimpleCommand, effects: FileEffects): void {
    effects.written.push(...outputFiles(command.outputs));
    if (command.words.length === 0) { return; }
    const { name, args, dir } = commandName(command.words);
    const effect = FILE_EFFECTS.find((entry) => entry.names.has(name));
    if (!effect) { return; }
    const own: FileEffects = { written: [], created: [], deleted: [] };
    effect.apply(operandsOf(args), args, own);
    effects.written.push(...own.written.map((path) => under(dir, path)));
    effects.created.push(...own.created.map((path) => under(dir, path)));
    effects.deleted.push(...own.deleted.map((path) => under(dir, path)));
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

/** `sed -i 's/a/b/' file...` */
function sedInPlaceFiles(operands: string[], args: string[]): string[] {
    if (!args.some((a) => /^-i/.test(a) || a === '--in-place')) { return []; }
    return withoutScript('sed', operands, args).filter(looksLikePath);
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
    'rspec', 'phpunit', 'pest', 'ctest', 'bats', 'busted', 'prove',
]);
/** Runners that do more than run tests (`playwright install`), and the subcommands that run them. */
const BROWSER_RUNNERS = new Map([['playwright', ['test']], ['cypress', ['run', 'open']]]);
/** Tools that run another command inside an environment (`uv run pytest`, `docker compose exec app npm test`). */
const ENVIRONMENT_TOOLS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye', 'bundle', 'docker', 'docker-compose', 'podman']);
/** Build tools that take several tasks at once, `check` and `verify` among those that run the tests. */
const TASK_TOOLS = new Set(['mvn', 'mvnw', 'gradle', 'gradlew', 'make', 'just']);
/** Package scripts and task names that run tests: `test`, `test:unit`, `unit-test`, `e2e`, `check:tests`. */
const TEST_SCRIPT = /^(test|tests|e2e|spec|unit|integration)([:\-_.].*)?$|^[\w.-]*[:\-_](test|tests|spec|e2e)([:\-_.].*)?$/i;
/** Build tools whose `test` subcommand runs the tests (`go test ./...`, `cargo test`, `mvn test`). */
const TEST_SUBCOMMAND_TOOLS = new Set(['go', 'cargo', 'dotnet', 'deno', 'bun', 'swift', 'mix', 'zig', 'flutter', 'dart', 'stack', 'cabal', 'sbt', 'lein', 'rake', 'nx', 'turbo']);
/** Package managers whose scripts (`npm run test:unit`, `yarn test`) may be test scripts. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx']);

/** `python -m pytest`, `python3 -m unittest`. */
function pythonModuleRunsTests(words: string[]): boolean {
    const module = words.indexOf('-m');
    return module >= 0 && ['pytest', 'unittest', 'nose', 'tox'].includes((words[module + 1] || '').toLowerCase());
}

/** `npm test`, `npm run test:unit`, `yarn jest`, `npx jest`, `pnpm --filter x test`. */
function packageScriptRunsTests(args: string[]): boolean {
    const at = ['run', 'run-script', 'exec', 'dlx', 'x'].includes(args[0]) ? 1 : 0;
    const script = args[at];
    if (!script) { return false; }
    return runnerRunsTests(script.toLowerCase(), args.slice(at + 1)) || TEST_SCRIPT.test(script) || script === 't';
}

/** A test runner called by its own name (`jest src`, `playwright test`). */
function runnerRunsTests(name: string, args: string[]): boolean {
    return TEST_RUNNERS.has(name) || (BROWSER_RUNNERS.get(name)?.includes(args[0]) ?? false);
}

/** `gradle :app:test`, `mvn clean verify`, `make -j4 check`. */
function taskRunsTests(task: string): boolean {
    const name = task.replace(/^.*:/, '');
    return TEST_SCRIPT.test(name) || /^(check|verify|\w+Test)$/.test(name);
}

/** The command after `uv run` or `docker exec app`, wherever its options end. */
function environmentRunsTests(words: string[]): boolean {
    const run = words.findIndex((word) => word === 'run' || word === 'exec');
    return run > 0 && words.some((_, i) => i > run && segmentRunsTests(words.slice(i)));
}

/** True when one simple command (its words) runs tests. */
function segmentRunsTests(words: string[]): boolean {
    if (words.length === 0) { return false; }
    const name = words[0].replace(/^.*[/\\]/, '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
    const args = words.slice(1).filter((word) => !word.startsWith('-'));
    if (runnerRunsTests(name, args)) { return true; }
    if (ENVIRONMENT_TOOLS.has(name)) { return environmentRunsTests(words); }
    if (TASK_TOOLS.has(name)) { return args.some(taskRunsTests); }
    if (name === 'node') { return words.includes('--test'); }
    if (/^python[\d.]*$/.test(name) || name === 'py') { return pythonModuleRunsTests(words); }
    if (PACKAGE_MANAGERS.has(name)) { return packageScriptRunsTests(args); }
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
    return simpleCommands(command).some((part) => segmentRunsTests(part.words));
}
