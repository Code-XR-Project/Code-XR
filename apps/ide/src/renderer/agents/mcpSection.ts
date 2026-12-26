import { catalogEntry } from '@codexr/mcp-config/catalog.js';
import type { AgentsApi, McpServerView, McpTestResult } from '../../shared/agents.ts';
import type { CodeXRApi } from '../../shared/api.ts';
import { joinArgs } from '../../shared/argLine.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { askConfirm } from '../confirmDialog.ts';
import { showContextMenu } from '../contextMenu.ts';
import { el } from '../dom.ts';
import { createCatalogView } from './mcpCatalogView.ts';
import { createImportView } from './mcpImportView.ts';
import { firstLine, focusKeyOf, focusFallbacks, monogramOf, problemText, serverStatus, targetOf, toolCounts } from './mcpPanelModel.ts';
import { createServerForm, type ServerDraft } from './mcpServerForm.ts';
import { badge, button, errorText, ICON, status, svg, switchInput, tile } from './mcpUi.ts';
import './mcp.css';

/**
 * The MCP panel (A12, #709, #710): the servers whose tools agents can be
 * given. Designed for the full-width Connectors page (700-1100px) and still
 * usable in a ~300px side bar (container queries in mcp.css).
 *
 * - Installed: one card per server (monogram tile, name, transport, status
 *   dot and word, "N tools · M off", on/off switch, an overflow menu with
 *   Test connection, Edit, View log and Remove), its tools behind a
 *   disclosure with a switch each, an error strip with Retry and View log.
 * - Catalog: packages/mcp-config's curated servers, with search, categories
 *   and a detail that pre-fills the form.
 * - Add custom and Import JSON.
 *
 * Secrets never come back here: the main process returns variable names and
 * whether each has a value. Local commands are confirmed natively by the
 * main process before anything runs.
 */

export interface McpSection {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
}

export interface McpSectionCallbacks {
    onStatus(message: string): void;
    onChanged(): void;
    /** Opens a docs link in the system browser; defaults to the workspace API. */
    openExternal?(url: string): void;
    /** Copies text (the log); defaults to the app API. */
    writeClipboard?(text: string): Promise<void>;
}

type Mode = 'installed' | 'catalog' | 'form' | 'import';

/** Each panel gets its own ids: it is mounted in the Agents view and on the Connectors page at once. */
let panels = 0;

const host = (): Partial<Pick<CodeXRApi, 'app' | 'workspace'>> => (globalThis as { codexr?: Partial<Pick<CodeXRApi, 'app' | 'workspace'>> }).codexr ?? {};

