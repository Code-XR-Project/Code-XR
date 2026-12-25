'use strict';

/**
 * The page a guest of another network enters through (#1258): its own script,
 * against a real server. The tunnel is what the tunnel sends, and the page is
 * the few elements the script touches.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const HOST = 'some-words.trycloudflare.com';
const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/** A guest's browser with the invitation open. `address` may change, as a phone's does. */
async function openInvitation(port, invitation, address = '203.0.113.7', kept = new Map()) {
    const sessionStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); }, removeItem: (key) => { kept.delete(key); } };
    const guest = { address, offline: false, tunnelDown: false, left: null };
    const ask = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
        if (guest.offline) { reject(new TypeError('Failed to fetch')); return; }
        if (guest.tunnelDown) { resolve({ ok: false, status: 530, json: async () => JSON.parse('<html>') }); return; }
        const sent = http.request({ host: '127.0.0.1', port, path: url, method, agent: false, headers: { ...headers, host: HOST, 'cf-connecting-ip': guest.address } }, (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => { text += chunk; });
            response.on('end', () => resolve({ ok: response.statusCode < 300, status: response.statusCode, text, location: response.headers.location, cookie: String(response.headers['set-cookie'] ?? '').split(';')[0], json: async () => JSON.parse(text) }));
        }).once('error', reject);
        sent.end(body);
    });
    const { text: html } = await ask(`/join?invite=${invitation}`);
    const elements = {};
    const element = (id) => elements[id] ??= { value: '', textContent: '', className: '', disabled: false, style: {}, focus() {} };
    let mode = 'anonymous';
    const document = {
        querySelector: (selector) => (selector.includes('identity"]:checked') ? { value: mode } : element(selector)),
        querySelectorAll: () => [],
    };
    vm.runInNewContext(/<script>([\s\S]*)<\/script>/.exec(html)[1], { document, sessionStorage, fetch: ask, location: { replace: (url) => { guest.left = url; } }, setTimeout });
    const settle = async () => {
        for (let i = 0; i < 100 && /\.\.\.$/.test(element('#status').textContent); i += 1) { await new Promise((resolve) => { setTimeout(resolve, 20); }); }
        return element('#status').textContent;
    };
    await settle();
    return Object.assign(guest, {
        ask, element, settle, status: () => element('#status').textContent,
        useName: (name) => { mode = 'custom'; element('#name').value = name; },
        request: async () => { await element('#request').onclick(); return settle(); },
        confirm: async (code) => { element('#code').value = code; await element('#confirm').onclick(); return settle(); },
        /** Whether the code is what the page asks for now. */
        asksForCode: () => element('#code').style.display === 'block',
    });
}

async function withShare(body) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-invitation-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: root, extensionContext: fakeExtensionContext({ root }) });
            await server.start();
            const authority = server.getRemoteSessionAuthority();
            const invitation = server.createInvitation();
            const codeOf = () => authority.listPendingPairingRequests().at(-1)?.code;
            try {
                await body({ open: (address, kept) => openInvitation(port, invitation, address, kept), authority, codeOf, invitation });
            } finally {
                await server.stop();
            }
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

test('a good invitation works however many times it is opened', () => withShare(async ({ open, codeOf }) => {
    let page;
    for (let load = 1; load <= 8; load += 1) {
        page = await open();
        assert.equal(page.status(), '', `load ${load}`);
    }
    assert.match(await page.request(), /Enter the code/);
    await page.confirm(codeOf());
    assert.match(page.left, /\/api\/remote\/browser\?token=/);
}));

test('ten people of one address may ask at once, and one more is told the truth', () => withShare(async ({ open, authority }) => {
    const pages = [];
    for (let person = 0; person < 11; person += 1) { pages.push(await open()); }
    for (const page of pages.slice(0, 10)) { assert.match(await page.request(), /Enter the code/); }
    assert.equal(authority.getPendingRequestCount(), 10);
    assert.match(await pages[10].request(), /Too many people/);
    assert.equal(pages[10].asksForCode(), false);
    assert.match(await (await open('203.0.113.8')).request(), /Enter the code/, 'another address is not affected');
}));

