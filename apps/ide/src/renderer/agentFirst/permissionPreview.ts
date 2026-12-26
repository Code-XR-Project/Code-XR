import type { AgentSessionsApi, PendingEditImpactView, PendingEditView, TranscriptItem } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import { changeCounts } from './chatModel.ts';
import { impactView, permissionEditOf, previewLines, type PermissionEdit } from './permissionPreviewModel.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #948 (M8): the diff preview and the Code-XR metric impact on the card of a
 * permission to edit or write a file. The card's buttons never wait for it:
 * the diff comes from the request's own tool call, at once; the full diff and
 * the metrics are asked of main (which reads the file inside the project and
 * runs the backend in a child process, with a timeout) and fill in when they
 * arrive. One request per permission, kept while the window lives, so a
 * redraw of the card does not measure again.
 */

export interface PermissionPreviewDeps {
    readonly api: Pick<AgentSessionsApi, 'pendingEdit' | 'pendingEditImpact'>;
    /** The Problems complexity limit, for naming the functions the edit pushes past it. */
    complexityLimit(): number;
    /** Opens the full diff in the editor's diff view (no link without it). */
    openDiff?(path: string, original: string, modified: string, title: string): void;
    onStatus(message: string): void;
    /** The file link of the card's head (the chat's own). */
    fileLink(path: string): HTMLElement;
}

interface Requests {
    readonly edit: Promise<PendingEditView | null>;
    readonly impact: Promise<PendingEditImpactView>;
}

const requests = new Map<string, Requests>();

function requestsFor(api: PermissionPreviewDeps['api'], sessionId: string, permissionId: string, toolCallId: string): Requests {
    const key = `${sessionId}\u0000${permissionId}`;
    let entry = requests.get(key);
    if (!entry) {
        entry = {
            edit: api.pendingEdit(sessionId, toolCallId).catch(() => null),
            impact: api.pendingEditImpact(sessionId, toolCallId).catch((error: unknown): PendingEditImpactView => ({ status: 'unavailable', reason: 'error', message: errorText(error) })),
        };
        requests.set(key, entry);
    }
    return entry;
}

function renderDiff(edit: PermissionEdit): HTMLElement {
    const { lines, more } = previewLines(edit);
    const pre = el('pre', { className: 'af-diff af-permission-diff', attrs: { 'data-testid': 'af-permission-diff' } }, lines.map((line) => el('span', {
        className: `af-diff-line is-${line.kind}`,
        text: line.kind === 'gap' ? (line.text || '...') : `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '} ${line.text}`,
    })));
    if (more > 0) {
        pre.append(el('span', { className: 'af-diff-line is-gap af-permission-more', text: t('permissionPreview.more', { count: more }) }));
    }
    return pre;
}

function fillImpact(box: HTMLElement, result: PendingEditImpactView, limit: number): void {
    const view = impactView(result, limit);
    box.removeAttribute('aria-busy');
    if (view.kind === 'none') {
        box.hidden = true;
        return;
    }
    const label = el('span', { className: 'af-permission-impact-label', text: t('permissionPreview.impact') });
    if (view.kind === 'message') {
        box.replaceChildren(label, el('span', { className: 'muted', text: t(view.key), attrs: view.detail ? { title: view.detail } : {} }));
        return;
    }
    const parts = view.parts.map((part) => el('span', { className: 'af-permission-figure', text: t(part.key, part.values), attrs: { 'data-tone': part.tone } }));
    box.replaceChildren(label, ...parts);
    if (view.hotspots.length > 0) {
        box.append(el('p', { className: 'af-permission-hotspots', text: t('permissionPreview.hotspots', { limit: view.limit, names: view.hotspots.map((hot) => t('permissionPreview.hotspot', { name: hot.name, before: hot.before, after: hot.after })).join(', ') }), attrs: { 'data-testid': 'af-permission-hotspots' } }));
    }
}

/** The preview under a pending permission's title; null when the request edits no file. */
export function renderPermissionPreview(
    sessionId: string,
    item: Extract<TranscriptItem, { kind: 'permission' }>,
    items: readonly TranscriptItem[],
    deps: PermissionPreviewDeps,
): HTMLElement | null {
    const edit = permissionEditOf(items, item.toolCallId);
    if (!edit || !item.toolCallId) {
        return null;
    }
    const pending = requestsFor(deps.api, sessionId, item.id, item.toolCallId);
    const counts = changeCounts(edit.oldText, edit.newText);
    const head = el('div', { className: 'af-diff-head' }, [
        deps.fileLink(edit.path),
        ...(edit.oldText === null ? [el('span', { className: 'ui-badge', text: t('permissionPreview.newFile') })] : []),
        el('span', { className: 'af-diff-counts' }, [el('span', { className: 'is-add', text: `+${counts.added}` }), el('span', { className: 'is-remove', text: ` -${counts.removed}` })]),
    ]);
    if (deps.openDiff) {
        const open = el('button', { className: 'af-link-button af-permission-open-diff', text: t('permissionPreview.openDiff'), attrs: { type: 'button', title: t('permissionPreview.openDiffTitle'), 'data-testid': 'af-permission-open-diff' } });
        open.addEventListener('click', () => {
            void pending.edit.then((view) => {
                if (!view || view.after === null) {
                    deps.onStatus(t('permissionPreview.diffUnavailable'));
                    return;
                }
                const name = view.relativePath.slice(view.relativePath.lastIndexOf('/') + 1);
                deps.openDiff?.(view.relativePath, view.before ?? '', view.after, t('permissionPreview.diffTitle', { name }));
            });
        });
        head.append(open);
    }
    const impact = el('div', { className: 'af-permission-impact', attrs: { role: 'status', 'aria-busy': 'true', 'data-testid': 'af-permission-impact' } }, [
        el('span', { className: 'af-permission-impact-label', text: t('permissionPreview.impact') }),
        el('span', { className: 'muted', text: t('permissionPreview.measuring') }),
    ]);
    void pending.impact.then((result) => fillImpact(impact, result, deps.complexityLimit()));
    return el('div', { className: 'af-diff-block af-permission-preview', attrs: { 'data-testid': 'af-permission-preview' } }, [head, renderDiff(edit), impact]);
}
