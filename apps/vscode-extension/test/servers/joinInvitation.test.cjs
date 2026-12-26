/**
 * SRV-10: entering somebody else's session from VS Code ("Join a remote
 * Code-XR session"): the link, the six-digit code with its second chances, the
 * browser that opens, and the profile that follows the guest until the
 * extension closes. Against a real server; the tunnel is a host name.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const TUNNEL = 'some-words.trycloudflare.com';
const ORIGIN = `https://${TUNNEL}`;

const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/** What the tunnel does with a request: it reaches the server with the public name and the guest's address. */
function throughTunnel(port, asked) {
    return (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
        const target = new URL(url);
        assert.equal(target.host, TUNNEL, 'nothing else is asked');
        const request = http.request({ host: '127.0.0.1', port, path: target.pathname, method, agent: false, headers: { ...headers, host: TUNNEL, 'cf-connecting-ip': '203.0.113.7' } }, (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => { text += chunk; });
            response.on('end', () => {
                asked.push([method, target.pathname, response.statusCode]);
                resolve({ ok: response.statusCode < 300, status: response.statusCode, json: async () => JSON.parse(text) });
            });
        }).once('error', reject);
        request.end(body);
    });
}

async function withHost(body) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-join-'));
    const fake = createFakeVscode();
    const { fetch } = globalThis;
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { HttpServer } = requireOut('core/server/httpServer.js');
            const { ServerControl } = requireOut('core/server/serverControl.js');
            const { CollaborationProfileManager } = requireOut('core/collaboration/collaborationProfileManager.js');
            const { RemoteAccessManager } = requireOut('core/remote-access/remoteAccessManager.js');
            const context = fakeExtensionContext({ root });
            ServerControl.initialize(context);
            const profiles = CollaborationProfileManager.initialize(context);
            const port = await freePort();
            const server = new HttpServer({ port, host: '127.0.0.1', staticRoot: root, extensionContext: context });
            await server.start();
            const authority = server.getRemoteSessionAuthority();
            const codes = [];
            authority.onPairingRequest((event) => codes.push(event));
            const asked = [];
            globalThis.fetch = throughTunnel(port, asked);
            // The person: each prompt is answered by the next function, or left empty.
            const prompts = [];
            const answers = [];
            fake.vscode.window.showInputBox = async (options) => {
                prompts.push({ title: options.title, prompt: options.prompt });
                return answers.shift()?.(options);
            };
            const manager = RemoteAccessManager.initialize(context);
            try {
                await body({ fake, manager, profiles, server, authority, codes, asked, prompts, answers, invitation: `${ORIGIN}/join?invite=${server.createInvitation()}` });
            } finally {
                manager.dispose();
                await server.stop();
            }
        });
    } finally {
        globalThis.fetch = fetch;
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const WRONG = (codes) => (codes.at(-1).code === '111111' ? '222222' : '111111');

test('a guest enters with a code, gets another try after a wrong one, and is known by their profile', async () => {
    await withHost(async ({ fake, manager, profiles, authority, codes, asked, prompts, answers, invitation }) => {
        await profiles.updateProfile({ identityMode: 'custom', customName: 'Ana', avatarId: 'auto' });
        answers.push(
            () => invitation,
            ({ validateInput }) => {
                assert.deepEqual([validateInput('12345'), validateInput('123456')], ['Enter exactly six digits.', undefined]);
                return WRONG(codes);
            },
            () => authority.regeneratePairingCode(codes.at(-1).requestId).code,
        );
        await manager.joinInvitation();

        assert.equal(codes[0].displayName, 'Ana');
        assert.equal(prompts.length, 3);
        assert.deepEqual(prompts[0], { title: 'Join Remote Session', prompt: 'Paste the invitation link generated by Code-XR.' });
        assert.deepEqual(prompts[1], { title: 'Pairing code', prompt: 'Enter the six-digit code that Code-XR shows to the host.' });
        assert.match(prompts[2].prompt, /Ask the host to generate a new code, then enter it here\.$/);
        assert.equal(fake.openedExternal.length, 1);
        assert.match(String(fake.openedExternal[0]), new RegExp(`^${ORIGIN}/api/remote/browser\\?token`));
        assert.deepEqual(fake.messages.map(({ kind, message }) => [kind, message]), [['info', 'Remote session paired and opened with this Code-XR profile.']]);

        // Their profile goes on following them, and stops with the extension.
        asked.length = 0;
        await profiles.updateProfile({ identityMode: 'custom', customName: 'Ana Maria', avatarId: 'auto' });
        for (let i = 0; i < 100 && !asked.length; i += 1) {
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        assert.deepEqual(asked, [['PUT', '/api/remote/profile', 200]]);
        manager.dispose();
        await profiles.updateProfile({ identityMode: 'custom', customName: 'Eva', avatarId: 'auto' });
        await new Promise((resolve) => { setTimeout(resolve, 100); });
        assert.equal(asked.length, 1);
    });
});

test('what is not a link of Code-XR is refused before anything is asked, and leaving a prompt empty ends it', async () => {
    await withHost(async ({ fake, manager, asked, prompts, answers, invitation }) => {
        const token = new URL(invitation).searchParams.get('invite');
        await assert.rejects(manager.joinInvitation('not a link'), /The invitation link is not valid\./);
        for (const wrong of [`http://${TUNNEL}/join?invite=${token}`, `https://example.com/join?invite=${token}`, `${ORIGIN}/?invite=${token}`, `${ORIGIN}/join?invite=${token.slice(0, 9)}`]) {
            await assert.rejects(manager.joinInvitation(wrong), /The link is not a valid Code-XR temporary invitation\./, wrong);
        }
        await manager.joinInvitation();
        assert.equal(prompts.length, 1);
        assert.deepEqual(asked, []);

        await manager.joinInvitation(`  ${invitation}\n`);
        assert.deepEqual([prompts.length, answers.length], [2, 0], 'a link that is given is not asked for');
        assert.deepEqual(asked, [['POST', '/api/remote/pair/request', 202]]);
        assert.deepEqual([fake.openedExternal, fake.messages], [[], []]);
    });
});

test('an invitation that ended, and too many wrong codes, say so', async () => {
    await withHost(async ({ fake, manager, codes, server, prompts, answers, invitation }) => {
        answers.push(...Array.from({ length: 6 }, () => () => WRONG(codes)));
        await assert.rejects(manager.joinInvitation(invitation), { message: 'Too many invalid pairing codes. Ask the host for a new invitation.' });
        assert.equal(prompts.length, 5);
        assert.equal(fake.openedExternal.length, 0);
        server.getRemoteSessionAuthority().revokeRemote();
        await assert.rejects(manager.joinInvitation(invitation), { message: 'Resource not found' });
        assert.equal(codes.length, 1);
    });
});

test('#1377 a link whose tunnel ended says so, not what the answer broke', async () => {
    await withHost(async ({ manager, invitation }) => {
        const ended = { message: 'The link does not answer. The host may have stopped sharing: ask them for a new one.' };
        globalThis.fetch = async () => ({ ok: false, status: 530, json: async () => JSON.parse('<!DOCTYPE html>') });
        await assert.rejects(manager.joinInvitation(invitation), ended);
        globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
        await assert.rejects(manager.joinInvitation(invitation), ended);
    });
});
