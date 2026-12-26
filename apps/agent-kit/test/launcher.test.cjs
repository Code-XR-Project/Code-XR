'use strict';

/**
 * /code-xr without a model turn (#1144): the run_command tool on the built
 * server, the hooks module over a stand-in for Claude Code's `$`, and the
 * fallback hook's wiring.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startMcp, textOf, KIT_BIN } = require('./helpers/mcpClient.cjs');

const skip = fs.existsSync(KIT_BIN) ? false : 'dist/codexr.js is not built (npm run build)';
const PLUGIN = path.resolve(__dirname, '..', 'plugin');

function project({ git = true } = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-launcher-'));
    const root = path.join(base, 'shop');
    fs.mkdirSync(root);
    if (git) {
        fs.mkdirSync(path.join(root, '.git'));
    }
    const chats = path.join(base, 'claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(chats, { recursive: true });
    const chat = (id, ageMs) => {
        const file = path.join(chats, `${id}.jsonl`);
        fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: root, sessionId: id })}\n`);
        const at = (Date.now() - ageMs) / 1000;
        fs.utimesSync(file, at, at);
        return file;
    };
    return { root, env: { CODEXR_HOME: path.join(base, 'home'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CLAUDE_CODE_SESSION_ID: '' }, chat };
}

async function withServer(options, run) {
    const client = startMcp(options);
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        return await run(client, async (args) => JSON.parse(textOf(await client.call('run_command', args))));
    } finally {
        await client.close();
    }
}

test('run_command is served only with --launcher, and hidden from the model', { skip }, async () => {
    const f = project();
    const names = (client) => client.request('tools/list', {}).then((answer) => answer.result.tools);
    await withServer({ root: f.root, env: f.env }, async (client) => {
        assert.equal((await names(client)).some((tool) => tool.name === 'run_command'), false);
    });
    await withServer({ root: f.root, env: f.env, args: ['--launcher'] }, async (client) => {
        const tool = (await names(client)).find((entry) => entry.name === 'run_command');
        assert.deepEqual(tool._meta.ui.visibility, ['app']);
    });
});

test('/code-xr asks before the Python download, stop says nothing runs, an unknown argument gives the usage', { skip }, async () => {
    const f = project();
    await withServer({ root: f.root, env: f.env, args: ['--launcher'] }, async (_client, run) => {
        const open = await run({ args: '', session: 's1' });
        assert.match(open.confirm.question, /downloads the analysis packages.+Create it now\?$/);
        assert.equal(open.confirm.typed, '/code-xr setup');
        assert.equal(open.note, undefined);
        assert.equal((await run({ args: ' STOP ', session: 's1' })).text, 'No Code-XR scene is running for this project.');
        assert.match((await run({ args: 'delete all', session: 's1' })).text, /^Unknown argument "delete all"\.\nCommands:/);
        const hook = await run({ args: '', session: 's1', reply: 'hook' });
        assert.equal(hook.decision, 'block');
        assert.match(hook.reason, /To agree, type: \/code-xr setup$/);
        assert.equal(hook.hookSpecificOutput.hookEventName, 'UserPromptExpansion');
    });
});

test('/code-xr outside a Git repository does nothing', { skip }, async () => {
    const f = project({ git: false });
    await withServer({ root: f.root, env: f.env, args: ['--launcher'] }, async (_client, run) => {
        assert.deepEqual(await run({ args: '', session: 's1' }), { text: '/code-xr needs a chat working in a Git repository.' });
    });
});

test('/code-xr clean-chats deletes only once confirmed, never this chat, a live one, or without knowing which chat asks', { skip }, async () => {
    const f = project();
    const old = f.chat('old-1', 3_600_000);
    const live = f.chat('live-1', 5000);
    const self = f.chat('self-1', 3_600_000);
    await withServer({ root: f.root, env: f.env, args: ['--launcher'] }, async (_client, run) => {
        assert.match((await run({ args: 'clean-chats', confirmed: true })).text, /^Nothing was deleted/);
        const ask = await run({ args: 'clean-chats', session: 'self-1' });
        assert.match(ask.confirm.question, /^Delete 1 Claude Code chat of shop for good\? Kept: this chat and 1 live one\./);
        assert.equal(ask.confirm.destructive, true);
        assert.ok(fs.existsSync(old));
        assert.match((await run({ args: 'clean-chats', session: 'self-1', confirmed: true })).text, /^Deleted 1 Claude Code chat of shop\. Kept: this chat and 1 live one\.$/);
        assert.deepEqual([old, live, self].map((file) => fs.existsSync(file)), [false, true, true]);
    });
});

/** Runs the hooks module's command hook over a stand-in for `$`. */
async function runHook({ args = '', answers, choose, connected = true, unreachable = false, options = {}, deny, change, copy }) {
    const { register } = await import(pathToFileURL(path.join(PLUGIN, 'hooks', 'launcher.js')).href);
    const hooks = {};
    register((event, match, handler) => {
        hooks[event] = { match, handler };
        return { catch: () => undefined };
    }, options);
    assert.deepEqual(Object.keys(hooks).sort(), ['command.describe', 'command.run', 'config.set', 'prompt.autocomplete', 'prompt.change', 'prompt.edit', 'prompt.submit', 'session.end', 'session.start', 'turn.complete', 'turn.start', 'turn.step', 'ui.key', 'ui.render']);
    assert.deepEqual(hooks['command.run'].match, { command: 'code-xr:code-xr' });
    const calls = [];
    const stored = [];
    const asked = [];
    const $ = {
        session: { id: async () => 'chat-1' },
        clock: { sleep: async () => undefined },
        ui: { ask: async (question, options) => { asked.push(options.options); return choose(question, options); }, ...(copy ? { copy } : {}) },
        config: { set: async (entry) => { stored.push(entry); return deny ? { deny } : { value: entry.value }; } },
        mcp: {
            connect: async () => (connected ? { isConnected: true, server: 'plugin:code-xr:code-xr' } : { isConnected: false, reason: 'failed' }),
            call: async (_server, tool, input) => { calls.push({ tool, ...input }); if (unreachable) { throw new Error('no tool "run_command"'); } return { isError: false, content: [{ type: 'text', text: JSON.stringify(answers[calls.length - 1]) }] }; },
        },
    };
    if (change) {
        assert.match(change.key, hooks['config.set'].match.key);
        const result = await hooks['config.set'].handler($, change, async () => (deny ? { deny } : { value: change.value }));
        return { result, calls };
    }
    const result = await hooks['command.run'].handler($, { args }, () => (unreachable ? 'the UserPromptExpansion hook' : assert.fail('next() would send the command to Claude')));
    return { result, calls, asked, stored };
}

