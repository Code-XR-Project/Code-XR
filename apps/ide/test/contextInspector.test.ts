import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compactTokens, contextFileGroups, lastMessageAttachments } from '../src/renderer/agentFirst/contextModel.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';
import type { TranscriptItem } from '../src/shared/agentSession.ts';

describe('#944 context inspector model', () => {
    it('shows token counts compactly', () => {
        assert.equal(compactTokens(0), '0');
        assert.equal(compactTokens(850), '850');
        assert.equal(compactTokens(1234), '1.2k');
        assert.equal(compactTokens(9960), '10k');
        assert.equal(compactTokens(12_400), '12k');
        assert.equal(compactTokens(1_520_000), '1.5M');
    });

    it('reads the attachments of the person\'s last message, not an earlier one', () => {
        const items: TranscriptItem[] = [
            { kind: 'user', id: 'u1', text: 'one', at: 'now', attachments: ['src/a.ts'] },
            { kind: 'assistant', id: 'a1', text: 'ok' },
            { kind: 'user', id: 'u2', text: 'two', at: 'now', attachments: ['@hotspots', 'src/b.ts:1-4'], images: [{ name: 'x.png', thumbnail: 'data:' }] },
            { kind: 'assistant', id: 'a2', text: 'ok' },
        ];
        assert.deepEqual(lastMessageAttachments({ items }), { labels: ['@hotspots', 'src/b.ts:1-4'], images: 1 });
        assert.deepEqual(lastMessageAttachments({ items: items.slice(0, 2) }), { labels: ['src/a.ts'], images: 0 });
        assert.equal(lastMessageAttachments({ items: [] }), null);
        assert.equal(lastMessageAttachments(null), null);
    });

    it('splits the files into the agent\'s folder and the folders above it', () => {
        const groups = contextFileGroups([{ scope: 'parent', n: 1 }, { scope: 'folder', n: 2 }, { scope: 'folder', n: 3 }] as const);
        assert.deepEqual(groups.folder.map((file) => file.n), [2, 3]);
        assert.deepEqual(groups.parents.map((file) => file.n), [1]);
    });

    it('says the sizes are estimates in both languages', () => {
        assert.match(en['chat.inspector.estimate'], /estimates \(characters \/ 4\), not the agent's own count/);
        assert.match(es['chat.inspector.estimate'], /estimaciones \(caracteres \/ 4\), no el recuento del propio agente/);
        assert.match(en['chat.inspector.tokensTitle'], /An estimate/);
    });
});
