import { app, coreRequest, dialog, type TauriBrowserWindow } from './tauriHost.ts';
import { messageBoxRequest, type MessageBoxOptions } from './messageBox.ts';
import { runSmoke, SMOKE_RESULT_PREFIX } from '../main/smoke.ts';
import { probeProgramInput, withProgramInput, type SmokeRunResult } from '../main/smokeProgramInput.ts';
import { answerVsixDialogs, evaluateVsix, VSIX_PROBE, VSIX_RESULT_PREFIX, vsixArgument, type VsixProbe } from '../main/vsixProbe.ts';
import type { BootedServices } from '../main/boot.ts';
import type { BrowserWindow, WebContents } from '../main/host/desktop.ts';
import { log } from '../main/log.ts';

/**
 * The smoke run on the Tauri build (R11 #489). The same probes as Electron's
 * (src/main/smoke.ts), run inside the real page: `executeJavaScript` on Tauri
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
}

export interface TauriSmokeResult extends SmokeRunResult {
    readonly shell: 'tauri';
    readonly native: NativeProbe | null;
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
        failures.push(`the core did not read the message box as Electron would (${JSON.stringify(box)})`);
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
        // The shared probes are typed against the seam's Electron types; tauriHost implements the subset they use.
        const smoke = await runSmoke(win as unknown as BrowserWindow, origins);
        const programInput = await probeProgramInput(services.terminals, win.webContents as unknown as WebContents, app.getPath('temp'));
        const native = (await coreRequest('smoke.native', { messageBox: messageBoxRequest(null, NATIVE_PROBE_MESSAGE_BOX) }).catch((error: unknown) => {
            log.error('The native probe failed.', error);
            return null;
        })) as NativeProbe | null;
        const combined = withProgramInput(smoke, programInput);
        const nativeFailures = evaluateNativeProbe(native);
        const result: TauriSmokeResult = { ...combined, ok: combined.ok && nativeFailures.length === 0, failures: [...combined.failures, ...nativeFailures], shell: 'tauri', native };
        ok = result.ok;
        line = `${SMOKE_RESULT_PREFIX}${JSON.stringify(result)}`;
    }
    await printResult(line);
    await services.terminals.killAll();
    await services.languageServers.stopAll();
    app.exit(ok ? 0 : 1);
}
