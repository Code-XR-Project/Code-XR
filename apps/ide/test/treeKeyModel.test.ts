// #525 (O23): the shared tree keyboard model of the explorer, Source Control,
// Search and the Debug trees: arrows, Home/End, expand/collapse, parent, and
// which row keeps the tab stop after a redraw.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parentIndex, rovingIndex, treeKeyAction, type TreeKeyRow } from '../src/renderer/treeKeyModel.ts';

// src/            (expanded)
//   a.ts
//   lib/          (collapsed)
// README.md
const rows: TreeKeyRow[] = [
    { level: 1, expanded: true },
    { level: 2 },
    { level: 2, expanded: false },
    { level: 1 },
];

describe('treeKeyAction', () => {
    it('moves up and down one row, and stops at the ends', () => {
        assert.deepEqual(treeKeyAction('ArrowDown', rows, 0), { kind: 'focus', index: 1 });
        assert.deepEqual(treeKeyAction('ArrowUp', rows, 2), { kind: 'focus', index: 1 });
        assert.equal(treeKeyAction('ArrowDown', rows, 3), null);
        assert.equal(treeKeyAction('ArrowUp', rows, 0), null);
    });

    it('goes to the first and last rows with Home and End', () => {
        assert.deepEqual(treeKeyAction('Home', rows, 2), { kind: 'focus', index: 0 });
        assert.deepEqual(treeKeyAction('End', rows, 1), { kind: 'focus', index: 3 });
        assert.equal(treeKeyAction('Home', rows, 0), null);
    });

    it('expands a collapsed row with Right, and enters an expanded one', () => {
        assert.deepEqual(treeKeyAction('ArrowRight', rows, 2), { kind: 'expand', index: 2 });
        assert.deepEqual(treeKeyAction('ArrowRight', rows, 0), { kind: 'focus', index: 1 });
        assert.equal(treeKeyAction('ArrowRight', rows, 1), null, 'a leaf has nothing to open');
        assert.equal(treeKeyAction('ArrowRight', [{ level: 1, expanded: true }, { level: 1 }], 0), null, 'an empty expanded folder stays');
    });

    it('collapses an expanded row with Left, else goes to the parent', () => {
        assert.deepEqual(treeKeyAction('ArrowLeft', rows, 0), { kind: 'collapse', index: 0 });
        assert.deepEqual(treeKeyAction('ArrowLeft', rows, 2), { kind: 'focus', index: 0 });
        assert.deepEqual(treeKeyAction('ArrowLeft', rows, 1), { kind: 'focus', index: 0 });
        assert.equal(treeKeyAction('ArrowLeft', rows, 3), null, 'a top row has no parent');
    });

    it('starts at the top when nothing is focused, and leaves other keys to the view', () => {
        assert.deepEqual(treeKeyAction('ArrowDown', rows, -1), { kind: 'focus', index: 0 });
        assert.deepEqual(treeKeyAction('End', rows, -1), { kind: 'focus', index: 3 });
        assert.equal(treeKeyAction('ArrowDown', [], -1), null);
        assert.equal(treeKeyAction('Enter', rows, 0), null);
        assert.equal(treeKeyAction('F2', rows, 1), null);
    });
});

describe('parentIndex', () => {
    it('is the nearest row above at a lower level', () => {
        const deep: TreeKeyRow[] = [{ level: 1, expanded: true }, { level: 2, expanded: true }, { level: 3 }, { level: 2 }];
        assert.equal(parentIndex(deep, 2), 1);
        assert.equal(parentIndex(deep, 3), 0);
        assert.equal(parentIndex(deep, 0), -1);
        assert.equal(parentIndex(deep, 9), -1);
    });
});

describe('rovingIndex', () => {
    it('keeps the tab stop on the same key after a redraw, else the first row', () => {
        assert.equal(rovingIndex(['a', 'b', 'c'], 'b'), 1);
        assert.equal(rovingIndex(['a', 'c'], 'b'), 0);
        assert.equal(rovingIndex(['a'], null), 0);
        assert.equal(rovingIndex([], 'a'), -1);
    });
});

describe('the views use the shared model', () => {
    for (const file of ['explorer.ts', 'git/scmView.ts', 'search/searchView.ts', 'debug/debugView.ts']) {
        it(file, () => {
            const source = readFileSync(new URL(`../src/renderer/${file}`, import.meta.url), 'utf8');
            assert.match(source, /treeKeyAction|installTreeKeyboard/);
            assert.doesNotMatch(source, /role: 'treeitem', tabindex: '0'/, 'no row is a tab stop of its own');
        });
    }
});
