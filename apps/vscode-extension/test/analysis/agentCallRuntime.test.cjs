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
    assert.equal(captionOf('idle', { lang: 'es', agent, immersive: true }), 'Mantén Y o B para hablar');
    assert.equal(captionOf('idle', { lang: 'en', agent: null }), 'Not connected');
    assert.equal(captionOf('idle', { lang: 'en', agent: null, voiceOff: true }), '', '#1168: turned off by the person, nothing is missing');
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
