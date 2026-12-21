// The XR performance benchmark's scenario list (#470, #621, #660). The first
// three are the Agent Flow scenarios every earlier before/after table used:
// changing them silently breaks the comparison with those numbers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SCENARIOS, OPENERS } = require('../runners/run-xr-perf-benchmark.cjs');

test('the #621 Agent Flow scenarios stay first and unchanged', () => {
    assert.deepEqual(SCENARIOS.slice(0, 3), [
        { id: 'paused', label: 'Session open, paused at its end', toggles: {}, play: false, seconds: 5 },
        { id: 'replay', label: 'Full replay from step 0', toggles: {}, play: true, seconds: 30 },
        { id: 'replay-all-layers', label: 'Full replay, heat + blast + rings on', toggles: { heat: true, blast: true, rings: true }, play: true, seconds: 30 },
    ]);
});

test('every scenario has a unique id and a page the bench can open (#660)', () => {
    const ids = SCENARIOS.map((scenario) => scenario.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const scenario of SCENARIOS) {
        assert.equal(typeof OPENERS[scenario.page || 'agent-flow'], 'function', scenario.id);
        assert.ok(scenario.seconds > 0, scenario.id);
    }
    assert.deepEqual(SCENARIOS.filter((s) => s.page === 'dependency').map((s) => s.smells), [false, true]);
    assert.deepEqual(SCENARIOS.filter((s) => s.page === 'forecast').map((s) => s.layer), ['weather', 'climate', 'knowledge', 'weather']);
});
