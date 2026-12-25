'use strict';

/**
 * #1228: what the server does for the People panel of a scene. Real servers and
 * sockets; the tunnel is what the tunnel sends, as in remoteGuestView.test.cjs,
 * and the local network is a request that is neither this computer's nor the
 * tunnel's: one with a forwarding header.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');
const { templatesRoot } = require('../helpers/templatesRoot.cjs');

const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

async function until(check, what) {
    for (let i = 0; i < 150 && !check(); i += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    assert.ok(check(), what);
}

/** A browser: what it sends always, and the cookies it is given. */
function browser(port, headers = {}) {
    const cookies = new Map();
    const all = () => ({ ...headers, ...(cookies.size ? { cookie: [...cookies].map((pair) => pair.join('=')).join('; ') } : {}) });
    const ask = (url, { body, origin } = {}) => new Promise((resolve, reject) => {
        const sent = http.request({
            host: '127.0.0.1', port, path: url, method: body ? 'POST' : 'GET', agent: false,
            headers: { ...all(), accept: body ? '*/*' : 'text/html', ...(body ? { 'content-type': 'application/json' } : {}), ...(origin ? { origin } : {}) },
        }, (response) => {
            let text = '';
            (response.headers['set-cookie'] ?? []).forEach((cookie) => { const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie); cookies.set(name, value); });
            response.setEncoding('utf8');
            response.on('data', (chunk) => { text += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, text }));
        }).once('error', reject);
        sent.end(body ? JSON.stringify(body) : undefined);
    });
    const open = async (endpoint) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/${endpoint}`, { headers: all() });
        const page = { socket, received: [], closed: null };
        socket.on('message', (data) => page.received.push(JSON.parse(String(data))));
        socket.on('close', (code) => { page.closed = code; });
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        page.send = (type, payload = {}, more = {}) => socket.send(JSON.stringify({ type, roomId: `codexr-session:port-${port}`, payload, ...more }));
        page.of = (type) => page.received.filter((message) => message.type === type);
        return page;
    };
    const enter = async (resumeToken) => {
        const page = await open('codexr-room');
        page.admin = () => page.of('people-admin').at(-1)?.payload;
        page.send('room-join', resumeToken ? { resumeToken } : {});
        await until(() => page.of('room-snapshot').length, 'in the room');
        page.id = page.of('room-joined')[0].peerId;
        return page;
    };
    return { ask, open, enter, cookies };
}

/** All of them at one address, as in a test there is no other. */
const fromNetwork = (port) => browser(port, { 'x-real-ip': '192.0.2.44' });
const fromTunnel = (port, agent = 'Phone') => browser(port, { host: 'some-words.trycloudflare.com', 'cf-connecting-ip': '203.0.113.7', 'user-agent': agent });

async function withScene(t, run) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-people-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        // In this order: the server takes the copy that is loaded already.
        const { CollaborationProfileManager } = requireOut('core/collaboration/collaborationProfileManager.js');
        const { HttpServer } = requireOut('core/server/httpServer.js');
        const context = fakeExtensionContext({ root: folder });
        const profiles = CollaborationProfileManager.initialize(context);
        const port = await freePort();
        const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), extensionContext: context });
        await server.start();
        try {
            await run({ port, server, profiles, requireOut, nameOf: (id) => server.getConnectedParticipants().find((person) => person.peerId === id)?.displayName });
        } finally {
            await server.stop();
            profiles.dispose();
        }
    });
}

/** From the link to the code: `code` asks whoever has it. */
async function askToEnter(guest, invitationToken, customName) {
    assert.equal((await guest.ask(`/join?invite=${invitationToken}`)).status, 200);
    const { identityToken } = JSON.parse((await guest.ask('/api/remote/identity', { body: { invitationToken } })).text);
    return JSON.parse((await guest.ask('/api/remote/pair/request', { body: { invitationToken, clientKind: 'browser', identityMode: 'custom', customName, identityToken } })).text).requestId;
}

async function typeCode(guest, requestId, code) {
    const answer = await guest.ask('/api/remote/pair/confirm', { body: { requestId, code } });
    if (answer.status === 200) {
        const { pathname, search } = new URL(JSON.parse(answer.text).browserUrl);
        await guest.ask(pathname + search);
    }
    return answer.status;
}

test('nobody from another device is the host on their own, not even the first one in or the last one left', async (t) => withScene(t, async ({ port, server }) => {
    const roles = () => Object.fromEntries(server.getConnectedParticipants().map(({ peerId, role }) => [peerId, role]));
    const visitor = await fromNetwork(port).enter();
    visitor.send('people-request');
    const host = await browser(port).enter();
    assert.deepEqual(roles(), { [visitor.id]: 'guest', [host.id]: 'host' });
    host.socket.close();
    await until(() => !(host.id in roles()), 'the host left');
    assert.deepEqual(roles(), { [visitor.id]: 'guest' });
    assert.equal(visitor.admin(), undefined);
}));

test('who wants to join and their code reach the administrator and nobody else', async (t) => withScene(t, async ({ port, server }) => {
    const host = await browser(port).enter();
    const visitor = await fromNetwork(port).enter();
    const invitationToken = server.createInvitation();
    const ana = fromTunnel(port);
    const requestId = await askToEnter(ana, invitationToken, 'Ana');
    await until(() => host.admin()?.waiting.length === 1, 'the host sees who waits');
    const [first] = host.admin().waiting;
    assert.deepEqual([first.id, first.name], [requestId, 'Ana']);
    assert.match(first.code, /^\d{6}$/);
    assert.deepEqual(host.admin().origins, { [host.id]: 'local', [visitor.id]: 'network' });

    assert.equal(await typeCode(ana, requestId, first.code === '000000' ? '000001' : '000000'), 401);
    await until(() => host.admin().waiting[0]?.code === null, 'a wrong try burns it');
    visitor.send('people-new-code', { id: requestId });
    visitor.send('people-request');
    await until(() => visitor.of('error').length === 1, 'not for a guest');
    assert.equal(host.admin().waiting[0].code, null);
    host.send('people-new-code', { id: requestId });
    await until(() => host.admin().waiting[0]?.code, 'another one');
    assert.equal(await typeCode(ana, requestId, host.admin().waiting[0].code), 200);
    const inside = await ana.enter();
    await until(() => host.admin().waiting.length === 0 && host.admin().origins[inside.id] === 'remote', 'inside, not waiting');
    for (const page of [visitor, inside]) {
        assert.equal(page.of('people-admin').length, 0);
        assert.equal(JSON.stringify(page.received).includes(first.code), false);
    }
}));

test('a refusal says which message it answers, and why, in words (#1259)', async (t) => withScene(t, async ({ port }) => {
    const host = await browser(port).enter();
    const refused = async (type, payload) => {
        const before = host.of('error').length;
        host.send(type, payload);
        await until(() => host.of('error').length > before, `${type} is answered`);
        return host.of('error').at(-1).payload;
    };
    // The guest's request ran out, and somebody left, a moment before the press.
    for (const [type, payload, why] of [['people-new-code', { id: 'gone' }, /ran out/], ['participant-kick', { peerId: 'gone' }, /cannot be removed/], ['host-transfer', { peerId: 'gone' }, /connected guest/]]) {
        const answer = await refused(type, payload);
        assert.equal(answer.messageType, type);
        assert.match(answer.message, why);
    }
}));

test('the role goes to a headset and back, and what the administrators see with it', async (t) => withScene(t, async ({ port }) => {
    const host = await browser(port).enter();
    const devices = [fromNetwork(port), fromNetwork(port)];
    await Promise.all(devices.map((device) => device.ask('/')));
    const [headset, other] = [await devices[0].enter(), await devices[1].enter()];
    const roles = (page) => Object.fromEntries(page.of('role-updated').map(({ payload }) => [payload.peerId, payload.role]));
    other.send('host-transfer', { peerId: other.id });
    await until(() => other.of('error').length === 1, 'nobody takes it');
    host.send('host-transfer', { peerId: headset.id });
    await until(() => headset.admin(), 'the headset sees what the host sees');
    assert.deepEqual(roles(other), { [host.id]: 'guest', [headset.id]: 'host' });
    // Nobody puts out the person whose computer it is; they expel, and take the role back, without it.
    headset.send('participant-kick', { peerId: host.id });
    await until(() => headset.of('error').length === 1, 'the computer stays');
    host.send('participant-kick', { peerId: other.id });
    await until(() => other.closed === 4001, 'out');
    host.send('host-transfer', { peerId: host.id });
    await until(() => roles(headset)[host.id] === 'host' && roles(headset)[headset.id] === 'guest', 'back');
}));

test('expelled from the local network: the link is shut for them, not for who shares their address, until they are let back in', async (t) => withScene(t, async ({ port }) => {
    const host = await browser(port).enter();
    const [eve, bob] = [fromNetwork(port), fromNetwork(port)];
    for (const device of [eve, bob]) {
        assert.equal((await device.ask('/')).status, 200);
        assert.ok(device.cookies.has('codexr_device'));
    }
    const [evePage, eveOtherTab, bobPage] = [await eve.enter(), await eve.enter(), await bob.enter()];
    host.send('participant-kick', { peerId: evePage.id });
    await until(() => evePage.closed === 4001 && eveOtherTab.closed === 4001, 'every tab of hers');
    const page = await eve.ask('/');
    assert.equal(page.status, 403);
    assert.match(page.text, /You were removed from this session/);
    assert.equal((await eve.ask('/api/collaboration/name', { body: { name: 'Not Eve' } })).status, 403);
    await assert.rejects(eve.enter());
    assert.equal((await fromNetwork(port).ask('/')).status, 403, 'nor without her cookies');
    assert.equal((await bob.ask('/')).status, 200);
    assert.equal(bobPage.closed, null);
    await until(() => host.admin().expelled.length === 1, 'the host has her in the list');
    bobPage.send('people-let-back', { id: host.admin().expelled[0].id });
    await until(() => bobPage.of('error').length === 1, 'only the administrator');
    host.send('people-let-back', { id: host.admin().expelled[0].id });
    await until(() => host.admin().expelled.length === 0, 'let back in');
    assert.equal((await eve.ask('/')).status, 200);
    await eve.enter();
}));

test('expelled from another network: no page, no code and no room with the same link, also for the Code-XR they came with', async (t) => withScene(t, async ({ port, server }) => {
    const host = await browser(port).enter();
    const invitationToken = server.createInvitation();
    const ana = fromTunnel(port);
    const requestId = await askToEnter(ana, invitationToken, 'Ana');
    await until(() => host.admin()?.waiting.length, 'she waits');
    await typeCode(ana, requestId, host.admin().waiting[0].code);
    const inside = await ana.enter();
    assert.deepEqual(server.removeParticipant(inside.id), { removed: true, keptOut: true });
    await until(() => inside.closed === 4001, 'out');
    for (const url of ['/', `/join?invite=${invitationToken}`]) {
        const answer = await ana.ask(url);
        assert.equal(answer.status, 403, url);
        assert.match(answer.text, /You were removed/);
    }
    assert.equal((await ana.ask('/api/remote/identity', { body: { invitationToken } })).status, 403);
    await assert.rejects(ana.enter());
    // Somebody else of the same house, with another browser.
    await askToEnter(fromTunnel(port, 'Laptop'), invitationToken, 'Luis');

    const vscode = (agent) => fromTunnel(port, agent).ask('/api/remote/pair/request', { body: { invitationToken, clientKind: 'codexr', installationId: 'installation-of-eve', profile: { identityMode: 'custom', customName: 'Eve', avatarId: 'auto' } } });
    const eve = fromTunnel(port, 'Eve\'s browser');
    const { requestId: hers } = JSON.parse((await vscode('node')).text);
    await until(() => host.admin().waiting.some(({ id }) => id === hers), 'Eve waits');
    await typeCode(eve, hers, host.admin().waiting.find(({ id }) => id === hers).code);
    server.removeParticipant((await eve.enter()).id);
    assert.equal((await vscode('node')).status, 403);
}));

test('everybody changes their own name, and only the scene may ask for it', async (t) => withScene(t, async ({ port, server, profiles, nameOf }) => {
    const [computer, lan, tunnel] = [browser(port), fromNetwork(port), fromTunnel(port)];
    const host = await computer.enter();
    await lan.ask('/');
    const visitor = await lan.enter();
    const requestId = await askToEnter(tunnel, server.createInvitation(), 'Ana');
    await until(() => host.admin()?.waiting.length, 'she waits');
    await typeCode(tunnel, requestId, host.admin().waiting[0].code);
    const guest = await tunnel.enter();
    const call = (who, name, origin) => who.ask('/api/collaboration/name', { body: { name }, origin });

    assert.equal((await call(computer, 'Adri')).status, 204);
    assert.equal(profiles.getConfiguration().profile.customName, 'Adri', 'as in the settings');
    assert.equal((await call(lan, 'Quest')).status, 204);
    assert.equal((await call(tunnel, 'Ana María')).status, 204);
    assert.deepEqual([host, visitor, guest].map(({ id }) => nameOf(id)), ['Adri', 'Quest', 'Ana María']);
    assert.ok(host.of('participant-updated').some(({ payload }) => payload.displayName === 'Quest'), 'the others see it');
    visitor.socket.close();
    assert.equal(nameOf((await lan.enter()).id), 'Quest', 'and it stays');
    assert.equal((await call(computer, 'x')).status, 400);
    assert.equal((await call(computer, 'Evil', 'https://evil.example')).status, 403, 'another web page open here');
    assert.equal((await call(tunnel, '')).status, 204);
    assert.match(nameOf(guest.id), /^User\d+$/);
}));

test('an address shuts out who clears their cookies, on its own in the network and with the same browser through the tunnel', () => {
    const { ExpelledPeople } = require('../../out/core/server/collaboration/expelledPeople.js');
    const device = (id, address, agent = '', installationId = '') => ({ id, address, agent, installationId });
    const expelled = new ExpelledPeople();
    expelled.admit(device('bob', '192.0.2.1'));
    expelled.expel('Eve', [device('eve', '192.0.2.1')]);
    expelled.expel('Ana', [device('ana', '203.0.113.7', 'Phone', 'remote:ana')]);
    const out = (...values) => expelled.has(device(...values));
    assert.deepEqual([out('eve', '192.0.2.9'), out('', '192.0.2.1'), out('new', '192.0.2.1'), out('bob', '192.0.2.1'), out('', '192.0.2.2')], [true, true, true, false, false]);
    assert.deepEqual([out('', '203.0.113.7', 'Phone'), out('', '203.0.113.7', 'Laptop'), out('', '203.0.113.8', 'node', 'remote:ana')], [true, false, true]);
    const [eve] = expelled.list();
    assert.equal(expelled.letBackIn(eve.id), true);
    assert.equal(expelled.letBackIn(eve.id), false);
    assert.deepEqual([out('eve', '192.0.2.9'), out('', '192.0.2.1'), expelled.list().length], [false, false, 1]);
});

/** Its connection stays open and nothing answers in it, as when a device sleeps or changes network. */
function fallAsleep(t, page) {
    page.socket._socket.pause();
    t.after(() => page.socket.terminate());
}

test('#1338 a message that cannot be written back is refused, and the scene goes on', async (t) => withScene(t, async ({ port }) => {
    const errors = [];
    const note = (error) => errors.push(error.message);
    process.on('uncaughtException', note).on('unhandledRejection', note);
    t.after(() => process.off('uncaughtException', note).off('unhandledRejection', note));
    const host = await browser(port).enter();
    const nested = '['.repeat(60000) + ']'.repeat(60000);
    for (const endpoint of ['codexr-room', 'codexr-broadcast']) {
        const page = await fromNetwork(port).open(endpoint);
        page.socket.send('{"type":{"toString":null}}');
        page.socket.send(`{"type":"signal-offer","description":${nested}}`);
        await until(() => page.of('error').length === 2, `${endpoint} refuses both`);
    }
    const visitor = await fromNetwork(port).enter();
    for (const [type, payload] of [['presence-update', `{"head":${nested}}`], ['entity-added', `{"entityKind":"screen","entityId":"x","a":${nested}}`], ['shared-interaction', `{"facet":"a:b","value":${nested}}`]]) {
        visitor.socket.send(`{"type":"${type}","payload":${payload}}`);
    }
    await until(() => visitor.of('error').length === 3, 'refused');
    await fromNetwork(port).enter();
    assert.deepEqual([errors, host.closed], [[], null]);
}));

test('#1339 a role handed over on purpose stays with that person when an earlier host comes back', async (t) => withScene(t, async ({ port, server }) => {
    const hosts = () => server.getConnectedParticipants().filter(({ role }) => role === 'host').map(({ peerId }) => peerId);
    const me = await browser(port).enter();
    const anasBrowser = fromNetwork(port);
    const ana = await anasBrowser.enter('ana-'.repeat(6));
    const eva = await fromNetwork(port).enter();
    me.send('host-transfer', { peerId: ana.id });
    await until(() => hosts()[0] === ana.id, 'Ana has it');
    ana.socket.terminate();
    await until(() => hosts()[0] === me.id, 'while she is away, this computer');
    me.send('host-transfer', { peerId: eva.id });
    await until(() => hosts()[0] === eva.id, 'Eva has it');
    const back = await anasBrowser.enter('ana-'.repeat(6));
    assert.deepEqual(hosts(), [eva.id]);
    back.socket.terminate();
    await until(() => server.getConnectedParticipants().length === 2, 'Ana is away again');
    eva.socket.terminate();
    await until(() => hosts()[0] === me.id, 'and so is Eva');
    await anasBrowser.enter('ana-'.repeat(6));
    assert.deepEqual(hosts(), [me.id], 'the role waits for Eva, not for Ana');
}));

test('#1340 who comes back from a lost connection goes on sharing their screen; nobody else takes it by its name', async (t) => withScene(t, async ({ port }) => {
    const share = async (from) => {
        const page = await from.open('codexr-broadcast');
        page.send('register', {}, { clientId: 'the-page', screenId: 'main' });
        page.send('broadcast-start', {}, { screenId: 'main' });
        await until(() => page.of('broadcast-live').length || page.of('broadcast-denied').length, 'answered');
        return page;
    };
    const ana = fromNetwork(port);
    await ana.ask('/');
    const lost = await share(ana);
    // Neither side has been told that this connection is gone.
    fallAsleep(t, lost);
    const eva = fromNetwork(port);
    await eva.ask('/');
    assert.equal((await share(eva)).of('broadcast-denied').length, 1);
    const back = await share(ana);
    assert.deepEqual([back.of('broadcast-live').length, back.of('broadcast-denied').length], [1, 0]);
    const viewer = await eva.open('codexr-broadcast');
    viewer.send('register', {}, { clientId: 'eva', screenId: 'main' });
    viewer.send('viewer-join', {}, { screenId: 'main' });
    await until(() => back.of('viewer-join').length, 'and who watches is sent to it');
}));

test('#1341 who is removed leaves the list at once, though their device does not answer', async (t) => withScene(t, async ({ port, server }) => {
    const host = await browser(port).enter();
    const headset = fromNetwork(port);
    await headset.ask('/');
    const asleep = await headset.enter();
    fallAsleep(t, asleep);
    host.send('participant-kick', { peerId: asleep.id });
    await until(() => host.admin()?.expelled.length === 1, 'expelled');
    assert.deepEqual([server.getConnectedParticipants().length, host.of('presence-left').length], [1, 1]);
    host.send('people-let-back', { id: host.admin().expelled[0].id });
    await until(() => host.admin().expelled.length === 0, 'let back in');
    assert.equal((await headset.ask('/')).status, 200);
}));

test('#1341 who is removed cannot come back by a connection they had open before', async (t) => withScene(t, async ({ port, server }) => {
    const host = await browser(port).enter();
    const eves = fromNetwork(port);
    await eves.ask('/');
    const spare = await eves.open('codexr-room');
    const eve = await eves.enter();
    host.send('participant-kick', { peerId: eve.id });
    await until(() => spare.closed, 'the other one closes too');
    assert.deepEqual([spare.closed, server.getConnectedParticipants().length], [4001, 1]);
}));

test('#1341 the same device is written down once', () => {
    const { ExpelledPeople } = require('../../out/core/server/collaboration/expelledPeople.js');
    const expelled = new ExpelledPeople();
    const device = { id: 'eve', address: '192.0.2.1', agent: '', installationId: '' };
    expelled.expel('Eve', [device]);
    expelled.expel('Eve', [device]);
    const people = expelled.list();
    expelled.letBackIn(people[0].id);
    assert.deepEqual([people.length, expelled.has(device)], [1, false]);
});

test('#1376 a guest who was given the role can be removed from the lists of the host; the page of this computer cannot', async (t) => withScene(t, async ({ port, server, requireOut }) => {
    const { isRemovable } = requireOut('core/collaboration/connectedParticipant.js');
    const me = await browser(port).enter();
    const evas = fromNetwork(port);
    await evas.ask('/');
    const eva = await evas.enter();
    const removable = () => server.getConnectedParticipants().filter(isRemovable).map((person) => person.peerId);
    assert.deepEqual(removable(), [eva.id]);
    me.send('host-transfer', { peerId: eva.id });
    await until(() => server.getConnectedParticipants().find((person) => person.peerId === eva.id).role === 'host', 'she has it');
    assert.ok(removable().includes(eva.id));
    assert.deepEqual(server.removeParticipant(eva.id), { removed: true, keptOut: true });
    await until(() => server.getConnectedParticipants().every((person) => person.role === 'host'), 'the role comes back to this computer');
    assert.deepEqual(removable(), []);
}));

test('#1375 the room says something now and then, so that a page knows it is alive', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    await withScene(t, async ({ port }) => {
        const me = await browser(port).enter();
        t.mock.timers.tick(25_000);
        await until(() => me.of('heartbeat').length === 1, 'a heartbeat');
    });
});

test('#1385 the connection of the shared screen does too', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    await withScene(t, async ({ port }) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/codexr-broadcast`);
        await new Promise((resolve) => { socket.once('open', resolve); });
        const said = [];
        socket.on('message', (data) => said.push(JSON.parse(data).type));
        t.mock.timers.tick(25_000);
        await until(() => said.includes('heartbeat'), 'a heartbeat');
        socket.terminate();
    });
});

