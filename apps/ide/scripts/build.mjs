// The IDE's JavaScript bundles into out/ (scripts/viteConfigs.mjs): renderer, sidecar,
// bridges, extension host, MCP server and local agent. The Rust core is built by
// scripts/tauri.mjs, which runs this first. Usage: node scripts/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import { IDE_ROOT, OUT_DIR, bridgeConfig, nodeTargetConfig, previewPickerConfig, rendererConfig, sceneBridgeConfig } from './viteConfigs.mjs';

/**
 * The sidecar must hold one copy of the Tauri host: two (the seam and a direct
 * import resolving to different ids) split its IPC handler map and its core
 * connection, and every window.codexr call fails. It happened on Windows.
 */
export function assertOneTauriHost(bundle) {
    // #499: the sidecar is split in chunks (index.cjs and out/sidecar/assets): one copy in all of them.
    const dir = path.dirname(bundle);
    const chunks = [bundle, ...fs.readdirSync(path.join(dir, 'assets')).filter((name) => name.endsWith('.cjs')).map((name) => path.join(dir, 'assets', name))];
    const copies = chunks.reduce((total, chunk) => total + fs.readFileSync(chunk, 'utf8').split('No handler registered for').length - 1, 0);
    if (copies !== 1) {
        throw new Error(`The sidecar bundle holds ${copies} copies of src/sidecar/tauriHost.ts, not one: check how src/main/host/desktop.ts reaches it.`);
    }
}

export async function buildBundles() {
    // A clean out/: what the installers ship is exactly what this build writes (scripts/tauriBundle.mjs APP_OUT).
    fs.rmSync(OUT_DIR, { recursive: true, force: true });
    await build(nodeTargetConfig('sidecar'));
    assertOneTauriHost(path.join(IDE_ROOT, 'out', 'sidecar', 'index.cjs'));
    await build(nodeTargetConfig('codexrMcp'));
    await build(nodeTargetConfig('extensionHost'));
    await build(nodeTargetConfig('localAgent'));
    await build(bridgeConfig());
    await build(sceneBridgeConfig());
    await build(previewPickerConfig());
    await build(rendererConfig());
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(IDE_ROOT, 'scripts', 'build.mjs')) {
    await buildBundles();
    console.log('[code-xr-ide] bundles built into apps/ide/out/');
}
