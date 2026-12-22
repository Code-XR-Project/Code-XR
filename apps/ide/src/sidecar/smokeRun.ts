import { app, coreRequest, dialog, type TauriBrowserWindow } from './tauriHost.ts';
import { messageBoxRequest, type MessageBoxOptions } from './messageBox.ts';
import { runSmoke, SMOKE_RESULT_PREFIX } from '../main/smoke.ts';
import { probeProgramInput, withProgramInput, type SmokeRunResult } from '../main/smokeProgramInput.ts';
import { answerVsixDialogs, evaluateVsix, VSIX_PROBE, VSIX_RESULT_PREFIX, vsixArgument, type VsixProbe } from '../main/vsixProbe.ts';
import type { BootedServices } from '../main/boot.ts';
import { log } from '../main/log.ts';
import { installRootFor } from '../main/installRoot.ts';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * The smoke run (R11 #489). The probes of src/main/smoke.ts, run inside the
 * real page: `executeJavaScript` on Tauri
 * has the core evaluate a wrapper whose answer the page's bridge sends back
 * (shared/webviewEval.ts), so nothing needs WebDriver, which macOS lacks.
 * Then what only the Rust core can tell (`host.smoke.native`): the native
 * menu (R9), the message box path without a blocking dialog (R9), and that
 * the profile migration left no trace (R10). The verdict goes out as one
 * `CODEXR_SMOKE_RESULT` line on the core's stdout, like the benchmark's.
 *
 * With `--codexr-smoke-vsix=<file>` it runs the Code-XR extension check
 * instead (main/vsixProbe.ts): `CODEXR_VSIX_RESULT`.
 */

/** The message box the native probe has the core parse (never shown): four buttons, Cancel last. */
export const NATIVE_PROBE_MESSAGE_BOX: MessageBoxOptions = { type: 'question', message: 'Code-XR smoke run', buttons: ['Alpha', 'Beta', 'Gamma', 'Cancel'], defaultId: 0 };

/** The top-level menus every OS has (the smoke run is in English). */
const REQUIRED_MENUS = ['File', 'Edit', 'View', 'Help'];

export interface NativeProbe {
    readonly menu: readonly string[];
    readonly messageBox: { readonly buttons?: readonly string[]; readonly defaultId?: number | null; readonly cancelId?: number; readonly nativeReady: boolean; readonly error?: string };
    readonly migration: { readonly marker: unknown; readonly markerWritten: boolean; readonly localStorageScript: boolean };
    /** #489: each theme the core applied (with what WebView2's profiles read back) and the state now (src-tauri/src/theme.rs). */
    readonly theme?: unknown;
}

const THEME_FAILURE = 'the theme picker did not switch the theme';

/** Pure: a failed theme check carries what the core did, so the log says which side did not follow (#489). */
export function withThemeReport(failures: readonly string[], native: NativeProbe | null): string[] {
    return failures.map((failure) => (failure.startsWith(THEME_FAILURE) ? `${failure}; the core: ${JSON.stringify(native?.theme ?? 'no report')}` : failure));
}

/**
 * What the sidecar runs on and finds (R12 #490): smoke.mjs --installed checks that an
 * installed IDE runs on the Node it ships and finds the resources it ships.
 */
export interface RuntimeProbe {
    readonly node: string;
    readonly version: string;
    readonly packaged: boolean;
    /** The installed IDE's resource folder (CODEXR_RESOURCES), null unpackaged. */
    readonly resources: string | null;
    readonly installRoot: string;
    /** The entries of INSTALLED_ENTRIES missing under installRoot. */
    readonly missing: readonly string[];
    /** Whether the TypeScript language server and tsserver resolve from the app folder. */
    readonly typescriptServer: boolean;
}

/** What the extension's core and the sidecar read from the install root (the installers' resource folder, tauriBundle.mjs). */
export const INSTALLED_ENTRIES = ['dist/code_analysis', 'dist/speech/recognizerEngine.js', 'dist/speech/voiceEngine.js', 'templates', 'examples', 'resources/icon.png', 'test/vendor/scene-libraries'];

export function probeRuntime(): RuntimeProbe {
    // appIcon.ts's installRoot(), from the same inputs (it imports the desktop seam, which the tests cannot).
    const root = installRootFor(app.isPackaged, process.env['CODEXR_RESOURCES'] || undefined, __dirname);
    let typescriptServer = false;
    try {
        const appRequire = createRequire(path.join(app.getAppPath(), 'package.json'));
        appRequire.resolve('typescript-language-server/lib/cli.mjs');
        appRequire.resolve('typescript/lib/tsserver.js');
        typescriptServer = true;
    } catch {
        typescriptServer = false;
    }
    return {
        node: process.execPath,
        version: process.version,
        packaged: app.isPackaged,
        resources: process.env['CODEXR_RESOURCES'] || null,
        installRoot: root,
        missing: INSTALLED_ENTRIES.filter((entry) => !fs.existsSync(path.join(root, entry))),
        typescriptServer,
    };
}

export interface TauriSmokeResult extends SmokeRunResult {
    readonly shell: 'tauri';
    readonly native: NativeProbe | null;
    readonly runtime: RuntimeProbe;
}

/** Pure: what the native probe must show. */
export function evaluateNativeProbe(probe: NativeProbe | null): string[] {
    if (!probe) {
        return ['the core did not answer the native probe'];
    }
    const failures: string[] = [];
    const missing = REQUIRED_MENUS.filter((name) => !probe.menu.includes(name));
    if (missing.length > 0) {
        failures.push(`the application menu lacks ${missing.join(', ')} (got ${JSON.stringify(probe.menu)})`);
    }
    const box = probe.messageBox;
    if (box.error || JSON.stringify(box.buttons) !== JSON.stringify(NATIVE_PROBE_MESSAGE_BOX.buttons) || box.cancelId !== 3 || box.defaultId !== 0) {
        failures.push(`the core did not read the message box as messageBox.ts documents (${JSON.stringify(box)})`);
    }
    if (!box.nativeReady) {
        failures.push('the OS message box is not available to the core');
    }
    const marker = probe.migration.marker;
    const markerEmpty = marker !== null && typeof marker === 'object' && Object.keys(marker).length === 0;
    if (!markerEmpty || probe.migration.markerWritten || probe.migration.localStorageScript) {
        failures.push(`the smoke run touched the profile migration (${JSON.stringify(probe.migration)})`);
    }
    return failures;
}

/** One result line on the core's stdout; through the stderr copy of `CODEXR_` lines if the core cannot. */
async function printResult(line: string): Promise<void> {
    try {
        await coreRequest('stdout.line', { line });
    } catch (error) {
        log.warn(`The core did not print the result line (${String(error)}): sending it through stderr.`);
        process.stdout.write(`${line}\n`);
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

export async function runTauriSmoke(win: TauriBrowserWindow, services: BootedServices, origins: ReadonlySet<string>, argv: readonly string[]): Promise<void> {
    const vsix = vsixArgument(argv);
    let ok: boolean;
    let line: string;
    if (vsix) {
        answerVsixDialogs(dialog, vsix);
        const probe = (await win.webContents.executeJavaScript(VSIX_PROBE).catch((error: unknown) => {
            log.error('The extension probe did not run.', error);
            return null;
        })) as VsixProbe | null;
        const result = evaluateVsix(probe, process.platform);
        ok = result.ok;
        line = `${VSIX_RESULT_PREFIX}${JSON.stringify(result)}`;
    } else {
        const smoke = await runSmoke(win, origins);
        const programInput = await probeProgramInput(services.terminals, win.webContents, app.getPath('temp'));
        const native = (await coreRequest('smoke.native', { messageBox: messageBoxRequest(null, NATIVE_PROBE_MESSAGE_BOX) }).catch((error: unknown) => {
            log.error('The native probe failed.', error);
            return null;
        })) as NativeProbe | null;
        const combined = withProgramInput(smoke, programInput);
        const nativeFailures = evaluateNativeProbe(native);
        const result: TauriSmokeResult = { ...combined, ok: combined.ok && nativeFailures.length === 0, failures: [...withThemeReport(combined.failures, native), ...nativeFailures], shell: 'tauri', native, runtime: probeRuntime() };
        ok = result.ok;
        line = `${SMOKE_RESULT_PREFIX}${JSON.stringify(result)}`;
    }
    await printResult(line);
    await services.terminals.killAll();
    await services.languageServers.stopAll();
    app.exit(ok ? 0 : 1);
}
