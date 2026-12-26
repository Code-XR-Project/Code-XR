'use strict';

/**
 * The scene on the local network (`/code-xr share`, #1151, #1181, #1186):
 * whose key the link carries and for how long, with which certificate, and
 * when the network is opened again.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { createRuntime } = require('./helpers/runtimeHarness.cjs');

const NETWORKS = {
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.20.0.1' }],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.20' }],
};
const ADDRESSES = ['192.168.1.20', '172.20.0.1'];

let kit;
let networks = NETWORKS;
const interfaces = os.networkInterfaces;
test.before(async () => {
    os.networkInterfaces = () => networks;
    kit = await createRuntime();
});
test.after(async () => {
    os.networkInterfaces = interfaces;
    await kit.close();
});

const headset = async () => (await kit.runtime.status()).headset;
const latest = () => kit.servers.at(-1);
const keyOf = (url) => url.split('/').pop();

test('without a scene, or without a network, it says so', async () => {
    await assert.rejects(kit.runtime.openForHeadset(), (error) => error.expected === true && /No Code-XR scene is open/.test(error.message));
    await kit.analyze();
    assert.equal(await headset(), null, 'a new scene is only for this computer until it is opened');
    networks = {};
    await assert.rejects(kit.runtime.openForHeadset(), (error) => error.expected === true && error.message === 'This computer is not on any network, so no other device can reach the scene.');
    networks = NETWORKS;
    assert.deepEqual(latest().calls, []);
});

test('the link: the likeliest address, the others, the names of the certificate and why another one is used', async () => {
    kit.network.answer = { names: ['desk.lan'], problem: 'it expired' };
    const access = await kit.runtime.openForHeadset();
    const key = keyOf(access.url);
    assert.match(key, /^[a-z2-9]{8}$/);
    assert.deepEqual(access, {
        url: `https://192.168.1.20:4100/${key}`,
        others: [{ name: 'vEthernet (WSL)', address: '172.20.0.1', url: `https://172.20.0.1:4100/${key}` }],
        certificate: 'generated',
        named: [`https://desk.lan:4100/${key}`],
        key,
        problem: 'it expired',
    });
    assert.deepEqual(await headset(), access);
    kit.network.answer = {};
    const { problem } = await kit.runtime.openForHeadset();
    assert.equal(problem, undefined);
    assert.deepEqual(latest().calls, [
        ['open', key, ADDRESSES, { kind: 'generated' }],
        // Files that could not be used may be right the next time.
        ['close'],
        ['open', key, ADDRESSES, { kind: 'generated' }],
    ]);
});

test('asked again it only brings the link up to date; another certificate closes it first', async () => {
    latest().calls.length = 0;
    const before = await headset();
    assert.deepEqual(await kit.runtime.openForHeadset(), before);
    networks = { 'Wi-Fi': NETWORKS['Wi-Fi'] };
    const { others } = await kit.runtime.openForHeadset();
    assert.deepEqual([others, (await headset()).others], [[], []], 'the other network is gone');
    networks = NETWORKS;
    latest().calls.length = 0;
    await kit.runtime.openForHeadset();
    await kit.runtime.applySettings({ ...kit.settings, certificate: 'none' });
    const plain = await kit.runtime.openForHeadset();
    assert.equal(plain.url, before.url.replace('https:', 'http:'), 'the same key');
    await kit.runtime.applySettings({ ...kit.settings, certificate: 'own', certificateFile: '/certs/desk.pem', certificateKey: '/certs/desk.key' });
    await kit.runtime.openForHeadset();
    const key = keyOf(before.url);
    assert.deepEqual(latest().calls, [
        ['open', key, ADDRESSES, { kind: 'generated' }],
        ['close'],
        ['open', key, ADDRESSES, { kind: 'none' }],
        ['close'],
        ['open', key, ADDRESSES, { kind: 'own', certPath: '/certs/desk.pem', keyPath: '/certs/desk.key' }],
    ]);
    await kit.runtime.applySettings(kit.settings);
});

test('this chat\'s next scene keeps the key; it is not open until it is asked for', async () => {
    const key = keyOf((await headset()).url);
    await kit.analyze();
    assert.equal(kit.servers.length, 2);
    assert.equal(await headset(), null);
    assert.equal(keyOf((await kit.runtime.openForHeadset()).url), key);
    assert.deepEqual(latest().calls, [['open', key, ADDRESSES, { kind: 'generated' }]]);
});

test('off, or the scene stopped, and the next link is another one', async () => {
    const first = keyOf((await headset()).url);
    await kit.runtime.applySettings({ ...kit.settings, network: false });
    assert.equal(await headset(), null);
    assert.deepEqual(latest().calls.at(-1), ['close']);
    await kit.runtime.applySettings(kit.settings);
    const second = keyOf((await kit.runtime.openForHeadset()).url);
    assert.notEqual(second, first);

    const { calls } = latest();
    calls.length = 0;
    await kit.runtime.stopScene();
    assert.deepEqual(calls, [['close'], ['stop']]);
    await kit.analyze();
    assert.notEqual(keyOf((await kit.runtime.openForHeadset()).url), second);
});

test('#1360 off while the scene is busy: who had asked for the link before does not open it again', async () => {
    const off = kit.runtime.applySettings({ ...kit.settings, network: false });
    const asked = assert.rejects(kit.runtime.openForHeadset(), (error) => error.expected === true && /share on/.test(error.message));
    await Promise.all([off, asked]);
    assert.equal(await headset(), null);
    await kit.runtime.applySettings(kit.settings);
});

test('a server that cannot be opened says what to do', async () => {
    const { instance } = latest();
    instance.openToNetwork = undefined;
    await assert.rejects(kit.runtime.openForHeadset(), /This scene cannot be opened to the network\. Run \/code-xr stop and \/code-xr again\./);
});
