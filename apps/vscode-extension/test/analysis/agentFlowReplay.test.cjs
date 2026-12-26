'use strict';

/**
 * Record and share an Agent Flow replay (#1128, docs/agent-flow/record-and-share.md):
 * the core's replay file (privacy pass, checks, file names), the runtime's
 * mirror of it (same answers on the same inputs), the recorder state machine
 * against a mock MediaRecorder, the export payload and a replay file opened
 * on this screen only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const core = require(path.join(projectRoot, 'out', 'core', 'agent-flow', 'agentFlowReplay.js'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));
const mcpSample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'mcp-dataset.json'));
const runtimeSource = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');

const clone = (value) => JSON.parse(JSON.stringify(value));
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadRuntime(extra = {}) {
    const sandbox = { console, Date, Math, JSON, TextEncoder, setTimeout() { return 1; }, clearTimeout() {}, ...extra };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox.CodeXRAgentFlowRuntime;
}

const runtime = loadRuntime();
const share = runtime.__testing.share;

/** A dataset with private things in every field the privacy pass covers. */
function privateDataset() {
    const data = clone(sample);
    data.session = { ...data.session, id: 'claude-code:3f2a-session', label: 'Fix the login bug for ACME' };
    data.turns[0].prompt = 'My password is hunter2, fix /home/adrian/acme/login.ts';
    data.steps[0].title = 'Read `/home/adrian/acme/src/login.ts`';
    data.steps[1].command = 'cd /home/adrian/acme && npm test > C:\\Users\\adrian\\log.txt';
    data.actors[1].label = 'Inspect /Users/adrian/secret/notes';
    data.warnings = ['2 location(s) outside the analysed folder were left out: /home/adrian/other/x.ts'];
    data.turns[1].summary = { ...(data.turns[1].summary || {}), tests: [{ seq: 3, command: 'cd C:\\Users\\adrian\\acme && npm test', result: 'pass' }] };
    data.futureField = { note: 'written by a later Code-XR in /home/adrian/acme/x' };
    data.forecast = { status: 'unavailable', message: 'Not a Git repository: /home/adrian/acme', revision: 0, generatedAt: 0, files: [{ file: 0, forecastPath: '/home/adrian/acme/old.ts' }], storms: 0, riskyEdits: [], turns: [] };
    return data;
}

// ---- privacy ---------------------------------------------------------------

test('absolute paths are taken out; relative paths, URLs and single segments stay', () => {
    const cases = [
        ['Read /home/adrian/x/a.ts', 'Read <path>/a.ts'],
        ['cd /home/adrian && ls', 'cd <path> && ls'],
        ['open C:\\Users\\adrian\\f.txt.', 'open <path>/f.txt.'],
        ['see ~/.claude/projects/x', 'see <path>'],
        ['(file:///home/a/b/c.json)', '(<path>/c.json)'],
        ['Edit `/srv/app/src/main.rs`', 'Edit `<path>/main.rs`'],
        ['src/core/a.ts and ./test/b.ts', 'src/core/a.ts and ./test/b.ts'],
        ['https://github.com/aMonteSl/CodeXR/pull/12', 'https://github.com/aMonteSl/CodeXR/pull/12'],
        ['rm /tmp', 'rm /tmp'],
        ['a/b /c', 'a/b /c'],
        ['', ''],
        // Windows, with spaces in folder names (share-polish review).
        ['cd "C:\\Users\\Ana Lopez\\Desktop\\Code-XR" && npm test', 'cd "<path>" && npm test'],
        ['Read C:\\Users\\Ana Lopez\\My Projects\\app\\main.ts now', 'Read <path>/main.ts now'],
        ['open /Users/Ana Lopez/Documents/notes.md', 'open <path>/notes.md'],
        ['"C:\\Program Files\\nodejs\\node.exe" x.js', '"<path>/node.exe" x.js'],
        ['C:/Users/admin/x.ts', '<path>/x.ts'],
        ['node /c/Users/Admin/Desktop/Desarrollo/Code-XR/apps/agent-kit/dist/codexr.js status', 'node <path>/codexr.js status'],
        // A UNC share names a server and a share.
        ['copy \\\\fileserver\\team\\plan.docx', 'copy <path>/plan.docx'],
        // A file name ends the path: the next word is not swallowed.
        ['Read /home/a/x.ts src/y.ts', 'Read <path>/x.ts src/y.ts'],
        ['cd /home/a/dir && ls src/y', 'cd <path> && ls src/y'],
    ];
    for (const [input, expected] of cases) {
        assert.equal(core.redactAbsolutePaths(input), expected, input);
        assert.equal(share.redactAbsolutePaths(input), expected, `runtime: ${input}`);
    }
});

