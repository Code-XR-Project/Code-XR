import { promises as fs } from 'fs';
import * as path from 'path';
import { runWorktreeGit } from '../worktrees/worktreeGit';
import { FUTURES_SESSION_VERSION, type FuturesSession } from './futuresModels';
import { isFuturesId } from './futuresPlan';

/**
 * Where futures sessions live (#997): `<git common dir>/codexr/futures/<id>.json`.
 *
 * - Inside the git directory, so nothing appears in the project tree (no
 *   watcher, search or analysis sees it) and every worktree of the
 *   repository finds the same sessions.
 * - A file, so the IDE, the VS Code extension and the analysis server (the
 *   XR `futures` mode) read the same state without talking to each other.
 * - Written atomically (temporary file + rename); a session that does not
 *   parse is skipped, never thrown.
 */

export const FUTURES_STORE_SEGMENTS = ['codexr', 'futures'] as const;
/** Sessions kept per repository: older ones that are adopted or discarded are pruned. */
export const FUTURES_KEPT_SESSIONS = 20;
const MAX_SESSION_BYTES = 8 * 1024 * 1024;

/** The futures folder of the repository `projectRoot` belongs to; null outside a git work tree. */
export async function resolveFuturesDir(projectRoot: string): Promise<string | null> {
    try {
        const { stdout } = await runWorktreeGit(projectRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
        const common = stdout.trim();
        return common ? path.join(path.resolve(common), ...FUTURES_STORE_SEGMENTS) : null;
    } catch {
        return null;
    }
}

function sessionFile(dir: string, id: string): string {
    if (!isFuturesId(id)) {
        throw new Error(`"${id}" is not a futures session id.`);
    }
    return path.join(dir, `${id}.json`);
}

export async function saveFuturesSession(dir: string, session: FuturesSession): Promise<void> {
    const target = sessionFile(dir, session.id);
    await fs.mkdir(dir, { recursive: true });
    const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, target);
}

/** A stored session, checked loosely: the shape the readers rely on. */
export function parseFuturesSession(text: string): FuturesSession | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const record = raw as Record<string, unknown>;
    if (record['version'] !== FUTURES_SESSION_VERSION || !isFuturesId(record['id']) || typeof record['task'] !== 'string'
        || typeof record['baseCommit'] !== 'string' || !Array.isArray(record['futures'])) {
        return null;
    }
    return raw as FuturesSession;
}

export async function loadFuturesSession(dir: string, id: string): Promise<FuturesSession | null> {
    try {
        const file = sessionFile(dir, id);
        const stat = await fs.stat(file);
        if (stat.size > MAX_SESSION_BYTES) {
            return null;
        }
        return parseFuturesSession(await fs.readFile(file, 'utf8'));
    } catch {
        return null;
    }
}

/** Every readable session, newest first. */
export async function listFuturesSessions(dir: string): Promise<FuturesSession[]> {
    let names: string[];
    try {
        names = await fs.readdir(dir);
    } catch {
        return [];
    }
    const sessions: FuturesSession[] = [];
    for (const name of names) {
        const id = name.endsWith('.json') ? name.slice(0, -5) : '';
        if (isFuturesId(id)) {
            const session = await loadFuturesSession(dir, id);
            if (session) {
                sessions.push(session);
            }
        }
    }
    return sessions.sort((a, b) => b.createdAt - a.createdAt);
}

/** The newest session of the repository, or null. */
export async function latestFuturesSession(dir: string): Promise<FuturesSession | null> {
    return (await listFuturesSessions(dir))[0] ?? null;
}

/** Removes the oldest finished sessions beyond FUTURES_KEPT_SESSIONS; returns how many were removed. */
export async function pruneFuturesSessions(dir: string, keep: number = FUTURES_KEPT_SESSIONS): Promise<number> {
    const sessions = await listFuturesSessions(dir);
    let removed = 0;
    for (const session of sessions.slice(Math.max(0, keep))) {
        if (session.status === 'adopted' || session.status === 'discarded') {
            await fs.rm(sessionFile(dir, session.id), { force: true });
            removed += 1;
        }
    }
    return removed;
}
