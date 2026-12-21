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
    const client = startMcp({ root: options.root ?? project(), env: { CODEXR_HOME: options.home ?? freshHome() }, args: options.args ?? [] });
    try {
        const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: options.capabilities ?? {}, clientInfo: { name: 'kit-test', version: '0' } });
        client.request('notifications/initialized', {}, 50).catch(() => undefined);
        await run(client, init.result);
    } finally {
        await client.close();
    }
}

test('lists the read tools, the action tools and the city, with the view resource', { skip }, async () => {
    await withServer({}, async (client, init) => {
        assert.ok(init.capabilities.tools);
        assert.ok(init.capabilities.resources, 'resources capability for the city view');
        assert.match(init.instructions, /^Code-XR context/);
        const tools = (await client.request('tools/list', {})).result.tools;
        const names = tools.map((tool) => tool.name);
        for (const name of ['get_analysis_status', 'get_hotspots', 'get_file_risk', 'analyze_project', 'refresh_analysis', 'open_scene', 'focus_file', 'show_city']) {
            assert.ok(names.includes(name), `missing ${name}`);
        }
        const analyze = tools.find((tool) => tool.name === 'analyze_project');
        assert.equal(analyze.annotations.readOnlyHint, false);
        const city = tools.find((tool) => tool.name === 'show_city');
        assert.equal(city._meta.ui.resourceUri, 'ui://codexr/city');
        assert.equal(city._meta['ui/resourceUri'], 'ui://codexr/city');
        const resources = (await client.request('resources/list', {})).result.resources;
        assert.deepEqual(resources.map((r) => [r.uri, r.mimeType]), [['ui://codexr/city', 'text/html;profile=mcp-app']]);
        const read = (await client.request('resources/read', { uri: 'ui://codexr/city' })).result.contents[0];
        assert.equal(read.mimeType, 'text/html;profile=mcp-app');
        assert.match(read.text, /<!DOCTYPE html>/i);
        assert.doesNotMatch(read.text, /CODEXR_CITY_SCRIPT/, 'the view script is inlined');
        assert.doesNotMatch(read.text, /<script[^>]+src=/i, 'no external scripts: the default MCP App CSP allows no network');
    });
});

test('--read-only exposes no action tools', { skip }, async () => {
    await withServer({ args: ['--read-only'] }, async (client, init) => {
        assert.match(init.instructions, /^Read-only Code-XR context/);
        const names = (await client.request('tools/list', {})).result.tools.map((tool) => tool.name);
        assert.ok(!names.includes('analyze_project'));
        assert.ok(names.includes('show_city'));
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

test('before any analysis the city and the scene say how to start', { skip }, async () => {
    await withServer({ capabilities: { extensions: { [UI]: {} } } }, async (client) => {
        const city = await client.call('show_city', {});
        assert.match(textOf(city), /analy[sz]e/i);
        const open = await client.call('open_scene', {});
        assert.equal(open.isError, undefined, '/code-xr asks this first: no scene yet is not a failure');
        assert.match(textOf(open), /Call analyze_project first/);
        const bad = await client.call('analyze_project', { depth: 'huge' });
        assert.equal(bad.isError, true);
    });
});

const e2e = process.env.CODEXR_KIT_E2E === '1' ? false : 'set CODEXR_KIT_E2E=1 (needs a ready Python environment under CODEXR_HOME)';

test('end to end: analyse, query, show the city, focus a file', { skip: skip || e2e, timeout: 300_000 }, async () => {
    const root = project();
    fs.writeFileSync(path.join(root, 'branchy.py'), 'def f(x):\n    if x > 1:\n        return 1\n    elif x < 0:\n        return 2\n    return 3\n');
    await withServer({ root, home: process.env.CODEXR_HOME, capabilities: { extensions: { [UI]: {} } } }, async (client) => {
        const analyzed = await client.call('analyze_project', { open: false, depth: 'quick' });
        assert.ok(!analyzed.isError, textOf(analyzed));
        assert.match(analyzed.structuredContent.url, /^http:\/\/127\.0\.0\.1:\d+/);
        assert.equal(analyzed.structuredContent.files, 2);
        const city = await client.call('show_city', {});
        assert.deepEqual(city.structuredContent.files.map((file) => file.p).sort(), ['branchy.py', 'main.py']);
        assert.match(textOf(city), /interactive city is shown/);
        const risk = await client.call('get_file_risk', { path: 'branchy.py' });
        assert.ok(!risk.isError, textOf(risk));
        const focus = await client.call('focus_file', { path: 'branchy.py', open: false });
        assert.ok(!focus.isError, textOf(focus));
        const response = await fetch(analyzed.structuredContent.url);
        assert.equal(response.status, 200);
    });
});
