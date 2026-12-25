'use strict';

/**
 * Which chat the scene follows in Agent Flow (#1124, #1144): the one asked
 * for, the wait for a chat that has written nothing yet, and what the scene
 * record says of who opened it (#1126).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { core, createRuntime } = require('./helpers/runtimeHarness.cjs');
const { loadTs } = require('./helpers/loadTs.cjs');

const { registerAgentFlowController } = core('agent-flow/agentFlowService.ts');

const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-claude-'));
const configured = process.env.CLAUDE_CONFIG_DIR;
let kit;
/** What the scene's Agent Flow was asked to open, in order. */
const opened = [];
let unregister = () => {};

function showAgentFlow(open = (id) => opened.push(id)) {
    unregister();
    unregister = registerAgentFlowController({ service: { root: kit.root, open }, activate: () => opened.push('shown') });
}

/** A chat of Claude Code in the project, as its transcript. */
function writeChat(id) {
    const folder = path.join(claude, 'projects', kit.root.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${id}.jsonl`), `${JSON.stringify({ type: 'user', sessionId: id, cwd: kit.root, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } })}\n`);
}

const recordedOwner = () => JSON.parse(fs.readFileSync(kit.paths.sceneFile, 'utf8')).owner.sessionId;
const follow = async (chat) => (await kit.runtime.openScene({ open: false, view: 'agent-flow', follow: chat })).agentFlow;

async function until(condition) {
    for (let tries = 0; tries < 200 && !condition(); tries++) {
        await new Promise((resolve) => { setTimeout(resolve, 5); });
    }
    assert.ok(condition());
}

test.before(async () => {
    process.env.CLAUDE_CONFIG_DIR = claude;
    kit = await createRuntime({ agentFlowTimeoutMs: 20, chatPollMs: 10, followContext: () => ({ clientName: 'claude-code', envSessionId: 'chat-env' }) });
    writeChat('chat-a');
});
test.after(async () => {
    unregister();
    await kit.close();
    if (configured === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = configured; }
    fs.rmSync(claude, { recursive: true, force: true });
});

test('a scene whose Agent Flow does not come up says so and keeps its view', async () => {
    const { agentFlow } = await kit.analyze({ view: 'agent-flow', follow: 'chat-a' });
    assert.deepEqual(agentFlow, {
        sourceId: null, agent: null, label: null, live: false,
        summary: 'Agent Flow could not be opened in this scene; it shows its default view. Pick the session in the scene\'s Analyses menu.',
    });
    assert.equal(recordedOwner(), 'chat-env');
    showAgentFlow(() => { throw new Error('gone'); });
    assert.equal((await follow('chat-a')).sourceId, null);
});

test('the chat asked for is shown, told and recorded as the one that opened the scene', async () => {
    showAgentFlow();
    opened.length = 0;
    const flow = await follow('chat-a');
    assert.deepEqual(opened, ['claude-code:chat-a', 'shown']);
    assert.equal(flow.sourceId, 'claude-code:chat-a');
    assert.equal(flow.agent, 'Claude Code');
    assert.deepEqual((await kit.runtime.status()).agentFlow, flow);
    assert.equal(recordedOwner(), 'chat-a');
});

test('a chat with no transcript falls back to the newest, and is followed once it writes', async () => {
    opened.length = 0;
    assert.equal((await follow('chat-b')).sourceId, 'claude-code:chat-a');
    assert.equal(recordedOwner(), 'chat-a');
    kit.runtime.followWhenStarted('chat-b');
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    assert.deepEqual(opened, ['claude-code:chat-a', 'shown']);
    writeChat('chat-b');
    await until(() => opened.length === 4 && recordedOwner() === 'chat-b');
    assert.deepEqual(opened.slice(2), ['claude-code:chat-b', 'shown']);
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    assert.equal(opened.length, 4, 'once');
});

test('another chat asked for replaces the one waited for; a new scene waits for none', async () => {
    opened.length = 0;
    kit.runtime.followWhenStarted('chat-c');
    kit.runtime.followWhenStarted('chat-d');
    writeChat('chat-c');
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    assert.deepEqual(opened, []);
    await kit.analyze();
    assert.equal((await kit.runtime.status()).agentFlow, null, 'a new scene follows nobody');
    writeChat('chat-d');
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    assert.deepEqual(opened, []);
});

test('#1304 after /clear the scene goes on with the window under its new id, in the view it has; another chat it shows stays', async () => {
    await kit.analyze();
    let shown = null;
    unregister();
    unregister = registerAgentFlowController({ service: { root: kit.root, open: (id) => { shown = id; opened.push(id); }, getEntity: () => ({ sourceId: shown }) }, activate: () => opened.push('shown') });
    await follow('chat-a');
    opened.length = 0;
    assert.equal(await kit.runtime.chatGoesOn('chat-x', 'chat-y'), true);
    writeChat('chat-y');
    assert.equal(await kit.runtime.chatGoesOn('chat-a', 'chat-e'), true);
    assert.equal(recordedOwner(), 'chat-e', 'the hook that closes the scene with its chat knows it');
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    assert.deepEqual(opened, []);
    writeChat('chat-e');
    await until(() => opened.length > 0);
    assert.deepEqual(opened, ['claude-code:chat-e'], 'the view is not changed');
    // Without a scene here, the window that serves it is told.
    const asked = [];
    await loadTs('mcp/launcherCommand.ts').tellChatGoesOn({ chatGoesOn: async () => false, askOwner: async (request) => { asked.push(request); return '{}'; } }, 'a', 'b');
    assert.deepEqual(asked, [{ tool: 'plugin_event', args: { event: 'goes-on', session: 'b', after: 'a' } }]);
});

test('#1331 /clear twice, or before the first message, still ends in the last chat of the window', async () => {
    await follow('chat-a');
    opened.length = 0;
    await kit.runtime.chatGoesOn('chat-a', 'chat-f');
    await kit.runtime.chatGoesOn('chat-f', 'chat-g');
    writeChat('chat-g');
    await until(() => opened.length > 0);
    assert.deepEqual(opened, ['claude-code:chat-g'], 'the view is not changed');
    // /code-xr was the first thing typed, and /clear the second.
    opened.length = 0;
    kit.runtime.followWhenStarted('chat-h');
    await kit.runtime.chatGoesOn('chat-h', 'chat-i');
    writeChat('chat-i');
    await until(() => recordedOwner() === 'chat-i');
    assert.deepEqual(opened, ['claude-code:chat-i', 'shown']);
});

test('#1331 /clear while the scene switches to the chat, or while another window waits for its own', async () => {
    let shown = null;
    const show = () => registerAgentFlowController({ service: { root: kit.root, open: (id) => { shown = id; }, getEntity: () => ({ sourceId: shown }) }, activate: () => {} });
    unregister();
    // Agent Flow takes a moment to come up in the page.
    const switched = follow('chat-a');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const wentOn = kit.runtime.chatGoesOn('chat-a', 'chat-j');
    unregister = show();
    await wentOn;
    await switched;
    writeChat('chat-j');
    await until(() => shown === 'claude-code:chat-j');
    // And twice in that moment.
    unregister();
    const again = follow('chat-a');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    await kit.runtime.chatGoesOn('chat-a', 'chat-z');
    await kit.runtime.chatGoesOn('chat-z', 'chat-y2');
    // There and back: neither waits for the other.
    await kit.runtime.chatGoesOn('chat-y2', 'chat-z');
    await kit.runtime.chatGoesOn('chat-z', 'chat-y2');
    unregister = show();
    await again;
    writeChat('chat-y2');
    await until(() => shown === 'claude-code:chat-y2');
    assert.equal(recordedOwner(), 'chat-y2');
    // Another window typed /code-xr as its first thing; then this one types /clear.
    kit.runtime.followWhenStarted('chat-k');
    await kit.runtime.chatGoesOn('chat-y2', 'chat-l');
    writeChat('chat-k');
    await until(() => shown === 'claude-code:chat-k');
    writeChat('chat-l');
    await new Promise((resolve) => { setTimeout(resolve, 40); });
    assert.equal(shown, 'claude-code:chat-k', 'the one asked for last');
});

test('#1366 an old chat that was resumed is shown at once, however many newer ones there are', async () => {
    writeChat('chat-old');
    const file = path.join(claude, 'projects', kit.root.replace(/[^a-zA-Z0-9]/g, '-'), 'chat-old.jsonl');
    fs.utimesSync(file, 1, 1);
    for (let i = 0; i < 25; i += 1) { writeChat(`newer-${i}`); }
    assert.equal((await follow('chat-old')).sourceId, 'claude-code:chat-old');
});

test('#1337 /clear during the analysis: the scene is recorded as of the chat that goes on', async () => {
    const { AnalysisOrchestrator } = core('analysis/analysisOrchestrator.ts');
    const works = AnalysisOrchestrator.orchestrateAnalysis;
    AnalysisOrchestrator.orchestrateAnalysis = async (...args) => {
        await kit.runtime.chatGoesOn('chat-a', 'chat-m');
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        return works(...args);
    };
    await kit.analyze({ view: 'agent-flow', follow: 'chat-a' });
    AnalysisOrchestrator.orchestrateAnalysis = works;
    assert.equal(recordedOwner(), 'chat-m');
});

test('answering another chat follows it, but the scene stays with the chat that opened it', async () => {
    const owner = recordedOwner();
    kit.runtime.setAnswerOthers(async () => JSON.stringify(await follow('chat-a')));
    await kit.analyze();
    const { link } = JSON.parse(fs.readFileSync(kit.paths.sceneFile, 'utf8'));
    const { askSceneLink } = require('./helpers/loadTs.cjs').loadTs('runtime/sceneLink.ts');
    const answer = JSON.parse(await askSceneLink(link, { tool: 'run_command', args: {} }));
    assert.equal(answer.sourceId, 'claude-code:chat-a');
    assert.equal(recordedOwner(), owner);
});
