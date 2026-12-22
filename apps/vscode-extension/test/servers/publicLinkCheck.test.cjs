'use strict';

/** #1174: a Quick Tunnel link is given once its name exists, and nobody looks it up before. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { checkPublicLink, linkAdvice } = require(path.resolve(__dirname, '..', '..', 'out', 'core', 'remote-access', 'publicLinkCheck.js'));

const LINK = 'https://some-words.trycloudflare.com';

/** A clock that only moves by sleeping. `listed` and `opens` are the answers, in order; the last one stays. */
function world({ listed = [true], opens = ['ok'] } = {}) {
    let now = 0;
    const log = [];
    const next = (list) => (list.length > 1 ? list.shift() : list[0]);
    return {
        log,
        probes: {
            listed: async (host) => { assert.equal(host, 'some-words.trycloudflare.com'); log.push('listed'); return next(listed); },
            open: async (url) => { log.push(`open ${url} at ${now}`); return next(opens); },
            sleep: async (ms) => { now += ms; },
            now: () => now,
        },
    };
}

test('the link is opened only after every name server has it', async () => {
    const { log, probes } = world({ listed: [false, false, true] });
    assert.equal(await checkPublicLink(LINK, () => true, probes), 'ok');
    assert.deepEqual(log, ['listed', 'listed', 'listed', `open ${LINK}/join at 7000`]);
});

test('a name that never appears is not looked up here, so this computer does not remember that it is missing', async () => {
    const { log, probes } = world({ listed: [false] });
    assert.equal(await checkPublicLink(LINK, () => true, probes), 'unlisted');
    assert.equal(log.some((line) => line.startsWith('open')), false);
});

test('where the name servers cannot be asked, a wait comes first', async () => {
    const { log, probes } = world({ listed: [null] });
    assert.equal(await checkPublicLink(LINK, () => true, probes), 'ok');
    assert.deepEqual(log, ['listed', `open ${LINK}/join at 25000`]);
});

test('a tunnel that is still starting is tried again; a name this computer does not find is not', async () => {
    const starting = world({ opens: ['unreachable', 'unreachable', 'ok'] });
    assert.equal(await checkPublicLink(LINK, () => true, starting.probes), 'ok');
    const blocked = world({ opens: ['unreachable'] });
    assert.equal(await checkPublicLink(LINK, () => true, blocked.probes), 'unreachable');
    const unknown = world({ opens: ['no-dns'] });
    assert.equal(await checkPublicLink(LINK, () => true, unknown.probes), 'no-dns');
    assert.equal(unknown.log.filter((line) => line.startsWith('open')).length, 1);
});

test('the wait ends with the tunnel', async () => {
    const { probes } = world({ listed: [false] });
    assert.equal(await checkPublicLink(LINK, () => false, probes), 'unlisted');
});

test('the person is told what to do about each failure, and nothing when it works', () => {
    assert.equal(linkAdvice('ok'), null);
    assert.match(linkAdvice('unlisted'), /do not send it.+keeps checking/);
    assert.match(linkAdvice('no-dns'), /phone on mobile data/);
    assert.match(linkAdvice('unreachable'), /port 7844/);
});
