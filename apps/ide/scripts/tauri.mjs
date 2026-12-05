// The Tauri build of the IDE (#480-#482, epic #477), beside the Electron one.
//
//   node scripts/tauri.mjs build            web build (scripts/build.mjs) + the Node sidecar + the
//                                           bridges into out/, then `cargo build --release` in src-tauri
//   node scripts/tauri.mjs start [-- args]  build, then run the Tauri app (args go to the app, e.g. --folder=)
//   node scripts/tauri.mjs run [-- args]    run the last build
//
// Unpackaged, the Rust core starts the sidecar on CODEXR_NODE (default here: the
// Node running this script). The installers (scripts/tauriBundle.mjs, R12 #490)
// ship a pinned Node, which an installed IDE finds in its resource folder.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { IDE_ROOT, bridgeConfig, nodeTargetConfig, sceneBridgeConfig } from './viteConfigs.mjs';

export const TAURI_DIR = path.join(IDE_ROOT, 'src-tauri');
export const TAURI_BINARY = path.join(TAURI_DIR, 'target', 'release', process.platform === 'win32' ? 'codexr-ide.exe' : 'codexr-ide');

function cargoCommand() {
    const home = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
    return fs.existsSync(home) ? home : 'cargo';
}

// -- Build-time icons ----------------------------------------------------------
// tauri-build wants an RGBA icon (and a .ico on Windows) for the binary; they
// are generated here, git-ignored, so no binary is committed. The window shows
// the real Code-XR logo, loaded at run time (src-tauri/src/host.rs). The
// installers' icons are made from build-resources/icon.png (scripts/tauriBundle.mjs).

function crc32(buffer) {
    let crc = -1;
    for (const byte of buffer) {
        crc ^= byte;
        for (let k = 0; k < 8; k += 1) {
            crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
    }
    return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
}

function makePng(size) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header[8] = 8; // bit depth
    header[9] = 6; // RGBA
    const raw = Buffer.alloc((size * 4 + 1) * size);
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            raw.set([0x2b, 0x4a, 0x6b, 0xff], y * (size * 4 + 1) + 1 + x * 4);
        }
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', header),
        pngChunk('IDAT', zlib.deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function makeIco(png, size) {
    const header = Buffer.alloc(22);
    header.writeUInt16LE(1, 2); // icon
    header.writeUInt16LE(1, 4); // one image
    header[6] = size;
    header[7] = size;
    header.writeUInt16LE(1, 10); // planes
    header.writeUInt16LE(32, 12); // bits per pixel
    header.writeUInt32LE(png.length, 14);
    header.writeUInt32LE(22, 18);
    return Buffer.concat([header, png]);
}

function writeIcons() {
    const dir = path.join(TAURI_DIR, 'icons');
    fs.mkdirSync(dir, { recursive: true });
    const png = makePng(32);
    fs.writeFileSync(path.join(dir, 'icon.png'), png);
    fs.writeFileSync(path.join(dir, 'icon.ico'), makeIco(png, 32));
}

// -- Build and run ---------------------------------------------------------------

/**
 * The sidecar must hold one copy of the Tauri host: two (the seam and a direct
 * import resolving to different ids) split its IPC handler map and its core
 * connection, and every window.codexr call fails. It happened on Windows.
 */
function assertOneTauriHost(bundle) {
    const copies = fs.readFileSync(bundle, 'utf8').split('No handler registered for').length - 1;
    if (copies !== 1) {
        throw new Error(`The sidecar bundle holds ${copies} copies of src/sidecar/tauriHost.ts, not one: check the desktop seam alias in scripts/viteConfigs.mjs.`);
    }
}

/** `cargo: false` stops before the Rust core: the bundler compiles it (scripts/tauriBundle.mjs). */
export async function buildTauri({ cargo: compile = true } = {}) {
    // The web build is the Electron one (renderer, extension host, MCP, local agent...).
    const web = spawnSync(process.execPath, [path.join(IDE_ROOT, 'scripts', 'build.mjs')], { stdio: 'inherit' });
    if (web.status !== 0) {
        throw new Error(`scripts/build.mjs failed (${web.status})`);
    }
    await build(nodeTargetConfig('sidecar'));
    assertOneTauriHost(path.join(IDE_ROOT, 'out', 'sidecar', 'index.cjs'));
    await build(bridgeConfig());
    await build(sceneBridgeConfig());
    writeIcons();
    if (!compile) {
        return;
    }
    const locked = fs.existsSync(path.join(TAURI_DIR, 'Cargo.lock')) ? ['--locked'] : [];
    const cargo = spawnSync(cargoCommand(), ['build', '--release', ...locked], { cwd: TAURI_DIR, stdio: 'inherit' });
    if (cargo.status !== 0) {
        throw new Error(`cargo build failed (${cargo.status})`);
    }
    console.log(`[code-xr-ide] Tauri build: ${path.relative(process.cwd(), TAURI_BINARY)} (sidecar in out/sidecar, bridges in out/bridge and out/sceneBridge)`);
}

export function runTauri(args) {
    if (!fs.existsSync(TAURI_BINARY)) {
        throw new Error(`No Tauri build at ${TAURI_BINARY}: run \`npm run tauri:build\` first.`);
    }
    const child = spawn(TAURI_BINARY, args, {
        stdio: 'inherit',
        env: { ...process.env, CODEXR_NODE: process.env.CODEXR_NODE || process.execPath },
    });
    child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

// fileURLToPath, not URL.pathname: on Windows the latter is /D:/... and never matches argv[1].
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [command = 'build', ...rest] = process.argv.slice(2);
    const appArgs = rest[0] === '--' ? rest.slice(1) : rest;
    try {
        if (command === 'build' || command === 'start') {
            await buildTauri();
        }
        if (command === 'start' || command === 'run') {
            runTauri(appArgs);
        } else if (command !== 'build') {
            throw new Error(`Unknown command ${command}: build, start or run.`);
        }
    } catch (error) {
        console.error(`[code-xr-ide] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}
