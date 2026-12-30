/** The page that shares a screen: what it encodes for the viewers of other networks, and the direct connections it keeps. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PARTS = path.join(__dirname, '../../templates/components/codexr/virtual-screen/virtualScreenRuntime');
const nothing = () => undefined;
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** One part of the runtime with stand-ins for what it takes from the others. */
function part(name, returned, scope) {
    const source = fs.readFileSync(path.join(PARTS, `${name}.js`), 'utf8');
    return new Function(...Object.keys(scope), `${source}\nreturn { ${returned} };`)(...Object.values(scope));
}

/** A page that shares a source whose frames the test gives, one by one. */
function sharingPage() {
    const page = { waiting: null, open: 0, stamps: [], encoders: 0, configured: [], encoded: [], now: 100000, socket: { readyState: 1, bufferedAmount: 0, send: nothing } };
    let give = null;
    class VideoEncoder {
        constructor() { page.encoders += 1; this.state = 'unconfigured'; this.encodeQueueSize = 0; }
        configure(config) { this.state = 'configured'; page.configured.push([config.width, config.height]); }
        encode(frame, { keyFrame }) { page.stamps.push(frame.timestamp); page.encoded.push([frame.displayWidth, frame.displayHeight, keyFrame]); }
        close() { this.state = 'closed'; }
        static async isConfigSupported() { return { supported: true }; }
    }
    const win = {
        setTimeout: (run) => { page.waiting = run; return 1; }, clearTimeout: () => { page.waiting = null; },
        VideoFrame: class { constructor(frame, { timestamp }) { Object.assign(this, frame, { timestamp }); page.open += 1; } close() { page.open -= 1; } },
        VideoEncoder, VideoDecoder: class {}, WebSocket: { OPEN: 1 }, Date: { now: () => page.now },
        MediaStreamTrackProcessor: class { constructor() { this.readable = { getReader: () => ({ read: () => new Promise((resolve) => { give = resolve; }), cancel: nothing }) }; } },
    };
    const state = { streamSourceType: 'local', stream: { getVideoTracks: () => [{ readyState: 'live' }], getAudioTracks: () => [] } };
    const refs = { signalingSocket: page.socket, config: { labels: { broadcasting: '' } } };
    const relay = part('relayTransport', 'startRelaySender, updateRelayAudience, requestRelayKeyframe, stopRelaySender', { win, refs, state, updateStatus: nothing });
    relay.startRelaySender({ relayViewerCount: 1 });
    page.somebodyComes = () => relay.requestRelayKeyframe();
    page.stop = () => relay.stopRelaySender();
    /** A second in which the source gives no picture. */
    page.stillness = async () => { page.now += 1000; const run = page.waiting; page.waiting = null; await run?.(); };
    page.audience = (relayViewerCount) => relay.updateRelayAudience({ relayViewerCount });
    page.frame = async (displayWidth, displayHeight) => {
        page.now += 40;
        const picture = () => {
            page.open += 1;
            return { displayWidth, displayHeight, timestamp: page.now * 1000, close: () => { page.open -= 1; }, clone: picture };
        };
        give({ value: picture(), done: false });
        await settled();
    };
    return page;
}

test('#1305 a shared window that changes size keeps its shape', async () => {
    const page = sharingPage();
    await page.frame(1200, 600);
    await page.frame(1200, 600);
    await page.frame(500, 800);
    await page.frame(500, 800);
    assert.deepEqual(page.configured, [[1200, 600], [500, 800]]);
    assert.deepEqual(page.encoded.map(([,, whole]) => whole), [true, false, true, false], 'whoever watches starts again from a whole picture');
});

test('more viewers change the quality of the one encoder there is', async () => {
    const page = sharingPage();
    await page.frame(1920, 1080);
    page.audience(5);
    await page.frame(1920, 1080);
    await page.frame(1920, 1080);
    assert.deepEqual([page.configured, page.encoders], [[[1280, 720], [960, 540]], 1]);
});

