import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { orderedInput, TERMINAL_INPUT_LIMIT } from '../src/bridge/orderedInput.ts';
import fs from 'node:fs';

/** A fake core: records each call and answers it only when told to, in any order. */
function fakeCore() {
    const calls: { id: number; data: string; answer: (error?: Error) => void }[] = [];
    const send = (id: number, data: string): Promise<unknown> => new Promise((resolve, reject) => {
        calls.push({ id, data, answer: (error) => (error ? reject(error) : resolve(null)) });
    });
    /** The nth call (it must have been made). */
    const call = (index: number) => {
        const made = calls[index];
        assert.ok(made, `call ${index} was not made (calls: ${JSON.stringify(calls.map((item) => item.data.slice(0, 20)))})`);
        return made;
    };
    return { calls, send, call };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('terminal input order (#489)', () => {
    it('sends the first input at once and holds the next until it is answered, then joins what waited', async () => {
        const core = fakeCore();
        const input = orderedInput(core.send);
        const typed = [...'echo x', '\r'].map((data) => input(1, data));
        assert.deepEqual(core.calls.map((call) => call.data), ['e'], 'the first keystroke goes out synchronously');
        core.call(0).answer();
        await settle();
        assert.deepEqual(core.calls.map((call) => call.data), ['e', 'cho x\r']);
        core.call(1).answer();
        await Promise.all(typed);
    });

    it('keeps terminals apart: one busy terminal does not hold another', async () => {
        const core = fakeCore();
        const input = orderedInput(core.send);
        void input(1, 'a');
        void input(2, 'b');
        void input(1, 'c');
        assert.deepEqual(core.calls.map((call) => [call.id, call.data]), [[1, 'a'], [2, 'b']]);
        core.call(0).answer();
        await settle();
        assert.deepEqual(core.calls.map((call) => [call.id, call.data]), [[1, 'a'], [2, 'b'], [1, 'c']]);
    });

    it('rejects the inputs of a refused call and still sends what came after', async () => {
        const core = fakeCore();
        const input = orderedInput(core.send);
        const first = input(1, 'a');
        const second = input(1, 'b');
        core.call(0).answer(new Error('Unknown terminal.'));
        await assert.rejects(first, /Unknown terminal/);
        await settle();
        assert.equal(core.call(1).data, 'b');
        core.call(1).answer();
        await second;
    });

    it('never joins past the core limit', async () => {
        const rust = fs.readFileSync(new URL('../src-tauri/src/terminal.rs', import.meta.url), 'utf8');
        assert.equal(TERMINAL_INPUT_LIMIT, Number(/MAX_INPUT_LENGTH: usize = ([\d_]+)/.exec(rust)?.[1]?.replaceAll('_', '')));
        const core = fakeCore();
        const input = orderedInput(core.send);
        const big = 'x'.repeat(TERMINAL_INPUT_LIMIT - 1);
        void input(1, 'a');
        void input(1, big);
        void input(1, 'yz');
        core.call(0).answer();
        await settle();
        assert.equal(core.call(1).data.length, TERMINAL_INPUT_LIMIT - 1);
        core.call(1).answer();
        await settle();
        assert.equal(core.call(2).data, 'yz');
    });

    it('starts again from an idle state once everything was answered', async () => {
        const core = fakeCore();
        const input = orderedInput(core.send);
        const done = input(1, 'a');
        core.call(0).answer();
        await done;
        void input(1, 'b');
        assert.equal(core.call(1).data, 'b', 'sent at once, not held behind a finished call');
    });
});