export function createMcpSection(api: AgentsApi, callbacks: McpSectionCallbacks): McpSection {
    const openExternal = callbacks.openExternal ?? ((url: string): void => {
        void host().workspace?.openExternalLink(url).catch((failure: unknown) => callbacks.onStatus(errorText(failure)));
    });
    const writeClipboard = callbacks.writeClipboard ?? ((text: string): Promise<void> => host().app?.writeClipboard(text) ?? Promise.reject(new Error('No clipboard.')));

    const headingId = `mcp-heading-${++panels}`;
    let servers: readonly McpServerView[] = [];
    /** Until the first list arrives the panel shows placeholders, never "No MCP servers yet". */
    let load: 'loading' | 'ready' | { error: string } = 'loading';
    let mode: Mode = 'installed';
    let formFor: { existing: McpServerView | null; draft?: ServerDraft } = { existing: null };
    const expanded = new Set<string>();
    const logsOpen = new Set<string>();
    const tests = new Map<string, McpTestResult | 'running'>();
    const busy = new Set<string>();

    // ---- Header ------------------------------------------------------------
    const installedTab = el('button', { attrs: { type: 'button', 'data-mode': 'installed' } });
    const catalogTab = el('button', { text: t('mcp.tab.catalog'), attrs: { type: 'button', 'data-mode': 'catalog' } });
    const tabs = el('div', { className: 'ui-segmented mcp-tabs', attrs: { role: 'group', 'aria-label': t('mcp.title') } }, [installedTab, catalogTab]);
    installedTab.addEventListener('click', () => setMode('installed'));
    catalogTab.addEventListener('click', () => {
        catalog.reset();
        setMode('catalog');
    });
    const importButton = button(t('mcp.importJson'), { icon: ICON.importJson, action: 'import-mcp-json' });
    importButton.addEventListener('click', () => setMode('import'));
    const addButton = button(t('mcp.addCustom'), { kind: 'primary', icon: ICON.plus, action: 'add-mcp-server' });
    addButton.addEventListener('click', () => openForm(null));
    const header = el('header', { className: 'mcp-head' }, [
        // `.mcp-panel-header` is the title block a host page hides when it has its own heading (Connectors).
        el('div', { className: 'mcp-head-text mcp-panel-header' }, [
            el('h3', { className: 'mcp-title', text: t('mcp.title'), attrs: { id: headingId } }),
            el('p', { className: 'mcp-subtitle', text: t('mcp.subtitle') }),
        ]),
        el('div', { className: 'mcp-head-actions' }, [tabs, el('div', { className: 'mcp-head-buttons' }, [importButton, addButton])]),
    ]);

    const body = el('div', { className: 'mcp-body' });
    // One persistent live region: a test result is announced once, when it arrives, not on every redraw.
    const live = el('p', { className: 'sr-only', attrs: { role: 'status', 'data-testid': 'mcp-live' } });
    const element = el('section', { className: 'agents-section mcp-panel', attrs: { 'aria-labelledby': headingId, 'data-testid': 'mcp-panel' } }, [header, body, live]);

    const catalog = createCatalogView({
        api,
        servers: () => servers,
        openExternal,
        openForm: (draft) => openForm(null, draft),
        onAdded: (saved) => {
            reportSaved(saved);
            expanded.add(saved.id);
            setMode('installed');
            void refresh();
        },
    });

    function setMode(next: Mode): void {
        mode = next;
        render();
    }

    function openForm(existing: McpServerView | null, draft?: ServerDraft): void {
        formFor = draft ? { existing, draft } : { existing };
        setMode('form');
    }

    function reportSaved(saved: McpServerView): void {
        const tools = saved.tools.length === 1 ? t('mcp.tools.one') : t('mcp.tools.many', { count: saved.tools.length });
        callbacks.onStatus(saved.status === 'error' ? t('mcp.savedFailed', { name: saved.name, error: saved.error ?? '' }) : t('mcp.saved', { name: saved.name, tools }));
        callbacks.onChanged();
    }

    async function refresh(): Promise<void> {
        try {
            servers = await api.listMcpServers();
            load = 'ready';
        } catch (failure) {
            // Shown in the panel with Retry; the servers already listed stay until a list succeeds.
            if (load !== 'ready') {
                load = { error: errorText(failure) };
                if (mode === 'installed') {
                    render();
                }
                return;
            }
            callbacks.onStatus(errorText(failure));
            return;
        }
        serversChanged();
    }

    /** Shows what changed in the servers: a form, an import or the catalogue open meanwhile keeps what was typed in it. */
    function serversChanged(): void {
        if (mode === 'installed') {
            render();
        } else {
            renderHeader();
        }
    }

    function renderHeader(): void {
        installedTab.replaceChildren(el('span', { text: t('mcp.tab.installed') }), el('span', { className: 'mcp-tab-count', text: String(servers.length) }));
        installedTab.setAttribute('aria-pressed', String(mode === 'installed' || mode === 'form'));
        catalogTab.setAttribute('aria-pressed', String(mode === 'catalog'));
        element.dataset['mode'] = mode;
        // The empty state carries Import JSON and Add custom itself: no second copy in the header.
        const bare = mode === 'installed' && load === 'ready' && servers.length === 0;
        importButton.hidden = bare;
        addButton.hidden = bare;
    }

    function render(): void {
        renderHeader();
        if (mode === 'catalog') {
            catalog.render();
            body.replaceChildren(catalog.element);
            return;
        }
        if (mode === 'import') {
            body.replaceChildren(createImportView({
                api,
                onCancel: () => setMode('installed'),
                onImported: (outcome) => {
                    const lines = [outcome.cancelled ? t('mcp.import.cancelled') : outcome.imported.length === 1 ? t('mcp.import.doneOne') : t('mcp.import.done', { count: outcome.imported.length })];
                    for (const skipped of outcome.skipped) {
                        lines.push(t('mcp.import.skipped', { name: skipped.key, reason: problemText(skipped.code, skipped.subject, skipped.reason) }));
                    }
                    callbacks.onStatus(lines.join(' '));
                    callbacks.onChanged();
                    setMode('installed');
                    void refresh();
                },
            }));
            return;
        }
        if (mode === 'form') {
            body.replaceChildren(createServerForm({
                api,
                existing: formFor.existing,
                ...(formFor.draft ? { draft: formFor.draft } : {}),
                onCancel: () => setMode('installed'),
                onSaved: (saved) => {
                    reportSaved(saved);
                    expanded.add(saved.id);
                    setMode('installed');
                    void refresh();
                },
            }));
            return;
        }
        if (load === 'loading') {
            body.replaceChildren(loadingState());
            return;
        }
        if (typeof load === 'object') {
            body.replaceChildren(errorState(load.error));
            return;
        }
        if (servers.length === 0) {
            body.replaceChildren(emptyState());
            return;
        }
        const focus = focusedControl();
        body.replaceChildren(el('ul', { className: 'mcp-list', attrs: { 'data-testid': 'agents-mcp-servers' } }, servers.map(renderCard)));
        restoreFocus(focus);
    }

    /** The focused control of a card, by the server's id and a stable key (not the node, which a redraw replaces). */
    function focusedControl(): { id: string; key: string } | null {
        const active = element.ownerDocument.activeElement;
        if (!(active instanceof HTMLElement) || !body.contains(active)) {
            return null;
        }
        const id = active.closest<HTMLElement>('[data-mcp-id]')?.dataset['mcpId'];
        const key = focusKeyOf(active);
        return id && key ? { id, key } : null;
    }

    function restoreFocus(focus: { id: string; key: string } | null): void {
        if (!focus) {
            return;
        }
        const card = [...body.querySelectorAll<HTMLElement>('[data-mcp-id]')].find((candidate) => candidate.dataset['mcpId'] === focus.id);
        if (!card) {
            return;
        }
        for (const key of [focus.key, ...focusFallbacks(focus.key)]) {
            const target = [...card.querySelectorAll<HTMLElement>('[data-focus-key]')].find((candidate) => candidate.dataset['focusKey'] === key);
            if (target && !(target as HTMLButtonElement).disabled) {
                target.focus();
                return;
            }
        }
    }

    /** Marks a control so focus can find it again after a redraw. */
    function keyed<T extends HTMLElement>(control: T, key: string): T {
        control.dataset['focusKey'] = key;
        return control;
    }

    /** While a server is busy its controls stay focusable but do nothing (disabling them would drop the focus). */
    function holdWhileBusy(control: HTMLElement, isBusy: boolean): void {
        if (!isBusy) {
            return;
        }
        control.setAttribute('aria-disabled', 'true');
        control.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
        }, { capture: true });
    }

    /** Two placeholder cards in the shape of a server card while the list loads. */
    function loadingState(): HTMLElement {
        const ghost = (): HTMLElement => el('li', { className: 'ui-card mcp-card mcp-card-ghost', attrs: { 'aria-hidden': 'true' } }, [
            el('div', { className: 'mcp-card-main' }, [
                el('span', { className: 'mcp-tile mcp-tile-ghost' }),
                el('div', { className: 'mcp-card-body' }, [el('span', { className: 'ui-skeleton mcp-ghost-name' }), el('span', { className: 'ui-skeleton mcp-ghost-target' })]),
            ]),
        ]);
        return el('div', { attrs: { 'data-testid': 'mcp-loading', 'aria-busy': 'true' } }, [
            el('p', { className: 'sr-only', text: t('mcp.loading') }),
            el('ul', { className: 'mcp-list' }, [ghost(), ghost()]),
        ]);
    }

    function errorState(message: string): HTMLElement {
        const retry = button(t('mcp.action.retry'), { kind: 'primary', small: true, icon: ICON.refresh, action: 'mcp-list-retry' });
        retry.addEventListener('click', () => {
            load = 'loading';
            render();
            void refresh();
        });
        return el('div', { className: 'ui-empty is-error mcp-empty', attrs: { 'data-testid': 'mcp-list-error' } }, [
            el('div', { className: 'ui-empty-icon' }, [svg(ICON.plug)]),
            el('p', { className: 'ui-empty-title', text: t('mcp.loadFailed') }),
            el('p', { className: 'ui-empty-text', text: message }),
            el('div', { className: 'ui-empty-actions' }, [retry]),
        ]);
    }

    function emptyState(): HTMLElement {
        const browse = button(t('mcp.empty.browse'), { kind: 'primary', action: 'browse-catalog' });
        browse.addEventListener('click', () => setMode('catalog'));
        const paste = button(t('mcp.importJson'), { icon: ICON.importJson, action: 'empty-import' });
        paste.addEventListener('click', () => setMode('import'));
        const custom = button(t('mcp.addCustom'), { kind: 'ghost', icon: ICON.plus, action: 'empty-add' });
        custom.addEventListener('click', () => openForm(null));
        return el('div', { className: 'ui-empty mcp-empty', attrs: { 'data-testid': 'mcp-empty' } }, [
            el('div', { className: 'ui-empty-icon' }, [svg(ICON.plug)]),
            el('p', { className: 'ui-empty-title', text: t('mcp.empty.title') }),
            el('p', { className: 'ui-empty-text', text: t('mcp.empty.text') }),
            el('div', { className: 'ui-empty-actions' }, [browse, paste, custom]),
        ]);
    }

    /** Runs a server action, then redraws with the server it returns. */
    function update(id: string, work: Promise<McpServerView>): void {
        busy.add(id);
        render();
        work.then((view) => {
            servers = servers.map((server) => (server.id === view.id ? view : server));
            callbacks.onChanged();
        }, (failure: unknown) => callbacks.onStatus(errorText(failure))).finally(() => {
            busy.delete(id);
            serversChanged();
        });
    }

    function testServer(server: McpServerView): void {
        tests.set(server.id, 'running');
        render();
        api.testMcpServer(server.id).then((result) => {
            tests.set(server.id, result);
            const tools = result.toolCount === 1 ? t('mcp.tools.one') : t('mcp.tools.many', { count: result.toolCount });
            live.textContent = result.ok ? t('mcp.announce.testOk', { name: server.name, ms: result.ms, tools }) : t('mcp.announce.testFailed', { name: server.name, error: firstLine(result.error ?? '') });
            servers = servers.map((other) => (other.id === result.server.id ? result.server : other));
            callbacks.onChanged();
        }, (failure: unknown) => {
            tests.delete(server.id);
            callbacks.onStatus(errorText(failure));
        }).finally(serversChanged);
    }

    async function removeServer(server: McpServerView): Promise<void> {
        if (!await askConfirm(t('mcp.remove.confirm', { name: server.name }))) {
            return;
        }
        try {
            await api.removeMcpServer(server.id);
            callbacks.onStatus(t('mcp.removed', { name: server.name }));
            callbacks.onChanged();
            expanded.delete(server.id);
            logsOpen.delete(server.id);
            tests.delete(server.id);
            await refresh();
        } catch (failure) {
            callbacks.onStatus(errorText(failure));
        }
    }

    function toggleLog(id: string, open = !logsOpen.has(id)): void {
        if (open) {
            logsOpen.add(id);
        } else {
            logsOpen.delete(id);
        }
        render();
    }

    function renderCard(server: McpServerView): HTMLElement {
        const state = serverStatus(server);
        const counts = toolCounts(server);
        const test = tests.get(server.id);
        const isBusy = busy.has(server.id) || test === 'running';
        const countText = counts.total === 0
            ? t('mcp.tools.none')
            : `${counts.total === 1 ? t('mcp.tools.one') : t('mcp.tools.many', { count: counts.total })}${counts.off > 0 ? ` · ${t('mcp.tools.off', { count: counts.off })}` : ''}`;
        const target = targetOf(server, joinArgs);

        const toggle = keyed(switchInput(t('mcp.server.switch', { name: server.name }), server.enabled, 'mcp-server-switch'), 'switch');
        holdWhileBusy(toggle, isBusy);
        toggle.addEventListener('change', () => update(server.id, api.saveMcpServer({
            name: server.name,
            transport: server.transport,
            enabled: toggle.checked,
            ...(server.transport === 'stdio' ? { command: server.command, args: server.args } : { url: server.url }),
        }, server.id)));
        const more = keyed(button(t('mcp.server.more', { name: server.name }), { kind: 'ghost', small: true, iconOnly: true, icon: ICON.more, action: 'mcp-more' }), 'more');
        more.setAttribute('aria-haspopup', 'menu');
        more.addEventListener('click', () => {
            const rect = more.getBoundingClientRect();
            showContextMenu([
                { label: t('mcp.action.test'), run: () => testServer(server), enabled: !isBusy, testId: 'mcp-menu-test' },
                { label: t('mcp.action.edit'), run: () => openForm(server), testId: 'mcp-menu-edit' },
                { label: t('mcp.action.log'), run: () => toggleLog(server.id, true), testId: 'mcp-menu-log' },
                { separator: true },
                { label: t('mcp.action.remove'), run: () => void removeServer(server), testId: 'mcp-menu-remove' },
            ], rect.right - 180, rect.bottom + 4, { label: t('mcp.server.more', { name: server.name }) });
        });

        const statusNode = test === 'running'
            ? el('span', { className: 'mcp-status', attrs: { 'data-tone': 'busy' } }, [el('span', { className: 'ui-spinner', attrs: { 'aria-hidden': 'true' } }), el('span', { text: t('mcp.test.running') })])
            : status(state.tone, t(state.key));
        const card = el('li', { className: 'ui-card mcp-card', attrs: { 'data-mcp-id': server.id, 'data-status': server.enabled ? server.status : 'off', 'aria-busy': String(isBusy) } }, [
            el('div', { className: 'mcp-card-main' }, [
                tile(monogramOf(server.name, server.catalogId ? catalogEntry(server.catalogId)?.monogram : undefined)),
                el('div', { className: 'mcp-card-body' }, [
                    el('div', { className: 'mcp-card-title' }, [
                        el('span', { className: 'mcp-card-name', text: server.name }),
                        badge(server.transport === 'stdio' ? t('mcp.transport.stdio') : t('mcp.transport.http')),
                        ...(server.serverInfo ? [el('span', { className: 'mcp-muted mcp-small mcp-server-info', text: server.serverInfo })] : []),
                    ]),
                    el('code', { className: 'mcp-target', text: target, attrs: { title: target } }),
                ]),
                el('div', { className: 'mcp-card-meta' }, [statusNode]),
                el('div', { className: 'mcp-card-controls' }, [toggle, more]),
            ]),
        ]);

        // Inline result of "Test connection", or the error strip.
        if (test && test !== 'running' && test.ok) {
            const tools = test.toolCount === 1 ? t('mcp.tools.one') : t('mcp.tools.many', { count: test.toolCount });
            const dismiss = keyed(button(t('mcp.action.close'), { kind: 'ghost', small: true, iconOnly: true, icon: ICON.close, action: 'mcp-test-dismiss' }), 'test-dismiss');
            dismiss.addEventListener('click', () => {
                tests.delete(server.id);
                render();
            });
            card.append(el('div', { className: 'mcp-strip is-ok', attrs: { 'data-testid': 'mcp-test-result' } }, [
                status('ok', t('mcp.test.ok', { ms: test.ms, tools })),
                ...(test.serverInfo ? [el('span', { className: 'mcp-muted mcp-small', text: test.serverInfo })] : []),
                el('span', { className: 'mcp-strip-spacer' }),
                dismiss,
            ]));
        }
        const failure = test && test !== 'running' && !test.ok ? test.error : server.error;
        if (failure && test !== 'running') {
            const retry = keyed(button(t('mcp.action.retry'), { small: true, icon: ICON.refresh, action: 'mcp-retry' }), 'retry');
            retry.addEventListener('click', () => testServer(server));
            const viewLog = keyed(button(t('mcp.action.log'), { kind: 'ghost', small: true, action: 'mcp-view-log' }), 'view-log');
            viewLog.addEventListener('click', () => toggleLog(server.id, true));
            const timing = test && !test.ok ? `${t('mcp.test.failed', { ms: test.ms })}: ` : '';
            // No live role: the strip is redrawn with the card; the failure is announced once through `live`.
            card.append(el('div', { className: 'mcp-strip is-crit', attrs: { 'data-testid': 'mcp-error-strip' } }, [
                el('span', { className: 'ui-dot is-crit', attrs: { 'aria-hidden': 'true' } }),
                el('span', { className: 'mcp-strip-text', text: `${timing}${firstLine(failure)}`, attrs: { title: failure } }),
                el('span', { className: 'mcp-strip-actions' }, [retry, viewLog]),
            ]));
        }

        // Tools behind a disclosure.
        const isOpen = expanded.has(server.id);
        const disclosure = el('button', { className: 'mcp-disclosure', attrs: { type: 'button', 'aria-expanded': String(isOpen), 'data-action': 'mcp-tools', 'data-focus-key': 'tools' } }, [
            svg(ICON.chevron),
            el('span', { text: t('mcp.tools.show') }),
            el('span', { className: 'mcp-muted mcp-count', text: countText }),
        ]);
        disclosure.addEventListener('click', () => {
            if (expanded.has(server.id)) {
                expanded.delete(server.id);
            } else {
                expanded.add(server.id);
            }
            render();
        });
        // View log lives in the overflow menu and on the error strip, not on every card.
        card.append(el('div', { className: 'mcp-card-foot' }, [disclosure]));
        if (isOpen) {
            card.append(renderTools(server, isBusy));
        }
        if (logsOpen.has(server.id)) {
            card.append(renderLog(server));
        }
        return card;
    }

    function renderTools(server: McpServerView, isBusy: boolean): HTMLElement {
        if (server.tools.length === 0) {
            const testButton = keyed(button(t('mcp.action.test'), { small: true, action: 'mcp-test-empty' }), 'test-empty');
            testButton.addEventListener('click', () => testServer(server));
            return el('div', { className: 'mcp-tools is-empty' }, [el('p', { className: 'mcp-muted mcp-small', text: t('mcp.tools.emptyList') }), testButton]);
        }
        const allOn = keyed(button(t('mcp.tools.allOn'), { kind: 'ghost', small: true, action: 'mcp-tools-all-on' }), 'all-on');
        const allOff = keyed(button(t('mcp.tools.allOff'), { kind: 'ghost', small: true, action: 'mcp-tools-all-off' }), 'all-off');
        allOn.disabled = server.tools.every((tool) => tool.enabled);
        allOff.disabled = server.tools.every((tool) => !tool.enabled);
        holdWhileBusy(allOn, isBusy);
        holdWhileBusy(allOff, isBusy);
        allOn.addEventListener('click', () => update(server.id, api.setMcpToolEnabled(server.id, null, true)));
        allOff.addEventListener('click', () => update(server.id, api.setMcpToolEnabled(server.id, null, false)));
        return el('div', { className: 'mcp-tools', attrs: { 'data-testid': 'mcp-tools' } }, [
            el('div', { className: 'mcp-tools-head' }, [allOn, allOff]),
            el('ul', { className: 'mcp-tool-list' }, server.tools.map((tool) => {
                const toolSwitch = keyed(switchInput(t('mcp.tools.switch', { tool: tool.toolName }), tool.enabled), `tool:${tool.toolName}`);
                holdWhileBusy(toolSwitch, isBusy);
                toolSwitch.addEventListener('change', () => update(server.id, api.setMcpToolEnabled(server.id, tool.toolName, toolSwitch.checked)));
                return el('li', { className: 'mcp-tool', attrs: { 'data-tool': tool.toolName, 'data-enabled': String(tool.enabled) } }, [
                    el('div', { className: 'mcp-tool-text' }, [
                        el('code', { className: 'mcp-tool-name', text: tool.toolName }),
                        ...(tool.description ? [el('span', { className: 'mcp-tool-desc', text: firstLine(tool.description, 220), attrs: { title: tool.description } })] : []),
                    ]),
                    toolSwitch,
                ]);
            })),
        ]);
    }

    function renderLog(server: McpServerView): HTMLElement {
        const pre = el('pre', { className: 'mcp-log-text', attrs: { tabindex: '0', 'data-testid': 'mcp-log' } });
        const note = el('p', { className: 'mcp-muted mcp-small', attrs: { hidden: '' } });
        let latest = '';
        const load = (): void => {
            api.mcpServerLog(server.id).then((log) => {
                latest = log.text;
                pre.textContent = log.text || t('mcp.log.empty');
                pre.classList.toggle('is-empty', !log.text);
                note.hidden = !log.truncated;
                note.textContent = t('mcp.log.truncated', { count: log.lineCount });
                pre.scrollTop = pre.scrollHeight;
            }, (failure: unknown) => {
                pre.textContent = errorText(failure);
            });
        };
        const copy = keyed(button(t('mcp.action.copy'), { small: true, icon: ICON.copy, action: 'mcp-log-copy' }), 'log-copy');
        copy.addEventListener('click', () => {
            writeClipboard(latest).then(() => {
                copy.querySelector('span')?.replaceChildren(t('mcp.action.copied'));
                setTimeout(() => copy.querySelector('span')?.replaceChildren(t('mcp.action.copy')), 1500);
            }, (failure: unknown) => callbacks.onStatus(errorText(failure)));
        });
        const reload = keyed(button(t('mcp.action.reload'), { kind: 'ghost', small: true, icon: ICON.refresh, action: 'mcp-log-reload' }), 'log-reload');
        reload.addEventListener('click', load);
        const close = keyed(button(t('mcp.action.close'), { kind: 'ghost', small: true, iconOnly: true, icon: ICON.close, action: 'mcp-log-close' }), 'log-close');
        close.addEventListener('click', () => toggleLog(server.id, false));
        load();
        return el('div', { className: 'mcp-log' }, [
            el('div', { className: 'mcp-log-head' }, [
                el('span', { className: 'mcp-log-title', text: t('mcp.log.title') }),
                el('span', { className: 'mcp-strip-spacer' }),
                copy,
                reload,
                close,
            ]),
            pre,
            note,
        ]);
    }

    render();
    return { element, refresh };
}
