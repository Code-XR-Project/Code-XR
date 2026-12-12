import { MCP_CATALOG_CATEGORIES, resolveCatalogEntry, searchCatalog, type LocalizedText, type McpCatalogCategory, type McpCatalogEntry } from '@codexr/mcp-config/catalog.js';
import type { AgentsApi, McpServerView } from '../../shared/agents.ts';
import { joinArgs } from '../../shared/argLine.ts';
import { getLocale, t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { el } from '../dom.ts';
import type { ServerDraft } from './mcpServerForm.ts';
import { badge, button, errorText, field, ICON, input, svg, tile } from './mcpUi.ts';

/**
 * #709: the catalogue of well-known MCP servers (packages/mcp-config): a
 * search box, category chips and a grid of cards; a card opens its detail
 * (what it needs, what will run, its docs) with the fields it needs. "Add
 * server" saves it through the main process, which still confirms the exact
 * command line natively; "Edit command first" opens the full form instead.
 */

export interface CatalogViewOptions {
    readonly api: AgentsApi;
    /** Servers already added, to mark their entries. */
    servers(): readonly McpServerView[];
    openExternal(url: string): void;
    openForm(draft: ServerDraft): void;
    onAdded(server: McpServerView): void;
}

export interface CatalogView {
    readonly element: HTMLElement;
    /** Back to the grid (from a detail). */
    reset(): void;
    render(): void;
}

const local = (text: LocalizedText): string => (getLocale() === 'es' ? text.es : text.en);
const categoryKey = (category: McpCatalogCategory): MessageKey => `mcp.category.${category}` as MessageKey;

export function createCatalogView(options: CatalogViewOptions): CatalogView {
    let query = '';
    let category: McpCatalogCategory | null = null;
    let selected: McpCatalogEntry | null = null;
    const element = el('div', { className: 'mcp-catalog', attrs: { 'data-testid': 'mcp-catalog' } });

    const search = input('mcp-catalog-search', { type: 'search', placeholder: t('mcp.catalog.search'), label: t('mcp.catalog.search'), testId: 'mcp-catalog-search' });
    search.addEventListener('input', () => {
        query = search.value;
        renderGrid();
    });
    const chips = el('div', { className: 'mcp-chips', attrs: { role: 'group', 'aria-label': t('mcp.tab.catalog') } });
    const grid = el('ul', { className: 'mcp-catalog-grid', attrs: { 'data-testid': 'mcp-catalog-grid' } });
    const noMatch = el('p', { className: 'mcp-muted mcp-no-match', text: t('mcp.catalog.noMatch'), attrs: { hidden: '' } });
    const gridView = el('div', { className: 'mcp-catalog-browse' }, [
        el('div', { className: 'mcp-catalog-tools' }, [el('div', { className: 'mcp-search' }, [svg(ICON.search), search]), chips]),
        grid,
        noMatch,
    ]);

    function renderChips(): void {
        const chip = (value: McpCatalogCategory | null, label: string): HTMLButtonElement => {
            const node = el('button', { className: 'mcp-chip', text: label, attrs: { type: 'button', 'aria-pressed': String(category === value), 'data-category': value ?? 'all' } });
            node.addEventListener('click', () => {
                category = value;
                renderChips();
                renderGrid();
            });
            return node;
        };
        chips.replaceChildren(chip(null, t('mcp.catalog.all')), ...MCP_CATALOG_CATEGORIES.map((value) => chip(value, t(categoryKey(value)))));
    }

    function installedIds(): Set<string> {
        return new Set(options.servers().map((server) => server.catalogId).filter((id): id is string => Boolean(id)));
    }

    function renderGrid(): void {
        const added = installedIds();
        const entries = searchCatalog(query, category);
        noMatch.hidden = entries.length > 0;
        grid.replaceChildren(...entries.map((entry) => {
            const needs = entry.inputs.filter((item) => item.required).map((item) => local(item.label));
            const card = el('button', { className: 'ui-card is-interactive mcp-catalog-card', attrs: { type: 'button', 'data-catalog-id': entry.id, 'aria-label': `${entry.name}, ${local(entry.description)}` } }, [
                el('div', { className: 'mcp-catalog-card-head' }, [
                    tile(entry.monogram),
                    el('div', { className: 'mcp-catalog-card-title' }, [
                        el('span', { className: 'mcp-card-name', text: entry.name }),
                        el('span', { className: 'mcp-muted mcp-small', text: entry.publisher }),
                    ]),
                    ...(added.has(entry.id) ? [badge(t('mcp.catalog.added'), 'ok')] : []),
                ]),
                el('p', { className: 'mcp-catalog-card-text', text: local(entry.description) }),
                el('div', { className: 'mcp-catalog-card-foot' }, [
                    badge(entry.transport === 'stdio' ? t('mcp.transport.stdio') : t('mcp.transport.http')),
                    badge(t(categoryKey(entry.category))),
                    ...(needs.length > 0 ? [el('span', { className: 'mcp-needs mcp-small', text: needs.join(', ') }, [])] : []),
                ]),
            ]);
            if (needs.length > 0) {
                card.querySelector('.mcp-needs')?.prepend(svg(ICON.key));
            }
            card.addEventListener('click', () => {
                selected = entry;
                render();
            });
            return el('li', {}, [card]);
        }));
    }

    function renderDetail(entry: McpCatalogEntry): HTMLElement {
        const values = new Map<string, HTMLInputElement>();
        const back = button(t('mcp.back'), { kind: 'ghost', small: true, icon: ICON.back, action: 'catalog-back' });
        back.addEventListener('click', () => {
            selected = null;
            render();
            // Back where the person was: on the card they opened.
            element.querySelector<HTMLButtonElement>(`[data-catalog-id="${CSS.escape(entry.id)}"]`)?.focus();
        });
        const docs = button(t('mcp.action.docs'), { small: true, icon: ICON.external, action: 'open-docs', title: entry.docsUrl });
        docs.addEventListener('click', () => options.openExternal(entry.docsUrl));
        const runtimeKey = `mcp.catalog.runtime.${entry.runtime}` as MessageKey;
        const addedAs = options.servers().find((server) => server.catalogId === entry.id);
        const fields = entry.inputs.map((item) => {
            const fieldId = `mcp-catalog-${entry.id}-${item.key}`;
            const control = input(fieldId, { type: item.secret ? 'password' : 'text', placeholder: item.example ?? '', mono: true, testId: `mcp-input-${item.key}` });
            values.set(item.key, control);
            const label = item.kind === 'env' ? `${local(item.label)} (${item.key})` : local(item.label);
            const hint = [item.hint ? local(item.hint) : '', item.secret ? t('mcp.catalog.secret') : ''].filter(Boolean).join(' ');
            return field(fieldId, label, control, hint || undefined, badge(item.required ? t('mcp.catalog.required') : t('mcp.catalog.optional'), item.required ? 'accent' : undefined));
        });
        const runs = entry.transport === 'stdio' ? `${entry.command ?? ''} ${joinArgs(entry.args ?? [])}`.trim() : entry.url ?? '';
        const error = el('p', { className: 'mcp-form-error', attrs: { hidden: '', role: 'alert' } });
        const add = button(t('mcp.catalog.add'), { kind: 'primary', icon: ICON.plus, action: 'add-from-catalog' });
        const customize = button(t('mcp.catalog.customize'), { action: 'customize' });
        const collect = (): Record<string, string> => Object.fromEntries([...values].map(([key, control]) => [key, control.value]));
        const draftOf = (): ServerDraft => {
            const { draft } = resolveCatalogEntry(entry, collect());
            return { ...draft, catalogId: entry.id };
        };
        customize.addEventListener('click', () => options.openForm(draftOf()));
        add.addEventListener('click', () => {
            const { draft, missing } = resolveCatalogEntry(entry, collect());
            error.hidden = true;
            const first = missing[0];
            if (first !== undefined) {
                const item = entry.inputs.find((candidate) => candidate.key === first);
                error.hidden = false;
                error.textContent = t('mcp.catalog.missing', { field: item ? local(item.label) : first });
                values.get(first)?.focus();
                return;
            }
            add.disabled = true;
            add.querySelector('span')?.replaceChildren(t('mcp.form.connecting'));
            options.api.saveMcpServer({
                name: draft.name,
                transport: draft.transport,
                enabled: true,
                catalogId: entry.id,
                ...(draft.transport === 'stdio' ? { command: draft.command, args: draft.args, env: draft.env } : { url: draft.url, ...(draft.token !== undefined ? { token: draft.token } : {}) }),
            }).then((saved) => {
                for (const control of values.values()) {
                    control.value = '';
                }
                selected = null;
                options.onAdded(saved);
            }, (failure: unknown) => {
                error.hidden = false;
                error.textContent = errorText(failure);
            }).finally(() => {
                add.disabled = false;
                add.querySelector('span')?.replaceChildren(t('mcp.catalog.add'));
            });
        });
        return el('div', { className: 'mcp-detail', attrs: { 'data-testid': 'mcp-catalog-detail', 'data-catalog-id': entry.id } }, [
            el('div', {}, [back]),
            el('div', { className: 'mcp-detail-head' }, [
                tile(entry.monogram, true),
                el('div', { className: 'mcp-detail-title' }, [
                    el('h4', { className: 'mcp-view-title', text: entry.name }),
                    el('div', { className: 'mcp-detail-meta' }, [
                        el('span', { className: 'mcp-muted', text: t('mcp.catalog.by', { publisher: entry.publisher }) }),
                        badge(entry.official ? t('mcp.catalog.official') : t('mcp.catalog.community'), entry.official ? 'accent' : undefined),
                        badge(entry.transport === 'stdio' ? t('mcp.transport.stdio') : t('mcp.transport.http')),
                        ...(addedAs ? [badge(t('mcp.catalog.added'), 'ok')] : []),
                    ]),
                ]),
                docs,
            ]),
            el('p', { className: 'mcp-detail-text', text: local(entry.description) }),
            ...(addedAs ? [el('p', { className: 'mcp-note', attrs: { 'data-testid': 'mcp-catalog-added-note' }, text: t('mcp.catalog.alreadyAdded', { name: addedAs.name }) })] : []),
            ...(entry.note ? [el('p', { className: 'mcp-note', text: local(entry.note) })] : []),
            el('div', { className: 'mcp-detail-grid' }, [
                el('section', { className: 'mcp-detail-block' }, [
                    el('h5', { className: 'mcp-detail-label', text: t('mcp.catalog.needs') }),
                    el('ul', { className: 'mcp-needs-list' }, [
                        el('li', { text: t(runtimeKey) }),
                        ...(entry.inputs.length === 0 ? [el('li', { text: t('mcp.catalog.needsNothing') })] : []),
                    ]),
                ]),
                el('section', { className: 'mcp-detail-block' }, [
                    el('h5', { className: 'mcp-detail-label', text: t('mcp.catalog.runs') }),
                    el('code', { className: 'mcp-code', text: runs }),
                ]),
            ]),
            ...(fields.length > 0 ? [el('div', { className: 'mcp-detail-fields' }, fields)] : []),
            error,
            el('div', { className: 'mcp-form-actions' }, [add, ...(entry.transport === 'stdio' ? [customize] : [])]),
        ]);
    }

    function render(): void {
        if (selected) {
            element.replaceChildren(renderDetail(selected));
            const first = element.querySelector<HTMLInputElement>('.mcp-detail-fields input');
            (first ?? element.querySelector<HTMLButtonElement>('[data-action="add-from-catalog"]'))?.focus();
            return;
        }
        renderChips();
        renderGrid();
        element.replaceChildren(gridView);
    }

    return {
        element,
        reset: () => {
            selected = null;
        },
        render,
    };
}
