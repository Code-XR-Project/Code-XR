/**
 * #367 the server's half of the people of a room talking to each other, with real sockets: a voice goes to everybody
 * else with its speaker's name on it, never back, never from a muted page nor from outside the room, and an expelled
 * person is cut. The browser's half is in test/analysis/roomVoice.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const WebSocket = require('ws');

const out = path.resolve(__dirname, '..', '..', 'out', 'core', 'server', 'collaboration');
const { CollaborationRoomServer } = require(path.join(out, 'collaborationRoomServer.js'));
const { VOICE_FRAME_BYTES, VOICE_FRAME_MARK } = require(path.join(out, 'voiceRelay.js'));

const frame = (seq = 0) => { const bytes = Buffer.alloc(VOICE_FRAME_BYTES, 7); bytes[0] = VOICE_FRAME_MARK; bytes.writeUInt16BE(seq, 2); return bytes; };
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function room(t, options) {
    const server = http.createServer();
    const collaboration = new CollaborationRoomServer(server, '/codexr-room', options);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const sockets = [];
    t.after(() => { sockets.forEach((socket) => socket.terminate()); collaboration.dispose(); server.close(); });
    return {
        collaboration,
        async enter(headers = {}, roomId = 'talk') {
            const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/codexr-room`, { headers });
            sockets.push(socket);
            const person = { socket, voices: [], messages: [], id: '' };
            socket.on('message', (raw, isBinary) => {
                if (isBinary) { const length = raw[0]; person.voices.push({ speaker: raw.toString('utf8', 1, 1 + length), frame: raw.subarray(1 + length) }); return; }
                const message = JSON.parse(raw.toString('utf8'));
                person.messages.push(message);
                if (message.type === 'room-joined') { person.id = message.peerId; }
            });
            person.say = (type, payload) => socket.send(JSON.stringify({ type, roomId, payload }));
            person.told = (id) => person.messages.filter((message) => message.type === 'participant-updated' && message.payload.peerId === id).map((message) => message.payload.microphone);
            await new Promise((resolve) => socket.once('open', resolve));
            if (roomId) { person.say('room-join', {}); }
            await settle();
            return person;
        },
    };
}

test('#367 a voice reaches everybody else in the room, with its speaker, while their microphone is open', async (t) => {
    const { enter } = await room(t);
    const [ana, leo, eva] = [await enter(), await enter(), await enter()];
    const elsewhere = await enter({}, 'another-room');
    ana.socket.send(frame());
    await settle();
    assert.equal(leo.voices.length, 0, 'muted, as everybody arrives: nothing goes through');

    ana.say('microphone', { state: 'on' });
    ana.socket.send(frame(3));
    await settle();
    for (const listener of [leo, eva]) {
        assert.equal(listener.voices.length, 1);
        assert.equal(listener.voices[0].speaker, ana.id);
        assert.deepEqual(listener.voices[0].frame, frame(3), 'as it came');
        assert.deepEqual(listener.told(ana.id).slice(-1), ['on']);
    }
    assert.equal(ana.voices.length + elsewhere.voices.length, 0, 'never back to the speaker, never to another room');
    const late = await enter();
    assert.equal(late.messages.find((message) => message.type === 'room-snapshot').payload.participants.find((each) => each.peerId === ana.id).microphone, 'on', 'who arrives later knows too');

    ana.say('microphone', { state: 'prompt' });
    ana.say('microphone', { state: 'shouting' });
    ana.say('microphone', { state: 'off' });
    ana.socket.send(frame(4));
    await settle();
    assert.deepEqual(leo.told(ana.id).slice(-2), ['on', 'off'], 'only the host\'s computer has an AI to talk to, and nothing else is a state');
    assert.equal(leo.voices.length, 1, 'muted again');
});

test('#367 anything that is not a voice, too much of it or from outside a room is dropped, and the room goes on', async (t) => {
    const { enter } = await room(t);
    const [ana, leo] = [await enter(), await enter()];
    const outsider = await enter({}, '');
    outsider.say('microphone', { state: 'on' });
    outsider.socket.send(frame());
    ana.say('microphone', { state: 'on' });
    ana.socket.send(Buffer.alloc(200000));
    ana.socket.send(Buffer.alloc(VOICE_FRAME_BYTES));
    ana.socket.send(Buffer.alloc(0));
    await settle();
    assert.equal(leo.voices.length, 0);
    for (let index = 0; index < 300; index++) { ana.socket.send(frame(index)); }
    await settle(150);
    assert.ok(leo.voices.length >= 60 && leo.voices.length < 80, `a flood is cut to what a voice needs (${leo.voices.length})`);
    leo.say('microphone', { state: 'on' });
    leo.socket.send(frame());
    await settle();
    assert.equal(ana.voices.length, 1, 'and nobody else notices');
});

test('#367 two views of the host are one person: one of them plays, and either can be the open one', async (t) => {
    const { enter } = await room(t, { isLocalRequest: (request) => request.headers['x-local'] === '1' });
    const first = await enter({ 'x-local': '1' });
    const second = await enter({ 'x-local': '1' });
    const guest = await enter();
    assert.equal(second.id, first.id);
    second.say('presence-update', { head: { position: { x: 0, y: 1, z: 0 } } });
    guest.say('microphone', { state: 'on' });
    guest.socket.send(frame());
    await settle();
    assert.deepEqual([first.voices.length, second.voices.length], [0, 1], 'the view they used last; twice from the same loudspeakers would be an echo');

    first.say('microphone', { state: 'on' });
    first.socket.send(frame());
    second.say('microphone', { state: 'prompt' });
    await settle();
    assert.deepEqual([guest.voices.length, second.voices.length], [1, 1], 'the host does not hear themselves in their other view');
    assert.deepEqual(guest.told(first.id), ['on', 'prompt']);
    second.socket.close();
    await settle();
    assert.deepEqual(guest.told(first.id).slice(-1), ['off'], 'the first one closed when the second opened (#1458)');
});

test('#1464 the view with the open microphone plays the voices, as its echo guard only knows what it plays itself', async (t) => {
    const { enter } = await room(t, { isLocalRequest: (request) => request.headers['x-local'] === '1' });
    const [first, second, guest] = [await enter({ 'x-local': '1' }), await enter({ 'x-local': '1' }), await enter()];
    first.say('microphone', { state: 'on' });
    second.say('presence-update', { head: { position: { x: 0, y: 1, z: 0 } } });
    guest.say('microphone', { state: 'on' });
    await settle();
    guest.socket.send(frame(1));
    await settle();
    assert.deepEqual([first.voices.length, second.voices.length], [1, 0]);
    first.say('microphone', { state: 'off' });
    await settle();
    guest.socket.send(frame(2));
    await settle();
    assert.deepEqual([first.voices.length, second.voices.length], [1, 1], 'muted: the one used last again');
});

test('#1458 a person with two views has one microphone: opening one closes the other, and any of them mutes', async (t) => {
    const { enter } = await room(t, { isLocalRequest: (request) => request.headers['x-local'] === '1' });
    const [first, second, guest] = [await enter({ 'x-local': '1' }), await enter({ 'x-local': '1' }), await enter()];
    const closed = (view) => view.messages.filter((message) => message.type === 'microphone-elsewhere').length;
    first.say('microphone', { state: 'on' });
    await settle();
    second.say('microphone', { state: 'on' });
    await settle();
    first.socket.send(frame(1));
    second.socket.send(frame(2));
    await settle();
    assert.deepEqual(guest.voices.map((voice) => voice.frame), [frame(2)], 'one voice, not two mixed');
    assert.deepEqual([closed(first), closed(second), closed(guest)], [1, 0, 0]);
    first.say('microphone', { state: 'off' });
    await settle();
    second.socket.send(frame(3));
    await settle();
    assert.equal(guest.voices.length, 1, 'muted from the window that was not recording');
    assert.deepEqual([closed(second), guest.told(first.id)], [1, ['on', 'off']]);
});

test('#1490 a guest with two tabs has one microphone, and another guest keeps theirs', async (t) => {
    const { enter } = await room(t, { resolveSession: (request) => request.headers['x-session'] ? { sessionId: request.headers['x-session'], remote: true, profile: {} } : null });
    const [first, second, other, host] = [await enter({ 'x-session': 'tom' }), await enter({ 'x-session': 'tom' }), await enter({ 'x-session': 'eva' }), await enter()];
    const closed = (view) => view.messages.filter((message) => message.type === 'microphone-elsewhere').length;
    other.say('microphone', { state: 'on' });
    first.say('microphone', { state: 'on' });
    await settle();
    second.say('microphone', { state: 'on' });
    await settle();
    assert.deepEqual([closed(first), closed(second), closed(other)], [1, 0, 0]);
    first.say('microphone', { state: 'off' });
    await settle();
    second.socket.send(frame(1));
    other.socket.send(frame(2));
    await settle();
    assert.deepEqual(host.voices.map((voice) => voice.frame), [frame(2)], 'muted in one tab, muted');
    assert.deepEqual([host.told(first.id).at(-1), host.told(second.id).at(-1), host.told(other.id).at(-1)], ['off', 'off', 'on']);
});

test('#1459 who a person silences is told to their other views and to nobody else', async (t) => {
    const { enter } = await room(t, { isLocalRequest: (request) => request.headers['x-local'] === '1' });
    const [first, second, guest] = [await enter({ 'x-local': '1' }), await enter({ 'x-local': '1' }), await enter()];
    const heard = (view) => view.messages.filter((message) => message.type === 'voice-ears').map((message) => message.payload);
    const ears = { ears: [{ peerId: guest.id, silenced: true, volume: 1 }] };
    first.say('voice-ears', ears);
    guest.say('voice-ears', ears);
    first.say('voice-ears', { ears: 'x'.repeat(100000) });
    await settle();
    assert.deepEqual([heard(first), heard(second), heard(guest)], [[], [ears], []]);
});

test('#1477 which window reads the AI chat is told to the person\'s other windows and to nobody else', async (t) => {
    const { enter } = await room(t, { isLocalRequest: (request) => request.headers['x-local'] === '1' });
    const [first, second, guest] = [await enter({ 'x-local': '1' }), await enter({ 'x-local': '1' }), await enter()];
    const told = (view) => view.messages.filter((message) => message.type === 'agent-reading').map((message) => message.payload);
    second.say('agent-reading', { asked: 'chat-a' });
    guest.say('agent-reading', {});
    await settle();
    assert.deepEqual([told(first), told(second), told(guest)], [[{ asked: 'chat-a' }], [], []]);
});

test('#367 an expelled person is not heard any more', async (t) => {
    const { enter, collaboration } = await room(t);
    const [host, guest] = [await enter(), await enter()];
    guest.say('microphone', { state: 'on' });
    guest.socket.send(frame());
    await settle();
    assert.equal(host.voices.length, 1);
    collaboration.removeParticipant('talk', guest.id);
    guest.socket.send(frame());
    await settle();
    assert.equal(host.voices.length, 1);
});

test('#1248 who is in the same real room as whom is told to everybody, only about people of the session', async (t) => {
    const { enter } = await room(t);
    const [ana, leo] = [await enter(), await enter()];
    const told = () => leo.messages.filter((message) => message.type === 'participant-updated' && message.payload.apart).map((message) => message.payload.apart);
    ana.say('microphone-apart', { people: [leo.id, ana.id, 'nobody', 7] });
    ana.say('microphone-apart', { people: [leo.id] });
    ana.say('microphone-apart', { people: 'everybody' });
    await settle();
    assert.deepEqual(told(), [[leo.id]]);
    ana.say('microphone-apart', { people: [] });
    await settle();
    assert.deepEqual(told().at(-1), []);
});