test('#1306 a connection that cannot carry the video skips frames instead of keeping them', async () => {
    const page = sharingPage();
    await page.frame(1280, 720);
    page.socket.bufferedAmount = 120000;
    await page.frame(1280, 720);
    assert.equal(page.encoded.length, 2, 'one big picture on its way is not a slow connection');
    page.audience(10);
    await page.frame(1280, 720);
    const sent = page.encoded.length;
    await page.frame(1280, 720);
    assert.equal(page.encoded.length, sent, 'for many viewers the video is lighter, and the same bytes are two seconds');
    page.audience(1);
    page.socket.bufferedAmount = 900000;
    for (let index = 0; index < 5; index++) { await page.frame(1280, 720); }
    assert.equal(page.encoded.length, sent);
    page.socket.bufferedAmount = 0;
    await page.frame(1280, 720);
    assert.equal(page.encoded.length, sent + 1, 'it goes on as soon as it is sent');
});

test('#1399 a picture that does not change is sent again to who comes later, or when it could not go', async () => {
    const page = sharingPage();
    await page.frame(1280, 720);
    await page.stillness();
    assert.equal(page.encoded.length, 1, 'nobody asks for it');
    page.somebodyComes();
    await page.stillness();
    assert.deepEqual(page.encoded.map(([,, whole]) => whole), [true, true]);

    page.socket.bufferedAmount = 900000;
    await page.frame(1280, 720);
    await page.stillness();
    assert.equal(page.encoded.length, 2);
    page.socket.bufferedAmount = 0;
    await page.stillness();
    assert.equal(page.encoded.length, 3, 'the last slide arrives when the connection can');
    await page.frame(1280, 720);
    assert.deepEqual(page.stamps, page.stamps.toSorted((a, b) => a - b));

    page.somebodyComes();
    page.stop();
    await page.stillness();
    assert.deepEqual([page.encoded.length, page.open], [4, 0], 'no picture is kept in memory');
});

test('#1307 the page that shares lets go of the direct connections of who left', () => {
    const made = [];
    const win = { RTCPeerConnection: class { constructor() { made.push(this); this.connectionState = 'connecting'; } close() { this.closed = true; } } };
    const refs = { config: {}, peerConnections: new Map() };
    const { createPeerConnection } = part('webrtcPeers', 'createPeerConnection', { win, refs, state: { streamSourceType: 'local' } });
    for (const viewer of ['stays', 'drops', 'leaves']) { createPeerConnection(viewer, 'sender'); }
    [['connected', 0], ['disconnected', 1], ['failed', 2]].forEach(([state, at]) => { made[at].connectionState = state; made[at].onconnectionstatechange?.(); });
    assert.deepEqual([...refs.peerConnections.keys()], ['stays', 'drops']);
    assert.equal(made[2].closed, true);
});

test('#1308 giving up on sharing leaves the screen somebody else began to share meanwhile', async () => {
    const calls = [];
    const live = { active: true, broadcasterPeerId: 'ana', hasAudio: true, sourceKind: 'screen' };
    const state = { stream: null, streamSourceType: null, hasAudio: false };
    const refs = { broadcastState: { active: false }, config: { virtualScreenSupportsLocalCapture: true, labels: {} } };
    const { startCapture } = part('signalingAndRemote', 'startCapture', {
        refs, state, win: {}, SOURCE_MESSAGES: { screen: { pending: 'choose' } },
        isForeignBroadcastActive: () => refs.broadcastState.active,
        showChrome: nothing, classifyCaptureError: () => 'cancelled',
        requestCapture: async () => {
            // The list of screens is open while Ana's picture arrives.
            Object.assign(state, { stream: {}, streamSourceType: 'remote', hasAudio: true });
            refs.broadcastState = live;
            throw new Error('cancelled');
        },
        setMode: (mode) => calls.push(mode), setSharedBroadcastState: (next) => { refs.broadcastState = next; }, publishSharedScreenState: () => calls.push('published'),
    });
    await startCapture('screen');
    assert.deepEqual([calls, refs.broadcastState, state.hasAudio], [['idle'], live, true]);
});

