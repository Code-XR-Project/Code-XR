/** The part of an element this module uses (the tests run without a DOM). */
interface Child {
    remove(): void;
    readonly nextElementSibling: Child | null;
}

interface Parent {
    readonly children: Iterable<Child>;
    readonly firstElementChild: Child | null;
    /** `never`: a real element takes only nodes, a test's list only its items. */
    insertBefore(child: never, next: never): unknown;
}

/**
 * Makes `children` the children of `parent`, moving only the ones that are
 * not in their place: an element taken out and put back loses the focus, and
 * with it what was being typed. `stays` names other children to leave alone.
 */
export function syncChildren(parent: Parent, children: readonly Child[], stays: (child: Child) => boolean = () => false): void {
    const wanted = new Set<Child>(children);
    for (const child of [...parent.children]) {
        if (!wanted.has(child) && !stays(child)) {
            child.remove();
        }
    }
    let next = parent.firstElementChild;
    for (const child of children) {
        while (next && !wanted.has(next)) {
            next = next.nextElementSibling;
        }
        if (child === next) {
            next = next.nextElementSibling;
        } else {
            parent.insertBefore(child as never, next as never);
        }
    }
}
