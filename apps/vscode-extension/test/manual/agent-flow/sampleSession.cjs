'use strict';
/**
 * A scripted, deterministic agent session over the extension's own sources,
 * used by the Agent Flow harness, the runtime tests and the screenshots. It
 * reads like a real Claude Code session: explore, implement, a failing test,
 * a fix, a passing test. Paths are relative to the extension root.
 *
 * `node test/manual/agent-flow/sampleSession.cjs` (after `npm run compile-tests`)
 * writes `sample-dataset.json` next to this file from the real file sizes.
 */
const fs = require('fs');
const path = require('path');

const EXT_ROOT = path.resolve(__dirname, '..', '..', '..');
const T0 = Date.parse('2026-11-28T09:00:00Z');

const TOOLTIPS = 'templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js';
const PROJECTION = 'templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js';
const SUMMARY = 'templates/components/livepanel/dependencySummaryPanel.js';
const NEW_TEST = 'test/analysis/dependencyGraphTooltip.test.cjs';
// The last turn tidies up: the test is renamed, an old module removed (the timeline lifecycle).
const MOVED_TEST = 'test/analysis/dependencyGraphFanTooltip.test.cjs';
const REMOVED_MODULE = 'templates/components/livepanel/charts.js';

/**
 * The lines each step read or wrote (the function floors), as a Claude Code
 * transcript states them: read windows and patch hunks, numbered against the
 * extension's sources when the sample was made. `sampleFunctions` below
 * applies the same edits to those files' real functions.
 */
const SAMPLE_LINES = {
    readLegendCard: [{ path: TOOLTIPS, start: 90, end: 200 }],
    // A new `fanInOutRows` right after positionPinnedTooltip (13 lines in).
    addFanRows: [{ path: TOOLTIPS, hunks: [{ oldStart: 244, oldLines: 1, newStart: 244, newLines: 14, added: [[245, 257]] }] }],
    // Inside buildExternalSummaryDataset.
    editSummary: [{ path: PROJECTION, hunks: [{ oldStart: 200, oldLines: 1, newStart: 200, newLines: 6, added: [[200, 205]], removedAt: [200] }], removedIdentifiers: ['confidence'] }],
    readFanRows: [{ path: TOOLTIPS, start: 244, end: 257 }],
    fixFanRows: [{ path: TOOLTIPS, hunks: [{ oldStart: 250, oldLines: 2, newStart: 250, newLines: 2, added: [[250, 251]], removedAt: [250] }], removedIdentifiers: ['fanIn', 'length'] }],
    // nodeRows changes one line and a new `fanRows` follows it.
    panelRows: [{ path: SUMMARY, hunks: [
        { oldStart: 141, oldLines: 1, newStart: 141, newLines: 1, added: [[141, 141]], removedAt: [141] },
        { oldStart: 149, oldLines: 1, newStart: 149, newLines: 18, added: [[150, 166]] },
    ], removedIdentifiers: ['rows'] }],
    // renderBudgetNotice (5 lines after the earlier edit) is deleted: its floor comes down.
    dropNotice: [{ path: PROJECTION, hunks: [{ oldStart: 483, oldLines: 5, newStart: 482, newLines: 0, removedAt: [483], removedDefs: [['renderBudgetNotice', 483]] }], removedIdentifiers: ['renderBudgetNotice', 'notice'] }],
};

/** Shifts the functions below `after` by `delta` lines (a function spanning it grows). */
function shiftFunctions(functions, after, delta) {
    return functions.map((fn) => {
        if (fn.lineStart > after) { return { ...fn, lineStart: fn.lineStart + delta, lineEnd: fn.lineEnd + delta }; }
        if (fn.lineEnd > after) { return { ...fn, lineEnd: fn.lineEnd + delta }; }
        return fn;
    });
}

