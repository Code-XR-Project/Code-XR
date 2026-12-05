/**
 * The Tauri bridge (#481): `window.codexr` in the Tauri build, the same
 * frozen object the Electron preload exposes (src/preload/codexrApi.ts).
 *
 * The Rust core injects this script, built as one IIFE into out/bridge/, as
 * an initialization script of the main webview: it runs before the page's
 * own scripts, like a preload. It talks to the core only through Tauri's
 * internal IPC (no @tauri-apps/api dependency):
 *
 * - every call is the one command `codexr_ipc { channel, args }`, which the
 *   core forwards to the Node sidecar, where the same allow-list and trusted
 *   origin check as on Electron (`isTrustedIpcCall`) decide;
 * - events arrive on one Tauri channel registered with `codexr_events`, as
 *   `{ channel, payload }`, in order;
 * - `__codexrEvalReply(id, ok, value)` answers a script the IDE ran in this
 *   page (`webContents.executeJavaScript` in the sidecar, shared/webviewEval.ts:
 *   a Tauri webview's `eval` returns nothing). The smoke run (#489) drives the
 *   window this way, as Electron's main process does.
 *
 * Values cross JSON through src/shared/jsonCodec.ts (bytes, `undefined`).
 */
import type { Unsubscribe } from '../shared/api.ts';
import { createCodexrApi, type IpcAdapter } from '../preload/codexrApi.ts';
import { decodeValue, encodeArgs } from '../shared/jsonCodec.ts';
import { WEBVIEW_EVAL_REPLY, WEBVIEW_EVAL_RESULT_CHANNEL, jsonSafe } from '../shared/webviewEval.ts';

interface TauriInternals {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
    transformCallback(callback: (data: unknown) => void, once?: boolean): number;
}

interface ChannelMessage {
    readonly index: number;
    readonly message?: unknown;
    readonly end?: boolean;
}

function install(): void {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
    if (!internals) {
        console.error('[codexr] Tauri internals are missing: window.codexr is not available.');
        return;
    }
    // Taken once, before any page script runs.
    const tauriInvoke = internals.invoke.bind(internals);
    const listeners = new Map<string, Set<(payload: unknown) => void>>();

    const dispatch = (message: unknown): void => {
        if (message === null || typeof message !== 'object') {
            return;
        }
        const { channel, payload } = message as { channel?: unknown; payload?: unknown };
        if (typeof channel !== 'string') {
            return;
        }
        const decoded = decodeValue(payload);
        for (const listener of [...(listeners.get(channel) ?? [])]) {
            try {
                listener(decoded);
            } catch (error) {
                console.error(`[codexr] A listener of ${channel} failed.`, error);
            }
        }
    };

    // Tauri delivers a channel's messages with an index; large ones are
    // fetched and can arrive late, so they are replayed in order.
    let nextIndex = 0;
    const early = new Map<number, ChannelMessage>();
    const callbackId = internals.transformCallback((data: unknown) => {
        const message = data as ChannelMessage;
        if (typeof message !== 'object' || message === null || typeof message.index !== 'number') {
            return;
        }
        early.set(message.index, message);
        let current = early.get(nextIndex);
        while (current) {
            early.delete(nextIndex);
            nextIndex += 1;
            if (!current.end) {
                dispatch(current.message);
            }
            current = early.get(nextIndex);
        }
    });
    tauriInvoke('codexr_events', { channel: `__CHANNEL__:${callbackId}` }).catch((error: unknown) => {
        console.error('[codexr] Could not subscribe to the IDE events.', error);
    });

    // The page's errors reach the core's log, as Electron's console-message does.
    const forward = (level: 'error' | 'warn', parts: readonly unknown[]): void => {
        const message = parts.map((part) => (part instanceof Error ? `${part.message}\n${part.stack ?? ''}` : typeof part === 'string' ? part : safeJson(part))).join(' ');
        tauriInvoke('codexr_log', { level, message }).catch(() => undefined);
    };
    window.addEventListener('error', (event) => forward('error', [event.message, `${event.filename}:${event.lineno}:${event.colno}`]));
    window.addEventListener('unhandledrejection', (event) => forward('error', ['Unhandled rejection:', event.reason]));
    const originalError = console.error.bind(console);
    console.error = (...parts: unknown[]): void => {
        originalError(...parts);
        forward('error', parts);
    };

    const ipc: IpcAdapter = {
        async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
            let result: unknown;
            try {
                result = await tauriInvoke('codexr_ipc', { channel, args: encodeArgs(args) });
            } catch (error) {
                // The same message shape as Electron's rejections, which the renderer strips where it shows one.
                throw new Error(`Error invoking remote method '${channel}': Error: ${error instanceof Error ? error.message : String(error)}`);
            }
            return decodeValue(result);
        },
        on<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
            const wrapped = (payload: unknown): void => listener(payload as T);
            let set = listeners.get(channel);
            if (!set) {
                set = new Set();
                listeners.set(channel, set);
            }
            set.add(wrapped);
            return () => {
                listeners.get(channel)?.delete(wrapped);
            };
        },
    };

    // #489: the answer of a script the IDE ran here; the sidecar accepts only ids it is waiting for, from this window.
    Object.defineProperty(window, WEBVIEW_EVAL_REPLY, {
        value: (id: unknown, ok: unknown, value: unknown): void => {
            if (typeof id === 'string' && typeof ok === 'boolean') {
                tauriInvoke('codexr_ipc', { channel: WEBVIEW_EVAL_RESULT_CHANNEL, args: encodeArgs([{ id, ok, value: jsonSafe(value) }]) }).catch((error: unknown) => {
                    originalError('[codexr] The IDE refused an evaluation result.', error);
                });
            }
        },
        writable: false,
        configurable: false,
        enumerable: false,
    });

    Object.defineProperty(window, 'codexr', {
        value: createCodexrApi(ipc),
        writable: false,
        configurable: false,
        enumerable: true,
    });
}

function safeJson(value: unknown): string {
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}

install();
