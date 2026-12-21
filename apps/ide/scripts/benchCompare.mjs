#!/usr/bin/env node
// The historical Electron baseline against the Tauri build on the same machine, interleaved,
// so runner noise falls on both (R0/R14 of the migration, docs/ide/tauri-migration.md).
//
//   node scripts/benchCompare.mjs --baseline=<dir> [--rounds=4] [--runs=3] [--idle-seconds=15] [--trace-tauri] [--out=<file.json>] [--summary=<file.md>] -- <tauri binary>
//
// Electron left this tree with R13 (#491). The baseline is a separate checkout of the last
// commit that had it (ide-bench.yml pins the SHA), with `npm ci` and its own `npm run build`
// done: <dir> is that checkout's root. Its Electron executable is read from its own
// node_modules/electron (path.txt), and the app is its apps/ide; nothing here needs an
// Electron package of the current tree.
//
// Each round runs scripts/bench.mjs on Electron, then on Tauri (--runs each); the first run of
// every invocation is a launch after the other shell, so it is dropped as a warm-up, and the
// medians are over every other run. Round 0's first run of each shell is reported as "cold".
// Extra environment for Tauri (CODEXR_NODE) is the caller's; on Linux run this whole script
// under xvfb-run and dbus-run-session, as the CI job does.
// --trace-tauri adds one more Tauri invocation after the rounds, outside the medians, with
// CODEXR_IPC_TRACE=1 and its warm run's stderr timed (each IPC call and asset the core serves).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IDE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
const options = Object.fromEntries((separator === -1 ? argv : argv.slice(0, separator))
    .map((arg) => arg.replace(/^--/, '').split('='))
    .map(([key, value]) => [key, value ?? 'true']));
const tauri = separator === -1 ? [] : argv.slice(separator + 1);
if (tauri.length === 0 || !options.baseline || options.baseline === 'true') {
    console.error('Usage: node scripts/benchCompare.mjs --baseline=<checkout of the Electron baseline> [--rounds=4] [--runs=3] -- <tauri binary>');
    process.exit(2);
}

/** The baseline's launch command: its Electron executable, then its app folder (apps/ide). */
function baselineCommand(root) {
    const electronPackage = path.join(root, 'node_modules', 'electron');
    const pathFile = path.join(electronPackage, 'path.txt');
    if (!fs.existsSync(pathFile)) {
        throw new Error(`No Electron executable in ${electronPackage}: run \`npm ci\` in the baseline checkout (with ELECTRON_SKIP_BINARY_DOWNLOAD unset).`);
    }
    const executable = path.join(electronPackage, 'dist', fs.readFileSync(pathFile, 'utf8').trim());
    const app = path.join(root, 'apps', 'ide');
    if (!fs.existsSync(path.join(app, 'out', 'main', 'index.cjs'))) {
        throw new Error(`The baseline is not built (${path.join(app, 'out', 'main', 'index.cjs')} is missing): run \`npm run ide:build\` in it.`);
    }
    // Chromium refuses to start as root without --no-sandbox (containers); never passed for a normal user.
    const sandbox = typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : [];
    return [executable, ...sandbox, app];
}
const rounds = Number(options.rounds ?? 4);
const runs = Number(options.runs ?? 3);
const idleSeconds = Number(options['idle-seconds'] ?? 15);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-compare-'));

const shells = [
    { label: 'electron', command: ['--', ...baselineCommand(path.resolve(options.baseline))] },
    { label: 'tauri', command: ['--', path.resolve(tauri[0]), ...tauri.slice(1)] },
];
const collected = { electron: { cold: null, warm: [] }, tauri: { cold: null, warm: [] } };

for (let round = 0; round < rounds; round += 1) {
    for (const shell of shells) {
        const out = path.join(scratch, `${shell.label}-${round}.json`);
        const result = spawnSync(process.execPath, [path.join(IDE_ROOT, 'scripts', 'bench.mjs'), `--label=${shell.label}`, `--runs=${runs}`, `--idle-seconds=${idleSeconds}`, `--out=${out}`, ...shell.command], { stdio: ['ignore', 'ignore', 'inherit'] });
        if (result.status !== 0) {
            console.error(`[compare] ${shell.label} failed in round ${round} (${result.status}).`);
            process.exit(1);
        }
        const report = JSON.parse(fs.readFileSync(out, 'utf8'));
        if (round === 0) {
            collected[shell.label].cold = report.results[0];
        }
        collected[shell.label].warm.push(...report.results.slice(1));
    }
}