test('an absolute path after a redirection, an operator or a flag is taken out too', () => {
    for (const [text, expected] of [
        ['npm test 2>/home/ana/err.log', 'npm test 2><path>/err.log'],
        ['make&&/home/ana/run.sh', 'make&&<path>/run.sh'],
        ['cat a|/home/ana/bin/x', 'cat a|<path>'],
        ['cc -I/home/ana/include x.c', 'cc -I<path> x.c'],
        ['cc -I/data/ana/include -L/data/ana/lib x.c', 'cc -I<path> -L<path> x.c'],
        ['curl -d @/home/ana/body.json', 'curl -d @<path>/body.json'],
        ['Read “/home/ana/x.ts”', 'Read “<path>/x.ts”'],
        ['CFLAGS="-I/home/ana/include" make', 'CFLAGS="-I<path>" make'],
        ['tar -xzf/home/ana/x.tgz', 'tar -xzf<path>/x.tgz'],
        ['a.ts→/home/ana/b.ts', 'a.ts→<path>/b.ts'],
        ['ls src/**/x/y.ts', 'ls src/**/x/y.ts'],
        // An import, a page of a site and a script's first line say nothing of the computer.
        ['import x from "@/components/ui/Button"', 'import x from "@/components/ui/Button"'],
        ['https://x.com/#!/ana/tweets', 'https://x.com/#!/ana/tweets'],
        ['#!/usr/bin/env node', '#!/usr/bin/env node'],
    ]) {
        assert.equal(core.redactAbsolutePaths(text), expected);
        assert.equal(share.redactAbsolutePaths(text), expected, `${text} (runtime)`);
    }
});

test('the privacy pass empties the prompts and the title and redacts every path-carrying field', () => {
    const data = privateDataset();
    const clean = core.sanitizeReplayDataset(data);
    const text = JSON.stringify(clean);
    for (const secret of ['hunter2', 'adrian', 'ACME', '3f2a-session', 'login bug']) {
        assert.ok(!text.includes(secret), `${secret} is gone`);
    }
    assert.ok(clean.turns.every((turn) => turn.prompt === ''));
    assert.equal(clean.session.label, 'Claude Code session');
    assert.match(clean.session.id, /^replay-[0-9a-f]{8}$/);
    assert.equal(clean.steps[0].title, 'Read `<path>/login.ts`');
    assert.equal(clean.steps[1].command, 'cd <path> && npm test > <path>/log.txt');
    assert.equal(clean.actors[1].label, 'Inspect <path>');
    assert.equal(clean.forecast.files[0].forecastPath, '<path>/old.ts');
    // Every text is covered, also the ones the pass does not name (#1127's test commands, later fields).
    assert.equal(clean.turns[1].summary.tests[0].command, 'cd <path> && npm test');
    assert.equal(clean.futureField.note, 'written by a later Code-XR in <path>');
    // Everything the scene draws is untouched.
    assert.deepEqual(clean.files, data.files);
    assert.deepEqual(clean.districts, data.districts);
    assert.deepEqual(clean.steps.map((s) => s.files), data.steps.map((s) => s.files));
    assert.equal(data.turns[0].prompt.includes('hunter2'), true, 'the input is not modified');
});

test('a dataset Code-XR wrote names its files by relative paths only', () => {
    for (const data of [sample, mcpSample]) {
        assert.ok(data.files.every((file) => !core.isAbsolutePathLike(file.path)), 'files');
        assert.ok(data.districts.every((district) => !core.isAbsolutePathLike(district.path)), 'districts');
        assert.ok(data.files.every((file) => !core.isAbsolutePathLike(file.dir || '')), 'dirs');
    }
});

// ---- the file -----------------------------------------------------------------

