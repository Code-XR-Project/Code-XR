'use strict';

/**
 * The scene libraries a host may serve itself (core/server/http/
 * localSceneLibraries.ts, Code-XR IDE #483). Off by default: the extension's
 * pages keep loading the CDNs byte for byte and the route does not exist.
 * Once a host turns it on, pages sent to this machine point at the route,
 * which serves the vendored copies; pages sent through the tunnel do not.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const VENDOR = path.join(projectRoot, 'test', 'vendor', 'scene-libraries');
const ROUTE = '/__codexr/scene-libraries/';
const PAGE = '<script src="https://aframe.io/releases/1.7.1/aframe.min.js"></script><a href="https://example.org/">x</a>';

function getFreePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

function get(port, pathname, headers = {}) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: pathname, headers }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => resolve({ status: response.statusCode, type: response.headers['content-type'], body: Buffer.concat(chunks) }));
        }).on('error', reject);
    });
}

test('local scene libraries: off by default, then served and rewritten for this machine only', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-local-libraries-'));
    fs.writeFileSync(path.join(root, 'scene.html'), PAGE);
    const port = await getFreePort();
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const libraries = requireOut('core/server/http/localSceneLibraries.js');
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: root });
            await server.start();
            try {
                assert.equal(libraries.localSceneLibrariesEnabled(), false);
                assert.equal((await get(port, '/scene.html')).body.toString('utf8'), PAGE);
                assert.equal((await get(port, `${ROUTE}aframe-1.7.1.min.js`)).status, 404);

                libraries.setLocalSceneLibraries(VENDOR);
                const local = (await get(port, '/scene.html')).body.toString('utf8');
                assert.equal(local, `<script src="${ROUTE}aframe-1.7.1.min.js"></script><a href="https://example.org/">x</a>`);
                const aframe = await get(port, `${ROUTE}aframe-1.7.1.min.js`);
                assert.equal(aframe.status, 200);
                assert.equal(aframe.type, 'application/javascript; charset=utf-8');
                assert.ok(aframe.body.length > 100000);
                assert.equal((await get(port, `${ROUTE}README.md`)).status, 404);
                assert.equal((await get(port, `${ROUTE}..%2Fscene.html`)).status, 404);

                // Through the Cloudflare tunnel nothing changes: a guest without the
                // room's cookie is not served at all, and the route is never there for it.
                assert.equal((await get(port, '/scene.html', { 'cf-connecting-ip': '198.51.100.7' })).status, 404);
                assert.equal((await get(port, `${ROUTE}aframe-1.7.1.min.js`, { 'cf-connecting-ip': '198.51.100.7' })).status, 404);
            } finally {
                libraries.setLocalSceneLibraries(null);
                await server.stop();
            }
        });
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
