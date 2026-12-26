import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createIpcCalls, newPageId } from '../src/bridge/ipcCalls.ts';
import { ALLOWED_IPC_CHANNELS, IPC_CHANNELS, IPC_EVENTS } from '../src/shared/api.ts';

interface Sent {
    readonly command: string;
    readonly payload: { channel: string; args: unknown[]; page: string; seq: number };
    answer(value: unknown): void;
    fail(error: Error): void;
}

/** A fake core: records each invoke and answers only when told to, in any order. */
function fakeTauri() {
    const sent: Sent[] = [];
    const invoke = (command: string, args?: Record<string, unknown>): Promise<unknown> => new Promise((resolve, reject) => {
        sent.push({ command, payload: args as Sent['payload'], answer: resolve, fail: reject });
    });
    return { sent, invoke };
}

/**
 * What the core does with the stamps (src-tauri/src/call_order.rs, whose unit tests check
 * it on the async runtime): hands calls on by sequence number, whatever order they arrive in.
 */
function handOnInOrder(arrived: readonly Sent[]): string[] {
    const byPage = new Map<string, Sent[]>();
    for (const call of arrived) {
        byPage.set(call.payload.page, [...(byPage.get(call.payload.page) ?? []), call]);
    }
    return [...byPage.values()].flatMap((calls) => [...calls].sort((a, b) => a.payload.seq - b.payload.seq).map((call) => call.payload.channel));
}
import { errorText } from '../src/shared/errorText.ts';

describe('IPC call order (#497)', () => {
    it('stamps back-to-back calls synchronously, in the order they are made, with one page id', () => {
        const tauri = fakeTauri();
        const calls = createIpcCalls(tauri.invoke, 'page-a');
        void calls.invoke('theme:set', 'dark');
        void calls.invoke('theme:set', 'light');
        void calls.send('webview:eval-result', [{ id: 'x' }]);
        void calls.invoke('keybindings:get');
        // All four went out before any await: the numbers follow the calls, not the answers.
        assert.deepEqual(tauri.sent.map((call) => call.command), ['codexr_ipc', 'codexr_ipc', 'codexr_ipc', 'codexr_ipc']);
        assert.deepEqual(tauri.sent.map((call) => [call.payload.channel, call.payload.seq, call.payload.page]), [
            ['theme:set', 0, 'page-a'],
            ['theme:set', 1, 'page-a'],
            ['webview:eval-result', 2, 'page-a'],
            ['keybindings:get', 3, 'page-a'],
        ]);
        assert.deepEqual(tauri.sent[1]?.payload.args, ['light']);
    });

    it('back-to-back calls that arrive reversed are handed on in send order, and each gets its own answer, whatever finishes first', async () => {
        const tauri = fakeTauri();
        const calls = createIpcCalls(tauri.invoke, 'page-a');
        const first = calls.invoke('theme:set', 'dark');
        const second = calls.invoke('theme:set', 'light');
        assert.deepEqual(handOnInOrder([...tauri.sent].reverse()), ['theme:set', 'theme:set']);
        const order = [...tauri.sent].reverse().sort((a, b) => a.payload.seq - b.payload.seq).map((call) => call.payload.args[0]);
        assert.deepEqual(order, ['dark', 'light'], 'the core hands on dark, then light');
        // The second finishes first: answers are not held back by the order.
        tauri.sent[1]?.answer('light applied');
        assert.equal(await second, 'light applied');
        tauri.sent[0]?.answer('dark applied');
        assert.equal(await first, 'dark applied');
    });

    it('a reloaded page numbers from zero under a new id, so it never waits for the old page', () => {
        const tauri = fakeTauri();
        const old = createIpcCalls(tauri.invoke, newPageId());
        void old.invoke('a');
        void old.invoke('b');
        const reloaded = createIpcCalls(tauri.invoke, newPageId());
        void reloaded.invoke('c');
        assert.equal(tauri.sent[2]?.payload.seq, 0);
        assert.notEqual(tauri.sent[2]?.payload.page, tauri.sent[0]?.payload.page);
        assert.match(tauri.sent[0]?.payload.page ?? '', /^[0-9a-f]{32}$/);
    });

    it('an argument that cannot be encoded takes no number, so the core never waits for a call that was not sent', async () => {
        const tauri = fakeTauri();
        const calls = createIpcCalls(tauri.invoke, 'page-a');
        const cyclic: { self?: unknown } = {};
        cyclic.self = cyclic;
        await assert.rejects(calls.invoke('bad', cyclic), /circular|cyclic|stack/i);
        void calls.invoke('good');
        assert.deepEqual(tauri.sent.map((call) => [call.payload.channel, call.payload.seq]), [['good', 0]]);
    });

    it('a refused call rejects with the reason alone, whatever way it is shown (IDE-B3, #579)', async () => {
        const tauri = fakeTauri();
        const calls = createIpcCalls(tauri.invoke, 'page-a');
        const call = calls.invoke('workspace:current');
        tauri.sent[0]?.fail('Refused.' as unknown as Error); // the core's rejections are strings
        const error = await call.then(() => null, (reason: unknown) => reason);
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'Refused.');
        assert.equal(errorText(error), 'Refused.');
        const other = calls.invoke('workspace:current');
        tauri.sent[1]?.fail(new Error('No folder.'));
        await assert.rejects(other, { message: 'No folder.' });
    });
});

