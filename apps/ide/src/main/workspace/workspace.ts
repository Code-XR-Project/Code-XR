import fs from 'node:fs/promises';
import path from 'node:path';
import { slashPathInside } from '@codexr/core/common/containment';
import { MODIFIED_ON_DISK, type DirEntry, type SearchMatch, type SearchQuery, type FileContent, type SaveAsResult, type SaveResult, type WorkspaceInfo } from '../../shared/api.ts';
import { EXCLUDED_NAMES, isIgnored, parseGitignore, type IgnoreRule } from './ignoreRules.ts';
import { childPath, isInside, parseWorkspacePath, resolveInWorkspace, validateEntryName } from './workspacePath.ts';
import { listWorkspaceFiles, type FileIndex } from './fileIndex.ts';
import { searchWorkspace, type SearchStats } from './textSearch.ts';
import { writeFileAtomic } from './atomicWrite.ts';
import { decodeText, encodeTextLike } from './textEncoding.ts';
import type { CompiledQuery } from '../../shared/searchText.ts';

/** Files above this are not sent to the editor (Monaco slows down well before). */
export const MAX_EDITOR_FILE_BYTES = 5 * 1024 * 1024;
/** A NUL byte in the first chunk marks a file as binary, as git does. */
const BINARY_SNIFF_BYTES = 8000;

/**
 * The explorer's natural order (#14): digit runs by value, case and accents
 * ignored, in the default locale. The Tauri build's Rust core sorts with the
 * same options (src-tauri/src/collation.rs); test/rustParity.test.ts keeps them equal.
 */
export const NATURAL_SORT_OPTIONS: Intl.CollatorOptions = { numeric: true, sensitivity: 'base' };
const collator = new Intl.Collator(undefined, NATURAL_SORT_OPTIONS);

/**
 * One open project folder (#14). Every path it takes comes from the renderer
 * and is workspace-relative; every file it touches is checked, by real path,
 * to be inside the folder, so neither `..` nor a symlink can lead out.
 */
export class Workspace {
    readonly root: string;
    private readonly realRoot: string;
    private readonly rules: readonly IgnoreRule[];

    private constructor(root: string, realRoot: string, rules: readonly IgnoreRule[]) {
        this.root = root;
        this.realRoot = realRoot;
        this.rules = rules;
    }

    static async open(folder: string): Promise<Workspace> {
        const root = path.resolve(folder);
        const stat = await fs.stat(root);
        if (!stat.isDirectory()) {
            throw new Error(`Not a folder: ${root}`);
        }
        const realRoot = await fs.realpath(root);
        const gitignore = await fs.readFile(path.join(root, '.gitignore'), 'utf8').catch(() => '');
        return new Workspace(root, realRoot, parseGitignore(gitignore));
    }

    get info(): WorkspaceInfo {
        return { root: this.root, name: path.basename(this.root) || this.root };
    }

    async listDirectory(relativePath: unknown): Promise<DirEntry[]> {
        const parent = parseWorkspacePath(relativePath).join('/');
        const absolute = await this.realPathInside(relativePath);
        const dirents = await fs.readdir(absolute, { withFileTypes: true });
        const entries: DirEntry[] = [];
        for (const dirent of dirents) {
            if (EXCLUDED_NAMES.has(dirent.name)) {
                continue;
            }
            const kind = await this.kindOf(absolute, dirent);
            if (!kind) {
                continue;
            }
            const entryPath = childPath(parent, dirent.name);
            entries.push({ name: dirent.name, path: entryPath, kind, ignored: isIgnored(entryPath, kind === 'directory', this.rules) });
        }
        return entries.sort((a, b) => (a.kind === b.kind ? collator.compare(a.name, b.name) : a.kind === 'directory' ? -1 : 1));
    }

    /**
     * #167: an entry's path for the clipboard, absolute or relative to the
     * folder, with the OS's separators. The path is parsed like any other
     * (no `..`, no absolute path), so nothing outside the folder is named.
     */
    displayPath(relativePath: unknown, kind: unknown): string {
        if (kind !== 'absolute' && kind !== 'relative') {
            throw new Error('Unknown path kind.');
        }
        const segments = parseWorkspacePath(relativePath);
        return kind === 'absolute' ? path.join(this.root, ...segments) : segments.join(path.sep);
    }

