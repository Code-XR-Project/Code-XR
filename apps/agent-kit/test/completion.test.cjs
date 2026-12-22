'use strict';

/**
 * The rest of a /code-xr command while it is typed (#1158): what the built
 * server says can be typed, what completion.js makes of a draft, and its
 * hooks over a stand-in for Claude Code's prompt box.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startMcp, textOf, KIT_BIN } = require('./helpers/mcpClient.cjs');

const skip = fs.existsSync(KIT_BIN) ? false : 'dist/codexr.js is not built (npm run build)';
let copies = 0;
/** A fresh copy each time: the module keeps what the box shows. */
const load = () => import(`${pathToFileURL(path.resolve(__dirname, '..', 'plugin', 'hooks', 'completion.js')).href}?copy=${copies++}`);

const TABLE = {
    commands: [
        { name: 'focus', does: 'camera', takes: '<file>' }, { name: 'turn', does: 'changes', takes: '[n]' },
        { name: 'hotspots', does: 'complex files' }, { name: 'config', does: 'settings', takes: '[setting] [value]' }, { name: 'help', does: 'all' },
    ],
    settings: [
        { name: 'palette', does: 'colors', values: ['foxy', 'sunset'], now: 'foxy' }, { name: 'port', does: 'port', values: [], now: '3000', takes: '<number>' },
        { name: 'realTime', does: 'speed', values: ['on', 'off'], now: 'on' }, { name: 'reset', does: 'defaults', values: [], now: '' },
    ],
    files: ['src/api/users.ts', 'src/user.ts', 'lib/superuser.ts'],
};

test('a draft is completed word by word: commands, files, settings and their values', async () => {
    const { complete, dimText } = await load();
    const dim = (text) => dimText(complete(text, TABLE));
    const rows = (text) => complete(text, TABLE).rows.map((row) => row.text);
    assert.equal(dim('/code-xr h'), 'otspots');
    assert.deepEqual(rows('/code-xr h'), ['hotspots', 'help']);
    assert.equal(dim('/code-xr:code-xr HE'), 'lp');
    assert.equal(dim('/code-xr '), 'focus   turn | hotspots | config | help');
    assert.equal(dim('/code-xr turn'), ' [n]');
    assert.equal(dim('/code-xr turn '), '[n]');
    assert.equal(dim('/code-xr focus '), '<file>');
    assert.deepEqual(rows('/code-xr focus user'), ['src/api/users.ts', 'src/user.ts', 'lib/superuser.ts'], 'by name first, then anywhere');
    assert.equal(dim('/code-xr focus user'), 's.ts');
    assert.equal(dim('/code-xr focus @src/u'), 'ser.ts');
    assert.equal(dim('/code-xr focus superu'), 'ser.ts');
    assert.equal(dim('/code-xr focus peru'), '  lib/superuser.ts', 'the whole path when it does not follow what is typed');
    assert.equal(dim('/code-xr config REAL'), 'Time');
    assert.equal(dim('/code-xr config realtime of'), 'f');
    assert.equal(complete('/code-xr config palette ', TABLE).rows[0].description, 'now');
    assert.equal(dim('/code-xr config port '), '<number>');
    for (const text of ['/code-xr', '/code-xr zz', '/code-xr help ', '/code-xr turn 2 ', '/code-xr config port 4', '/code-xr config zz o', '/code-xrs h', 'say /code-xr h']) {
        assert.equal(dim(text), '', text);
        assert.deepEqual(rows(text), [], text);
    }
    assert.equal(dimText(complete('/code-xr h', undefined)), '', 'before the server answered');
});

/** Claude Code's prompt box, as far as completion.js uses it. */
async function promptBox({ reply = () => ({ content: [{ type: 'text', text: JSON.stringify(TABLE) }] }) } = {}) {
    const { completeAsTyped, startCompletion } = await load();
    const hooks = {};
    const on = (event, match, handler) => {
        hooks[event] = { match: handler ? match : {}, run: handler ?? match };
        return { catch: () => undefined };
    };
    completeAsTyped(on, { palette: 'foxy' });
    const state = { text: '', painted: '', edited: '', asked: 0, hidden: 0 };
    const dim = (list) => list.map((entry) => entry.virtualText).join('');
    const $ = {
        clock: { sleep: async () => undefined },
        ui: { invalidate: () => { state.hidden++; } },
        mcp: {
            connect: async () => ({ isConnected: true, server: 'plugin:code-xr:code-xr' }),
            call: async (_server, tool, input) => {
                state.asked++;
                assert.equal(tool, 'plugin_event', 'never the tool that runs commands (#1162)');
                assert.deepEqual(input, { event: 'complete', settings: { palette: 'foxy' } });
                return reply();
            },
        },
        prompt: {
            read: async () => ({ text: state.text, cursor: state.text.length }),
            paint: async ({ text, decorations }) => { if (text === undefined || text === state.text) { state.painted = dim(decorations); } },
            fill: async ({ text }) => { Object.assign(state, { text, edited: '' }); await hooks['prompt.change'].run($, { text, cursor: text.length }, async () => ({ text })); },
        },
    };
    const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
    // launcher.js's session.start hook starts it (the plugin registers that event once).
    startCompletion($, { palette: 'foxy' });
    await settle();
    return {
        state,
        type: async (typed) => {
            const text = state.text + typed;
            if (hooks['prompt.edit'].match.text.test(state.text)) {
                const box = await hooks['prompt.edit'].run($, { text: state.text }, async () => ({ text, cursor: text.length }));
                Object.assign(state, { text, edited: dim(box.decorations) });
            } else {
                Object.assign(state, { text, edited: '' });
            }
            await settle();
            return state.edited + state.painted;
        },
        tab: async (shift = false) => {
            let passed = false;
            await hooks['ui.key'].run($, { key: 'tab', shift }, async () => { passed = true; return {}; });
            await settle();
            return passed ? 'passed on' : state.text;
        },
        hint: () => hooks['command.describe'].run($, {}, async () => ({ description: 'Open', argumentHint: '[help]' })),
    };
}

