import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * One scene per project (#1188): the process that serves it answers the other
 * chats of the project here, so `/code-xr` in any of them uses that scene
 * instead of starting another on the next port. A Unix socket (a named pipe on
 * Windows) of this computer; its address and token are in the scene record,
 * which only the person's own account reads. One JSON line each way, and before
 * the answer one that says the request was read: an analysis may take minutes,
 * but a process that says nothing at all is suspended or hangs (#1263).
 */

export interface SceneLinkAddress {
    readonly path: string;
    readonly token: string;
    /** It says at once that it read a request; one from before #1263 does not. */
    readonly acks?: true;
}

/** What another chat asks: a tool of the plugin's server, as Claude Code called it. */
export interface SceneLinkRequest {
    readonly tool: string;
    readonly args: Record<string, unknown>;
}

/** Null when there is no scene here any more: who asks starts its own. */
export type SceneLinkAnswer = string | null;

const MAX_REQUEST_CHARS = 1_000_000;

/** How long a process that is well takes, at the very most, to say it read a request. */
const ACK_MS = 3000;

/** Nobody attends the link, and its process is still there. */
export class SilentLinkError extends Error {}

function sameToken(given: unknown, token: string): boolean {
    const [a, b] = [Buffer.from(String(given)), Buffer.from(token)];
    return a.length === b.length && timingSafeEqual(a, b);
}

/** The lines that arrive, one per call; '' once there are no more. */
function lineReader(socket: net.Socket): () => Promise<string> {
    let text = '';
    let closed = false;
    let wake = (): void => undefined;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > MAX_REQUEST_CHARS && !text.includes('\n')) {
            socket.destroy();
        }
        wake();
    });
    socket.on('error', () => undefined);
    socket.once('close', () => {
        closed = true;
        wake();
    });
    return async () => {
        while (!text.includes('\n') && !closed) {
            await new Promise<void>((resolve) => { wake = resolve; });
        }
        const end = text.indexOf('\n');
        const line = end < 0 ? '' : text.slice(0, end);
        text = end < 0 ? '' : text.slice(end + 1);
        return line;
    };
}

const TOUCH_MS = 3600 * 1000;

/** The names of the sockets below. */
export const LINK_SOCKET = /^codexr-[0-9a-f]{16}\.sock$/;

export class SceneLink {
    private touching: NodeJS.Timeout | undefined;

    private constructor(public readonly address: SceneLinkAddress, private readonly server: net.Server) {}

    public static async open(answer: (request: SceneLinkRequest) => Promise<SceneLinkAnswer>): Promise<SceneLink> {
        const name = `codexr-${randomBytes(8).toString('hex')}`;
        const address = {
            path: process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`),
            token: randomBytes(24).toString('hex'),
            acks: true as const,
        };
        const server = net.createServer((socket) => {
            void (async () => {
                const line = await lineReader(socket)();
                try {
                    const { token, acks, ...request } = JSON.parse(line) as SceneLinkRequest & { token: unknown; acks?: unknown };
                    if (sameToken(token, address.token)) {
                        // Only for who knows of it: an older one takes the first line for the answer.
                        if (acks === true) {
                            socket.write('{}\n');
                        }
                        socket.end(`${JSON.stringify({ answer: await answer(request) })}\n`);
                        return;
                    }
                } catch {
                    // Not a request of ours, or it failed: no answer.
                }
                socket.destroy();
            })();
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(address.path, resolve);
        });
        if (process.platform !== 'win32') {
            await fs.promises.chmod(address.path, 0o600);
        }
        server.unref();
        const link = new SceneLink(address, server);
        // Systems clean what is old in the temporary folder.
        link.touching = process.platform === 'win32' ? undefined : setInterval(() => {
            const now = new Date();
            fs.promises.utimes(address.path, now, now).catch(() => undefined);
        }, TOUCH_MS).unref();
        return link;
    }

    public close(): void {
        clearInterval(this.touching);
        this.server.close();
    }
}

/**
 * Null when nobody answers there, or nothing is served there any more. Once
 * the request was read, only the connection says it is gone: an analysis may
 * take minutes. Rejects with a SilentLinkError when it is not even read.
 */
export async function askSceneLink(address: SceneLinkAddress, request: SceneLinkRequest, ackMs = ACK_MS): Promise<SceneLinkAnswer> {
    const socket = net.connect(address.path);
    const readLine = lineReader(socket);
    const { acks } = address;
    socket.write(`${JSON.stringify({ ...request, token: address.token, ...(acks ? { acks } : {}) })}\n`);
    let silent = false;
    const timer = acks && setTimeout(() => {
        silent = true;
        socket.destroy();
    }, ackMs);
    try {
        if (acks) {
            await readLine();
            clearTimeout(timer);
            if (silent) {
                throw new SilentLinkError(`Nobody attends ${address.path}.`);
            }
        }
        const { answer } = JSON.parse(await readLine() || '{}') as { answer?: unknown };
        return typeof answer === 'string' ? answer : null;
    } finally {
        socket.destroy();
    }
}
