import { CHAT_SYNC_TOOL_IDS, canSync, storeSignature, type ChatSyncToolId } from '@codexr/core/chat-sync/chatSync';
import { errorText } from '../../shared/errorText.ts';

/**
 * #953: when to run a sync pass. For every open, trusted folder and every
 * tool with sync on, it polls the tool's session folders for timestamps only
 * (`storeSignature`: names and modification times, never contents) and, when
 * they moved, asks the service to sync, which asks the agent itself. A pass
 * also runs when the folder or the setting changes (`poke`).
 */

export interface ChatSyncTarget {
    readonly root: string;
}

export interface ChatSyncWatcherOptions<T extends ChatSyncTarget> {
    targets(): readonly T[];
    enabled(tool: ChatSyncToolId): Promise<boolean>;
    sync(target: T, tool: ChatSyncToolId): Promise<unknown>;
    /** Defaults to the shared `storeSignature` on the real home folder. */
    signature?(tool: ChatSyncToolId, root: string): string;
    /** How often the folders are looked at, ms. */
    readonly pollMs?: number;
    /** The least time between two passes of one folder and tool, ms (each pass starts the agent once). */
    readonly minIntervalMs?: number;
    readonly now?: () => number;
    readonly log?: (line: string) => void;
}

interface KeyState {
    signature: string | null;
    /** The store as the last pass left it, when it moved during that pass. */
    movedTo: string | null;
    lastRun: number;
    running: boolean;
    /** The last failure, logged once until it changes. */
    lastError: string | null;
}

export class ChatSyncWatcher<T extends ChatSyncTarget> {
    private readonly options: ChatSyncWatcherOptions<T>;
    private readonly keys = new Map<string, KeyState>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private ticking = false;

    constructor(options: ChatSyncWatcherOptions<T>) {
        this.options = options;
    }

    start(): void {
        if (!this.timer) {
            this.timer = setInterval(() => void this.tick(), this.options.pollMs ?? 3000);
            this.timer.unref?.();
        }
    }

    stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** Runs a pass of every folder on the next look (a setting or the open folder changed). */
    poke(): void {
        for (const state of this.keys.values()) {
            state.signature = null;
            state.lastRun = 0;
        }
        void this.tick();
    }

    /** One look at every folder and tool; resolves when the passes it started ended. */
    async tick(): Promise<void> {
        if (this.ticking) {
            return;
        }
        this.ticking = true;
        const passes: Promise<void>[] = [];
        try {
            const now = this.options.now?.() ?? Date.now();
            const live = new Set<string>();
            for (const target of this.options.targets()) {
                for (const tool of CHAT_SYNC_TOOL_IDS) {
                    if (!canSync(tool) || !(await this.options.enabled(tool))) {
                        continue;
                    }
                    const key = `${tool}\n${target.root}`;
                    live.add(key);
                    const state = this.keys.get(key) ?? { signature: null, movedTo: null, lastRun: 0, running: false, lastError: null };
                    this.keys.set(key, state);
                    if (state.running || now - state.lastRun < (this.options.minIntervalMs ?? 8000)) {
                        continue;
                    }
                    const signature = (this.options.signature ?? ((t, r) => storeSignature(t, r)))(tool, target.root);
                    if (signature === state.signature) {
                        continue;
                    }
                    state.running = true;
                    state.lastRun = now;
                    passes.push(this.options.sync(target, tool).then(() => {
                        // Moved during the pass: by the tool, after the agent had listed, or by the agent as it lists.
                        // One more pass tells them apart: if it starts from there, only the agent is writing.
                        const after = (this.options.signature ?? ((t, r) => storeSignature(t, r)))(tool, target.root);
                        const again = after !== signature && signature !== state.movedTo;
                        state.movedTo = after === signature ? null : after;
                        state.signature = again ? signature : after;
                        state.lastError = null;
                    }, (error: unknown) => {
                        // Keep the signature: the next change of the store tries again, not every tick.
                        state.signature = signature;
                        const text = errorText(error);
                        if (text !== state.lastError) {
                            state.lastError = text;
                            this.options.log?.(`[chat-sync] ${tool} in ${target.root}: ${text}`);
                        }
                    }).finally(() => {
                        state.running = false;
                    }));
                }
            }
            for (const key of [...this.keys.keys()]) {
                if (!live.has(key) && !this.keys.get(key)?.running) {
                    this.keys.delete(key);
                }
            }
            await Promise.all(passes);
        } finally {
            this.ticking = false;
        }
    }
}