test('a replay file carries its kind, versions, time, app and the (redacted) dataset', () => {
    const at = new Date('2026-12-21T10:00:00Z');
    const file = core.buildReplayFile(privateDataset(), { exportedAt: at, appVersion: '1.3.0' });
    assert.equal(file.kind, 'codexr-agent-flow-replay');
    assert.equal(file.schemaVersion, 1);
    assert.equal(file.exportedAt, '2026-12-21T10:00:00.000Z');
    assert.deepEqual(file.app, { name: 'Code-XR', version: '1.3.0' });
    assert.deepEqual(file.privacy, { redacted: true });
    assert.equal(file.dataset.turns[0].prompt, '');
    const open = core.buildReplayFile(privateDataset(), { exportedAt: at, privacy: false });
    assert.deepEqual(open.privacy, { redacted: false });
    assert.match(open.dataset.turns[0].prompt, /hunter2/);
    assert.equal(open.app.version, null);
});

test('the runtime builds the same file as the core, privacy on and off', () => {
    const at = new Date('2026-12-21T10:00:00Z');
    for (const data of [privateDataset(), clone(mcpSample)]) {
        for (const privacy of [true, false]) {
            const options = { exportedAt: at, privacy, appName: 'Code-XR IDE', appVersion: '0.1.0' };
            assert.deepEqual(plain(share.buildReplayFile(data, options)), core.buildReplayFile(data, options));
        }
    }
});

test('a replay file round-trips through the checks', () => {
    const file = core.buildReplayFile(clone(sample));
    const text = JSON.stringify(file);
    const verdict = core.parseReplayText(text);
    assert.equal(verdict.ok, true);
    assert.deepEqual(verdict.replay.dataset, file.dataset);
    assert.equal(verdict.replay.privacy.redacted, true);
    assert.deepEqual(plain(share.parseReplayText(text)), verdict);
});

test('malformed, foreign, newer, oversized and absolute-path files are refused, the same way in the runtime', () => {
    const good = core.buildReplayFile(clone(sample));
    const variant = (change) => { const copy = clone(good); change(copy); return copy; };
    const cases = [
        [null, 'not-a-replay'],
        [[], 'not-a-replay'],
        [{ kind: 'something-else', schemaVersion: 1, dataset: good.dataset }, 'not-a-replay'],
        [variant((f) => { f.schemaVersion = 2; }), 'newer-version'],
        [variant((f) => { f.schemaVersion = '1'; }), 'not-a-replay'],
        [variant((f) => { f.dataset.schemaVersion = 9; }), 'newer-version'],
        [variant((f) => { delete f.dataset; }), 'bad-dataset'],
        [variant((f) => { f.dataset.files = 'x'; }), 'bad-dataset'],
        [variant((f) => { f.dataset.turns = {}; }), 'bad-dataset'],
        [variant((f) => { f.dataset.session = 'x'; }), 'bad-dataset'],
        [variant((f) => { f.dataset.session = []; }), 'bad-dataset'],
        [variant((f) => { f.dataset.steps[0] = []; }), 'bad-dataset'],
        [variant((f) => { f.dataset.steps[0].files = [9999]; }), 'bad-dataset'],
        [variant((f) => { f.dataset.steps[0].files = [-1]; }), 'bad-dataset'],
        [variant((f) => { f.dataset.files[0] = { loc: 3 }; }), 'bad-dataset'],
        [variant((f) => { f.dataset.files[0].path = '/etc/passwd'; }), 'absolute-path'],
        [variant((f) => { f.dataset.files[0].path = 'C:\\Windows\\x'; }), 'absolute-path'],
        [variant((f) => { f.dataset.steps = new Array(200001).fill({}); }), 'too-big-dataset'],
    ];
    for (const [value, reason] of cases) {
        const verdict = core.validateReplayFile(value);
        assert.equal(verdict.ok, false, reason);
        assert.equal(verdict.reason, reason);
        assert.equal(typeof verdict.message, 'string');
        assert.deepEqual(plain(share.validateReplayFile(value)), verdict, `runtime: ${reason}`);
    }
    assert.equal(core.validateReplayFile(good, core.AGENT_FLOW_REPLAY_MAX_BYTES + 1).reason, 'too-large');
    assert.equal(core.parseReplayText('{nope').reason, 'not-json');
    assert.equal(share.parseReplayText('{nope').reason, 'not-json');
    assert.equal(share.REPLAY.maxBytes, core.AGENT_FLOW_REPLAY_MAX_BYTES);
    assert.deepEqual(plain(share.REPLAY.limits), plain(core.AGENT_FLOW_REPLAY_LIMITS));
    assert.equal(share.REPLAY.extension, core.AGENT_FLOW_REPLAY_EXTENSION);
});

