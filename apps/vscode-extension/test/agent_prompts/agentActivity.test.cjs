const test = require('node:test');
const assert = require('node:assert/strict');
const { formatAgentCost, parseAgentCost, shouldNotifySystem } = require('../../out/core/agent-prompts/agentActivity.js');

// #523: the cost meter and the system-notification decision live in the core so this extension's chat can reuse them (the IDE tests them in depth).
test('the core formats a reported cost and decides when an agent event deserves a system notification (#523)', () => {
    assert.equal(formatAgentCost(parseAgentCost({ amount: 0.42, currency: 'USD' }), 'en-US'), '$0.42');
    assert.equal(formatAgentCost(parseAgentCost(undefined)), undefined);
    assert.equal(shouldNotifySystem({ type: 'permission' }, false, true), 'approval');
    assert.equal(shouldNotifySystem({ type: 'turn-end', stopReason: 'end_turn' }, true, true), null);
    assert.equal(shouldNotifySystem({ type: 'turn-end', stopReason: 'error' }, false, false), null);
});
