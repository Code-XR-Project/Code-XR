import './codexr.css';
import { el, icon } from '../dom.ts';
import { CODEXR_SECTIONS, COLLAPSED_KEY, parseCollapsed, serializeCollapsed, type CodeXrSectionId } from './codexrSections.ts';

/**
 * #396 (CI4): the Code-XR view, one side-bar view for everything Code-XR
 * does: Analyse, Scene, Servers, Active analyses, Settings and the Python
 * environment, each a collapsible section with a VS Code-like header. The
 * sections fill their own `body`; this shell only draws the headers and
 * remembers which ones the person folded.
 */
export interface CodeXrSection {
    /** Where the section's content goes. */
    readonly body: HTMLElement;
    /** Header buttons, shown while the section is open (Stop all...). */
    readonly actions: HTMLElement;
    /** A short count beside the title (servers, analyses); '' hides it. */
    setBadge(text: string): void;
    /** Opens the section (folded or not) and scrolls it into view. */
    reveal(): void;
}

export interface CodeXrView {
    section(id: CodeXrSectionId): CodeXrSection;
}

const CHEVRON = 'M9 6l6 6-6 6';

function readStored(storage: Storage | null): string | null {
    try {
        return storage?.getItem(COLLAPSED_KEY) ?? null;
    } catch {
        return null;
    }
}

export function createCodeXrView(container: HTMLElement, storage: Storage | null): CodeXrView {
    const collapsed = parseCollapsed(readStored(storage));
    const save = (): void => {
        try {
            storage?.setItem(COLLAPSED_KEY, serializeCollapsed(collapsed));
        } catch {
            // Without storage the sections still fold; they just open as defaults next time.
        }
    };
    const sections = new Map<CodeXrSectionId, CodeXrSection>();
    const nodes: HTMLElement[] = [el('h2', { className: 'side-bar-title', text: 'Code-XR' })];

    for (const { id, title } of CODEXR_SECTIONS) {
        const bodyId = `codexr-section-${id}`;
        const badge = el('span', { className: 'codexr-badge', attrs: { 'data-testid': `codexr-badge-${id}`, hidden: '' } });
        const toggle = el('button', {
            className: 'outline-toggle',
            attrs: { type: 'button', 'aria-controls': bodyId, 'data-testid': `codexr-toggle-${id}` },
        }, [icon(CHEVRON, 'tree-chevron'), el('span', { className: 'codexr-section-title', text: title }), badge]);
        const actions = el('div', { className: 'side-bar-actions' });
        const body = el('div', { className: 'codexr-section-body', attrs: { id: bodyId, role: 'region', 'aria-label': title } });
        const node = el('section', { className: 'codexr-section', attrs: { 'data-section': id, 'data-testid': `codexr-section-${id}` } }, [
            el('div', { className: 'outline-header' }, [toggle, actions]),
            body,
        ]);
        const apply = (): void => {
            const folded = collapsed.has(id);
            node.classList.toggle('is-collapsed', folded);
            toggle.setAttribute('aria-expanded', String(!folded));
            body.hidden = folded;
            actions.hidden = folded || actions.childElementCount === 0;
        };
        toggle.addEventListener('click', () => {
            if (collapsed.has(id)) {
                collapsed.delete(id);
            } else {
                collapsed.add(id);
            }
            save();
            apply();
        });
        // A section that adds header buttons after it was built shows them.
        new MutationObserver(apply).observe(actions, { childList: true });
        apply();
        nodes.push(node);
        sections.set(id, {
            body,
            actions,
            setBadge(text: string): void {
                badge.textContent = text;
                badge.hidden = text === '';
            },
            reveal(): void {
                if (collapsed.delete(id)) {
                    save();
                    apply();
                }
                node.scrollIntoView({ block: 'nearest' });
            },
        });
    }
    container.replaceChildren(...nodes);

    return {
        section(id: CodeXrSectionId): CodeXrSection {
            const section = sections.get(id);
            if (!section) {
                throw new Error(`Unknown Code-XR section: ${id}`);
            }
            return section;
        },
    };
}
