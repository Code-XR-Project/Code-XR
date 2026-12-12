/**
 * The Git story of ONE file (#995, epic #994 "Talk to the buildings"): one
 * `git log --follow --numstat` over the file, newest commit first, bounded
 * in commits and time. Parsing reuses the forecast miner's log parser and
 * its bug-fix heuristic (`isFixCommit`, an SZZ-style subject match), so a
 * building and the Code Forecast call the same commits "fixes".
 *
 * Pure apart from `readFileHistory`, which runs Git through an injectable
 * runner (the forecast's `ForecastGit` shape). vscode-free: shared by the
 * VS Code extension and the Code-XR IDE (`@codexr/core/agent-context/building-talk/*`).
 */
import { streamGitLines } from '../../history/gitLineStream';
import { ForecastLogParser, isFixCommit } from '../../forecast/forecastGitLog';
import type { ForecastCommit } from '../../forecast/forecastModels';

/** Newest commits read for one file; a file's story rarely needs more. */
export const FILE_HISTORY_MAX_COMMITS = 400;
export const FILE_HISTORY_TIMEOUT_MS = 10_000;
/** "Recently" in the answers: the last 90 days. */
export const RECENT_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface FileHistoryCommit {
    readonly hash: string;
    /** Author time, ms. */
    readonly time: number;
    readonly author: string;
    readonly email: string;
    readonly subject: string;
    readonly added: number;
    readonly deleted: number;
    readonly fix: boolean;
    /** The path the file had in this commit, when it differs from today's. */
    readonly path?: string;
}

export interface FileHistoryAuthor {
    readonly name: string;
    readonly email: string;
    readonly commits: number;
    readonly added: number;
    readonly deleted: number;
    readonly fixes: number;
    readonly first: number;
    readonly last: number;
}

export type FileHistoryStatus = 'ok' | 'no-git' | 'untracked' | 'failed';

export interface FileHistory {
    readonly status: FileHistoryStatus;
    /** Why there is no history (status other than ok). */
    readonly detail?: string;
    /** Newest first, at most FILE_HISTORY_MAX_COMMITS. */
    readonly commits: readonly FileHistoryCommit[];
    /** True when the log was cut at FILE_HISTORY_MAX_COMMITS: older history exists. */
    readonly truncated: boolean;
    /** The oldest commit read (the creation, unless truncated). */
    readonly created: FileHistoryCommit | null;
    readonly lastChange: FileHistoryCommit | null;
    /** Most commits first. */
    readonly authors: readonly FileHistoryAuthor[];
    /** Bug-fix commits, newest first. */
    readonly fixes: readonly FileHistoryCommit[];
    /** Earlier paths of the file (renames followed), oldest last. */
    readonly previousPaths: readonly string[];
    readonly recent: { readonly days: number; readonly commits: number; readonly added: number; readonly deleted: number; readonly fixes: number };
    /** The commit that changed the most lines. */
    readonly biggest: FileHistoryCommit | null;
}

/** `git log` over one file, renames followed, newest first. `relative` is relative to the folder Git runs in. */
export function fileHistoryArgs(relative: string, maxCommits = FILE_HISTORY_MAX_COMMITS): string[] {
    return [
        '-c', 'core.quotePath=false',
        'log', '--follow', '--no-merges', '--numstat', '-M',
        `--max-count=${Math.max(1, Math.floor(maxCommits))}`,
        // Same record layout as the forecast miner (forecastGitLog.ts), so its parser reads it.
        '--format=\x1e%H\x1f%at\x1f%ae\x1f%s\x1f%an',
        '--', relative,
    ];
}

export function emptyFileHistory(status: FileHistoryStatus, detail?: string): FileHistory {
    return {
        status, detail, commits: [], truncated: false, created: null, lastChange: null, authors: [], fixes: [], previousPaths: [],
        recent: { days: RECENT_DAYS, commits: 0, added: 0, deleted: 0, fixes: 0 }, biggest: null,
    };
}

function toCommit(raw: ForecastCommit, relative: string): FileHistoryCommit {
    // With --follow and a single pathspec, numstat lists only this file (under its name at that commit).
    const change = raw.files[0];
    const atPath = change?.path && change.path !== relative ? change.path : undefined;
    return {
        hash: raw.hash,
        time: raw.time * 1000,
        author: raw.name || raw.author,
        email: raw.author,
        subject: raw.subject.trim(),
        added: change?.added ?? 0,
        deleted: change?.deleted ?? 0,
        fix: isFixCommit(raw.subject),
        ...(atPath ? { path: atPath } : {}),
    };
}

