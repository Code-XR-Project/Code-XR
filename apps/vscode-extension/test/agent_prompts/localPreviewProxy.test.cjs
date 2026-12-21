/**
 * #949 (M9): the extension's local preview proxy
 * (features/ai-agents/preview/localPreviewProxy.ts): the dev server through a
 * loopback port, HTML pages with the shared element picker as their first
 * script and without the headers that would block it or the panel's frame,
 * redirects kept on the proxy, WebSocket upgrades passed through.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const proxy = require('../../out/features/ai-agents/preview/localPreviewProxy.js');

function devServer() {
    const server = http.createServer((request, response) => {
        if (request.url === '/old') {
            response.writeHead(302, { location: `http://localhost:${server.address().port}/new?x=1` });
            response.end();
            return;
        }
        if (request.url === '/data.json') {
            response.writeHead(200, { 'content-type': 'application/json', 'x-frame-options': 'DENY' });
            response.end(JSON.stringify({ host: request.headers.host, encoding: request.headers['accept-encoding'] }));
            return;
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "script-src 'self'", 'x-frame-options': 'DENY' });
        response.end('<!doctype html><html><head><title>App</title></head><body><button>Save</button></body></html>');
    });
    server.tunnels = new Set();
    server.on('upgrade', (request, socket) => {
        server.tunnels.add(socket);
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
        socket.on('data', (chunk) => socket.write(chunk));
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function get(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (response) => {
            let body = '';
            response.on('data', (chunk) => { body += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
        }).on('error', reject);
    });
}

test('the script goes first in the page, and the helpers keep addresses on the right server', () => {
    assert.equal(proxy.injectScript('<html><head><title>x</title></head></html>', 'a()'), '<html><head><script>a()</script><title>x</title></head></html>');
    assert.equal(proxy.injectScript('<HTML lang="en"><body></body></HTML>', 'a()'), '<HTML lang="en"><script>a()</script><body></body></HTML>');
    assert.equal(proxy.injectScript('<p>bare</p>', 'x("</script>")'), '<script>x("<\\/script>")</script><p>bare</p>');
    assert.equal(proxy.rewriteLocation('/login?next=/', 'http://localhost:3000/', 'http://127.0.0.1:9999'), 'http://127.0.0.1:9999/login?next=/');
    assert.equal(proxy.rewriteLocation('https://auth.example.org/', 'http://localhost:3000/', 'http://127.0.0.1:9999'), 'https://auth.example.org/');
    assert.equal(proxy.targetUrlOf('http://127.0.0.1:9999/settings?a=1#b', 'http://localhost:3000'), 'http://localhost:3000/settings?a=1#b');
    assert.match(proxy.proxiedPickerScript(), /window\.parent\.postMessage\(\{ type: "codexr-page-picker", message \}, '\*'\)/);
    assert.match(proxy.proxiedPickerScript(), /event\.source !== window\.parent/);
});

test('the proxy refuses a dev server that is not on this computer', async () => {
    await assert.rejects(proxy.startLocalPreviewProxy('http://example.org:3000/'), /Only pages on this computer/);
});

test('the proxy serves the dev server, injects the picker into HTML only and passes WebSockets through', async () => {
    const server = await devServer();
    const port = server.address().port;
    const preview = await proxy.startLocalPreviewProxy(`http://localhost:${port}/`);
    try {
        assert.match(preview.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        const page = await get(`${preview.origin}/`);
        assert.equal(page.status, 200);
        assert.match(page.body, /^<!doctype html><html><head><script>\(\(\) => \{/);
        assert.match(page.body, /<button>Save<\/button>/);
        assert.equal(page.headers['content-security-policy'], undefined);
        assert.equal(page.headers['x-frame-options'], undefined);
        const data = await get(`${preview.origin}/data.json`);
        assert.deepEqual(JSON.parse(data.body), { host: `localhost:${port}`, encoding: 'identity' });
        assert.equal(data.headers['x-frame-options'], 'DENY', 'only HTML pages lose their headers');
        const moved = await get(`${preview.origin}/old`);
        assert.equal(moved.status, 302);
        assert.equal(moved.headers.location, `${preview.origin}/new?x=1`);

        const echoed = await new Promise((resolve, reject) => {
            const socket = net.connect(Number(new URL(preview.origin).port), '127.0.0.1', () => {
                socket.write('GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
            });
            let text = '';
            socket.on('data', (chunk) => {
                text += chunk;
                if (/101 Switching/.test(text) && !text.includes('ping')) { socket.write('ping'); }
                if (text.includes('ping')) { socket.destroy(); resolve(text); }
            });
            socket.on('error', reject);
        });
        assert.match(echoed, /101 Switching Protocols[\s\S]*ping/);
    } finally {
        await preview.close();
        server.closeAllConnections();
        server.tunnels.forEach((socket) => socket.destroy());
        await new Promise((done) => server.close(done));
    }
});
