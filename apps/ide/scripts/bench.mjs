// Times a session start of the IDE and measures what it costs, from outside the app,
// so the same numbers can be taken for any build of it (scripts/benchCompare.mjs runs two).
//
// Usage:
//   node scripts/bench.mjs [--runs=5] [--idle-seconds=20] [--folder=<dir>] [--out=<file.json>] [--label=<name>] [--trace-runs=0,1]
//                          [--open-delay=<ms>] [--warm-editor] -- <command> [args...]
// O30 (#533): --open-delay=<ms> clicks the file that long after the explorer appears (a person
// who looks around first: the page's idle warm-ups get their chance); readyMs leaves the delay
// out and editorOpenMs is click to drawn. --warm-editor lets the page warm the editor up at idle
// (startup/editorWarmUpPolicy.ts), which a benchmark run skips otherwise.
// With no command it launches the last build (npm run build first); its sidecar runs on
// CODEXR_NODE, the Node running this script by default.
//
// One run: spawn the app with --codexr-bench --folder=<dir>; the renderer's driver
// (src/renderer/bench/benchDriver.ts) waits for the explorer, opens package.json in
// Monaco, opens the terminal and the app prints one CODEXR_BENCH_RESULT line. From
// here we then take, for the WHOLE process tree (the app, its web processes, GPU, webview
// helpers, sidecar, extension host, shells...):
//   - readyMs       spawn -> that line (what the person waits for)
//   - startupCpuMs  CPU time the tree burnt to get there
//   - memory        after a settle pause: Linux PSS (shared pages split fairly) and RSS,
//                   macOS RSS, Windows private bytes and working set
//   - idleCpuPct    average CPU of the tree over --idle-seconds doing nothing
// and kill the tree. The median of the runs is reported; the first run is reported apart (cold-ish).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IDE_ROOT } from './viteConfigs.mjs';

const RESULT_PREFIX = 'CODEXR_BENCH_RESULT ';
const READY_TIMEOUT_MS = 180_000;
const SETTLE_MS = 5_000;
const STDERR_TAIL_LINES = 60;

const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
const options = Object.fromEntries((separator === -1 ? argv : argv.slice(0, separator))
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => { const [key, ...rest] = arg.slice(2).split('='); return [key, rest.join('=') || 'true']; }));
const runs = Number(options.runs ?? 5);
const idleSeconds = Number(options['idle-seconds'] ?? 20);
const folder = path.resolve(options.folder ?? path.join(IDE_ROOT, '..', '..'));
const label = options.label ?? 'ide';
const openDelayMs = Math.max(0, Number(options['open-delay'] ?? 0) || 0);
const warmEditor = options['warm-editor'] !== undefined && options['warm-editor'] !== 'false';
// The page's own options, passed through the core as `bench-<name>` in its query (host.rs bench_options).
const pageOptions = [...(openDelayMs > 0 ? [`--codexr-bench-open-delay=${Math.round(openDelayMs)}`] : []), ...(warmEditor ? ['--codexr-bench-warm-editor'] : [])];
// --trace-runs=0,2 (or --trace-first for run 0): those runs' stderr, each line with its
// time since launch (where a slow start goes; with CODEXR_IPC_TRACE=1 the Tauri core adds its own steps).
const traceRuns = new Set(String(options['trace-runs'] ?? (options['trace-first'] !== undefined ? '0' : '')).split(',').filter((n) => n !== '').map(Number));
let command = separator === -1 ? [] : argv.slice(separator + 1);
// A relative path to the app (a CI build) is resolved here: Windows cannot spawn one with forward slashes.
if (command.length > 0 && /[\\/]/.test(command[0]) && fs.existsSync(command[0])) {
    command[0] = path.resolve(command[0]);
}
if (command.length === 0) {
    command = [path.join(IDE_ROOT, 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'codexr-ide.exe' : 'codexr-ide')];
}