test('#1307 the server says who left: their connection goes at once', () => {
    const closed = [];
    const { handleSignalMessage } = part('signalingAndRemote', 'handleSignalMessage', { refs: {}, state: {}, win: {}, closePeerConnection: (id) => closed.push(id) });
    handleSignalMessage({ type: 'viewer-left', viewerId: 'ana' });
    assert.deepEqual(closed, ['ana']);
});

test('#1308 who chose a window after somebody else began to share does not take the screen', async () => {
    const calls = [];
    let stopped = 0;
    const live = { active: true, broadcasterPeerId: 'ana' };
    const refs = { broadcastState: { active: false }, config: { virtualScreenSupportsLocalCapture: true, labels: { screenBusy: 'is sharing' } } };
    const { startCapture } = part('signalingAndRemote', 'startCapture', {
        refs, state: { stream: null }, win: {}, SOURCE_MESSAGES: { screen: { pending: 'choose' } },
        isForeignBroadcastActive: () => refs.broadcastState.active, getBroadcasterDisplayName: () => 'Ana',
        showChrome: nothing, setMode: nothing, updateStatus: (text) => calls.push(text),
        requestCapture: async () => { refs.broadcastState = live; return { getTracks: () => [{ stop: () => { stopped += 1; } }] }; },
        setSharedBroadcastState: (next) => { refs.broadcastState = next; }, publishSharedScreenState: () => calls.push('published'),
    });
    await startCapture('screen');
    assert.deepEqual([calls, refs.broadcastState, stopped], [['Ana is sharing'], live, 1]);
});

test('#1315 the picture keeps its proportions inside the screen', () => {
    const refs = { videoSource: { videoWidth: 500, videoHeight: 1000 } };
    const { fitPicture } = part('visibilityAndLayout', 'fitPicture', { refs });
    assert.deepEqual(fitPicture(1.6, 0.9), { width: 0.45, height: 0.9 });
    refs.videoSource = { videoWidth: 3000, videoHeight: 1000 };
    assert.deepEqual(fitPicture(3, 2), { width: 3, height: 1 });
    refs.videoSource = { videoWidth: 0 };
    assert.deepEqual(fitPicture(3, 2), { width: 3, height: 2 }, 'nothing is shared yet');
});

test('#1340 the page that goes on sharing says so when the room had counted it as gone', () => {
    const published = [];
    const state = { streamSourceType: 'local', broadcastRole: 'sender', broadcastStatus: 'live', hasAudio: true };
    const refs = { config: { labels: {} }, broadcastState: {}, managerCallbacks: { onStateChange: (shared) => published.push(shared) } };
    const { applySharedScreenState } = part('sharedState', 'applySharedScreenState', {
        refs, state, normalizeBroadcastState: (broadcast) => ({ ...broadcast }), ensureFaceCameraLoop: nothing, placeRoot: nothing, layout: nothing, refreshUi: nothing,
        isFixedContent: () => false, getOwnPeerId: () => 'me', getOwnerPeerId: nothing, getScreenId: () => 'main', getDisplayName: () => 'main', cloneVector: nothing, updateStatus: nothing,
    });
    applySharedScreenState({ broadcast: { active: false, broadcasterPeerId: '' }, hasAudio: false, broadcastStatus: 'idle' });
    assert.deepEqual(published.map(({ broadcast, hasAudio }) => [broadcast.active, broadcast.broadcasterPeerId, hasAudio]), [[true, 'me', true]]);
    applySharedScreenState({ broadcast: published[0].broadcast, hasAudio: true, broadcastStatus: 'live' });
    assert.equal(published.length, 1, 'once');
});

