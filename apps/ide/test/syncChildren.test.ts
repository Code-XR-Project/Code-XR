import { it } from 'node:test';
import assert from 'node:assert/strict';
import { syncChildren } from '../src/renderer/syncChildren.ts';

/** The part of an Element `syncChildren` uses; `moves` counts what enters the list, which costs an element its focus. */
class FakeList {
    readonly children: FakeItem[] = [];
    moves = 0;
    get firstElementChild(): FakeItem | null { return this.children[0] ?? null; }
    insertBefore(item: FakeItem, next: FakeItem | null): void {
        item.remove();
        item.parent = this;
        this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, item);
        this.moves += 1;
    }
}

class FakeItem {
    parent: FakeList | null = null;
    readonly name: string;
    constructor(name: string) { this.name = name; }
    get nextElementSibling(): FakeItem | null { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
    remove(): void {
        this.parent?.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
    }
}

it('changes only what differs and leaves alone what is not of the list (#1333)', () => {
    const list = new FakeList();
    const [box, a, b, c, d] = ['box', 'a', 'b', 'c', 'd'].map((name) => new FakeItem(name)) as [FakeItem, FakeItem, FakeItem, FakeItem, FakeItem];
    const sync = (...items: FakeItem[]): string => {
        list.moves = 0;
        syncChildren(list, items, (child) => child === box);
        return `${list.children.map((item) => item.name).join(' ')} (${list.moves})`;
    };
    list.insertBefore(box, null);
    assert.equal(sync(a, b, c), 'box a b c (3)');
    assert.equal(sync(a, b, c), 'box a b c (0)');
    assert.equal(sync(a, d, c), 'box a d c (1)');
    assert.equal(sync(c, a, d), 'box c a d (1)');
    assert.equal(sync(), 'box (0)');
});
