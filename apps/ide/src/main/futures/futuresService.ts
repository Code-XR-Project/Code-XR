import fs from 'node:fs';
import {
    FuturesController, shellTestRunner, worktreeWorkspaces,
    type FutureAgentRunner, type FutureMeasure, type FutureTestRunner, type FuturesPorts,
} from '@codexr/core/futures/futuresOrchestrator';
import { DEFAULT_FUTURE_STRATEGIES } from '@codexr/core/futures/futuresPlan';
import type { FuturesSession } from '@codexr/core/futures/futuresModels';
import { latestFuturesSession, resolveFuturesDir } from '@codexr/core/futures/futuresStore';
import { canUseWorktrees } from '@codexr/core/worktrees/worktreeManager';
import type { FuturesAdoptResult, FuturesAvailability, FuturesBoardState, FuturesSessionView } from '../../shared/futures.ts';
import { chatFutureAgent, type FutureChatsPort } from './chatFutureAgent.ts';
import { parseFutureId, parseFuturesStartInput } from './futuresInput.ts';
import { futuresSessionView } from './futuresView.ts';

/**
 * #1004: alternative futures in the IDE (main process). One entry per
 * repository (its futures folder in the git common dir), shared by every
 * window that has a folder of it open:
 *
 * - `start` plans a session with the shared core's `FuturesController` and
 *   runs it with IDE ports: worktrees in the IDE's worktree folder (the same
 *   one chats use), the branch comparison of the Changes view as the measure,
 *   the person's test command through their shell, and one normal Claude Code
 *   chat per future (chatFutureAgent.ts).
 * - The board reads the newest stored session when it opens, and the folder is
 *   watched (debounced), so an adoption made from the XR scene (the analysis
 *   server writes the file) shows up. A session another IDE left running is
 *   reopened with `FuturesController.open` (its active futures count as
 *   interrupted), so it can still be adopted or discarded.
 * - `adopt` / `discard` remove every worktree of the session (the chats never
 *   do), then mark the futures' chats' worktrees removed.
 */

export interface FuturesChats extends FutureChatsPort {
    markWorktreeRemoved(chatId: string): Promise<void>;
    /** Whether Claude Code can run chats here; a readable reason when not. */
    claudeCode(): Promise<{ readonly ok: boolean; readonly message: string | null }>;
}

export interface FuturesWindow {
    readonly id: number;
    root(): string | null;
    trusted(): boolean;
    isDestroyed(): boolean;
    send(state: FuturesBoardState): void;
    readonly chats: FuturesChats;
}

export interface FuturesServiceOptions {
    /** The IDE's own worktree folder (`<userData>/worktrees`), the chats' one. */
    readonly worktreeStorageDir: string;
    /** The Changes view's branch comparison as the futures' measure; null when the backend cannot measure (the smoke run). */
    readonly measure: FutureMeasure | null;
    readonly tests?: FutureTestRunner;
    /** The agent port of a window; default: one Claude Code chat per future. */
    readonly agent?: (window: FuturesWindow) => FutureAgentRunner;
    /** False in the smoke run: nothing starts. */
    readonly runsAllowed: boolean;
    /** Watch the futures folder (default true). */
    readonly watch?: boolean;
    readonly debounceMs?: number;
    readonly now?: () => number;
    readonly log?: (line: string) => void;
}

interface Entry {
    readonly dir: string;
    controller: FuturesController | null;
    /** The stored session when no controller holds it (another host runs it). */
    stored: FuturesSession | null;
    /** A run started in this process is in progress. */
    running: boolean;
    /** An adoption or a discard is in progress (the file is ours meanwhile). */
    busy: boolean;
    readonly windows: Map<number, FuturesWindow>;
    watcher: fs.FSWatcher | null;
    reloadTimer: ReturnType<typeof setTimeout> | null;
    sendTimer: ReturnType<typeof setTimeout> | null;
    unsubscribe: (() => void) | null;
}

const AVAILABILITY_TTL_MS = 10_000;

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function isClosed(session: FuturesSession | null): boolean {
    return !session || session.status === 'adopted' || session.status === 'discarded';
}

export class FuturesService {
    private readonly entries = new Map<string, Entry>();
    /** Which entry each window's board follows. */
    private readonly windowDirs = new Map<number, string>();
    /** The last availability of each window, so the broadcasts of a run do not spawn git on every update. */
    private readonly availabilityCache = new Map<number, { readonly key: string; readonly at: number; readonly value: FuturesAvailability }>();
    private disposed = false;

