/**
 * #944 (M3): the instruction files a coding agent loads on its own when a
 * chat starts in a folder, with an estimate of what each one costs in the
 * context window. Answers "what is filling my context?" next to the chat's
 * context meter (Code-XR IDE) and in "Code-XR: Show Agent Context Files"
 * (VS Code extension).
 *
 * What is looked for, in the agent's folder:
 * - `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md` and every `.md`
 *   under `.claude/rules/` (Claude Code);
 * - `AGENTS.md` (Codex, Gemini CLI with `contextFileName`, most agents);
 * - `GEMINI.md` (Gemini CLI);
 * - `.cursor/rules/*.mdc` (and `.md`), nested folders included (Cursor).
 * And in every folder above it up to the repository root (the nearest folder
 * with a `.git` entry), the files agents also read on the way up:
 * `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`, `AGENTS.md` and
 * `GEMINI.md`. Outside a repository only the folder itself is read.
 *
 * The size is an ESTIMATE: characters / 4, never the agent's own count (each
 * model tokenizes differently and agents may trim or cache what they load).
 * Names match exactly (`CLAUDE.md`, not `claude.md`), as the agents read them.
 *
 * Pure and host-neutral: no `vscode`, no Node, no DOM. Paths are the host's
 * own absolute paths, POSIX (`/home/a/p`) or Windows (`C:\a\p`, `\\server\share\p`);
 * the separator is taken from the path itself, so the same code serves both.
 * The host passes a small file-system port (`InstructionFs`).
 */

/** Characters per estimated token. */
export const CHARS_PER_TOKEN = 4;
/** Default warning threshold, in estimated tokens. */
export const OVERSIZE_TOKENS = 5000;
/** The most rule files read under one rules folder, and the deepest nesting. */
const MAX_RULE_FILES = 200;
const MAX_RULE_DEPTH = 6;
/** The most folders walked up looking for the repository root. */
const MAX_PARENT_DEPTH = 64;

/** Who reads a file: the agents' product names stay untranslated. */
export type InstructionReader = 'claude-code' | 'codex' | 'gemini-cli' | 'cursor';

export const READER_NAMES: Readonly<Record<InstructionReader, string>> = {
    'claude-code': 'Claude Code',
    codex: 'Codex',
    'gemini-cli': 'Gemini CLI',
    cursor: 'Cursor',
};

export interface InstructionDirEntry {
    readonly name: string;
    readonly kind: 'file' | 'directory';
}

/** The file-system calls discovery needs; each may reject (a missing folder or file is skipped). */
export interface InstructionFs {
    /** The entries of a folder (absolute path). */
    list(folder: string): Promise<readonly InstructionDirEntry[]>;
    /** The length of a file in characters (a host may give its size in bytes for a very large file). */
    size(file: string): Promise<number>;
}

export interface InstructionFile {
    /** Absolute, with the host's separators. */
    readonly path: string;
    /** Relative to the repository root (else to the agent's folder), always with `/`. */
    readonly display: string;
    /** `folder`: in the agent's own folder; `parent`: in a folder above it. */
    readonly scope: 'folder' | 'parent';
    readonly readBy: readonly InstructionReader[];
    readonly chars: number;
    /** Estimated tokens: ceil(chars / 4). */
    readonly tokens: number;
    /** Over the threshold. */
    readonly oversize: boolean;
}

export interface InstructionFilesReport {
    /** The agent's folder. */
    readonly folder: string;
    /** The repository root found above (or at) the folder, else null. */
    readonly repoRoot: string | null;
    readonly threshold: number;
    /** The agent's folder first, then the parents from the nearest up; within a folder, in the order of `FOLDER_FILES`. */
    readonly files: readonly InstructionFile[];
    /** Sum of the files' estimated tokens. */
    readonly totalTokens: number;
}

/** The files of one folder, each with who reads it. */
const FOLDER_FILES: readonly { readonly relative: string; readonly readBy: readonly InstructionReader[] }[] = [
    { relative: 'CLAUDE.md', readBy: ['claude-code'] },
    { relative: 'CLAUDE.local.md', readBy: ['claude-code'] },
    { relative: '.claude/CLAUDE.md', readBy: ['claude-code'] },
    { relative: 'AGENTS.md', readBy: ['codex', 'gemini-cli'] },
    { relative: 'GEMINI.md', readBy: ['gemini-cli'] },
];

/** Rule folders read recursively in the agent's folder: the extensions they hold. */
const RULE_FOLDERS: readonly { readonly relative: string; readonly extensions: readonly string[]; readonly readBy: readonly InstructionReader[] }[] = [
    { relative: '.claude/rules', extensions: ['.md'], readBy: ['claude-code'] },
    { relative: '.cursor/rules', extensions: ['.mdc', '.md'], readBy: ['cursor'] },
];

/** Estimated tokens of a text of `chars` characters (characters / 4, rounded up). */
export function estimateTokens(chars: number): number {
    return chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) : 0;
}

