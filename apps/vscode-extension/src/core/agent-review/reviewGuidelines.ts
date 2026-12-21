/**
 * #590 (D6): which REVIEW.md files apply to a set of changed files, as
 * Claude Code's code review reads them: for each changed file, the nearest
 * `REVIEW.md` walking up its folders to the workspace root (a root
 * `REVIEW.md` therefore applies to every file no nearer one covers).
 *
 * Paths are workspace-relative; `/` and `\` are both accepted and the result
 * always uses `/`. The name is matched exactly (`REVIEW.md`, not `review.md`).
 * The result is deduplicated and ordered nearest first (the deepest file
 * first), then by how many changed files it covers (most first), then by path.
 *
 * Pure and host-neutral: no `vscode`, no Node, no DOM. The Code-XR IDE feeds
 * it the review's changed files and the REVIEW.md files it found in their
 * folders; the VS Code extension feeds it the Git working tree changes and
 * `workspace.findFiles('**\/REVIEW.md')`.
 */

export const REVIEW_FILE_NAME = 'REVIEW.md';

export interface ReviewGuideline {
    /** Workspace-relative path of the REVIEW.md, with `/`. */
    readonly path: string;
    /** The folder it sits in ('' for the workspace root). */
    readonly folder: string;
    /** The changed files it applies to, with `/`, in input order. */
    readonly covers: readonly string[];
}

/** A REVIEW.md list, or a test "does this folder ('' = root) hold a REVIEW.md?". */
export type ExistingReviewFiles = readonly string[] | ((folder: string) => boolean);

/** A workspace-relative path with `/`, no leading `./` or `/`, no empty or `.` segments; null when it climbs out (`..`). */
export function normalizeWorkspacePath(path: string): string | null {
    const parts: string[] = [];
    for (const part of path.replace(/\\/gu, '/').split('/')) {
        if (part === '' || part === '.') {
            continue;
        }
        if (part === '..') {
            return null;
        }
        parts.push(part);
    }
    return parts.join('/');
}

/** The folders a file sits in, nearest first, ending with the root (''). */
export function ancestorFolders(file: string): string[] {
    const folders: string[] = [];
    let index = file.lastIndexOf('/');
    while (index > 0) {
        folders.push(file.slice(0, index));
        index = file.lastIndexOf('/', index - 1);
    }
    folders.push('');
    return folders;
}

function folderTest(existing: ExistingReviewFiles): (folder: string) => boolean {
    if (typeof existing === 'function') {
        return (folder) => {
            try {
                return existing(folder) === true;
            } catch {
                return false;
            }
        };
    }
    const folders = new Set<string>();
    for (const raw of Array.isArray(existing) ? existing : []) {
        const path = typeof raw === 'string' ? normalizeWorkspacePath(raw) : null;
        if (path === null) {
            continue;
        }
        const slash = path.lastIndexOf('/');
        if (path.slice(slash + 1) === REVIEW_FILE_NAME) {
            folders.add(slash < 0 ? '' : path.slice(0, slash));
        }
    }
    return (folder) => folders.has(folder);
}

const depth = (folder: string): number => (folder === '' ? 0 : folder.split('/').length);

/** The REVIEW.md files that apply to the changed files (see the rule at the top of this file). */
export function reviewGuidelinesFor(changedPaths: readonly string[], existingReviewFiles: ExistingReviewFiles): ReviewGuideline[] {
    const has = folderTest(existingReviewFiles);
    const cache = new Map<string, boolean>();
    const holds = (folder: string): boolean => {
        let value = cache.get(folder);
        if (value === undefined) {
            value = has(folder);
            cache.set(folder, value);
        }
        return value;
    };
    const byFolder = new Map<string, string[]>();
    const seen = new Set<string>();
    for (const raw of Array.isArray(changedPaths) ? changedPaths : []) {
        const file = typeof raw === 'string' ? normalizeWorkspacePath(raw) : null;
        if (!file || seen.has(file)) {
            continue;
        }
        seen.add(file);
        const folder = ancestorFolders(file).find(holds);
        if (folder === undefined) {
            continue;
        }
        const covers = byFolder.get(folder) ?? [];
        covers.push(file);
        byFolder.set(folder, covers);
    }
    return [...byFolder]
        .map(([folder, covers]) => ({ path: folder ? `${folder}/${REVIEW_FILE_NAME}` : REVIEW_FILE_NAME, folder, covers }))
        .sort((a, b) => depth(b.folder) - depth(a.folder) || b.covers.length - a.covers.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Every folder a REVIEW.md could sit in for these files (to probe a file system with): deduplicated, root last. */
export function reviewCandidateFolders(changedPaths: readonly string[]): string[] {
    const folders = new Set<string>();
    for (const raw of Array.isArray(changedPaths) ? changedPaths : []) {
        const file = typeof raw === 'string' ? normalizeWorkspacePath(raw) : null;
        if (file) {
            for (const folder of ancestorFolders(file)) {
                folders.add(folder);
            }
        }
    }
    return [...folders].sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0));
}
