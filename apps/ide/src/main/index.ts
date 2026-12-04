import { app, BrowserWindow, nativeTheme } from './host/desktop.ts';
import fs from 'node:fs';
import path from 'node:path';
import { applyProcessHardening } from './hardening.ts';
import { registerAppSchemeAsPrivileged, serveRenderer } from './appProtocol.ts';
import { serveWebviews } from './extensions/webviewServer.ts';
import { createMainWindow } from './window.ts';
import { withLocale } from './displayLanguage.ts';
import { getLocale } from '../shared/i18n/i18n.ts';
import { runSmoke, SMOKE_FLAG, SMOKE_RESULT_PREFIX } from './smoke.ts';
import { BENCH_FLAG, benchUrl } from './bench.ts';
import { probeProgramInput } from './smokeProgramInput.ts';
import { APP_ORIGIN, trustedOrigins } from './security.ts';
import { log } from './log.ts';
import { appIconPath } from './appIcon.ts';
import { afterFirstWindow, startServices, stopServices, type BootOptions } from './boot.ts';

// Layout of the build output (see scripts/build.mjs): out/main/index.cjs is
// this file, next to out/preload/index.cjs and out/renderer/.
const OUT_DIR = path.resolve(__dirname, '..');
const PRELOAD_PATH = path.join(OUT_DIR, 'preload', 'index.cjs');
/**
 * #259: the extension host, a Node child process per window. Installers
 * unpack it from the asar archive (electron-builder.config.cjs) so it runs
 * from a real file, like the TypeScript language server.
 */
const EXTENSION_HOST_PATH = unpackedPath(path.join(OUT_DIR, 'extensionHost', 'index.cjs'));
const RENDERER_DIR = path.join(OUT_DIR, 'renderer');

// The dev server is honoured only from an unpackaged build, so an installed
// IDE can never be pointed at another origin through the environment.
const devServerUrl = app.isPackaged ? undefined : process.env.CODEXR_IDE_DEV_SERVER_URL || undefined;
const devServerOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
const isDevelopment = devServerUrl !== undefined;
const isSmoke = process.argv.includes(SMOKE_FLAG);
const isBench = process.argv.includes(BENCH_FLAG);

const origins = trustedOrigins(devServerOrigin);
const bootOptions: BootOptions = { outDir: OUT_DIR, argv: process.argv, origins, isDevelopment, isSmoke, isBench, extensionHostPath: EXTENSION_HOST_PATH };

registerAppSchemeAsPrivileged();
applyProcessHardening(origins, devServerOrigin);

if (!isSmoke && !isBench && !app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        const [win] = BrowserWindow.getAllWindows();
        if (win) {
            if (win.isMinimized()) { win.restore(); }
            win.focus();
        }
    });
    app.whenReady().then(start).catch((error: unknown) => {
        log.error('Startup failed.', error);
        app.exit(1);
    });
}

app.on('will-quit', stopServices);

async function start(): Promise<void> {
    nativeTheme.themeSource = 'system';
    if (!isDevelopment) {
        serveRenderer(RENDERER_DIR);
    }
    // #261: extensions' webviews, in development too (the dev server serves only the workbench).
    serveWebviews();
    // macOS shows the dock icon, not the window's: the Code-XR logo there too.
    app.dock?.setIcon(appIconPath());
    const services = await startServices(bootOptions);

    const win = await openMainWindow();
    log.info(`Window loaded from ${win.webContents.getURL()}${isDevelopment ? ' (dev server)' : ''}.`);
    await afterFirstWindow(win, services, bootOptions);

    if (isSmoke) {
        const smoke = await runSmoke(win, origins);
        const programInput = await probeProgramInput(services.terminals, win.webContents, app.getPath('temp'));
        const inputFailures = programInput.filter((run) => !run.answered && !(run.name === 'node-in-ide' && process.platform === 'win32')).map((run) => `typing did not reach a program run in a terminal (${run.name}): ${JSON.stringify(run)}`);
        const result = { ...smoke, ok: smoke.ok && inputFailures.length === 0, failures: [...smoke.failures, ...inputFailures], programInput };
        process.stdout.write(`${SMOKE_RESULT_PREFIX}${JSON.stringify(result)}\n`);
        await services.terminals.killAll();
        await services.languageServers.stopAll();
        app.exit(result.ok ? 0 : 1);
        return;
    }

    app.on('activate', () => {
        // macOS: re-open a window when the dock icon is clicked and none is open.
        if (BrowserWindow.getAllWindows().length === 0) {
            void openMainWindow();
        }
    });
}

function openMainWindow(): Promise<BrowserWindow> {
    return createMainWindow({
        preloadPath: PRELOAD_PATH,
        // CI13 (#405): the renderer reads its language from the URL, so it draws in it from the first paint.
        url: benchUrl(withLocale(devServerUrl ?? `${APP_ORIGIN}/index.html`, getLocale()), isBench),
        show: !isSmoke,
    });
}

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

/** The `app.asar.unpacked` copy of a file of the archive, when there is one. */
function unpackedPath(file: string): string {
    const unpacked = file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    return unpacked !== file && fs.existsSync(unpacked) ? unpacked : file;
}
