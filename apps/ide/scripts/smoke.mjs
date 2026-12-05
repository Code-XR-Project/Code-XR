// Launches the built IDE with --codexr-smoke and checks its verdict.
//
//   npm run smoke          the Electron build (builds first)
//   npm run smoke:tauri    the Tauri build (builds first: web, sidecar, bridges, Rust core)
//   node scripts/smoke.mjs --tauri [path to codexr-ide]   the last Tauri build, or the given binary
//   node scripts/smoke.mjs --tauri --installed <binary>   an installed IDE (R12 #490): no CODEXR_NODE, so
//                          it runs on the Node it ships; the folder is a scratch copy of the files the
//                          probes open (apps/ide's top-level files and src/), never the repository itself
//
// On Linux CI it runs under xvfb-run (Tauri also under dbus-run-session, see ide-tauri.yml).
// Both shells run the same probes inside the real page (src/main/smoke.ts); on Tauri the
// sidecar sends them through the core (src/sidecar/smokeRun.ts, #489) and adds the native
// probe: the menu, the message box path, and no trace of the profile migration.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';
import { electronBinary, launchFlags } from './electronBinary.mjs';

const PREFIX = 'CODEXR_SMOKE_RESULT ';
const tauri = process.argv.includes('--tauri');
const installed = tauri && process.argv.includes('--installed');
// The terminal step waits for a shell to start, which a cold Windows runner can take a while to do;
// on Tauri, JavaScriptCore's first compile of the bundles adds to it (docs/ide/tauri-migration.md, 8).
const TIMEOUT_MS = tauri ? 240_000 : 120_000;
const SHELL = tauri ? 'Tauri' : 'Electron';

function tauriBinary() {
    const given = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
    if (given) {
        return path.resolve(given);
    }
    return path.join(IDE_ROOT, 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'codexr-ide.exe' : 'codexr-ide');
}

// The Tauri run gets a profile of its own (CODEXR_USER_DATA): the core owns files there
// (recent folders, terminal profiles, the migration marker) and the smoke run must write none.
const profile = tauri ? fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-smoke-tauri-profile-')) : null;
const command = tauri ? tauriBinary() : electronBinary();
if (tauri && !fs.existsSync(command)) {
    console.error(`[smoke] no Tauri build at ${command}: run \`npm run tauri:build\` first.`);
    process.exit(1);
}
/**
 * The probes open package.json, README.md, tsconfig.json and src/main/index.ts and search
 * src/renderer: a copy of apps/ide's top-level files and src/, outside the repository.
 */
function scratchFolder() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-smoke-folder-'));
    for (const entry of fs.readdirSync(IDE_ROOT, { withFileTypes: true })) {
        if (entry.isFile() || entry.name === 'src') {
            fs.cpSync(path.join(IDE_ROOT, entry.name), path.join(dir, entry.name), { recursive: true });
        }
    }
    return dir;
}

const folder = installed ? scratchFolder() : IDE_ROOT;
const args = tauri ? ['--codexr-smoke', `--folder=${folder}`] : [...launchFlags(), IDE_ROOT, '--codexr-smoke', `--folder=${IDE_ROOT}`];
function tauriEnv() {
    const env = { ...process.env, CODEXR_USER_DATA: profile };
    // An installed IDE finds its own Node and build (src-tauri/src/install.rs): nothing may point it elsewhere.
    if (installed) {
        delete env.CODEXR_NODE;
        delete env.CODEXR_IDE_OUT;
        delete env.CODEXR_SIDECAR;
        return env;
    }
    return { ...env, CODEXR_NODE: process.env.CODEXR_NODE || process.execPath };
}
const env = tauri ? tauriEnv() : { ...process.env, CODEXR_IDE_DEV_SERVER_URL: '' };

const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'], env });

let stdout = '';
child.stdout.on('data', (chunk) => {
    stdout += chunk;
    process.stdout.write(chunk);
});

