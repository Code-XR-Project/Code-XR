// The video call with the AI (#1165): what the face shows for each state of the
// voice and the chat. The picture itself is checked in Chromium by
// test/runners/run-agent-call-harness.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(projectRoot, ...parts), 'utf8');

function load(globals = {}) {
    const sandbox = { ...globals };
    vm.runInNewContext(read('templates', 'components', 'codexr', 'agent-call', 'codexrAgentCallRuntime.js'), sandbox);
    return sandbox.CodeXRAgentCallRuntime;
}

test('without a document it mounts nothing', () => {
    assert.equal(load().getState().mounted, false);
    assert.equal(load().mount(), false);
});

test('the voice decides the phase; a live chat in the middle of a turn works', () => {
    const { phaseOf } = load().__testing;
    for (const phase of ['speaking', 'listening', 'thinking']) {
        assert.equal(phaseOf({ phase }, { working: true }), phase);
    }
    assert.equal(phaseOf({ phase: 'idle' }, { working: true }), 'working');
    assert.equal(phaseOf({ phase: 'idle' }, { working: false }), 'idle');
    assert.equal(phaseOf({ phase: 'nonsense' }, null), 'idle');
    assert.equal(phaseOf(null, null), 'idle');
});

test('a voice runtime without getPresence never claims to speak', () => {
    const seen = { listening: false, sending: false, transcribing: false, waitingForReply: true, agent: null };
    const runtime = load({ CodeXRVoiceRuntime: { getState: () => seen } });
    assert.equal(runtime.__testing.readPresence().phase, 'thinking');
    seen.waitingForReply = false;
    assert.equal(runtime.__testing.readPresence().phase, 'idle');
    seen.listening = true;
    assert.equal(runtime.__testing.readPresence().phase, 'listening');
    assert.equal(load().__testing.readPresence().phase, 'idle');
});

test('the caption names the phase, or how to talk, in the language of the voice', () => {
    const { captionOf } = load().__testing;
    const agent = { id: 'a' };
    assert.equal(captionOf('speaking', { lang: 'es', agent }), 'Hablando');
    assert.equal(captionOf('listening', { lang: 'en', agent }), 'Listening');
    assert.equal(captionOf('idle', { lang: 'en', agent }), 'Hold V to talk');
    assert.equal(captionOf('idle', { lang: 'es', agent, immersive: true }), 'Mantén Y, B o el micro para hablar');
    assert.equal(captionOf('idle', { lang: 'en', agent: null }), 'Not connected');
    assert.equal(captionOf('idle', { lang: 'en', agent: null, voiceOff: true }), '', '#1168: turned off by the person, nothing is missing');
    assert.equal(captionOf('idle', { lang: 'en', agent: null, chats: 2 }), 'Choose a chat to talk');
    // #1191: a guest hears it and cannot talk to it; muted, it goes on talking for the others.
    assert.equal(captionOf('idle', { lang: 'en', agent: null, hears: true }), '');
    assert.equal(captionOf('idle', { lang: 'es', agent: null, hears: true, muted: true }), 'Silenciado para ti');
    assert.equal(captionOf('speaking', { lang: 'en', agent, muted: true }), 'Muted for you');
    assert.equal(captionOf('idle', { lang: 'en', agent, muted: true }), 'Hold V to talk');
});

test('an avatar that did not download is asked for again after a while, not never', async () => {
    let asked = 0;
    let at = 1000;
    const runtime = load({
        Date: { now: () => at },
        console: { warn() {} },
        AFRAME: { THREE: { GLTFLoader: class {} } },
        CodeXRAvatarRuntime: { getAssetManager: () => ({ getState: () => ({ available: true }), load: async () => { asked += 1; throw new Error('offline'); } }) },
    });
    const { loadFaces, FACE_RETRY_MS } = runtime.__testing;
    const ask = async () => { loadFaces(1); await new Promise((resolve) => setImmediate(resolve)); };
    await ask();
    await ask();
    assert.equal(asked, 1, 'not at every look');
    assert.equal(runtime.getState().faceFailed, true);
    at += FACE_RETRY_MS;
    await ask();
    assert.equal(asked, 2);
});

