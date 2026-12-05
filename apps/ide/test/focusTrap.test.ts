// #525 (O23): the shared focus trap of the guided tour and the edit review dialog.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trapTabTarget } from '../src/renderer/focusTrapModel.ts';

describe('trapTabTarget', () => {
    it('wraps from the last element to the first, and back with Shift', () => {
        assert.equal(trapTabTarget(3, 2, false), 0);
        assert.equal(trapTabTarget(3, 0, true), 2);
    });

    it('lets the browser move between the elements in the middle', () => {
        assert.equal(trapTabTarget(3, 0, false), null);
        assert.equal(trapTabTarget(3, 1, true), null);
    });

    it('brings a focus from outside back in at the end Tab enters from', () => {
        assert.equal(trapTabTarget(3, -1, false), 0);
        assert.equal(trapTabTarget(3, -1, true), 2);
    });

    it('keeps a lone element focused and does nothing with none', () => {
        assert.equal(trapTabTarget(1, 0, false), 0);
        assert.equal(trapTabTarget(1, 0, true), 0);
        assert.equal(trapTabTarget(0, -1, false), null);
    });
});

describe('the dialogs use it', () => {
    it('the edit review traps Tab, closes on Escape and gives the focus back', () => {
        const source = readFileSync(new URL('../src/renderer/agents/editReview.ts', import.meta.url), 'utf8');
        assert.match(source, /trapTab\(event, layer\)/);
        assert.match(source, /event\.key === 'Escape'/);
        assert.match(source, /returnFocus\.focus\(\)/);
        assert.match(source, /'aria-modal': 'true'/);
    });

    it('the tour card shares the same trap', () => {
        const source = readFileSync(new URL('../src/renderer/tour/tourView.ts', import.meta.url), 'utf8');
        assert.match(source, /trapTab\(event, card, list\)/);
    });
});
