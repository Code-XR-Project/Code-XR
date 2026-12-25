'use strict';

/**
 * One scene per project (#1188): the process that serves it answers the
 * project's other chats, and one that finds nobody starts its own.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs } = require('./helpers/loadTs.cjs');

const { SceneLink, askSceneLink } = loadTs('runtime/sceneLink.ts');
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

/** A chat whose runtime asks `owner`, another chat's answers. */
function chat(owner = null) {
    let settings = DEFAULT_KIT_SETTINGS;
    let headset = null;
    const calls = [];
    const runtime = {
        keepTurns: () => {}, currentSettings: () => settings,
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
