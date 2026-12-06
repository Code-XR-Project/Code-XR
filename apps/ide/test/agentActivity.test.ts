import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { agentNoticeKind, formatAgentCost, newAgentCost, parseAgentCost, shouldNotifySystem } from '@codexr/core/agent-prompts/agentActivity';
import { applySessionEvent, emptySession } from '../src/shared/agentSession.ts';
import { MAX_NOTICE_BODY, MAX_NOTICE_TITLE, parseSystemNotice } from '../src/main/agentSessions/systemNotices.ts';
import { SETTINGS, SYSTEM_NOTIFICATIONS_SETTING } from '../src/shared/settings.ts';

// #523 (O21): the cost an ACP agent reports and the system notifications of the agent chats.

describe('the reported cost (#523)', () => {
    it('reads usage_update.cost defensively', () => {
        assert.deepEqual(parseAgentCost({ amount: 0.42, currency: 'USD' }), { amount: 0.42, currency: 'USD' });
        assert.deepEqual(parseAgentCost({ amount: 3, currency: ' credits ' }), { amount: 3, currency: 'credits' });
        for (const bad of [null, undefined, 'x', {}, { amount: '1', currency: 'USD' }, { amount: Number.NaN, currency: 'USD' }, { amount: -0.1, currency: 'USD' }, { amount: 1, currency: '' }, { amount: 1, currency: 'x'.repeat(40) }]) {
            assert.equal(parseAgentCost(bad), undefined, JSON.stringify(bad));
        }
    });

    it('formats money with its currency and never invents a figure', () => {
        assert.equal(formatAgentCost({ amount: 0.42, currency: 'USD' }, 'en-US'), '$0.42');
        assert.equal(formatAgentCost({ amount: 0.42, currency: 'usd' }, 'en-US'), '$0.42');
        assert.equal(formatAgentCost({ amount: 12, currency: 'EUR' }, 'en-US'), '€12.00');
        assert.equal(formatAgentCost({ amount: 0.42, currency: 'EUR' }, 'es-ES'), '0,42 €');
        // A cheap session does not read as free.
        assert.equal(formatAgentCost({ amount: 0.0042, currency: 'USD' }, 'en-US'), '$0.0042');
        // Units that are not ISO 4217 money keep their name.
        assert.equal(formatAgentCost({ amount: 1234.5, currency: 'credits' }, 'en-US'), '1,234.5 credits');
        // Nothing reported: nothing shown (a subscription is not "$0.00").
        assert.equal(formatAgentCost(undefined), undefined);
        assert.equal(formatAgentCost(null), undefined);
    });

    it('counts only what a cumulative cost adds, and all of it after a restart', () => {
        assert.equal(newAgentCost(undefined, 0.3), 0.3);
        assert.equal(Math.round(newAgentCost(0.3, 0.5) * 100) / 100, 0.2);
        assert.equal(newAgentCost(0.5, 0.5), 0);
        assert.equal(newAgentCost(0.5, 0.1), 0.1);
    });

    it('keeps the last cost in the chat state when an update leaves it out', () => {
        const at = '2026-12-05T10:00:00.000Z';
        let state = emptySession({ id: 's', title: 'Chat', agentRef: 'acp:claude', agentName: 'Claude Code', workspaceRoot: '/p', createdAt: at, updatedAt: at });
        state = applySessionEvent(state, { type: 'usage', used: 10, size: 100 });
        assert.deepEqual(state.usage, { used: 10, size: 100 });
        state = applySessionEvent(state, { type: 'usage', used: 20, size: 100, cost: { amount: 0.1, currency: 'USD' } });
        state = applySessionEvent(state, { type: 'usage', used: 30, size: 100 });
        assert.deepEqual(state.usage, { used: 30, size: 100, cost: { amount: 0.1, currency: 'USD' } });
    });
});

describe('system notifications (#523)', () => {
    it('shouldNotifySystem: only unfocused, only with the setting on, only finish, failure and approval', () => {
        assert.equal(shouldNotifySystem({ type: 'permission' }, false, true), 'approval');
        assert.equal(shouldNotifySystem({ type: 'turn-end', stopReason: 'end_turn' }, false, true), 'finished');
        assert.equal(shouldNotifySystem({ type: 'turn-end', stopReason: 'max_tokens' }, false, true), 'finished');
        assert.equal(shouldNotifySystem({ type: 'turn-end', stopReason: 'error' }, false, true), 'failed');
        // The person stopped it themselves.
        assert.equal(shouldNotifySystem({ type: 'turn-end', stopReason: 'cancelled' }, false, true), null);
        // Focused: the in-app toast is enough.
        assert.equal(shouldNotifySystem({ type: 'permission' }, true, true), null);
        // Turned off in settings.
        assert.equal(shouldNotifySystem({ type: 'permission' }, false, false), null);
        for (const type of ['assistant-chunk', 'status', 'usage', 'tool', 'read']) {
            assert.equal(shouldNotifySystem({ type }, false, true), null, type);
            assert.equal(agentNoticeKind({ type }), null, type);
        }
    });

    it('main bounds and flattens what the renderer asks to show', () => {
        assert.deepEqual(parseSystemNotice({ title: 'Fix the parser', body: 'Claude Code needs your approval.', attention: true }), { title: 'Fix the parser', body: 'Claude Code needs your approval.', attention: true });
        assert.deepEqual(parseSystemNotice({ title: ' a\nb\u0007 c ', body: '', attention: 'yes' }), { title: 'a b c', body: '', attention: false });
        const long = parseSystemNotice({ title: 'x'.repeat(500), body: 'y'.repeat(5000) });
        assert.equal(long?.title.length, MAX_NOTICE_TITLE);
        assert.equal(long?.body.length, MAX_NOTICE_BODY);
        assert.ok(long?.title.endsWith('…'));
        for (const bad of [null, 'x', {}, { title: '' }, { title: '   ', body: 'b' }, { title: 't', body: 3 }, { title: 1, body: 'b' }]) {
            assert.equal(parseSystemNotice(bad), null, JSON.stringify(bad));
        }
    });

    it('can be turned off: a user setting, on by default', () => {
        const setting = SETTINGS.find((entry) => entry.key === SYSTEM_NOTIFICATIONS_SETTING);
        assert.equal(setting?.type, 'boolean');
        assert.equal(setting?.default, true);
        assert.equal(setting?.userOnly, true);
    });
});
