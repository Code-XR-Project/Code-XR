/**
 * #1220: the local network's link of each server (core/server/lanLinks.ts):
 * real servers of the three kinds answer on this computer, and on the network
 * only to who has the link; the setting and the action close and open it, and
 * every place that shows or copies the address gives the link with its key.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');
const { templatesRoot } = require('../helpers/templatesRoot.cjs');

const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
    });
});
const ownAddress = Object.values(os.networkInterfaces()).flat().find((entry) => entry && entry.family === 'IPv4' && !entry.internal)?.address;
const LAN = [{ name: 'eth0', address: ownAddress }];

/** Status, headers and text; the error's code when nobody answers. */
const get = (url, headers = {}) => new Promise((resolve) => {
    (url.startsWith('https') ? https : http).get(url, { headers, agent: false, rejectUnauthorized: false }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
    }).on('error', (error) => resolve({ status: error.code, text: '' }));
});

const KINDS = [
    { certMode: 'http', certificate: 'none', load: (out) => out('core/server/httpServer.js').HttpServer },
    { certMode: 'https-default', certificate: 'generated', load: (out) => out('core/server/httpsDefaultServer.js').HttpsDefaultServer },
    { certMode: 'https-custom', certificate: 'own', load: (out) => out('core/server/httpsCustomServer.js').HttpsCustomServer },
];

for (const kind of KINDS) {
    test(`a ${kind.certMode} server answers the network only to who has the link, until it is closed`, async (t) => {
        if (!ownAddress) {
            t.skip('no network here');
            return;
        }
        const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-lan-'));
        try {
            await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
                const context = fakeExtensionContext({ root: storage });
                // Lowest first: each fresh copy binds to the ones before it.
                const { getServerBindHost } = requireOut('core/server/serverBindHost.js');
                const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
                const lan = requireOut('core/server/lanLinks.js');
                const Server = kind.load(requireOut);
                let opens = false;
                lan.serveNetworkByLink(() => opens);
                assert.equal(getServerBindHost(), '127.0.0.1');

                const { GeneratedHttpsCertificateManager } = requireOut('core/server/generatedHttpsCertificateManager.js');
                const pair = kind.certMode === 'https-custom' ? await new GeneratedHttpsCertificateManager(context).ensureDefaultCertificatePair() : {};
                const port = await freePort();
                const instance = new Server({ port, host: getServerBindHost(), staticRoot: templatesRoot(), extensionContext: context, ...pair });
                const url = await instance.start();
                const { id } = getActiveServerRegistry().registerServer({ port, url, launchMode: 'browser', certMode: kind.certMode, timestamp: Date.now(), serverInstance: instance });
                const server = getActiveServerRegistry().getServer(id);
                const protocol = kind.certMode === 'http' ? 'http' : 'https';
                const health = `${protocol}://${ownAddress}:${port}/health`;
                try {
                    await lan.openToLanAtLaunch(id);
                    assert.equal(server.lan, undefined, 'the setting is off');
                    assert.equal((await get(health)).status, 'ECONNREFUSED');
                    assert.equal((await get(`${protocol}://127.0.0.1:${port}/health`)).status, 200);

                    opens = true;
                    await lan.openToLanAtLaunch(id);
                    const link = await lan.openToLan(id, { addresses: LAN });
                    assert.equal(link.certificate, kind.certificate);
                    assert.match(link.url, new RegExp(`^${protocol}://${ownAddress.replaceAll('.', '\\.')}:${port}/[a-z2-9]{8}$`));
                    for (const path of ['/', '/health', '/api/status', '/index.html']) {
                        const refused = await get(`${protocol}://${ownAddress}:${port}${path}`);
                        assert.equal(refused.status, 403, path);
                        assert.equal(refused.text, 'This Code-XR scene opens only with its whole link or its QR code. Ask the person who shares it.');
                    }
                    const [cookie] = String((await get(link.url)).headers['set-cookie']).split(';');
                    assert.equal((await get(health, { cookie })).status, 200);

                    assert.equal((await lan.openToLan(id, { addresses: LAN })).url, link.url, 'asked again, the same link');
                    await lan.openAllToLan(false);
                    assert.equal(server.lan, undefined);
                    assert.equal((await get(health, { cookie })).status, 'ECONNREFUSED');
                    assert.notEqual((await lan.openToLan(id, { addresses: LAN })).url, link.url, 'the link that was given is worth nothing');
                    assert.equal((await get(health, { cookie })).status, 403);
                    await assert.rejects(lan.openToLan(id, { addresses: [] }), /not on any network/);
                } finally {
                    await instance.stop();
                }
                assert.equal((await get(health)).status, 'ECONNREFUSED', 'stopped with the server');
            });
        } finally {
            fs.rmSync(storage, { recursive: true, force: true });
        }
    });
}

