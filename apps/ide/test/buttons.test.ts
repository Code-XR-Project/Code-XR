import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/** The factories as this test calls them; the tests are typed without the DOM, so the module is loaded by its URL. */
interface Buttons {
    iconButton(label: string, path: string, testId: string | null, run?: () => void): unknown;
    innerIconButton(label: string, path: string, testId: string | null, run: () => void): unknown;
    uiButton(text: string, className: string, testId: string, iconPath?: string): unknown;
}
const { iconButton, innerIconButton, uiButton } = await import(new URL('../src/renderer/ui/buttons.ts', import.meta.url).href) as Buttons;

/** As much of an element as the factories use. */
class FakeNode extends EventTarget {
    readonly tag: string;
    className = '';
    textContent = '';
    readonly attrs: Record<string, string> = {};
    readonly children: FakeNode[] = [];
    constructor(tag: string) { super(); this.tag = tag; }
    setAttribute(name: string, value: string): void { this.attrs[name] = value; }
    append(...children: FakeNode[]): void { this.children.push(...children); }
}
const shape = (node: unknown): unknown => {
    const { tag, className, textContent, attrs, children } = node as FakeNode;
    return [tag, className, textContent, { ...attrs }, children.map(shape)];
};
const svg = (d: string): unknown => ['svg', '', '', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, [['path', '', '', { d }, []]]];

/** Clicks and says whether a parent would hear it. */
function click(button: unknown): boolean {
    let stopped = false;
    const event = new Event('click', { bubbles: true });
    const stop = event.stopPropagation.bind(event);
    event.stopPropagation = () => { stopped = true; stop(); };
    (button as FakeNode).dispatchEvent(event);
    return !stopped;
}

describe('button factories (IDE-8)', () => {
    const scope = globalThis as { document?: unknown };
    const real = scope.document;
    before(() => { scope.document = { createElement: (tag: string) => new FakeNode(tag), createElementNS: (_ns: string, tag: string) => new FakeNode(tag) }; });
    after(() => { scope.document = real; });

    it('an icon button names itself twice: the tooltip and the accessible name', () => {
        let runs = 0;
        const button = iconButton('Refresh', 'M1 1', 'explorer-refresh', () => { runs += 1; });
        assert.deepEqual(shape(button), ['button', 'icon-button', '', { type: 'button', title: 'Refresh', 'aria-label': 'Refresh', 'data-testid': 'explorer-refresh' }, [svg('M1 1')]]);
        assert.equal(click(button), true, 'its click goes on to the parents');
        assert.equal(runs, 1);
        assert.equal(click(iconButton('Copy', 'M1 1', 'copy')), true, 'the caller may add the listener itself');
    });

    it('an inner icon button keeps its click from the row around it, and may have no test id', () => {
        let runs = 0;
        const button = innerIconButton('Delete', 'M2 2', null, () => { runs += 1; });
        assert.deepEqual(shape(button), ['button', 'icon-button', '', { type: 'button', title: 'Delete', 'aria-label': 'Delete' }, [svg('M2 2')]]);
        assert.equal(click(button), false);
        assert.equal(runs, 1);
    });

    it('a ui-button has its variant, its text in a span and an optional icon', () => {
        assert.deepEqual(shape(uiButton('Add', 'is-primary is-sm', 'add')), ['button', 'ui-button is-primary is-sm', '', { type: 'button', 'data-testid': 'add' }, [['span', '', 'Add', {}, []]]]);
        assert.deepEqual(shape(uiButton('Add', '', 'add', 'M3 3')), ['button', 'ui-button ', '', { type: 'button', 'data-testid': 'add' }, [svg('M3 3'), ['span', '', 'Add', {}, []]]]);
    });
});
