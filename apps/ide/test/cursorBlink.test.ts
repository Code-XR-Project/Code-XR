import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCursorBlinker, CURSOR_BLINK_HALF_PERIOD_MS } from '../src/renderer/terminal/cursorBlink.ts';

function fakeTimers() {
    const intervals = new Map<number, { callback: () => void; ms: number }>();
    let next = 1;
    return {
        intervals,
        setInterval(callback: () => void, ms: number): number {
            intervals.set(next, { callback, ms });
            return next++;
        },
        clearInterval(handle: unknown): void {
            intervals.delete(handle as number);
        },
        tick(): void {
            for (const { callback } of [...intervals.values()]) {
                callback();
            }
        },
    };
}

describe('terminal cursor blink', () => {
    it('blinks every half second like the step-end animation, starting visible', () => {
        const timers = fakeTimers();
        const phases: boolean[] = [];
        const blinker = createCursorBlinker((visible) => phases.push(visible), timers);
        blinker.restart();
        assert.deepEqual([...timers.intervals.values()].map((entry) => entry.ms), [CURSOR_BLINK_HALF_PERIOD_MS]);
        timers.tick();
        timers.tick();
        timers.tick();
        assert.deepEqual(phases, [false, true, false]);
    });

    it('restarts visible with one timer when the cursor is drawn again', () => {
        const timers = fakeTimers();
        const phases: boolean[] = [];
        const blinker = createCursorBlinker((visible) => phases.push(visible), timers);
        blinker.restart();
        timers.tick();
        blinker.restart();
        assert.equal(timers.intervals.size, 1);
        assert.deepEqual(phases, [false, true]);
    });

    it('stops visible, with no timer left (unfocused or hidden)', () => {
        const timers = fakeTimers();
        const phases: boolean[] = [];
        const blinker = createCursorBlinker((visible) => phases.push(visible), timers);
        blinker.restart();
        timers.tick();
        blinker.stop();
        assert.equal(timers.intervals.size, 0);
        assert.equal(blinker.running, false);
        assert.deepEqual(phases, [false, true]);
    });
});