/** Whether an absolute path is a Windows one (`C:\`, `C:/`, `\\server\share`). */
export function isWindowsPath(path: string): boolean {
    return /^[A-Za-z]:[\\/]/u.test(path) || path.startsWith('\\\\');
}

function separatorOf(path: string): '/' | '\\' {
    return isWindowsPath(path) ? '\\' : '/';
}

/** `folder` joined with a `/`-separated relative path, in the folder's own separators. */
export function joinPath(folder: string, relative: string): string {
    const sep = separatorOf(folder);
    const tail = relative.split('/').filter(Boolean).join(sep);
    if (!tail) {
        return folder;
    }
    return folder.endsWith('/') || folder.endsWith('\\') ? `${folder}${tail}` : `${folder}${sep}${tail}`;
}

/** A folder without its trailing separator (a root keeps its own: `/`, `C:\`). */
function trimFolder(folder: string): string {
    if (folder === '/' || /^[A-Za-z]:[\\/]$/u.test(folder)) {
        return folder;
    }
    return folder.replace(/[\\/]+$/u, '') || folder;
}

/** The folder above `folder`, or null at a root (`/`, `C:\`, `\\server\share`). */
export function parentFolder(folder: string): string | null {
    const trimmed = trimFolder(folder);
    if (trimmed === '/' || /^[A-Za-z]:[\\/]?$/u.test(trimmed)) {
        return null;
    }
    if (trimmed.startsWith('\\\\')) {
        // \\server\share is the root of a UNC path.
        const parts = trimmed.slice(2).split(/[\\/]/u);
        if (parts.length <= 2) {
            return null;
        }
        return `\\\\${parts.slice(0, -1).join('\\')}`;
    }
    const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    if (index < 0) {
        return null;
    }
    if (index === 0) {
        return '/';
    }
    const parent = trimmed.slice(0, index);
    // C:\a -> C:\ (keep the drive's separator).
    return /^[A-Za-z]:$/u.test(parent) ? `${parent}${trimmed[index]}` : parent;
}

/** Whether two folders are the same (case-insensitively for Windows paths, which also accept either separator). */
export function sameFolder(a: string, b: string): boolean {
    const norm = (value: string): string => {
        const trimmed = trimFolder(value);
        return isWindowsPath(trimmed) ? trimmed.replace(/\//gu, '\\').toLowerCase() : trimmed;
    };
    return norm(a) === norm(b);
}

/**
 * `file` relative to `folder` with `/`, or null when it is not inside it.
 * Windows paths compare case-insensitively.
 */
export function relativeTo(folder: string, file: string): string | null {
    const base = trimFolder(folder);
    const windows = isWindowsPath(base);
    const canon = (value: string): string => (windows ? value.replace(/\\/gu, '/').toLowerCase() : value);
    const prefix = canon(base).replace(/\/$/u, '');
    const target = canon(file);
    if (target === prefix) {
        return '';
    }
    if (!target.startsWith(`${prefix}/`)) {
        return null;
    }
    return file.slice(prefix.length + 1).replace(/\\/gu, '/');
}

/** The folders from `folder` up to `stopAt` inclusive (nearest first); just `[folder]` when `stopAt` is null or not above it. */
export function foldersUpTo(folder: string, stopAt: string | null): string[] {
    const start = trimFolder(folder);
    if (!stopAt || relativeTo(stopAt, start) === null) {
        return [start];
    }
    const folders = [start];
    let current: string | null = start;
    for (let depth = 0; depth < MAX_PARENT_DEPTH && current && !sameFolder(current, stopAt); depth += 1) {
        current = parentFolder(current);
        if (current) {
            folders.push(current);
        }
    }
    return folders;
}

async function listOf(fs: InstructionFs, folder: string): Promise<readonly InstructionDirEntry[]> {
    try {
        return await fs.list(folder);
    } catch {
        return [];
    }
}

/** The nearest folder at or above `folder` that holds a `.git` entry (folder or file, as in a worktree), or null. */
export async function findRepoRoot(fs: InstructionFs, folder: string): Promise<string | null> {
    let current: string | null = trimFolder(folder);
    for (let depth = 0; depth <= MAX_PARENT_DEPTH && current; depth += 1) {
        if ((await listOf(fs, current)).some((entry) => entry.name === '.git')) {
            return current;
        }
        current = parentFolder(current);
    }
    return null;
}

/** The `/`-relative paths of the files under a rules folder with one of `extensions`, sorted. */
async function ruleFiles(fs: InstructionFs, folder: string, extensions: readonly string[]): Promise<string[]> {
    const found: string[] = [];
    const walk = async (relative: string, depth: number): Promise<void> => {
        if (depth > MAX_RULE_DEPTH || found.length >= MAX_RULE_FILES) {
            return;
        }
        const entries = [...await listOf(fs, relative ? joinPath(folder, relative) : folder)].sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const child = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.kind === 'directory') {
                await walk(child, depth + 1);
            } else if (extensions.some((extension) => entry.name.toLowerCase().endsWith(extension)) && found.length < MAX_RULE_FILES) {
                found.push(child);
            }
        }
    };
    await walk('', 0);
    return found;
}