test('#1338 a server that runs out of files goes on, and can still be stopped', async (t) => withScene(t, async ({ port, server }) => {
    server.nodeServer.emit('error', Object.assign(new Error('accept EMFILE'), { code: 'EMFILE' }));
    await server.stop();
    await assert.rejects(browser(port).ask('/'), /ECONNREFUSED/);
}));

test('#1342 a second stop waits for the first', async (t) => withScene(t, async ({ server }) => {
    await Promise.all([server.stop(), server.stop()]);
}));

test('#1398 a share ends with the page that shares, whoever else of that person is in', async (t) => withScene(t, async ({ port }) => {
    const [panel, tab] = [await browser(port).enter(), await browser(port).enter()];
    assert.equal(panel.id, tab.id, 'one person, two pages');
    const guest = await fromNetwork(port).enter();
    const screen = (page, active) => page.send('entity-updated', {
        entityKind: 'screen', entityId: 'main', broadcastStatus: active ? 'live' : 'idle', broadcast: { active, broadcasterPeerId: active ? page.id : '' },
    });
    const seen = () => guest.received.filter((message) => message.payload?.entityKind === 'screen').at(-1)?.payload.broadcast;
    screen(panel, false);
    screen(tab, true);
    await until(() => seen()?.active, 'the share');
    const messages = guest.received.length;
    // The other page publishes the same share when it moves the screen.
    screen(panel, true);
    await until(() => guest.received.length > messages, 'the screen moved');
    const third = await browser(port).enter();
    third.socket.close();
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    assert.equal(seen().active, true, 'another page that closes ends nothing');
    tab.socket.close();
    await until(() => !seen().active, 'the share ended');
    screen(guest, true);
    await until(() => panel.received.filter((message) => message.payload?.entityKind === 'screen').at(-1)?.payload.broadcast.broadcasterPeerId === guest.id, 'somebody else can share');
}));
