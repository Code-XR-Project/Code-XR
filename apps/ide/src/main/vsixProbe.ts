/**
 * #262 on the Tauri build (#489): the Code-XR VS Code extension, installed
 * from its .vsix through the IDE's real install path, activates and shows its
 * tree. Tauri has no Playwright and no WebDriver on macOS, so the smoke run
 * does it from inside the page (scripts/vsixE2e.mjs starts it): `--codexr-smoke --codexr-smoke-vsix=<file>`
 * answers the file dialog with the package and the install question with
 * yes, runs `VSIX_PROBE` in
 * the renderer and prints one `CODEXR_VSIX_RESULT` line.
 */
export const VSIX_FLAG = '--codexr-smoke-vsix=';
export const VSIX_RESULT_PREFIX = 'CODEXR_VSIX_RESULT ';

/** The .vsix of a smoke run's arguments, if any. */
export function vsixArgument(argv: readonly string[]): string | null {
    const found = argv.find((arg) => arg.startsWith(VSIX_FLAG));
    return found ? found.slice(VSIX_FLAG.length) || null : null;
}

export interface VsixProbe {
    readonly folderOpened: boolean;
    readonly installed: { readonly id: string; readonly version: string } | null;
    readonly installError: string | null;
    readonly treeRows: readonly string[];
    readonly extensionLog: readonly string[];
    readonly error: string | null;
}

export interface VsixResult {
    readonly ok: boolean;
    readonly failures: readonly string[];
    readonly probe: VsixProbe | null;
    readonly platform: string;
}

/** The answers the Playwright script gives (vsixE2e.mjs): the package for the file dialog, yes to installing it, no to anything about Python. */
export function answerVsixDialogs(dialog: object, file: string): void {
    const messageBox = async (first: unknown, second?: unknown): Promise<{ response: number; checkboxChecked: boolean }> => {
        const options = ((second ?? first) ?? {}) as { message?: string; detail?: string; cancelId?: number };
        const python = /python|virtual environment/i.test(`${options.message ?? ''} ${options.detail ?? ''}`);
        return { response: python ? options.cancelId ?? 1 : 0, checkboxChecked: false };
    };
    const openDialog = async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: false, filePaths: [file] });
    (dialog as { showMessageBox: unknown }).showMessageBox = messageBox;
    (dialog as { showOpenDialog: unknown }).showOpenDialog = openDialog;
}

// Runs in the renderer's main world. Plain JS on purpose: it is sent as a string.
export const VSIX_PROBE = `(async () => {
    const wait = async (test, ms) => {
        const until = Date.now() + ms;
        let value = await test();
        while (!value && Date.now() < until) {
            await new Promise((r) => setTimeout(r, 250));
            value = await test();
        }
        return value;
    };
    const probe = { folderOpened: false, installed: null, installError: null, treeRows: [], extensionLog: [], error: null };
    try {
        await wait(() => document.querySelector('[data-testid="welcome"]'), 60000);
        probe.folderOpened = !!(await wait(() => window.codexr.workspace.current().then((info) => info !== null), 60000));
        // Extensions with code run in a trusted folder only (Restricted Mode keeps them off).
        await window.codexr.workspace.setTrust('folder');
        const installed = await window.codexr.extensions.installVsix();
        if (installed.ok) {
            probe.installed = { id: installed.extension.id, version: installed.extension.version };
            const item = await wait(() => document.querySelector('.activity-item[data-view="ext:codexr"]'), 30000);
            item?.click();
            const rows = () => [...document.querySelectorAll('[data-testid="ext-tree-codexrTree"] .ext-tree-row')].map((row) => row.getAttribute('aria-label') ?? '');
            await wait(() => rows().length > 0, 30000);
            probe.treeRows = rows();
            // The tree shows while activate() still runs: its last word is in the log.
            await wait(async () => (await window.codexr.output.lines('extensions')).some((line) => /\\] (Activated in|Failed to activate)/.test(line)), 30000);
        } else {
            probe.installError = String(installed.error);
        }
        probe.extensionLog = await window.codexr.output.lines('extensions');
    } catch (error) {
        probe.error = String(error && error.message || error);
    }
    return probe;
})()`;

/** Pure: the same checks as vsixE2e.mjs. */
export function evaluateVsix(probe: VsixProbe | null, platform: string): VsixResult {
    const failures: string[] = [];
    if (!probe) {
        failures.push('the renderer probe did not run');
        return { ok: false, failures, probe, platform };
    }
    if (probe.error) {
        failures.push(probe.error);
    }
    if (!probe.folderOpened) {
        failures.push('the folder given with --folder did not open');
    }
    if (!probe.installed) {
        failures.push(`install failed: ${probe.installError ?? 'no answer'}`);
    } else {
        for (const section of ['SERVERS', 'ANALYSIS']) {
            if (!probe.treeRows.some((row) => row.startsWith(section))) {
                failures.push(`the Code-XR tree has no ${section} section`);
            }
        }
    }
    if (!probe.extensionLog.some((line) => line.includes('[amontesl.code-xr] Activated'))) {
        failures.push('the extension did not activate');
    }
    for (const line of probe.extensionLog.filter((entry) => entry.includes('which the Code-XR IDE does not implement yet'))) {
        failures.push(`missing API: ${line.replace(/^.*uses /, '')}`);
    }
    failures.push(...probe.extensionLog.filter((line) => /Activation of .* failed|failed to activate/i.test(line)));
    return { ok: failures.length === 0, failures, probe, platform };
}
