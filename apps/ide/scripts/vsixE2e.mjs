// #262: the Code-XR VS Code extension, installed from its .vsix, runs inside
// the built IDE: on a throw-away profile and folder it installs the package
// through the real install path, then checks that the Code-XR activity bar
// container shows its tree, and that no vscode API the extension used at
// start-up is missing from the host.
//
// Usage: node scripts/vsixE2e.mjs <vsix> [path to codexr-ide]
// (after `npm run build`; on Linux CI under xvfb-run and dbus-run-session).
//
// #489: there is no WebDriver on macOS, so the smoke run does it from inside the page:
// `--codexr-smoke --codexr-smoke-vsix=<file>` answers the file dialog with the package, yes to
// installing and no to the IDE's Python environment, installs, and prints one
// CODEXR_VSIX_RESULT line (src/main/vsixProbe.ts, src/sidecar/smokeRun.ts).
// R12 (#490): add --installed with an installed IDE's binary to leave CODEXR_NODE out, so the
// extension host runs on the Node the installer ships.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';

const installed = process.argv.includes('--installed');
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const vsix = positional[0] ? path.resolve(positional[0]) : '';
if (!vsix || !fs.existsSync(vsix)) {
    console.error(`[vsix-e2e] no .vsix at '${positional[0] ?? ''}'.`);
    process.exit(2);
}

function runEnv(profile) {
    if (installed) {
        const env = { ...process.env, CODEXR_USER_DATA: profile };
        delete env.CODEXR_NODE;
        delete env.CODEXR_IDE_OUT;
        delete env.CODEXR_SIDECAR;
        return env;
    }
    return { ...process.env, CODEXR_NODE: process.env.CODEXR_NODE || process.execPath, CODEXR_USER_DATA: profile };
}

/** A smoke run with the package, its verdict read from stdout. */
async function run(binary) {
    if (!fs.existsSync(binary)) {
        console.error(`[vsix-e2e] no build at ${binary}: run \`npm run build\` first.`);
        return 1;
    }
    const PREFIX = 'CODEXR_VSIX_RESULT ';
    const TIMEOUT_MS = 240_000;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vsix-e2e-profile-'));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vsix-e2e-folder-'));
    fs.writeFileSync(path.join(folder, 'main.py'), 'def add(a, b):\n    return a + b\n');
    const child = spawn(binary, ['--codexr-smoke', `--codexr-smoke-vsix=${vsix}`, `--folder=${folder}`], {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: runEnv(profile),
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
        console.error(`[vsix-e2e] FAILED: the IDE exited with ${code} and printed no result.`);
        return 1;
    }
    const result = JSON.parse(line.slice(PREFIX.length));
    if (result.probe?.installed) {
        console.log(`[vsix-e2e] installed ${result.probe.installed.id} ${result.probe.installed.version}`);
        console.log(`[vsix-e2e] tree: ${result.probe.treeRows.join(' | ')}`);
    }
    const failures = [...result.failures, ...(code === 0 || !result.ok ? [] : [`the IDE exited with ${code}`])];
    if (failures.length > 0) {
        console.error(`[vsix-e2e] FAILED on ${result.platform}:\n- ${failures.join('\n- ')}`);
        return 1;
    }
    console.log(`[vsix-e2e] OK on ${result.platform}: the Code-XR extension installed from its .vsix, activated, and its tree view shows in the IDE.`);
    return 0;
}

process.exit(await run(positional[1] ? path.resolve(positional[1]) : path.join(IDE_ROOT, 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'codexr-ide.exe' : 'codexr-ide')));
