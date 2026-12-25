'use strict';

/**
 * Agent Flow process metrics (#1129, docs/agent-flow/process-metrics.md):
 * the report built from the scripted sample session, its CSV/JSON
 * serializers, the privacy rules, the ZIP the scene downloads, the room
 * message that serves it and the experiment mode's attachment seam.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { buildAgentFlowDataset } = out('agentFlowBuilder.js');
const R = out('agentFlowReport.js');
const { createZip, crc32, agentFlowReportArchive, agentFlowExperimentFiles } = out('agentFlowReportArchive.js');
const { AgentFlowService, registerAgentFlowController } = out('agentFlowService.js');
const { PushAgentTraceSource } = out('agentTraceSources.js');
const { AgentFlowBridge } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'agentFlowBridge.js'));
const { sampleEvents, sampleMcpEvents, sampleBaseMetrics, EXT_ROOT, T0 } = require('../manual/agent-flow/sampleSession.cjs');

const SECRET_LABEL = 'The dependency graph tooltip should show fan-in';
const sessionInfo = { id: 'claude-code:6f1c-session', source: 'claude-code', agent: 'Claude Code', label: SECRET_LABEL, startedAt: T0, updatedAt: T0, live: false };

function sampleDataset(events = sampleEvents(EXT_ROOT)) {
    return buildAgentFlowDataset({ root: EXT_ROOT, session: sessionInfo, events, baseMetrics: sampleBaseMetrics(EXT_ROOT), revision: 1, now: T0 }).dataset;
}

/** Reads a ZIP with deflated entries back into { name: text }. */
function unzip(buffer) {
    const files = {};
    const endAt = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const count = buffer.readUInt16LE(endAt + 10);
    let at = buffer.readUInt32LE(endAt + 16);
    for (let i = 0; i < count; i += 1) {
        assert.equal(buffer.readUInt32LE(at), 0x02014b50);
        const method = buffer.readUInt16LE(at + 10);
        const crc = buffer.readUInt32LE(at + 16);
        const packed = buffer.readUInt32LE(at + 20);
        const nameLength = buffer.readUInt16LE(at + 28);
        const local = buffer.readUInt32LE(at + 42);
        const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
        const dataAt = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
        const data = buffer.subarray(dataAt, dataAt + packed);
        const raw = method === 8 ? zlib.inflateRawSync(data) : data;
        assert.equal(crc32(raw), crc, `${name}: CRC`);
        files[name] = raw.toString('utf8');
        at += 46 + nameLength;
    }
    return files;
}

test('test commands are recognised across ecosystems', () => {
    for (const command of ['npm test', 'npm run test:unit -- x', 'cd app && pnpm test', 'yarn test', 'npx vitest run', 'pytest -q tests', 'python3 -m pytest', 'python -m unittest discover',
        'go test ./...', 'cargo test', 'dotnet test', './gradlew test', 'node --test test/a.test.cjs', 'make test', 'jest --watch=false', 'mvn test']) {
        assert.equal(R.isTestCommand(command), true, command);
    }
    for (const command of ['npm run lint', 'npm run build', 'git commit -m "test"', 'cat test/a.cjs', 'echo testing', 'npm install jest-cli', '', null]) {
        assert.equal(R.isTestCommand(command), false, String(command));
    }
});

test('the sample session: session, turn and step metrics', () => {
    const report = R.buildAgentFlowReport(sampleDataset());
    const s = report.session;
    assert.equal(report.format, 'codexr-agent-flow-report');
    assert.deepEqual([s.turns, s.steps, s.subagents, s.footprint], [4, 33, 2, 15]);
    assert.deepEqual([s.reads, s.writes, s.searches, s.executes, s.failures], [13, 9, 4, 4, 1]);
    assert.equal(s.timeToFirstWriteMs, 91000, 'the first Edit comes 91 s after the first prompt');
    assert.equal(s.activeMs, 42000 + 67000 + 37000 + 28000);
    assert.equal(s.betweenTurnsMs, 40000 + 55000 + 30000);
    assert.deepEqual([s.permissionWaits, s.permissionWaitMs], [1, 6000], 'the wait lasts until the person answers, not until the next step');
    assert.deepEqual([s.testRuns, s.testsPassed, s.testsFailed], [3, 2, 1], 'npm run lint is no test run');
    assert.deepEqual([s.idleMs, s.idleGaps, s.idleThresholdMs], [0, 0, 30000]);
    assert.equal(s.mcpCalls, 0);
    assert.equal(s.sessionKey, R.shortHash(sessionInfo.id));

    assert.deepEqual(report.turns.map((t) => t.durationMs), [42000, 67000, 37000, 28000]);
    assert.deepEqual(report.turns.map((t) => t.timeToFirstWriteMs), [null, 9000, 14000, 4000]);
    assert.deepEqual(report.turns.map((t) => t.filesWritten), [0, 3, 2, 4]);
    assert.deepEqual(report.turns.map((t) => t.subagentsSpawned), [2, 0, 0, 0]);
    assert.equal(report.turns[0].stepsByKind.read, 9);
    assert.equal(report.turns[1].failures, 1);

    const steps = report.steps;
    assert.equal(steps.length, 33);
    assert.deepEqual(steps.map((row) => row.step), steps.map((_, i) => i + 1));
    const sub = steps.filter((row) => row.actorKind === 'subagent');
    assert.equal(sub.length, 6);
    assert.deepEqual(steps[3], {
        step: 4, turn: 1, actor: 1, actorKind: 'subagent', kind: 'read', tool: 'Read', status: 'done', startMs: 11000, durationMs: 4000,
        files: ['templates/components/codexr/dependency-graph/dependencyGraphRuntime/edgesAndHighlights.js'], linesAdded: null, linesRemoved: null,
        exitCode: null, isTest: false, testResult: null, mcpServer: null, mcpTool: null,
    });
    const failedTest = steps[20];
    assert.deepEqual([failedTest.kind, failedTest.isTest, failedTest.testResult, failedTest.exitCode], ['execute', true, 'fail', 1]);
    assert.equal(steps[32].durationMs, 5000, 'the last step lasts until its turn ends');
});

