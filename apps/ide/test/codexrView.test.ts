import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CODEXR_SECTIONS, parseCollapsed, serializeCollapsed } from '../src/renderer/codexr/codexrSections.ts';

describe('Code-XR view sections (#396)', () => {
    it('lists the six sections in order', () => {
        assert.deepEqual(CODEXR_SECTIONS.map((section) => section.title), ['Analyse', 'Scene', 'Servers', 'Active analyses', 'Settings', 'Python environment']);
    });

    it('folds only Settings the first time', () => {
        assert.deepEqual([...parseCollapsed(null)], ['settings']);
    });

    it('keeps what the person folded, and drops unknown ids', () => {
        assert.deepEqual([...parseCollapsed('["python","nope",3,"servers"]')].sort(), ['python', 'servers']);
        assert.deepEqual([...parseCollapsed('[]')], []);
    });

    it('falls back to the defaults on a broken value', () => {
        assert.deepEqual([...parseCollapsed('{oops')], ['settings']);
        assert.deepEqual([...parseCollapsed('{"a":1}')], ['settings']);
    });

    it('stores the folded sections in their own order', () => {
        assert.equal(serializeCollapsed(new Set(['python', 'analyse'])), '["analyse","python"]');
        assert.deepEqual([...parseCollapsed(serializeCollapsed(new Set(['scene'])))], ['scene']);
    });
});