test('#1362 removed, or with the session ended, the page stops capturing the screen', () => {
    const closes = (event, room) => {
        const done = [];
        const refs = { config: { broadcastEnabled: true } };
        const win = { WebSocket: Object.assign(class {}, { OPEN: 1, CONNECTING: 0 }), clearTimeout: nothing };
        const { connectSignaling } = part('signalingAndRemote', 'connectSignaling', {
            refs, win, state: { streamSourceType: 'local' }, canUseBroadcastTransport: () => true, buildSignalingUrl: () => 'ws://here',
            getCollaborationClient: () => ({ getState: () => room }), setBroadcastState: nothing,
            sendSignaling: nothing, getOrCreateClientId: nothing, closeAllPeerConnections: nothing, stopRelaySender: nothing, setSharedBroadcastState: nothing,
            setMode: nothing, publishSharedScreenState: nothing, releaseStream: (tracks) => done.push(['released', tracks]), scheduleSignalingReconnect: () => done.push(['again']),
        });
        refs.config.labels = {};
        connectSignaling();
        refs.signalingSocket.onclose(event);
        return done;
    };
    assert.deepEqual(closes({ code: 4001 }, {}), [['released', true]]);
    assert.deepEqual(closes({ code: 1006 }, { sessionEnded: true }), [['released', true]]);
    assert.deepEqual(closes({ code: 1006 }, {}), [['again']], 'a connection that fell comes back');
});

test('#1378 a screen that this page moved goes on following after its connection fell, and only then', () => {
    const published = [];
    let me = 'before';
    const state = { follow: true, followPeerId: 'before', followTransform: { position: 1 }, streamSourceType: 'none' };
    const { applySharedScreenState } = part('sharedState', 'applySharedScreenState', {
        refs: { config: { labels: {} }, broadcastState: {}, managerCallbacks: { onStateChange: (shared) => published.push(shared) } }, state,
        normalizeBroadcastState: (broadcast) => ({ ...broadcast }), ensureFaceCameraLoop: nothing, placeRoot: nothing, layout: nothing, refreshUi: nothing,
        isFixedContent: () => true, getOwnPeerId: () => me, getOwnerPeerId: nothing, getScreenId: () => 'main', getDisplayName: () => 'main', cloneVector: nothing, updateStatus: nothing,
    });
    me = 'after';
    applySharedScreenState({ follow: false, followPeerId: '' });
    assert.deepEqual([state.follow, state.followPeerId, state.followTransform], [true, 'after', { position: 1 }]);
    assert.deepEqual(published.map(({ follow, followPeerId }) => [follow, followPeerId]), [[true, 'after']], 'and the room knows');
    applySharedScreenState({ follow: false, followPeerId: '' });
    assert.deepEqual([state.follow, state.followTransform, published.length], [false, null, 1], 'somebody let it go');
});

test('#1425 the last picture reaches the video of who watches, though it came right behind another', () => {
    const drawn = [];
    const timers = new Map();
    const track = { stop: nothing };
    const canvas = { getContext: () => ({ drawImage: (source) => drawn.push(source) }), captureStream: () => ({ getTracks: () => [track] }) };
    const win = { setTimeout: (run) => { timers.set(run, run); return run; }, clearTimeout: (id) => timers.delete(id) };
    const refs = { config: { labels: {} } };
    const relay = part('relayTransport', 'startRelayReceiver, stopRelayReceiver, paintRelayFrame', {
        win, refs, state: {}, getDocument: () => ({ createElement: () => canvas }),
        closeAllPeerConnections: nothing, setBroadcastState: nothing, updateStatus: nothing, refreshUi: nothing,
        releaseStream: nothing, updateVideoSource: nothing, setMode: nothing, showChrome: nothing,
    });
    relay.startRelayReceiver({});
    relay.paintRelayFrame(refs.relayReceiver, 'one', 1280, 720);
    relay.paintRelayFrame(refs.relayReceiver, 'two', 1280, 720);
    assert.equal(timers.size, 1);
    [...timers.keys()].forEach((run) => { timers.delete(run); run(); });
    assert.deepEqual(drawn, ['one', 'two', canvas]);
    assert.equal(timers.size, 0, 'a picture that does not move costs nothing');
    relay.paintRelayFrame(refs.relayReceiver, 'three', 1280, 720);
    relay.stopRelayReceiver();
    assert.equal(timers.size, 0);
});
