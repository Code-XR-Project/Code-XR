import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { electronCancelId, messageBoxRequest, messageBoxResult } from '../src/sidecar/messageBox.ts';
import { RpcPeer } from '../src/sidecar/rpc.ts';
import * as tauriHost from '../src/sidecar/tauriHost.ts';

/** A core that answers each host request with `answer(method, params)`; records what it was asked. */
function fakeCore(answer: (method: string, params: Record<string, unknown>) => unknown): { sent: { method: string; params: Record<string, unknown> }[]; peer: RpcPeer } {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    let peer: RpcPeer | null = null;
    peer = new RpcPeer({
        write: (line) => {
            const message = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
            if (!message.method) {
                return;
            }
            sent.push({ method: message.method, params: message.params ?? {} });
            if (message.id !== undefined) {
                const result = answer(message.method, message.params ?? {});
                queueMicrotask(() => peer?.receive(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: result ?? null })));
            }
        },
    });
    tauriHost.attachCore(peer);
    return { sent, peer };
}

describe('Message boxes on Tauri (#487)', () => {
    it('picks the cancel button as Electron does', () => {
        assert.equal(electronCancelId(['Save', 'Don\'t Save', 'Cancel'], undefined), 2);
        assert.equal(electronCancelId(['Yes', 'NO'], undefined), 1);
        assert.equal(electronCancelId(['Open', 'Later'], 0), 1);
        assert.equal(electronCancelId(['Open', 'Later'], undefined), 0);
        assert.equal(electronCancelId(['OK'], 0), 0);
    });

    it('passes every button, the default, the cancel button and the checkbox to the core', () => {
        const request = messageBoxRequest('main', {
            type: 'question', message: 'Share which screen?', buttons: ['Screen 1', 'Screen 2', 'Editor', 'Browser', 'Terminal', 'Cancel'],
            defaultId: 0, checkboxLabel: 'Share audio', checkboxChecked: true,
        });
        assert.deepEqual(request, {
            window: 'main', kind: 'question', title: 'Code-XR', message: 'Share which screen?', detail: null,
            buttons: ['Screen 1', 'Screen 2', 'Editor', 'Browser', 'Terminal', 'Cancel'],
            defaultId: 0, cancelId: 5, checkboxLabel: 'Share audio', checkboxChecked: true,
        });
        // Out-of-range ids fall back; no buttons is one OK.
        const bare = messageBoxRequest(null, { message: 'Hi', defaultId: 4, cancelId: 9 });
        assert.deepEqual([bare.buttons, bare.defaultId, bare.cancelId], [['OK'], null, 0]);
    });

    it('reads the answer, and treats a malformed one as the cancel button', () => {
        const request = messageBoxRequest(null, { message: 'M', buttons: ['a', 'b', 'c', 'd', 'Cancel'], checkboxChecked: true });
        assert.deepEqual(messageBoxResult(request, { response: 3, checkboxChecked: false }), { response: 3, checkboxChecked: false });
        assert.deepEqual(messageBoxResult(request, { response: 7 }), { response: 4, checkboxChecked: true });
        assert.deepEqual(messageBoxResult(request, null), { response: 4, checkboxChecked: true });
    });

    it('shows a five-button box through the core instead of answering Cancel', async () => {
        const { sent } = fakeCore((method) => (method === 'host.dialog.message' ? { response: 3, checkboxChecked: false } : null));
        const answer = await tauriHost.dialog.showMessageBox({ message: 'Pick', buttons: ['a', 'b', 'c', 'd', 'Cancel'] });
        assert.deepEqual(answer, { response: 3, checkboxChecked: false });
        assert.equal(sent[0]?.method, 'host.dialog.message');
        assert.equal((sent[0]?.params['buttons'] as string[]).length, 5);
    });
});
