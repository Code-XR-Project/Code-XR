import { promises as fs } from 'fs';
import * as path from 'path';
import type { WorktreeInfo } from './worktreeTypes';

const SIDECAR_VERSION = 1;

/**
 * The file-system side of the agent worktrees (#277, shared core since #999):
 * whether a folder is a worktree, path comparisons that hold across
 * spellings, and the JSON sidecar next to each worktree that keeps its
 * base commit, label and sub-folder across restarts.
 */

/** A worktree folder: it exists and has the `.git` file `worktree add` writes. */
export async function isWorktreeFolder(worktreePath: string): Promise<boolean> {
    return exists(path.join(worktreePath, '.git'));
}

export async function exists(target: string): Promise<boolean> {
    return fs.access(target).then(() => true, () => false);
}

export function isInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** A path in a form two spellings of one folder compare equal in (real path, case-folded where the file system is). */
export async function comparablePath(target: string): Promise<string> {
    const resolved = await fs.realpath(path.resolve(target)).catch(() => path.resolve(target));
    return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

export function sidecarPath(worktreePath: string): string {
    return `${path.resolve(worktreePath)}.json`;
}

export async function writeSidecar(info: WorktreeInfo): Promise<void> {
    const target = sidecarPath(info.path);
    const temporary = `${target}.tmp`;
    const { sessionId, label, path: worktreePath, cwd, branch, baseCommit, createdAt } = info;
    await fs.writeFile(temporary, JSON.stringify({ version: SIDECAR_VERSION, sessionId, label, path: worktreePath, cwd, branch, baseCommit, createdAt }, null, 2));
    await fs.rename(temporary, target);
}

export async function readSidecar(worktreePath: string, branch: string): Promise<Omit<WorktreeInfo, 'repoRoot'> | null> {
    try {
        const raw = JSON.parse(await fs.readFile(sidecarPath(worktreePath), 'utf8')) as Record<string, unknown>;
        const { sessionId, label, cwd, baseCommit, createdAt } = raw;
        if (raw['version'] !== SIDECAR_VERSION || raw['branch'] !== branch || typeof sessionId !== 'string' || typeof label !== 'string'
            || typeof cwd !== 'string' || typeof baseCommit !== 'string' || typeof createdAt !== 'number') {
            return null;
        }
        return { sessionId, label, path: worktreePath, cwd, branch, baseCommit, createdAt };
    } catch {
        return null;
    }
}
