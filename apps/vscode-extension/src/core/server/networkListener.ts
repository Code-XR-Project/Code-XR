import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import type { Duplex } from 'stream';
import { GeneratedHttpsCertificateManager } from './generatedHttpsCertificateManager';
import { buildTlsServerOptions } from './httpsTlsOptions';
import { PortManager } from './portManager';
import type { CoreContext } from '../host/hostPaths';

/**
 * A second door to a scene that is already served (#1151, `/code-xr vr`): an
 * HTTPS listener on every network interface that hands its requests and its
 * WebSocket upgrades to the scene's own HTTP server. The scene, its room and
 * the pages open on this computer stay as they are, and a headset joins them.
 *
 * It is HTTPS because WebXR needs a secure page, which plain HTTP is only on
 * this computer; and a listener of its own because the first one is bound to
 * 127.0.0.1 and a bound address cannot change.
 */
export interface NetworkListener {
    readonly port: number;
    close(): void;
}

export interface NetworkListenerOptions {
    readonly context: CoreContext;
    /** Where the search for a free port starts. */
    readonly fromPort: number;
    onRequest(request: http.IncomingMessage, response: http.ServerResponse): void;
    onUpgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): void;
}

const PORT_RANGE = 100;

export async function openNetworkListener(options: NetworkListenerOptions): Promise<NetworkListener> {
    const { certPath, keyPath } = await new GeneratedHttpsCertificateManager(options.context).ensureDefaultCertificatePair();
    const [cert, key] = await Promise.all([fs.promises.readFile(certPath, 'utf8'), fs.promises.readFile(keyPath, 'utf8')]);
    const port = await PortManager.findAvailablePort(options.fromPort, options.fromPort + PORT_RANGE);
    const server = https.createServer(buildTlsServerOptions(cert, key), options.onRequest);
    server.on('upgrade', options.onUpgrade);
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '0.0.0.0', () => {
            server.off('error', reject);
            resolve();
        });
    });
    return {
        port,
        close: () => {
            server.close(() => undefined);
            server.closeAllConnections();
        },
    };
}
