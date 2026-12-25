'use strict';

/**
 * #1177: what one person does on the table reaches everyone in the room, and
 * what they only look at does not. The real room server and the real browser
 * client (one per page), joined by real sockets; the analyses are stand-ins.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const WebSocket = require('ws');

const projectRoot = path.resolve(__dirname, '..', '..');
const { requireAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');
const { CollaborationRoomServer } = require(path.join(projectRoot, 'out', 'core', 'server', 'collaboration', 'collaborationRoomServer.js'));
const { GuestView } = require(path.join(projectRoot, 'out', 'core', 'server', 'remote', 'guestView.js'));
const collaborationRuntime = requireAssembledRuntime('collaboration', 'codexrCollaborationRuntime.js');

const FACET = 'test:pins';

async function until(check, what) {
    for (let i = 0; i < 300; i += 1) {
        const value = check();
        if (value) { return value; }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${what}`);
}

/** Long enough for a message to go around the room, to assert that nothing did. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

async function room(t, options = {}) {
    const server = http.createServer((_request, response) => { response.writeHead(404); response.end(); });
    let collaboration = new CollaborationRoomServer(server, undefined, options);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const host = `127.0.0.1:${server.address().port}`;
    const clients = [];
    t.after(async () => {
        clients.forEach((client) => client.destroy());
        collaboration.dispose();
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    });
    return {
        /** The analysis server broke and started again: it remembers nothing. */
        restart() {
            server.removeAllListeners('upgrade');
            clients.forEach((client) => { client.cut(); client.restore(); });
            collaboration.dispose();
            collaboration = new CollaborationRoomServer(server, undefined, options);
        },
        url: `ws://${host}/codexr-room`,
        /** A page of the scene, with its own client. `document`: for the charts it shows. */
        async page(document) {
            const link = { down: false, socket: null };
            class PageSocket extends WebSocket {
                constructor(url) {
                    super(link.down ? 'ws://127.0.0.1:9/' : url);
                    link.socket = this;
                }
            }
            const client = collaborationRuntime.createClient({
                document: { readyState: 'complete', addEventListener() {}, querySelector: () => null, getElementById: () => null, dispatchEvent: () => true, ...document },
                location: { protocol: 'http:', host, pathname: '/', search: '' },
                WebSocket: PageSocket,
                CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
                addEventListener() {},
                setTimeout, clearTimeout, setInterval, clearInterval,
                console: { log() {}, warn() {}, error() {} },
            });
            clients.push(client);
            client.connect({ presenceEnabled: false, cursorPresenceEnabled: false, reconnectDelayMs: 40 });
            await until(() => client.getState().peerId, 'the page to join');
            client.cut = () => { link.down = true; link.socket.terminate(); };
            client.restore = () => { link.down = false; };
            return client;
        },
    };
}

/** An analysis with pinned cards: `click` is a person, `show` is what stands on the table. */
function pinnedCards(client, { context = 'folder@1', ready = true, maxItems } = {}) {
    const table = { cards: new Set(), context, ready, applied: 0 };
    table.shared = client.createSharedInteraction({
        facet: FACET,
        context: () => table.context,
        items: () => Object.fromEntries([...table.cards].map((card) => [card, 1])),
        maxItems,
        apply(state) {
            if (!table.ready) { return false; }
            table.applied += 1;
            table.cards = new Set(Object.keys(state.items));
            return true;
        },
    });
    table.click = (card) => {
        const open = !table.cards.has(card);
        table.cards[open ? 'add' : 'delete'](card);
        return table.shared.shareItem(card, open ? 1 : null);
    };
    table.shows = (...cards) => [...table.cards].sort().join() === cards.sort().join();
    return table;
}

