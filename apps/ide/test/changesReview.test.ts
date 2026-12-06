import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { splitHunks } from '@codexr/core/agent-review/hunkReview';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import { createReviewComments, hunkCommentLine, hunkLabel, isSaveKey, isStaleHunkError, reviewableHunks } from '../src/renderer/agentFirst/changesReview.ts';

/** #521 (O19): the Changes tab's per-hunk review and line comments, without DOM. */

afterEach(() => setLocale('en'));

const modified = { binary: false, status: 'modified' as const };

describe('Changes tab: hunks (#521)', () => {
    it('offers part-by-part review only for a modified text file', () => {
        const sides = { oldText: 'a\nb\n', newText: 'a\nB\n' };
        assert.equal(reviewableHunks(modified, sides)?.length, 1);
        assert.equal(reviewableHunks({ binary: true, status: 'modified' }, sides), null);
        assert.equal(reviewableHunks({ binary: false, status: 'added' }, { oldText: null, newText: 'x' }), null);
        assert.equal(reviewableHunks({ binary: false, status: 'deleted' }, { oldText: 'x', newText: null }), null);
    });

    it('labels a hunk by its disk lines and its counts, in both languages', () => {
        const [one] = splitHunks('a\nb\nc\n', 'a\nB\nc\n');
        const [many] = splitHunks('a\nb\nc\n', 'a\nB1\nB2\nB3\nc\n');
        const [gone] = splitHunks('a\nb\nc\n', 'a\nc\n');
        assert.ok(one && many && gone);
        assert.equal(hunkLabel(one), 'Line 2  +1 -1');
        assert.equal(hunkLabel(many), 'Lines 2-4  +3 -1');
        assert.equal(hunkLabel(gone), 'Removed before line 2  +0 -1');
        assert.equal(hunkCommentLine(many), 2);
        setLocale('es');
        assert.equal(hunkLabel(many), 'Líneas 2-4  +3 -1');
    });

    it('recognises the stale-hunk refusal from the sidecar, wrapped or not', () => {
        assert.equal(isStaleHunkError('The file changed since its changes were shown. Look at them again before keeping or undoing a part.'), true);
        assert.equal(isStaleHunkError('Checkpoints are off'), false);
    });

    it('saves with Cmd+Enter on macOS and Ctrl+Enter elsewhere', () => {
        assert.equal(isSaveKey({ key: 'Enter', ctrlKey: false, metaKey: true }, 'darwin'), true);
        assert.equal(isSaveKey({ key: 'Enter', ctrlKey: true, metaKey: false }, 'darwin'), false);
        assert.equal(isSaveKey({ key: 'Enter', ctrlKey: true, metaKey: false }, 'win32'), true);
        assert.equal(isSaveKey({ key: 'Enter', ctrlKey: false, metaKey: false }, 'linux'), false);
    });
});

describe('Changes tab: line comments (#521)', () => {
    it('keeps one comment per line, quotes its hunk, and drafts one prompt for all files', () => {
        const comments = createReviewComments();
        const sides = { oldText: 'one\r\ntwo\r\nthree\r\n', newText: 'one\r\nTWO\r\nthree\r\n' };
        const first = comments.set('src/a.ts', 2, 'Why upper case?', sides);
        assert.deepEqual(first.hunk, { baseLines: ['two\r'], diskLines: ['TWO\r'] });
        const replaced = comments.set('src/a.ts', 2, 'Keep it lower case.', sides);
        assert.equal(replaced.id, first.id, 'the same line edits its comment');
        const outside = comments.set('src/a.ts', 3, 'Fine.', sides);
        assert.equal(outside.hunk, null);
        assert.equal(outside.lineText, 'three\r');
        comments.set('lib/b.ts', 1, 'Rename.', { oldText: 'x\n', newText: 'y\n' });
        assert.equal(comments.count, 3);
        assert.deepEqual(comments.forPath('src/a.ts').map((entry) => entry.line), [2, 3]);
        assert.equal(comments.get('src/a.ts', 3)?.text, 'Fine.');
        const prompt = comments.prompt();
        assert.match(prompt, /^I reviewed your changes/);
        assert.ok(prompt.indexOf('1. lib/b.ts:1') < prompt.indexOf('2. src/a.ts:2'), 'sorted by path');
        assert.match(prompt, /2\. src\/a\.ts:2 — Keep it lower case\.\n {3}```diff\n {3}-two\n {3}\+TWO\n {3}```/);
        assert.match(prompt, /3\. src\/a\.ts:3 — Fine\.\n {3}```\n {3}three\n {3}```/);
        comments.remove(outside.id);
        assert.equal(comments.count, 2);
        comments.clear();
        assert.equal(comments.prompt(), '');
    });
});
