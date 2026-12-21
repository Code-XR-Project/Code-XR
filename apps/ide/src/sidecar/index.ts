// First: from here on stdout carries only the JSON-RPC protocol.
import { writeProtocolLine } from './stdio.ts';
import path from 'node:path';
import { LineSplitter, RpcPeer } from './rpc.ts';
import { app, attachCore, coreRequest, handleInvoke, handleMenuClick, handleNotificationClick, handlePermissionRequest, handleSceneMessage, handleWindowEvent, keyringProblem, safeStorage, startSecrets, TauriBrowserWindow } from './tauriHost.ts';
import type { SecretsMigrationHost, SecretsNotice } from './profileMigration.ts';
import { handleWebviewRequest, startWebviewServing, wantsLoopbackWebviews } from './webviews.ts';
import { webviewFrameSources } from '../shared/extensionWebviewProtocol.ts';
import { APP_ORIGIN, buildContentSecurityPolicy, trustedOrigins } from '../main/security.ts';
import { briefingScriptHash } from '../main/analysis/briefingService.ts';
import { BENCH_FLAG } from '../main/bench.ts';
import { SMOKE_FLAG } from '../main/smoke.ts';
import { log, startLogFile } from '../main/log.ts';
import { installCrashGuard } from './crashGuard.ts';
import { handlePreviewMessage } from '../main/preview/previewService.ts';

/**
 * The Node sidecar (#482, epic #477).
 *
 * The Rust core (apps/ide/src-tauri) starts it as `node out/sidecar/index.cjs
 * <the app's arguments>` and talks to it in JSON-RPC over stdio (rpc.ts). It
 * boots the IDE's services (src/main/boot.ts), with the desktop host
 * answered by the core (tauriHost.ts), asks the core for the main window,
 * and serves every `window.codexr` call the core forwards. It runs on a real
 * Node, which its Node children (extension host, MCP server, agents) reuse.
 *
 * #499: this entry holds only what the window's policy needs (the core serves
 * no page before it has it); the services, in session.ts and its own chunk,
 * are loaded once the policy is sent, while the core serves the page. Loaded
 * first, they kept the page waiting for Node to compile and run them, about
 * 100 ms on Linux.
 */

// O1 (#503): an error nobody caught is logged (terminal, Output panel) instead of ending the app.
installCrashGuard(process, (message, error) => log.error(message, error));

// out/sidecar/index.cjs, beside out/main, out/extensionHost and out/renderer.
const OUT_DIR = path.resolve(__dirname, '..');
const MAIN_WINDOW = 'main';

/**
 * Where the core serves the renderer: `codexr://app/` on Linux and macOS;
 * WebView2 reaches custom schemes as `http://codexr.localhost/`.
 */
const TAURI_APP_ORIGIN = process.platform === 'win32' ? 'http://codexr.localhost' : APP_ORIGIN;
/** Tauri's IPC goes through its own scheme (`ipc://localhost`, `http://ipc.localhost` on Windows). */
const TAURI_IPC_ORIGINS = ['ipc:', 'http://ipc.localhost'];

const argv = process.argv;
const isBench = argv.includes(BENCH_FLAG);
// #489: the smoke run drives the real page from inside it (smokeRun.ts, run by session.ts).
const isSmoke = argv.includes(SMOKE_FLAG);
const origins = new Set([...trustedOrigins(), TAURI_APP_ORIGIN]);

function connect(): RpcPeer {
    const peer = new RpcPeer({ write: writeProtocolLine }, (message) => log.warn(`[sidecar] ${message}`));
    peer.onRequest('ipc.invoke', handleInvoke);
    peer.onNotification('window.event', handleWindowEvent);
    peer.onNotification('scene.message', handleSceneMessage);
    // #949: the local preview's loads, refused navigations and its picker's one message (src-tauri/src/preview.rs).
    peer.onNotification('preview.message', (params) => {
        void handlePreviewMessage(params);
    });
    peer.onNotification('menu.click', handleMenuClick);
    // #484: the core's codexr-webview scheme handler (Linux, macOS).
    peer.onRequest('webview.resolve', handleWebviewRequest);
    peer.onRequest('permission.request', handlePermissionRequest);
    peer.onNotification('app.secondInstance', () => {
        TauriBrowserWindow.getAllWindows()[0]?.focus();
    });
    peer.onNotification('app.quit', () => app.quit());
    // #523: a click on an agent's system notification.
    peer.onNotification('notification.click', handleNotificationClick);
    const splitter = new LineSplitter((line) => peer.receive(line));
    process.stdin.on('data', (chunk: Buffer) => splitter.push(chunk));
    // The core is gone: so is the app.
    process.stdin.on('end', () => {
        peer.close();
        app.exit(0);
    });
    attachCore(peer);
    return peer;
}