test('a card one person opens is open for everyone, and any of them can close it', async (t) => {
    const { page } = await room(t);
    const [ana, ben, eva] = [pinnedCards(await page()), pinnedCards(await page()), pinnedCards(await page())];
    ana.click('a.ts');
    await until(() => ben.shows('a.ts') && eva.shows('a.ts'), 'the card on the other pages');
    ben.click('b.ts');
    await until(() => [ana, ben, eva].every((table) => table.shows('a.ts', 'b.ts')), 'both cards everywhere');
    eva.click('a.ts');
    await until(() => [ana, ben, eva].every((table) => table.shows('b.ts')), 'the card closed everywhere');
});

test('what is applied from the room is never sent again', async (t) => {
    const { page, url } = await room(t);
    const first = await page();
    const witness = await socket(t, url, first.getState().roomId);
    const ana = pinnedCards(first);
    const ben = pinnedCards(await page());
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the card');
    await settle();
    assert.equal(witness.states().length, 1, 'one action, one message');
});

test('two people acting at the same moment end up with the same table', async (t) => {
    const { page } = await room(t);
    const tables = [pinnedCards(await page()), pinnedCards(await page())];
    for (let i = 0; i < 6; i += 1) {
        tables[0].click(`a${i}`);
        tables[1].click(`b${i}`);
        if (i % 2) { tables[0].click(`a${i - 1}`); }
    }
    await settle();
    await until(() => tables[0].shows(...tables[1].cards), 'the same cards on both');
    assert.deepEqual([...tables[0].cards].sort(), ['a1', 'a3', 'a5', 'b0', 'b1', 'b2', 'b3', 'b4', 'b5']);
});

test('a person who joins later sees the cards, even when their scene is ready after the room', async (t) => {
    const { page } = await room(t);
    const ana = pinnedCards(await page());
    ana.click('a.ts');
    const late = pinnedCards(await page(), { ready: false });
    await settle();
    assert.equal(late.cards.size, 0);
    late.ready = true;
    late.shared.retry();
    await until(() => late.shows('a.ts'), 'the card on the late page');
});

test('a card of another table is ignored, and the first card of a new one starts its list again', async (t) => {
    const { page } = await room(t);
    const ana = pinnedCards(await page());
    const ben = pinnedCards(await page());
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the card');
    ana.context = ben.context = 'folder@2';
    ana.cards.clear(); ben.cards.clear();
    ana.click('z.ts');
    await until(() => ben.shows('z.ts'), 'only the new table\'s card');
    ana.context = null;
    ana.cards.clear();
    assert.equal(ana.click('private.ts'), false, 'nothing leaves a page that shows something of its own');
    await settle();
    assert.ok(ben.shows('z.ts'));
});

test('the first thing two people do at the same moment is kept, for both', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [pinnedCards(await page()), pinnedCards(await page())];
    ana.click('a.ts');
    ben.click('b.ts');
    await until(() => ana.shows('a.ts', 'b.ts') && ben.shows('a.ts', 'b.ts'), 'both cards on both pages');
});

test('several cards at once travel as one change, and the room keeps only what the scene can show', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [pinnedCards(await page(), { maxItems: 2 }), pinnedCards(await page(), { maxItems: 2 })];
    ana.click('a.ts');
    ana.click('b.ts');
    ben.click('c.ts');
    await until(() => ana.cards.size === 2 && ben.shows(...ana.cards), 'two cards on both');
    assert.ok(ana.cards.has('c.ts') || ana.cards.has('b.ts'));
    const before = Object.fromEntries([...ana.cards].map((card) => [card, 1]));
    ana.cards = new Set(['z.ts']);
    assert.equal(ana.shared.shareItemsSince(before), true);
    await until(() => ben.shows('z.ts'), 'the cards replaced');
    assert.equal(ana.shared.shareItemsSince({ 'z.ts': 1 }), false, 'nothing changed, nothing sent');
});

test('what a person did while the connection was down counts when it comes back', async (t) => {
    const { page } = await room(t);
    const link = await page();
    const [ana, ben] = [pinnedCards(link), pinnedCards(await page())];
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the first card');
    link.cut();
    await settle();
    assert.equal(ana.click('b.ts'), false, 'the page knows it was not sent');
    link.restore();
    await until(() => ben.shows('a.ts', 'b.ts'), 'the card opened offline');
    assert.ok(ana.shows('a.ts', 'b.ts'));
});