test('file names are agent-flow-<root>-<local date>, the same in core and runtime', () => {
    const date = new Date(2026, 11, 21, 23, 30);
    assert.equal(core.replayFileStem('vscode-extension', date), 'agent-flow-vscode-extension-2026-12-21');
    assert.equal(core.replayFileStem('My Thesis (TFM)', date), 'agent-flow-my-thesis-tfm-2026-12-21');
    assert.equal(core.replayFileStem('', new Date(2027, 0, 5)), 'agent-flow-session-2027-01-05');
    assert.equal(core.replayFileStem('..//', date), 'agent-flow-session-2026-12-21');
    for (const name of ['vscode-extension', 'My Thesis (TFM)', '', 'a'.repeat(80), 'Ñandú café']) {
        assert.equal(share.replayFileStem(name, date), core.replayFileStem(name, date), name);
    }
    assert.equal(share.replayIdTag('claude-code:x'), core.replayIdTag('claude-code:x'));
});

// ---- the recorder ---------------------------------------------------------------

function mockMediaRecorder(supported = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    const instances = [];
    class FakeRecorder {
        constructor(stream, options) {
            this.stream = stream;
            this.options = options;
            this.mimeType = options.mimeType || 'video/webm';
            this.state = 'inactive';
            instances.push(this);
        }
        static isTypeSupported(type) { return supported.includes(type); }
        start(timeslice) { this.state = 'recording'; this.timeslice = timeslice; }
        stop() { this.state = 'inactive'; this.ondataavailable?.({ data: { size: 4, part: 'last' } }); this.onstop?.(); }
        emit(size) { this.ondataavailable?.({ data: { size, part: 'chunk' } }); }
    }
    return { FakeRecorder, instances };
}

function fakeCanvas() {
    const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
    return { tracks, captureStream(fps) { this.fps = fps; return { getTracks: () => tracks }; } };
}

class FakeBlob {
    constructor(parts, options) { this.parts = parts; this.type = options.type; this.size = parts.reduce((sum, part) => sum + part.size, 0); }
}

test('the recording format prefers WebM VP9, then VP8, then WebM, then MP4, else the browser default', () => {
    assert.deepEqual(plain(share.recordingFormat((t) => true)), { mimeType: 'video/webm;codecs=vp9', extension: 'webm' });
    assert.deepEqual(plain(share.recordingFormat((t) => t === 'video/webm;codecs=vp8')), { mimeType: 'video/webm;codecs=vp8', extension: 'webm' });
    assert.deepEqual(plain(share.recordingFormat((t) => t === 'video/mp4')), { mimeType: 'video/mp4', extension: 'mp4' });
    assert.deepEqual(plain(share.recordingFormat(() => false)), { mimeType: '', extension: 'webm' });
    assert.deepEqual(plain(share.recordingFormat(() => { throw new Error('x'); })), { mimeType: '', extension: 'webm' });
    assert.deepEqual(plain(share.recordingFormat(undefined)), { mimeType: '', extension: 'webm' });
});

test('the recorder goes idle -> recording -> stopping -> idle and hands over one video', () => {
    const { FakeRecorder, instances } = mockMediaRecorder();
    let clock = 1000;
    const files = [];
    const errors = [];
    const changes = [];
    const recorder = share.createReplayRecorder({
        MediaRecorder: FakeRecorder, Blob: FakeBlob, now: () => clock,
        onFile: (file) => files.push(file), onError: (message) => errors.push(message), onChange: (s) => changes.push(s.status),
    });
    const canvas = fakeCanvas();
    assert.equal(recorder.supported(canvas), true);
    assert.equal(recorder.supported({}), false, 'no captureStream');
    assert.equal(recorder.stop(), false, 'nothing to stop');
    assert.equal(recorder.start(canvas), true);
    assert.equal(recorder.start(canvas), false, 'one recording at a time');
    assert.equal(canvas.fps, 30);
    assert.equal(instances[0].options.mimeType, 'video/webm;codecs=vp9');
    assert.equal(instances[0].timeslice, 1000);
    assert.equal(recorder.getState().status, 'recording');
    instances[0].emit(10);
    instances[0].emit(0);
    clock = 13500;
    assert.equal(recorder.getState().elapsedMs, 12500);
    assert.equal(recorder.stop('end'), true);
    assert.equal(recorder.getState().status, 'idle');
    assert.equal(files.length, 1);
    assert.equal(files[0].extension, 'webm');
    assert.equal(files[0].reason, 'end');
    assert.equal(files[0].durationMs, 12500);
    assert.equal(files[0].blob.type, 'video/webm');
    assert.equal(files[0].blob.size, 14, 'empty chunks are dropped');
    assert.equal(canvas.tracks[0].stopped, true, 'the capture stream is released');
    assert.deepEqual(errors, []);
    assert.deepEqual(changes, ['recording', 'idle', 'idle']);
    // A late stop event of the finished recorder changes nothing.
    instances[0].onstop();
    assert.equal(files.length, 1);
});