describe('scene freshness calls and events (O10, #512)', () => {
    it('are declared, allowed, and stamped like any call', async () => {
        for (const channel of [IPC_CHANNELS.analysisReloadScene, IPC_CHANNELS.analysisRerunScene, IPC_CHANNELS.analysisSetFollowsChanges]) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        assert.equal(IPC_EVENTS.analysisSceneUpdated, 'codexr:analysis:scene-updated');
        assert.equal(IPC_EVENTS.analysisSceneLoad, 'codexr:analysis:scene-load');
        // Events go main -> renderer only: never something the page can invoke.
        assert.equal(ALLOWED_IPC_CHANNELS.has(IPC_EVENTS.analysisSceneUpdated), false);
        assert.equal(ALLOWED_IPC_CHANNELS.has(IPC_EVENTS.analysisSceneLoad), false);
        const tauri = fakeTauri();
        const calls = createIpcCalls(tauri.invoke, 'page');
        const reload = calls.invoke(IPC_CHANNELS.analysisReloadScene);
        const follow = calls.invoke(IPC_CHANNELS.analysisSetFollowsChanges, true);
        assert.deepEqual(tauri.sent.map((sent) => [sent.payload.channel, sent.payload.seq]), [[IPC_CHANNELS.analysisReloadScene, 0], [IPC_CHANNELS.analysisSetFollowsChanges, 1]]);
        tauri.sent[1]?.answer(true);
        tauri.sent[0]?.answer('timeout');
        assert.equal(await reload, 'timeout');
        assert.equal(await follow, true);
    });
});

describe('per-hunk review calls (O19, #521)', () => {
    it('are declared, allowed, and carry the chat, the path and the hunk ids', async () => {
        assert.equal(IPC_CHANNELS.keepHunks, 'codexr:agent-sessions:keep-hunks');
        assert.equal(IPC_CHANNELS.undoHunks, 'codexr:agent-sessions:undo-hunks');
        assert.ok(ALLOWED_IPC_CHANNELS.has(IPC_CHANNELS.keepHunks));
        assert.ok(ALLOWED_IPC_CHANNELS.has(IPC_CHANNELS.undoHunks));
        const tauri = fakeTauri();
        const calls = createIpcCalls(tauri.invoke, 'page');
        const undo = calls.invoke(IPC_CHANNELS.undoHunks, 'chat-1', 'src/a.ts', ['1+1:1+2:abc']);
        assert.deepEqual(tauri.sent[0]?.payload.args, ['chat-1', 'src/a.ts', ['1+1:1+2:abc']]);
        tauri.sent[0]?.answer({ files: [], disabledReason: null });
        assert.deepEqual(await undo, { files: [], disabledReason: null });
    });
});
