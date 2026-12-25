'use strict';

/**
 * One scene per project (#1188): the process that serves it answers the
 * project's other chats, and one that finds nobody starts its own.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { loadTs } = require('./helpers/loadTs.cjs');

const { SceneLink, SilentLinkError, askSceneLink } = loadTs('runtime/sceneLink.ts');
const { answerOtherChats, launcherHandler, pluginEventHandler } = loadTs('mcp/launcherCommand.ts');
const { DEFAULT_KIT_SETTINGS } = loadTs('settings/kitSettings.ts');

const textOf = (result) => result.content[0].text;

test('the link answers who has its token, and nobody once it is closed', async () => {
    const asked = [];
    let answer = 'done';
    const link = await SceneLink.open(async (request) => { asked.push(request); return answer; });
    const request = { tool: 'run_command', args: { args: 'share', prompt: 'línea\nnueva' } };
    assert.equal(await askSceneLink(link.address, request), 'done');
    assert.deepEqual(asked, [request], 'without the token');
    assert.equal(await askSceneLink({ ...link.address, token: 'x'.repeat(48) }, request), null);
    assert.equal(asked.length, 1);
    answer = null;
    assert.equal(await askSceneLink(link.address, request), null, 'no scene there any more');
    link.close();
    assert.equal(await askSceneLink(link.address, request), null);
});

test('#1263: old and new versions talk to each other, and a link that nobody attends is told apart from one that is gone', async () => {
    const link = await SceneLink.open(async () => 'done');
    const old = { path: link.address.path, token: link.address.token };
    assert.equal(await askSceneLink(old, { tool: 'run_command', args: {} }), 'done', 'who does not know of the first line gets only the answer');
    link.close();
    const name = `codexr-test-${process.pid}`;
    const address = { path: process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`), token: 'x' };
    const sockets = [];
    const mute = net.createServer((socket) => { sockets.push(socket); }).listen(address.path);
    await once(mute, 'listening');
    await assert.rejects(askSceneLink({ ...address, acks: true }, { tool: 'run_command', args: {} }, 100), SilentLinkError);
    // One from before it said so may only be slow.
    const waiting = askSceneLink(address, { tool: 'run_command', args: {} }, 100);
    assert.equal(await Promise.race([waiting, new Promise((resolve) => { setTimeout(resolve, 400, 'still waiting'); })]), 'still waiting');
    mute.close();
    sockets.forEach((socket) => socket.destroy());
    assert.equal(await waiting, null);
    await fs.promises.rm(address.path, { force: true }).catch(() => undefined);
});

/** A chat whose runtime asks `owner`, another chat's answers. */
function chat(owner = null) {
    let settings = DEFAULT_KIT_SETTINGS;
    let headset = null;
    const calls = [];
    const runtime = {
        keepTurns: () => {}, hasOtherOwner: () => !!owner, takeStoredSettings: () => [], currentSettings: () => settings,
        made: async () => {}, chatNow: (sessionId) => sessionId,
        applySettings: async (given) => { settings = given; headset = given.network ? headset : null; },
        askOwner: async ({ tool, args }) => { calls.push(['askOwner', args.args ?? args.event]); return owner && owner({ tool, args }); },
        stopSharing: async () => false,
        takePlace: async () => { calls.push(['takePlace']); return true; },
        status: async () => ({ pythonReady: true, scene: headset && {}, servedHere: !!headset, headset }),
        openForHeadset: async () => {
            const scheme = settings.certificate === 'none' ? 'http' : 'https';
            headset = { url: `${scheme}://192.168.1.20:3000/k7m2qxab`, others: [], named: [], certificate: settings.certificate === 'none' ? 'none' : 'generated' };
            return headset;
        },
        fileMetrics: async () => [{ relativePath: 'src/cart.py' }],
    };
    const options = { root: '/work/shop', runtime };
    return { options, calls, settings: () => settings, run: async (args) => JSON.parse(textOf(await launcherHandler(options).call({ args, session: 'b', reply: 'answer' }))) };
}

