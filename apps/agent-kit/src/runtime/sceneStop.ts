import * as fs from 'node:fs';
import * as net from 'node:net';
import { isProcessAlive } from '@codexr/core/agent-flow/claudeCodeSessionRegistry';
import { replaceFile } from '@codexr/core/common/replaceFile';

export { isProcessAlive };
export { parentPid, processAncestors } from '@codexr/core/host/processTree';

/**
 * Stopping a scene that ANOTHER `codexr` process serves (#1126, KX3): the
 * scene record (`scene.json` in the project storage) names the process; it is
 * asked to stop with SIGTERM, which runs its normal shutdown (servers closed,
 * scene record removed), and is only killed when it does not exit in time.
 *
 * Of the core it uses only what asks the system about a process and writes a file, so the CLI's `codexr stop` and
 * the unit tests load it without starting anything.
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
    /** Where the project's other chats ask for the scene (sceneLink.ts). */
    readonly link?: { readonly path: string };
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
    /** Whether the scene of a record is still there (`sceneAnswers`). */
    answers(record: SceneProcessRecord): Promise<boolean>;
}

/** A connection on this computer takes a few ms, also to a busy process; Windows takes 2 s to refuse one. */
const CONNECT_MS = 400;

function connects(to: net.NetConnectOpts): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = net.connect(to);
        const done = (answer: boolean): void => {
            clearTimeout(timer);
            socket.destroy();
            resolve(answer);
        };
        // After what already arrived: this process may have been busy all that time.
        const timer = setTimeout(() => setImmediate(() => done(false)), CONNECT_MS);
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
    });
}

/** Whether a process listens at a link's address (sceneLink.ts), also a busy or suspended one. */
export const linkIsAttended = (link: { readonly path: string }): Promise<boolean> => connects({ path: link.path });

/** Whether something listens at a scene's address. */
export async function servesPage(url: string): Promise<boolean> {
    const address = URL.canParse(url) ? new URL(url) : null;
    return !!address?.port && connects({ host: address.hostname, port: Number(address.port) });
}

/**
 * Whether the scene of a record is still there. Its process number is not
 * enough: a killed process leaves its record behind, and the system gives the
 * number to another program (#1260). The link's address was only ever that
 * process'; a record from before the link has the scene's port.
 */
export async function sceneAnswers(record: Pick<SceneProcessRecord, 'link'> & { readonly url?: string }): Promise<boolean> {
    return record.link ? linkIsAttended(record.link) : !!record.url && servesPage(record.url);
}

export const SYSTEM_PROCESS_OPS: ProcessOps = {
    alive: isProcessAlive,
    signal: (pid, signal) => {
        process.kill(pid, signal);
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    answers: sceneAnswers,
};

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

/** Writes the scene record, only for this user to read: it says how to talk to the scene. The project's other chats never find it half written. */
export async function writeSceneRecord(sceneFile: string, record: Partial<SceneProcessRecord>): Promise<void> {
    await replaceFile(sceneFile, JSON.stringify(record, null, 2), { mode: 0o600 });
}

/**
 * Stops the process serving the project's scene: SIGTERM, then waits up to
 * `timeoutMs` for it to exit, then SIGKILL. `selfPid` is never signalled (the
 * caller stops its own scene in-process). A record left by a process that is
 * already gone is removed, also when its number is now another program's.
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
    if (!ops.alive(record.pid) || !await ops.answers(record)) {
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
