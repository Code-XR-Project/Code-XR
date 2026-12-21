import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decodeValue, encodeArgs, encodeValue } from '../src/shared/jsonCodec.ts';
import { LineSplitter, RpcPeer } from '../src/sidecar/rpc.ts';
import * as tauriHost from '../src/sidecar/tauriHost.ts';
import { buildContentSecurityPolicy } from '../src/main/security.ts';
import { guardWindowClose, reportUnsaved } from '../src/main/unsavedGuard.ts';
import fs from 'node:fs';

describe('Tauri walking skeleton (#480-#482)', () => {
    it('carries bytes and undefined across JSON both ways', () => {
        const value = { name: 'a.pdf', bytes: new Uint8Array([0, 1, 254, 255]), list: [new Uint8Array([7])], gone: undefined };
        const wire = JSON.parse(JSON.stringify(encodeValue(value))) as unknown;
        assert.deepEqual(wire, { name: 'a.pdf', bytes: { $bytes: 'AAH+/w==' }, list: [{ $bytes: 'Bw==' }] });
        assert.deepEqual(decodeValue(wire), { name: 'a.pdf', bytes: new Uint8Array([0, 1, 254, 255]), list: [new Uint8Array([7])] });
        const args = encodeArgs(['x', undefined, 3, undefined, undefined]);
        assert.deepEqual(args, ['x', { $undefined: true }, 3]);
        assert.deepEqual(decodeValue(JSON.parse(JSON.stringify(args))), ['x', undefined, 3]);
    });

    it('speaks JSON-RPC 2.0 over lines: requests both ways, notifications, errors', async () => {
        const written: string[] = [];
        const peer = new RpcPeer({ write: (line) => written.push(line) });
        peer.onRequest('ipc.invoke', (params) => ({ echoed: params }));
        peer.onRequest('fails', () => {
            throw new Error('nope');
        });
        const heard: unknown[] = [];
        peer.onNotification('window.event', (params) => heard.push(params));
        const splitter = new LineSplitter((line) => peer.receive(line));
        splitter.push(Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ipc.invoke","params":{"a":1}}\n{"jsonrpc":"2.0","method":"window.ev'));
        splitter.push(Buffer.from('ent","params":{"event":"loaded"}}\n{"jsonrpc":"2.0","id":2,"method":"fails"}\n'));
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(heard, [{ event: 'loaded' }]);
        assert.deepEqual(written.map((line) => JSON.parse(line) as { id: number }).sort((a, b) => a.id - b.id), [
            { jsonrpc: '2.0', id: 1, result: { echoed: { a: 1 } } },
            { jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'nope' } },
        ]);
        const answer = peer.request('host.clipboard.readText');
        const sent = JSON.parse(written.at(-1) ?? '{}') as { id: number; method: string };
        assert.equal(sent.method, 'host.clipboard.readText');
        peer.receive(JSON.stringify({ jsonrpc: '2.0', id: sent.id, result: 'copied' }));
        assert.equal(await answer, 'copied');
        const lost = peer.request('host.dialog.open');
        peer.close();
        await assert.rejects(lost, /core is gone/);
    });

    it('is the desktop seam: the services import the Tauri host itself', async () => {
        const seam = await import('../src/main/host/desktop.ts') as Record<string, unknown>;
        const host = tauriHost as Record<string, unknown>;
        for (const name of ['app', 'BrowserWindow', 'clipboard', 'dialog', 'ipcMain', 'Menu', 'nativeTheme', 'net', 'safeStorage', 'session', 'shell', 'webContents', 'WebContentsView']) {
            assert.ok(host[name] !== undefined, name);
            assert.equal(seam[name], host[name], name);
        }
    });

    it('adds only Tauri IPC origins to the CSP', () => {
        const base = buildContentSecurityPolicy();
        assert.match(base, /connect-src 'self';/);
        const tauri = buildContentSecurityPolicy({ extraConnectSources: ['ipc:', 'http://ipc.localhost'] });
        assert.match(tauri, /connect-src 'self' ipc: http:\/\/ipc\.localhost;/);
        assert.equal(tauri.replace(" ipc: http://ipc.localhost", ''), base);
    });

    it('a Tauri window with unsaved editors is not destroyed on close, and the session installs the guard (#575)', () => {
        const win = tauriHost.TauriBrowserWindow.adopt('close-guard-test');
        const destroyed: string[] = [];
        win.destroy = () => { destroyed.push(win.label); };
        guardWindowClose(win as never);
        reportUnsaved(win.webContents as never, 2);
        win.close();
        assert.deepEqual(destroyed, [], 'two unsaved editors: the close waits for the prompt');
        reportUnsaved(win.webContents as never, 0);
        win.close();
        assert.deepEqual(destroyed, ['close-guard-test'], 'nothing unsaved: it closes');
        const session = fs.readFileSync(new URL('../src/sidecar/session.ts', import.meta.url), 'utf8');
        assert.match(session, /guardWindowClose\(win\)/, 'the sidecar session guards the main window');
    });
});
