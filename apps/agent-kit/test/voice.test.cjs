'use strict';

/**
 * Talking to Claude from the scene (#1159): the voice tools on the built
 * server (served only with --launcher, hidden from the model) and the hooks
 * module plugin/hooks/voice.js over a stand-in for Claude Code's `$`.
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

function project() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-voice-'));
    const root = path.join(base, 'shop');
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    return { base, root, home: path.join(base, 'home'), env: { CODEXR_HOME: path.join(base, 'home'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CLAUDE_CODE_SESSION_ID: '' } };
}

/** What the scene's server does (core/voice/agentVoiceMailbox.ts): leave a sentence for a listening chat. */
function leaveSentence(home, listenerId, text) {
    const dir = path.join(home, 'agent-voice', 'inbox', listenerId);
    fs.mkdirSync(dir, { recursive: true });
    const at = Date.now();
    fs.writeFileSync(path.join(dir, `${String(at).padStart(15, '0')}-x.json`), JSON.stringify({ id: 'u1', text, lang: 'es', at }));
}

test('the voice tools are served only with --launcher, hidden from the model, and carry the words both ways', { skip }, async () => {
    const f = project();
    const plain = startMcp({ root: f.root, env: f.env });
    try {
        await plain.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        const tools = (await plain.request('tools/list', {})).result.tools.map((tool) => tool.name);
        assert.equal(tools.includes('voice_listen'), false);
    } finally {
        await plain.close();
    }
    const client = startMcp({ root: f.root, env: f.env, args: ['--launcher'] });
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        const tools = (await client.request('tools/list', {})).result.tools;
        for (const name of ['voice_listen', 'voice_reply', 'voice_leave']) {
            const tool = tools.find((entry) => entry.name === name);
            assert.ok(tool, name);
            assert.deepEqual(tool._meta.ui.visibility, ['app'], `${name} is for the hooks, not for Claude`);
        }
        const call = async (name, args) => JSON.parse(textOf(await client.call(name, args)));
        // Nothing said: the call comes back empty, and the session is now a chat the scene can talk to.
        assert.deepEqual(await call('voice_listen', { session: 'chat-1', wait_ms: 0 }), { utterance: null });
        const listener = JSON.parse(fs.readFileSync(path.join(f.home, 'agent-voice', 'listeners', 'chat-1.json'), 'utf8'));
        assert.equal(listener.kind, 'claude-code');
        assert.equal(listener.label, 'Claude Code · shop');
        assert.equal(path.resolve(listener.root), path.resolve(f.root));
        // The person speaks in the scene while the hooks wait.
        const waiting = call('voice_listen', { session: 'chat-1', wait_ms: 5000 });
        await new Promise((resolve) => setTimeout(resolve, 200));
        leaveSentence(f.home, 'chat-1', '¿Por qué es tan complejo el parser?');
        assert.deepEqual(await waiting, { utterance: { id: 'u1', text: '¿Por qué es tan complejo el parser?', lang: 'es' } });
        // A reloaded hooks module listens again: the older call steps aside.
        const older = call('voice_listen', { session: 'chat-1', wait_ms: 5000 });
        await new Promise((resolve) => setTimeout(resolve, 100));
        const newer = call('voice_listen', { session: 'chat-1', wait_ms: 0 });
        assert.deepEqual(await older, { superseded: true });
        assert.deepEqual(await newer, { utterance: null });
        // Claude's answer goes back for the scene.
        assert.deepEqual(await call('voice_reply', { session: 'chat-1', utterance: 'u1', text: 'Porque tiene 40 ramas.\n\n```\ncode\n```' }), { ok: true });
        // #1164: what it says while working, then the answer, in order.
        assert.deepEqual(await call('voice_reply', { session: 'chat-1', utterance: 'u1', text: 'Miro el parser.', final: false }), { ok: true });
        const replies = JSON.parse(fs.readFileSync(path.join(f.home, 'agent-voice', 'replies', 'chat-1.json'), 'utf8')).items;
        assert.deepEqual(replies.map((entry) => [entry.text, entry.final]), [['Porque tiene 40 ramas.\n\n```\ncode\n```', true], ['Miro el parser.', false]]);
        assert.ok(replies[1].at > replies[0].at, 'strictly increasing, so the scene misses none');
        // The session ends: no longer offered.
        assert.deepEqual(await call('voice_leave', { session: 'chat-1' }), { ok: true });
        assert.equal(fs.existsSync(path.join(f.home, 'agent-voice', 'listeners', 'chat-1.json')), false);
        assert.equal((await client.call('voice_listen', { session: '../x' })).isError, true);
    } finally {
        await client.close();
    }
});

