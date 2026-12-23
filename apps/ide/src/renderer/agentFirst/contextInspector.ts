import type { AgentSessionState, ContextFileView, ContextInspectionView } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';
import { compactTokens, contextFileGroups, lastMessageAttachments } from './contextModel.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #944 (M3): the context inspector, a popover under the chat's context meter.
 * It answers "what is filling my context?": the tokens the agent reports, the
 * instruction files it loads on its own from its folder (each with an
 * ESTIMATED size, characters / 4, flagged past the threshold, and a click
 * that opens it), the MCP servers its session got, and the attachments of the
 * person's last message. The files are read in main when it opens
 * (`contextFiles`), so an edited file shows its new size the next time.
 *
 * Keyboard: the meter is a button (Enter / Space open it), focus moves into
 * the popover, Tab walks its buttons, Esc closes it and gives the focus back.
 */

export interface ContextInspectorDeps {
    load(): Promise<ContextInspectionView>;
    state(): AgentSessionState | null;
    openFile(path: string): void;
    copy(text: string): void;
    onStatus(message: string): void;
}

export interface ContextInspector {
    readonly isOpen: boolean;
    toggle(anchor: HTMLElement): void;
    close(): void;
    dispose(): void;
}

const ICONS = {
    file: 'M6 3h8l4 4v14H6zM14 3v4h4',
    warn: 'M12 4l9 16H3zM12 10v4M12 17v.5',
    server: 'M4 5h16v5H4zM4 14h16v5H4zM7 7.5h.5M7 16.5h.5',
    clip: 'M8 12l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l7-7',
} as const;

let inspectorCount = 0;