    private readonly options: FuturesServiceOptions;

    constructor(options: FuturesServiceOptions) {
        this.options = options;
    }

    async state(window: FuturesWindow): Promise<FuturesBoardState> {
        const root = window.root();
        const dir = root ? await resolveFuturesDir(root) : null;
        if (!root || !dir) {
            this.detach(window);
            return { availability: await this.availability(window, root), session: null, defaultStrategies: this.defaults() };
        }
        const entry = await this.attach(window, dir);
        return this.boardState(window, entry, true);
    }

    async start(window: FuturesWindow, input: unknown): Promise<FuturesBoardState> {
        const parsed = parseFuturesStartInput(input);
        const root = window.root();
        const availability = await this.availability(window, root);
        if (!availability.ok || !root) {
            throw new Error(availability.message ?? 'Alternative futures are not available here.');
        }
        const dir = await resolveFuturesDir(root);
        if (!dir) {
            throw new Error('This folder is not inside a git work tree.');
        }
        const entry = await this.attach(window, dir);
        if (entry.running) {
            throw new Error('A futures session is already running for this repository. Wait for it, or cancel it, first.');
        }
        const previous = this.sessionOf(entry);
        if (previous && !isClosed(previous)) {
            throw new Error('Adopt one future of the last session, or discard them all, before exploring another change.');
        }
        const controller = await FuturesController.start({
            projectRoot: root,
            task: parsed.task,
            strategies: parsed.strategies,
            testCommand: parsed.testCommand,
            host: 'ide',
        }, this.ports(window));
        this.hold(entry, controller);
        entry.running = true;
        this.options.log?.(`Futures session ${controller.current.id} started with ${controller.current.futures.length} futures.`);
        void controller.run().catch((error: unknown) => this.options.log?.(`Futures session ${controller.current.id} failed: ${message(error)}`)).finally(() => {
            entry.running = false;
            this.scheduleSend(entry);
        });
        this.scheduleSend(entry);
        return this.boardState(window, entry);
    }

    async cancel(window: FuturesWindow): Promise<FuturesBoardState> {
        const entry = await this.entryOf(window);
        if (entry.running && entry.controller) {
            entry.controller.cancel();
        }
        return this.boardState(window, entry);
    }

    async adopt(window: FuturesWindow, futureIdInput: unknown): Promise<FuturesAdoptResult> {
        const futureId = parseFutureId(futureIdInput);
        const entry = await this.entryOf(window);
        this.requireTrusted(window);
        const controller = this.requireController(entry);
        let result;
        entry.busy = true;
        try {
            result = await controller.adopt(futureId);
        } finally {
            entry.busy = false;
            await this.releaseChats(entry, controller.current);
            this.scheduleSend(entry);
        }
        return { state: await this.boardState(window, entry), into: result.into, commit: result.commit ? result.commit.slice(0, 10) : null };
    }

    async discard(window: FuturesWindow): Promise<FuturesBoardState> {
        const entry = await this.entryOf(window);
        this.requireTrusted(window);
        const controller = this.requireController(entry);
        entry.busy = true;
        try {
            await controller.discard();
        } finally {
            entry.busy = false;
            await this.releaseChats(entry, controller.current);
            this.scheduleSend(entry);
        }
        return this.boardState(window, entry);
    }

    windowClosed(windowId: number): void {
        this.availabilityCache.delete(windowId);
        const dir = this.windowDirs.get(windowId);
        this.windowDirs.delete(windowId);
        const entry = dir ? this.entries.get(dir) : undefined;
        if (entry) {
            entry.windows.delete(windowId);
            this.dropIfUnused(entry);
        }
    }

    /** Cancels every run and stops watching (the app quits). */
    dispose(): void {
        this.disposed = true;
        for (const entry of this.entries.values()) {
            if (entry.running) {
                entry.controller?.cancel();
            }
            this.closeEntry(entry);
        }
        this.entries.clear();
        this.windowDirs.clear();
    }

    // ---- internals --------------------------------------------------------------

    private defaults(): FuturesBoardState['defaultStrategies'] {
        return DEFAULT_FUTURE_STRATEGIES.map((strategy) => ({ label: strategy.label, brief: strategy.brief }));
    }