/** Every process on the machine: pid, ppid, name, memory (bytes) and CPU time (ms). */
function processTable() {
    if (process.platform === 'linux') {
        const pageSize = 4096;
        const ticks = 100; // CLK_TCK on every Linux the CI and the container run
        return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
            try {
                const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
                const close = stat.lastIndexOf(')');
                const name = stat.slice(stat.indexOf('(') + 1, close);
                const fields = stat.slice(close + 2).split(' ');
                const cpuMs = ((Number(fields[11]) + Number(fields[12])) / ticks) * 1000;
                let kind = name;
                try {
                    const type = /--type=([\w-]+)/.exec(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' '))?.[1];
                    kind = type ? `${name} (${type})` : name;
                } catch { /* gone */ }
                let pss = 0;
                try {
                    const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
                    pss = Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0) * 1024;
                } catch { /* gone or not ours */ }
                return [{ pid: Number(pid), ppid: Number(fields[1]), name: kind, rss: Number(fields[21]) * pageSize, pss, priv: 0, cpuMs }];
            } catch {
                return [];
            }
        });
    }
    if (process.platform === 'darwin') {
        const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,comm='], { encoding: 'utf8' });
        return out.trim().split('\n').map((line) => {
            const [pid, ppid, rss, time, ...comm] = line.trim().split(/\s+/);
            const parts = time.split(':').map(Number);
            const seconds = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
            return { pid: Number(pid), ppid: Number(ppid), name: path.basename(comm.join(' ')), rss: Number(rss) * 1024, pss: 0, priv: 0, cpuMs: seconds * 1000 };
        });
    }
    const json = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount,UserModeTime,KernelModeTime | ConvertTo-Json -Compress'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(json).map((p) => ({
        pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name, rss: Number(p.WorkingSetSize), pss: 0, priv: Number(p.PrivatePageCount),
        cpuMs: (Number(p.UserModeTime) + Number(p.KernelModeTime)) / 10_000,
    }));
}

/**
 * The app's tree. On macOS, WKWebView's helpers (com.apple.WebKit.*) are started by
 * launchd, not by the app, so the ones that appeared since the launch are added.
 */
function treeOf(rootPid, preexisting) {
    const table = processTable();
    const children = new Map();
    for (const p of table) {
        children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
    }
    const tree = [];
    // Visited by pid: Windows reuses pids, so a stale parent id can close a cycle.
    const seen = new Set();
    const queue = table.filter((p) => p.pid === rootPid);
    while (queue.length > 0) {
        const p = queue.shift();
        if (seen.has(p.pid)) {
            continue;
        }
        seen.add(p.pid);
        tree.push(p);
        queue.push(...(children.get(p.pid) ?? []));
    }
    if (process.platform === 'darwin') {
        const inTree = new Set(tree.map((p) => p.pid));
        tree.push(...table.filter((p) => !inTree.has(p.pid) && !preexisting.has(p.pid) && p.name.startsWith('com.apple.WebKit')));
    }
    return tree;
}

const sum = (tree, key) => tree.reduce((total, p) => total + p[key], 0);
const mb = (bytes) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function killTree(child) {
    try {
        if (process.platform === 'win32') {
            execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
        } else {
            process.kill(-child.pid, 'SIGKILL');
        }
    } catch { /* already gone */ }
}

