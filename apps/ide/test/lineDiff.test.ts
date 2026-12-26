import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyHunks, diffLines, type Hunk } from '../src/shared/lineDiff.ts';

/** The hunks of the editor gutter, the agent's proposals and the chat's changes (AI-10). */

/** The algorithm `diffLines` had of its own before it shared `splitHunks`, kept here to compare the two. */
function ownDiffLines(original: string, proposed: string): Hunk[] {
    const a = original.split('\n');
    const b = proposed.split('\n');
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
        start += 1;
    }
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA -= 1;
        endB -= 1;
    }
    const n = endA - start;
    const m = endB - start;
    if (n === 0 && m === 0) {
        return [];
    }
    if (n === 0 || m === 0) {
        return [{ originalStart: start, originalCount: n, modifiedStart: start, lines: b.slice(start, endB) }];
    }
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    const cell = (i: number, j: number): number => table[i * width + j] ?? 0;
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            table[i * width + j] = a[start + i] === b[start + j] ? cell(i + 1, j + 1) + 1 : Math.max(cell(i + 1, j), cell(i, j + 1));
        }
    }
    const hunks: { originalStart: number; modifiedStart: number; originalCount: number; lines: string[] }[] = [];
    let open: (typeof hunks)[number] | null = null;
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && a[start + i] === b[start + j]) {
            open = null;
            i += 1;
            j += 1;
            continue;
        }
        if (!open) {
            open = { originalStart: start + i, modifiedStart: start + j, originalCount: 0, lines: [] };
            hunks.push(open);
        }
        if (j < m && (i >= n || cell(i, j + 1) >= cell(i + 1, j))) {
            open.lines.push(b[start + j] ?? '');
            j += 1;
        } else {
            open.originalCount += 1;
            i += 1;
        }
    }
    return hunks;
}

/** A small repeatable generator, so a failure can be run again. */
function random(seed: number): (max: number) => number {
    let state = seed;
    return (max) => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return (state >>> 8) % max;
    };
}

describe('line diff', () => {
    it('finds the same hunks as its first version in two thousand texts of few, repeated lines', () => {
        const next = random(7);
        const text = (): string => Array.from({ length: next(14) }, () => 'ab\r{} '[next(6)]).join('\n');
        for (let round = 0; round < 2000; round += 1) {
            const [before, after] = [text(), text()];
            const hunks = diffLines(before, after);
            assert.deepEqual(hunks, ownDiffLines(before, after), JSON.stringify([before, after]));
            assert.equal(applyHunks(before, hunks, new Set(hunks.keys())), after);
            assert.equal(applyHunks(before, hunks, new Set()), before);
        }
    });

    it('takes a middle too big to compare line by line as one hunk', () => {
        const before = ['top', ...Array.from({ length: 2100 }, (_, index) => `a${index}`), 'same', 'end'].join('\n');
        const after = ['top', ...Array.from({ length: 2100 }, (_, index) => `b${index}`), 'same', 'other', 'end'].join('\n');
        assert.deepEqual(diffLines(before, after).map((hunk) => [hunk.originalStart, hunk.originalCount, hunk.modifiedStart, hunk.lines.length]), [[1, 2101, 1, 2102]]);
    });
});
