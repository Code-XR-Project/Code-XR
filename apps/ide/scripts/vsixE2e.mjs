// #262: the Code-XR VS Code extension, installed from its .vsix, runs inside
// the built IDE. Launches the IDE with Playwright on a throw-away profile and
// folder, installs the package through the real install path (only the file
// dialog is answered by the script), then checks that the Code-XR activity
// bar container shows its tree, and that no vscode API the extension used at
// start-up is missing from the host.
//
// Usage: node scripts/vsixE2e.mjs <path to code-xr-<version>.vsix>
// (after `node scripts/build.mjs`; on Linux CI under xvfb-run).
//
// #489: node scripts/vsixE2e.mjs --tauri <vsix> [path to codexr-ide] runs the same check on
// the Tauri build (after `npm run tauri:build`). There is no Playwright for Tauri (and no
// WebDriver on macOS), so the smoke run does it from inside the page:
// `--codexr-smoke --codexr-smoke-vsix=<file>` answers the same two dialogs, installs, and
// prints one CODEXR_VSIX_RESULT line (src/main/vsixProbe.ts, src/sidecar/smokeRun.ts).
// R12 (#490): add --installed with an installed IDE's binary to leave CODEXR_NODE out, so the
// extension host runs on the Node the installer ships.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';
import { electronBinary, launchFlags } from './electronBinary.mjs';

const tauri = process.argv.includes('--tauri');
const installed = tauri && process.argv.includes('--installed');
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const vsix = positional[0] ? path.resolve(positional[0]) : '';
if (!vsix || !fs.existsSync(vsix)) {
    console.error(`[vsix-e2e] no .vsix at '${positional[0] ?? ''}'.`);
    process.exit(2);
}

if (tauri) {
    process.exit(await runOnTauri(positional[1] ? path.resolve(positional[1]) : path.join(IDE_ROOT, 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'codexr-ide.exe' : 'codexr-ide')));
}

function tauriEnv(profile) {
    if (installed) {
        const env = { ...process.env, CODEXR_USER_DATA: profile };
        delete env.CODEXR_NODE;
        delete env.CODEXR_IDE_OUT;
        delete env.CODEXR_SIDECAR;
        return env;
    }
    return { ...process.env, CODEXR_NODE: process.env.CODEXR_NODE || process.execPath, CODEXR_USER_DATA: profile };
}

/** The Tauri build: a smoke run with the package, its verdict read from stdout. */
async function runOnTauri(binary) {
    if (!fs.existsSync(binary)) {
        console.error(`[vsix-e2e] no Tauri build at ${binary}: run \`npm run tauri:build\` first.`);
        return 1;
    }
    const PREFIX = 'CODEXR_VSIX_RESULT ';
    const TIMEOUT_MS = 240_000;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vsix-e2e-profile-'));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vsix-e2e-folder-'));
    fs.writeFileSync(path.join(folder, 'main.py'), 'def add(a, b):\n    return a + b\n');
    const child = spawn(binary, ['--codexr-smoke', `--codexr-smoke-vsix=${vsix}`, `--folder=${folder}`], {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: tauriEnv(profile),
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
        stdout += chunk;
    });
    const timer = setTimeout(() => {
        console.error(`[vsix-e2e] no result after ${TIMEOUT_MS / 1000}s, killing the IDE.`);
        child.kill();
    }, TIMEOUT_MS);
    const code = await new Promise((resolve) => child.on('exit', (exitCode) => resolve(exitCode)));
    clearTimeout(timer);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith(PREFIX));
    if (!line) {
        console.error(`[vsix-e2e] FAILED (Tauri): the IDE exited with ${code} and printed no result.`);
        return 1;
    }
    const result = JSON.parse(line.slice(PREFIX.length));
    if (result.probe?.installed) {
        console.log(`[vsix-e2e] installed ${result.probe.installed.id} ${result.probe.installed.version}`);
        console.log(`[vsix-e2e] tree: ${result.probe.treeRows.join(' | ')}`);
    }
    const failures = [...result.failures, ...(code === 0 || !result.ok ? [] : [`the IDE exited with ${code}`])];
    if (failures.length > 0) {
        console.error(`[vsix-e2e] FAILED on ${result.platform} (Tauri):\n- ${failures.join('\n- ')}`);
        return 1;
    }
    console.log(`[vsix-e2e] OK on ${result.platform} (Tauri): the Code-XR extension installed from its .vsix, activated, and its tree view shows in the IDE.`);
    return 0;
}

