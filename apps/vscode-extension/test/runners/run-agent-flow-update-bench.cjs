/**
 * What one live update of Agent Flow costs, with sessions of several sizes.
 *
 *   npm run compile-tests && node test/runners/run-agent-flow-update-bench.cjs
 *   OUT=<another checkout>/apps/vscode-extension/out node test/runners/run-agent-flow-update-bench.cjs
 *
 * Each size: the median and the slowest of seven updates of AgentFlowService
 * (read the metrics, build the dataset, write the files).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const out = process.env.OUT || path.resolve(__dirname, '..', '..', 'out');
const { AgentFlowService } = require(path.join(out, 'core', 'agent-flow', 'agentFlowService.js'));
const ROOT = '/repo/app';
const SIZES = [[180, 300, 0], [1000, 2000, 10], [5000, 10000, 40], [5000, 20000, 60]];

function random(seed) {
    let state = seed;
    return () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

/** A project of `files` files, and a session of `steps` steps over its first 600 with `agents` sub-agents. */
function synthetic(files, steps, agents) {
    const next = random(7);
    const metrics = Array.from({ length: files }, (_, i) => ({ path: `src/m${i % 40}/s${(i >> 3) % 9}/file${i}.ts`, loc: 20 + Math.floor(next() * next() * 900) }));
    const functions = metrics.map(({ path: file, loc }) => ({
        path: file, functions: Array.from({ length: Math.max(1, Math.floor(loc / 30)) }, (_, k) => ({ name: `f${k}`, lineStart: 1 + k * 30, lineEnd: 28 + k * 30 })),
    }));
    const pick = () => metrics[Math.floor(next() * Math.min(files, 600))].path;
    const events = [];
    const spawned = [];
    for (let i = 0; i < steps; i += 1) {
        const at = 1.79e12 + i * 3000;
        const base = { type: 'step', at, id: `s${i}`, status: next() < 0.05 ? 'failed' : 'done' };
        if (i % 60 === 0) { events.push({ type: 'turn-end', at }, { type: 'turn-start', at, prompt: `Prompt ${i / 60}` }); }
        if (spawned.length < agents && i % Math.floor(steps / (agents + 1)) === 5) {
            spawned.push(`a${i}`);
            events.push({ ...base, kind: 'delegate', tool: 'Task', title: 'Delegate', spawns: { id: `a${i}`, label: `Agent ${i}` } });
            continue;
        }
        if (spawned.length && next() < 0.5) { base.actor = spawned[Math.floor(next() * spawned.length)]; }
        const file = pick();
        const kind = next();
        if (kind < 0.5) {
            events.push({ ...base, kind: 'read', tool: 'Read', title: `Read ${file}`, locations: [{ path: file }], lines: [{ path: file, start: 1, end: 60 }] });
        } else if (kind < 0.75) {
            events.push({ ...base, kind: 'write', tool: 'Edit', title: `Edit ${file}`, locations: [{ path: file }], added: 4, removed: 1, lines: [{ path: file, hunks: [{ oldStart: 5, oldLines: 4, newStart: 5, newLines: 7 }] }] });
        } else if (kind < 0.87) {
            events.push({ ...base, kind: 'search', tool: 'Grep', title: 'Grep', hits: Array.from({ length: 8 }, pick) });
        } else {
            events.push({ ...base, kind: 'execute', tool: 'Bash', title: 'npm test', command: 'npm test', exitCode: next() < 0.2 ? 1 : 0 });
        }
    }
    return { metrics, functions, events };
}

async function measure([files, steps, agents]) {
    const { metrics, functions, events } = synthetic(files, steps, agents);
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-flow-bench-'));
    fs.writeFileSync(path.join(staticRoot, 'data.json'), JSON.stringify(metrics.map(({ path: relativePath, loc }) => ({ relativePath, codeLines: loc }))));
    const service = new AgentFlowService({ root: ROOT, staticRoot, throttleMs: 1e6, functions: async () => functions });
    service.openSource({
        id: 'bench', kind: 'fixture', agent: 'Bench', label: () => 'Bench', updatedAt: () => 0, isLive: () => true,
        follow(onEvents) { for (let i = 0; i < events.length; i += 5000) { onEvents(events.slice(i, i + 5000)); } return () => {}; },
    });
    await service.functionsSettled();
    service.rebuildNow();
    const times = Array.from({ length: 7 }, () => { const from = performance.now(); service.rebuildNow(); return performance.now() - from; }).sort((a, b) => a - b);
    console.log(`${files} files, ${steps} steps, ${agents} sub-agents: ${times[3].toFixed(0)} ms per update (slowest ${times[6].toFixed(0)})`);
    service.dispose();
    fs.rmSync(staticRoot, { recursive: true, force: true });
}

(async () => { for (const size of SIZES) { await measure(size); } })();