    private async availability(window: FuturesWindow, root: string | null): Promise<FuturesAvailability> {
        if (!root) {
            return { ok: false, reason: 'no-folder', message: 'Open a folder to explore alternative futures.' };
        }
        if (!window.trusted()) {
            return { ok: false, reason: 'restricted', message: 'This folder is in Restricted Mode. Trust it to explore alternative futures: each future runs an agent and your test command.' };
        }
        if (!this.options.runsAllowed) {
            return { ok: false, reason: 'unavailable', message: 'Alternative futures cannot run here.' };
        }
        if (!this.options.measure) {
            return { ok: false, reason: 'unavailable', message: 'Measuring the futures needs the Code-XR backend, which is not ready. Set up Python from the Code-XR view first.' };
        }
        const worktrees = await canUseWorktrees(root);
        if (!worktrees.ok) {
            return { ok: false, reason: 'not-git', message: worktrees.message };
        }
        const claude = await window.chats.claudeCode().catch((error: unknown) => ({ ok: false, message: message(error) }));
        if (!claude.ok) {
            return { ok: false, reason: 'no-agent', message: claude.message ?? 'Claude Code is not available. Install it from the Chats view first.' };
        }
        return { ok: true, reason: null, message: null };
    }

    private ports(window: FuturesWindow | null): FuturesPorts {
        const agent: FutureAgentRunner = window
            ? (this.options.agent ?? ((target: FuturesWindow) => chatFutureAgent(target.chats)))(window)
            : () => Promise.resolve({ ok: false, error: 'This session is no longer running.' });
        const measure: FutureMeasure = this.options.measure ?? (() => Promise.reject(new Error('Measuring needs the Code-XR backend.')));
        return {
            agent,
            measure,
            tests: this.options.tests ?? shellTestRunner,
            workspaces: worktreeWorkspaces(this.options.worktreeStorageDir),
            ...(this.options.now ? { now: this.options.now } : {}),
        };
    }

    private async attach(window: FuturesWindow, dir: string): Promise<Entry> {
        const previous = this.windowDirs.get(window.id);
        if (previous && previous !== dir) {
            this.detach(window);
        }
        let entry = this.entries.get(dir);
        if (!entry) {
            entry = { dir, controller: null, stored: null, running: false, busy: false, windows: new Map(), watcher: null, reloadTimer: null, sendTimer: null, unsubscribe: null };
            this.entries.set(dir, entry);
            await this.reload(entry, false);
            this.watch(entry);
        }
        entry.windows.set(window.id, window);
        this.windowDirs.set(window.id, dir);
        return entry;
    }

    private detach(window: FuturesWindow): void {
        const dir = this.windowDirs.get(window.id);
        this.windowDirs.delete(window.id);
        const entry = dir ? this.entries.get(dir) : undefined;
        if (entry) {
            entry.windows.delete(window.id);
            this.dropIfUnused(entry);
        }
    }

    private dropIfUnused(entry: Entry): void {
        if (entry.windows.size === 0 && !entry.running) {
            this.closeEntry(entry);
            this.entries.delete(entry.dir);
        }
    }

    private closeEntry(entry: Entry): void {
        entry.watcher?.close();
        entry.watcher = null;
        for (const timer of [entry.reloadTimer, entry.sendTimer]) {
            if (timer) {
                clearTimeout(timer);
            }
        }
        entry.reloadTimer = null;
        entry.sendTimer = null;
        entry.unsubscribe?.();
        entry.unsubscribe = null;
    }

    private async entryOf(window: FuturesWindow): Promise<Entry> {
        const root = window.root();
        const dir = root ? await resolveFuturesDir(root) : null;
        if (!dir) {
            throw new Error('Open a folder of a git repository to explore alternative futures.');
        }
        return this.attach(window, dir);
    }

    private requireTrusted(window: FuturesWindow): void {
        if (!window.trusted()) {
            throw new Error('This folder is in Restricted Mode. Trust it to adopt or discard futures.');
        }
    }

    private requireController(entry: Entry): FuturesController {
        if (!entry.controller || isClosed(entry.controller.current)) {
            throw new Error(entry.stored && !isClosed(entry.stored)
                ? 'This futures session is still running in another Code-XR window or in VS Code; adopt or discard it there.'
                : 'There is no open futures session.');
        }
        return entry.controller;
    }

    /** Makes `controller` the entry's session and follows its changes. */
    private hold(entry: Entry, controller: FuturesController): void {
        entry.unsubscribe?.();
        entry.controller = controller;
        entry.stored = null;
        entry.unsubscribe = controller.onChange(() => this.scheduleSend(entry));
    }

