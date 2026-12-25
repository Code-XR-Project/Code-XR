/**
 * Which Claude Code sessions are running right now, from Claude Code's own
 * process registry: while a `claude` process runs it keeps
 * `<config dir>/sessions/<pid>.json` (`{ pid, sessionId, cwd, status, ... }`)
 * and removes it when the session ends (`/exit`, Ctrl+C, the end of a
 * `claude -p` run). Checked against Claude Code 2.1.x on Linux; the record is
 * written for interactive and print sessions alike, and a resumed session
 * keeps its id.
 *
 * A record whose process is gone (a crash, a killed terminal) is stale: the
 * pid is checked with `process.kill(pid, 0)`, which works on every platform.
 *
 * Plain Node, no vscode: the extension and the IDE read the same registry.
 * Without a registry (an older Claude Code that does not keep one) the answer
 * is "unknown" and callers fall back to how recently the transcript was written.
 */
import * as fs from 'fs';
import * as path from 'path';

/** How long one read of the registry is reused (the pickers ask once per row). */
const CACHE_MS = 1000;

interface RegistrySnapshot {
    readAt: number;
    /** False when the folder does not exist: this Claude Code keeps no registry. */
    present: boolean;
    /** Session ids of running processes. */
    running: Set<string>;
}

const cache = new Map<string, RegistrySnapshot>();

/** True while a process with this pid exists (EPERM means it exists but is someone else's). */
export function isProcessAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) { return false; }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException)?.code === 'EPERM';
    }
}

function readRegistry(configDir: string, isAlive: (pid: number) => boolean): RegistrySnapshot {
    const dir = path.join(configDir, 'sessions');
    let names: string[];
    try {
        names = fs.readdirSync(dir).filter((name) => /^\d+\.json$/.test(name));
    } catch {
        return { readAt: Date.now(), present: false, running: new Set() };
    }
    const running = new Set<string>();
    for (const name of names) {
        try {
            const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as { pid?: unknown; sessionId?: unknown };
            const pid = typeof record.pid === 'number' ? record.pid : Number.parseInt(name, 10);
            if (typeof record.sessionId === 'string' && record.sessionId && isAlive(pid)) { running.add(record.sessionId); }
        } catch {
            // Half-written or unreadable: the next read sees it whole.
        }
    }
    return { readAt: Date.now(), present: true, running };
}

/** A running `claude`, as its own record says. */
export interface ClaudeCodeProcess {
    readonly pid: number;
    readonly sessionId: string;
    readonly cwd: string;
    /** `idle` waits for a prompt, `busy` is in a turn, `waiting` has a question open; null in a Claude Code that does not say. */
    readonly status: string | null;
}

/** The sessions a person drives by hand (not `claude -p`), read now: what one is doing changes from one second to the next. */
export function interactiveClaudeCodeProcesses(configDir: string, isAlive: (pid: number) => boolean = isProcessAlive): ClaudeCodeProcess[] {
    const dir = path.join(configDir, 'sessions');
    let names: string[];
    try {
        names = fs.readdirSync(dir).filter((name) => /^\d+\.json$/.test(name));
    } catch {
        return [];
    }
    return names.flatMap((name) => {
        try {
            const { pid, sessionId, cwd, status, kind } = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Record<string, unknown>;
            return kind === 'interactive' && typeof pid === 'number' && typeof sessionId === 'string' && typeof cwd === 'string' && isAlive(pid)
                ? [{ pid, sessionId, cwd, status: typeof status === 'string' ? status : null }] : [];
        } catch {
            // Half-written: the next read sees it whole.
            return [];
        }
    });
}

export interface RegistryOptions {
    /** Tests replace the pid check. */
    isAlive?: (pid: number) => boolean;
    /** Skip the short cache (tests). */
    fresh?: boolean;
}

/**
 * Is the Claude Code session with this id running? `true` / `false` when
 * the registry says so, `null` when there is no registry to ask.
 */
export function claudeCodeSessionRunning(configDir: string, sessionId: string, options: RegistryOptions = {}): boolean | null {
    const key = path.resolve(configDir);
    let snapshot = options.fresh || options.isAlive ? undefined : cache.get(key);
    if (!snapshot || Date.now() - snapshot.readAt > CACHE_MS) {
        snapshot = readRegistry(key, options.isAlive ?? isProcessAlive);
        if (!options.isAlive) { cache.set(key, snapshot); }
    }
    if (!snapshot.present) { return null; }
    return snapshot.running.has(sessionId);
}
