'use strict';

/**
 * The built `codexr mcp` server over stdio (#1102, #1103, #1106): what an
 * agent client sees, with no Python environment (so nothing is analysed and
 * nothing is downloaded). The full analysis run is opt-in: CODEXR_KIT_E2E=1
 * with a ready Python environment under CODEXR_HOME.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startMcp, textOf, KIT_BIN } = require('./helpers/mcpClient.cjs');

const built = fs.existsSync(KIT_BIN);
const skip = built ? false : 'dist/codexr.js is not built (npm run build)';
const UI = 'io.modelcontextprotocol/ui';

const freshHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-home-'));
const project = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-project-'));
    fs.writeFileSync(path.join(dir, 'main.py'), 'def add(a, b):\n    return a + b\n');
    return dir;
};

async function withServer(options, run) {
    const client = startMcp({ root: options.root ?? project(), env: { CODEXR_HOME: options.home ?? freshHome(), ...(options.env ?? {}) }, args: options.args ?? [] });
    try {
        const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: options.capabilities ?? {}, clientInfo: { name: 'kit-test', version: '0' } });
        client.request('notifications/initialized', {}, 50).catch(() => undefined);
        await run(client, init.result);
    } finally {
        await client.close();
    }
}

const DATA_TOOLS = ['get_agent_turns', 'get_hotspots', 'get_metrics', 'get_scene_selection'];
const OFF = { CODEXR_SETTING_claudeSeesSelection: 'false', CODEXR_SETTING_claudeSeesTurns: 'false', CODEXR_SETTING_claudeSeesMetrics: 'false' };

test('offers the launcher and, while the rest is paused (#1120), only the data the person allows (#1215)', { skip }, async () => {
    await withServer({ capabilities: { extensions: { [UI]: {} } } }, async (client, init) => {
        assert.ok(init.capabilities.tools);
        assert.equal(init.capabilities.resources, undefined, 'no city view');
        assert.match(init.instructions, /^Code-XR launcher/);
        assert.match(init.instructions, /get_scene_selection/);
        const tools = (await client.request('tools/list', {})).result.tools;
        assert.deepEqual(tools.map((tool) => tool.name).sort(), ['analyze_project', 'clean_chats', 'focus_file', ...DATA_TOOLS, 'open_scene', 'stop_scene'].sort());
        assert.equal(tools.find((tool) => tool.name === 'analyze_project').annotations.readOnlyHint, false);
        assert.equal(tools.find((tool) => tool.name === 'get_agent_turns').annotations.readOnlyHint, true);
        const city = await client.call('show_city', {});
        assert.equal(city, undefined, 'show_city is not a tool');
        const turns = await client.call('get_agent_turns', {});
        assert.match(textOf(turns), /No Code-XR analysis|no Agent Flow record/, 'no analysis yet: it says so');
    });
});

test('with every kind of data off in /config, the launcher alone (#1215)', { skip }, async () => {
    await withServer({ env: OFF }, async (client, init) => {
        assert.doesNotMatch(init.instructions, /get_scene_selection|get_agent_turns|get_hotspots/);
        const tools = (await client.request('tools/list', {})).result.tools;
        assert.deepEqual(tools.map((tool) => tool.name).sort(), ['analyze_project', 'clean_chats', 'focus_file', 'open_scene', 'stop_scene']);
    });
    await withServer({ env: { CODEXR_SETTING_claudeSeesTurns: 'false' } }, async (client) => {
        const tools = (await client.request('tools/list', {})).result.tools.map((tool) => tool.name);
        assert.ok(tools.includes('get_scene_selection') && tools.includes('get_hotspots') && !tools.includes('get_agent_turns'), 'one kind off: its tool only');
    });
});

test('--read-only offers only the data the person allows, nothing to act with', { skip }, async () => {
    await withServer({ args: ['--read-only'] }, async (client) => {
        assert.deepEqual((await client.request('tools/list', {})).result.tools.map((tool) => tool.name).sort(), DATA_TOOLS);
    });
    await withServer({ args: ['--read-only'], env: OFF }, async (client) => {
        assert.deepEqual((await client.request('tools/list', {})).result.tools, []);
    });
});

test('analyze_project asks for consent before creating the Python environment', { skip }, async () => {
    const home = freshHome();
    await withServer({ home }, async (client) => {
        const result = await client.call('analyze_project', { open: false });
        assert.equal(result.isError, undefined, 'a question for the person, not a failed step (#1110)');
        assert.match(textOf(result), /Ask the person whether to create it/);
        assert.match(textOf(result), /setup_python: true/);
        const env = path.join(home, 'python-env');
        assert.deepEqual(fs.existsSync(env) ? fs.readdirSync(env) : [], [], 'no Python environment was created');
    });
});

test('#1354 a set-up of the Python environment that was cut short is asked for again', { skip }, async () => {
    const home = freshHome();
    const venv = path.join(home, 'python-env', 'venv');
    const windows = process.platform === 'win32';
    fs.mkdirSync(path.join(venv, windows ? 'Scripts' : 'bin'), { recursive: true });
    for (const file of ['pyvenv.cfg', ...(windows ? ['Scripts/python.exe', 'Scripts/pip.exe'] : ['bin/python', 'bin/pip'])]) {
        fs.writeFileSync(path.join(venv, file), '');
    }
    await withServer({ home }, async (client) => {
        assert.match(textOf(await client.call('analyze_project', { open: false })), /Ask the person whether to create it/);
    });
});

test('before any analysis open_scene says to analyse, and bad arguments are refused', { skip }, async () => {
    await withServer({}, async (client) => {
        const open = await client.call('open_scene', {});
        assert.equal(open.isError, undefined, '/code-xr asks this first: no scene yet is not a failure');
        assert.match(textOf(open), /Call analyze_project first/);
        const point = await client.call('focus_file', { path: 'main.py' });
        assert.equal(point.isError, undefined, '#1141: Claude just answers when no scene is open');
        assert.match(textOf(point), /nothing to point at/);
        const bad = await client.call('analyze_project', { depth: 'huge' });
        assert.equal(bad.isError, true);
    });
});

const e2e = process.env.CODEXR_KIT_E2E === '1' ? false : 'set CODEXR_KIT_E2E=1 (needs a ready Python environment under CODEXR_HOME)';

test('end to end: analyse, open again; the answers carry the scene, not the code', { skip: skip || e2e, timeout: 300_000 }, async () => {
    const root = project();
    fs.writeFileSync(path.join(root, 'branchy.py'), 'def f(x):\n    if x > 1:\n        return 1\n    return 3\n');
    await withServer({ root, home: process.env.CODEXR_HOME }, async (client) => {
        const analyzed = await client.call('analyze_project', { open: false, depth: 'quick' });
        assert.ok(!analyzed.isError, textOf(analyzed));
        assert.match(analyzed.structuredContent.url, /^http:\/\/127\.0\.0\.1:\d+/);
        assert.deepEqual(Object.keys(analyzed.structuredContent).sort(), ['opened', 'target', 'url']);
        assert.equal(textOf(analyzed).split('\n').length, 2);
        assert.doesNotMatch(textOf(analyzed), /files|complexity|get_/);
        const open = await client.call('open_scene', { open: false });
        assert.equal(open.structuredContent.url, analyzed.structuredContent.url);
        const point = await client.call('focus_file', { path: 'branchy.py', function: 'f' });
        assert.deepEqual(point.structuredContent, { url: analyzed.structuredContent.url, path: 'branchy.py', function: 'f', opened: false, viewers: 0 });
        assert.match(textOf(point), /no page shows it/);
        const response = await fetch(analyzed.structuredContent.url);
        assert.equal(response.status, 200);
    });
});