test('the hooks module answers the command itself: text for the person only, the note for Claude\'s next turn', async () => {
    const { result, calls } = await runHook({ answers: [{ text: 'Open.', note: 'Point.' }], options: { palette: 'foxy' } });
    assert.deepEqual(result, { text: 'Open.', isTextDisplayOnly: true, context: ['Point.'] });
    assert.deepEqual(calls, [{ tool: 'run_command', args: '', session: 'chat-1', confirmed: false, reply: 'answer', settings: { palette: 'foxy' } }]);
});

test('the hooks module confirms in a dialog: Cancel first for a deletion, nothing done unless the exact yes comes back', async () => {
    const confirm = { question: 'Delete?', yes: 'Delete', destructive: true, typed: '/code-xr clean-chats confirm' };
    const answers = [{ text: '2 chats.', confirm }, { text: 'Deleted.' }];
    const yes = await runHook({ args: 'clean-chats', answers, choose: () => 'Delete' });
    assert.deepEqual(yes.asked, [['Cancel', 'Delete']]);
    assert.deepEqual(yes.calls.map((call) => call.confirmed), [false, true]);
    assert.equal(yes.result.text, 'Deleted.');
    for (const choose of [() => 'Cancel', () => 'something else', () => { throw new Error('dismissed'); }]) {
        const no = await runHook({ args: 'clean-chats', answers, choose });
        assert.equal(no.calls.length, 1);
        assert.equal(no.result.isTextDisplayOnly, true);
    }
});

