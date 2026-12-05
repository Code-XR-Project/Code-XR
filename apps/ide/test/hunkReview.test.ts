import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hunkAtDiskLine, hunkDiskRange, keepHunks, revertHunks, splitHunks, StaleHunkError } from '@codexr/core/agent-review/hunkReview';
import { formatReviewComments, MAX_QUOTED_LINES } from '@codexr/core/agent-review/reviewComments';

/** #521 (O19): per-hunk Keep/Undo of an agent's edits and the follow-up prompt of line comments (core/agent-review). */

const ids = (base: string, disk: string): string[] => splitHunks(base, disk).map((hunk) => hunk.id);

describe('hunk review: split, revert, keep (#521)', () => {
    it('finds nothing to review when the texts are equal', () => {
        assert.deepEqual(splitHunks('a\nb\n', 'a\nb\n'), []);
        assert.equal(revertHunks('a\n', 'a\n', []), 'a\n');
    });

    it('splits a change into its hunks with both sides, in order', () => {
        const hunks = splitHunks('one\ntwo\nthree\nfour\nfive\n', 'one\nTWO\nthree\nfour\nfive\nsix\n');
        assert.deepEqual(hunks.map((hunk) => [hunk.baseStart, hunk.baseLines, hunk.diskStart, hunk.diskLines]), [
            [1, ['two'], 1, ['TWO']],
            [5, [], 5, ['six']],
        ]);
        assert.notEqual(hunks[0]?.id, hunks[1]?.id);
        assert.deepEqual(ids('one\ntwo\n', 'one\nTWO\n'), ids('one\ntwo\n', 'one\nTWO\n'), 'ids are deterministic');
    });

    it('reverts only the middle hunk of three, leaving the others on disk', () => {
        const base = 'a\nb\nc\nd\ne\nf\ng\n';
        const disk = 'A\nb\nc\nD1\nD2\ne\nf\nG\n';
        const hunks = splitHunks(base, disk);
        assert.equal(hunks.length, 3);
        const middle = hunks[1];
        assert.ok(middle);
        assert.deepEqual(middle.baseLines, ['d']);
        assert.deepEqual(middle.diskLines, ['D1', 'D2']);
        assert.equal(revertHunks(base, disk, [middle.id]), 'A\nb\nc\nd\ne\nf\nG\n');
        assert.equal(revertHunks(base, disk, hunks.map((hunk) => hunk.id)), base, 'every hunk reverted: the base');
        assert.equal(keepHunks(base, disk, hunks.map((hunk) => hunk.id)), disk, 'every hunk kept: the disk');
    });

    it('keeps adjacent hunks (one unchanged line apart) independent', () => {
        const base = 'x\nkeep\ny\n';
        const disk = 'X\nkeep\nY\n';
        const hunks = splitHunks(base, disk);
        assert.equal(hunks.length, 2, 'one common line separates them');
        assert.equal(revertHunks(base, disk, [hunks[0]?.id ?? '']), 'x\nkeep\nY\n');
        assert.equal(revertHunks(base, disk, [hunks[1]?.id ?? '']), 'X\nkeep\ny\n');
        assert.equal(keepHunks(base, disk, [hunks[0]?.id ?? '']), 'X\nkeep\ny\n');
    });

    it('merges touching changes into one hunk, so no two hunks ever overlap', () => {
        const hunks = splitHunks('a\nb\nc\n', 'a\nB\nC\nextra\n');
        assert.equal(hunks.length, 1);
        for (let index = 1; index < hunks.length; index += 1) {
            const previous = hunks[index - 1];
            const current = hunks[index];
            assert.ok(previous && current && current.diskStart > previous.diskStart + previous.diskLines.length);
        }
        const many = splitHunks('1\n2\n3\n4\n5\n6\n', '1\nx\n3\ny\nz\n6\n');
        for (let index = 1; index < many.length; index += 1) {
            const previous = many[index - 1];
            const current = many[index];
            assert.ok(previous && current && current.baseStart > previous.baseStart + previous.baseLines.length, 'at least one common line between hunks');
        }
    });

    it('handles pure insertions and deletions', () => {
        const insertBase = 'a\nc\n';
        const insertDisk = 'a\nb\nc\n';
        const [insert] = splitHunks(insertBase, insertDisk);
        assert.ok(insert);
        assert.equal(revertHunks(insertBase, insertDisk, [insert.id]), insertBase);
        assert.equal(keepHunks(insertBase, insertDisk, [insert.id]), insertDisk);
        const deleteBase = 'a\nb\nc\n';
        const deleteDisk = 'a\nc\n';
        const [removal] = splitHunks(deleteBase, deleteDisk);
        assert.ok(removal);
        assert.deepEqual(removal.diskLines, []);
        assert.equal(revertHunks(deleteBase, deleteDisk, [removal.id]), deleteBase);
        assert.equal(hunkAtDiskLine([removal], 2), removal, 'a deletion belongs to the line that follows it');
    });

    it('keeps CRLF files byte for byte, mixed endings and a missing final newline included', () => {
        const base = 'one\r\ntwo\r\nthree\r\nfour';
        const disk = 'one\r\nTWO\r\nthree\r\nFOUR';
        const hunks = splitHunks(base, disk);
        assert.equal(hunks.length, 2);
        assert.deepEqual(hunks[0]?.diskLines, ['TWO\r']);
        assert.equal(revertHunks(base, disk, [hunks[0]?.id ?? '']), 'one\r\ntwo\r\nthree\r\nFOUR');
        assert.equal(keepHunks(base, disk, [hunks[1]?.id ?? '']), 'one\r\ntwo\r\nthree\r\nFOUR');
        const mixed = 'a\r\nb\nc\r\n';
        const mixedDisk = 'a\r\nB\nc\r\n';
        const [only] = splitHunks(mixed, mixedDisk);
        assert.equal(revertHunks(mixed, mixedDisk, [only?.id ?? '']), mixed);
        // An agent that rewrote the endings: every line differs, and undoing gives the CRLF text back exactly.
        const lf = 'one\ntwo\n';
        const crlf = 'one\r\ntwo\r\n';
        assert.equal(revertHunks(crlf, lf, ids(crlf, lf)), crlf);
        // Adding the final newline is a hunk of its own.
        const [newline] = splitHunks('a', 'a\n');
        assert.equal(revertHunks('a', 'a\n', [newline?.id ?? '']), 'a');
    });

    it('keeps one hunk, then undoes the rest: the disk ends as the base with the kept hunk', () => {
        const base = 'a\nb\nc\nd\ne\n';
        const disk = 'A\nb\nc\nd\nE\n';
        const [first, second] = splitHunks(base, disk);
        assert.ok(first && second);
        const newBase = keepHunks(base, disk, [first.id]);
        assert.equal(newBase, 'A\nb\nc\nd\ne\n');
        const remaining = splitHunks(newBase, disk);
        assert.equal(remaining.length, 1, 'the kept hunk no longer shows');
        assert.deepEqual(remaining[0]?.diskLines, ['E']);
        const written = revertHunks(newBase, disk, [remaining[0]?.id ?? '']);
        assert.equal(written, newBase);
        assert.deepEqual(splitHunks(newBase, written), [], 'nothing left to review');
    });

    it('refuses an id that is not a hunk any more (the file changed in between)', () => {
        const [hunk] = splitHunks('a\nb\n', 'a\nB\n');
        assert.ok(hunk);
        assert.throws(() => revertHunks('a\nb\n', 'a\nBB\n', [hunk.id]), StaleHunkError);
        assert.throws(() => keepHunks('a\nb\n', 'a\nB\n', ['0+1:0+1:zzz']), StaleHunkError);
        assert.equal(revertHunks('a\nb\n', 'a\nB\n', [hunk.id, hunk.id]), 'a\nb\n', 'a repeated id counts once');
    });

    it('maps disk lines to hunks and labels their range', () => {
        const hunks = splitHunks('a\nb\nc\nd\n', 'a\nB1\nB2\nc\nd\n');
        assert.equal(hunkAtDiskLine(hunks, 1), null);
        assert.equal(hunkAtDiskLine(hunks, 2), hunks[0]);
        assert.equal(hunkAtDiskLine(hunks, 3), hunks[0]);
        assert.equal(hunkAtDiskLine(hunks, 4), null);
        assert.deepEqual(hunkDiskRange(hunks[0] ?? { id: '', baseStart: 0, baseLines: [], diskStart: 0, diskLines: [] }), [2, 3]);
    });
});

