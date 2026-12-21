import path from 'node:path';
import fs from 'node:fs';
import type { RpcPeer } from './rpc.ts';
import { app, dialog, openIpc, type QuitEvent, type TauriBrowserWindow } from './tauriHost.ts';
import { secretsNoticeBox, type SecretsNotice } from './profileMigration.ts';
import { afterFirstWindow, startServices, stopServices, type BootOptions } from '../main/boot.ts';
import { withLocale } from '../main/displayLanguage.ts';
import { getLocale, type Locale } from '../shared/i18n/i18n.ts';
import { benchUrl } from '../main/bench.ts';
import { runTauriSmoke } from './smokeRun.ts';
import { log } from '../main/log.ts';
import { NATIVE_IPC_CHANNELS } from '../shared/nativeChannels.ts';
import { createNativeTerminalHost, listenToCoreTerminals } from './nativeTerminal.ts';
import { coreRecentFolders } from './nativeRecent.ts';
import { listenToCoreWorkspaces, mirrorWorkspacesToCore } from './nativeWorkspace.ts';
import { guardWindowClose } from '../main/unsavedGuard.ts';

/**
 * The sidecar's session (#482), loaded by index.ts once the window's policy
 * is with the core (#499): the IDE's services (src/main/boot.ts, about three
 * megabytes of bundled code that Node compiles and runs), the core's
 * terminals and workspaces, the page in the display language, then the smoke
 * run or the saved-keys message. The page loads meanwhile; its IPC calls wait
 * for `openIpc()`.
 */
export interface SessionStart {
    readonly peer: RpcPeer;
    readonly win: TauriBrowserWindow;
    /** What the core answered `window.attach` (the URL the window opened on), awaited here. */
    readonly attached: Promise<string>;
    readonly outDir: string;
    readonly argv: readonly string[];
    readonly origins: Set<string>;
    readonly isBench: boolean;
    readonly isSmoke: boolean;
    /** Where the core serves the renderer (index.ts). */
    readonly appOrigin: string;
    /** The app's cache folder, given by the core (the start-up language is remembered there). */
    readonly cacheDir: string | null;
    readonly secretsReady: Promise<void>;
    secretsNotice(): SecretsNotice | null;
}

/** The core opens the window in the language decided last time (src-tauri/src/locale.rs): keep it current. */
function rememberLocale(start: SessionStart, locale: Locale): void {
    if (!start.cacheDir || start.isBench || start.isSmoke) {
        return;
    }
    const file = path.join(start.cacheDir, 'startup-locale');
    try {
        if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() === locale) {
            return;
        }
        fs.mkdirSync(start.cacheDir, { recursive: true });
        fs.writeFileSync(file, `${locale}\n`);
    } catch (error) {
        log.warn(`Could not remember the display language: ${String(error)}`);
    }
}

export async function runSession(start: SessionStart): Promise<void> {
    const { peer, win, isSmoke } = start;
    // #14 / #534: closing with unsaved editors asks first. Its only caller went with the
    // old desktop shell (#491), so the Tauri IDE closed at once and lost the edits (#575).
    guardWindowClose(win);
    // #485: the terminals this side asked the core for (tasks, programs, agents' commands).
    listenToCoreTerminals(peer);
    // #485: the core keeps a copy of each window's folder for the channels it answers.
    mirrorWorkspacesToCore();
    const bootOptions: BootOptions = {
        outDir: start.outDir,
        argv: [...start.argv],
        origins: start.origins,
        isDevelopment: false,
        isSmoke,
        isBench: start.isBench,
        extensionHostPath: path.join(start.outDir, 'extensionHost', 'index.cjs'),
        // #485: the Rust core answers the workspace and terminal channels and owns the ptys.
        nativeChannels: NATIVE_IPC_CHANNELS,
        createTerminalHost: createNativeTerminalHost,
        createRecentFolders: coreRecentFolders,
    };
    const loadedUrl = await start.attached;
    // O3 (#505): the exit waits for the services to stop (capped).
    app.on('will-quit', (event: QuitEvent) => event.waitUntil(stopServices()));
    app.on('window-all-closed', () => app.quit());

    const services = await startServices(bootOptions);
    listenToCoreWorkspaces(peer, services.core);
    // CI13 (#405): the renderer reads its language from the URL, so it draws in it from the first paint.
    const url = benchUrl(withLocale(`${start.appOrigin}/index.html`, getLocale()), start.isBench, start.argv);
    rememberLocale(start, getLocale());
    if (loadedUrl && new URL(loadedUrl).href === new URL(url).href) {
        await win.webContents.whenLoaded();
    } else {
        log.info(`Reloading the window in the display language (${loadedUrl || 'no page'} -> ${url}).`);
        await win.webContents.whenLoaded();
        await win.loadURL(url);
    }
    log.info(`Window loaded from ${win.webContents.getURL()} (Tauri).`);
    await afterFirstWindow(win, services, bootOptions);
    // #499: the page's calls are answered once the folder it opens with is set (afterFirstWindow), here
    // and in the core (native.rs waits for this too). The sidecar used to be slower than the page, so
    // the folder was always open before the first call arrived; since the policy goes out first the page
    // can be faster, and its first calls (the folder, Search, Quick Open, the tab session) saw none.
    openIpc();
    if (isSmoke) {
        await runTauriSmoke(win, services, start.origins, [...start.argv]);
        return;
    }
    // Asked once (the marker records it): which keys to enter again, and why; whenever the keyring answers.
    void start.secretsReady.then(() => {
        const notice = start.secretsNotice();
        if (notice) {
            return dialog.showMessageBox(win, secretsNoticeBox(notice));
        }
        return undefined;
    }).catch((error: unknown) => log.warn(`The saved-keys message was not shown: ${String(error)}`));
}