    /**
     * #176: the absolute path of a file of the folder, for "Run Current File".
     * The real path, so a symlink cannot point the interpreter outside.
     */
    async runnableFile(relativePath: unknown): Promise<string> {
        const real = await this.realPathInside(relativePath);
        if (!(await fs.stat(real)).isFile()) {
            throw new Error('Not a file.');
        }
        return real;
    }

    /** #164: every file for quick open, from the real root so a symlinked root lists like the explorer. */
    listFiles(): Promise<FileIndex> {
        return listWorkspaceFiles(this.realRoot, this.rules);
    }

    /** #165: searches every file quick open lists (an agent's search tool; the Search view asks the Rust core). */
    search(query: SearchQuery, compiled: CompiledQuery, onFile: (path: string, matches: SearchMatch[], total: number) => void, signal: AbortSignal): Promise<SearchStats> {
        return searchWorkspace(this.realRoot, this.rules, query, compiled, onFile, signal);
    }

    async readFile(relativePath: unknown): Promise<FileContent> {
        const entryPath = parseWorkspacePath(relativePath).join('/');
        const absolute = await this.realPathInside(relativePath);
        const stat = await fs.stat(absolute);
        if (!stat.isFile()) {
            throw new Error(`Not a file: ${entryPath}`);
        }
        if (stat.size > MAX_EDITOR_FILE_BYTES) {
            return { kind: 'too-large', path: entryPath, size: stat.size };
        }
        const bytes = await fs.readFile(absolute);
        if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
            return { kind: 'binary', path: entryPath, size: stat.size };
        }
        return { kind: 'text', path: entryPath, text: decodeText(bytes), mtimeMs: stat.mtimeMs };
    }

    /**
     * Overwrites an existing file with `text` (UTF-8). Refuses a folder, a text
     * over the editor limit, and, when `expectedMtimeMs` is given, a file whose
     * modification time moved since it was read (`MODIFIED_ON_DISK`). Creating
     * files is a separate, explicit operation.
     */
    async writeFile(relativePath: unknown, text: unknown, expectedMtimeMs?: unknown): Promise<SaveResult> {
        if (typeof text !== 'string') {
            throw new Error('File content must be a string.');
        }
        if (Buffer.byteLength(text, 'utf8') > MAX_EDITOR_FILE_BYTES) {
            throw new Error('File is too large to save from the editor.');
        }
        if (expectedMtimeMs !== undefined && typeof expectedMtimeMs !== 'number') {
            throw new Error('expectedMtimeMs must be a number.');
        }
        const absolute = await this.realPathInside(relativePath);
        const before = await fs.stat(absolute);
        if (!before.isFile()) {
            throw new Error(`Not a file: ${parseWorkspacePath(relativePath).join('/')}`);
        }
        if (expectedMtimeMs !== undefined && before.mtimeMs !== expectedMtimeMs) {
            throw new Error(MODIFIED_ON_DISK);
        }
        // #507: a temporary file renamed over it, so a full disk or a crash never leaves it truncated.
        await writeFileAtomic(absolute, encodeTextLike(text, await fs.readFile(absolute)));
        return { mtimeMs: (await fs.stat(absolute)).mtimeMs };
    }

    /**
     * CI10 (#402): Save As. Writes `text` to `absolute`, the path the save
     * dialog returned, which must be inside the folder (its parent folder
     * really inside, by real path, as for any write): the file is created if
     * it is new, else overwritten (the dialog already asked). Returns its
     * workspace path.
     */
    async saveAs(absolute: unknown, text: unknown): Promise<SaveAsResult> {
        if (typeof absolute !== 'string' || !path.isAbsolute(absolute)) {
            throw new Error('Save As needs an absolute path.');
        }
        if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_EDITOR_FILE_BYTES) {
            throw new Error('File is too large to save from the editor.');
        }
        const relative = this.workspacePathOf(absolute);
        if (relative === null) {
            throw new Error(`Save As saves inside the open folder only (${this.root}).`);
        }
        const segments = parseWorkspacePath(relative);
        const name = segments.at(-1);
        if (name === undefined) {
            throw new Error('Save As needs a file name.');
        }
        const parent = segments.slice(0, -1).join('/');
        const folder = await this.folderInside(parent);
        const exists = await fs.lstat(path.join(folder, name)).then(() => true, () => false);
        if (!exists) {
            await this.createEntry(parent, name, 'file');
        }
        const result = await this.writeFile(relative, text);
        return { path: segments.join('/'), mtimeMs: result.mtimeMs };
    }

    /** The workspace path of an absolute path under the folder (as opened, or its real path); null outside. */
    private workspacePathOf(absolute: string): string | null {
        for (const base of [this.root, this.realRoot]) {
            const relative = slashPathInside(base, path.resolve(absolute));
            if (relative) {
                return relative;
            }
        }
        return null;
    }

    /** Writes `text` to `file` (`<folder>/<name>`) unless it is there already; returns its workspace path. */
    async ensureFile(file: string, text: string): Promise<string> {
        const existing = await this.readFile(file).then(() => true, () => false);
        if (!existing) {
            const [dir = '', name = ''] = file.split('/');
            await this.createEntry('', dir, 'directory').catch(() => undefined);
            await this.createEntry(dir, name, 'file').catch(() => undefined);
            await this.writeFile(file, text);
        }
        return file;
    }

    /**
     * Creates an empty file or a folder named `name` in the folder `parent`
     * and returns its workspace path. Never overwrites: an existing entry of
     * that name (in any case, on a case-insensitive disk) is refused.
     */
    async createEntry(parent: unknown, name: unknown, kind: unknown): Promise<string> {
        if (kind !== 'file' && kind !== 'directory') {
            throw new Error('kind must be "file" or "directory".');
        }
        const entryName = this.checkCreatableName(name);
        const folder = await this.realPathInside(parent);
        if (!(await fs.stat(folder)).isDirectory()) {
            throw new Error(`Not a folder: ${String(parent)}`);
        }
        const target = path.join(folder, entryName);
        if (kind === 'directory') {
            await fs.mkdir(target).catch((error: NodeJS.ErrnoException) => { throw existsError(error, entryName); });
        } else {
            await fs.writeFile(target, '', { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => { throw existsError(error, entryName); });
        }
        return childPath(parseWorkspacePath(parent).join('/'), entryName);
    }

    /** The real path of a workspace folder; refused when it is not a folder. */
    private async folderInside(relativePath: unknown): Promise<string> {
        const folder = await this.realPathInside(relativePath);
        if (!(await fs.stat(folder)).isDirectory()) {
            throw new Error(`Not a folder: ${String(relativePath)}`);
        }
        return folder;
    }

    private checkCreatableName(name: unknown): string {
        const valid = validateEntryName(name);
        if (EXCLUDED_NAMES.has(valid)) {
            throw new Error(`${valid} is hidden by the explorer; create it outside the IDE.`);
        }
        return valid;
    }

    /** The real path of a workspace path; throws if it (or a symlink on the way) leads outside. */
    private async realPathInside(relativePath: unknown): Promise<string> {
        const real = await fs.realpath(resolveInWorkspace(this.root, relativePath));
        if (!isInside(this.realRoot, real)) {
            throw new Error(`Path leaves the workspace: ${String(relativePath)}`);
        }
        return real;
    }

    /** File or folder; a symlink counts as its target only when the target stays inside. Anything else is skipped. */
    private async kindOf(folder: string, dirent: { name: string; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): Promise<DirEntry['kind'] | null> {
        if (dirent.isDirectory()) {
            return 'directory';
        }
        if (dirent.isFile()) {
            return 'file';
        }
        if (!dirent.isSymbolicLink()) {
            return null;
        }
        try {
            const target = await fs.realpath(path.join(folder, dirent.name));
            if (!isInside(this.realRoot, target)) {
                return null;
            }
            const stat = await fs.stat(target);
            return stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null;
        } catch {
            return null;
        }
    }
}

function existsError(error: NodeJS.ErrnoException, name: string): Error {
    return error.code === 'EEXIST' ? new Error(`${name} already exists.`) : error;
}