if (options['trace-tauri'] !== undefined) {
    const shell = shells[1];
    console.error('[compare] traced Tauri invocation (not in the medians):');
    spawnSync(process.execPath, [path.join(IDE_ROOT, 'scripts', 'bench.mjs'), '--label=tauri-trace', '--runs=2', '--trace-runs=1', `--idle-seconds=2`, `--out=${path.join(scratch, 'tauri-trace.json')}`, ...shell.command], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, CODEXR_IPC_TRACE: '1' } });
}

const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const round1 = (value) => Math.round(value * 10) / 10;
const METRICS = [
    ['Spawn to usable (ms)', (r) => r.readyMs],
    ['Page: explorer ready (ms)', (r) => r.renderer.workbenchReadyMs],
    ['Page: editor ready (ms)', (r) => r.renderer.editorReadyMs],
    ['Page: editor first line drawn (ms)', (r) => r.renderer.editorFirstViewLineMs ?? -1],
    ['Page: terminal ready (ms)', (r) => r.renderer.terminalReadyMs],
    ['CPU time to usable (ms)', (r) => r.startupCpuMs],
    ['Memory PSS (MB, Linux)', (r) => r.pssMB],
    ['Memory private (MB, Windows)', (r) => r.privateMB],
    ['Memory RSS (MB)', (r) => r.rssMB],
    ['Processes', (r) => r.processes],
    ['Idle CPU (%)', (r) => r.idleCpuPct],
    ['Page: plain JS loop (ms)', (r) => r.renderer.jsLoopMs ?? 0],
    ['Page: animation frames per second', (r) => r.renderer.framesPerSecond ?? 0],
    ['Page: zero-delay timer (ms)', (r) => r.renderer.timerDelayMs ?? 0],
    ['Page: IPC round trip (ms)', (r) => r.renderer.ipcRoundTripMs ?? 0],
    ['Page: fetch of index.html (ms)', (r) => r.renderer.assetFetchMs ?? 0],
];
const rows = METRICS.map(([name, pick]) => {
    const electron = round1(median(collected.electron.warm.map(pick)));
    const tauriValue = round1(median(collected.tauri.warm.map(pick)));
    const change = electron ? Math.round(((tauriValue - electron) / electron) * 1000) / 10 : null;
    return { name, electron, tauri: tauriValue, change };
}).filter((row) => row.electron !== 0 || row.tauri !== 0);
const cold = { electron: collected.electron.cold.readyMs, tauri: collected.tauri.cold.readyMs };

const summary = {
    platform: `${process.platform}-${process.arch}`,
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cores: os.cpus().length,
    totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
    rounds,
    runsPerRound: runs,
    warmRunsPerShell: collected.electron.warm.length,
    cold,
    rows,
    raw: collected,
};
fs.writeFileSync(options.out ?? path.join(IDE_ROOT, `bench-compare-${process.platform}.json`), `${JSON.stringify(summary, null, 2)}\n`);

const sign = (value) => (value === null ? '' : `${value > 0 ? '+' : ''}${value} %`);
const markdown = [
    `### Electron vs Tauri on ${summary.platform} (${summary.cpu}, ${summary.cores} cores)`,
    '',
    `Electron: the baseline build at ${options['baseline-ref'] ?? path.resolve(options.baseline)}. ${rounds} interleaved rounds, ${collected.electron.warm.length} warm runs per shell (medians); first launch: Electron ${cold.electron} ms, Tauri ${cold.tauri} ms.`,
    '',
    '| Metric | Electron | Tauri | Change |',
    '|---|---|---|---|',
    ...rows.map((row) => `| ${row.name} | ${row.electron} | ${row.tauri} | ${sign(row.change)} |`),
    '',
].join('\n');
if (options.summary) {
    fs.appendFileSync(options.summary, markdown);
}
console.log(markdown);