test('a recording held while the tab is hidden leaves that time out of the video', () => {
    const { FakeRecorder, instances } = mockMediaRecorder();
    FakeRecorder.prototype.pause = function () { this.state = 'paused'; };
    FakeRecorder.prototype.resume = function () { this.state = 'recording'; };
    let clock = 1000;
    const files = [];
    const recorder = share.createReplayRecorder({ MediaRecorder: FakeRecorder, Blob: FakeBlob, now: () => clock, onFile: (file) => files.push(file) });
    assert.equal(recorder.hold(true), false, 'nothing to hold');
    recorder.start(fakeCanvas());
    clock = 3000;
    assert.equal(recorder.hold(true), true);
    assert.equal(recorder.hold(true), false);
    assert.equal(instances[0].state, 'paused');
    clock = 9000;
    assert.equal(recorder.getState().elapsedMs, 2000);
    recorder.hold(false);
    assert.equal(instances[0].state, 'recording');
    clock = 10000;
    assert.equal(recorder.getState().elapsedMs, 3000);
    recorder.hold(true);
    clock = 20000;
    recorder.stop();
    assert.equal(files[0].durationMs, 3000, 'stopped while held');
    recorder.start(fakeCanvas());
    clock = 21000;
    assert.equal(recorder.getState().elapsedMs, 1000, 'the next one starts afresh');
});

test('the recorder reports what it cannot do instead of failing silently', () => {
    const errors = [];
    const none = share.createReplayRecorder({ MediaRecorder: undefined, onError: (m) => errors.push(m) });
    assert.equal(none.supported(fakeCanvas()), false);
    assert.equal(none.start(fakeCanvas()), false);
    assert.match(errors.pop(), /cannot record/);

    class Throwing { constructor() { throw new Error('codec busy'); } static isTypeSupported() { return false; } }
    const canvas = fakeCanvas();
    const broken = share.createReplayRecorder({ MediaRecorder: Throwing, onError: (m) => errors.push(m) });
    assert.equal(broken.start(canvas), false);
    assert.match(errors.pop(), /could not start: codec busy/);
    assert.equal(canvas.tracks[0].stopped, true);

    const { FakeRecorder, instances } = mockMediaRecorder(['video/mp4']);
    const files = [];
    const mp4 = share.createReplayRecorder({ MediaRecorder: FakeRecorder, Blob: FakeBlob, onFile: (f) => files.push(f), onError: (m) => errors.push(m) });
    mp4.start(fakeCanvas());
    instances[0].onerror({ error: { message: 'GPU lost' } });
    assert.equal(mp4.getState().status, 'idle');
    assert.equal(files.length, 0, 'a failed recording saves nothing');
    assert.match(errors.pop(), /stopped: GPU lost/);
    // The next one works, and an MP4-only browser gets .mp4.
    mp4.start(fakeCanvas());
    instances[1].emit(5);
    mp4.stop();
    assert.equal(files[0].extension, 'mp4');
});

test('the REC badge time reads m:ss, then h:mm:ss', () => {
    assert.equal(share.formatElapsed(0), '0:00');
    assert.equal(share.formatElapsed(9_999), '0:09');
    assert.equal(share.formatElapsed(75_000), '1:15');
    assert.equal(share.formatElapsed(3_725_000), '1:02:05');
});

// ---- the video's duration ---------------------------------------------------------

