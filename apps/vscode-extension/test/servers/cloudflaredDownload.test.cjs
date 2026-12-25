/** The one download of cloudflared: two scenes shared at once, and a network that stops answering. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const PROGRAM = 'the program, whole';

/** A computer without cloudflared, whose downloads are answered by `answer(response, request)`. */
async function withoutCloudflared(t, answer, run) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-cloudflared-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const requests = [];
    t.mock.method(https, 'get', (_url, onResponse) => {
        const request = new EventEmitter();
        request.setTimeout = (ms, late) => { request.ms = ms; request.late = late; return request; };
        request.destroy = (error) => { request.emit('error', error); return request; };
        requests.push(request);
        setImmediate(() => {
            const response = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
            onResponse(response);
            answer(response, request);
        });
        return request;
    });
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { CloudflaredBinaryManager, CLOUDFLARED_CONSENT_KEY } = requireOut('core/remote-access/cloudflaredBinaryManager.js');
        const reads = CloudflaredBinaryManager.prototype;
        reads.findSystemBinary = async () => null;
        reads.getAsset = () => ({ url: 'https://example.test/cloudflared', sha256: '', fileName: 'cloudflared', sizeLabel: '1 MiB' });
        reads.isValidBinary = async (file) => fs.existsSync(file);
        reads.matchesChecksum = async (file) => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === PROGRAM;
        const context = fakeExtensionContext({ root });
        await context.globalState.update(CLOUDFLARED_CONSENT_KEY, true);
        await run(() => new CloudflaredBinaryManager(context).resolveBinary(true), requests);
    });
}

test('#1301 two scenes shared at once wait for one download of cloudflared', async (t) => {
    const answer = (response) => { response.write(PROGRAM.slice(0, 5)); setTimeout(() => response.end(PROGRAM.slice(5)), 30); };
    await withoutCloudflared(t, answer, async (resolve, requests) => {
        const first = resolve();
        await new Promise((done) => setTimeout(done, 15));
        const [one, other] = await Promise.all([first, resolve()]);
        assert.equal(one, other);
        assert.equal(fs.readFileSync(one, 'utf8'), PROGRAM);
        assert.equal(requests.length, 1);
        fs.rmSync(one);
        assert.equal(await resolve(), one, 'and it can be downloaded again');
    });
});

test('#1301 a download that stops arriving fails, and the next one starts clean', async (t) => {
    let stalled = true;
    const answer = (response, request) => {
        response.write(PROGRAM.slice(0, 5));
        if (stalled) { setTimeout(() => request.late?.(), 5); } else { response.end(PROGRAM.slice(5)); }
    };
    await withoutCloudflared(t, answer, async (resolve, requests) => {
        const outcome = await Promise.race([resolve().then(() => 'done', (error) => error.message), new Promise((done) => setTimeout(done, 500, 'still waiting'))]);
        assert.match(outcome, /stopped/);
        assert.ok(requests[0].ms >= 15000);
        stalled = false;
        assert.equal(fs.readFileSync(await resolve(), 'utf8'), PROGRAM);
    });
});
