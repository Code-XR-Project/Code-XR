import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentSessionState, TranscriptItem } from '../src/shared/agentSession.ts';
import { setLocale, t } from '../src/shared/i18n/i18n.ts';
import { chatAnnouncement, chatPhase, ESCAPE_STOP_WINDOW_MS, escapeIntent, starterPrompts } from '../src/renderer/agentFirst/chatModel.ts';

/** #510 (O8) and #511 (O9): the chat view's loading, starter, Esc and announcement helpers. */

afterEach(() => setLocale('en'));

type Status = AgentSessionState['status'];
const user: TranscriptItem = { kind: 'user', id: 'u1', text: 'Fix it', at: '2026-12-05T10:00:00.000Z' };
const permission = (id: string, outcome?: string): TranscriptItem => ({
    kind: 'permission', id, title: `Edit ${id}.ts`, options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }], ...(outcome ? { outcome } : {}),
});
const turnEnd = (stopReason: Extract<TranscriptItem, { kind: 'turn-end' }>['stopReason']): TranscriptItem => ({ kind: 'turn-end', id: 't1', stopReason, at: '2026-12-05T10:01:00.000Z' });
const at = (status: Status, items: readonly TranscriptItem[] = [user]): Pick<AgentSessionState, 'status' | 'items'> => ({ status, items });

describe('chatPhase (#510)', () => {
    it('shows a skeleton until the first load, never the empty prompt', () => {
        assert.equal(chatPhase(null, null), 'loading');
    });

    it('shows the error with Retry when the first load failed', () => {
        assert.equal(chatPhase(null, 'boom'), 'error');
    });

    it('tells an empty chat from a conversation', () => {
        assert.equal(chatPhase({ items: [] }, null), 'empty');
        assert.equal(chatPhase({ items: [user] }, null), 'ready');
    });

    it('keeps a loaded transcript when a later reload fails', () => {
        assert.equal(chatPhase({ items: [user] }, 'boom'), 'ready');
        assert.equal(chatPhase({ items: [] }, 'boom'), 'empty');
    });
});

describe('starterPrompts (#510)', () => {
    it('offers three or four prompts, one of them on the Code-XR analysis, in both languages', () => {
        const keys = starterPrompts();
        assert.ok(keys.length >= 3 && keys.length <= 4);
        assert.equal(new Set(keys).size, keys.length);
        assert.ok(keys.some((key) => /Code-XR/.test(t(key))));
        setLocale('es');
        for (const key of keys) {
            assert.notEqual(t(key), '');
        }
        assert.equal(t('chat.starter.review'), 'Revisa mis cambios sin confirmar');
    });
});

describe('escapeIntent (#510)', () => {
    it('does nothing when no turn runs', () => {
        assert.equal(escapeIntent('idle', null, 100), 'none');
        assert.equal(escapeIntent('error', 50, 100), 'none');
    });

    it('arms on the first Esc of a running or awaiting turn', () => {
        assert.equal(escapeIntent('running', null, 100), 'arm');
        assert.equal(escapeIntent('awaiting', null, 100), 'arm');
    });

    it('stops on a second Esc within the window, and re-arms after it', () => {
        assert.equal(escapeIntent('running', 1000, 1000 + ESCAPE_STOP_WINDOW_MS), 'stop');
        assert.equal(escapeIntent('awaiting', 1000, 1200), 'stop');
        assert.equal(escapeIntent('running', 1000, 1001 + ESCAPE_STOP_WINDOW_MS), 'arm');
        assert.equal(ESCAPE_STOP_WINDOW_MS, 1500);
    });

    it('does not stop on a clock that went backwards', () => {
        assert.equal(escapeIntent('running', 1000, 900), 'arm');
    });
});

describe('chatAnnouncement (#511)', () => {
    it('says nothing on the first load or while the reply streams', () => {
        assert.equal(chatAnnouncement(null, at('running')), null);
        assert.equal(chatAnnouncement(at('running'), at('running', [user, { kind: 'assistant', id: 'a1', text: 'Hel' }])), null);
        assert.equal(chatAnnouncement(at('idle'), at('running')), null);
    });

    it('announces a finished turn, and a stopped one as stopped', () => {
        assert.equal(chatAnnouncement(at('running'), at('idle', [user, turnEnd('end_turn')])), 'The agent finished.');
        assert.equal(chatAnnouncement(at('awaiting'), at('idle', [user, turnEnd('cancelled')])), 'The agent stopped.');
    });

    it('announces each new permission request once, with its title', () => {
        const first = at('awaiting', [user, permission('p1')]);
        assert.equal(chatAnnouncement(at('running'), first), 'Needs permission: Edit p1.ts');
        assert.equal(chatAnnouncement(first, at('awaiting', [user, permission('p1')])), null);
        const second = at('awaiting', [user, permission('p1', 'allow'), permission('p2')]);
        assert.equal(chatAnnouncement(first, second), 'Needs permission: Edit p2.ts');
        assert.equal(chatAnnouncement(second, at('running', [user, permission('p1', 'allow'), permission('p2', 'allow')])), null);
    });

    it('announces an error once', () => {
        assert.equal(chatAnnouncement(at('running'), at('error', [user, turnEnd('error')])), 'The agent ran into an error.');
        assert.equal(chatAnnouncement(at('error'), at('error')), null);
    });

    it('speaks Spanish when the IDE does', () => {
        setLocale('es');
        assert.equal(chatAnnouncement(at('running'), at('idle', [user, turnEnd('end_turn')])), 'El agente terminó.');
    });
});