function authorsOf(commits: readonly FileHistoryCommit[]): FileHistoryAuthor[] {
    const byEmail = new Map<string, { name: string; email: string; commits: number; added: number; deleted: number; fixes: number; first: number; last: number }>();
    for (const commit of commits) {
        const key = commit.email || commit.author.toLowerCase();
        const entry = byEmail.get(key) ?? { name: commit.author, email: commit.email, commits: 0, added: 0, deleted: 0, fixes: 0, first: commit.time, last: commit.time };
        entry.commits += 1;
        entry.added += commit.added;
        entry.deleted += commit.deleted;
        entry.fixes += commit.fix ? 1 : 0;
        entry.first = Math.min(entry.first, commit.time);
        if (commit.time >= entry.last) {
            entry.last = commit.time;
            // The newest spelling of the name wins.
            entry.name = commit.author || entry.name;
        }
        byEmail.set(key, entry);
    }
    return [...byEmail.values()].sort((a, b) => b.commits - a.commits || (b.added + b.deleted) - (a.added + a.deleted) || a.name.localeCompare(b.name));
}

/** The story of one file from its parsed log (any order). `now` decides what "recent" means. */
export function summarizeFileHistory(raw: readonly ForecastCommit[], relative: string, now: number, maxCommits = FILE_HISTORY_MAX_COMMITS): FileHistory {
    const commits = raw.map((commit) => toCommit(commit, relative)).sort((a, b) => b.time - a.time);
    if (commits.length === 0) {
        return emptyFileHistory('untracked', 'Git has no commit of this file yet (new or ignored).');
    }
    const since = now - RECENT_DAYS * DAY_MS;
    const recentCommits = commits.filter((commit) => commit.time >= since);
    const previousPaths: string[] = [];
    for (const commit of commits) {
        if (commit.path && !previousPaths.includes(commit.path)) {
            previousPaths.push(commit.path);
        }
    }
    return {
        status: 'ok',
        commits,
        truncated: commits.length >= maxCommits,
        created: commits[commits.length - 1],
        lastChange: commits[0],
        authors: authorsOf(commits),
        fixes: commits.filter((commit) => commit.fix),
        previousPaths,
        recent: {
            days: RECENT_DAYS,
            commits: recentCommits.length,
            added: recentCommits.reduce((sum, commit) => sum + commit.added, 0),
            deleted: recentCommits.reduce((sum, commit) => sum + commit.deleted, 0),
            fixes: recentCommits.filter((commit) => commit.fix).length,
        },
        biggest: commits.reduce<FileHistoryCommit | null>((best, commit) => (!best || commit.added + commit.deleted > best.added + best.deleted ? commit : best), null),
    };
}

/** Runs Git and hands stdout line by line (the forecast's `ForecastGit` shape). */
export interface FileHistoryGit {
    lines(cwd: string, args: string[], onLine: (line: string) => void, signal?: AbortSignal): Promise<void>;
}

export const SYSTEM_FILE_HISTORY_GIT: FileHistoryGit = {
    lines: (cwd, args, onLine, signal) => streamGitLines(cwd, args, onLine, {
        timeoutMs: FILE_HISTORY_TIMEOUT_MS,
        signal,
        describeFailure: (error) => (error instanceof Error ? error : new Error(String(error))),
    }),
};

export interface ReadFileHistoryOptions {
    readonly git?: FileHistoryGit;
    readonly now?: number;
    readonly signal?: AbortSignal;
    readonly maxCommits?: number;
}

/**
 * The story of `relative` (relative to `folder`, the analysed folder). Never
 * throws: a folder outside Git, a missing Git or a timeout come back as a
 * status with the reason, and the building says it has no history.
 */
export async function readFileHistory(folder: string, relative: string, options: ReadFileHistoryOptions = {}): Promise<FileHistory> {
    const parser = new ForecastLogParser();
    const max = options.maxCommits ?? FILE_HISTORY_MAX_COMMITS;
    try {
        await (options.git ?? SYSTEM_FILE_HISTORY_GIT).lines(folder, fileHistoryArgs(relative, max), (line) => parser.push(line), options.signal);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/not a git repository/i.test(message)) {
            return emptyFileHistory('no-git', 'This folder is not inside a Git repository.');
        }
        if ((error as { code?: string }).code === 'ENOENT') {
            return emptyFileHistory('no-git', 'Git is not installed or not on PATH.');
        }
        return emptyFileHistory('failed', `Git could not read the history: ${message.slice(0, 200)}`);
    }
    return summarizeFileHistory(parser.finish(), relative, options.now ?? Date.now(), max);
}