/** Whether `relative` (with `/`) is listed in a folder: its parent folders are listed in turn. */
async function exists(fs: InstructionFs, folder: string, relative: string, cache: Map<string, readonly InstructionDirEntry[]>, kind: 'file' | 'directory' = 'file'): Promise<boolean> {
    const parts = relative.split('/');
    let current = folder;
    for (let index = 0; index < parts.length; index += 1) {
        let entries = cache.get(current);
        if (!entries) {
            entries = await listOf(fs, current);
            cache.set(current, entries);
        }
        const last = index === parts.length - 1;
        const entry = entries.find((candidate) => candidate.name === parts[index]);
        if (!entry || entry.kind !== (last ? kind : 'directory')) {
            return false;
        }
        current = joinPath(current, parts[index]);
    }
    return true;
}

export interface DiscoverOptions {
    /** The repository root; `undefined` looks for it (`findRepoRoot`), null reads the folder alone. */
    readonly repoRoot?: string | null;
    /** Warning threshold in estimated tokens (default `OVERSIZE_TOKENS`). */
    readonly threshold?: number;
}

/** The instruction files an agent working in `folder` loads, with their estimated size. */
interface Candidate {
    readonly path: string;
    readonly scope: 'folder' | 'parent';
    readonly readBy: readonly InstructionReader[];
}

/** The instruction files present in one folder (its rules folders too, for the agent's own folder). */
async function folderCandidates(fs: InstructionFs, folder: string, scope: Candidate['scope'], cache: Map<string, readonly InstructionDirEntry[]>): Promise<Candidate[]> {
    const found: Candidate[] = [];
    for (const kind of FOLDER_FILES) {
        if (await exists(fs, folder, kind.relative, cache)) {
            found.push({ path: joinPath(folder, kind.relative), scope, readBy: kind.readBy });
        }
    }
    const ruleFolders = scope === 'folder' ? RULE_FOLDERS : [];
    for (const rules of ruleFolders) {
        const rulesFolder = joinPath(folder, rules.relative);
        const relatives = await exists(fs, folder, rules.relative, cache, 'directory') ? await ruleFiles(fs, rulesFolder, rules.extensions) : [];
        found.push(...relatives.map((relative) => ({ path: joinPath(rulesFolder, relative), scope, readBy: rules.readBy })));
    }
    return found;
}

/** A candidate measured, or null when it cannot be read. */
async function measure(fs: InstructionFs, candidate: Candidate, base: string, threshold: number): Promise<InstructionFile | null> {
    let chars: number;
    try {
        chars = Math.max(0, await fs.size(candidate.path));
    } catch {
        return null;
    }
    const tokens = estimateTokens(chars);
    return {
        path: candidate.path,
        display: relativeTo(base, candidate.path) ?? candidate.path.replace(/\\/gu, '/'),
        scope: candidate.scope,
        readBy: candidate.readBy,
        chars,
        tokens,
        oversize: tokens > threshold,
    };
}

/** The instruction files an agent working in `folder` loads, with their estimated size. */
export async function discoverInstructionFiles(fs: InstructionFs, folder: string, options: DiscoverOptions = {}): Promise<InstructionFilesReport> {
    const threshold = options.threshold && options.threshold > 0 ? options.threshold : OVERSIZE_TOKENS;
    const start = trimFolder(folder);
    const repoRoot = options.repoRoot === undefined ? await findRepoRoot(fs, start) : options.repoRoot;
    const base = repoRoot && relativeTo(repoRoot, start) !== null ? repoRoot : start;
    const cache = new Map<string, readonly InstructionDirEntry[]>();
    const candidates: Candidate[] = [];
    for (const [index, current] of foldersUpTo(start, repoRoot).entries()) {
        candidates.push(...await folderCandidates(fs, current, index === 0 ? 'folder' : 'parent', cache));
    }
    const files: InstructionFile[] = [];
    for (const candidate of candidates) {
        const file = await measure(fs, candidate, base, threshold);
        if (file) {
            files.push(file);
        }
    }
    return { folder: start, repoRoot, threshold, files, totalTokens: files.reduce((sum, file) => sum + file.tokens, 0) };
}

/** "Claude Code", "Codex, Gemini CLI". */
export function readersText(readBy: readonly InstructionReader[]): string {
    return readBy.map((reader) => READER_NAMES[reader]).join(', ');
}

/** "about 1,200 tokens (estimate)": the English size line (the IDE has its own translated one). */
export function estimateText(tokens: number): string {
    return `about ${tokens.toLocaleString('en-US')} tokens (estimate: characters / ${CHARS_PER_TOKEN})`;
}

/** The English reason an oversize file is flagged (the IDE has its own translated one). */
export function oversizeReason(threshold: number): string {
    return `Over ${threshold.toLocaleString('en-US')} estimated tokens: the agent loads it into every chat. Keep the rules short and move details to files the agent reads on demand.`;
}
