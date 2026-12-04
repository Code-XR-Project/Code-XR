#!/usr/bin/env node
// R1 feasibility spike runner (docs/ide/tauri-migration.md): builds the spike's
// frontend with Vite and its Rust side with `cargo build --release`, runs the
// binary, and records the binary size, the time from spawn to the result line
// and the result JSON the page reported.
//
//   node apps/ide/spike/tauri-engines/run.mjs [--out=<file>] [--skip-build]
//
// Exit code: the spike's own (0 every core probe passed, 1 one failed, 2 the
// 90 s timeout), or 3 when the run produced no result line at all.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [key, value] = arg.replace(/^--/, '').split('=');
    return [key, value ?? true];
}));
const OUT = path.resolve(typeof args.out === 'string' ? args.out : path.join(HERE, `spike-result-${process.platform}.json`));
const RUN_TIMEOUT_MS = 150_000;
const EXE = path.join(HERE, 'target', 'release', process.platform === 'win32' ? 'codexr-tauri-spike.exe' : 'codexr-tauri-spike');

function cargoCommand() {
    const home = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
    return fs.existsSync(home) ? home : 'cargo';
}

// -- Icons -------------------------------------------------------------------
// tauri-build wants a window icon (and a .ico on Windows); they are generated
// here so the spike commits no binary file.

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
        const row = y * (size * 4 + 1);
        for (let x = 0; x < size; x += 1) {
            raw.set([0x2b, 0x4a, 0x6b, 0xff], row + 1 + x * 4);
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
    header.writeUInt16LE(0, 0);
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
    const dir = path.join(HERE, 'icons');
    fs.mkdirSync(dir, { recursive: true });
    const png = makePng(32);
    fs.writeFileSync(path.join(dir, 'icon.png'), png);
    fs.writeFileSync(path.join(dir, 'icon.ico'), makeIco(png, 32));
}

// -- Build -------------------------------------------------------------------

function dirSize(dir) {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
    }
    return total;
}

async function build() {
    const timings = {};
    writeIcons();
    let started = Date.now();
    const vite = await import('vite');
    await vite.build({ configFile: path.join(HERE, 'web', 'vite.config.mjs') });
    timings.viteMs = Date.now() - started;
    started = Date.now();
    // Cargo.lock is committed: CI builds exactly the crates measured here.
    const cargo = spawnSync(cargoCommand(), ['build', '--release', '--locked'], { cwd: HERE, stdio: 'inherit' });
    if (cargo.status !== 0) {
        throw new Error(`cargo build failed (${cargo.status})`);
    }
    timings.cargoMs = Date.now() - started;
    return timings;
}

// -- Run ---------------------------------------------------------------------

function run() {
    return new Promise((resolve) => {
        const started = performance.now();
        const child = spawn(EXE, [], { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
        const record = { resultLine: null, timeout: false, exitCode: null, stderrTail: [] };
        let buffer = '';
        child.stdout.on('data', (chunk) => {
            buffer += chunk.toString();
            let index;
            while ((index = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, index).trim();
                buffer = buffer.slice(index + 1);
                if (line.startsWith('CODEXR_SPIKE_RESULT ')) {
                    record.spawnToResultMs = Math.round(performance.now() - started);
                    record.resultLine = line.slice('CODEXR_SPIKE_RESULT '.length);
                } else if (line.startsWith('CODEXR_SPIKE_TIMEOUT')) {
                    record.timeout = true;
                } else if (line) {
                    process.stdout.write(`[spike] ${line}\n`);
                }
            }
        });
        child.stderr.on('data', (chunk) => {
            const text = chunk.toString();
            process.stderr.write(text);
            record.stderrTail.push(...text.split('\n').filter(Boolean));
            record.stderrTail = record.stderrTail.slice(-30);
        });
        const killer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
        child.on('exit', (code, signal) => {
            clearTimeout(killer);
            record.exitCode = code;
            record.signal = signal;
            record.spawnToExitMs = Math.round(performance.now() - started);
            resolve(record);
        });
    });
}

async function main() {
    const timings = args['skip-build'] ? {} : await build();
    const run1 = await run();
    const output = {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        build: timings,
        binaryBytes: fs.statSync(EXE).size,
        binaryMB: Math.round((fs.statSync(EXE).size / 1048576) * 10) / 10,
        frontendBytes: dirSize(path.join(HERE, 'web', 'dist')),
        spawnToResultMs: run1.spawnToResultMs ?? null,
        spawnToExitMs: run1.spawnToExitMs,
        // Spawn until the probe page's first script ran: the shell's own start-up cost.
        spawnToFirstScriptMs: null,
        exitCode: run1.exitCode,
        signal: run1.signal,
        timeout: run1.timeout,
        stderrTail: run1.resultLine ? undefined : run1.stderrTail,
        spike: run1.resultLine ? JSON.parse(run1.resultLine) : null,
    };
    const page = output.spike && output.spike.page;
    if (page && output.spawnToResultMs !== null) {
        output.spawnToFirstScriptMs = output.spawnToResultMs - (page.pageMs - page.firstScriptMs);
    }
    fs.writeFileSync(OUT, `${JSON.stringify(output, null, 2)}\n`);
    console.log(JSON.stringify(output, null, 2));
console.log(`binary ${output.binaryMB} MB, spawn to result ${output.spawnToResultMs} ms, exit ${output.exitCode}; written to ${OUT}`);
    process.exit(output.spike ? (run1.exitCode ?? 3) : 3);
}

main().catch((error) => {
    console.error(error);
    process.exit(3);
});