    private sessionOf(entry: Entry): FuturesSession | null {
        return entry.controller?.current ?? entry.stored;
    }

    /**
     * Reads the newest stored session. A session this process runs is left
     * alone (its file is ours); a newer or changed one replaces the held one.
     * A session running in another host (VS Code) is shown read-only until it
     * finishes.
     */
    private async reload(entry: Entry, notify: boolean): Promise<void> {
        if (entry.running || entry.busy) {
            return;
        }
        const disk = await latestFuturesSession(entry.dir);
        const held = this.sessionOf(entry);
        if (entry.running || entry.busy || (held && disk && held.id === disk.id && disk.updatedAt < held.updatedAt)) {
            // Ours is newer: the file is catching up with the writes still queued.
            return;
        }
        if (!disk) {
            if (held) {
                entry.unsubscribe?.();
                entry.unsubscribe = null;
                entry.controller = null;
                entry.stored = null;
                this.scheduleSend(entry);
            }
            return;
        }
        if (held && held.id === disk.id && held.updatedAt === disk.updatedAt && held.status === disk.status) {
            return;
        }
        const wasOpen = held !== null && held.id === disk.id && !isClosed(held);
        if (disk.status === 'running' && disk.host !== 'ide') {
            entry.unsubscribe?.();
            entry.unsubscribe = null;
            entry.controller = null;
            entry.stored = disk;
        } else {
            this.hold(entry, FuturesController.open(disk, entry.dir, this.ports(null)));
        }
        if (wasOpen && isClosed(disk)) {
            // Adopted or discarded elsewhere (the XR scene, another window): the chats' worktrees are gone.
            await this.releaseChats(entry, disk);
        }
        if (notify) {
            this.scheduleSend(entry);
        }
    }

    private watch(entry: Entry): void {
        if (this.options.watch === false || this.disposed) {
            return;
        }
        try {
            fs.mkdirSync(entry.dir, { recursive: true });
            entry.watcher = fs.watch(entry.dir, () => {
                if (entry.reloadTimer) {
                    clearTimeout(entry.reloadTimer);
                }
                entry.reloadTimer = setTimeout(() => {
                    entry.reloadTimer = null;
                    void this.reload(entry, true).catch((error: unknown) => this.options.log?.(`Could not read the futures sessions: ${message(error)}`));
                }, this.options.debounceMs ?? 250);
            });
            entry.watcher.on('error', () => {
                entry.watcher?.close();
                entry.watcher = null;
            });
        } catch (error) {
            this.options.log?.(`Could not watch ${entry.dir}: ${message(error)}`);
        }
    }

    /** The chats of a closed session: their worktrees are gone, so they become read-only. */
    private async releaseChats(entry: Entry, session: FuturesSession): Promise<void> {
        if (!isClosed(session)) {
            return;
        }
        const window = [...entry.windows.values()].find((candidate) => !candidate.isDestroyed());
        if (!window) {
            return;
        }
        for (const future of session.futures) {
            if (future.chatId) {
                await window.chats.markWorktreeRemoved(future.chatId).catch(() => undefined);
            }
        }
    }

    private scheduleSend(entry: Entry): void {
        if (entry.sendTimer || this.disposed) {
            return;
        }
        entry.sendTimer = setTimeout(() => {
            entry.sendTimer = null;
            for (const window of entry.windows.values()) {
                if (window.isDestroyed()) {
                    continue;
                }
                void this.boardState(window, entry).then((state) => window.send(state), () => undefined);
            }
        }, 80);
    }

    private async boardState(window: FuturesWindow, entry: Entry, fresh = false): Promise<FuturesBoardState> {
        const session = this.sessionOf(entry);
        const view: FuturesSessionView | null = session ? futuresSessionView(session, entry.running && entry.controller !== null) : null;
        return { availability: await this.cachedAvailability(window, fresh), session: view, defaultStrategies: this.defaults() };
    }

    private async cachedAvailability(window: FuturesWindow, fresh: boolean): Promise<FuturesAvailability> {
        const root = window.root();
        const key = `${root ?? ''}\0${window.trusted()}`;
        const cached = this.availabilityCache.get(window.id);
        if (!fresh && cached && cached.key === key && Date.now() - cached.at < AVAILABILITY_TTL_MS) {
            return cached.value;
        }
        const value = await this.availability(window, root);
        this.availabilityCache.set(window.id, { key, at: Date.now(), value });
        return value;
    }
}
