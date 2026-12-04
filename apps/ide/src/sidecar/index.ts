// First: from here on stdout carries only the JSON-RPC protocol.
import { writeProtocolLine } from './stdio.ts';
import path from 'node:path';
import { LineSplitter, RpcPeer } from './rpc.ts';
import { app, attachCore, handleInvoke, handleWindowEvent, initTauriHost, TauriBrowserWindow } from './tauriHost.ts';
import { useRealNodeRuntime } from '../main/nodeRuntime.ts';
import { afterFirstWindow, startServices, stopServices, type BootOptions } from '../main/boot.ts';
import { APP_ORIGIN, buildContentSecurityPolicy, trustedOrigins } from '../main/security.ts';
import { withLocale } from '../main/displayLanguage.ts';
import { getLocale } from '../shared/i18n/i18n.ts';
import { BENCH_FLAG, benchUrl } from '../main/bench.ts';
import { SMOKE_FLAG } from '../main/smoke.ts';
import { log } from '../main/log.ts';
import type { BrowserWindow } from '../main/host/desktop.ts';

/**
 * The Node sidecar of the Tauri build (#482, epic #477).
 *
 * The Rust core (apps/ide/src-tauri) starts it as `node out/sidecar/index.cjs
 * <the app's arguments>` and talks to it in JSON-RPC over stdio (rpc.ts). It
 * boots the same services as Electron's main process (src/main/boot.ts),
 * with the desktop seam answered by the core (tauriHost.ts), asks the core
 * for the main window, and serves every `window.codexr` call the core
 * forwards. It runs on a real Node, so its children need no
 * ELECTRON_RUN_AS_NODE.
 */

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
const origins = new Set([...trustedOrigins(), TAURI_APP_ORIGIN]);
const bootOptions: BootOptions = {
    outDir: OUT_DIR,
    argv,
    origins,
    isDevelopment: false,
    // The smoke run drives the window with executeJavaScript: it moves into the renderer in R11.
    isSmoke: false,
    isBench,
    extensionHostPath: path.join(OUT_DIR, 'extensionHost', 'index.cjs'),
};

function connect(): RpcPeer {
    const peer = new RpcPeer({ write: writeProtocolLine }, (message) => log.warn(`[sidecar] ${message}`));
    peer.onRequest('ipc.invoke', handleInvoke);
    peer.onNotification('window.event', handleWindowEvent);
    peer.onNotification('app.secondInstance', () => {
        TauriBrowserWindow.getAllWindows()[0]?.focus();
    });
    peer.onNotification('app.quit', () => app.quit());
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

async function main(): Promise<void> {
    if (argv.includes(SMOKE_FLAG)) {
        log.warn('The smoke run is not yet on Tauri (R11): starting a normal session.');
    }
    useRealNodeRuntime();
    connect();
    await initTauriHost();
    app.on('will-quit', stopServices);
    app.on('window-all-closed', () => app.quit());

    const services = await startServices(bootOptions);
    const csp = buildContentSecurityPolicy({ extraConnectSources: TAURI_IPC_ORIGINS });
    const win = await TauriBrowserWindow.open(MAIN_WINDOW, {
        // CI13 (#405): the renderer reads its language from the URL, so it draws in it from the first paint.
        url: benchUrl(withLocale(`${TAURI_APP_ORIGIN}/index.html`, getLocale()), isBench),
        title: 'Code-XR',
        width: 1280,
        height: 800,
        minWidth: 640,
        minHeight: 400,
        show: true,
        csp,
    });
    log.info(`Window loaded from ${win.webContents.getURL()} (Tauri).`);
    // The shared boot is typed against the seam's Electron types; tauriHost implements the subset it uses.
    await afterFirstWindow(win as unknown as BrowserWindow, services, bootOptions);
}

main().catch((error: unknown) => {
    log.error('Sidecar start-up failed.', error);
    app.exit(1);
});
