import { errorText } from '../shared/errorText.ts';

/**
 * #482: JSON-RPC 2.0 between the Node sidecar and the Rust core, one JSON
 * message per line: requests and notifications go both ways over stdin
 * (core to sidecar) and stdout (sidecar to core). Logs never touch stdout
 * (see stdio.ts).
 *
 * Core to sidecar:  `ipc.invoke { window, url, channel, args }` (a request: a
 *                   call of window.codexr), `window.event { window, event, url? }`,
 *                   `app.secondInstance { argv }`, `app.quit`,
 *                   `notification.click { window, chat }` (notifications).
 * Sidecar to core:  `webview.send { window, channel, payload }` (a notification:
 *                   an event for one webview), `host.<op>` (requests: dialogs,
 *                   clipboard, windows... see tauriHost.ts).
 */

export interface RpcError {
    readonly code: number;
    readonly message: string;
}

interface RpcMessage {
    readonly jsonrpc?: string;
    readonly id?: number | string | null;
    readonly method?: string;
    readonly params?: unknown;
    readonly result?: unknown;
    readonly error?: RpcError;
}

export type RequestHandler = (params: unknown) => unknown;
/** May return a promise: its rejection is caught and logged like a throw (O1, #503). */
export type NotificationHandler = (params: unknown) => unknown;

export interface RpcTransport {
    /** Writes one message (no newline). */
    write(line: string): void;
}

/** A JSON-RPC peer over newline-delimited JSON. Pure: the caller feeds it lines and gives it a writer. */
export class RpcPeer {
    private nextId = 1;
    private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; method: string }>();
    private readonly requestHandlers = new Map<string, RequestHandler>();
    private readonly notificationHandlers = new Map<string, NotificationHandler>();
    private closed = false;
    private readonly transport: RpcTransport;
    private readonly onLog: (message: string) => void;

    constructor(transport: RpcTransport, onLog: (message: string) => void = () => {}) {
        this.transport = transport;
        this.onLog = onLog;
    }

    onRequest(method: string, handler: RequestHandler): void {
        this.requestHandlers.set(method, handler);
    }

    onNotification(method: string, handler: NotificationHandler): void {
        this.notificationHandlers.set(method, handler);
    }

    request(method: string, params?: unknown): Promise<unknown> {
        if (this.closed) {
            return Promise.reject(new Error(`The Tauri core is gone (${method}).`));
        }
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject, method });
            this.send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
        });
    }

    notify(method: string, params?: unknown): void {
        if (!this.closed) {
            this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
        }
    }

    /** One line read from the core. */
    receive(line: string): void {
        const text = line.trim();
        if (!text) {
            return;
        }
        let message: RpcMessage;
        try {
            message = JSON.parse(text) as RpcMessage;
        } catch {
            this.onLog(`Ignored a line that is not JSON: ${text.slice(0, 200)}`);
            return;
        }
        if (typeof message.method === 'string') {
            if (message.id === undefined || message.id === null) {
                this.dispatchNotification(message.method, message.params);
            } else {
                void this.dispatchRequest(message.id, message.method, message.params);
            }
            return;
        }
        if (typeof message.id === 'number') {
            const waiter = this.pending.get(message.id);
            if (!waiter) {
                return;
            }
            this.pending.delete(message.id);
            if (message.error) {
                waiter.reject(new Error(message.error.message));
            } else {
                waiter.resolve(message.result);
            }
        }
    }

    /** The core went away: every pending request fails. */
    close(): void {
        this.closed = true;
        for (const waiter of this.pending.values()) {
            waiter.reject(new Error(`The Tauri core is gone (${waiter.method}).`));
        }
        this.pending.clear();
    }

    private dispatchNotification(method: string, params: unknown): void {
        const handler = this.notificationHandlers.get(method);
        if (!handler) {
            this.onLog(`No handler for the notification ${method}.`);
            return;
        }
        const failed = (error: unknown): void => this.onLog(`The notification ${method} failed: ${String(error)}`);
        try {
            const result = handler(params);
            if (result instanceof Promise) {
                result.catch(failed);
            }
        } catch (error) {
            failed(error);
        }
    }

    private async dispatchRequest(id: number | string, method: string, params: unknown): Promise<void> {
        const handler = this.requestHandlers.get(method);
        if (!handler) {
            this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}.` } });
            return;
        }
        try {
            const result = await handler(params);
            this.send({ jsonrpc: '2.0', id, result: result === undefined ? null : result });
        } catch (error) {
            this.send({ jsonrpc: '2.0', id, error: { code: -32000, message: errorText(error) } });
        }
    }

    private send(message: RpcMessage): void {
        this.transport.write(JSON.stringify(message));
    }
}

/** Splits a byte stream into lines without quadratic string growth. */
export class LineSplitter {
    private chunks: Buffer[] = [];
    private readonly onLine: (line: string) => void;

    constructor(onLine: (line: string) => void) {
        this.onLine = onLine;
    }

    push(chunk: Buffer): void {
        let start = 0;
        let index = chunk.indexOf(10);
        while (index >= 0) {
            this.chunks.push(chunk.subarray(start, index));
            this.onLine(Buffer.concat(this.chunks).toString('utf8'));
            this.chunks = [];
            start = index + 1;
            index = chunk.indexOf(10, start);
        }
        if (start < chunk.length) {
            this.chunks.push(chunk.subarray(start));
        }
    }
}
