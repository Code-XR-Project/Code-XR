import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { AutomationEngine, type CommitInfo, type EngineClock, type EngineState, type RunRequest, type RunResult } from '@codexr/core/automations/automationEngine';
import { MAX_AUTOMATIONS, parseAutomation, readStoredAutomation, readStoredRun, type Automation, type AutomationRun, type AutomationTrigger } from '@codexr/core/automations/automations';
import { commitLabel } from '@codexr/core/automations/commitTrigger';
import type { CommitMetrics } from '@codexr/core/automations/metricTrigger';
import type { AgentSessionState } from '../../shared/agentSession.ts';
import type { AutomationsSnapshot } from '../../shared/automations.ts';
import { JsonKeyValueStore } from '../core/jsonStore.ts';
import type { GitRunner } from '../git/gitRunner.ts';
import { changedFiles, dependencyCycles, measureCommit, type CommitMeasureDeps } from '@codexr/core/automations/commitMeasure';
import { HeadWatcher, type HeadMoveEvent } from './headWatcher.ts';

/**
 * #950 (M10): the IDE's automations, in the main process. One shared-core
 * engine per open project (`@codexr/core/automations/automationEngine`),
 * created when a window opens the folder and dropped when no window has it
 * open any more: automations run only while the IDE is open with the project.
 *
 * - Storage: one JSON file per project under the IDE's user data
 *   (`<userData>/automations/<hash>.json`), never in the repository.
 * - Trust: an untrusted folder blocks every run (the engine logs a skip) and
 *   starts no git.
 * - Runs: the prompt goes through the agent chats (`AgentSessionService`), a
 *   new chat titled after the automation or appended to the chosen chat, so
 *   the agent's own ACP session stays the source of truth. Nothing here
 *   answers a permission: the chat asks the person like any other turn.
 */

/** What the service needs from a chat: the agent session service, seen through one window. */
export interface AutomationChats {
    create(agentRef: string): Promise<AgentSessionState>;
    rename(sessionId: string, title: string): Promise<unknown>;
    prompt(sessionId: string, text: string): Promise<void>;
    get(sessionId: string): Promise<AgentSessionState>;
}

/** A window as the service sees it; the host wires it to a webContents. */
export interface AutomationWindow {
    readonly id: number;
    root(): string | null;
    trusted(): boolean;
    isDestroyed(): boolean;
    send(snapshot: AutomationsSnapshot): void;
    readonly chats: AutomationChats;
}

export interface AutomationServiceOptions {
    readonly storageDir: string;
    readonly git: GitRunner;
    readonly measure: Omit<CommitMeasureDeps, 'git'>;
    /** False in the smoke run: no agent may start. */
    readonly runsAllowed: boolean;
    readonly clock?: EngineClock;
    readonly headIntervalMs?: number;
    readonly log?: (line: string) => void;
}

interface Project {
    readonly root: string;
    readonly store: JsonKeyValueStore;
    readonly engine: AutomationEngine;
    readonly windows: Set<AutomationWindow>;
    watcher: HeadWatcher | null;
    /** The last HEAD move handed to the engine (measuring its commit takes a while). */
    move: Promise<void>;
    git: boolean;
    /** The project's last known dependency cycles (the "before" of the next commit). */
    cycles: string[][] | null;
    measuringCycles: boolean;
}

