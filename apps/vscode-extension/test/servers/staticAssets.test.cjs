'use strict';

/** What the static server gives, and what it refuses: only its own folder. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { StaticAssetServer } = require(path.resolve(__dirname, '..', '..', 'out', 'core', 'server', 'http', 'staticAssets.js'));

test('a folder beside the served one is refused, also when its name starts the same', async (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-static-'));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    for (const folder of ['analysis', 'analysis-old']) {
        fs.mkdirSync(path.join(base, folder));
        fs.writeFileSync(path.join(base, folder, 'data.json'), '{}');
    }
    const assets = new StaticAssetServer({ staticRoot: path.join(base, 'analysis'), port: 0 });
    const server = http.createServer((request, response) => { void assets.serveStaticFile(request, response, request.url); }).listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise((resolve) => server.once('listening', resolve));
    const status = (url) => new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: server.address().port, path: url, agent: false }, (response) => { response.resume(); resolve(response.statusCode); }).on('error', reject);
    });
    assert.equal(await status('/data.json'), 200);
    assert.equal(await status('/..%2fanalysis-old/data.json'), 403);
    assert.equal(await status('/..%2f..%2fetc/passwd'), 403);
});