function fakeFace() {
    const quaternion = () => { const q = { invert: () => q, copy: () => q, multiply: () => q, setFromEuler: () => q }; return q; };
    return {
        eased: { pitch: 0, yaw: 0, roll: 0, surprised: 0, sway: 0, mouth: 0 }, clock: 0, mouthWidth: 1, wave: null,
        mixer: { update() {} }, euler: { set() {} }, turn: quaternion(), neck: quaternion(), restHead: quaternion(),
        head: { quaternion: quaternion(), parent: { updateWorldMatrix() {}, getWorldQuaternion: (q) => q } },
        mouth: { scale: { set() {} }, userData: { tongue: {} } }, brows: [],
    };
}

test('the mouth moves only while speaking, and a listener comes to rest', () => {
    const { animateFace } = load().__testing;
    const face = fakeFace();
    const run = (phase, level, calm = false) => { let moving; for (let i = 0; i < 90; i++) { moving = animateFace(face, phase, level, 1 / 30, calm); } return moving; };
    run('speaking', 0.8);
    assert.ok(face.eased.mouth > 0.7);
    assert.equal(run('listening', 0.8), false, 'still: nothing left to redraw');
    assert.ok(face.eased.mouth < 0.001, 'shut, whatever the level says');
    assert.equal(run('idle', 0), true, 'breathing');
    assert.equal(run('idle', 0, true), false, 'reduced motion: at rest');
    run('thinking', 0.8);
    assert.ok(face.eased.mouth < 0.001);
});

test('the scene loads it after what it reads', () => {
    const template = read('templates', 'xr', 'file', 'xr-visualization.html');
    const at = template.indexOf('codexrAgentCallRuntime.js');
    for (const earlier of ['codexrAvatarRuntime.js', 'virtualScreenRuntime.js', 'codexrCommonRuntime.js', 'agentFlowRuntime.js', 'codexrVoiceRuntime.js']) {
        assert.ok(template.indexOf(earlier) < at, earlier);
    }
});

test('the panel is split without overlaps, inside the screen, the main agent first', () => {
    const { layoutTiles, MAX_TILES } = load().__testing;
    for (let count = 1; count <= MAX_TILES; count++) {
        const tiles = layoutTiles(count, 4.8, 2.7);
        assert.equal(tiles.length, count);
        tiles.forEach((tile, i) => {
            assert.ok(Math.abs(tile.x) + (tile.width / 2) <= 2.4001 && Math.abs(tile.y) + (tile.height / 2) <= 1.3501, `${count}/${i} inside`);
            tiles.slice(i + 1).forEach((other) => assert.ok(
                Math.abs(tile.x - other.x) >= ((tile.width + other.width) / 2) - 1e-6 || Math.abs(tile.y - other.y) >= ((tile.height + other.height) / 2) - 1e-6, `${count}: no overlap`));
        });
    }
    assert.deepEqual({ ...layoutTiles(1, 4.8, 2.7)[0] }, { x: 0, y: 0, width: 4.8, height: 2.7 });
    const three = layoutTiles(3, 4.8, 2.7);
    assert.equal(three[0].height, 2.7, 'the main agent keeps the whole height');
});

test('a sub-agent that comes back says so for a moment, and one between two steps keeps its tile', () => {
    const { crewNow, crewCaption, crewPhase, FAREWELL_MS } = load().__testing;
    const a = { actor: 1, id: 'a', kind: 'read', file: 'x.ts' };
    const b = { actor: 2, id: 'b', kind: '', file: '' };
    let crew = crewNow([], [a, b], 0);
    assert.deepEqual(Array.from(crew, (member) => crewCaption(member, 'en')), ['Reading x.ts', 'Thinking']);
    crew = crewNow(crew, [b], 100);
    assert.deepEqual(Array.from(crew, (member) => member.id), ['a', 'b'], 'the order holds');
    assert.equal(crewCaption(crew[0], 'es'), 'Terminado');
    assert.equal(crewPhase(crew[0]), 'idle');
    assert.equal(crewNow(crew, [a, b], 200)[0].leftAt, undefined, 'back to work');
    assert.deepEqual(Array.from(crewNow(crew, [b], 100 + FAREWELL_MS), (member) => member.id), ['b']);
    assert.equal(crewCaption({ docked: true }, 'en'), 'Getting ready');
});