test('the same on a table that is not the first one: the page knows which table it is before the cards arrive', async (t) => {
    const { page } = await room(t, {
        handleApplicationMessage(context, message) {
            context.upsertSharedEntity({ entityKind: 'analysis-view', entityId: 'main', viewRevision: message.payload.revision });
            return true;
        },
    });
    const link = await page();
    const other = await page();
    const tables = [link, other].map((client) => {
        const table = pinnedCards(client);
        Object.defineProperty(table, 'context', { get: () => `folder@${client.tableEpoch()}` });
        return table;
    });
    tables[0].click('a.ts');
    link.sendMessage('change-analysis', { revision: 7 });
    await until(() => link.tableEpoch() === 7 && other.tableEpoch() === 7, 'the new table');
    tables.forEach((table) => table.cards.clear());
    link.cut();
    await settle();
    tables[0].click('b.ts');
    link.restore();
    await until(() => tables[1].shows('b.ts'), 'the card opened offline');
});

test('what was done offline and what the others did meanwhile are both kept', async (t) => {
    const { page } = await room(t);
    const link = await page();
    const [ana, ben] = [pinnedCards(link), pinnedCards(await page())];
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the first card');
    link.cut();
    await settle();
    ana.click('b.ts');
    ben.click('c.ts');
    await settle();
    link.restore();
    await until(() => [ana, ben].every((page) => page.shows('a.ts', 'b.ts', 'c.ts')), 'the cards of both on both pages');
});

test('a card opened offline does not stay when the room left that table and came back to it', async (t) => {
    const { page } = await room(t);
    const link = await page();
    const [ana, ben] = [pinnedCards(link), pinnedCards(await page())];
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the first card');
    link.cut();
    await settle();
    ana.click('b.ts');
    const here = ben.context;
    ben.context = 'another folder';
    ben.cards.clear();
    ben.click('z.ts');
    await settle();
    ben.context = here;
    ben.cards.clear();
    link.restore();
    await until(() => ana.shows(), 'no card, as on the other page');
    assert.ok(ben.shows());
});

test('cards of a table the room left are closed, even if it is back at the same place', async (t) => {
    const { page } = await room(t);
    const link = await page();
    const ana = pinnedCards(link);
    const ben = pinnedCards(await page());
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the first card');
    link.cut();
    await settle();
    ana.click('b.ts');
    ana.context = 'folder@3';
    link.restore();
    await until(() => ana.shows(), 'no card, as for who joins now');
    // Without anything of its own to send, too.
    ben.context = 'folder@3';
    await until(() => ben.shows(), 'no card on the other page either');
});

test('a field picked offline on an analysis that is off the table is sent when it is back on it', async (t) => {
    const { page } = await room(t);
    const link = await page();
    const [ana, ben] = [pinnedCards(link), pinnedCards(await page())];
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the first card');
    const here = ana.context;
    link.cut();
    await settle();
    ana.click('b.ts');
    ana.context = null;
    ben.click('c.ts');
    link.restore();
    await settle();
    ana.context = here;
    await until(() => [ana, ben].every((one) => one.shows('a.ts', 'b.ts', 'c.ts')), 'the change of both');
});

test('a server that starts again gets the table back from the pages', async (t) => {
    const place = await room(t);
    const [ana, ben] = [pinnedCards(await place.page()), pinnedCards(await place.page())];
    ana.click('a.ts');
    await until(() => ben.shows('a.ts'), 'the card');
    place.restart();
    const late = pinnedCards(await place.page());
    await until(() => late.shows('a.ts'), 'the card for whoever joins after the restart');
    assert.ok(ana.shows('a.ts') && ben.shows('a.ts'));
});