test('#1197 the links to send have a colour, a click copies them whole, and share copy does it without one', async () => {
    const LINK = 'https://some-words.trycloudflare.com/join?invite=abc';
    const { registerLinks, showWaiting } = await import(pathToFileURL(path.join(PLUGIN, 'hooks', 'links.js')).href);
    const renders = {};
    registerLinks((_event, match, handler) => { renders[match.component] = handler; return { catch: () => undefined }; });
    const render = renders.CommandOutput;
    let redrawn = 0;
    const copied = [];
    const toasts = [];
    const $ = { ui: {
        resolve: () => ({ Box: 'Box', Button: 'Button', Text: 'Text' }),
        copy: async (what) => { copied.push(what); return { isCopied: copied.length === 1 }; },
        toast: async (text) => { toasts.push(text); },
        invalidate: () => { redrawn++; },
    } };
    globalThis.h = (type, props, ...children) => ({ type, props, children });
    try {
        const draw = (props, isFullscreen = true) => render($, { surface: 'terminal', viewport: { isFullscreen }, props: { command: 'code-xr:code-xr', isErrored: false, ...props } }, () => 'as it came');
        const drawn = draw({ text: `Send it:\n${LINK}\n██\nSee https://code-xr.example for more.` });
        assert.deepEqual(drawn.children.map((part) => part.type), ['Text', 'Button', 'Text', 'Text']);
        const [, link] = drawn.children;
        assert.ok(link.children[0].props.color && link.children[0].children[0] === LINK);
        await link.props.onPress({ surface: 'terminal' });
        await link.props.onPress({ surface: 'terminal' });
        assert.deepEqual(copied[0], { text: LINK, surface: 'terminal' });
        assert.match(toasts[0], /link copied/);
        assert.match(toasts[1], /could not be copied/);
        const still = draw({ text: `Send it:\n${LINK}` }, false);
        assert.deepEqual(still.children.map((part) => part.type), ['Text', 'Text'], 'no click is promised where the terminal keeps them');
        assert.equal(draw({ text: 'No link here.' }), 'as it came');
        // #1199: the code of who waits, whatever name they wrote.
        const [, row] = draw({ text: 'Inside: nobody yet.\nWaiting: Eva, code 111111, code 123456' }).children;
        assert.deepEqual([row.children[0].children[0], row.children[1].props.label], ['Waiting: Eva, code 111111, code ', '123456']);
        const band = (isFullscreen = true) => renders.AbovePrompt($, { surface: 'terminal', viewport: { isFullscreen }, props: { hasSurvey: false } }, () => 'no row');
        assert.equal(band(), 'no row');
        showWaiting($, [{ name: 'Luis', code: '654321' }]);
        showWaiting($, [{ name: 'Luis', code: '654321' }]);
        assert.equal(redrawn, 1);
        const [, code] = band().children[0].children;
        await code.props.onPress({ surface: 'terminal' });
        assert.deepEqual(copied.at(-1), { text: '654321', surface: 'terminal' });
        assert.match(JSON.stringify(band(false)), /Luis wants to enter.+share copy code/);
        showWaiting($);
        assert.equal(band(), 'no row');
        assert.equal(draw({ text: LINK, command: 'other' }), 'as it came');
    } finally {
        delete globalThis.h;
    }
    const answers = [{ text: `Copy it from here:\n${LINK}`, copy: { value: LINK, done: 'Copied it.' } }];
    assert.equal((await runHook({ args: 'share copy', answers, copy: async () => ({ isCopied: true }) })).result.text, 'Copied it.');
    assert.match((await runHook({ args: 'share copy', answers })).result.text, /^Copy it from here/, 'an older Claude Code');
});

