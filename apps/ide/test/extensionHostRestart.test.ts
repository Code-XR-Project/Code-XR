import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { ExtensionHostManager } from '../src/main/extensions/extensionHostManager.ts';
import type { ExtensionsService } from '../src/main/extensions/extensionsService.ts';
import type { WebContents } from '../src/main/host/desktop.ts';
import type { IpcHandle } from '../src/main/ipcHandle.ts';
import { HOST_METHODS, MAIN_METHODS, type HostUiEvent } from '../src/shared/extensionHostProtocol.ts';
import { EXTENSION_IPC_CHANNELS } from '../src/shared/extensions.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-host-restart-'));
// The bundled main process is CommonJS; the desktop seam asks for its folder.
Object.assign(globalThis, { __dirname: base });
// The host is forked with this process's flags, whose paths are relative to the IDE's folder.
process.execArgv.length = 0;
after(() => fs.rmSync(base, { recursive: true, force: true }));

/** An extension host that registers one provider when it starts and takes a moment to stop. */
const hostScript = path.join(base, 'host.cjs');
fs.writeFileSync(hostScript, `
process.on('message', ({ kind, id, method }) => {
    const answer = () => kind === 'req' && process.send({ kind: 'res', id, ok: true, result: null });
    if (method === '${HOST_METHODS.init}') {
        process.send({ kind: 'evt', method: '${MAIN_METHODS.registerProvider}', params: [{ handle: 1, kind: 'hover', selector: [] }] });
    }
    if (method === '${HOST_METHODS.shutdown}') {
        setTimeout(() => { answer(); setTimeout(() => process.exit(0), 50); }, 1500);
        return;
    }
    answer();
});
`);

function fakeContents(events: string[]): WebContents {
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
        id: 9001,
        isDestroyed: () => false,
        send: (_channel: string, event: HostUiEvent) => {
            if (event.type === 'notify') {
                events.push(event.notification.kind);
            }
        },
    }) as unknown as WebContents;
}

describe('restarting the extension host', () => {
    it('keeps the providers of the new host when two restarts overlap (two extensions changed in a row)', async () => {
        const events: string[] = [];
        const contents = fakeContents(events);
        const extension = { location: base, manifest: { id: 'a.b', main: 'index.js', raw: {}, activationEvents: [], contributes: {}, extensionDependencies: [] } };
        const service = {
            store: { root: base },
            setActivationSource: () => undefined,
            onDidChange: () => undefined,
            enabled: () => [extension],
            mayRun: () => true,
            notify: () => undefined,
        } as unknown as ExtensionsService;
        const manager = new ExtensionHostManager({ service, hostScript, isDevelopment: false });
        let ready: (() => unknown) | undefined;
        manager.register(((channel: string, handler: (event: unknown) => unknown) => {
            if (channel === EXTENSION_IPC_CHANNELS.extensionsHostReady) {
                ready = () => handler({ sender: contents });
            }
        }) as unknown as IpcHandle);
        await ready?.();
        assert.deepEqual(events, ['providersReset', 'providerRegistered']);
        await Promise.all([manager.restart(contents, 'first change'), manager.restart(contents, 'second change')]);
        assert.equal(events.at(-1), 'providerRegistered', events.join(', '));
        await manager.stop(contents.id);
        assert.equal(events.at(-1), 'providersReset', 'without a new host the providers go');
    });

    it('tells the caller of a command that the host ended while it started, instead of never answering', async () => {
        const dying = path.join(base, 'dying.cjs');
        fs.writeFileSync(dying, 'process.on("message", () => setTimeout(() => process.exit(3), 200));');
        const contents = fakeContents([]);
        const extension = { location: base, manifest: { id: 'a.b', main: 'index.js', raw: {}, activationEvents: [], contributes: {}, extensionDependencies: [] } };
        const service = {
            store: { root: base }, setActivationSource: () => undefined, onDidChange: () => undefined, enabled: () => [extension], mayRun: () => true, notify: () => undefined,
        } as unknown as ExtensionsService;
        const manager = new ExtensionHostManager({ service, hostScript: dying, isDevelopment: false });
        const calls = new Map<string, (...args: unknown[]) => unknown>();
        manager.register(((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
            calls.set(channel, (...args) => handler({ sender: contents }, ...args));
        }) as unknown as IpcHandle);
        const started = calls.get(EXTENSION_IPC_CHANNELS.extensionsHostReady)?.();
        await assert.rejects(async () => calls.get(EXTENSION_IPC_CHANNELS.extensionsExecuteCommand)?.('a.command', []), /extension host/);
        await started;
        await manager.stop(contents.id);
    });
});