describe('review comments prompt (#521)', () => {
    it('is empty without a comment that has text', () => {
        assert.equal(formatReviewComments([]), '');
        assert.equal(formatReviewComments([{ path: 'a.ts', line: 1, comment: '   ', hunk: null }]), '');
    });

    it('lists path:line, the comment and the hunk as a diff, sorted by path and line', () => {
        const text = formatReviewComments([
            { path: 'src/b.ts', line: 9, comment: 'Second file.', hunk: null, lineText: 'const x = 1;\r' },
            { path: 'src/a.ts', line: 12, comment: 'Name this\nbetter.\n', hunk: { baseLines: ['let v = 1;\r'], diskLines: ['let value = 2;\r', 'log(value);\r'] } },
            { path: 'src/a.ts', line: 3, comment: 'Why?', hunk: { baseLines: ['gone'], diskLines: [] } },
        ]);
        assert.equal(text, [
            'I reviewed your changes and left comments on some lines. Please address each one:',
            '',
            '1. src/a.ts:3 — Why?',
            '   ```diff',
            '   -gone',
            '   ```',
            '',
            '2. src/a.ts:12 — Name this better.',
            '   ```diff',
            '   -let v = 1;',
            '   +let value = 2;',
            '   +log(value);',
            '   ```',
            '',
            '3. src/b.ts:9 — Second file.',
            '   ```',
            '   const x = 1;',
            '   ```',
            '',
        ].join('\n'));
    });

    it('fences a quote that holds backticks with a longer fence and caps long hunks', () => {
        const fenced = formatReviewComments([{ path: 'README.md', line: 1, comment: 'Fix.', hunk: { baseLines: [], diskLines: ['```js'] } }]);
        assert.match(fenced, /\n {3}````diff\n {3}\+```js\n {3}````/);
        const long = formatReviewComments([{ path: 'a.ts', line: 1, comment: 'Too long.', hunk: { baseLines: [], diskLines: Array.from({ length: MAX_QUOTED_LINES + 5 }, (_, index) => `line ${index}`) } }]);
        assert.match(long, /\.\.\. \(5 more lines\)/);
        assert.doesNotMatch(long, /line 44/);
    });
});
