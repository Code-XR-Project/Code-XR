import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { configValueLabel } from '../src/shared/agentSession.ts';

/** The agent's option pickers say which model the default runs (manual test 6-dic). */

describe('config option labels', () => {
    it('names the model the recommended default runs', () => {
        assert.equal(configValueLabel({ name: 'Default (recommended)', description: 'Opus 4.7' }), 'Default (recommended) - Opus 4.7');
        assert.equal(configValueLabel({ name: 'Default (recommended)', description: 'Use the default model (currently Sonnet 4.5) · $3/$15 per Mtok' }), 'Default (recommended) - Sonnet 4.5');
    });

    it('keeps a plain name when the description is long, missing or already in it', () => {
        assert.equal(configValueLabel({ name: 'Opus', description: 'Opus 4.7 for the most complex work, with a 1M context window' }), 'Opus');
        assert.equal(configValueLabel({ name: 'High' }), 'High');
        assert.equal(configValueLabel({ name: 'Sonnet 4.5', description: 'sonnet 4.5' }), 'Sonnet 4.5');
    });
});
