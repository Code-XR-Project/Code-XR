import type { WebContents } from '../main/host/desktop.ts';
import type { TerminalCreated, TerminalProfile } from '../shared/api.ts';
import { ptyCommandRunner, shellInvocation } from '../main/agents/tools/commandTool.ts';
import type { TerminalHost } from '../main/terminal/terminalHost.ts';
import type { CommandHooks, PtyProcess, SpawnOptions } from '../main/terminal/terminalService.ts';
import { log } from '../main/log.ts';
import type { RpcPeer } from './rpc.ts';
import { coreRequest, type TauriWebContents } from './tauriHost.ts';

/**
 * #485: the terminal on Tauri. The Rust core owns every pty (portable-pty,
 * src-tauri/src/terminal.rs) and answers the terminal channels itself, so the
 * renderer's keystrokes and output never pass through Node. This side's
 * services that start terminals (tasks, an agent's login program, an agent's
 * commands) ask the core for one (`host.terminal.spawn`) and hear its output
 * and exit as `terminal.output` / `terminal.exit` notifications. One set of
 * ids: a task terminal is typed into, resized and killed from the panel like
 * any other. node-pty is not loaded at all on this build.
 */

interface Listener {
    data(data: string): void;
    exit(exitCode: number): void;
}

const listeners = new Map<number, Listener>();
/** Output that arrived before `terminal.spawn` answered (the core starts the pty first). */
const early = new Map<number, Array<{ data?: string; exitCode?: number }>>();
const MAX_EARLY_IDS = 64;

function deliver(id: number, event: { data?: string; exitCode?: number }): void {
    const listener = listeners.get(id);
    if (!listener) {
        if (!early.has(id) && early.size >= MAX_EARLY_IDS) {
            const oldest = early.keys().next().value;
            if (oldest !== undefined) {
                early.delete(oldest);
            }
        }
        early.set(id, [...(early.get(id) ?? []), event]);
        return;
    }
    if (event.data !== undefined) {
        listener.data(event.data);
    }
    if (event.exitCode !== undefined) {
        listeners.delete(id);
        listener.exit(event.exitCode);
    }
}

function listen(id: number, listener: Listener): void {
    listeners.set(id, listener);
    const waiting = early.get(id) ?? [];
    early.delete(id);
    for (const event of waiting) {
        deliver(id, event);
    }
}

/** The core's notifications for the terminals this side started. */
export function listenToCoreTerminals(peer: RpcPeer): void {
    peer.onNotification('terminal.output', (params) => {
        const { id, data } = (params ?? {}) as { id?: unknown; data?: unknown };
        if (typeof id === 'number' && typeof data === 'string') {
            deliver(id, { data });
        }
    });
    peer.onNotification('terminal.exit', (params) => {
        const { id, exitCode } = (params ?? {}) as { id?: unknown; exitCode?: unknown };
        if (typeof id === 'number') {
            deliver(id, { exitCode: typeof exitCode === 'number' ? exitCode : 1 });
        }
    });
}

interface Spawned {
    readonly id: number;
    readonly pid: number | null;
    readonly profile: TerminalProfile;
    readonly cwd: string;
}

async function spawnInCore(params: Record<string, unknown>): Promise<Spawned> {
    const answer = (await coreRequest('terminal.spawn', params)) as Spawned | null;
    if (!answer || typeof answer.id !== 'number') {
        throw new Error('The core started no terminal.');
    }
    return answer;
}

function labelOf(contents: WebContents): string {
    return (contents as unknown as TauriWebContents).label;
}

/** A pty with no window (an agent's command): node-pty's interface over the core's terminal. */
async function spawnHidden(file: string, args: readonly string[], options: SpawnOptions): Promise<PtyProcess> {
    const spawned = await spawnInCore({ window: null, file, args, env: options.env, cwd: options.cwd, cols: options.cols, rows: options.rows });
    const dataListeners: Array<(data: string) => void> = [];
    const exitListeners: Array<(event: { exitCode: number }) => void> = [];
    listen(spawned.id, {
        data: (data) => dataListeners.forEach((listener) => listener(data)),
        exit: (exitCode) => exitListeners.forEach((listener) => listener({ exitCode })),
    });
    const id = spawned.id;
    return {
        pid: spawned.pid ?? 0,
        onData: (listener) => dataListeners.push(listener),
        onExit: (listener) => exitListeners.push(listener),
        write: (data) => void coreRequest('terminal.input', { window: null, id, data }).catch(() => undefined),
        resize: (cols, rows) => void coreRequest('terminal.resize', { window: null, id, cols, rows }).catch(() => undefined),
        kill: () => void coreRequest('terminal.kill', { window: null, id }).catch(() => undefined),
    };
}

function hooked(spawned: Spawned, hooks: CommandHooks): TerminalCreated {
    listen(spawned.id, {
        data: (data) => hooks.onData?.(data),
        exit: (exitCode) => hooks.onExit?.(spawned.id, exitCode),
    });
    return { id: spawned.id, profile: spawned.profile, cwd: spawned.cwd };
}

function answeredByCore(): never {
    throw new Error('On Tauri the Rust core answers the terminal channels (src-tauri/src/native.rs).');
}

async function defaultProfile(): Promise<TerminalProfile> {
    return (await coreRequest('terminal.defaultProfile')) as TerminalProfile;
}

export function createNativeTerminalHost(): TerminalHost {
    const commandRunner = ptyCommandRunner(spawnHidden, async () => (await defaultProfile()).path, process.env);
    return {
        commandRunner,
        profiles: answeredByCore,
        setDefaultProfile: answeredByCore,
        addCustomProfile: answeredByCore,
        removeCustomProfile: answeredByCore,
        create: answeredByCore,
        // The renderer types, resizes and kills through the core directly; these are this side's own calls
        // on a window's terminal (the smoke run types into a program it started, #489), sent the same way.
        input(contents, id, data) {
            void coreRequest('terminal.input', { window: labelOf(contents), id, data }).catch((error: unknown) => log.warn(`Typing into terminal ${String(id)} failed: ${String(error)}`));
        },
        resize(contents, id, cols, rows) {
            void coreRequest('terminal.resize', { window: labelOf(contents), id, cols, rows }).catch(() => undefined);
        },
        kill(contents, id) {
            void coreRequest('terminal.kill', { window: labelOf(contents), id }).catch(() => undefined);
        },
        async runCommand(contents, command, cwd, cols, rows, hooks) {
            const profile = await defaultProfile();
            const spawned = await spawnInCore({ window: labelOf(contents), file: profile.path, args: shellInvocation(profile.path, command), profile, env: null, cwd, cols, rows });
            log.info(`Terminal ${spawned.id}: task with ${profile.name} in ${cwd}`);
            return hooked(spawned, hooks);
        },
        async runProgram(contents, program, cwd, cols, rows, hooks) {
            const profile: TerminalProfile = { id: 'program', name: program.name, path: program.file, args: [...program.args], source: 'custom' };
            const spawned = await spawnInCore({ window: labelOf(contents), file: program.file, args: program.args, profile, env: program.env, cwd, cols, rows });
            log.info(`Terminal ${spawned.id}: ${program.name} in ${cwd}`);
            return hooked(spawned, hooks);
        },
        defaultShellPath: async () => (await defaultProfile()).path,
        // The core kills its ptys when the app exits; the agents' commands go first, as on Electron.
        killAll: () => {
            commandRunner.killAll();
            return Promise.resolve();
        },
    };
}
