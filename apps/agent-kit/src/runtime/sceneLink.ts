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
 * which only the person's own account reads. One JSON line each way.
 */

export interface SceneLinkAddress {
    readonly path: string;
    readonly token: string;
}

/** What another chat asks: a tool of the plugin's server, as Claude Code called it. */
export interface SceneLinkRequest {
    readonly tool: string;
    readonly args: Record<string, unknown>;
}

/** Null when there is no scene here any more: who asks starts its own. */
export type SceneLinkAnswer = string | null;

const MAX_REQUEST_CHARS = 1_000_000;

function sameToken(given: unknown, token: string): boolean {
    const [a, b] = [Buffer.from(String(given)), Buffer.from(token)];
    return a.length === b.length && timingSafeEqual(a, b);
}

/** Everything until the first line break, or the end. */
function readLine(socket: net.Socket): Promise<string> {
    return new Promise((resolve) => {
        let text = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
            text += chunk;
            if (text.length > MAX_REQUEST_CHARS && !text.includes('\n')) {
                socket.destroy();
            } else if (text.includes('\n')) {
                resolve(text.slice(0, text.indexOf('\n')));
            }
        });
        socket.once('close', () => resolve(''));
        socket.on('error', () => resolve(''));
    });
}

export class SceneLink {
    private constructor(public readonly address: SceneLinkAddress, private readonly server: net.Server) {}

    public static async open(answer: (request: SceneLinkRequest) => Promise<SceneLinkAnswer>): Promise<SceneLink> {
        const name = `codexr-${randomBytes(8).toString('hex')}`;
        const address = {
            path: process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`),
            token: randomBytes(24).toString('hex'),
        };
        const server = net.createServer((socket) => {
            void (async () => {
                const line = await readLine(socket);
                try {
                    const { token, ...request } = JSON.parse(line) as SceneLinkRequest & { token: unknown };
                    if (sameToken(token, address.token)) {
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
        return new SceneLink(address, server);
    }

    public close(): void {
        this.server.close();
    }
}

/** Null when nobody answers there, or nothing is served there any more. An analysis may take minutes: only the connection says it is gone. */
export async function askSceneLink(address: SceneLinkAddress, request: SceneLinkRequest): Promise<SceneLinkAnswer> {
    const socket = net.connect(address.path);
    const line = readLine(socket);
    socket.write(`${JSON.stringify({ ...request, token: address.token })}\n`);
    try {
        const { answer } = JSON.parse(await line) as { answer?: unknown };
        return typeof answer === 'string' ? answer : null;
    } catch {
        return null;
    } finally {
        socket.destroy();
    }
}