test('a command typed in another chat runs in the one that has the scene, and its settings come back', async () => {
    const first = chat();
    await first.options.runtime.openForHeadset();
    const second = chat(answerOtherChats(first.options));
    const off = await second.run('share off');
    assert.match(off.text, /Who came in from your local network is out/);
    assert.deepEqual([off.set, first.settings().network, second.settings().network], [{ network: false }, false, false]);
    assert.deepEqual(first.calls, [], 'the one that answers never asks another');
    // What is about the chat itself is answered in it.
    second.calls.length = 0;
    await second.run('help');
    assert.deepEqual(second.calls, []);
    // Tab completes the files of the open scene there too.
    const table = textOf(await pluginEventHandler(second.options).call({ event: 'complete' }));
    assert.match(table, /src\/cart\.py/);
    assert.deepEqual(second.calls, [['askOwner', 'complete']]);
});

test('#1280: a window brings the scene of another one what changed in it, and none of its older settings', async () => {
    const first = chat();
    const second = chat(answerOtherChats(first.options));
    const typed = (args, settings) => launcherHandler(second.options).call({ args, session: 'b', reply: 'answer', settings });
    await first.run('config palette sunset');
    const old = { ...DEFAULT_KIT_SETTINGS };
    await typed('status', old);
    assert.equal(first.settings().palette, 'sunset', 'the second window started before that change');
    await typed('status', { ...old, chart: 'cyls' });
    assert.deepEqual([first.settings().palette, first.settings().chart], ['sunset', 'cyls'], 'changed in /config of the second one');
    await pluginEventHandler(second.options).call({ event: 'settings', settings: { ...old, chart: 'cyls', name: 'Ada' } });
    assert.deepEqual([first.settings().palette, first.settings().name], ['sunset', 'Ada'], 'told at once, with no command');
});

test('#1280: the window with the scene does not put back what another one changed, and a change is told until it is known', async () => {
    const first = chat();
    const answer = answerOtherChats(first.options);
    let making = false;
    const second = chat(async (request) => (making ? null : answer(request)));
    const old = { ...DEFAULT_KIT_SETTINGS };
    const event = (window, name, settings) => pluginEventHandler(window.options).call({ event: name, settings });
    await event(first, 'complete', old);
    await event(second, 'settings', { ...old, palette: 'sunset' });
    await event(first, 'complete', old);
    assert.equal(first.settings().palette, 'sunset', 'the hooks of the first one bring what they loaded with');
    // Told while the scene is being made, or with a command that is about the chat: again with the next one.
    making = true;
    await event(second, 'settings', { ...old, palette: 'sunset', name: 'Ada' });
    making = false;
    await launcherHandler(second.options).call({ args: 'help', session: 'b', reply: 'answer', settings: { ...old, palette: 'sunset', name: 'Ada', chart: 'cyls' } });
    await event(first, 'settings', { ...old, palette: 'blues' });
    await event(second, 'complete', { ...old, palette: 'sunset', name: 'Ada', chart: 'cyls' });
    assert.deepEqual([first.settings().palette, first.settings().name, first.settings().chart], ['blues', 'Ada', 'cyls']);
});

test('#1335: a setting typed while another window makes the scene reaches it afterwards', async () => {
    const first = chat();
    const answer = answerOtherChats(first.options);
    let making = true;
    const second = chat(async (request) => (making ? null : answer(request)));
    await second.run('config palette sunset');
    making = false;
    await second.run('status');
    assert.equal(first.settings().palette, 'sunset');
    // Known now: it is not told again over a later change.
    await first.run('config palette blues');
    await second.run('status');
    assert.equal(first.settings().palette, 'blues');
    // Nor when it could not be told until after that change.
    making = true;
    await second.run('config palette sunset');
    making = false;
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    await first.run('config palette foxy');
    await second.run('status');
    assert.equal(first.settings().palette, 'foxy');
});

test('with nobody to ask, the command runs in its own chat', async () => {
    const alone = chat();
    assert.match((await alone.run('share')).text, /No Code-XR scene is open from this chat/);
    assert.deepEqual(alone.calls, [['askOwner', 'share']]);
});

test('another certificate opens the network again at once, only when it changes what is used', async () => {
    const first = chat();
    assert.match((await first.run('config certificate none')).text, /It counts from the next/, 'nothing is open');
    await first.run('config certificate code-xr');
    await first.options.runtime.openForHeadset();
    const none = await first.run('config certificate none');
    assert.match(none.text, /^certificate: none\.\nThe network is open again on the same port[^]+http:\/\/192\.168\.1\.20:3000[^]+cannot enter VR/);
    assert.deepEqual(none.set, { certificate: 'none' });
    assert.match((await first.run('config certificateFile /certs/desk.pem')).text, /It counts from the next/);
});