/**
 * The app's cache folder, given by the core, with the V8 compile cache it
 * also gave this process. Both are taken out of the environment at once, so
 * no child (terminals, the extension host, agents) inherits them.
 */
const cacheDir = process.env['CODEXR_CACHE_DIR'] ?? null;
delete process.env['CODEXR_CACHE_DIR'];
delete process.env['NODE_COMPILE_CACHE'];
// #506: the app's log folder, given by the core: the log file there is what its fatal dialog points at.
const logDir = process.env['CODEXR_LOG_DIR'];
delete process.env['CODEXR_LOG_DIR'];
if (logDir) {
    startLogFile(logDir);
}

/** #488: the profile migration's secrets step, over the core and the Tauri cipher. */
const migrationHost: SecretsMigrationHost = {
    platform: process.platform,
    readMarker: async () => {
        const marker = await coreRequest('migration.get');
        return marker && typeof marker === 'object' ? (marker as Record<string, unknown>) : {};
    },
    record: async (step, value) => {
        await coreRequest('migration.record', { step, value });
    },
    legacySecret: async () => {
        const answer = (await coreRequest('migration.legacySecretKey')) as { secret?: unknown; source?: unknown } | null;
        if (!answer || typeof answer.secret !== 'string') {
            throw new Error('the core gave no key');
        }
        log.info(`The earlier builds' secret key was read from ${String(answer.source)}.`);
        return Buffer.from(answer.secret, 'base64');
    },
    canSeal: () => safeStorage.isEncryptionAvailable(),
    seal: (plain) => safeStorage.encryptString(plain),
    keyringProblem,
};

async function main(): Promise<void> {
    const peer = connect();
    // The core opened the main window at launch: its page loads while the services
    // boot, its requests wait for the policy, and its IPC calls for openIpc().
    const win = TauriBrowserWindow.adopt(MAIN_WINDOW);
    // #484: extensions' webviews, on the core's scheme or (Windows) a loopback port; the page's frame-src follows.
    const webviewOrigins = await startWebviewServing(wantsLoopbackWebviews(process.platform, process.env), (message) => log.warn(message));
    // #646: the Project Briefing's sandboxed srcdoc page inherits this policy; its one script is allowed by hash.
    const csp = buildContentSecurityPolicy({ extraConnectSources: TAURI_IPC_ORIGINS, frameSources: webviewFrameSources(webviewOrigins), scriptHashes: [briefingScriptHash()] });
    // #498: the keyring is asked in the background, never on the way to the window's folder: a Secret
    // Service that does not answer (25 s on D-Bus) held the sidecar back, so the folder was not set and
    // Search, Quick Open, the tab session and terminal links failed. #488: once the key is known, the
    // earlier builds' sealed secrets move to it, before any vault reads or writes them (KeyVault waits
    // for the store to be ready, then reads its file again); not in a benchmark or smoke run, which the
    // core does not migrate either. Without a keyring nothing moves and a later start tries again.
    let secretsNotice: SecretsNotice | null = null;
    const secretsReady = startSecrets(async () => {
        if (!isBench && !isSmoke) {
            const { migrateSecrets } = await import('./profileMigration.ts');
            secretsNotice = await migrateSecrets(app.getPath('userData'), migrationHost, (message) => log.warn(message));
        }
    });
    // The policy goes to the core now: from here on it serves the page.
    const attached = win.attach(csp);
    // Awaited by the session; a refusal meanwhile is not an unhandled rejection (it would end the process).
    attached.catch(() => undefined);
    // #499: the services load while it does (a turn of the event loop first, so the request is written).
    await new Promise((resolve) => setImmediate(resolve));
    const { runSession } = await import('./session.ts');
    await runSession({
        peer, win, attached, outDir: OUT_DIR, argv, origins, isBench, isSmoke, appOrigin: TAURI_APP_ORIGIN, cacheDir, secretsReady,
        secretsNotice: () => secretsNotice,
    });
}

main().catch((error: unknown) => {
    log.error('Sidecar start-up failed.', error);
    app.exit(1);
});