/** A WebM as MediaRecorder writes it: EBML header, a Segment of unknown size, Info without Duration, a Cluster. */
function liveWebm({ segmentSize = null, duration = null } = {}) {
    const info = [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, 0x4d, 0x80, 0x82, 0x43, 0x58];
    if (duration !== null) {
        const value = Buffer.alloc(8);
        value.writeDoubleBE(duration);
        info.push(0x44, 0x89, 0x88, ...value);
    }
    const cluster = [0x1f, 0x43, 0xb6, 0x75, 0x84, 1, 2, 3, 4];
    const body = [0x15, 0x49, 0xa9, 0x66, 0x80 | info.length, ...info, ...cluster];
    const size = segmentSize === null ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff] : [0x40 | (body.length >> 8), body.length & 0xff];
    return Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 0x01, 0x18, 0x53, 0x80, 0x67, ...size, ...body]);
}

function readDuration(bytes) {
    const at = Buffer.from(bytes).indexOf(Buffer.from([0x44, 0x89, 0x88]));
    return at < 0 ? null : Buffer.from(bytes).readDoubleBE(at + 3);
}

test('a recorded WebM gets its duration written into the Segment Info, everything else unchanged', () => {
    const input = liveWebm();
    const out = share.withWebmDuration(input, 12_345);
    assert.equal(out.length, input.length + 11);
    assert.equal(readDuration(out), 12_345, 'milliseconds at the default 1 ms timecode scale');
    const infoAt = 21;
    assert.equal(out[infoAt + 4], 0x80 | (12 + 11), 'the Info size grows by the element');
    assert.deepEqual([...out.subarray(out.length - 9)], [...input.subarray(input.length - 9)], 'the cluster is untouched');
    assert.equal(readDuration(input), null, 'the input is not modified');

    // A Segment of known size grows with it; a Duration already there is overwritten in place.
    const sized = liveWebm({ segmentSize: true });
    const sizedOut = share.withWebmDuration(sized, 2_000);
    assert.equal(((sizedOut[13] & 0x3f) << 8) | sizedOut[14], (((sized[13] & 0x3f) << 8) | sized[14]) + 11);
    const existing = share.withWebmDuration(liveWebm({ duration: 0 }), 4_000);
    assert.equal(existing.length, liveWebm({ duration: 0 }).length);
    assert.equal(readDuration(existing), 4_000);

    // Anything else comes back as it was.
    const notWebm = Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);
    assert.equal(share.withWebmDuration(notWebm, 1000), notWebm);
    assert.equal(share.withWebmDuration(input, 0), input);
    assert.equal(share.withWebmDuration(input.subarray(0, 18), 1000).length, 18, 'a truncated file');
    assert.equal(share.formatBytes(1_900_000), '1.8 MB');
    assert.equal(share.formatBytes(17_000), '17 KB');
});

// ---- the scene glue (no DOM: the runtime's state only) ----------------------------

function wired({ hostname = '127.0.0.1', bridge = null, appVersion = '1.3.0' } = {}) {
    const saved = [];
    const sent = [];
    class Blob { constructor(parts, options) { this.text = parts.join(''); this.type = options.type; this.size = this.text.length; } arrayBuffer() { return Promise.resolve(new TextEncoder().encode(this.text).buffer); } }
    const connection = {
        sendMessage(type, payload) { sent.push({ type, payload }); return true; },
        onMessage() { return () => {}; },
        registerEntityRuntime() {},
        getSessionInfoAsync: async () => ({ capabilities: { agentFlow: true }, appName: 'Code-XR', appVersion }),
        isOfflineExport: () => false,
    };
    const body = { appendChild() {}, };
    const extra = {
        location: { hostname },
        Blob,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        URL: { createObjectURL: (blob) => { saved.push(blob); return 'blob:1'; }, revokeObjectURL() {} },
        CodeXRCollaborationRuntime: { getClient: () => connection },
        CodeXRAnalysisModeRuntime: {
            getState: () => ({ mode: 'single', transitioning: false }),
            register() { return () => {}; },
            registerModeOption() { return () => {}; },
            changeAnalysis() { return Promise.resolve(); },
        },
        document: {
            readyState: 'complete', body, addEventListener() {}, getElementById() { return null; }, querySelector() { return null; }, querySelectorAll() { return []; },
            createElement: () => ({ style: {}, click() { this.clicked = true; }, setAttribute() {}, parentNode: null }),
        },
    };
    if (bridge) { extra.CodeXRHostBridge = bridge; }
    const rt = loadRuntime(extra);
    return { rt, t: rt.__testing, saved, sent };
}