test('idle time: gaps over the threshold, never the ones that start at a permission wait', () => {
    const report = R.buildAgentFlowReport(sampleDataset(), { idleThresholdMs: 8000 });
    const turn2 = report.turns[1];
    // Turn 2's starts: 0 (prompt), 4, 9, 14, 19, 24, 28 (wait), 42, 47, 52, 61, 67 (end) s: only 52 -> 61 is over 8 s.
    assert.deepEqual([turn2.idleMs, turn2.idleGaps], [9000, 1]);
    assert.equal(report.session.idleThresholdMs, 8000);
    assert.equal(report.session.idleGaps, report.turns.reduce((sum, t) => sum + t.idleGaps, 0));
    assert.equal(R.buildAgentFlowReport(sampleDataset(), { idleThresholdMs: -1 }).options.idleThresholdMs, 30000, 'a bad threshold falls back to the default');
});

test('privacy: no prompt, title, label, absolute path or command text unless asked for', () => {
    const report = R.buildAgentFlowReport(sampleDataset());
    // The codebook is fixed text (it names example commands): the data files are what is checked.
    const { 'codebook.md': _codebook, ...data } = R.agentFlowReportFiles(report);
    const everything = Object.values(data).join('\n');
    assert.ok(!everything.includes(SECRET_LABEL), 'neither the prompt nor the session label');
    assert.ok(!everything.includes('Go ahead and implement'), 'no prompt of a later turn');
    assert.ok(!everything.includes(EXT_ROOT), 'no absolute path');
    assert.ok(!everything.includes('npm run'), 'no command text');
    assert.ok(!everything.includes('Map the tooltip code'), 'no sub-agent description');
    assert.ok(!everything.includes(sessionInfo.id), 'the session id only as its hash');
    assert.ok(!/T\d\d:\d\d/.test(R.stepsCsv(report) + R.turnsCsv(report) + R.sessionJson(report)), 'no time of day');
    const withCommands = R.buildAgentFlowReport(sampleDataset(), { includeCommands: true });
    assert.equal(withCommands.steps[20].command, 'npm run test:unit -- dependencyGraphTooltip');
    assert.equal(withCommands.steps[0].command, null);
    assert.ok(R.stepsCsv(withCommands).split('\n')[0].endsWith(',command'));
});

