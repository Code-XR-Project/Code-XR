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
        return { kind: 'search', paths: args.filter(looksLikePath) };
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
