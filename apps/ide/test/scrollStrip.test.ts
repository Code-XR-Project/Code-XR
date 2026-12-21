import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { revealScrollLeft, stripFade } from '../src/renderer/scrollStripModel.ts';

describe('scroll strip (#854, #855)', () => {
    it('fades only the ends that hide entries', () => {
        assert.deepEqual(stripFade(0, 400, 400), { start: false, end: false });
        assert.deepEqual(stripFade(0, 600, 400), { start: false, end: true });
        assert.deepEqual(stripFade(100, 600, 400), { start: true, end: true });
        assert.deepEqual(stripFade(200, 600, 400), { start: true, end: false });
    });

    it('scrolls a focused entry clear of the fade, and leaves a visible one alone', () => {
        // Visible box 400 wide, fade 32.
        assert.equal(revealScrollLeft(0, 400, 100, 180, 32), null);
        // Under the right fade: scroll so its end sits 32 before the edge.
        assert.equal(revealScrollLeft(0, 400, 360, 440, 32), 72);
        // Under the left fade: scroll back, never below 0.
        assert.equal(revealScrollLeft(100, 400, 10, 90, 32), 78);
        assert.equal(revealScrollLeft(10, 400, -20, 60, 32), 0);
    });

    it('shrinks the margin for an entry wider than the room left beside it', () => {
        assert.equal(revealScrollLeft(0, 100, 50, 140, 32), 45);
    });
});
