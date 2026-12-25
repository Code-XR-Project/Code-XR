import * as fs from 'fs';
import * as path from 'path';
import {
    buildBranchReport, countLines, DEFAULT_MAX_MEASURED_FILES, defaultBaseBranch, isSafeRefName, looksBinary, mergeChangedFiles,
    parseBranches, parseNameStatus, parseNumstat, parseUntracked, selectMeasured,
    type BranchChangedFile, type BranchCompareBase, type BranchCompareMode, type BranchMetricsReport,
} from './branchMetricsDelta';
import { measureFileVersions, type FileSetMetricsRunner } from './fileVersionMeasure';
import type { FileVersions } from './fileVersionMetrics';

/**
 * #946 (M6): compares the working tree of a folder against a base, with git
 * and the backend: the last commit, or the merge base of HEAD and a branch.
 * Old contents come from `git show <commit>:./<path>`, new ones from the
 * disk; only the changed source files are measured (up to a limit), both
 * versions in one backend run from a temporary folder that is removed
 * afterwards (fileVersionMeasure.ts). Shared by the Code-XR IDE and the VS
 * Code extension; each host passes its own git and backend runners.
 */

/** Runs git in the compared folder and resolves with its standard output; rejects when git fails. */
export type GitTextRunner = (args: readonly string[]) => Promise<string>;

export interface CompareBases {
    /** Local branches first, then remote ones, in git's order. */
    readonly branches: readonly string[];
    /** The checked-out branch; null when HEAD is detached. */
    readonly current: string | null;
    /** The branch proposed by default (the repository's default branch); null when none fits. */
    readonly defaultBase: string | null;
}

export interface BranchCompareRequest {
    readonly mode: BranchCompareMode;
    /** The branch to compare against (`branch` mode). */
    readonly ref?: string | null;
}

export interface BranchCompareDeps {
    readonly git: GitTextRunner;
    readonly run: FileSetMetricsRunner;
    /** The compared folder (git's working directory), to read the files as they are now. */
    readonly root: string;
    /**
     * Whether the analyser reads this path (by its extension): the hosts pass
     * core/analysis/languages' `isSupportedExtension`. Only these files count
     * towards `maxFiles`; the backend still decides what it measures.
     */
    readonly isSource: (relativePath: string) => boolean;
    /** At most this many changed source files are measured (default DEFAULT_MAX_MEASURED_FILES). */
    readonly maxFiles?: number;
    readonly tempRoot?: string;
    readonly signal?: AbortSignal;
}

/** Files bigger than this are compared by their line counts only. */
export const MAX_MEASURED_BYTES = 1024 * 1024;

async function optional(run: () => Promise<string>): Promise<string | null> {
    try {
        return (await run()).trim() || null;
    } catch {
        return null;
    }
}

/** The branches a comparison can use, the current one and the default base. */
export async function listCompareBases(git: GitTextRunner): Promise<CompareBases> {
    const [refs, current, remoteHead] = await Promise.all([
        git(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']),
        optional(() => git(['symbolic-ref', '--quiet', '--short', 'HEAD'])),
        optional(() => git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])),
    ]);
    const branches = parseBranches(refs);
    return { branches, current, defaultBase: defaultBaseBranch(branches, remoteHead, current) };
}

/** A full commit hash, as `resolveCompareBase` returns them (the only revision a diff request may name). */
export function isCommitHash(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);
}

/** The commit to compare against: HEAD, or the merge base of HEAD and `ref`. */
export async function resolveCompareBase(git: GitTextRunner, request: BranchCompareRequest): Promise<BranchCompareBase> {
    const head = (await optional(() => git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])));
    if (!head) {
        throw new Error('This folder has no commit yet: there is nothing to compare against.');
    }
    if (request.mode === 'commit') {
        return { mode: 'commit', ref: 'HEAD', commit: head };
    }
    const ref = request.ref?.trim() ?? '';
    if (!isSafeRefName(ref)) {
        throw new Error(`"${ref}" is not a branch name.`);
    }
    const target = await optional(() => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]));
    if (!target) {
        throw new Error(`The branch ${ref} was not found.`);
    }
    const mergeBase = await optional(() => git(['merge-base', target, head]));
    if (!mergeBase) {
        throw new Error(`The current branch and ${ref} have no common history.`);
    }
    return { mode: 'branch', ref, commit: mergeBase };
}