async function oneRun(index) {
    const preexisting = new Set(processTable().map((p) => p.pid));
    const started = performance.now();
    const child = spawn(command[0], [...command.slice(1), '--codexr-bench', ...pageOptions, `--folder=${folder}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        env: { ...process.env, CODEXR_NODE: process.env.CODEXR_NODE || process.execPath },
    });
    let stdout = '';
    // The app's last stderr lines, printed when a run fails (a CI log is the only place they show).
    const stderrTail = [];
    let stderrPartial = '';
    const report = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${RESULT_PREFIX.trim()} after ${READY_TIMEOUT_MS / 1000}s`)), READY_TIMEOUT_MS);
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
            const line = stdout.split(/\r?\n/).find((l) => l.startsWith(RESULT_PREFIX));
            if (line) {
                clearTimeout(timer);
                resolve(JSON.parse(line.slice(RESULT_PREFIX.length)));
            }
        });
        // Drained so the app never blocks on a full pipe; the last lines are kept.
        child.stderr.on('data', (chunk) => {
            const lines = (stderrPartial + chunk).split(/\r?\n/);
            stderrPartial = lines.pop() ?? '';
            if (traceRuns.has(index)) {
                const at = Math.round(performance.now() - started);
                for (const line of lines) {
                    if (line.trim() !== '') {
                        console.error(`[bench] +${at} ms ${line}`);
                    }
                }
            }
            stderrTail.push(...lines);
            stderrTail.splice(0, Math.max(0, stderrTail.length - STDERR_TAIL_LINES));
        });
        // A moment for the pipes to deliver the last lines before failing.
        child.on('exit', (code) => { clearTimeout(timer); setTimeout(() => reject(new Error(`the app exited with ${code} before reporting`)), 300); });
    }).catch((error) => {
        killTree(child);
        const tail = [...stderrTail, stderrPartial].filter((line) => line.trim() !== '');
        console.error(`[bench] run ${index} failed: ${error.message}. The app's last ${tail.length} stderr lines:\n${tail.join('\n')}`);
        const out = stdout.trim();
        if (out) {
            console.error(`[bench] its stdout:\n${out.split(/\r?\n/).slice(-20).join('\n')}`);
        }
        throw error;
    });
    // The page's own diagnostics (frame rate, timers) ran before it reported: not part of the start-up.
    // Nor the --open-delay the driver waited before clicking the file.
    const readyMs = performance.now() - started - (report.diagnosticsMs ?? 0) - (report.openDelayMs ?? 0);
    const startupCpuMs = sum(treeOf(child.pid, preexisting), 'cpuMs');
    await sleep(SETTLE_MS);
    const settled = treeOf(child.pid, preexisting);
    const idleFrom = sum(settled, 'cpuMs');
    await sleep(idleSeconds * 1000);
    const idleTree = treeOf(child.pid, preexisting);
    const idleCpuPct = ((sum(idleTree, 'cpuMs') - idleFrom) / (idleSeconds * 1000)) * 100;
    killTree(child);
    await sleep(1500);
    const run = {
        run: index,
        readyMs: Math.round(readyMs),
        renderer: report,
        startupCpuMs: Math.round(startupCpuMs),
        processes: settled.length,
        pssMB: mb(sum(settled, 'pss')),
        rssMB: mb(sum(settled, 'rss')),
        privateMB: mb(sum(settled, 'priv')),
        idleCpuPct: Math.round(idleCpuPct * 100) / 100,
        byProcess: settled.map((p) => ({ name: p.name, pssMB: mb(p.pss), rssMB: mb(p.rss), privateMB: mb(p.priv) })),
    };
    console.error(`[bench] run ${index}: ready ${run.readyMs} ms, ${run.processes} processes, PSS ${run.pssMB} MB, RSS ${run.rssMB} MB, private ${run.privateMB} MB, idle CPU ${run.idleCpuPct}%, page: explorer/editor/terminal at ${Math.round(report.workbenchReadyMs)}/${Math.round(report.editorReadyMs)}/${Math.round(report.terminalReadyMs)} ms${report.editorFirstViewLineMs !== undefined ? ` (editor first line at ${Math.round(report.editorFirstViewLineMs)} ms)` : ''}${report.editorOpenMs !== undefined ? `, click to editor ${Math.round(report.editorOpenMs)} ms${report.openDelayMs ? ` after a ${report.openDelayMs} ms open delay` : ''}` : ''}${report.visibility ? ` (${report.visibility})` : ''}${report.resources ? `, slowest: ${report.resources}` : ''}${report.jsLoopMs !== undefined ? `, JS loop ${report.jsLoopMs} ms, ${report.framesPerSecond} frames/s, timer(0) ${report.timerDelayMs} ms, IPC ${report.ipcRoundTripMs} ms, asset ${report.assetFetchMs} ms` : ''}${report.failures.length ? `, failures: ${report.failures.join('; ')}` : ''}`);
    // #499: where the page's start-up went (src/renderer/startup/startupMarks.ts).
    if (report.startup) {
        console.error(`[bench] run ${index} timeline: ${report.startup}`);
    }
    return run;
}

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const results = [];
for (let index = 0; index < runs; index += 1) {
    results.push(await oneRun(index));
}
const warm = results.length > 1 ? results.slice(1) : results;
const pick = (fn) => Math.round(median(warm.map(fn)) * 10) / 10;
const summary = {
    label,
    platform: `${process.platform}-${process.arch}`,
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cores: os.cpus().length,
    totalMemMB: mb(os.totalmem()),
    folder,
    runs,
    idleSeconds,
    openDelayMs,
    warmEditor,
    first: { readyMs: results[0].readyMs, pssMB: results[0].pssMB, rssMB: results[0].rssMB },
    median: {
        readyMs: pick((r) => r.readyMs),
        workbenchReadyMs: pick((r) => r.renderer.workbenchReadyMs),
        editorReadyMs: pick((r) => r.renderer.editorReadyMs),
        editorFirstViewLineMs: pick((r) => r.renderer.editorFirstViewLineMs ?? -1),
        editorOpenMs: pick((r) => r.renderer.editorOpenMs ?? -1),
        terminalReadyMs: pick((r) => r.renderer.terminalReadyMs),
        startupCpuMs: pick((r) => r.startupCpuMs),
        processes: pick((r) => r.processes),
        pssMB: pick((r) => r.pssMB),
        rssMB: pick((r) => r.rssMB),
        privateMB: pick((r) => r.privateMB),
        idleCpuPct: pick((r) => r.idleCpuPct),
    },
    results,
};
const out = options.out ?? path.join(IDE_ROOT, `bench-${label}-${process.platform}.json`);
fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ label: summary.label, platform: summary.platform, first: summary.first, median: summary.median }, null, 2));
console.error(`[bench] written to ${out}`);
