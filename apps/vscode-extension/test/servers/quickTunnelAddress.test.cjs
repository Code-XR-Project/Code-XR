'use strict';

/** #1184: the address of a Quick Tunnel is found however cloudflared's output arrives. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { quickTunnelAddress, NoTunnelAddressError } = require(path.resolve(__dirname, '..', '..', 'out', 'core', 'remote-access', 'quickTunnelAddress.js'));

const ADDRESS = 'https://some-words.trycloudflare.com';
const BOX = `INF Requesting new quick Tunnel on trycloudflare.com...\nINF |  ${ADDRESS}  |\n`;
const CONNECTED = 'INF Registered tunnel connection connIndex=0\n';

function cloudflared() {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    return { child, says: (text) => child.stderr.emit('data', Buffer.from(text)) };
}

test('the address is found in one long piece, and in two short ones', async () => {
    const long = cloudflared();
    const found = quickTunnelAddress(long.child);
    // What a busy computer reads at once: more than the part kept for the error follows the address.
    long.says(BOX + 'INF precheck component="UDP Connectivity" status=pass\n'.repeat(100) + CONNECTED);
    assert.equal(await found, ADDRESS);
    const split = cloudflared();
    const joined = quickTunnelAddress(split.child);
    split.says('ERR could not ask https://api.trycloudflare.com\nINF |  https://some-wo');
    split.says('rds.trycloudflare.com  |\n');
    assert.equal(await joined, ADDRESS);
});

async function metrics(t, hostname) {
    const server = http.createServer((request, response) => { response.end(request.url === '/quicktunnel' ? JSON.stringify({ hostname }) : ''); });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    t.after(() => server.close());
    return `INF Starting metrics server on 127.0.0.1:${server.address().port}/metrics\n`;
}

test('an address that was not printed is asked to cloudflared', async (t) => {
    const { child, says } = cloudflared();
    const found = quickTunnelAddress(child);
    says(await metrics(t, 'some-words.trycloudflare.com') + CONNECTED);
    assert.equal(await found, ADDRESS);
});

test('a connected tunnel without an address is given up in seconds, not in thirty', async (t) => {
    const { child, says } = cloudflared();
    const started = Date.now();
    const found = quickTunnelAddress(child);
    says(await metrics(t, '') + CONNECTED);
    await assert.rejects(found, (error) => error instanceof NoTunnelAddressError && /gave no address.+cloudflared said:.+Registered/s.test(error.message));
    assert.ok(Date.now() - started < 10_000);
});

test('cloudflared ending first says what it reported', async () => {
    const { child, says } = cloudflared();
    const found = quickTunnelAddress(child);
    says('ERR 429 Too Many Requests\n');
    child.emit('exit', 1);
    await assert.rejects(found, /exited before publishing the link.+429/s);
});