test('a refused request reaches the panel that made it, and no other', async (t) => {
    const { page } = await room(t, {
        handleApplicationMessage(context, message) {
            context.send({ type: 'error', payload: { code: 'forbidden', message: 'Only the host can do this.', messageType: message.type } });
            return true;
        },
    });
    const client = await page();
    const refusals = { movie: [], comparison: [] };
    client.onRefused(['movie-cancel', 'movie-clear'], (reason) => refusals.movie.push(reason));
    client.onRefused(['comparison-cancel'], (reason) => refusals.comparison.push(reason));
    client.sendMessage('movie-cancel', {});
    await until(() => refusals.movie.length, 'the refusal');
    assert.deepEqual(refusals, { movie: ['Only the host can do this.'], comparison: [] });
});

/** A screen of the scene as its runtime publishes it: the whole state, every time. */
function screen(client, id = 'screen-1') {
    const shown = { entityKind: 'screen', entityId: id };
    client.registerEntityRuntime({ entityKind: 'screen', entityId: id, applySharedState: (entity) => { Object.assign(shown, entity); } });
    return { shown, set: (change) => client.sendEntityState(Object.assign(shown, change)) };
}

test('two people changing two things of a screen at once keep both, on every page', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [screen(await page()), screen(await page())];
    ana.set({ width: 2, lookAt: false, transform: { position: { x: 0, y: 1, z: 0 } } });
    await until(() => ben.shown.width === 2, 'the screen');
    ana.set({ width: 3 });
    ben.set({ lookAt: true });
    await until(() => [ana, ben].every(({ shown }) => shown.width === 3 && shown.lookAt === true), 'both changes on both pages');
});

test('a change made before an earlier one came back reaches its writer again, after it', async (t) => {
    const { url } = await room(t);
    const [ana, ben] = [await socket(t, url), await socket(t, url)];
    const write = ({ send }, width, seenRevision) => send({ entityKind: 'screen', entityId: 'screen-1', width }, 'entity-updated', { seenRevision });
    const widths = ({ messages }) => messages.filter((message) => message.type === 'entity-updated').map((message) => message.payload.width);
    write(ben, 1);
    await until(() => widths(ana).length === 1, 'the screen of the other person');
    const seen = ana.messages.at(-1).revision;
    write(ana, 2, seen - 1); // It crossed with the other person's.
    write(ana, 3, seen); // And this one with the first coming back.
    await until(() => widths(ben).includes(3), 'the last one');
    await settle();
    assert.equal(widths(ana).at(-1), 3, 'the page that wrote it does not stay at the one before');
});

test('a screen that followed a person stays where it was when they leave', async (t) => {
    const { page } = await room(t);
    const leaving = await page();
    const [ana, ben] = [screen(leaving), screen(await page())];
    ana.set({ width: 2, follow: true, followPeerId: leaving.getPeerId() });
    await until(() => ben.shown.follow === true, 'the screen following');
    leaving.destroy();
    await until(() => ben.shown.follow === false && !ben.shown.followPeerId, 'the follow released');
    assert.equal(ben.shown.width, 2);
});

/** A replay: `read` says where it is, `apply` moves it. */
function replay(client, at = {}) {
    const film = { state: { playing: false, index: 0, ...at } };
    film.shared = client.createSharedPlayback({
        facet: 'test:playback', context: () => 'film', everyMs: 40, silenceMs: 200,
        mayLead: () => !film.hidden,
        read: () => ({ ...film.state }),
        apply(state) { film.state = { ...state.value }; return true; },
        strayed: (room) => !room.value.playing && !film.state.playing && room.value.index !== film.state.index,
    });
    film.person = (state) => { Object.assign(film.state, state); return film.shared.acted(); };
    return film;
}

test('the replay follows whoever touched it last, and its ticks correct the others', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [replay(await page()), replay(await page())];
    ana.person({ playing: true, index: 3 });
    await until(() => ben.state.playing && ben.state.index === 3, 'the play');
    assert.equal(ana.shared.leads(), true);
    ana.state.index = 9;
    await until(() => ben.state.index === 9, 'the tick');
    ben.person({ playing: false, index: 5 });
    await until(() => !ana.state.playing && ana.state.index === 5, 'the pause of the other person');
    assert.equal(ana.shared.leads(), false);
    assert.equal(ben.shared.leads(), true);
});