let copies = 0;

/** Loads plugin/hooks/voice.js (launcher.js registers it) and its hooks, over a stand-in `$`. */
async function loadModule(script, over = {}) {
    // A copy of its own each time: the module keeps which turn it answers.
    const { registerVoice, startVoice } = await import(`${pathToFileURL(path.join(PLUGIN, 'hooks', 'voice.js')).href}?copy=${copies++}`);
    const hooks = {};
    registerVoice((event, handler) => { hooks[event] = handler; return { catch: () => undefined }; });
    // launcher.js's session.start hook starts it.
    hooks['session.start'] = async ($, e, next) => { const started = await next(e); startVoice($); return started; };
    const calls = [];
    const submitted = [];
    let listens = 0;
    const $ = {
        session: { id: over.id ?? (async () => 'chat-1') },
        clock: { sleep: () => new Promise((resolve) => setImmediate(resolve)) },
        ui: { log: () => undefined },
        prompt: { submit: async (input) => { submitted.push(input); return over.submit?.(input); } },
        mcp: {
            connect: async () => ({ isConnected: true, server: 'plugin:code-xr:code-xr' }),
            call: async (_server, tool, input, options) => {
                calls.push({ tool, input, options });
                let answer = { ok: true };
                if (tool === 'voice_listen') {
                    listens += 1;
                    answer = await script(listens, input);
                    if (answer === 'wait') {
                        await new Promise(() => undefined);
                    }
                }
                return { isError: false, content: [{ type: 'text', text: JSON.stringify(answer) }] };
            },
        },
    };
    return { hooks, $, calls, submitted };
}