/** Two scenes of this computer, and what a test does with them. */
async function withTwoServers(t, run) {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-lan-'));
    const servers = [];
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
            for (let index = 0; index < 2; index += 1) {
                const port = await freePort();
                const instance = new HttpServer({ port, host: '127.0.0.1', staticRoot: templatesRoot(), mainFile: path.join(storage, 'gone.html'), extensionContext: fakeExtensionContext({ root: storage }) });
                const url = await instance.start();
                servers.push({ instance, port, ...getActiveServerRegistry().registerServer({ port, url, launchMode: 'browser', certMode: 'http', timestamp: Date.now(), serverInstance: instance }) });
            }
            await run(requireOut('core/server/lanLinks.js'), servers);
        });
    } finally {
        await Promise.all(servers.map(({ instance }) => instance.stop()));
        fs.rmSync(storage, { recursive: true, force: true });
    }
}

test('#1360 off is the last word: a server that waited to be opened stays closed', async (t) => withTwoServers(t, async (lan, servers) => {
    const opening = lan.openAllToLan(true);
    await lan.openAllToLan(false);
    await opening;
    for (const { port } of servers) {
        assert.equal((await get(`http://${ownAddress}:${port}/health`)).status, 'ECONNREFUSED');
    }
}));

test('#1361 two scenes of one computer stay open in one browser, each with its own link', async (t) => withTwoServers(t, async (lan, servers) => {
    const jar = new Map();
    for (const { id } of servers) {
        const [cookie] = String((await get((await lan.openToLan(id, { addresses: LAN })).url)).headers['set-cookie']).split(';');
        jar.set(...cookie.split('='));
    }
    const cookie = [...jar].map((entry) => entry.join('=')).join('; ');
    for (const { port } of servers) {
        assert.equal((await get(`http://${ownAddress}:${port}/health`, { cookie })).status, 200);
    }
}));

test('#1364 a scene whose file is gone does not say where it was', async (t) => withTwoServers(t, async (lan, [{ id, port }]) => {
    const link = await lan.openToLan(id, { addresses: LAN });
    const [cookie] = String((await get(link.url)).headers['set-cookie']).split(';');
    const page = await get(`http://${ownAddress}:${port}/`, { cookie });
    assert.match(page.text, /gone\.html/);
    assert.ok(!page.text.includes(os.tmpdir()) && !page.text.includes(templatesRoot()));
}));

test('SRV-11: a custom server that fell back to the certificate Code-XR makes says so in its link', async (t) => {
    if (!ownAddress) {
        t.skip('no network here');
        return;
    }
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-lan-'));
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { HttpsCustomServer } = requireOut('core/server/httpsCustomServer.js');
            const missing = path.join(storage, 'missing.pem');
            const instance = new HttpsCustomServer({
                port: await freePort(), host: '127.0.0.1', staticRoot: templatesRoot(),
                extensionContext: fakeExtensionContext({ root: storage }), certPath: missing, keyPath: missing,
            });
            await instance.start();
            try {
                assert.equal((await instance.openToNetwork('k7m2qxab', [ownAddress])).certificate, 'generated');
            } finally {
                await instance.stop();
            }
        });
    } finally {
        fs.rmSync(storage, { recursive: true, force: true });
    }
});

function makeServer(lan) {
    return { id: 'srv-1', port: 5555, url: 'https://localhost:5555', certMode: 'https-default', status: 'running', timestamp: Date.now(), metadata: {}, lan };
}

test('the tree and the details give the whole link, or say that it is closed', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { ActiveServerItemFactory } = requireOut('features/active-servers/views/activeServerItems.js');
        const { formatServerDetails } = requireOut('features/active-servers/views/serverDetailsFormat.js');
        const url = 'https://192.0.2.7:5555/k7m2qxab';
        const open = makeServer({ url, named: ['https://desk.example.org:5555/k7m2qxab'], others: [{ name: 'wlan0', address: '192.0.2.8', url: 'https://192.0.2.8:5555/k7m2qxab' }] });

        const [address] = ActiveServerItemFactory.createServerChildren(open, []);
        assert.deepEqual([address.label, address.description, address.command.command], ['Local network address', url, 'codeXR.activeServers.copyLanUrl']);
        const details = formatServerDetails(open);
        for (const shown of [url, 'desk.example.org:5555/k7m2qxab', '192.0.2.8:5555/k7m2qxab (wlan0)']) {
            assert.ok(details.includes(shown), shown);
        }

        const [closed] = ActiveServerItemFactory.createServerChildren(makeServer(), []);
        assert.deepEqual([closed.label, closed.command.command], ['Local network: closed', 'codeXR.activeServers.toggleLan']);
        assert.match(formatServerDetails(makeServer()), /Closed: only this computer/);
        const labels = (server) => ActiveServerItemFactory.createActionItems(server).map((item) => item.label);
        assert.ok(labels(open).includes('Close to the local network'));
        assert.ok(labels(makeServer()).includes('Open to the local network'));
    });
});