export function createContextInspector(deps: ContextInspectorDeps): ContextInspector {
    inspectorCount += 1;
    const titleId = `af-context-title-${inspectorCount}`;
    const panel = el('div', { className: 'af-context-pop', attrs: { role: 'dialog', 'aria-labelledby': titleId, hidden: '', tabindex: '-1', 'data-testid': 'af-context-inspector' } });
    let anchor: HTMLElement | null = null;
    let generation = 0;

    function section(label: string, testId: string, children: readonly Node[]): HTMLElement {
        return el('section', { className: 'af-context-section', attrs: { 'data-testid': testId } }, [el('h4', { className: 'ui-section-label', text: label }), ...children]);
    }

    function fileRow(file: ContextFileView, threshold: number): HTMLElement {
        const inside = file.workspacePath !== null;
        const button = el('button', {
            className: 'af-context-file',
            attrs: {
                type: 'button',
                'data-testid': 'af-context-file',
                'data-oversize': String(file.oversize),
                title: inside ? t('chat.inspector.openFile', { path: file.display }) : t('chat.inspector.copyPath', { path: file.path }),
            },
        }, [
            icon(file.oversize ? ICONS.warn : ICONS.file, 'af-context-file-icon'),
            el('span', { className: 'af-context-file-main' }, [
                el('span', { className: 'af-context-file-name', text: file.display }),
                el('span', { className: 'af-context-file-sub', text: inside ? t('chat.inspector.readBy', { agents: file.readBy.join(', ') }) : t('chat.inspector.outside', { agents: file.readBy.join(', ') }) }),
            ]),
            el('span', { className: file.oversize ? 'ui-badge is-warn' : 'ui-badge', text: t('chat.inspector.tokens', { tokens: compactTokens(file.tokens) }), attrs: { title: t('chat.inspector.tokensTitle', { tokens: file.tokens.toLocaleString(), chars: file.chars.toLocaleString() }) } }),
        ]);
        button.addEventListener('click', () => {
            if (file.workspacePath !== null) {
                deps.openFile(file.workspacePath);
                close();
            } else {
                deps.copy(file.path);
                deps.onStatus(t('chat.inspector.pathCopied'));
            }
        });
        const row = el('li', { className: 'af-context-row' }, [button]);
        if (file.oversize) {
            row.append(el('p', { className: 'af-context-reason', attrs: { 'data-testid': 'af-context-oversize' }, text: t('chat.inspector.oversize', { threshold: threshold.toLocaleString() }) }));
        }
        return row;
    }

    function usageSection(state: AgentSessionState | null): HTMLElement {
        const usage = state?.usage ?? null;
        if (!usage) {
            return section(t('chat.inspector.window'), 'af-context-usage', [el('p', { className: 'af-context-note', text: t('chat.inspector.noUsage') })]);
        }
        const percent = usage.size > 0 ? Math.min(100, Math.round((usage.used / usage.size) * 100)) : 0;
        const bar = el('div', { className: 'af-context-bar', attrs: { role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': String(usage.size), 'aria-valuenow': String(usage.used), 'aria-label': t('chat.inspector.window') } }, [
            el('span', { className: 'af-context-bar-fill' }),
        ]);
        (bar.firstElementChild as HTMLElement).style.width = `${percent}%`;
        return section(t('chat.inspector.window'), 'af-context-usage', [
            el('p', { className: 'af-context-usage-text', text: t('chat.inspector.used', { used: usage.used.toLocaleString(), size: usage.size.toLocaleString(), percent }) }),
            bar,
            el('p', { className: 'af-context-note', text: t('chat.inspector.usedSource') }),
        ]);
    }

    function filesSection(view: ContextInspectionView): HTMLElement {
        if (view.files.length === 0) {
            return section(t('chat.inspector.files'), 'af-context-files', [el('p', { className: 'af-context-note', text: t('chat.inspector.noFiles') })]);
        }
        const groups = contextFileGroups(view.files);
        const lists: Node[] = [];
        if (groups.folder.length) {
            lists.push(el('ul', { className: 'af-context-list' }, groups.folder.map((file) => fileRow(file, view.threshold))));
        }
        if (groups.parents.length) {
            lists.push(el('p', { className: 'af-context-group', text: t('chat.inspector.parents') }));
            lists.push(el('ul', { className: 'af-context-list' }, groups.parents.map((file) => fileRow(file, view.threshold))));
        }
        const flagged = view.files.filter((file) => file.oversize).length;
        return section(t('chat.inspector.files'), 'af-context-files', [
            el('p', { className: 'af-context-summary', attrs: { 'data-testid': 'af-context-total' }, text: flagged
                ? t('chat.inspector.totalFlagged', { tokens: compactTokens(view.totalTokens), count: view.files.length, flagged })
                : t('chat.inspector.total', { tokens: compactTokens(view.totalTokens), count: view.files.length }) }),
            ...lists,
            el('p', { className: 'af-context-note', attrs: { 'data-testid': 'af-context-estimate' }, text: t('chat.inspector.estimate') }),
        ]);
    }

    function mcpSection(view: ContextInspectionView): HTMLElement {
        if (view.mcpServers === null) {
            return section(t('chat.inspector.mcp'), 'af-context-mcp', [el('p', { className: 'af-context-note', text: t('chat.inspector.mcpNotStarted') })]);
        }
        if (view.mcpServers.length === 0) {
            return section(t('chat.inspector.mcp'), 'af-context-mcp', [el('p', { className: 'af-context-note', text: t('chat.inspector.mcpNone') })]);
        }
        return section(t('chat.inspector.mcp'), 'af-context-mcp', [el('ul', { className: 'af-context-list' }, view.mcpServers.map((server) => el('li', { className: 'af-context-item', attrs: { 'data-testid': 'af-context-mcp-server' } }, [
            icon(ICONS.server, 'af-context-file-icon'),
            el('span', { className: 'af-context-file-name', text: server.name }),
            el('span', { className: 'ui-badge', text: server.transport }),
        ])))]);
    }

    function attachmentsSection(state: AgentSessionState | null): HTMLElement {
        const last = lastMessageAttachments(state);
        if (!last) {
            return section(t('chat.inspector.attachments'), 'af-context-attachments', [el('p', { className: 'af-context-note', text: t('chat.inspector.noMessage') })]);
        }
        if (last.labels.length === 0 && last.images === 0) {
            return section(t('chat.inspector.attachments'), 'af-context-attachments', [el('p', { className: 'af-context-note', text: t('chat.inspector.noAttachments') })]);
        }
        const rows = last.labels.map((label) => el('li', { className: 'af-context-item', attrs: { 'data-testid': 'af-context-attachment' } }, [icon(ICONS.clip, 'af-context-file-icon'), el('span', { className: 'af-context-file-name', text: label })]));
        if (last.images > 0) {
            rows.push(el('li', { className: 'af-context-item' }, [icon(ICONS.clip, 'af-context-file-icon'), el('span', { className: 'af-context-file-name', text: t('chat.inspector.images', { count: last.images }) })]));
        }
        return section(t('chat.inspector.attachments'), 'af-context-attachments', [el('ul', { className: 'af-context-list' }, rows)]);
    }

    function draw(view: ContextInspectionView | null, error: string | null): void {
        const state = deps.state();
        const body: Node[] = [usageSection(state)];
        if (error !== null) {
            body.push(section(t('chat.inspector.files'), 'af-context-files', [el('p', { className: 'af-context-note is-error', text: t('chat.inspector.failed', { error }) })]));
        } else if (view === null) {
            body.push(section(t('chat.inspector.files'), 'af-context-files', [el('p', { className: 'af-context-note', text: t('chat.inspector.loading') })]));
        } else {
            body.push(filesSection(view), mcpSection(view));
        }
        body.push(attachmentsSection(state));
        panel.replaceChildren(el('h3', { className: 'af-context-title', attrs: { id: titleId }, text: t('chat.inspector.title') }), ...body);
    }

    function place(): void {
        if (!anchor) {
            return;
        }
        const rect = anchor.getBoundingClientRect();
        const width = Math.min(400, window.innerWidth - 16);
        panel.style.width = `${width}px`;
        panel.style.top = `${Math.round(rect.bottom + 4)}px`;
        panel.style.left = `${Math.round(Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)))}px`;
        panel.style.maxHeight = `${Math.max(160, window.innerHeight - rect.bottom - 16)}px`;
    }

    function onKey(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close(true);
        }
    }
    function onPointer(event: PointerEvent): void {
        const target = event.target as Node | null;
        if (target && !panel.contains(target) && !anchor?.contains(target)) {
            close();
        }
    }
    const onResize = (): void => close();

    function open(target: HTMLElement): void {
        anchor = target;
        anchor.setAttribute('aria-expanded', 'true');
        if (!panel.isConnected) {
            document.body.append(panel);
        }
        panel.hidden = false;
        draw(null, null);
        place();
        panel.focus();
        panel.addEventListener('keydown', onKey);
        document.addEventListener('pointerdown', onPointer, true);
        window.addEventListener('resize', onResize);
        const mine = ++generation;
        deps.load().then((view) => {
            if (mine === generation && !panel.hidden) {
                draw(view, null);
                place();
            }
        }, (error: unknown) => {
            if (mine === generation && !panel.hidden) {
                draw(null, errorText(error));
            }
        });
    }

    function close(returnFocus = false): void {
        if (panel.hidden) {
            return;
        }
        generation += 1;
        panel.hidden = true;
        panel.removeEventListener('keydown', onKey);
        document.removeEventListener('pointerdown', onPointer, true);
        window.removeEventListener('resize', onResize);
        anchor?.setAttribute('aria-expanded', 'false');
        if (returnFocus) {
            anchor?.focus();
        }
    }

    return {
        get isOpen() {
            return !panel.hidden;
        },
        toggle(target: HTMLElement): void {
            if (panel.hidden) {
                open(target);
            } else {
                close(true);
            }
        },
        close: () => close(),
        dispose(): void {
            close();
            panel.remove();
        },
    };
}