const timer = setTimeout(() => {
    console.error(`[smoke] no result after ${TIMEOUT_MS / 1000}s, killing ${SHELL}.`);
    child.kill();
}, TIMEOUT_MS);

/** Files the Tauri smoke run must not leave in its profile (R7, R10). */
function profileTraces() {
    if (!profile) {
        return [];
    }
    return ['tauri-migration.json', 'recent-folders.json', 'terminal-settings.json', 'settings.json', 'workspace-trust.json', 'keybindings.json']
        .filter((name) => fs.existsSync(path.join(profile, name)));
}

/** An installed IDE runs on the Node it ships, from its own resource folder, and finds what it ships (R12 #490). */
function installedFailures(runtime) {
    if (!runtime) {
        return ['the smoke result has no runtime probe'];
    }
    const failures = [];
    const inside = (file, dir) => {
        const relative = path.relative(dir, file);
        return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
    };
    if (!runtime.packaged || !runtime.resources) {
        failures.push('the IDE did not start as an installed IDE (no resource folder handed to the sidecar)');
    } else {
        if (!inside(runtime.node, runtime.resources)) {
            failures.push(`the sidecar ran on ${runtime.node}, not on the Node in ${runtime.resources}`);
        }
        if (path.resolve(runtime.installRoot) !== path.resolve(runtime.resources)) {
            failures.push(`the extension's resources were looked up in ${runtime.installRoot}, not in ${runtime.resources}`);
        }
    }
    if (runtime.missing.length > 0) {
        failures.push(`the installed IDE lacks ${runtime.missing.join(', ')}`);
    }
    if (!runtime.typescriptServer) {
        failures.push('the TypeScript language server does not resolve from the installed app folder');
    }
    return failures;
}

child.on('exit', (code) => {
    clearTimeout(timer);
    const traces = profileTraces();
    if (profile) {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    if (folder !== IDE_ROOT) {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith(PREFIX));
    if (!line) {
        console.error(`[smoke] FAILED: ${SHELL} exited with ${code} and printed no result.`);
        process.exit(1);
    }
    const result = JSON.parse(line.slice(PREFIX.length));
    const reasons = [...result.failures];
    if (installed) {
        reasons.push(...installedFailures(result.runtime));
    }
    if (traces.length > 0) {
        reasons.push(`the smoke run wrote ${traces.join(', ')} in its profile`);
    }
    if (result.ok && code === 0 && reasons.length === 0) {
        const where = installed ? ` The installed IDE (${command}) ran on its bundled Node ${result.runtime.version} (${result.runtime.node}) and found its resources in ${result.runtime.resources}.` : '';
        const native = tauri ? `${where} On Tauri, the core also showed the menu (${result.native?.menu?.join(', ')}), read a four-button message box as Electron would with the OS dialog available, and the profile migration left no trace.` : '';
        console.log(`[smoke] OK on ${result.platform} (${SHELL}): window opened, renderer sandboxed, CSP and navigation guards active, IPC answered, explorer listed the folder and refused to leave it, Monaco opened a file, F1 opened the command palette, quick open found a file, the Search view found a symbol, the status bar showed the editor position, the layout resized, toggled and saved, zen mode answered its chord, preview tabs replaced each other and the tab menu closed them, the Settings view changed the editor font, the Output panel showed the logs, the Problems panel opened, file icons loaded from the app, no CSP violation, the terminal (${result.terminal?.profile}) ran echo and drew its output, found it with Ctrl/Cmd+F and opened a file link at its line, typing reached programs run in a terminal.${native}`);
        process.exit(0);
    }
    if (code !== 0) {
        reasons.push(`${SHELL} exited with code ${code}${result.ok ? ' although every check passed' : ''}`);
    }
    console.error(`[smoke] FAILED on ${result.platform} (${SHELL}):\n - ${reasons.join('\n - ')}`);
    process.exit(1);
});