const { _electron } = await import('playwright');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vsix-e2e-profile-'));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vsix-e2e-folder-'));
fs.writeFileSync(path.join(folder, 'main.py'), 'def add(a, b):\n    return a + b\n');

const failures = [];
const app = await _electron.launch({
    executablePath: electronBinary(),
    args: [...launchFlags(), IDE_ROOT, `--folder=${folder}`],
    // XDG_CONFIG_HOME isolates the profile on Linux; APPDATA on Windows; macOS uses HOME.
    env: { ...process.env, CODEXR_IDE_DEV_SERVER_URL: '', XDG_CONFIG_HOME: profile, APPDATA: profile, HOME: process.platform === 'darwin' ? profile : process.env.HOME },
    timeout: 60_000,
});
try {
    // Native questions: install the package (yes); the IDE's own Python environment (no, it is not what this checks).
    await app.evaluate(({ dialog }, file) => {
        dialog.showMessageBox = async (first, second) => {
            const options = second ?? first;
            const python = /python|virtual environment/i.test(`${options.message ?? ''} ${options.detail ?? ''}`);
            return { response: python ? options.cancelId ?? 1 : 0, checkboxChecked: false };
        };
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, vsix);
    const win = await app.firstWindow();
    await win.waitForSelector('[data-testid="welcome"]', { timeout: 60_000 });
    // The folder from --folder opens after the first paint (behind the startup animation): wait for it.
    await win.waitForFunction(() => window.codexr.workspace.current().then((info) => info !== null), undefined, { timeout: 60_000, polling: 250 });
    // Extensions with code run in a trusted folder only (Restricted Mode keeps them off).
    await win.evaluate(() => window.codexr.workspace.setTrust('folder'));

    const installed = await win.evaluate(() => window.codexr.extensions.installVsix());
    if (!installed.ok) {
        throw new Error(`install failed: ${installed.error}`);
    }
    console.log(`[vsix-e2e] installed ${installed.extension.id} ${installed.extension.version}`);

    const item = await win.waitForSelector('.activity-item[data-view="ext:codexr"]', { timeout: 30_000 });
    await item.click();
    let rows = [];
    for (let attempt = 0; attempt < 60 && rows.length === 0; attempt++) {
        await wait(500);
        rows = await win.$$eval('[data-testid="ext-tree-codexrTree"] .ext-tree-row', (elements) => elements.map((row) => row.getAttribute('aria-label') ?? ''));
    }
    console.log(`[vsix-e2e] tree: ${rows.join(' | ')}`);
    for (const section of ['SERVERS', 'ANALYSIS']) {
        if (!rows.some((row) => row.startsWith(section))) {
            failures.push(`the Code-XR tree has no ${section} section`);
        }
    }

    const lines = await win.evaluate(() => window.codexr.output.lines('extensions'));
    const activated = lines.some((line) => line.includes('[amontesl.code-xr] Activated'));
    if (!activated) {
        failures.push('the extension did not activate');
    }
    const missing = lines.filter((line) => line.includes('which the Code-XR IDE does not implement yet'));
    for (const line of missing) {
        failures.push(`missing API: ${line.replace(/^.*uses /, '')}`);
    }
    const failed = lines.filter((line) => /Activation of .* failed|failed to activate/i.test(line));
    failures.push(...failed);
} catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
} finally {
    await app.close().catch(() => undefined);
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
}

if (failures.length > 0) {
    console.error(`[vsix-e2e] FAILED:\n- ${failures.join('\n- ')}`);
    process.exit(1);
}
console.log('[vsix-e2e] OK: the Code-XR extension installed from its .vsix, activated, and its tree view shows in the IDE.');