test('a setting changed by the command is stored in Claude Code, and one changed in /config reaches the server (#1154)', async () => {
    const answers = [{ text: 'palette: ubuntu -> sunset.', set: { palette: 'sunset' } }];
    const typed = await runHook({ args: 'config palette sunset', answers });
    assert.deepEqual(typed.stored, [{ key: 'code-xr.palette', value: 'sunset' }]);
    assert.equal(typed.result.text, 'palette: ubuntu -> sunset.');
    const refused = await runHook({ args: 'config palette sunset', answers, deny: 'managed' });
    assert.match(refused.result.text, /did not store palette: managed\. It counts only in this chat\.$/);
    const change = { key: 'code-xr.port', value: 4000 };
    const menu = await runHook({ change, answers: [{}], options: { palette: 'foxy', port: 3000 } });
    assert.deepEqual(menu.result, { value: 4000 });
    assert.deepEqual(menu.calls, [{ tool: 'plugin_event', event: 'settings', settings: { palette: 'foxy', port: 4000 } }]);
    assert.equal((await runHook({ change, answers: [], deny: 'managed' })).calls.length, 0);
    assert.deepEqual((await runHook({ change, answers: [], connected: false })).result, { value: 4000 });
});

test('where a hooks module cannot reach the tool, the other hook answers (Claude Code 2.1.352 and before)', async () => {
    assert.equal((await runHook({ unreachable: true })).result, 'the UserPromptExpansion hook');
});

test('with its server down the hooks module says so and still does not spend a turn', async () => {
    const { result, calls } = await runHook({ connected: false });
    assert.match(result.text, /server of this plugin is not connected \(failed\)\. It needs Node\.js 20/);
    assert.equal(calls.length, 0);
});

test('hooks.json wires both ways to the same tool, and the MCP server is started with --launcher', () => {
    const { modules, hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
    assert.deepEqual(modules, ['./launcher.js'], 'a plugin has one hooks module: launcher.js imports voice.js (#1159)');
    const [entry] = hooks.UserPromptExpansion;
    assert.equal(entry.matcher, 'code-xr:code-xr');
    assert.deepEqual(entry.hooks[0].input, { args: '${command_args}', session: '${session_id}', reply: 'hook' });
    assert.equal(entry.hooks[0].tool, 'run_command');
    const mcp = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.mcp.json'), 'utf8'));
    assert.ok(mcp.mcpServers['code-xr'].args.includes('--launcher'));
});

test('a prompt is announced to the server, and its answer adds nothing to it (#1152)', { skip }, async () => {
    const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
    const [hook] = hooks.UserPromptSubmit[0].hooks;
    assert.deepEqual([hook.type, hook.tool, hook.input], ['mcp_tool', 'plugin_event', { event: 'prompt', prompt: '${prompt}', session: '${session_id}' }]);
    const f = project();
    await withServer({ root: f.root, env: f.env, args: ['--launcher'] }, async (client) => {
        assert.deepEqual(JSON.parse(textOf(await client.call('plugin_event', { event: 'prompt', prompt: 'stop', session: 's1' }))), {}, 'not run as a command either');
    });
});

test('only what was typed runs a command: hooks and server of different versions never open the scene (#1162)', { skip }, async () => {
    // New hooks, old server: whatever nobody typed names a tool that a server before #1162 does not have.
    const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
    const toolHooks = Object.entries(hooks).flatMap(([event, entries]) => entries.flatMap((entry) => entry.hooks).filter((hook) => hook.type === 'mcp_tool').map((hook) => [event, hook]));
    assert.deepEqual(toolHooks.map(([event, hook]) => [event, hook.tool]), [['UserPromptExpansion', 'run_command'], ['UserPromptSubmit', 'plugin_event']]);
    for (const [, hook] of toolHooks) {
        assert.equal(hook.tool === 'run_command', 'args' in hook.input);
    }
    // Old hooks, new server: run_command without args does nothing.
    const f = project();
    await withServer({ root: f.root, env: f.env, args: ['--launcher'] }, async (client) => {
        for (const input of [{ event: 'prompt', prompt: 'hello', session: 's1' }, { event: 'settings', settings: {} }, { event: 'later' }, {}]) {
            const answer = await client.call('run_command', input);
            assert.equal(answer.isError, true);
            assert.match(textOf(answer), /^Nothing was run/);
        }
    });
});
