'use strict';

/**
 * #19: the address a standalone headset opens, and the page VS Code shows it
 * on (features/active-servers/services/headsetPage.ts, core/xr/headsetQr.ts).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { headsetTarget, headsetPageHtml } = require('../../out/features/active-servers/services/headsetPage.js');
const { qrDrawing, qrSvgMarkup, qrTerminalText } = require('../../out/core/xr/headsetQr.js');

const INVITE = 'https://calm-river-42.trycloudflare.com/?invite=abc';
const LAN = 'https://192.168.1.20:3000/k7m2qxab';

test('a shared server sends the headset to its invitation link', () => {
    const server = { lan: { url: LAN }, remoteAccess: { status: 'shared', invitationUrl: INVITE, pendingRequests: 0 } };
    assert.deepEqual(headsetTarget(server), { kind: 'invitation', url: INVITE });
});

test('an HTTPS server not shared sends it to the local network link, key included', () => {
    assert.deepEqual(headsetTarget({ lan: { url: LAN } }), { kind: 'lan', url: LAN });
    assert.deepEqual(headsetTarget({ lan: { url: LAN }, remoteAccess: { status: 'starting', pendingRequests: 0 } }), { kind: 'lan', url: LAN });
});

test('a plain HTTP server, or one closed to the network, has no address a headset can use', () => {
    assert.deepEqual(headsetTarget({ lan: { url: 'http://192.168.1.20:3000/k7m2qxab' } }), { kind: 'none', closed: false });
    assert.deepEqual(headsetTarget({ remoteAccess: { status: 'shared', invitationUrl: 'http://evil', pendingRequests: 0 } }), { kind: 'none', closed: true });
    assert.match(headsetPageHtml({ kind: 'none', closed: true }, 'Demo', 'x:'), /Local network: closed/);
});

test('the page has no script, escapes the address and carries the QR code', () => {
    const page = headsetPageHtml({ kind: 'invitation', url: 'https://a.trycloudflare.com/?a=1&b=<x>' }, 'Demo "server"', 'vscode-resource:');
    assert.doesNotMatch(page, /<script/i);
    assert.match(page, /default-src 'none'/);
    assert.match(page, /a=1&#38;b=&#60;x&#62;/);
    assert.match(page, /Demo &#34;server&#34;/);
    assert.match(page, /<svg [^>]*role="img"/);
    assert.match(headsetPageHtml({ kind: 'none', closed: false }, 'Demo', 'vscode-resource:'), /Start Remote Access/);
});

test('the QR code keeps a 4-module quiet zone and the three finder patterns', () => {
    const drawing = qrDrawing(INVITE);
    const modules = drawing.size - 8;
    assert.equal((modules - 17) % 4, 0);
    assert.ok(drawing.path.startsWith('M4 4h1v1h-1z'));
    assert.ok(drawing.path.includes(`M${modules + 3} 4h1v1h-1z`));
    assert.ok(drawing.path.includes(`M4 ${modules + 3}h1v1h-1z`));
    assert.match(qrSvgMarkup(INVITE), new RegExp(`viewBox="0 0 ${drawing.size} ${drawing.size}"`));
});

test('#1148 the code for a terminal has the same modules, two rows a line, light ones drawn', () => {
    const text = qrTerminalText(LAN);
    const lines = text.split('\n');
    const { size, path } = qrDrawing(LAN);
    const count = size - 8;
    assert.deepEqual([lines.length, ...new Set(lines.map((line) => line.length))], [Math.ceil((count + 4) / 2), count + 4]);
    const dark = new Set();
    for (const [, x, y, width] of path.matchAll(/M(\d+)[ ,](\d+)h(\d+)/g)) {
        for (let at = 0; at < Number(width); at++) { dark.add(`${Number(x) + at - 4},${Number(y) - 4}`); }
    }
    assert.ok(dark.size > 100);
    for (let row = 0; row < count; row++) {
        for (let col = 0; col < count; col++) {
            const char = lines[Math.floor((row + 2) / 2)][col + 2];
            const light = (row + 2) % 2 === 0 ? '█▀'.includes(char) : '█▄'.includes(char);
            assert.equal(light, !dark.has(`${col},${row}`), `module ${col},${row}`);
        }
    }
});
