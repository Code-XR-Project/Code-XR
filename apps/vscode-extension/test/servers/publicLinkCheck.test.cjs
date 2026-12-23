'use strict';

/** #1174, #1179: a Quick Tunnel link is followed from the moment it is given, and nobody looks its name up before it exists. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { watchPublicLink, linkAdvice } = require(path.resolve(__dirname, '..', '..', 'out', 'core', 'remote-access', 'publicLinkCheck.js'));

const LINK = 'https://some-words.trycloudflare.com';

/** Watches for `until` ms of a clock that only moves by sleeping. `listed` and `opens` answer by the time. */
async function watch({ listed = () => true, opens = () => 'ok', until = 10_000 }) {
    let now = 0;
    const opened = [];
    const told = [];
    await watchPublicLink(LINK, () => now <= until, (news) => told.push(news), {
        listed: async (host) => { assert.equal(host, 'some-words.trycloudflare.com'); return listed(now); },
        open: async (url) => { assert.equal(url, `${LINK}/join`); opened.push(now); return opens(now); },
        sleep: async (ms) => { now += ms; },
        now: () => now,
    });
    return { opened, told };
}

test('the link is opened only once its name servers have it, and told as soon as it opens', async () => {
    // As measured: 114 s until the name exists, 15 s more of error 530.
    const { opened, told } = await watch({ listed: (now) => now >= 114_000, opens: (now) => (now >= 129_000 ? 'ok' : 'publishing'), until: 140_000 });
    assert.equal(opened[0], 114_000);
    assert.deepEqual(told, [{ advice: null, after: 130, lost: false }]);
});

test('a name that never appears is not looked up here, so this computer does not remember that it is missing', async () => {
    const { opened, told } = await watch({ listed: () => false, until: 30 * 60_000 });
    assert.deepEqual([opened, told], [[], []]);
});

test('where the name servers cannot be asked, a wait comes first', async () => {
    const { opened } = await watch({ listed: () => null, until: 30_000 });
    assert.ok(opened[0] >= 25_000);
});

test('another reason is told when it repeats, once', async () => {
    const blocked = await watch({ opens: () => 'unreachable' });
    assert.deepEqual(blocked.told, [{ advice: linkAdvice('unreachable'), after: 4, lost: false }]);
    const once = await watch({ opens: (now) => (now === 0 ? 'unreachable' : 'ok') });
    assert.deepEqual(once.told.map(({ advice }) => advice), [null]);
});

test('a link that stops working is told once, and again when it is back', async () => {
    const { told } = await watch({
        listed: (now) => now < 60_000 || now > 200_000,
        opens: (now) => (now < 250_000 ? 'ok' : now < 300_000 ? 'unreachable' : 'ok'),
        until: 400_000,
    });
    assert.deepEqual(told.map(({ lost }) => lost), [false, true, false, true, false]);
    assert.match(told[1].advice, /stopped working.+share again/);
});

test('nothing is told after the tunnel ended', async () => {
    let alive = true;
    const told = [];
    await watchPublicLink(LINK, () => alive, (news) => told.push(news), {
        listed: async () => { alive = false; return true; }, open: async () => 'ok', sleep: async () => undefined, now: () => 0,
    });
    assert.deepEqual(told, []);
});

test('the person is told what to do about each failure, and nothing when it works', () => {
    assert.equal(linkAdvice('ok'), null);
    assert.match(linkAdvice('publishing'), /Do not open or send it yet.+tells you when it works/);
    assert.match(linkAdvice('no-dns'), /phone on mobile data/);
    assert.match(linkAdvice('unreachable'), /port 7844/);
});