test('Export replay saves the session as the server wrote it, redacted by default, with the app version', async () => {
    const { rt, t, saved } = wired();
    rt.applyDataset(privateDataset());
    t.state.rawDataset = privateDataset();
    assert.equal(await t.share.exportReplay(), true);
    const file = JSON.parse(saved[0].text);
    assert.equal(saved[0].type, 'application/json');
    assert.equal(file.kind, 'codexr-agent-flow-replay');
    assert.deepEqual(file.app, { name: 'Code-XR', version: '1.3.0' });
    assert.equal(file.privacy.redacted, true);
    assert.ok(!JSON.stringify(file).includes('hunter2'));
    assert.equal(core.validateReplayFile(file).ok, true, 'what is exported opens again');
    assert.match(t.share.snapshot().lastSaved, /^agent-flow-vscode-extension-\d{4}-\d{2}-\d{2}\.codexr-replay\.json$/);

    t.share.options.privacy = false;
    await t.share.exportReplay();
    assert.match(JSON.parse(saved[1].text).dataset.turns[0].prompt, /hunter2/, 'privacy off keeps the prompts');
});

test('in the Code-XR IDE the file goes through CodeXRHostBridge.saveFile (a save dialog)', async () => {
    const calls = [];
    const { rt, t, saved } = wired({ hostname: '127.0.0.1', bridge: { saveFile: (file) => calls.push(file) } });
    rt.applyDataset(clone(sample));
    assert.equal(await t.share.exportReplay(), true);
    assert.equal(saved.length, 0, 'no browser download');
    assert.equal(calls.length, 1);
    assert.match(calls[0].name, /\.codexr-replay\.json$/);
    const decoded = JSON.parse(Buffer.from(calls[0].data, 'base64').toString('utf8'));
    assert.equal(decoded.kind, 'codexr-agent-flow-replay');
});

test('a replay file opens on this screen only: the room is not told and a shared refresh does not replace it', async () => {
    const { rt, t, sent } = wired();
    const text = JSON.stringify(core.buildReplayFile(clone(mcpSample)));
    const file = { name: 'tutor.codexr-replay.json', size: text.length, text: async () => text };
    assert.equal(await t.share.openReplayFile(file), true);
    assert.deepEqual(plain(t.share.snapshot().localReplay), { name: 'tutor.codexr-replay.json', redacted: true });
    assert.equal(t.state.dataset.session.live, false, 'a replay is never live');
    assert.equal(t.state.dataset.files.length, mcpSample.files.length);
    assert.deepEqual(sent.filter((m) => m.type !== 'agent-flow-sources-request'), [], 'nothing went to the room');
    await rt.applySharedState({ status: 'ready', revision: 9, datasetUrl: '/agent-flow/other.json', sourceId: 'x', live: true });
    assert.equal(t.state.dataset.files.length, mcpSample.files.length, 'the replay stays');
    rt.closeSession();
    assert.equal(t.share.snapshot().localReplay, null, 'Close leaves the replay');
    assert.equal(sent.some((m) => m.type === 'agent-flow-close'), false, 'and does not close the shared session');
});

test('a bad or oversized file is refused before it is read; a guest cannot open one', async () => {
    const { t } = wired();
    let read = false;
    assert.equal(await t.share.openReplayFile({ name: 'big.json', size: core.AGENT_FLOW_REPLAY_MAX_BYTES + 1, text: async () => { read = true; return '{}'; } }), false);
    assert.equal(read, false);
    assert.match(t.state.status, /too large/);
    assert.equal(await t.share.openReplayFile({ name: 'x.json', size: 2, text: async () => '{"kind":"nope"}' }), false);
    assert.match(t.state.status, /not a Code-XR Agent Flow replay/);
    assert.equal(t.share.snapshot().localReplay, null);

    const guest = wired({ hostname: '192.168.1.20' });
    assert.equal(guest.t.share.isLocalViewer(), false);
    const text = JSON.stringify(core.buildReplayFile(clone(sample)));
    assert.equal(await guest.t.share.openReplayFile({ name: 'x.json', size: text.length, text: async () => text }), false);
    assert.equal(guest.t.share.snapshot().localReplay, null);
    assert.equal(wired({ hostname: 'localhost' }).t.share.isLocalViewer(), true);
    assert.equal(wired({ hostname: '192.168.1.20', bridge: { saveFile() {} } }).t.share.isLocalViewer(), true, 'the IDE scene view');
});
