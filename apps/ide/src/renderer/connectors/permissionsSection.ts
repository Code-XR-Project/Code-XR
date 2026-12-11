import { t } from '../../shared/i18n/i18n.ts';
import type { AgentSessionsApi, RememberedDecision } from '../../shared/agentSession.ts';
import { el, icon } from '../dom.ts';
import { decisionLabel, groupByAgent, rememberedWhen, toolKindLabel } from './permissionsModel.ts';

/**
 * #770: the remembered "always allow" / "always reject" answers, one card per
 * agent with a row per kind of tool, each with Revoke; Revoke all asks first,
 * inline (a native dialog would block the page's own flow and its tests). The
 * main process owns the store: this only lists and revokes through the API.
 */

export type PermissionsApi = Pick<AgentSessionsApi, 'listDecisions' | 'revokeDecision' | 'clearDecisions'>;

export interface PermissionsCallbacks {
    onStatus(message: string): void;
    /** After every read: the list now in force (the agent cards' counts follow it). */
    onChanged?(list: readonly RememberedDecision[]): void;
    /** The `agents.rememberDecisions` setting; false shows the note that new answers are not remembered. Absent: on. */
    rememberEnabled?(): boolean;
    /** The tile an agent's card shows, so both places mark it the same way. */
    monogramOf?(agentRef: string): string | null;
}

export interface PermissionsSection {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
}

const ICONS = {
    shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z',
    revoke: 'M6 6l12 12M18 6L6 18',
} as const;

