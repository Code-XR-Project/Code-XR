// #770: remembered "always allow" / "always reject" answers: the main-side store and the Connectors page's model.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import type { RememberedDecision } from '../src/shared/agentSession.ts';
import { REMEMBER_DECISIONS_SETTING, settingDefinition } from '../src/shared/settings.ts';
import { decisionIn, listDecisions, withDecision, withoutDecision } from '../src/main/agentSessions/rememberedDecisions.ts';
import { decisionLabel, groupByAgent, rememberedLabel, rememberedWhen, toolKindLabel } from '../src/renderer/connectors/permissionsModel.ts';
import { rememberedCounts } from '../src/renderer/connectors/connectorsModel.ts';

const names: Record<string, string> = { 'acp:claude': 'Claude Code', 'acp:gemini': 'Gemini CLI' };
const nameOf = (ref: string): string | null => names[ref] ?? null;

function item(overrides: Partial<RememberedDecision>): RememberedDecision {
    return { agentRef: 'acp:claude', agentName: 'Claude Code', toolKind: 'execute', decision: 'allow', rememberedAt: null, ...overrides };
}

describe('remembered decisions store (#770)', () => {
    it('reads answers stored before #770 (a bare string) and since (with the time)', () => {
        const raw = { 'acp:claude': { execute: 'allow', edit: { decision: 'reject', at: '2026-12-01T10:00:00.000Z' } } };
        assert.equal(decisionIn(raw, 'acp:claude', 'execute'), 'allow');
        assert.equal(decisionIn(raw, 'acp:claude', 'edit'), 'reject');
        assert.equal(decisionIn(raw, 'acp:claude', 'read'), null);
        assert.equal(decisionIn(raw, 'acp:other', 'execute'), null);
        assert.equal(decisionIn(null, 'acp:claude', 'execute'), null);
        assert.equal(decisionIn('garbage', 'acp:claude', 'execute'), null);
    });

    it('lists newest first, those without a time last, with the agent name (or its ref when unknown)', () => {
        const raw = {
            'acp:claude': { execute: 'allow', edit: { decision: 'reject', at: '2026-12-01T10:00:00.000Z' } },
            'acp:gemini': { read: { decision: 'allow', at: '2026-12-05T10:00:00.000Z' } },
            'acp:gone': { fetch: 'allow' },
        };
        const list = listDecisions(raw, nameOf);
        assert.deepEqual(list.map((entry) => `${entry.agentName}/${entry.toolKind}/${entry.decision}`), [
            'Gemini CLI/read/allow', 'Claude Code/edit/reject', 'acp:gone/fetch/allow', 'Claude Code/execute/allow',
        ]);
        assert.equal(list[0]?.rememberedAt, '2026-12-05T10:00:00.000Z');
        assert.equal(list[3]?.rememberedAt, null);
    });

    it('ignores what is not a decision: unknown kinds, other values, a bad date', () => {
        const raw = { 'acp:claude': { execute: 'maybe', invented: 'allow', read: { decision: 'allow', at: 'not a date' } }, 'acp:x': 'nope' };
        const list = listDecisions(raw, nameOf);
        assert.deepEqual(list.map((entry) => [entry.toolKind, entry.rememberedAt]), [['read', null]]);
    });

    it('writes an answer with the time it was given, keeping the others', () => {
        const at = new Date('2026-12-11T20:00:00.000Z');
        const store = withDecision({ 'acp:claude': { execute: 'allow' } }, 'acp:claude', 'edit', 'reject', at);
        assert.equal(decisionIn(store, 'acp:claude', 'execute'), 'allow');
        assert.deepEqual(store['acp:claude']?.['edit'], { decision: 'reject', at: '2026-12-11T20:00:00.000Z' });
        const fresh = withDecision(undefined, 'acp:gemini', 'read', 'allow', at);
        assert.equal(decisionIn(fresh, 'acp:gemini', 'read'), 'allow');
    });

    it('revokes one answer, and drops an agent left with none', () => {
        const raw = { 'acp:claude': { execute: 'allow', edit: 'reject' }, 'acp:gemini': { read: 'allow' } };
        const first = withoutDecision(raw, 'acp:claude', 'execute');
        assert.equal(first.removed, true);
        assert.equal(decisionIn(first.store, 'acp:claude', 'execute'), null);
        assert.equal(decisionIn(first.store, 'acp:claude', 'edit'), 'reject');
        const second = withoutDecision(first.store, 'acp:gemini', 'read');
        assert.equal(second.removed, true);
        assert.equal('acp:gemini' in second.store, false);
        const none = withoutDecision(second.store, 'acp:gemini', 'read');
        assert.equal(none.removed, false);
        // The input is never changed in place.
        assert.equal(raw['acp:claude'].execute, 'allow');
    });
});

describe('permissions section model (#770)', () => {
    beforeEach(() => setLocale('en'));

    it('names each tool kind and decision in words, in both languages', () => {
        assert.equal(toolKindLabel('execute'), 'Run commands');
        assert.equal(toolKindLabel('switch_mode'), 'Switch mode');
        assert.equal(decisionLabel('allow'), 'Always allow');
        assert.equal(decisionLabel('reject'), 'Always reject');
        setLocale('es');
        assert.equal(toolKindLabel('execute'), 'Ejecutar comandos');
        assert.equal(decisionLabel('reject'), 'Rechazar siempre');
    });

    it('says when an answer was given, or that it is not known', () => {
        assert.equal(rememberedWhen(null), 'Remembered before dates were kept');
        assert.equal(rememberedWhen('nonsense'), 'Remembered before dates were kept');
        assert.match(rememberedWhen('2026-12-01T10:00:00.000Z', 'en-US'), /^Remembered on Dec 1, 2026$/);
    });

    it('groups per agent, agents by name, each with a monogram, keeping the order inside', () => {
        const groups = groupByAgent([
            item({ agentRef: 'acp:gemini', agentName: 'Gemini CLI', toolKind: 'read' }),
            item({ toolKind: 'edit' }),
            item({ toolKind: 'execute' }),
        ]);
        assert.deepEqual(groups.map((group) => [group.agentName, group.monogram, group.items.map((entry) => entry.toolKind)]), [
            ['Claude Code', 'CC', ['edit', 'execute']],
            ['Gemini CLI', 'GC', ['read']],
        ]);
        assert.deepEqual(groupByAgent([]), []);
        // The agent card's own mark wins when the page knows it.
        assert.equal(groupByAgent([item({ agentRef: 'acp:gemini', agentName: 'Gemini CLI' })], (ref) => (ref === 'acp:gemini' ? 'GM' : null))[0]?.monogram, 'GM');
    });

    it('counts per agent for the agent cards, and words the count', () => {
        const counts = rememberedCounts([item({}), item({ toolKind: 'edit' }), item({ agentRef: 'acp:gemini' })]);
        assert.equal(counts.get('acp:claude'), 2);
        assert.equal(counts.get('acp:gemini'), 1);
        assert.equal(counts.get('acp:none'), undefined);
        assert.equal(rememberedLabel(0), null);
        assert.equal(rememberedLabel(1), '1 permission remembered');
        assert.equal(rememberedLabel(3), '3 permissions remembered');
        setLocale('es');
        assert.equal(rememberedLabel(3), '3 permisos recordados');
    });

    it('has a user setting, on by default', () => {
        const setting = settingDefinition(REMEMBER_DECISIONS_SETTING);
        assert.equal(setting?.type, 'boolean');
        assert.equal(setting?.default, true);
        assert.equal(setting?.category, 'Agents');
    });
});
