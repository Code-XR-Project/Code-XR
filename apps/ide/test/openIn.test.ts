import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openTargets } from '@codexr/core/chat-sync/openTargets';
import { openInEntries, type OpenInContext } from '../src/renderer/agentFirst/openInModel.ts';
import { setLocale, t } from '../src/shared/i18n/i18n.ts';
import type { OpenInTargetView } from '../src/shared/agentSession.ts';

const ready: OpenInContext = { hasSession: true, busy: false, canRunTerminal: true, canShare: true };

function views(tool: 'claude' | 'codex' | 'gemini'): OpenInTargetView[] {
    return openTargets(tool, 'SESSION').map((target) => ({ id: target.id, label: target.label, kind: target.kind, why: target.why }));
}

describe('Open in (chat header)', () => {
    it('lists every official app of the agent, the ones that cannot open the chat included', () => {
        setLocale('en');
        const claude = openInEntries(views('claude'), ready, (key) => t(key));
        assert.deepEqual(claude.map((entry) => [entry.label, entry.action, entry.enabled]), [
            ['Claude Code (terminal)', 'terminal', true],
            ['Claude Code for VS Code', 'link', true],
            ['claude.ai and the Claude app', 'share', true],
            ['Claude Desktop', 'explain', true],
        ]);
        assert.match(claude[3]!.why, /claude:\/\/code\/new/);
        assert.deepEqual(openInEntries(views('codex'), ready, (key) => t(key)).map((entry) => entry.action), ['terminal', 'link', 'explain']);
        assert.deepEqual(openInEntries(views('gemini'), ready, (key) => t(key)).map((entry) => [entry.label, entry.action]), [['Gemini CLI (terminal)', 'terminal'], ['Antigravity', 'explain']]);
    });

    it('waits for a session and for the turn to end before it lets another app take the chat', () => {
        setLocale('en');
        const before = openInEntries(views('claude'), { ...ready, hasSession: false }, (key) => t(key));
        assert.deepEqual(before.map((entry) => entry.enabled), [false, false, false, true]);
        const busy = openInEntries(views('codex'), { ...ready, busy: true }, (key) => t(key));
        assert.deepEqual(busy.map((entry) => entry.enabled), [false, false, true]);
        const noTerminal = openInEntries(views('gemini'), { ...ready, canRunTerminal: false }, (key) => t(key));
        assert.equal(noTerminal[0]!.enabled, false);
    });

    it('explains claude.ai when Remote Control is not available for the chat', () => {
        setLocale('en');
        const web = openInEntries(views('claude'), { ...ready, canShare: false }, (key) => t(key))[2]!;
        assert.equal(web.action, 'explain');
        assert.match(web.why, /Remote Control/);
    });

    it('is translated', () => {
        setLocale('es');
        const codex = openInEntries(views('codex'), ready, (key) => t(key));
        assert.equal(codex[1]!.label, 'App de Codex');
        assert.match(codex[2]!.why, /no tiene ningún enlace/);
        setLocale('en');
    });
});
