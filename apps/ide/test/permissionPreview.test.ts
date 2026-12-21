import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptItem } from '../src/shared/agentSession.ts';
import { impactView, permissionEditOf, previewLines } from '../src/renderer/agentFirst/permissionPreviewModel.ts';
import { applyDiffs, pendingDiffs } from '../src/main/agentSessions/pendingEdit.ts';
import { turnSummaries, turnSummaryLine } from '@codexr/core/agent-transcript/turnSummary';

const tool = (id: string, content: Extract<TranscriptItem, { kind: 'tool' }>['content']): TranscriptItem => ({ kind: 'tool', id, title: 'Edit', toolKind: 'edit', status: 'pending', locations: [], content });

describe('Permission card of a file edit (#948)', () => {
    it('finds the edit of the permission\'s tool call; other permissions keep today\'s card', () => {
        const items = [tool('t1', [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }]), tool('t2', [{ type: 'text', text: 'ls' }])];
        assert.deepEqual(permissionEditOf(items, 't1'), { path: '/p/a.ts', oldText: 'a', newText: 'b' });
        assert.equal(permissionEditOf(items, 't2'), null);
        assert.equal(permissionEditOf(items, undefined), null);
    });

    it('shows the first lines of the diff and how many changed lines are left', () => {
        const newText = Array.from({ length: 30 }, (_, index) => `line ${index}`).join('\n');
        const { lines, more } = previewLines({ path: '/p/new.ts', oldText: null, newText }, 12);
        assert.equal(lines.length, 12);
        assert.ok(lines.every((line) => line.kind === 'add'));
        assert.equal(more, 18);
        assert.equal(previewLines({ path: '/p/a.ts', oldText: 'a\nb\n', newText: 'a\nc\n' }).more, 0);
    });

    it('writes the impact with the delta tones, names the new hotspots and says why there are no numbers', () => {
        const ready = impactView({
            status: 'ready',
            impact: {
                path: 'a.ts', measured: true, tone: 'worse',
                before: { complexity: 9, codeLines: 20, functions: 2 }, after: { complexity: 14, codeLines: 31, functions: 3 },
                delta: { complexity: 5, codeLines: 11, functions: 1 },
                functions: [{ path: 'a.ts', name: 'route', lineStart: 4, status: 'changed', before: { complexity: 7, lineCount: 10, parameters: 1 }, after: { complexity: 12, lineCount: 20, parameters: 1 } }],
            },
        }, 10);
        assert.equal(ready.kind, 'totals');
        assert.ok(ready.kind === 'totals');
        assert.deepEqual(ready.parts.map((part) => [part.key, part.values['delta'], part.tone]), [
            ['permissionPreview.complexity', '+5', 'worse'],
            ['permissionPreview.codeLines', '+11', 'neutral'],
            ['permissionPreview.functions', '+1', 'neutral'],
        ]);
        assert.deepEqual(ready.hotspots, [{ name: 'route', before: 7, after: 12 }]);
        assert.deepEqual(impactView({ status: 'unsupported' }, 10), { kind: 'message', key: 'permissionPreview.unsupported' });
        assert.deepEqual(impactView({ status: 'unavailable', reason: 'timeout' }, 10), { kind: 'message', key: 'permissionPreview.timeout' });
        assert.deepEqual(impactView({ status: 'stale' }, 10), { kind: 'message', key: 'permissionPreview.stale' });
        assert.deepEqual(impactView({ status: 'none' }, 10), { kind: 'none' });
    });

    it('applies every diff of the call\'s file in order (a multi-edit) and refuses one that no longer fits', () => {
        const items = [tool('t1', [
            { type: 'diff', path: '/p/a.ts', oldText: 'one', newText: 'ONE' },
            { type: 'diff', path: '/p/b.ts', oldText: null, newText: 'other file' },
            { type: 'diff', path: '/p/a.ts', oldText: 'two', newText: 'TWO' },
        ])];
        const diffs = pendingDiffs(items, 't1');
        assert.equal(diffs.length, 2);
        assert.equal(applyDiffs('one two', diffs), 'ONE TWO');
        assert.equal(applyDiffs('changed', diffs), null);
        assert.equal(applyDiffs(null, [{ path: '/p/n.ts', oldText: null, newText: 'new' }]), 'new');
    });
});

describe('Worked-for header of a turn (#952)', () => {
    it('summarises a finished turn from its own timestamps and keeps the final message out of the fold', () => {
        const items: TranscriptItem[] = [
            { kind: 'user', id: 'u1', text: 'go', at: '2026-12-12T10:00:00.000Z' },
            { kind: 'thought', id: 'th', text: 'hm' },
            tool('t1', [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }]),
            { kind: 'assistant', id: 'a1', text: 'Done' },
            { kind: 'turn-end', id: 'e1', stopReason: 'end_turn', at: '2026-12-12T10:02:14.000Z' },
            { kind: 'user', id: 'u2', text: 'more', at: '2026-12-12T10:03:00.000Z' },
            tool('t2', []),
        ];
        const [first, running] = turnSummaries(items, '/p');
        assert.equal(turnSummaryLine(first!), 'Worked for 2m 14s · 1 step · 1 file');
        assert.deepEqual(first!.collapsible, [1, 2]);
        assert.equal(first!.finalMessage, 3);
        assert.equal(running!.finished, false);
    });
});
