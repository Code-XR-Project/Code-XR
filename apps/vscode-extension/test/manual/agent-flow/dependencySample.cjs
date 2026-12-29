'use strict';
/**
 * A scripted session over src/core with its real dependencies, for the
 * dependencies view (#1548, docs/agent-flow/dependencies-view.md): the agent
 * changes a file sixteen others stand on, reads three of them, and only in the
 * last turn sends two sub-agents to look at the rest.
 *
 * `node test/manual/agent-flow/dependencySample.cjs` (after `npm run compile-tests`)
 * writes `dependencies-dataset.json` next to this file.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const EXT_ROOT = path.resolve(__dirname, '..', '..', '..');
const ROOT = path.join(EXT_ROOT, 'src', 'core');
const T0 = Date.parse('2026-12-29T09:00:00Z');
const FOLDERS = ['agent-flow', 'analysis', 'charts', 'common', 'dependencies', 'drilldown', 'export', 'history', 'metrics', 'server'];
const CHANGED = 'common/containment.ts';
const CREATED = 'common/realPath.ts';
const REMOVED = 'agent-flow/applyPatch.ts';

/** What the backend answers for the folder: its JSON between the two marks. */
function backend(mode) {
    const main = path.resolve(EXT_ROOT, '..', '..', 'backend', 'src', 'main.py');
    const output = execFileSync('python3', [main, '--mode', mode, '--type', 'directory', '--target', ROOT, '--deep'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return JSON.parse(output.slice(output.indexOf('=== JSON_START ===') + 18, output.indexOf('=== JSON_END ===')));
}

const wanted = (rel) => FOLDERS.some((folder) => rel.startsWith(`${folder}/`));

/** `[user, used]` pairs of the folder, as AgentFlowService reads them from dependency-graph.json. */
function realEdges() {
    const graph = backend('dependencies');
    const byId = new Map(graph.nodes.map((node) => [node.id, node.relativePath]));
    const pairs = graph.edges.map((edge) => [byId.get(edge.source), byId.get(edge.target)])
        .filter(([from, to]) => from && to && from !== to && wanted(from) && wanted(to));
    return [...new Map(pairs.map((pair) => [pair.join('>'), pair])).values()].sort((a, b) => (a.join('>') < b.join('>') ? -1 : 1));
}

function baseMetrics() {
    const out = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { walk(full); continue; }
            if (!entry.name.endsWith('.ts')) { continue; }
            const text = fs.readFileSync(full, 'utf8');
            out.push({
                path: path.relative(ROOT, full).split(path.sep).join('/'), language: 'TypeScript',
                loc: text.split('\n').filter((line) => line.trim()).length,
                complexity: (text.match(/\b(if|for|while|case|catch)\b|\?\s|&&|\|\|/g) || []).length,
            });
        }
    };
    FOLDERS.forEach((folder) => walk(path.join(ROOT, folder)));
    return out;
}

