import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clampPercent } from '../src/renderer/progressPercent.ts';
import { stackLayout } from '../src/renderer/notificationStack.ts';

describe('clampPercent', () => {
    it('keeps a reported percentage between 0 and 100', () => {
        assert.equal(clampPercent(42), 42);
        assert.equal(clampPercent(-5), 0);
        assert.equal(clampPercent(140), 100);
    });

    it('treats a missing or invalid value as unknown (indeterminate bar)', () => {
        assert.equal(clampPercent(undefined), undefined);
        assert.equal(clampPercent(Number.NaN), undefined);
        assert.equal(clampPercent(Number.POSITIVE_INFINITY), undefined);
    });
});

describe('stackLayout (CI2)', () => {
    const plain = { pinned: false };
    const pinned = { pinned: true };

    it('shows everything up to the limit', () => {
        assert.deepEqual(stackLayout([plain, plain], false, 3), { hidden: [false, false], overflow: 0 });
    });

    it('folds the oldest plain toasts beyond the limit', () => {
        assert.deepEqual(stackLayout([plain, plain, plain, plain, plain], false, 3), { hidden: [true, true, false, false, false], overflow: 2 });
    });

    it('never folds a toast that waits for an answer', () => {
        assert.deepEqual(stackLayout([pinned, plain, plain, plain], false, 3), { hidden: [false, true, false, false], overflow: 1 });
    });

    it('shows them all once expanded', () => {
        assert.deepEqual(stackLayout([plain, plain, plain, plain], true, 3), { hidden: [false, false, false, false], overflow: 0 });
    });
});