test('CSV and JSON serializers: headers, one row per record, formula cells defused', () => {
    const report = R.buildAgentFlowReport(sampleDataset());
    const steps = R.stepsCsv(report).trim().split('\n');
    assert.equal(steps[0], R.STEP_COLUMNS.join(','));
    assert.equal(steps.length, 34);
    const turns = R.turnsCsv(report).trim().split('\n');
    assert.equal(turns[0], R.TURN_COLUMNS.join(','));
    assert.equal(turns.length, 5);
    assert.equal(turns[0].split(',').length, turns[2].split(',').length);
    assert.deepEqual(JSON.parse(R.reportJson(report)), JSON.parse(JSON.stringify(report)));
    assert.equal(JSON.parse(R.sessionJson(report)).session.steps, 33);
    assert.equal(R.csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
    assert.equal(R.csvCell('-1'), "'-1");
    assert.equal(R.csvCell(-1), '-1');
    assert.equal(R.csvCell(true), '1');
    const codebook = R.agentFlowCodebookMarkdown();
    for (const column of [...R.STEP_COLUMNS, ...R.TURN_COLUMNS]) {
        const documented = [...R.AGENT_FLOW_CODEBOOK.steps, ...R.AGENT_FLOW_CODEBOOK.turns].some((entry) => entry.column.split(', ').includes(column));
        assert.ok(documented, `${column} is in the codebook`);
    }
    for (const key of Object.keys(report.session)) {
        assert.ok(R.AGENT_FLOW_CODEBOOK.session.some((entry) => entry.column.split(', ').includes(key)), `${key} is in the codebook`);
    }
    assert.ok(codebook.includes('## steps.csv') && codebook.includes('## turns.csv') && codebook.includes('## session.json'));
});

test('MCP calls are reported with their server and tool', () => {
    const report = R.buildAgentFlowReport(sampleDataset(sampleMcpEvents(EXT_ROOT)));
    const calls = report.steps.filter((row) => row.kind === 'mcp');
    assert.ok(calls.length > 0);
    assert.equal(report.session.mcpCalls, calls.length);
    assert.ok(calls.every((row) => typeof row.mcpServer === 'string' && typeof row.mcpTool === 'string'));
    assert.ok(report.session.mcpServersLoaded >= report.session.mcpServersCalled && report.session.mcpServersCalled > 0);
    assert.equal(report.turns.reduce((sum, t) => sum + t.mcpCalls, 0), calls.length);
});

test('a live session: an open turn has no duration and its last steps none either', () => {
    const events = sampleEvents(EXT_ROOT);
    const lastEnd = events.map((e) => e.type).lastIndexOf('turn-end');
    const dataset = sampleDataset(events.slice(0, lastEnd));
    dataset.session = { ...dataset.session, live: true };
    const report = R.buildAgentFlowReport(dataset);
    assert.equal(report.turns[3].durationMs, null);
    assert.equal(report.steps.at(-1).durationMs, null);
    assert.equal(report.steps.at(-2).durationMs, 9000, 'a step followed by one of its actor still has one');
});

test('the ZIP holds every report file under one folder and reads back byte for byte', () => {
    const dataset = sampleDataset();
    const archive = agentFlowReportArchive(dataset, {}, Date.parse('2026-12-21T15:30:00Z'));
    assert.match(archive.fileName, /^agent-flow-metrics-2026-12-21-[0-9a-f]{8}\.zip$/);
    const files = unzip(Buffer.from(archive.base64, 'base64'));
    const base = archive.fileName.replace(/\.zip$/, '');
    assert.deepEqual(Object.keys(files).sort(), ['agent-flow-report.json', 'codebook.md', 'session.json', 'steps.csv', 'turns.csv'].map((n) => `${base}/${n}`));
    assert.equal(files[`${base}/steps.csv`], R.stepsCsv(R.buildAgentFlowReport(dataset)));
    assert.deepEqual(unzip(createZip({ 'a.txt': '', 'ñ/b.csv': 'x,y\n' })), { 'a.txt': '', 'ñ/b.csv': 'x,y\n' });
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

function serviceWithSample(t) {
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-af-report-'));
    t.after(() => fs.rmSync(staticRoot, { recursive: true, force: true }));
    const service = new AgentFlowService({ root: EXT_ROOT, staticRoot, throttleMs: 0, now: () => T0 });
    const source = new PushAgentTraceSource('fixture:report', 'fixture', 'Fixture', 'Sample');
    source.push(sampleEvents(EXT_ROOT));
    service.openSource(source);
    service.rebuildNow();
    t.after(() => service.dispose());
    return service;
}

test('the room message: local viewers get the ZIP, guests and empty scenes an error', (t) => {
    const service = serviceWithSample(t);
    const bridge = new AgentFlowBridge({ agentFlow: { service } });
    const sent = [];
    const context = (local) => ({ local, role: local ? 'host' : 'guest', send: (message) => sent.push(message) });
    assert.equal(bridge.handleMessage(context(true), { type: 'agent-flow-metrics-request', payload: {} }), true);
    const reply = sent.pop();
    assert.equal(reply.type, 'agent-flow-metrics');
    assert.equal(reply.payload.steps, 33);
    assert.equal(reply.payload.turns, 4);
    assert.ok(Object.keys(unzip(Buffer.from(reply.payload.base64, 'base64'))).some((name) => name.endsWith('/turns.csv')));
    bridge.handleMessage(context(false), { type: 'agent-flow-metrics-request', payload: {} });
    assert.equal(sent.pop().type, 'agent-flow-error', 'a remote guest never gets the metrics');
    service.close();
    bridge.handleMessage(context(true), { type: 'agent-flow-metrics-request', payload: {} });
    assert.match(sent.pop().payload.message, /Open an agent session first/);
});

test('the experiment seam: the open sessions\' report files, flat and prefixed', (t) => {
    const service = serviceWithSample(t);
    const unregister = registerAgentFlowController({ service, activate() {} });
    t.after(unregister);
    const files = agentFlowExperimentFiles();
    const key = R.shortHash('fixture:report');
    assert.deepEqual(Object.keys(files).sort(), ['codebook.md', 'report.json', 'session.json', 'steps.csv', 'turns.csv'].map((n) => `agent-flow-${key}-${n}`));
    assert.ok(files[`agent-flow-${key}-steps.csv`].startsWith('session_key,step,'));
    service.close();
    assert.deepEqual(agentFlowExperimentFiles(), {}, 'nothing open, nothing attached');
});
