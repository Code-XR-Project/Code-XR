import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_IPC_CHANNELS } from '../src/shared/api.ts';
import { NATIVE_IPC_CHANNELS } from '../src/shared/nativeChannels.ts';
import { RpcPeer } from '../src/sidecar/rpc.ts';
import * as tauriHost from '../src/sidecar/tauriHost.ts';
import { createNativeTerminalHost, listenToCoreTerminals } from '../src/sidecar/nativeTerminal.ts';
import { coreRecentFolders } from '../src/sidecar/nativeRecent.ts';

describe('Channels the Rust core answers (#485)', () => {
    it('lists the same channels in TypeScript and in src-tauri/src/native.rs, all of them in the contract', () => {
        const rust = fs.readFileSync(path.join(import.meta.dirname, '..', 'src-tauri', 'src', 'native.rs'), 'utf8');
        const block = /pub const NATIVE_CHANNELS: &\[&str\] = &\[([^\]]*)\];/.exec(rust)?.[1] ?? '';
        const inRust = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
        assert.ok(inRust.length > 10, 'native.rs lists its channels');
        assert.deepEqual([...inRust].sort(), [...NATIVE_IPC_CHANNELS].sort());
        assert.deepEqual([...NATIVE_IPC_CHANNELS].filter((channel) => !ALLOWED_IPC_CHANNELS.has(channel)), []);
        // Every native channel has an arm in the dispatcher.
        assert.deepEqual(inRust.filter((channel) => !rust.includes(`"${channel}" =>`)), []);
    });
});

describe('The sidecar\'s terminals on the Rust core (#485)', () => {
    it('starts a task terminal in the core and hears its output and exit, even when they come before the answer', async () => {
        const sent: { id?: number; method?: string; params?: Record<string, unknown> }[] = [];
        let peer: RpcPeer | null = null;
        peer = new RpcPeer({
            write: (line) => {
                const message = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
                sent.push(message);
                if (message.method === 'host.terminal.defaultProfile') {
                    queueMicrotask(() => peer?.receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { id: 'bash', name: 'bash', path: '/bin/bash', args: [], source: 'detected' } })));
                }
                if (message.method === 'host.terminal.spawn') {
                    queueMicrotask(() => {
                        // The core starts the pty first: its output and exit can overtake the answer.
                        peer?.receive(JSON.stringify({ jsonrpc: '2.0', method: 'terminal.output', params: { id: 7, data: 'build ok' } }));
                        peer?.receive(JSON.stringify({ jsonrpc: '2.0', method: 'terminal.exit', params: { id: 7, exitCode: 0 } }));
                        peer?.receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { id: 7, pid: 42, profile: { id: 'bash', name: 'bash', path: '/bin/bash', args: [], source: 'detected' }, cwd: '/work' } }));
                    });
                }
            },
        });
        tauriHost.attachCore(peer);
        listenToCoreTerminals(peer);
        const host = createNativeTerminalHost();
        const contents = new tauriHost.TauriWebContents('main-test');
        const heard: string[] = [];
        const exited = new Promise<number>((resolve) => {
            void host.runCommand(contents as never, 'npm run build', '/work', 80, 24, {
                onData: (data) => heard.push(data),
                onExit: (_id, code) => resolve(code),
            }).then((created) => {
                assert.deepEqual(created, { id: 7, profile: { id: 'bash', name: 'bash', path: '/bin/bash', args: [], source: 'detected' }, cwd: '/work' });
            });
        });
        assert.equal(await exited, 0);
        assert.deepEqual(heard, ['build ok']);
        const spawn = sent.find((message) => message.method === 'host.terminal.spawn');
        assert.equal(spawn?.params?.['window'], 'main-test');
        assert.deepEqual(spawn?.params?.['args'], ['-c', 'npm run build']);
        assert.equal(spawn?.params?.['env'], null);
        assert.throws(() => host.create(contents as never, null, 80, 24), /Rust core/);
        // #489: this side's own typing into a window's terminal goes to the core, as the renderer's does.
        host.input(contents as never, 7, 'x');
        host.kill(contents as never, 7);
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(sent.find((message) => message.method === 'host.terminal.input')?.params, { window: 'main-test', id: 7, data: 'x' });
        assert.deepEqual(sent.find((message) => message.method === 'host.terminal.kill')?.params, { window: 'main-test', id: 7 });
    });
});

describe('The recent folders kept by the Rust core (#485)', () => {
    it('changes the list through the core and answers membership from its last answer', async () => {
        let stored: string[] = ['/old'];
        const methods: string[] = [];
        let peer: RpcPeer | null = null;
        peer = new RpcPeer({
            write: (line) => {
                const message = JSON.parse(line) as { id: number; method: string; params?: { folder?: string } };
                methods.push(message.method);
                const folder = message.params?.folder ?? '';
                if (message.method === 'host.recent.add') {
                    stored = [folder, ...stored.filter((entry) => entry !== folder)];
                } else if (message.method === 'host.recent.remove') {
                    stored = stored.filter((entry) => entry !== folder);
                } else if (message.method === 'host.recent.clear') {
                    stored = [];
                }
                queueMicrotask(() => peer?.receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: stored })));
            },
        });
        tauriHost.attachCore(peer);
        const heard: (readonly string[])[] = [];
        const recent = coreRecentFolders((list) => heard.push(list));
        await recent.load();
        assert.deepEqual(recent.folders, ['/old']);
        await recent.add('/new');
        assert.ok(recent.has('/new') && recent.has('/old') && !recent.has('/other') && !recent.has(3));
        await recent.remove('/old');
        assert.deepEqual(recent.folders, ['/new']);
        await recent.clear();
        assert.deepEqual(recent.folders, []);
        assert.deepEqual(methods, ['host.recent.list', 'host.recent.add', 'host.recent.remove', 'host.recent.clear']);
        assert.equal(heard.length, 4);
    });
});
