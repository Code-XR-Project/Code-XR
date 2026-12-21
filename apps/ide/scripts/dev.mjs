// Development loop: builds the IDE once (bundles and Rust core, scripts/tauri.mjs),
// then rebuilds the bundles on every change and restarts the app after each
// successful rebuild. The Rust core is not watched: run `npm run build` again
// after changing src-tauri. Arguments after `--` go to the app (e.g. --folder=<dir>).
// Usage: npm run ide:dev (from the repository root)
import { spawn } from 'node:child_process';
import { build } from 'vite';
import { TAURI_BINARY, buildTauri } from './tauri.mjs';
import { bridgeConfig, nodeTargetConfig, previewPickerConfig, rendererConfig, sceneBridgeConfig } from './viteConfigs.mjs';

const separator = process.argv.indexOf('--');
const appArgs = separator === -1 ? [] : process.argv.slice(separator + 1);

await buildTauri();

/** @type {import('node:child_process').ChildProcess | null} */
let app = null;
let quitting = false;

function startApp() {
    app = spawn(TAURI_BINARY, appArgs, {
        stdio: 'inherit',
        env: { ...process.env, CODEXR_NODE: process.env.CODEXR_NODE || process.execPath },
    });
    app.on('exit', (code) => {
        // Closing the window ends the dev session; a restart kills the old
        // process first and clears `app`, so it does not end it.
        if (app && !quitting) {
            quitting = true;
            process.exit(code ?? 0);
        }
    });
}

function restartApp() {
    const previous = app;
    app = null;
    if (previous && previous.exitCode === null) {
        previous.removeAllListeners('exit');
        previous.kill();
    }
    startApp();
}

// Every bundle in watch mode; the app restarts once all have built, then after each rebuild.
const targets = {
    sidecar: nodeTargetConfig('sidecar', { dev: true }),
    codexrMcp: nodeTargetConfig('codexrMcp', { dev: true }),
    extensionHost: nodeTargetConfig('extensionHost', { dev: true }),
    localAgent: nodeTargetConfig('localAgent', { dev: true }),
    bridge: bridgeConfig({ dev: true }),
    sceneBridge: sceneBridgeConfig({ dev: true }),
    previewPicker: previewPickerConfig({ dev: true }),
    renderer: rendererConfig({ dev: true }),
};
const pending = new Set(Object.keys(targets));
for (const [target, config] of Object.entries(targets)) {
    config.build.watch = {};
    const watcher = /** @type {import('vite').Rollup.RollupWatcher} */ (await build(config));
    watcher.on('event', (event) => {
        if (event.code === 'ERROR') {
            console.error(`[code-xr-ide] ${target} build failed:`, event.error);
        }
        if (event.code === 'END') {
            pending.delete(target);
            if (pending.size === 0) {
                restartApp();
            }
        }
        if ('result' in event && event.result) {
            event.result.close();
        }
    });
}

process.on('SIGINT', () => {
    quitting = true;
    app?.kill();
    process.exit(0);
});