test('the hooks module listens for the session, submits the words as the person\'s, and sends back only the answer of that turn', async () => {
    const m = await loadModule((n) => (n === 1 ? { utterance: { id: 'u1', text: 'why is the parser so complex?', lang: 'en' } } : 'wait'));
    assert.deepEqual(Object.keys(m.hooks).sort(), ['prompt.submit', 'session.end', 'session.start', 'turn.complete', 'turn.start', 'turn.step']);
    const started = await m.hooks['session.start'](m.$, {}, async () => ({ started: true }));
    assert.deepEqual(started, { started: true });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(m.calls[0], { tool: 'voice_listen', input: { session: 'chat-1', wait_ms: 20000 }, options: { asApp: true } });
    assert.deepEqual(m.submitted, [{ text: 'why is the parser so complex?', asUser: true }]);

    // A turn the person typed, already running, ends first: nothing goes to the scene.
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't0' }, async () => ({ text: 'typed answer' }));
    assert.equal(m.calls.some((call) => call.tool === 'voice_reply'), false);
    // Another prompt starting is not the spoken one.
    await m.hooks['turn.start'](m.$, { text: 'something typed', turnId: 't1' }, async () => undefined);
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't1' }, async () => ({ text: 'typed answer' }));
    assert.equal(m.calls.some((call) => call.tool === 'voice_reply'), false);

    // The spoken prompt's turn starts, as the person's words, with nothing added.
    await m.hooks['turn.start'](m.$, { text: 'why is the parser so complex?', turnId: 't2' }, async () => undefined);
    // #1164: what Claude writes before a tool call goes to the scene as it works; a step with no tool call is the answer, sent at the end.
    const step = async (event, answer, toolUses) => {
        const stream = m.hooks['turn.step'](m.$, event, async function* () { yield { kind: 'text' }; return { answer, toolUses }; });
        let next = await stream.next();
        while (!next.done) { next = await stream.next(); }
        return next.value;
    };
    assert.deepEqual(await step({ turnId: 't2', index: 0 }, 'I\'ll look at the parser.', [{ name: 'Read' }]), { answer: 'I\'ll look at the parser.', toolUses: [{ name: 'Read' }] });
    await step({ turnId: 't2', index: 1, agentId: 'sub-1' }, 'subagent words', [{ name: 'Read' }]);
    await step({ turnId: 't2', index: 2 }, '', [{ name: 'Edit' }]);
    await step({ turnId: 't2', index: 3 }, 'Because of 40 branches.', []);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(m.calls.filter((call) => call.tool === 'voice_reply').map((call) => call.input), [{ session: 'chat-1', utterance: 'u1', text: 'I\'ll look at the parser.', final: false }]);
    // A subagent's end is not the answer.
    await m.hooks['turn.complete'](m.$, { reason: 'answer', agentId: 'sub-1', turnId: 't2' }, async () => ({ text: 'subagent' }));
    assert.equal(m.calls.filter((call) => call.tool === 'voice_reply').length, 1);
    const result = await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't2' }, async () => ({ text: 'Because of 40 branches.' }));
    assert.deepEqual(result, { text: 'Because of 40 branches.' }, 'the answer in the chat is untouched');
    const reply = m.calls.filter((call) => call.tool === 'voice_reply').at(-1);
    assert.deepEqual(reply.input, { session: 'chat-1', utterance: 'u1', text: 'Because of 40 branches.', final: true });
    // Only once.
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't2' }, async () => ({ text: 'next' }));
    assert.equal(m.calls.filter((call) => call.tool === 'voice_reply').length, 2);

    await m.hooks['session.end'](m.$, {}, async () => ({}));
    assert.deepEqual(m.calls.at(-1).input, { session: 'chat-1' });
    assert.equal(m.calls.at(-1).tool, 'voice_leave');
});

test('#1178 the turns Claude starts by itself after a spoken one (sub-agents finishing) reach the scene too, until the person types', async () => {
    const m = await loadModule((n) => (n === 1 ? { utterance: { id: 'u1', text: 'run four sub-agents', lang: 'en' } } : 'wait'));
    await m.hooks['session.start'](m.$, {}, async () => ({}));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const replies = () => m.calls.filter((call) => call.tool === 'voice_reply').map((call) => call.input);
    await m.hooks['turn.start'](m.$, { text: 'run four sub-agents', turnId: 't1' }, async () => undefined);
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't1' }, async () => ({ text: 'The four are working; I will tell you as each ends.' }));
    // A sub-agent's notification wakes Claude: a turn nobody typed (its prompt is isMeta).
    await m.hooks['prompt.submit'](m.$, { text: '<task-notification>', isMeta: true }, async () => ({}));
    await m.hooks['turn.start'](m.$, { text: '<task-notification>', turnId: 't2' }, async () => undefined);
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't2' }, async () => ({ text: 'Reservations is done.' }));
    await m.hooks['turn.start'](m.$, { text: '', turnId: 't3' }, async () => undefined);
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't3' }, async () => ({ text: 'All four are done and the suite passes.' }));
    assert.deepEqual(replies().map((input) => [input.utterance, input.text, input.final]), [
        ['u1', 'The four are working; I will tell you as each ends.', true],
        ['u1', 'Reservations is done.', true],
        ['u1', 'All four are done and the suite passes.', true],
    ]);
    // The person types in the terminal: from then on the chat is at the keyboard and the scene hears nothing more.
    await m.hooks['prompt.submit'](m.$, { text: 'add the fines log' }, async () => ({}));
    await m.hooks['turn.start'](m.$, { text: 'add the fines log', turnId: 't4' }, async () => undefined);
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't4' }, async () => ({ text: 'Added.' }));
    await m.hooks['turn.start'](m.$, { text: '', turnId: 't5' }, async () => undefined);
    await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: 't5' }, async () => ({ text: 'Later.' }));
    assert.equal(replies().length, 3);
    await m.hooks['session.end'](m.$, {}, async () => ({}));
});