test('a page that stands still (its tab is hidden, it is being filmed) gives up the lead', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [replay(await page()), replay(await page())];
    ana.person({ playing: true, index: 3 });
    await until(() => ben.state.playing && ben.state.index === 3, 'the play');
    ana.hidden = true;
    await settle();
    ben.state.index = 8;
    await settle();
    assert.equal(ben.state.index, 8, 'the hidden page does not pull the room back');
    await until(() => ben.shared.leads(), 'the other page to lead');
    ben.state.index = 9;
    await until(() => ana.state.index === 9, 'the hidden page to follow');
    assert.equal(ana.shared.leads(), false);
});

test('a replay that ends while its leader is hidden stays ended when the leader comes back', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [replay(await page()), replay(await page())];
    ana.person({ playing: true, index: 3 });
    await until(() => ben.state.playing, 'the play');
    ana.hidden = true;
    await settle();
    Object.assign(ben.state, { playing: false, index: 13 });
    await until(() => !ana.state.playing && ana.state.index === 13, 'the end, told by a page that did not lead');
    ana.hidden = false;
    await settle();
    assert.deepEqual([ben.state.playing, ben.state.index], [false, 13]);
});

test('paused, where it really stopped is told once it is there, also to who joins later', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [replay(await page()), replay(await page())];
    ana.person({ playing: false, index: 3, settled: false });
    await until(() => ben.state.index === 3, 'the step');
    ana.state.index = 4; // Another person's step reached this page last.
    await settle();
    assert.equal(ben.state.index, 3, 'not while it is on its way');
    ana.state.settled = true;
    await until(() => ben.state.index === 4, 'where it stopped');
    const eva = replay(await page());
    await until(() => eva.state.index === 4, 'the same for a late page');
});

test('a page whose scene was drawn again on its own goes back to what the room shows', async (t) => {
    const { page } = await room(t);
    const [ana, ben] = [replay(await page()), replay(await page())];
    ana.person({ playing: false, index: 3 });
    await until(() => ben.state.index === 3, 'the step');
    await settle();
    ben.state.index = 8;
    await until(() => ben.state.index === 3, 'the step of the room');
    assert.equal(ana.state.index, 3);
});

test('when the page that leads is closed, another one leads', async (t) => {
    const { page } = await room(t);
    const leader = await page();
    const ana = replay(leader);
    const ben = replay(await page());
    ana.person({ playing: true, index: 1 });
    await until(() => ben.state.playing, 'the play');
    ana.shared.dispose();
    await until(() => ben.shared.leads(), 'the other page to lead');
    ben.state.index = 7;
    const eva = replay(await page());
    await until(() => eva.state.index === 7, 'a late page at the right step');
});

/** Repeatable choices, so a failure can be run again: `random(n)` gives 0..n-1. */
const randomFrom = (seed) => { let at = seed; return (n) => { at = (at * 48271) % 2147483647; return at % n; }; };

for (const seed of [11, 202, 3003, 40004]) {
    test(`four people doing everything at once, one of them with a bad connection, end up with the same table (${seed})`, async (t) => {
        const random = randomFrom(seed);
        const { page } = await room(t);
        const pages = await Promise.all([page(), page(), page(), page()]);
        const people = pages.map((client) => ({ cards: pinnedCards(client, { maxItems: 3 }), film: replay(client) }));
        for (let step = 0; step < 160; step += 1) {
            const { cards, film } = people[random(4)];
            const act = [
                () => cards.click('f' + random(6)),
                () => film.person({ index: random(100) }),
                () => film.person({ playing: !film.state.playing }),
                () => new Promise((resolve) => setTimeout(resolve, random(12))),
            ][random(4)];
            await act();
            if (step % 50 === 20) { pages[3].cut(); }
            if (step % 50 === 35) { pages[3].restore(); }
        }
        // Whoever was offline is back first: what they did there reaches the room before the last pause.
        await until(() => pages[3].sendMessage('presence-update', {}), 'everybody online');
        await settle();
        people[0].film.person({ playing: false, index: 77 });
        const late = await page();
        people.push({ cards: pinnedCards(late, { maxItems: 3 }), film: replay(late) });
        const tables = () => people.map(({ cards, film }) => JSON.stringify([[...cards.cards].sort(), film.state]));
        await until(() => new Set(tables()).size === 1, 'the same table on every page: ' + tables().join(' ')).catch(() => assert.fail(tables().join('\n')));
        await settle();
        assert.equal(new Set(tables()).size, 1, tables().join('\n'));
        assert.deepEqual(people[4].film.state, { playing: false, index: 77 });
    });
}