/** The text of a file now, or null when it is missing, too big or unreadable. */
async function readNow(root: string, relative: string): Promise<string | null> {
    const file = path.join(root, ...relative.split('/'));
    try {
        const stat = await fs.promises.stat(file);
        return stat.isFile() && stat.size <= MAX_MEASURED_BYTES ? await fs.promises.readFile(file, 'utf8') : null;
    } catch {
        return null;
    }
}

/** One file as it was at `commit` (`git show <commit>:./<path>`); null when it did not exist there. */
export async function readBaseVersion(git: GitTextRunner, commit: string, relative: string): Promise<string | null> {
    if (!isCommitHash(commit)) {
        throw new Error('Not a commit to compare against.');
    }
    return textAtRevision(git, commit, relative);
}

/** The text of a file at any revision of a trusted caller; null when it is not there. */
export async function textAtRevision(git: GitTextRunner, revision: string, relative: string): Promise<string | null> {
    try {
        return await git(['show', `${revision}:./${relative.replace(/\\/g, '/')}`]);
    } catch {
        return null;
    }
}

/** Every file changed in the working tree since `commit` (tracked and untracked), with its line counts. */
export async function listChangedFiles(git: GitTextRunner, root: string, commit: string): Promise<BranchChangedFile[]> {
    const [nameStatus, numstat, untracked] = await Promise.all([
        git(['diff', '-z', '--name-status', '-M', '--relative', commit, '--']),
        git(['diff', '-z', '--numstat', '-M', '--relative', commit, '--']),
        git(['ls-files', '-z', '--others', '--exclude-standard']),
    ]);
    const extra = await mapLimited(parseUntracked(untracked), 8, async (relative) => {
        const text = await readNow(root, relative);
        return { path: relative, lines: text === null ? 0 : countLines(text), binary: text !== null && looksBinary(text) };
    });
    return mergeChangedFiles(parseNameStatus(nameStatus), parseNumstat(numstat), extra);
}

/** `map` with at most `limit` calls running at once (one git process each). */
async function mapLimited<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array<R>(items.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const index = next++;
            results[index] = await map(items[index] as T);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

/** Whether a path's extension is one `isSupportedExtension` accepts (".ts" of "src/a.ts"; none for "Makefile"). */
export function sourcePathCheck(isSupportedExtension: (extension: string) => boolean): (relativePath: string) => boolean {
    return (relativePath) => {
        const dot = relativePath.lastIndexOf('.');
        return dot > relativePath.lastIndexOf('/') && isSupportedExtension(relativePath.slice(dot));
    };
}

/**
 * Both versions of a changed file. When a version that exists cannot be read
 * or is over the size limit, both are left out: the file stays unmeasured
 * instead of looking added or deleted as a whole.
 */
async function readVersions(file: BranchChangedFile, commit: string, deps: BranchCompareDeps): Promise<FileVersions> {
    const versions = {
        path: file.path,
        oldPath: file.oldPath,
        before: file.status === 'added' ? null : await readBaseVersion(deps.git, commit, file.oldPath ?? file.path),
        after: file.status === 'deleted' ? null : await readNow(deps.root, file.path),
    };
    const lost = (file.status !== 'added' && (versions.before === null || versions.before.length > MAX_MEASURED_BYTES))
        || (file.status !== 'deleted' && versions.after === null);
    return lost ? { ...versions, before: null, after: null } : versions;
}

/**
 * The comparison: the changed files since the base, the first `maxFiles`
 * changed source files measured on both sides, and the totals.
 */
export async function compareBranchMetrics(request: BranchCompareRequest, deps: BranchCompareDeps): Promise<BranchMetricsReport> {
    const maxFiles = deps.maxFiles ?? DEFAULT_MAX_MEASURED_FILES;
    const base = await resolveCompareBase(deps.git, request);
    const files = await listChangedFiles(deps.git, deps.root, base.commit);
    const { measured, skipped } = selectMeasured(files, deps.isSource, maxFiles);
    const versions = await mapLimited(measured, 8, (file) => readVersions(file, base.commit, deps));
    const deltas = versions.length > 0 ? await measureFileVersions(versions, deps.run, { ...(deps.tempRoot ? { tempRoot: deps.tempRoot } : {}), ...(deps.signal ? { signal: deps.signal } : {}) }) : [];
    return buildBranchReport(base, files, deltas, skipped, maxFiles);
}