function events(users) {
    const abs = (rel) => path.join(ROOT, rel);
    const list = [];
    let t = T0;
    let n = 0;
    const tick = (seconds) => (t += seconds * 1000);
    const step = (kind, tool, files, extra = {}) => {
        const id = `tool-${++n}`;
        const actor = extra.actor ? { actor: extra.actor, subagent: true } : {};
        const at = extra.at ?? tick(extra.wait ?? 3);
        list.push({ type: 'step', at, id, kind, tool, title: extra.title ?? `${tool} ${files.map((f) => path.basename(f)).join(', ')}`, status: 'running', locations: files.map((f) => ({ path: abs(f) })), ...actor, ...(extra.fields ?? {}) });
        list.push({ type: 'step', at: extra.at ? at + 1500 : tick(1), id, kind, status: extra.failed ? 'failed' : 'done', ...actor, ...(extra.update ?? {}) });
    };
    const turn = (prompt) => list.push({ type: 'turn-start', at: tick(20), prompt });
    const endTurn = () => list.push({ type: 'turn-end', at: tick(3), stopReason: 'end_turn' });
    const run = (command, failed) => step('execute', 'Bash', [], { title: command, fields: { command }, failed, update: { exitCode: failed ? 1 : 0 }, wait: 6 });

    turn('A link inside the project can point outside of it. Where do we check that a path stays inside the folder?');
    step('search', 'Grep', [], { title: 'Grep isInside', update: { locations: [CHANGED, ...users.slice(0, 7)].map((p) => ({ path: abs(p) })) } });
    step('read', 'Read', [CHANGED]);
    step('read', 'Read', [users[0]]);
    endTurn();

    turn('Fix it there, following the links, with the tests.');
    step('write', 'Write', [CREATED], { fields: { added: 34, created: [abs(CREATED)] } });
    step('write', 'Edit', [CHANGED], { fields: { added: 18, removed: 6 } });
    run('npm run test:unit -- containment', true);
    step('read', 'Read', [users[1]]);
    step('write', 'Edit', [users[1]], { fields: { added: 5, removed: 2 } });
    step('read', 'Read', [users[2]]);
    run('npm run test:unit -- containment', false);
    endTurn();

    turn('Now look at every other file that uses it, in parallel, and drop what nobody needs any more.');
    const agents = ['tool-sub-a', 'tool-sub-b'];
    const spawned = agents.map((id, i) => {
        step('delegate', 'Agent', [], { title: `Agent: Check the callers ${i + 1} of 2`, fields: { spawns: { id, label: `Check the callers ${i + 1}` } }, wait: 1 });
        return t;
    });
    const rest = users.slice(3);
    rest.forEach((file, order) => step('read', 'Read', [file], { actor: agents[order % 2], at: spawned[order % 2] + 2000 + order * 1700 }));
    t = spawned[1] + 4000 + rest.length * 1700;
    step('write', 'Edit', [rest[rest.length - 2]], { fields: { added: 3, removed: 3 } });
    const rm = `git rm ${REMOVED}`;
    step('write', 'Bash', [REMOVED], { title: rm, fields: { command: rm, deleted: [abs(REMOVED)] }, update: { exitCode: 0 } });
    run('npm run test:unit', false);
    endTurn();
    return list.sort((a, b) => a.at - b.at);
}

function build() {
    const { buildAgentFlowDataset } = require(path.join(EXT_ROOT, 'out', 'core', 'agent-flow', 'agentFlowBuilder.js'));
    const base = baseMetrics();
    const lines = (rel, delta) => { const file = current.find((entry) => entry.path === rel); if (file) { file.loc += delta; } };
    const current = base.filter((file) => file.path !== REMOVED).map((file) => ({ ...file }));
    // The graph is the one of the project as the session left it, like the server's.
    const edges = realEdges().filter((pair) => !pair.includes(REMOVED)).concat([[CHANGED, CREATED]]);
    const users = edges.filter(([, used]) => used === CHANGED).map(([user]) => user);
    // The busiest first: those are the ones the agent finds and reads.
    const weight = (rel) => edges.filter(([, used]) => used === rel).length;
    users.sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
    current.push({ path: CREATED, loc: 34, complexity: 5, language: 'TypeScript' });
    lines(CHANGED, 12);
    lines(users[1], 3);
    const { dataset } = buildAgentFlowDataset({
        root: ROOT,
        session: { id: 'dependencies', source: 'fixture', agent: 'Claude Code', label: 'Follow the links before trusting a path (sample)', startedAt: T0, updatedAt: T0 + 300000, live: false },
        events: events(users), baseMetrics: base, currentMetrics: current, dependencyEdges: edges, revision: 1, now: T0 + 300000,
        functions: backend('functions').filter((entry) => wanted(entry.relativePath)).map((entry) => ({
            path: entry.relativePath, functions: (entry.functions || []).map((fn) => ({ name: fn.functionName, lineStart: fn.lineStart, lineEnd: fn.lineEnd })),
        })),
    });
    return dataset;
}

if (require.main === module) {
    const dataset = build();
    const out = path.join(__dirname, 'dependencies-dataset.json');
    fs.writeFileSync(out, `${JSON.stringify(dataset)}\n`);
    console.log(`wrote ${out}: ${dataset.files.length} files, ${dataset.dependencies.length} dependencies, ${dataset.steps.length} steps`);
}