const realClock: EngineClock = {
    now: () => Date.now(),
    setTimer: (callback, ms) => {
        const timer = setTimeout(callback, ms);
        timer.unref?.();
        return timer;
    },
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export const RESTRICTED_AUTOMATIONS = 'The folder is not trusted (Restricted Mode): automations do not run until you trust it.';
const NO_RUNS = 'Automations cannot run in this session.';

/** Where a project's automations live: a hash of its path, so two folders never share a file. */
export function projectStorageFile(storageDir: string, root: string): string {
    const key = process.platform === 'win32' || process.platform === 'darwin' ? root.toLowerCase() : root;
    return path.join(storageDir, `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.json`);
}

function readState(store: JsonKeyValueStore): EngineState {
    const automations = (store.get<unknown[]>('automations') ?? []).flatMap((entry) => readStoredAutomation(entry) ?? []).slice(0, MAX_AUTOMATIONS);
    const ids = new Set(automations.map((automation) => automation.id));
    const runs: Record<string, AutomationRun[]> = {};
    for (const [id, log] of Object.entries(store.get<Record<string, unknown[]>>('runs') ?? {})) {
        if (ids.has(id) && Array.isArray(log)) {
            runs[id] = log.flatMap((entry) => readStoredRun(entry) ?? []);
        }
    }
    const anchors: Record<string, number> = {};
    for (const [id, at] of Object.entries(store.get<Record<string, unknown>>('anchors') ?? {})) {
        if (ids.has(id) && typeof at === 'number' && Number.isFinite(at)) {
            anchors[id] = at;
        }
    }
    return { automations, runs, anchors };
}

function readCycles(value: unknown): string[][] | null {
    return Array.isArray(value) && value.every((cycle) => Array.isArray(cycle) && cycle.every((node) => typeof node === 'string')) ? value as string[][] : null;
}

/** What a finished chat turn came to, for the run log. */
export function outcomeOf(state: AgentSessionState): RunResult {
    const end = [...state.items].reverse().find((item) => item.kind === 'turn-end');
    if (!end || end.kind !== 'turn-end') {
        return { outcome: 'failed', chatId: state.id, detail: 'The agent did not answer.' };
    }
    switch (end.stopReason) {
        case 'cancelled':
            return { outcome: 'cancelled', chatId: state.id };
        case 'error':
        case 'refusal':
            return { outcome: 'failed', chatId: state.id, detail: end.stopReason === 'refusal' ? 'The agent refused.' : 'The agent reported an error; see the chat.' };
        default:
            return { outcome: 'done', chatId: state.id };
    }
}

export class AutomationService {
    private readonly options: AutomationServiceOptions;
    private readonly projects = new Map<string, Project>();
    private readonly clock: EngineClock;

    constructor(options: AutomationServiceOptions) {
        this.options = options;
        this.clock = options.clock ?? realClock;
    }

    /** The window's folder changed (or it opened one): it joins that project's engine and leaves the old one. */
    windowFolderChanged(window: AutomationWindow): void {
        const root = window.root();
        for (const project of this.projects.values()) {
            if (project.root !== root && project.windows.delete(window)) {
                this.release(project);
            }
        }
        if (root) {
            const project = this.projectOf(root);
            project.windows.add(window);
            void this.refreshWatcher(project);
            window.send(this.snapshotOf(project, window));
        }
    }

    windowClosed(window: AutomationWindow): void {
        for (const project of this.projects.values()) {
            if (project.windows.delete(window)) {
                this.release(project);
            }
        }
    }

    /** Trust changed for the window's folder: git starts or stops, the view redraws. */
    trustChanged(window: AutomationWindow): void {
        const project = this.joined(window);
        if (project) {
            void this.refreshWatcher(project);
            this.broadcast(project);
        }
    }

    snapshot(window: AutomationWindow): AutomationsSnapshot {
        const project = this.joined(window);
        return project ? this.snapshotOf(project, window) : { root: null, trusted: false, git: false, items: [] };
    }

    save(window: AutomationWindow, id: unknown, input: unknown): AutomationsSnapshot {
        const project = this.requireProject(window);
        const existing = typeof id === 'string' ? project.engine.state.automations.find((automation) => automation.id === id) : undefined;
        if (typeof id === 'string' && !existing) {
            throw new Error('That automation no longer exists.');
        }
        if (!existing && project.engine.state.automations.length >= MAX_AUTOMATIONS) {
            throw new Error(`A project can have at most ${MAX_AUTOMATIONS} automations.`);
        }
        const automation = parseAutomation(input, existing ?? { id: randomUUID(), createdAt: new Date(this.clock.now()).toISOString() });
        project.engine.save(automation);
        void this.refreshWatcher(project);
        return this.snapshotOf(project, window);
    }

    remove(window: AutomationWindow, id: unknown): AutomationsSnapshot {
        const project = this.requireProject(window);
        project.engine.remove(String(id));
        void this.refreshWatcher(project);
        return this.snapshotOf(project, window);
    }

    setPaused(window: AutomationWindow, id: unknown, paused: unknown): AutomationsSnapshot {
        const project = this.requireProject(window);
        project.engine.setPaused(String(id), paused === true);
        return this.snapshotOf(project, window);
    }

    runNow(window: AutomationWindow, id: unknown): AutomationsSnapshot {
        const project = this.requireProject(window);
        project.engine.runNow(String(id));
        return this.snapshotOf(project, window);
    }

    /** Stops every timer and watcher (app quit, tests). */
    dispose(): void {
        for (const project of this.projects.values()) {
            project.watcher?.stop();
            project.engine.dispose();
        }
        this.projects.clear();
    }

    /** Test seam: the engine of a project. */
    engineOf(root: string): AutomationEngine | null {
        return this.projects.get(root)?.engine ?? null;
    }

    /** Test seam: one HEAD check of a project now. */
    async pollHead(root: string): Promise<void> {
        await this.projects.get(root)?.watcher?.poll();
    }

    // ---- internals -----------------------------------------------------------

    private joined(window: AutomationWindow): Project | null {
        const root = window.root();
        const project = root ? this.projects.get(root) : undefined;
        return project && project.windows.has(window) ? project : null;
    }

    private requireProject(window: AutomationWindow): Project {
        if (!window.root()) {
            throw new Error('Open a folder to use automations.');
        }
        if (!this.joined(window)) {
            this.windowFolderChanged(window);
        }
        const project = this.joined(window);
        if (!project) {
            throw new Error('Open a folder to use automations.');
        }
        return project;
    }

    private projectOf(root: string): Project {
        const existing = this.projects.get(root);
        if (existing) {
            return existing;
        }
        const store = new JsonKeyValueStore(projectStorageFile(this.options.storageDir, root));
        const windows = new Set<AutomationWindow>();
        const project: Project = {
            root,
            store,
            windows,
            watcher: null,
            move: Promise.resolve(),
            git: false,
            cycles: readCycles(store.get('cycles')),
            measuringCycles: false,
            engine: undefined as unknown as AutomationEngine,
        };
        const engine = new AutomationEngine({
            blocked: () => this.blockedReason(project),
            run: (request, onChat) => this.run(project, request, onChat),
            measure: (commit, triggers) => this.measure(project, commit, triggers),
            changed: (state) => {
                void store.update('root', root);
                void store.update('automations', state.automations);
                void store.update('runs', state.runs);
                void store.update('anchors', state.anchors).catch((error: unknown) => this.options.log?.(`Could not save the automations of ${root}: ${String(error)}`));
                this.broadcast(project);
            },
            newId: () => randomUUID(),
        }, this.clock, readState(store));
        (project as { engine: AutomationEngine }).engine = engine;
        this.projects.set(root, project);
        return project;
    }

    private release(project: Project): void {
        if (project.windows.size > 0) {
            return;
        }
        project.watcher?.stop();
        project.engine.dispose();
        this.projects.delete(project.root);
    }

    /** The window that runs the project's prompts: the first one still open with it, trusted. */
    private runner(project: Project): AutomationWindow | null {
        return [...project.windows].find((window) => !window.isDestroyed() && window.root() === project.root) ?? null;
    }

    private blockedReason(project: Project): string | null {
        if (!this.options.runsAllowed) {
            return NO_RUNS;
        }
        const window = this.runner(project);
        if (!window) {
            return 'No window has this project open.';
        }
        return window.trusted() ? null : RESTRICTED_AUTOMATIONS;
    }

    private async run(project: Project, request: RunRequest, onChat: (chatId: string) => void): Promise<RunResult> {
        const window = this.runner(project);
        if (!window) {
            return { outcome: 'failed', detail: 'No window has this project open.' };
        }
        const { automation } = request;
        let sessionId: string;
        if (automation.target.kind === 'chat') {
            sessionId = automation.target.sessionId;
        } else {
            const chat = await window.chats.create(automation.agentRef);
            sessionId = chat.id;
            await window.chats.rename(sessionId, automation.name).catch(() => undefined);
        }
        onChat(sessionId);
        // Awaits the whole turn, permissions included: the person answers them in the chat.
        await window.chats.prompt(sessionId, request.prompt);
        // A commit the agent has just made belongs to this run: seen after it, it would start the next one, for ever.
        await project.watcher?.poll();
        await project.move;
        return outcomeOf(await window.chats.get(sessionId));
    }

    private async measure(project: Project, commit: CommitInfo, triggers: readonly AutomationTrigger[]): Promise<CommitMetrics> {
        const metrics = await measureCommit({ git: this.options.git, ...this.options.measure }, {
            root: project.root,
            from: commit.base,
            to: commit.sha,
            files: commit.files,
            triggers,
            cyclesBefore: project.cycles,
        });
        if (metrics.cyclesAfter) {
            this.setCycles(project, metrics.cyclesAfter.map((cycle) => [...cycle]));
        }
        return metrics;
    }

    private setCycles(project: Project, cycles: string[][]): void {
        project.cycles = cycles;
        void project.store.update('cycles', cycles).catch(() => undefined);
    }

    private needsGit(project: Project): boolean {
        return project.engine.state.automations.some((automation) => automation.trigger.kind === 'commit' || automation.trigger.kind === 'metric');
    }

    /** Starts the HEAD watcher when the project needs one and may run git; stops it otherwise. */
    private async refreshWatcher(project: Project): Promise<void> {
        const window = this.runner(project);
        const wanted = !!window && window.trusted() && this.options.runsAllowed;
        if (!wanted) {
            project.watcher?.stop();
            project.watcher = null;
            return;
        }
        if (!project.git) {
            project.git = await this.options.git(project.root, ['rev-parse', '--is-inside-work-tree']).then((result) => result.stdout.trim() === 'true', () => false);
            if (!this.runner(project)?.trusted()) {
                return; // the window closed, or lost its trust, meanwhile
            }
            this.broadcast(project);
        }
        this.baselineCycles(project);
        if (project.watcher || !this.needsGit(project)) {
            if (!this.needsGit(project)) {
                project.watcher?.stop();
                project.watcher = null;
            }
            return;
        }
        const watcher = new HeadWatcher({
            root: project.root,
            git: this.options.git,
            intervalMs: this.options.headIntervalMs ?? 3000,
            onMove: (event) => {
                project.move = this.headMoved(project, event);
            },
            log: (line) => this.options.log?.(line),
        });
        project.watcher = watcher;
        const started = await watcher.start();
        if (project.watcher === watcher && !started) {
            project.watcher = null;
        }
    }

    /** A project with a cycle automation and no known cycles measures them now, as the baseline of the next commit. */
    private baselineCycles(project: Project): void {
        const wants = project.engine.state.automations.some((automation) => automation.trigger.kind === 'metric' && automation.trigger.metric === 'dependency-cycle');
        if (!wants || project.cycles || project.measuringCycles) {
            return;
        }
        project.measuringCycles = true;
        dependencyCycles(this.options.measure, project.root)
            .then((cycles) => {
                if (!project.cycles) {
                    this.setCycles(project, cycles);
                }
            })
            .catch((error: unknown) => this.options.log?.(`Automations: no dependency baseline yet for ${project.root}: ${String(error)}`))
            .finally(() => {
                project.measuringCycles = false;
            });
    }

    private async headMoved(project: Project, event: HeadMoveEvent): Promise<void> {
        const { move } = event;
        if (!move.previous || !move.current) {
            return;
        }
        let files: string[] = [];
        try {
            files = await changedFiles(this.options.git, project.root, move.previous, move.current);
        } catch (error) {
            this.options.log?.(`Automations: could not list the files of ${move.current}: ${String(error)}`);
        }
        await project.engine.headMoved(move, { sha: move.current, base: move.previous, label: commitLabel(move.current, event.subject), files });
    }

    private snapshotOf(project: Project, window: AutomationWindow): AutomationsSnapshot {
        return {
            root: project.root,
            trusted: window.trusted(),
            git: project.git,
            items: project.engine.list(),
        };
    }

    private broadcast(project: Project): void {
        for (const window of project.windows) {
            if (!window.isDestroyed()) {
                window.send(this.snapshotOf(project, window));
            }
        }
    }
}

export type { Automation };