test('an identity that ran out while the page was open is asked for again', (t) => withShare(async ({ open, codeOf }) => {
    const page = await open();
    const { now } = Date;
    t.mock.method(Date, 'now', () => now() + 6 * 60 * 1000);
    assert.match(await page.request(), /Enter the code/);
    await page.confirm(codeOf());
    assert.ok(page.left);
}));

test('each failure says what happened, and the page goes on', (t) => withShare(async ({ open, codeOf }) => {
    const page = await open();
    page.useName('A');
    assert.match(await page.request(), /between 2 and 32/);
    page.useName('Ana');
    page.offline = true;
    assert.match(await page.request(), /did not answer/);
    page.offline = false;
    assert.match(await page.request(), /Enter the code/);
    page.offline = true;
    assert.match(await page.confirm(codeOf()), /did not answer/);
    page.offline = false;
    assert.equal(page.asksForCode(), true, 'the code is still good');
    page.tunnelDown = true;
    assert.match(await page.confirm(codeOf()), /did not answer/);
    assert.equal(page.element('#code').value, codeOf(), 'nor is it called wrong when Cloudflare answers for the tunnel');
    page.tunnelDown = false;

    // A phone that changed from Wi-Fi to its own network.
    page.address = '198.51.100.4';
    assert.match(await page.confirm(codeOf()), /network changed/);
    assert.equal(page.asksForCode(), false, 'back to asking');
    assert.match(await page.request(), /Enter the code/);

    // The host took too long.
    const { now } = Date;
    t.mock.method(Date, 'now', () => now() + 6 * 60 * 1000);
    assert.match(await page.confirm('000000'), /ran out/);
    assert.equal(page.asksForCode(), false);
    assert.match(await page.request(), /Enter the code/);
    await page.confirm(codeOf());
    assert.ok(page.left);
}));

test('#1384 a page that loads again while its owner looks for the code still waits for it', () => withShare(async ({ open, codeOf, authority }) => {
    const kept = new Map();
    await (await open(undefined, kept)).request();
    let page = await open(undefined, kept);
    assert.equal(page.asksForCode(), true);
    // It ran out, or the name was wrong.
    await page.element('#again').onclick();
    assert.equal(page.asksForCode(), false);
    assert.equal(kept.size, 0);
    authority.pairingRequests.clear();
    page.useName('Ana');
    await page.request();
    page = await open(undefined, kept);
    assert.match(page.status(), /Enter the code/);
    await page.confirm(codeOf());
    assert.ok(page.left);
    assert.equal(authority.getPendingRequestCount(), 0, 'nobody else is waiting for the host');
    assert.equal((await open(undefined, kept)).asksForCode(), false, 'a request that was used is forgotten');
}));

test('#1383 who opens the scene without the invitation, or after their session, reads how to enter', () => withShare(async ({ open, codeOf, authority }) => {
    const page = await open();
    const browser = { accept: 'text/html,*/*' };
    const refused = await page.ask('/', { headers: browser });
    assert.equal(refused.status, 404);
    assert.match(refused.text, /<h1>Enter with the invitation link/);
    assert.match((await page.ask('/')).text, /"Resource not found"/, 'a program reads JSON');

    await page.request();
    await page.confirm(codeOf());
    const { pathname, search } = new URL(page.left);
    const { cookie, location } = await page.ask(pathname + search, { headers: browser });
    assert.equal(location, '/');
    const again = await page.ask(pathname + search, { headers: { ...browser, cookie } });
    assert.deepEqual([again.status, again.location], [303, '/'], 'the entry address opened twice leads to the scene');
    assert.match((await page.ask(pathname + search, { headers: browser })).text, /<h1>Enter with/, 'and lets nobody else in');
    authority.sessions.clear();
    assert.match((await page.ask('/', { headers: { ...browser, cookie } })).text, /<h1>Enter with/);
}));
