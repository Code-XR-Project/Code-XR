import type { ChildProcess } from 'child_process';
import * as http from 'http';
import { withCloudflaredOutput } from './remoteAccessModel';

/** cloudflared runs, but its Quick Tunnel has no address that can be read: another one may (#1184). */
export class NoTunnelAddressError extends Error {}

const LIMIT_MS = 30_000;
/** A tunnel that connected has had its address for a while: waiting longer brings nothing. */
const AFTER_CONNECTED_MS = 4000;
const ASK_EVERY_MS = 500;
/** What is kept of the output, for the error. */
const KEPT_OUTPUT = 4000;

const HOST = /^[a-z0-9-]+\.trycloudflare\.com$/i;

/** The address cloudflared itself gives on its local metrics port, or null. */
function askCloudflared(port: string): Promise<string | null> {
    return new Promise((resolve) => {
        const request = http.get({ host: '127.0.0.1', port, path: '/quicktunnel', agent: false, timeout: ASK_EVERY_MS }, (response) => {
            let text = '';
            response.on('data', (chunk: Buffer) => { text += chunk.toString('utf8'); });
            response.on('end', () => {
                try {
                    const { hostname } = JSON.parse(text) as { hostname?: unknown };
                    resolve(typeof hostname === 'string' && HOST.test(hostname) ? `https://${hostname}` : null);
                } catch {
                    resolve(null);
                }
            });
        });
        request.once('timeout', () => request.destroy());
        request.once('close', () => resolve(null));
        request.once('error', () => resolve(null));
    });
}

/**
 * The public address of the Quick Tunnel `child` opens: read from what it
 * prints, and asked to its local metrics server in case that was missed.
 */
export function quickTunnelAddress(child: ChildProcess): Promise<string> {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        let output = '';
        let connectedAt = 0;
        let metricsPort: string | undefined;
        const finish = (end: () => void): void => {
            clearInterval(timer);
            child.stdout?.off('data', inspect);
            child.stderr?.off('data', inspect);
            child.off('error', failed);
            child.off('exit', exited);
            end();
        };
        const failed = (error: Error): void => finish(() => reject(error));
        const exited = (): void => failed(new Error(withCloudflaredOutput('cloudflared exited before publishing the link.', output)));
        const inspect = (chunk: Buffer): void => {
            // Searched before it is cut: a busy computer reads the address and all that follows in one piece.
            const seen = output + chunk.toString('utf8');
            output = seen.slice(-KEPT_OUTPUT);
            metricsPort ??= /metrics server on 127\.0\.0\.1:(\d+)\/metrics/.exec(seen)?.[1];
            if (!connectedAt && seen.includes('Registered tunnel connection')) {
                connectedAt = Date.now();
            }
            // `api.` is the service that gives the addresses.
            const address = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i.exec(seen)?.[0];
            if (address) {
                finish(() => resolve(address));
            }
        };
        const timer = setInterval(() => {
            if (metricsPort) {
                void askCloudflared(metricsPort).then((address) => { if (address) { finish(() => resolve(address)); } });
            }
            const now = Date.now();
            if (now - started > LIMIT_MS || (connectedAt && now - connectedAt > AFTER_CONNECTED_MS)) {
                failed(new NoTunnelAddressError(withCloudflaredOutput('Cloudflare gave no address for the link.', output)));
            }
        }, ASK_EVERY_MS);
        child.stdout?.on('data', inspect);
        child.stderr?.on('data', inspect);
        child.once('error', failed);
        child.once('exit', exited);
    });
}
