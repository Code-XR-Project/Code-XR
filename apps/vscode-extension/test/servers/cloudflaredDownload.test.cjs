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
        request.setTimeout = (ms, late) => { request.ms = ms; return request.on('timeout', late); };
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
        const withoutNetwork = (Manager) => Object.assign(Manager.prototype, {
            findSystemBinary: async () => null,
            getAsset: () => ({ url: 'https://example.test/cloudflared', sha256: '', fileName: 'cloudflared', sizeLabel: '1 MiB' }),
            isValidBinary: async (file) => fs.existsSync(file),
            matchesChecksum: async (file) => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === PROGRAM,
        });
        withoutNetwork(CloudflaredBinaryManager);
        const context = fakeExtensionContext({ root });
        await context.globalState.update(CLOUDFLARED_CONSENT_KEY, true);
        const partial = () => fs.readdirSync(root, { recursive: true }).filter((name) => name.endsWith('.download'));
        const resolve = () => new CloudflaredBinaryManager(context).resolveBinary(true);
        resolve.inAnotherWindow = () => {
            // Another process has its own copy of the module, and the same folder.
            const file = Object.keys(require.cache).find((name) => name.endsWith('cloudflaredBinaryManager.js'));
            delete require.cache[file];
            const { CloudflaredBinaryManager: Other } = require(file);
            withoutNetwork(Other);
            return new Other(context).resolveBinary(true);
        };
        await run(resolve, requests, partial);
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
        if (stalled) { setTimeout(() => request.emit('timeout'), 5); } else { response.end(PROGRAM.slice(5)); }
    };
    await withoutCloudflared(t, answer, async (resolve, requests, partial) => {
        const outcome = await Promise.race([resolve().then(() => 'done', (error) => error.message), new Promise((done) => setTimeout(done, 500, 'still waiting'))]);
        assert.match(outcome, /stopped/);
        assert.deepEqual(partial(), []);
        assert.ok(requests[0].ms >= 15000);
        stalled = false;
        assert.equal(fs.readFileSync(await resolve(), 'utf8'), PROGRAM);
    });
});

test('#1555 a download that stops while its last part is still being written says that it stopped', async (t) => {
    const answer = (response, request) => {
        response.write(PROGRAM.slice(0, 5));
        response.write(PROGRAM.slice(5, 8));
        setTimeout(() => request.emit('timeout'), 1);
    };
    await withoutCloudflared(t, answer, async (resolve, _requests, partial) => {
        const outcome = await Promise.race([resolve().then(() => 'done', (error) => error.message), new Promise((done) => setTimeout(done, 500, 'still waiting'))]);
        assert.match(outcome, /stopped/);
        assert.deepEqual(partial(), []);
    });
});

test('#1301 two windows of the editor that download it at the same time do not spoil each other', async (t) => {
    const answers = [];
    await withoutCloudflared(t, (response) => answers.push(response), async (resolve, requests, partial) => {
        const first = resolve();
        const both = [first, resolve.inAnotherWindow()];
        while (answers.length < 2) { await new Promise((done) => setImmediate(done)); }
        answers.forEach((response) => response.write(PROGRAM.slice(0, 5)));
        answers.forEach((response) => response.end(PROGRAM.slice(5)));
        const [one, other] = await Promise.all(both);
        assert.equal(one, other);
        assert.equal(fs.readFileSync(one, 'utf8'), PROGRAM);
        assert.deepEqual([requests.length, partial()], [2, []]);
    });
});

test('#1301 a window that cannot put its download in place uses the one of the other window', async (t) => {
    await withoutCloudflared(t, (response) => response.end(PROGRAM), async (resolve, _requests, partial) => {
        // What Windows does when the other one got there first and is reading it.
        t.mock.method(fs.promises, 'rename', async (_from, to) => {
            fs.writeFileSync(to, PROGRAM);
            throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        });
        assert.equal(fs.readFileSync(await resolve(), 'utf8'), PROGRAM);
        assert.deepEqual(partial(), []);
    });
});