test('a newer hooks module supersedes the old loop, which stops listening', async () => {
    const m = await loadModule(() => ({ superseded: true }));
    await m.hooks['session.start'](m.$, {}, async () => ({}));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(m.calls.filter((call) => call.tool === 'voice_listen').length, 1);
    assert.deepEqual(m.submitted, []);
});

const settled = async () => { for (let left = 20; left > 0; left--) { await new Promise((resolve) => setImmediate(resolve)); } };
const repliesOf = (m) => m.calls.filter((call) => call.tool === 'voice_reply').map((call) => [call.input.utterance, call.input.text, call.input.final]);

test('#1296 after /clear the window listens under its new session id and says which one it was', async () => {
    let id = 'chat-1';
    let supersede;
    const m = await loadModule((n) => {
        if (n === 1) { return new Promise((resolve) => { supersede = () => resolve({ superseded: true }); }); }
        return n === 2 ? { utterance: null } : 'wait';
    }, { id: async () => id });
    await m.hooks['session.start'](m.$, {}, async () => ({}));
    await settled();
    // Claude Code raises session.end for /clear, changes the id, and starts no session for it.
    const end = m.hooks['session.end'](m.$, { reason: 'clear', sessionId: 'chat-1' }, async () => ({}));
    supersede();
    await end;
    await settled();
    assert.equal(m.calls.filter((call) => call.tool === 'voice_listen').length, 1, 'not under the id that is over');
    id = 'chat-2';
    await settled();
    const listens = m.calls.filter((call) => call.tool === 'voice_listen').map((call) => call.input);
    assert.deepEqual(listens.slice(1), [{ session: 'chat-2', wait_ms: 20000, after: 'chat-1' }, { session: 'chat-2', wait_ms: 20000 }]);
    await m.hooks['session.end'](m.$, { reason: 'prompt_input_exit', sessionId: 'chat-2' }, async () => ({}));
    assert.deepEqual(m.calls.at(-1), { tool: 'voice_leave', input: { session: 'chat-2' }, options: { asApp: true } });
});

test('#1297 while Claude works the chat keeps listening, and each sentence gets its own answer', async () => {
    const idle = [];
    const m = await loadModule((n) => (n <= 2 ? { utterance: { id: `u${n}`, text: `sentence ${n}`, lang: 'en' } } : 'wait'), { submit: () => new Promise((resolve) => idle.push(() => resolve({ text: '' }))) });
    await m.hooks['session.start'](m.$, {}, async () => ({}));
    await settled();
    assert.equal(m.calls.filter((call) => call.tool === 'voice_listen').length, 3, 'a submit that waits for the running turn does not stop the listening');
    assert.deepEqual(m.submitted.map((input) => input.text), ['sentence 1']);
    // The turn ends: the first enters; the second is submitted before turn.start of the first is heard.
    idle.shift()();
    await settled();
    assert.deepEqual(m.submitted.map((input) => input.text), ['sentence 1', 'sentence 2']);
    for (const n of [1, 2]) {
        await m.hooks['turn.start'](m.$, { text: `sentence ${n}`, turnId: `t${n}` }, async () => undefined);
        await m.hooks['turn.complete'](m.$, { reason: 'answer', turnId: `t${n}` }, async () => ({ text: `answer ${n}` }));
    }
    assert.deepEqual(repliesOf(m), [['u1', 'answer 1', true], ['u2', 'answer 2', true]]);
    await m.hooks['session.end'](m.$, {}, async () => ({}));
});

