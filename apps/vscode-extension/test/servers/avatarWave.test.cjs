// #1563 the avatar of a person waves for the whole room, with real sockets.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const WebSocket = require('ws');

const { CollaborationRoomServer } = require(path.resolve(__dirname, '..', '..', 'out', 'core', 'server', 'collaboration', 'collaborationRoomServer.js'));
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

test('#1563 a wave reaches the whole room, says who waves whatever the page claims, and cannot flood it', async (t) => {
    const server = http.createServer();
    const collaboration = new CollaborationRoomServer(server, '/codexr-room');
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const sockets = [];
    t.after(() => { sockets.forEach((socket) => socket.terminate()); collaboration.dispose(); server.close(); });
    const enter = async (roomId) => {
        const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/codexr-room`);
        sockets.push(socket);
        const person = { id: '', waves: [], say: (message) => socket.send(JSON.stringify({ roomId, ...message })) };
        socket.on('message', (raw) => {
            const message = JSON.parse(raw.toString('utf8'));
            if (message.type === 'room-joined') { person.id = message.peerId; }
            if (message.type === 'avatar-wave') { person.waves.push(message.peerId); }
        });
        await new Promise((resolve) => socket.once('open', resolve));
        if (roomId) { person.say({ type: 'room-join', payload: {} }); }
        await settle();
        return person;
    };
    const [ana, leo, elsewhere, outsider] = [await enter('talk'), await enter('talk'), await enter('another'), await enter('')];
    outsider.say({ type: 'avatar-wave' });
    for (let index = 0; index < 50; index += 1) { ana.say({ type: 'avatar-wave', peerId: leo.id, payload: { peerId: leo.id } }); }
    leo.say({ type: 'avatar-wave' });
    await settle();
    assert.deepEqual(ana.waves, [ana.id, leo.id], 'one each; also to who waves, whose own screen waves back');
    assert.deepEqual(leo.waves, ana.waves);
    assert.deepEqual([elsewhere.waves, outsider.waves], [[], []]);
});
