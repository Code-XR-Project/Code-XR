import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SHUTDOWN_GRACE_MS, settleWithin } from '../src/main/shutdown.ts';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('services stop before the IDE exits (O3, #505)', () => {
    it('waits for a slow service, through a failing and a throwing one', async () => {
        let flushed = false;
        const slowService = async (): Promise<string> => {
            await delay(150);
            flushed = true;
            return 'chats written';
        };
        const started = Date.now();
        const outcome = await settleWithin([
            slowService,
            () => Promise.reject(new Error('language server gone')),
            () => {
                throw new Error('sync');
            },
            () => undefined,
        ], 2000);
        assert.ok(Date.now() - started >= 140, 'did not return before the slow service finished');
        assert.equal(flushed, true);
        assert.equal(outcome.timedOut, false);
        assert.deepEqual(outcome.results.map((result) => result.status), ['fulfilled', 'rejected', 'rejected', 'fulfilled']);
        assert.deepEqual(outcome.results[0], { status: 'fulfilled', value: 'chats written' });
    });

    it('gives up at the cap on a service that never stops', async () => {
        const started = Date.now();
        const outcome = await settleWithin([() => new Promise(() => {}), () => delay(10)], 100);
        const elapsed = Date.now() - started;
        assert.ok(elapsed >= 90 && elapsed < 1000, `returned after ${elapsed} ms`);
        assert.equal(outcome.timedOut, true);
        assert.deepEqual(outcome.results.map((result) => result.status), ['pending', 'fulfilled']);
    });

    it('returns at once with nothing to stop, and caps within the core\'s three seconds', async () => {
        const outcome = await settleWithin([], 1000);
        assert.deepEqual(outcome, { results: [], timedOut: false });
        assert.ok(SHUTDOWN_GRACE_MS >= 2000 && SHUTDOWN_GRACE_MS < 3000);
    });
});