for (const seed of [5, 66, 777, 8888]) {
    test(`four people turning and resizing one object at once see it the same at the end (${seed})`, async (t) => {
        const random = randomFrom(seed);
        const { page } = await room(t);
        const people = (await Promise.all([page(), page(), page(), page()])).map((client) => screen(client));
        for (let step = 0; step < 160; step += 1) {
            const { shown, set } = people[random(4)];
            await [
                () => set({ width: (shown.width || 0) + 1 }),
                () => set({ follow: !shown.follow }),
                () => new Promise((resolve) => setTimeout(resolve, random(6))),
            ][random(3)]();
        }
        const views = () => people.map(({ shown }) => JSON.stringify([shown.width, shown.follow]));
        await settle();
        await until(() => new Set(views()).size === 1, 'the same object').catch(() => assert.fail(views().join('\n')));
    });
}

/** Babia charts on a page, as the scene has them. */
function charts(legendScale, root = 'boat:home/ana/shop', object3D = { visible: true }) {
    const listeners = [];
    // The ids as Babia writes them; a guest of the tunnel has the folders above the project rewritten.
    const byPath = new Map(['', '/src', '/src/a.ts', '/src/b.ts'].map((below) => [below.slice(1), { id: root + below, alreadyActive: false }]));
    const boxes = new Map([...byPath.values()].map((box) => [box.id, box]));
    const boats = {
        data: { legend_scale: legendScale }, boxes,
        interactions: { togglePin(box) { box.alreadyActive = !box.alreadyActive; }, drop(box) { box.alreadyActive = false; } },
    };
    return {
        open: (file) => byPath.get(file).alreadyActive,
        /** Drawn from nothing, as after a refresh. */
        redraw() { byPath.forEach((box) => { box.alreadyActive = false; }); },
        click(file) { boats.interactions.togglePin(byPath.get(file)); listeners.forEach((listener) => listener({ target: byPath.get(file) })); },
        document: {
            querySelectorAll: () => [{ id: 'chart', object3D, components: { 'babia-boats': boats } }],
            addEventListener(type, listener) { if (type === 'click') { listeners.push(listener); } },
        },
    };
}

test('the legends BabiaXR pins on a click are open on every chart; where Code-XR mutes them, or on the hidden chart of another analysis, none travels', async (t) => {
    const { page, url } = await room(t);
    const [ana, ben, muted, hidden] = [charts(1), charts(1, 'boat:-/-/shop'), charts(0), charts(1, undefined, { visible: true, parent: { visible: false } })];
    let first = null;
    for (const chart of [ana, ben, muted, hidden]) { const client = await page(chart.document); first ||= client; }
    const witness = await socket(t, url, first.getState().roomId);
    ana.click('src/a.ts');
    await until(() => ben.open('src/a.ts'), 'the legend on the other chart');
    assert.deepEqual(Object.keys(witness.states()[0].items), ['chart|/src/a.ts'], 'no folder above the project travels');
    ben.redraw();
    await until(() => ben.open('src/a.ts'), 'the legend back on a chart drawn again');
    ben.click('src/a.ts');
    await until(() => !ana.open('src/a.ts'), 'the legend closed');
    muted.click('src/b.ts');
    hidden.click('src/b.ts');
    await settle();
    assert.equal(ana.open('src/b.ts'), false);
    assert.equal(muted.open('src/a.ts') || hidden.open('src/a.ts'), false);
});

