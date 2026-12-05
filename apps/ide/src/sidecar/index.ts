// First: from here on stdout carries only the JSON-RPC protocol.
import { writeProtocolLine } from './stdio.ts';
import path from 'node:path';
import { LineSplitter, RpcPeer } from './rpc.ts';
import fs from 'node:fs';
import { app, attachCore, coreRequest, dialog, handleInvoke, handleMenuClick, handlePermissionRequest, handleSceneMessage, handleWindowEvent, initTauriHost, keyringProblem, openIpc, safeStorage, TauriBrowserWindow } from './tauriHost.ts';
import { migrateSecrets, secretsNoticeBox, type SecretsMigrationHost, type SecretsNotice } from './profileMigration.ts';
import { handleWebviewRequest, startWebviewServing, wantsLoopbackWebviews } from './webviews.ts';
import { webviewFrameSources } from '../shared/extensionWebviewProtocol.ts';
import { useRealNodeRuntime } from '../main/nodeRuntime.ts';
import { afterFirstWindow, startServices, stopServices, type BootOptions } from '../main/boot.ts';
import { APP_ORIGIN, buildContentSecurityPolicy, trustedOrigins } from '../main/security.ts';
import { withLocale } from '../main/displayLanguage.ts';
import { getLocale, type Locale } from '../shared/i18n/i18n.ts';
import { BENCH_FLAG, benchUrl } from '../main/bench.ts';
import { SMOKE_FLAG } from '../main/smoke.ts';
import { runTauriSmoke } from './smokeRun.ts';
import { log } from '../main/log.ts';
import type { BrowserWindow } from '../main/host/desktop.ts';
import { NATIVE_IPC_CHANNELS } from '../shared/nativeChannels.ts';
import { createNativeTerminalHost, listenToCoreTerminals } from './nativeTerminal.ts';
import { coreRecentFolders } from './nativeRecent.ts';
import { listenToCoreWorkspaces, mirrorWorkspacesToCore } from './nativeWorkspace.ts';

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
// #489: the smoke run drives the real page from inside it (smokeRun.ts), as on Electron.
const isSmoke = argv.includes(SMOKE_FLAG);
const origins = new Set([...trustedOrigins(), TAURI_APP_ORIGIN]);
const bootOptions: BootOptions = {
    outDir: OUT_DIR,
    argv,
    origins,
    isDevelopment: false,
    isSmoke,
    isBench,
    extensionHostPath: path.join(OUT_DIR, 'extensionHost', 'index.cjs'),
    // #485: the Rust core answers the workspace and terminal channels and owns the ptys.
    nativeChannels: NATIVE_IPC_CHANNELS,
    createTerminalHost: createNativeTerminalHost,
    createRecentFolders: coreRecentFolders,
};

function connect(): RpcPeer {
    const peer = new RpcPeer({ write: writeProtocolLine }, (message) => log.warn(`[sidecar] ${message}`));
    peer.onRequest('ipc.invoke', handleInvoke);
    peer.onNotification('window.event', handleWindowEvent);
    peer.onNotification('scene.message', handleSceneMessage);
    peer.onNotification('menu.click', handleMenuClick);
    // #484: the core's codexr-webview scheme handler (Linux, macOS).
    peer.onRequest('webview.resolve', handleWebviewRequest);
    peer.onRequest('permission.request', handlePermissionRequest);
    peer.onNotification('app.secondInstance', () => {
        TauriBrowserWindow.getAllWindows()[0]?.focus();
    });
    peer.onNotification('app.quit', () => app.quit());
    // #485: the terminals this side asked the core for (tasks, programs, agents' commands).
    listenToCoreTerminals(peer);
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
    electronSecret: async () => {
        const answer = (await coreRequest('migration.electronSecretKey')) as { secret?: unknown; source?: unknown } | null;
        if (!answer || typeof answer.secret !== 'string') {
            throw new Error('the core gave no key');
        }
        log.info(`The Electron build's secret key was read from ${String(answer.source)}.`);
        return Buffer.from(answer.secret, 'base64');
    },
    canSeal: () => safeStorage.isEncryptionAvailable(),
    seal: (plain) => safeStorage.encryptString(plain),
    keyringProblem,
};

/** The core opens the window in the language decided last time (src-tauri/src/locale.rs): keep it current. */
function rememberLocale(locale: Locale): void {
    if (!cacheDir || isBench || isSmoke) {
        return;
    }
    const file = path.join(cacheDir, 'startup-locale');
    try {
        if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() === locale) {
            return;
        }
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(file, `${locale}\n`);
    } catch (error) {
        log.warn(`Could not remember the display language: ${String(error)}`);
    }
}

async function main(): Promise<void> {
    useRealNodeRuntime();
    const peer = connect();
    // #485: the core keeps a copy of each window's folder for the channels it answers.
    mirrorWorkspacesToCore();
    // The core opened the main window at launch: its page loads while the services
    // boot, its requests wait for the policy, and its IPC calls for openIpc().
    const win = TauriBrowserWindow.adopt(MAIN_WINDOW);
    // #484: extensions' webviews, on the core's scheme or (Windows) a loopback port; the page's frame-src follows.
    const webviewOrigins = await startWebviewServing(wantsLoopbackWebviews(process.platform, process.env), (message) => log.warn(message));
    const csp = buildContentSecurityPolicy({ extraConnectSources: TAURI_IPC_ORIGINS, frameSources: webviewFrameSources(webviewOrigins) });
    const [loadedUrl] = await Promise.all([win.attach(csp), initTauriHost()]);
    // #488: before any vault is read (startServices), the Electron build's sealed secrets move to the
    // keyring once; not in a benchmark or smoke run, which the core does not migrate either.
    const secretsNotice: SecretsNotice | null = isBench || isSmoke ? null : await migrateSecrets(app.getPath('userData'), migrationHost, (message) => log.warn(message));
    app.on('will-quit', stopServices);
    app.on('window-all-closed', () => app.quit());

    const services = await startServices(bootOptions);
    listenToCoreWorkspaces(peer, services.core);
    openIpc();
    // CI13 (#405): the renderer reads its language from the URL, so it draws in it from the first paint.
    const url = benchUrl(withLocale(`${TAURI_APP_ORIGIN}/index.html`, getLocale()), isBench);
    rememberLocale(getLocale());
    if (loadedUrl && new URL(loadedUrl).href === new URL(url).href) {
        await win.webContents.whenLoaded();
    } else {
        log.info(`Reloading the window in the display language (${loadedUrl || 'no page'} -> ${url}).`);
        await win.webContents.whenLoaded();
        await win.loadURL(url);
    }
    log.info(`Window loaded from ${win.webContents.getURL()} (Tauri).`);
    // The shared boot is typed against the seam's Electron types; tauriHost implements the subset it uses.
    await afterFirstWindow(win as unknown as BrowserWindow, services, bootOptions);
    if (isSmoke) {
        await runTauriSmoke(win, services, origins, argv);
        return;
    }
    if (secretsNotice) {
        // Asked once (the marker records it): which keys to enter again, and why.
        void dialog.showMessageBox(win, secretsNoticeBox(secretsNotice)).catch((error: unknown) => log.warn(`The saved-keys message was not shown: ${String(error)}`));
    }
}

main().catch((error: unknown) => {
    log.error('Sidecar start-up failed.', error);
    app.exit(1);
});