/** A page whose room is joined; `sound` is whether its browser gives it sound. */
function greetedPage({ session = {}, local = {}, name = 'Ana' } = {}) {
    const storage = (values) => ({ getItem: (key) => values[key] ?? null, setItem: (key, value) => { values[key] = value; } });
    const page = { sent: [], heard: {}, joined: true, sound: true, document: { visibilityState: 'visible' } };
    const client = {
        getState: () => ({ peerId: page.joined ? 'peer-1' : '' }),
        getParticipant: () => ({ displayName: name }),
        onMessage: (type, handler) => { page.heard[type] = handler; return () => { delete page.heard[type]; }; },
        sendMessage: (type, payload) => { page.sent.push([type, payload]); return true; },
    };
    page.runtime = load({ document: page.document, CodeXRCollaborationRuntime: { getClient: () => client }, CodeXRVoiceRuntime: { canSound: () => page.sound }, sessionStorage: storage(session), localStorage: storage(local) });
    page.runtime.__testing.state.lang = 'es';
    return page;
}

test('#1200 a page asks to be greeted once, when it has joined and can be heard', () => {
    const session = {};
    const local = {};
    const page = greetedPage({ session, local });
    const { meet } = page.runtime.__testing;
    page.joined = false;
    meet();
    page.joined = true;
    page.sound = false;
    meet();
    assert.equal(page.sent.length, 0, 'the browser still wants a click');
    page.sound = true;
    page.document.visibilityState = 'hidden';
    meet();
    assert.equal(page.sent.length, 0, 'nobody is looking at the tab');
    page.document.visibilityState = 'visible';
    meet();
    meet();
    assert.equal(page.sent.length, 1);
    const [type, first] = page.sent[0];
    assert.equal(type, 'agent-greet-me');
    assert.deepEqual([first.lang, first.back], ['es', false]);
    assert.match(first.tab, /^[A-Za-z0-9_-]{8,64}$/);

    const reloaded = greetedPage({ session, local });
    reloaded.runtime.__testing.meet();
    assert.equal(reloaded.sent[0][1].tab, first.tab, 'the same tab: the server greets nobody');
    const later = greetedPage({ local, name: 'Ana 2' });
    later.runtime.__testing.meet();
    assert.notEqual(later.sent[0][1].tab, first.tab);
    assert.equal(later.sent[0][1].back, true, 'this browser has been here before');
    const renamed = greetedPage({ local, name: 'Leia' });
    renamed.runtime.__testing.meet();
    assert.equal(renamed.sent[0][1].back, false, 'a random name that nobody has heard is not coming back');
});

test('#1200 the words of a greeting are for the call: they show with it and the face waves', () => {
    const page = greetedPage();
    const { meet, state } = page.runtime.__testing;
    meet();
    page.heard['agent-greeting']({ payload: { text: 'Hola, Leia.' } });
    assert.equal(page.runtime.getState().greeting, '', 'no call on this page');
    state.active = true;
    state.faces[0] = { ...fakeFace(), greeted: true };
    page.heard['agent-greeting']({ payload: { text: 'Hola, Leia.' } });
    assert.equal(page.runtime.getState().greeting, 'Hola, Leia.');
    assert.equal(state.faces[0].greeted, false);
});

test('#1563 when somebody waves, every face on the panel waves back, and one that is waving goes on', () => {
    const page = greetedPage();
    const { meet, state } = page.runtime.__testing;
    meet();
    const face = (running) => ({ ...fakeFace(), greeted: true, gesture: 'hello', wave: { isRunning: () => running } });
    const [main, helper, busy] = [face(false), face(false), face(true)];
    state.tiles = [{ face: main }, { face: null }, { face: helper }, { face: busy }];
    page.heard['avatar-wave']({ peerId: 'peer-2' });
    assert.equal(main.greeted, true, 'no call on this page');
    state.active = true;
    page.heard['avatar-wave']({ peerId: 'peer-2' });
    assert.deepEqual([main, helper, busy].map((each) => [each.greeted, each.gesture]), [[false, 'goodbye'], [false, 'goodbye'], [true, 'hello']]);
});

test('destroy lets go of the room, and a page that mounts again hears the greetings (XR-B4)', () => {
    const page = greetedPage();
    const { meet } = page.runtime.__testing;
    meet();
    assert.ok(page.heard['agent-greeting']);
    page.runtime.destroy();
    assert.deepEqual(Object.keys(page.heard), []);
    meet();
    assert.ok(page.heard['agent-greeting']);
});