test('the dim text follows the draft, is drawn once, and Tab takes it when no menu is open', async () => {
    const box = await promptBox();
    assert.equal(box.state.asked, 1, 'asked when the chat starts');
    assert.equal(await box.type('/code-xr '), 'focus   turn | hotspots | config | help');
    assert.equal(box.state.asked, 2, 'and again for each command typed');
    assert.equal(await box.tab(), '/code-xr focus ');
    assert.equal(box.state.edited + box.state.painted, '<file>');
    assert.equal(await box.type('sup'), 'eruser.ts', 'what was painted after Tab is gone');
    assert.equal(await box.tab(true), 'passed on', 'shift+tab changes the mode');
    assert.equal(await box.tab(), '/code-xr focus lib/superuser.ts ');
    assert.equal(await box.tab(), 'passed on', 'nothing to complete');
    assert.equal(box.state.asked, 2);
    assert.equal((await box.hint()).argumentHint, undefined);
});

test('other prompts are left alone, and without an answer from the server Claude Code\'s own hint stays', async () => {
    // Not ready, or older than the hooks (#1162): without the tool, or without this event.
    for (const reply of [() => ({ isError: true, content: [] }), () => { throw new Error('no tool "plugin_event"'); }, () => ({ content: [{ type: 'text', text: '{}' }] })]) {
        const box = await promptBox({ reply });
        assert.equal(await box.type('/code-xr h'), '');
        assert.equal(await box.tab(), 'passed on');
        assert.equal((await box.hint()).argumentHint, '[help]');
    }
    const chat = await promptBox();
    assert.equal(await chat.type('please help'), '');
    assert.equal(await chat.tab(), 'passed on');
    assert.equal(chat.state.asked, 1);
});

test('the server says what can be typed: every command of help, every setting with its values, no file without a scene', { skip }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-completion-'));
    const client = startMcp({ root, env: { CODEXR_HOME: path.join(root, 'home') }, args: ['--launcher'] });
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        const run = async (args) => JSON.parse(textOf(await client.call('run_command', args)));
        const table = JSON.parse(textOf(await client.call('plugin_event', { event: 'complete', settings: { palette: 'sunset' } })));
        const listed = (await run({ args: 'help' })).text.match(/^\s*\/code-xr [a-z-]+/gm).map((line) => line.trim().split(' ')[1]);
        assert.deepEqual(table.commands.map((command) => command.name), [...listed, 'help']);
        assert.deepEqual(table.commands[0], { name: 'focus', does: 'take the camera to a file\'s building', takes: '<file>' });
        const palette = table.settings.find((setting) => setting.name === 'palette');
        assert.equal(palette.now, 'sunset');
        assert.ok(palette.values.includes('foxy'));
        assert.deepEqual(table.settings.find((setting) => setting.name === 'realTime').values, ['on', 'off']);
        assert.deepEqual(table.files, []);

        // As the kit grows (#1158): each command runs and completes, and each setting with fixed values offers them.
        const { complete, dimText } = await load();
        const dim = (text) => dimText(complete(text, { ...table, files: ['src/api.ts'] }));
        for (const { name, takes = '' } of table.commands) {
            assert.equal(dim(`/code-xr ${name.slice(0, -1)}`).startsWith(name.slice(-1)) || complete(`/code-xr ${name.slice(0, -1)}`, table).rows.some((row) => row.text === name), true, name);
            // Another kind of argument needs a decision in completion.js (and here): what can be offered for it.
            const offers = { '': ['', ''], '<file>': ['src/a', 'pi.ts'], '[setting] [value]': ['pal', 'ette'], '[n]': ['', '[n]'], '[on|off]': ['of', 'f'], '[folder]': ['', '[folder]'], '[on | off | chat | kick]': ['ch', 'at'] }[takes];
            assert.ok(offers, `${name} takes ${takes}`);
            assert.equal(dim(`/code-xr ${name} ${offers[0]}`), offers[1], name);
        }
        for (const name of ['stop', 'status', 'turn', 'focus', 'metrics', 'config']) {
            assert.doesNotMatch((await run({ args: name, session: 's1' })).text, /^Unknown argument/, name);
        }
        const { userConfig } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8'));
        assert.deepEqual(table.settings.map((setting) => setting.name), [...Object.keys(userConfig), 'reset']);
        for (const [name, { type, options }] of Object.entries(userConfig)) {
            const values = complete(`/code-xr config ${name} `, table).rows.map((row) => row.text);
            assert.deepEqual(values, options ?? (type === 'boolean' ? ['on', 'off'] : []), name);
            assert.ok(dim(`/code-xr config ${name} `), `${name} shows what it takes`);
        }
    } finally {
        await client.close();
    }
});