/** The backend's functions of every analysable file under `folder` (root-relative paths). */
function backendFunctions(root, folder) {
    const { execFileSync } = require('child_process');
    const main = path.resolve(root, '..', '..', 'backend', 'src', 'main.py');
    const output = execFileSync('python3', [main, '--mode', 'functions', '--type', 'directory', '--target', path.join(root, folder), '--deep'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const json = output.slice(output.indexOf('=== JSON_START ===') + 18, output.indexOf('=== JSON_END ==='));
    return JSON.parse(json).map((entry) => ({
        path: `${folder}/${entry.relativePath}`,
        functions: (entry.functions || []).map((fn) => ({ name: fn.functionName, lineStart: fn.lineStart, lineEnd: fn.lineEnd })),
    }));
}

/**
 * The files' functions after the sample session: the real ones, with the
 * session's edits (SAMPLE_LINES) applied, plus the test file it creates.
 */
function sampleFunctions(root, folders) {
    const files = folders.filter((folder) => fs.existsSync(path.join(root, folder))).flatMap((folder) => backendFunctions(root, folder));
    const edit = (rel, change) => { const entry = files.find((file) => file.path === rel); if (entry) { entry.functions = change(entry.functions); } };
    edit(TOOLTIPS, (list) => [...shiftFunctions(list, 244, 13), { name: 'fanInOutRows', lineStart: 246, lineEnd: 257 }]);
    edit(PROJECTION, (list) => shiftFunctions(shiftFunctions(list, 200, 5).filter((fn) => fn.name !== 'renderBudgetNotice'), 487, -5));
    edit(SUMMARY, (list) => [...shiftFunctions(list, 149, 17), { name: 'fanRows', lineStart: 151, lineEnd: 165 }]);
    const removed = files.findIndex((file) => file.path === REMOVED_MODULE);
    if (removed >= 0) { files.splice(removed, 1); }
    files.push({ path: MOVED_TEST, functions: [
        { name: 'sampleGraph', lineStart: 6, lineEnd: 18 },
        { name: 'tooltipRowsFor', lineStart: 20, lineEnd: 31 },
        { name: '(anonymous)', lineStart: 33, lineEnd: 44 },
        { name: '(anonymous)', lineStart: 46, lineEnd: 57 },
    ] });
    return files;
}

function sampleEvents(root) {
    const abs = (rel) => path.join(root, rel);
    let t = T0;
    let n = 0;
    const tick = (s) => (t += s * 1000);
    const events = [];
    const step = (kind, tool, files, extra = {}) => {
        const id = `tool-${++n}`;
        events.push({ type: 'step', at: tick(extra.wait ?? 4), id, kind, tool, title: extra.title ?? `${tool} ${files.map((f) => path.basename(f)).join(', ')}`.trim(), status: 'running', locations: files.map((f) => ({ path: abs(f) })), ...(extra.fields ?? {}) });
        const lines = extra.lines ? { lines: extra.lines.map((touch) => ({ ...touch, path: abs(touch.path) })) } : {};
        events.push({ type: 'step', at: tick(1), id, kind, status: extra.failed ? 'failed' : 'done', ...(extra.update ?? {}), ...lines });
    };
    events.push({ type: 'turn-start', at: tick(0), prompt: 'The dependency graph tooltip should show fan-in and fan-out. Find where it is built and add both.' });
    step('search', 'Grep', [], { title: 'Grep tooltip', update: { locations: [
        'templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js',
        'templates/components/codexr/dependency-graph/dependencyGraphRuntime/edgesAndHighlights.js',
        'templates/components/common/codexrCommonRuntime.js',
        'src/core/dependencies/dependencyGraphModels.ts',
    ].map((p) => ({ path: abs(p) })) } });
    // Two sub-agents explore in parallel while the main agent reads on.
    step('delegate', 'Agent', [], { title: 'Agent: Map the tooltip code', fields: { spawns: { id: 'tool-sub-a', label: 'Map the tooltip code' } }, wait: 3 });
    const spawnA = t;
    step('delegate', 'Agent', [], { title: 'Agent: Find the dependency tests', fields: { spawns: { id: 'tool-sub-b', label: 'Find the dependency tests' } }, wait: 1 });
    const spawnB = t;
    const sub = (actor, start, kind, tool, files, extra = {}) => {
        const id = `${actor}-${++n}`;
        events.push({ type: 'step', at: start, id, kind, tool, title: extra.title ?? `${tool} ${files.map((f) => path.basename(f)).join(', ')}`.trim(), status: 'running', actor, subagent: true, locations: files.map((f) => ({ path: abs(f) })) });
        events.push({ type: 'step', at: start + 2500, id, kind, status: 'done', actor, ...(extra.update ?? {}) });
    };
    sub('tool-sub-a', spawnA + 2000, 'read', 'Read', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/edgesAndHighlights.js']);
    sub('tool-sub-a', spawnA + 6000, 'read', 'Read', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/componentCore.js']);
    sub('tool-sub-a', spawnA + 10000, 'read', 'Read', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/scalesAndControls.js']);
    sub('tool-sub-b', spawnB + 1500, 'search', 'Glob', [], { title: 'Glob test/analysis/dependency*', update: { locations: ['test/analysis/dependencyGraph.test.cjs'].map((p) => ({ path: abs(p) })) } });
    sub('tool-sub-b', spawnB + 5500, 'read', 'Read', ['test/analysis/dependencyGraph.test.cjs']);
    sub('tool-sub-b', spawnB + 9500, 'read', 'Read', ['src/core/server/analysis/dependencyGraphBridge.ts']);
    step('read', 'Read', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js'], { lines: SAMPLE_LINES.readLegendCard });
    step('read', 'Read', ['src/core/dependencies/dependencyGraphModels.ts']);
    step('read', 'Read', ['src/core/dependencies/dependencyGraphService.ts']);
    step('search', 'Glob', [], { title: 'Glob **/datasetProjection*', update: { locations: [{ path: abs('templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js') }] } });
    step('read', 'Read', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js']);
    events.push({ type: 'turn-end', at: tick(6), stopReason: 'end_turn' });

    events.push({ type: 'turn-start', at: tick(40), prompt: 'Go ahead and implement it, with a unit test.' });
    step('read', 'Read', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js']);
    step('write', 'Edit', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js'], { fields: { added: 14, removed: 3 }, lines: SAMPLE_LINES.addFanRows });
    step('write', 'Edit', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js'], { fields: { added: 6, removed: 1 }, lines: SAMPLE_LINES.editSummary });
    step('read', 'Read', ['test/analysis/dependencyGraph.test.cjs']);
    step('write', 'Write', ['test/analysis/dependencyGraphTooltip.test.cjs'], { fields: { added: 58, created: [abs('test/analysis/dependencyGraphTooltip.test.cjs')] } });
    // The agent stops for the person's permission before running the tests.
    step('wait', 'permission', [], { title: 'Allow: npm run test:unit', wait: 3, update: {} });
    events[events.length - 1].at += 5000;
    t += 5000;
    step('execute', 'Bash', [], { title: 'npm run test:unit -- dependencyGraphTooltip', fields: { command: 'npm run test:unit -- dependencyGraphTooltip' }, failed: true, update: { exitCode: 1 }, wait: 8 });
    step('read', 'Read', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js'], { lines: SAMPLE_LINES.readFanRows });
    step('write', 'Edit', ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js'], { fields: { added: 2, removed: 2 }, lines: SAMPLE_LINES.fixFanRows });
    step('execute', 'Bash', [], { title: 'npm run test:unit -- dependencyGraphTooltip', fields: { command: 'npm run test:unit -- dependencyGraphTooltip' }, update: { exitCode: 0 }, wait: 8 });
    events.push({ type: 'turn-end', at: tick(5), stopReason: 'end_turn' });

    events.push({ type: 'turn-start', at: tick(55), prompt: 'Also show them in the LivePanel dependency summary.' });
    step('search', 'Grep', [], { title: 'Grep fanIn', update: { locations: [
        'templates/components/livepanel/dependencySummaryPanel.js',
        'src/core/dependencies/dependencyGraphModels.ts',
        'templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js',
    ].map((p) => ({ path: abs(p) })) } });
    step('read', 'Read', ['templates/components/livepanel/dependencySummaryPanel.js']);
    step('write', 'Edit', ['templates/components/livepanel/dependencySummaryPanel.js'], { fields: { added: 21, removed: 4 }, lines: SAMPLE_LINES.panelRows });
    step('write', 'Edit', ['CHANGELOG.md'], { fields: { added: 2, removed: 0 } });
    step('execute', 'Bash', [], { title: 'npm run lint', fields: { command: 'npm run lint' }, update: { exitCode: 0 }, wait: 12 });
    events.push({ type: 'turn-end', at: tick(4), stopReason: 'end_turn' });

    // Every kind of change to the tree, for the timeline: a function removed,
    // a file moved and a file deleted by shell commands.
    events.push({ type: 'turn-start', at: tick(30), prompt: 'Tidy up: drop the unused render budget notice, give the new test a clearer name and remove the old charts module.' });
    step('write', 'Edit', [PROJECTION], { fields: { added: 0, removed: 5 }, lines: SAMPLE_LINES.dropNotice });
    const mv = `git mv ${NEW_TEST} ${MOVED_TEST}`;
    step('write', 'Bash', [NEW_TEST, MOVED_TEST], { title: mv, fields: { command: mv, created: [abs(MOVED_TEST)], deleted: [abs(NEW_TEST)] }, update: { exitCode: 0 } });
    const rm = `git rm ${REMOVED_MODULE}`;
    step('write', 'Bash', [REMOVED_MODULE], { title: rm, fields: { command: rm, deleted: [abs(REMOVED_MODULE)] }, update: { exitCode: 0 } });
    step('execute', 'Bash', [], { title: 'npm run test:unit', fields: { command: 'npm run test:unit' }, update: { exitCode: 0 }, wait: 8 });
    events.push({ type: 'turn-end', at: tick(4), stopReason: 'end_turn' });
    return events;
}

function walk(dir, root, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full, root, out); continue; }
        if (!/\.(ts|js|cjs)$/.test(entry.name)) { continue; }
        const text = fs.readFileSync(full, 'utf8');
        const loc = text.split('\n').filter((line) => line.trim()).length;
        const complexity = (text.match(/\b(if|for|while|case|catch)\b|\?\s|&&|\|\|/g) || []).length;
        out.push({ path: path.relative(root, full).split(path.sep).join('/'), loc, complexity, language: entry.name.endsWith('.ts') ? 'TypeScript' : 'JavaScript' });
    }
}

const SAMPLE_FOLDERS = ['src/core/dependencies', 'src/core/history', 'src/core/server/analysis', 'src/core/charts', 'templates/components/codexr/dependency-graph', 'templates/components/codexr/project-evolution', 'templates/components/livepanel', 'templates/components/common', 'test/analysis'];

function sampleBaseMetrics(root) {
    const out = [];
    for (const folder of SAMPLE_FOLDERS) {
        const dir = path.join(root, folder);
        if (fs.existsSync(dir)) { walk(dir, root, out); }
    }
    return out;
}

/**
 * The sample with MCP servers loaded and called (#601, docs/agent-flow/mcp-planets.md):
 * four servers are there from the start, a fifth loads mid-session; the main
 * agent calls GitHub and memory, a sub-agent calls the browser, and a call in
 * the last turn reaches the late server. `mcp-dataset.json` is built from it.
 */
function sampleMcpEvents(root) {
    const events = sampleEvents(root);
    const at = (seqOfId) => events.find((event) => event.type === 'step' && event.id === seqOfId).at;
    const call = (id, when, server, tool, actor) => [
        { type: 'step', at: when, id, kind: 'mcp', tool: `mcp__${server}__${tool}`, title: `${server}: ${tool}`, status: 'running', mcp: { server, tool }, ...(actor ? { actor, subagent: true } : {}) },
        { type: 'step', at: when + 1500, id, kind: 'mcp', status: 'done', ...(actor ? { actor, subagent: true } : {}) },
    ];
    const extra = [
        { type: 'mcp-servers', at: T0, servers: ['github', 'memory', 'claude-in-chrome', 'plugin_pdf-viewer_pdf'] },
        ...call('mcp-1', at('tool-1') + 1200, 'github', 'get_issue'),
        ...call('mcp-2', at('tool-sub-b-7') + 1200, 'claude-in-chrome', 'navigate', 'tool-sub-b'),
        ...call('mcp-3', at('tool-11') + 400, 'memory', 'memory_read'),
        { type: 'mcp-servers', at: at('tool-14'), servers: ['figma'] },
        ...call('mcp-4', at('tool-14') + 300, 'figma', 'get_design_context'),
        ...call('mcp-5', at('tool-20') + 300, 'github', 'create_pull_request'),
    ];
    return [...events, ...extra];
}

module.exports = { sampleEvents, sampleMcpEvents, sampleBaseMetrics, EXT_ROOT, T0 };

if (require.main === module) {
    const withMcp = process.argv.includes('--mcp');
    const { buildAgentFlowDataset } = require(path.join(EXT_ROOT, 'out', 'core', 'agent-flow', 'agentFlowBuilder.js'));
    const base = sampleBaseMetrics(EXT_ROOT);
    const current = base.map((file) => ({ ...file }));
    const bump = (rel, lines, cx) => { const f = current.find((x) => x.path === rel); if (f) { f.loc += lines; f.complexity += cx; } };
    bump('templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js', 11, 3);
    bump('templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js', 5, 1);
    bump('templates/components/livepanel/dependencySummaryPanel.js', 17, 4);
    bump('templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js', -5, 0);
    current.push({ path: MOVED_TEST, loc: 52, complexity: 2, language: 'JavaScript' });
    current.splice(current.findIndex((file) => file.path === REMOVED_MODULE), 1);
    const edges = [
        ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/viewLifecycle.js', 'templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js'],
        ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/componentCore.js', 'templates/components/codexr/dependency-graph/dependencyGraphRuntime/tooltipsAndSelection.js'],
        ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/scalesAndControls.js', 'templates/components/codexr/dependency-graph/dependencyGraphRuntime/datasetProjection.js'],
        ['src/core/server/analysis/dependencyGraphBridge.ts', 'src/core/dependencies/dependencyGraphModels.ts'],
    ];
    const { dataset } = buildAgentFlowDataset({
        root: EXT_ROOT,
        session: { id: 'sample', source: 'fixture', agent: 'Claude Code', label: 'Fan-in/fan-out tooltip (sample)', startedAt: T0, updatedAt: T0 + 600000, live: false },
        events: withMcp ? sampleMcpEvents(EXT_ROOT) : sampleEvents(EXT_ROOT),
        baseMetrics: base,
        currentMetrics: current,
        dependencyEdges: edges,
        revision: 1,
        now: T0 + 600000,
        functions: sampleFunctions(EXT_ROOT, SAMPLE_FOLDERS),
    });
    const out = path.join(__dirname, withMcp ? 'mcp-dataset.json' : 'sample-dataset.json');
    fs.writeFileSync(out, JSON.stringify(dataset, null, 1));
    console.log(`wrote ${out}: ${dataset.files.length} files, ${dataset.steps.length} steps, ${dataset.turns.length} turns`);
    console.log(JSON.stringify(dataset.metrics));
    const floors = dataset.files.reduce((sum, file) => sum + (file.floors?.length ?? 0), 0);
    const born = dataset.files.flatMap((file) => (file.floors ?? []).filter((floor) => floor.bornStep >= 0 || floor.diedStep !== undefined).map((floor) => `${file.name}:${floor.name}@${floor.bornStep}${floor.diedStep !== undefined ? `-${floor.diedStep}` : ''}`));
    console.log(`lifecycle: ${dataset.steps.filter((step) => step.created || step.deleted).map((step) => `${step.seq}:+${JSON.stringify(step.created)}-${JSON.stringify(step.deleted)}${step.moves ? ` moves ${JSON.stringify(step.moves)}` : ''}`).join(' ')}`);
    console.log(`floors: ${floors}; new: ${born.join(', ')}; steps with floor detail: ${dataset.steps.filter((step) => step.floors).map((step) => `${step.seq}:${JSON.stringify(step.floors)}`).join(' ')}`);
}