test('#1298 a sentence with no answer is told to the scene, which waits for one', async () => {
    const say = (n) => (n <= 3 ? { utterance: { id: `u${n}`, text: `frase ${n}`, lang: n === 2 ? 'en' : 'es' } } : 'wait');
    const m = await loadModule(say, { submit: (input) => (input.text === 'frase 3' ? { drop: 'a hook refused it' } : { text: input.text }) });
    await m.hooks['session.start'](m.$, {}, async () => ({}));
    await settled();
    for (const [n, reason] of [[1, 'aborted'], [2, 'error']]) {
        await m.hooks['turn.start'](m.$, { text: `frase ${n}`, turnId: `t${n}` }, async () => undefined);
        await m.hooks['turn.complete'](m.$, { reason, turnId: `t${n}` }, async () => ({ text: '' }));
    }
    assert.deepEqual(repliesOf(m), [
        ['u3', 'El chat no lo ha recibido.', true],
        ['u1', 'La respuesta se ha detenido en el chat.', true],
        ['u2', 'Claude could not answer.', true],
    ]);
    await m.hooks['session.end'](m.$, {}, async () => ({}));
});

test('#1336 sentences that /clear leaves with no answer are told to the scene, under the chat that ended', async () => {
    let id = 'chat-1';
    const m = await loadModule((n) => (n <= 3 ? { utterance: { id: `u${n}`, text: `sentence ${n}`, lang: 'en' } } : 'wait'), {
        id: async () => id, submit: (input) => (input.text === 'sentence 1' ? { text: '' } : new Promise(() => undefined)),
    });
    await m.hooks['session.start'](m.$, {}, async () => ({}));
    await settled();
    await m.hooks['turn.start'](m.$, { text: 'sentence 1', turnId: 't1' }, async () => undefined);
    id = 'chat-2';
    await m.hooks['session.end'](m.$, { reason: 'clear', sessionId: 'chat-1' }, async () => ({}));
    assert.deepEqual(repliesOf(m), [
        ['u1', 'The answer was stopped in the chat.', true],
        ['u2', 'The chat did not take it.', true],
        ['u3', 'The chat did not take it.', true],
    ]);
    const after = m.calls.filter((call) => call.tool !== 'voice_listen').map((call) => [call.tool, call.input.session]);
    assert.deepEqual(after, [['voice_reply', 'chat-1'], ['voice_reply', 'chat-1'], ['voice_reply', 'chat-1'], ['voice_leave', 'chat-1']]);
    await m.hooks['session.end'](m.$, {}, async () => ({}));
});

test('#1336 a sentence that cannot be told does not stop the others, nor the goodbye', async () => {
    const m = await loadModule((n) => (n <= 2 ? { utterance: { id: `u${n}`, text: `sentence ${n}`, lang: 'en' } } : 'wait'), { submit: () => new Promise(() => undefined) });
    await m.hooks['session.start'](m.$, {}, async () => ({}));
    await settled();
    const call = m.$.mcp.call;
    m.$.mcp.call = async (server, tool, input, ...rest) => {
        if (tool === 'voice_reply' && input.utterance === 'u1') { throw new Error('EPERM'); }
        return call(server, tool, input, ...rest);
    };
    await m.hooks['session.end'](m.$, { reason: 'clear' }, async () => ({}));
    assert.deepEqual(repliesOf(m).map(([id]) => id), ['u2']);
    assert.ok(m.calls.some(({ tool }) => tool === 'voice_leave'));
    await m.hooks['session.end'](m.$, {}, async () => ({}));
});

test('#1296 the scene a window opened goes on with it after /clear', { skip }, async () => {
    const f = project();
    const owners = path.join(f.home, 'agent-voice', 'owners');
    fs.mkdirSync(owners, { recursive: true });
    fs.writeFileSync(path.join(owners, 'mine.json'), JSON.stringify({ root: f.root, id: 'chat-1', at: 1 }));
    fs.writeFileSync(path.join(owners, 'other.json'), JSON.stringify({ root: f.root, id: 'chat-9', at: 1 }));
    const client = startMcp({ root: f.root, env: f.env, args: ['--launcher'] });
    try {
        await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
        await client.call('voice_listen', { session: 'chat-2', wait_ms: 0, after: 'chat-1' });
        const owner = (name) => JSON.parse(fs.readFileSync(path.join(owners, name), 'utf8')).id;
        assert.deepEqual([owner('mine.json'), owner('other.json')], ['chat-2', 'chat-9']);
    } finally {
        await client.close();
    }
});