let sectionCounter = 0;

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function createPermissionsSection(api: PermissionsApi, callbacks: PermissionsCallbacks): PermissionsSection {
    const id = ++sectionCounter;
    let list: readonly RememberedDecision[] = [];
    let confirming = false;
    let busy = false;

    const status = el('p', { className: 'sr-only', attrs: { role: 'status', 'data-testid': 'cn-permissions-status' } });
    const note = el('p', { className: 'cn-perm-note', attrs: { hidden: '', 'data-testid': 'cn-permissions-off' } });
    const toolbar = el('div', { className: 'cn-perm-toolbar', attrs: { hidden: '' } });
    const body = el('div', { className: 'cn-perm-body', attrs: { 'data-testid': 'cn-permissions' } });
    const element = el('div', { className: 'cn-perm' }, [note, toolbar, body, status]);

    function button(text: string, className: string, attrs: Record<string, string> = {}): HTMLButtonElement {
        return el('button', { className, text, attrs: { type: 'button', ...attrs } });
    }

    function announce(message: string): void {
        status.textContent = message;
    }

    async function revoke(item: RememberedDecision, row: HTMLElement): Promise<void> {
        if (busy) {
            return;
        }
        busy = true;
        row.setAttribute('aria-busy', 'true');
        try {
            list = await api.revokeDecision(item.agentRef, item.toolKind);
            announce(t('permissions.revoked', { kind: toolKindLabel(item.toolKind), agent: item.agentName }));
        } catch (error) {
            callbacks.onStatus(errorText(error));
        } finally {
            busy = false;
        }
        render();
        callbacks.onChanged?.(list);
        // Keep the keyboard in the section: the next Revoke, else the section's first control.
        element.querySelector<HTMLElement>('[data-action="revoke"], [data-action="revoke-all"]')?.focus();
    }

    async function revokeAll(): Promise<void> {
        if (busy) {
            return;
        }
        busy = true;
        try {
            const count = await api.clearDecisions();
            list = [];
            announce(t('permissions.revokedAll', { count }));
        } catch (error) {
            callbacks.onStatus(errorText(error));
            list = await api.listDecisions().catch(() => list);
        } finally {
            busy = false;
            confirming = false;
        }
        render();
        callbacks.onChanged?.(list);
    }

    function renderToolbar(): void {
        toolbar.hidden = list.length === 0;
        if (list.length === 0) {
            toolbar.replaceChildren();
            return;
        }
        if (!confirming) {
            const all = button(t('permissions.revokeAll'), 'ui-button is-sm is-danger cn-action', { 'data-action': 'revoke-all', 'data-testid': 'cn-permissions-revoke-all' });
            all.addEventListener('click', () => {
                confirming = true;
                renderToolbar();
                toolbar.querySelector<HTMLElement>('[data-action="confirm-revoke-all"]')?.focus();
            });
            toolbar.replaceChildren(el('span', { className: 'cn-perm-total', text: t('permissions.total', { count: list.length }) }), all);
            return;
        }
        const yes = button(t('permissions.revokeAllConfirm', { count: list.length }), 'ui-button is-sm is-danger cn-action', { 'data-action': 'confirm-revoke-all', 'data-testid': 'cn-permissions-confirm' });
        yes.addEventListener('click', () => void revokeAll());
        const no = button(t('permissions.cancel'), 'ui-button is-sm is-ghost cn-action', { 'data-action': 'cancel-revoke-all' });
        no.addEventListener('click', () => {
            confirming = false;
            renderToolbar();
            toolbar.querySelector<HTMLElement>('[data-action="revoke-all"]')?.focus();
        });
        toolbar.replaceChildren(
            el('span', { className: 'cn-perm-question', text: t('permissions.revokeAllQuestion'), attrs: { id: `cn-perm-${id}-question` } }),
            el('div', { className: 'cn-perm-confirm', attrs: { role: 'group', 'aria-labelledby': `cn-perm-${id}-question` } }, [yes, no]),
        );
    }

    function render(): void {
        const off = callbacks.rememberEnabled?.() === false;
        note.hidden = !off;
        note.textContent = off ? (list.length > 0 ? t('permissions.offWithItems', { count: list.length }) : t('permissions.off')) : '';
        renderToolbar();
        if (list.length === 0) {
            body.replaceChildren(el('div', { className: 'ui-empty cn-empty', attrs: { 'data-testid': 'cn-permissions-empty' } }, [
                el('span', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(ICONS.shield)]),
                el('p', { className: 'ui-empty-title', text: t('permissions.empty.title') }),
                el('p', { className: 'ui-empty-text', text: t('permissions.empty.text') }),
            ]));
            return;
        }
        body.replaceChildren(el('div', { className: 'cn-grid cn-perm-grid' }, groupByAgent(list, callbacks.monogramOf).map((group, index) => {
            const nameId = `cn-perm-${id}-${index}`;
            return el('article', { className: 'ui-card cn-card cn-perm-card', attrs: { 'aria-labelledby': nameId, 'data-agent': group.agentRef, 'data-testid': 'cn-permissions-card' } }, [
                el('header', { className: 'cn-card-head' }, [
                    el('span', { className: 'cn-tile', text: group.monogram, attrs: { 'aria-hidden': 'true', 'data-kind': 'agent' } }),
                    el('div', { className: 'cn-card-title' }, [
                        el('h4', { className: 'cn-card-name', text: group.agentName, attrs: { id: nameId, title: group.agentName } }),
                        el('span', { className: 'cn-card-kind', text: group.items.length === 1 ? t('permissions.rememberedOne') : t('permissions.rememberedMany', { count: group.items.length }) }),
                    ]),
                ]),
                el('ul', { className: 'cn-perm-list', attrs: { 'aria-labelledby': nameId } }, group.items.map((item) => {
                    const row = el('li', { className: 'cn-perm-row', attrs: { 'data-kind': item.toolKind, 'data-decision': item.decision, 'data-testid': 'cn-permissions-row' } });
                    const revokeButton = button(t('permissions.revoke'), 'ui-button is-sm is-ghost cn-action cn-perm-revoke', {
                        'data-action': 'revoke',
                        'aria-label': t('permissions.revokeLabel', { kind: toolKindLabel(item.toolKind), agent: item.agentName }),
                    });
                    revokeButton.addEventListener('click', () => void revoke(item, row));
                    row.append(
                        el('div', { className: 'cn-perm-what' }, [
                            el('span', { className: 'cn-perm-kind', text: toolKindLabel(item.toolKind) }),
                            el('span', { className: 'cn-perm-when', text: rememberedWhen(item.rememberedAt) }),
                        ]),
                        el('span', { className: `ui-badge ${item.decision === 'allow' ? 'is-ok' : 'is-crit'} cn-perm-badge`, text: decisionLabel(item.decision) }),
                        revokeButton,
                    );
                    return row;
                })),
            ]);
        })));
    }

    async function refresh(): Promise<void> {
        try {
            list = await api.listDecisions();
        } catch (error) {
            callbacks.onStatus(errorText(error));
        }
        render();
        callbacks.onChanged?.(list);
    }

    render();
    return { element, refresh };
}