/** A bare socket in the room, to send what no runtime would. */
async function socket(t, url, roomId = 'main') {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    t.after(() => ws.terminate());
    ws.send(JSON.stringify({ type: 'room-join', roomId }));
    await until(() => messages.some((message) => message.type === 'room-snapshot'), 'the room');
    return {
        messages,
        send: (payload, type = 'shared-interaction', more = {}) => ws.send(JSON.stringify({ type, roomId, payload, ...more })),
        states: () => messages.filter((message) => message.type === 'entity-updated' && message.payload.entityKind === 'interaction').map((message) => message.payload),
        errors: () => messages.filter((message) => message.type === 'error'),
    };
}

test('the server obeys a tick only when nobody acted since, and holds every facet to its limits', async (t) => {
    const { url } = await room(t);
    const peer = await socket(t, url);
    const base = { facet: 'test:playback', context: 'film', source: 'page-1' };
    peer.send({ ...base, value: { index: 1 } });
    const [first] = await until(() => peer.states().length === 1 && peer.states(), 'the first state');
    assert.equal(first.version, 1);
    assert.ok(first.byPeerId);
    peer.send({ ...base, value: { index: 2 }, tick: true, version: 1 });
    peer.send({ ...base, value: { index: 9 } });
    peer.send({ ...base, value: { index: 3 }, tick: true, version: 1 });
    peer.send({ ...base, context: 'another film', value: { index: 4 }, tick: true, version: 2 });
    await settle();
    assert.deepEqual(peer.states().map((state) => [state.value.index, state.version, state.tick]), [[1, 1, false], [2, 1, true], [9, 2, false]]);

    peer.send({ facet: 'Not A Facet', context: 'x', value: 1 });
    peer.send({ ...base, value: 'x'.repeat(20 * 1024) });
    await until(() => peer.errors().length === 2, 'the refusals');
    const entries = (length, name) => Object.fromEntries(Array.from({ length }, (_, i) => [name(i), 1]));
    const cards = async (items) => { const before = peer.states().length; peer.send({ facet: 'test:cards', context: 'x', items }); await until(() => peer.states().length > before, 'the cards'); return Object.keys(peer.states().at(-1).items); };
    const many = await cards(entries(70, (i) => `k${i}`));
    assert.deepEqual([many.length, many[0], many.at(-1)], [64, 'k6', 'k69'], 'past the limit the oldest go: refused, the newest would stay on one page only');
    const long = await cards(entries(50, (i) => `${i}/${'folder/'.repeat(60)}`));
    assert.ok(long.length < 50 && long.at(-1).startsWith('49/'), 'the same by size');
    const sent = peer.states().length;
    for (let i = 0; i < 40; i += 1) { peer.send({ facet: `test:f${i}`, context: 'x', value: i }); }
    await until(() => peer.errors().length === 12, 'the facets past the limit');
    assert.equal(peer.states().length, sent + 30);
});

test('nobody can write the shared state behind the server\'s back', async (t) => {
    const { url } = await room(t);
    const peer = await socket(t, url);
    peer.send({ entityKind: 'interaction', entityId: 'test:pins', context: 'x', version: 99, items: { fake: 1 } }, 'entity-updated');
    await settle();
    assert.equal(peer.states().length, 0);
});

test('a card travels to a guest of the tunnel without the folders above the project', () => {
    const view = new GuestView(() => '/home/ana/work/shop');
    const sent = view.message({ type: 'entity-updated', payload: { entityKind: 'interaction', items: { 'file:/home/ana/work/shop/a.ts:': { path: '/home/ana/work/shop/a.ts' } } } });
    assert.doesNotMatch(sent, /ana|work/);
    assert.match(view.received(sent), /\/home\/ana\/work\/shop\/a\.ts/);
});
