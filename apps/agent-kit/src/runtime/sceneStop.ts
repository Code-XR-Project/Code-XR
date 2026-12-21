import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';

/**
 * Stopping a scene that ANOTHER `codexr` process serves (#1126, KX3): the
 * scene record (`scene.json` in the project storage) names the process; it is
 * asked to stop with SIGTERM, which runs its normal shutdown (servers closed,
 * scene record removed), and is only killed when it does not exit in time.
 *
 * Kept free of the core so the CLI's `codexr stop` and the unit tests load it
 * without starting anything.
 */

/**
 * Who started the process that serves a scene, so a Claude Code `SessionEnd`
 * hook stops only its own session's scene, never another chat's in the same
 * project.
 */
export interface SceneOwner {
    /** The agent session id, when known (the session `/code-xr` follows, or the environment's). */
    readonly sessionId: string | null;
    /** The serving process' parent, grandparent… (nearest first, a few levels). */
    readonly ancestors: readonly number[];
}

export interface SceneProcessRecord {
    readonly url: string;
    readonly pid: number;
    readonly owner?: SceneOwner;
}

export interface StopProcessResult {
    /** A live scene process was found and is gone now. */
    readonly stopped: boolean;
    readonly url: string | null;
    readonly pid: number | null;
    /** It ignored SIGTERM and had to be killed. */
    readonly forced: boolean;
}

export interface ProcessOps {
    alive(pid: number): boolean;
    signal(pid: number, signal: NodeJS.Signals): void;
    sleep(ms: number): Promise<void>;
}

export function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

export const SYSTEM_PROCESS_OPS: ProcessOps = {
    alive: isProcessAlive,
    signal: (pid, signal) => {
        process.kill(pid, signal);
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The parent of a process, or null where it cannot be read (Windows, a process gone). */
export function parentPid(pid: number): number | null {
    if (pid === process.pid) {
        return process.ppid;
    }
    try {
        // /proc/<pid>/stat: "pid (comm) state ppid …"; comm may hold spaces and parentheses.
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
        return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
    } catch {
        // No /proc (macOS): ask ps.
    }
    if (process.platform === 'win32') {
        return null;
    }
    try {
        const ppid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 500 }).trim());
        return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
    } catch {
        return null;
    }
}

/** A process' ancestors, nearest first, at most `depth`, stopping before init (pid 1). */
export function processAncestors(pid: number, depth = 6, parentOf: (pid: number) => number | null = parentPid): number[] {
    const out: number[] = [];
    let current: number | null = pid;
    while (out.length < depth && current !== null) {
        current = parentOf(current);
        if (current === null || current <= 1 || out.includes(current)) {
            break;
        }
        out.push(current);
    }
    return out;
}

/**
 * Whether a scene belongs to the agent session a hook runs for: the same
 * session id, or, when the scene has none, a process tree shared at its top:
 * the scene's server (an MCP server, or `codexr analyze` in the agent's
 * shell) has the agent's process as its parent or grandparent, and that
 * process is an ancestor of the hook too.
 */
export function ownedBySession(owner: SceneOwner | undefined, sessionId: string | null, hookAncestors: readonly number[]): boolean {
    if (!owner) {
        return false;
    }
    if (owner.sessionId && sessionId) {
        return owner.sessionId === sessionId;
    }
    return owner.ancestors.slice(0, 2).some((pid) => hookAncestors.includes(pid));
}

/** Reads the scene record, whatever the state of its process (null when absent or unreadable). */
export function readRawSceneRecord(sceneFile: string): SceneProcessRecord | null {
    try {
        const record = JSON.parse(fs.readFileSync(sceneFile, 'utf8')) as SceneProcessRecord;
        return typeof record.url === 'string' && typeof record.pid === 'number' ? record : null;
    } catch {
        return null;
    }
}

/**
 * Stops the process serving the project's scene: SIGTERM, then waits up to
 * `timeoutMs` for it to exit, then SIGKILL. `selfPid` is never signalled (the
 * caller stops its own scene in-process). A record left by a process that is
 * already gone is removed.
 */
export async function stopSceneProcess(
    sceneFile: string,
    options: {
        readonly selfPid?: number;
        readonly timeoutMs?: number;
        readonly ops?: ProcessOps;
        /** Kill the process when it outlives the timeout (default true; a hook with a short budget leaves it to SIGTERM). */
        readonly force?: boolean;
        /** Only stop a scene this accepts (a hook: its own session's). */
        readonly accept?: (record: SceneProcessRecord) => boolean;
    } = {},
): Promise<StopProcessResult> {
    const ops = options.ops ?? SYSTEM_PROCESS_OPS;
    const record = readRawSceneRecord(sceneFile);
    const none: StopProcessResult = { stopped: false, url: null, pid: null, forced: false };
    if (!record || record.pid === options.selfPid || (options.accept && !options.accept(record))) {
        return none;
    }
    if (!ops.alive(record.pid)) {
        fs.rmSync(sceneFile, { force: true });
        return none;
    }
    try {
        ops.signal(record.pid, 'SIGTERM');
    } catch {
        // It exited between the check and the signal.
    }
    const deadline = options.timeoutMs ?? 10_000;
    let waited = 0;
    while (ops.alive(record.pid) && waited < deadline) {
        await ops.sleep(100);
        waited += 100;
    }
    let forced = false;
    if (ops.alive(record.pid)) {
        if (options.force === false) {
            // Still shutting down: it removes its own record when it is done.
            return { stopped: true, url: record.url, pid: record.pid, forced: false };
        }
        forced = true;
        try {
            ops.signal(record.pid, 'SIGKILL');
        } catch {
            // Gone by now.
        }
    }
    // A process stopped by SIGTERM removes its own record; a killed one cannot.
    fs.rmSync(sceneFile, { force: true });
    return { stopped: true, url: record.url, pid: record.pid, forced };
}
