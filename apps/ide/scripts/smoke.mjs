// Launches the built IDE with --codexr-smoke and checks its verdict.
//
//   npm run smoke                                  builds first (bundles, sidecar, bridges, Rust core)
//   node scripts/smoke.mjs [path to codexr-ide]    the last build, or the given binary
//   node scripts/smoke.mjs --installed <binary>    an installed IDE (R12 #490): no CODEXR_NODE, so
//                          it runs on the Node it ships; the folder is a scratch copy of the files the
//                          probes open (apps/ide's top-level files and src/), never the repository itself
//   node scripts/smoke.mjs --hung-keyring          a keyring that never answers (#498): the core holds every
//                          keyring call (CODEXR_SMOKE_KEYRING=hang, src-tauri/src/smoke.rs) and the probes
//                          (the folder, Search, Quick Open, the tab session, terminal links) must pass all the same
//
// On Linux CI it runs under xvfb-run and dbus-run-session (see ide-tauri.yml). The probes run
// inside the real page (src/main/smoke.ts): the sidecar sends them through the core
// (src/sidecar/smokeRun.ts, #489) and adds the native probe: the menu, the message box path,
// and no trace of the profile migration.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';

const PREFIX = 'CODEXR_SMOKE_RESULT ';
const installed = process.argv.includes('--installed');
const hungKeyring = process.argv.includes('--hung-keyring');
// The terminal step waits for a shell to start, which a cold Windows runner can take a while to do;
// JavaScriptCore's first compile of the bundles adds to it (docs/ide/tauri-migration.md, 8).
const TIMEOUT_MS = 240_000;

function ideBinary() {
    const given = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
    if (given) {
        return path.resolve(given);
    }
    return path.join(IDE_ROOT, 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'codexr-ide.exe' : 'codexr-ide');
}

// The run gets a profile of its own (CODEXR_USER_DATA): the core owns files there
// (recent folders, terminal profiles, the migration marker) and the smoke run must write none.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-smoke-profile-'));
const command = ideBinary();
if (!fs.existsSync(command)) {
    console.error(`[smoke] no build at ${command}: run \`npm run build\` first.`);
    process.exit(1);
}
/**
 * The probes open package.json, README.md, tsconfig.json and src/main/boot.ts and search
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
const args = ['--codexr-smoke', `--folder=${folder}`];
function smokeEnv() {
    const env = { ...process.env, CODEXR_USER_DATA: profile };
    if (hungKeyring) {
        env.CODEXR_SMOKE_KEYRING = 'hang';
    } else {
        delete env.CODEXR_SMOKE_KEYRING;
    }
    // An installed IDE finds its own Node and build (src-tauri/src/install.rs): nothing may point it elsewhere.
    if (installed) {
        delete env.CODEXR_NODE;
        delete env.CODEXR_IDE_OUT;
        delete env.CODEXR_SIDECAR;
        return env;
    }
    return { ...env, CODEXR_NODE: process.env.CODEXR_NODE || process.execPath };
}
const env = smokeEnv();

const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'], env });

let stdout = '';
child.stdout.on('data', (chunk) => {
    stdout += chunk;
    process.stdout.write(chunk);
});

const timer = setTimeout(() => {
    console.error(`[smoke] no result after ${TIMEOUT_MS / 1000}s, killing the IDE.`);
    child.kill();
}, TIMEOUT_MS);

/** Files the smoke run must not leave in its profile (R7, R10). */
function profileTraces() {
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

/**
 * Removes a scratch folder of the run. On Windows the WebView2 helper
 * processes can outlive the IDE by a few seconds and keep the profile locked
 * (EPERM); the folder is under the system temp folder, so a lock that never
 * clears is reported and left behind instead of failing a run that passed.
 */
function removeScratch(target) {
    try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (error) {
        console.warn(`[smoke] could not remove ${target}: ${error.code ?? error.message}; left in the temp folder.`);
    }
}

child.on('exit', (code) => {
    clearTimeout(timer);
    const traces = profileTraces();
    removeScratch(profile);
    if (folder !== IDE_ROOT) {
        removeScratch(folder);
    }
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith(PREFIX));
    if (!line) {
        console.error(`[smoke] FAILED: the IDE exited with ${code} and printed no result.`);
        process.exit(1);
    }
    const result = JSON.parse(line.slice(PREFIX.length));
    const reasons = [...result.failures];
    if (installed) {
        reasons.push(...installedFailures(result.runtime));
    }
    if (hungKeyring && !(result.native?.keyring?.held >= 1)) {
        reasons.push('the keyring was never held: the run did not test a keyring that does not answer');
    }
    if (traces.length > 0) {
        reasons.push(`the smoke run wrote ${traces.join(', ')} in its profile`);
    }
    if (result.ok && code === 0 && reasons.length === 0) {
        const where = installed ? ` The installed IDE (${command}) ran on its bundled Node ${result.runtime.version} (${result.runtime.node}) and found its resources in ${result.runtime.resources}.` : '';
        const keyring = hungKeyring ? ` All of it with a keyring that never answered (${result.native.keyring.held} call(s) held).` : '';
        const native = `${where}${keyring} The core also showed the menu (${result.native?.menu?.join(', ')}), read a four-button message box with the OS dialog available, and the profile migration left no trace.`;
        console.log(`[smoke] OK on ${result.platform}: window opened, renderer sandboxed, CSP and navigation guards active, IPC answered, explorer listed the folder and refused to leave it, Monaco opened a file, F1 opened the command palette, quick open found a file, the Search view found a symbol, the status bar showed the editor position, the layout resized, toggled and saved, zen mode answered its chord, preview tabs replaced each other and the tab menu closed them, the Settings view changed the editor font, the Output panel showed the logs, the Problems panel opened, file icons loaded from the app, no CSP violation, the terminal (${result.terminal?.profile}) ran echo and drew its output, found it with Ctrl/Cmd+F and opened a file link at its line, typing reached programs run in a terminal.${native}`);
        process.exit(0);
    }
    if (code !== 0) {
        reasons.push(`the IDE exited with code ${code}${result.ok ? ' although every check passed' : ''}`);
    }
    console.error(`[smoke] FAILED on ${result.platform}:\n - ${reasons.join('\n - ')}`);
    process.exit(1);
});
