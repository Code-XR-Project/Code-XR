import type { CodeXRApi, SettingsReport } from '../../shared/api.ts';
import { resolveSettings, type SettingDefinition, type SettingScope, type SettingValue } from '../../shared/settings.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';
import type { CustomEditorInput, CustomEditorView } from '../editor/customEditor.ts';
import { tablistKeyTarget, tablistTabStop } from '../tablistKeyModel.ts';
import { categoryIcon, categorySlug } from './settingsCategories.ts';
import {
    controlProblem, enumControl, highlightRanges, parseControlValue, parseSettingsQuery, settingCategories, settingRows,
    defaultAgentOptions, type AgentChoice, type SettingGroup, type SettingRow,
} from './settingsModel.ts';
import { DEFAULT_AGENT_SETTING } from '../../shared/workbenchPreferences.ts';
import { attachScrollStrip } from '../scrollStrip.ts';
import { errorText } from '../../shared/errorText.ts';
import './settingsEditor.css';

/**
 * #711: Settings as an editor tab, the way current IDEs show them: a column
 * of categories on the left (each with how many settings the scope changes),
 * the settings on the right at a readable width, and a header that stays put
 * with the search, a Modified filter, the User / Folder scope and the links
 * to Keyboard Shortcuts and the folder's settings.json.
 *
 * Each setting is a row: its title, what it does, its key, and the control
 * its type calls for (a switch, a segmented control, a list, a number or a
 * text field, checked as it is typed). A row this scope sets itself carries
 * a bar on its left edge and a reset. The search matches titles,
 * descriptions, keys, keywords, categories and the options' labels, in the
 * display language and in English, and marks what it found.
 *
 * Changes go to the main process, which validates and stores them, as the
 * old side-bar pane did (#18); the tab redraws from what comes back. The tab
 * can be open in both editor groups: each view keeps its own search and
 * scope. Restored on restart through its id. DOM APIs only.
 */

export const SETTINGS_TAB_ID = 'settings:editor';

const RESET = 'M4 12a8 8 0 1 0 3-6.2M4 4v5h5';
const SEARCH = 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM15.5 15.5L21 21';
const CLEAR = 'M6 6l12 12M18 6L6 18';
const KEYBOARD = 'M3 7h18v10H3zM6 10h1M9 10h1M12 10h1M15 10h1M18 10h0M7 14h10';
const JSON_FILE = 'M8 4H6a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2';
const CONNECTORS = 'M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5';
const GEAR = 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1';
const EMPTY = 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM15.5 15.5L21 21M8 10.5h5';

export interface SettingsEditorDeps {
    readonly api: CodeXRApi['settings'];
    onError(message: string): void;
    /** Opens `.codexr/settings.json` in the editor. */
    openFolderFile(): void;
    /** Opens the Keyboard Shortcuts view. */
    openKeybindings(): void;
    /** #713: the agents a chat can start, for the Default Agent list (absent: the setting stays a text field). */
    listAgents?(): Promise<readonly AgentChoice[]>;
    /** The Connectors tab (Agents: Open Connectors), linked from the Agents category; absent or false: no link. */
    openConnectors?(): void;
    canOpenConnectors?(): boolean;
}

export interface SettingsEditor {
    readonly input: CustomEditorInput;
    /** A new snapshot from the main process: every open view redraws. */
    show(report: SettingsReport): void;
    /** Focuses the search of the view shown last (after the tab opened), optionally with a query in it. */
    focusSearch(query?: string): void;
}

/** The text with the search words wrapped in <mark>. */
function marked(text: string, terms: readonly string[]): Node[] {
    const ranges = highlightRanges(text, terms);
    if (ranges.length === 0) {
        return [document.createTextNode(text)];
    }
    const nodes: Node[] = [];
    let at = 0;
    for (const [start, end] of ranges) {
        if (start > at) { nodes.push(document.createTextNode(text.slice(at, start))); }
        nodes.push(el('mark', { className: 'se-mark', text: text.slice(start, end) }));
        at = end;
    }
    if (at < text.length) { nodes.push(document.createTextNode(text.slice(at))); }
    return nodes;
}

/** Scrolls `container` (only it) so `child` is inside it. */
function keepInView(container: HTMLElement, child: HTMLElement): void {
    const box = container.getBoundingClientRect();
    const item = child.getBoundingClientRect();
    if (item.top < box.top) { container.scrollTop -= box.top - item.top; }
    else if (item.bottom > box.bottom) { container.scrollTop += item.bottom - box.bottom; }
    if (item.left < box.left) { container.scrollLeft -= box.left - item.left; }
    else if (item.right > box.right) { container.scrollLeft += item.right - box.right; }
}

let viewCount = 0;

export function createSettingsEditor(deps: SettingsEditorDeps): SettingsEditor {
    let report: SettingsReport = { ...resolveSettings({}, null), errors: [] };
    /** #713: the agents of the Default Agent list, read again each time a view comes on screen. */
    let agents: readonly AgentChoice[] = [];
    let agentsLoaded = false;
    function loadAgents(): void {
        deps.listAgents?.().then((list) => {
            agents = list;
            agentsLoaded = true;
            for (const view of views) { view.redraw(); }
        }, () => {
            // No list: the stored value and Automatic stay, without a "Loading" that never ends.
            agentsLoaded = true;
            for (const view of views) { view.redraw(); }
        });
    }
    const views = new Set<{ redraw(): void; focusSearch(query?: string): void }>();
    let lastShown: { focusSearch(query?: string): void } | null = null;

    function createView(): CustomEditorView {
        viewCount += 1;
        const prefix = `se${viewCount}`;
        let scope: SettingScope = 'user';
        let query = '';
        let modifiedOnly = false;
        let active: string | null = null;
        /** A category picked in the navigation: it stays lit while the content sits where the pick put it. */
        let pinned: { category: string; top: number } | null = null;

        // The header: title, scope, links; the search with the Modified chip and the count; the scope's note.
        const scopeButton = (id: SettingScope, label: string): HTMLButtonElement => {
            const button = el('button', { className: 'se-scope', text: label, attrs: { type: 'button', role: 'tab', tabindex: '-1', 'data-scope': id, 'data-testid': `settings-scope-${id}` } });
            button.addEventListener('click', () => {
                if (!button.disabled) { scope = id; render(); }
            });
            return button;
        };
        const userTab = scopeButton('user', t('settings.scope.user'));
        const folderTab = scopeButton('folder', t('settings.scope.folder'));
        const scopeTabs = [userTab, folderTab];
        const scopeList = el('div', { className: 'se-scopes', attrs: { role: 'tablist', 'aria-label': t('settings.scope') } }, scopeTabs);
        scopeList.addEventListener('keydown', (event) => {
            const index = scopeTabs.findIndex((tab) => tab === event.target);
            if (index < 0 || event.altKey || event.ctrlKey || event.metaKey) {
                return;
            }
            const target = tablistKeyTarget(event.key, scopeTabs.length, index, scopeTabs.map((tab) => tab.disabled));
            const tab = target === null ? undefined : scopeTabs[target];
            if (!tab) {
                return;
            }
            event.preventDefault();
            scope = tab.dataset['scope'] === 'folder' ? 'folder' : 'user';
            render();
            tab.focus();
        });
        const linkButton = (label: string, path: string, testId: string, run: () => void): HTMLButtonElement => {
            // The label hides in a narrow tab (CSS): it stays as the tooltip and the accessible name.
            const button = el('button', { className: 'ui-button is-ghost is-sm se-link', attrs: { type: 'button', 'data-testid': testId, title: label, 'aria-label': label } }, [icon(path), el('span', { className: 'se-link-label', text: label })]);
            button.addEventListener('click', run);
            return button;
        };
        const keybindings = linkButton(t('view.keyboardShortcuts'), KEYBOARD, 'settings-open-keybindings', () => deps.openKeybindings());
        const openFile = linkButton(t('settings.editFolderFile'), JSON_FILE, 'settings-open-file', () => deps.openFolderFile());

        const search = el('input', {
            className: 'se-search-input',
            attrs: { type: 'search', placeholder: t('settings.searchPlaceholder'), 'aria-label': t('settings.search'), 'data-testid': 'settings-filter', spellcheck: 'false', autocomplete: 'off' },
        });
        const clear = el('button', { className: 'se-search-clear', attrs: { type: 'button', title: t('settings.clearSearch'), 'aria-label': t('settings.clearSearch'), hidden: '' } }, [icon(CLEAR)]);
        const searchBox = el('div', { className: 'se-search' }, [icon(SEARCH, 'se-search-icon'), search, clear]);
        const modifiedCount = el('span', { className: 'se-chip-count' });
        const modifiedChip = el('button', {
            className: 'se-chip',
            attrs: { type: 'button', 'aria-pressed': 'false', title: t('settings.modifiedFilterTitle'), 'data-testid': 'settings-modified-filter' },
        }, [el('span', { text: t('settings.modifiedFilter') }), modifiedCount]);
        const count = el('span', { className: 'se-count', attrs: { role: 'status', 'data-testid': 'settings-count' } });
        const scopeNote = el('p', { className: 'se-scope-note' });
        const errors = el('div', { className: 'se-errors', attrs: { role: 'status' } });

        const header = el('header', { className: 'se-header' }, [
            el('div', { className: 'se-frame se-header-inner' }, [
                el('div', { className: 'se-titlebar' }, [
                    el('h1', { className: 'se-heading', text: t('view.settings') }),
                    scopeList,
                    el('span', { className: 'se-spacer' }),
                    openFile,
                    keybindings,
                ]),
                el('div', { className: 'se-searchbar' }, [searchBox, modifiedChip, count]),
                scopeNote,
                errors,
            ]),
        ]);

        // The body: the categories and the settings, in one scrolling column so its scrollbar sits at the tab's edge.
        const navList = el('ul', { className: 'se-nav-list' });
        const nav = el('nav', { className: 'se-nav', attrs: { 'aria-label': t('settings.categories'), 'data-testid': 'settings-nav' } }, [navList]);
        // #854/#855: in a narrow tab the categories are a sideways-scrolling strip with faded edges.
        const strip = attachScrollStrip(nav, () => nav.classList.contains('is-strip'));
        const content = el('div', { className: 'se-content', attrs: { 'data-testid': 'settings-list' } });
        const body = el('div', { className: 'se-body' }, [el('div', { className: 'se-frame se-grid' }, [nav, content])]);
        const element = el('div', { className: 'settings-editor', attrs: { 'data-testid': 'settings-editor' } }, [header, body]);

        search.addEventListener('input', () => {
            query = search.value;
            pinned = null;
            body.scrollTop = 0;
            render();
        });
        search.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && search.value !== '') {
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
            } else if (event.key === 'ArrowDown') {
                // Down from the search goes to the first result's control.
                const first = content.querySelector<HTMLElement>('.se-row input:not(:disabled), .se-row select:not(:disabled), .se-row button:not(:disabled):not([hidden])');
                if (first) { event.preventDefault(); first.focus(); }
            }
        });
        clear.addEventListener('click', () => {
            setQuery('');
            search.focus();
        });
        modifiedChip.addEventListener('click', () => {
            modifiedOnly = !modifiedOnly;
            pinned = null;
            body.scrollTop = 0;
            render();
        });
        // Ctrl/Cmd+F inside the tab is its search, as in VS Code's settings editor.
        element.addEventListener('keydown', (event) => {
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
                event.preventDefault();
                event.stopPropagation();
                search.focus();
                search.select();
            }
        });

        function setQuery(text: string): void {
            search.value = text;
            query = text;
            pinned = null;
            body.scrollTop = 0;
            render();
        }

        // Up/Down/Home/End move through the categories; Enter or a click goes to one.
        nav.addEventListener('keydown', (event) => {
            const items = [...navList.querySelectorAll<HTMLButtonElement>('.se-nav-item')];
            const index = items.findIndex((item) => item === document.activeElement);
            if (index < 0) {
                return;
            }
            const next = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1, Home: 0, End: items.length - 1 }[event.key];
            if (next === undefined) {
                return;
            }
            event.preventDefault();
            items[Math.max(0, Math.min(items.length - 1, next))]?.focus();
        });

        function goTo(category: string): void {
            const section = content.querySelector<HTMLElement>(`[data-category="${CSS.escape(category)}"]`);
            if (!section) {
                return;
            }
            const offset = section.getBoundingClientRect().top - body.getBoundingClientRect().top - stickyInset();
            body.scrollTop += offset;
            pinned = { category, top: body.scrollTop };
            setActive(category);
        }

        /** What the sticky strip of categories covers at the top of the body (narrow tabs only). */
        function stickyInset(): number {
            return getComputedStyle(nav).position === 'sticky' && nav.classList.contains('is-strip') ? nav.getBoundingClientRect().height : 0;
        }

        function setActive(category: string | null): void {
            active = category;
            for (const item of navList.querySelectorAll<HTMLButtonElement>('.se-nav-item')) {
                const current = item.dataset['category'] === category;
                item.classList.toggle('is-active', current);
                if (current) {
                    item.setAttribute('aria-current', 'true');
                    if (nav.classList.contains('is-strip')) {
                        strip.reveal(item);
                    } else {
                        keepInView(nav, item);
                    }
                } else {
                    item.removeAttribute('aria-current');
                }
            }
        }

        // The category under the top of the body lights up in the navigation.
        function followScroll(): void {
            if (pinned && Math.abs(body.scrollTop - pinned.top) <= 2) {
                return;
            }
            pinned = null;
            const sections = [...content.querySelectorAll<HTMLElement>('.se-section')];
            const top = body.getBoundingClientRect().top + stickyInset() + 16;
            let current = sections[0]?.dataset['category'] ?? null;
            for (const section of sections) {
                if (section.getBoundingClientRect().top <= top) {
                    current = section.dataset['category'] ?? current;
                }
            }
            // Scrolled to the very end: the last category, whose heading may never reach the top.
            if (body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2 && sections.length > 0) {
                current = sections.at(-1)?.dataset['category'] ?? current;
            }
            if (current !== active) {
                setActive(current);
            }
        }
        body.addEventListener('scroll', followScroll, { passive: true });
        // A narrow tab turns the column of categories into a strip above the settings (CSS container query); the strip is sticky.
        const resize = new ResizeObserver(() => {
            nav.classList.toggle('is-strip', element.getBoundingClientRect().width < 720);
            updateStripFade();
        });
        // #854: the strip scrolls sideways; a fade on the side with more categories says so.
        function updateStripFade(): void {
            strip.update();
        }
        resize.observe(element);

        function update(setting: SettingDefinition, value: SettingValue | null): void {
            const at = scope;
            deps.api.update(at, setting.key, value).then(show, (error: unknown) => {
                deps.onError(`${t('settings.couldNotChange', { setting: setting.title })} ${errorText(error)}`);
                render();
            });
        }

        const domId = (key: string, suffix = ''): string => `${prefix}-${key.replace(/[^a-zA-Z0-9]/g, '-')}${suffix}`;

        function control(row: SettingRow, describedBy: string): { node: HTMLElement; wide: boolean } {
            const { setting } = row;
            const id = domId(setting.key);
            if (setting.key === DEFAULT_AGENT_SETTING && setting.type === 'string' && deps.listAgents) {
                // #713: the agents a chat can start, not a free text field (a stored name keeps working).
                const { options, selected } = defaultAgentOptions(agents, String(row.value));
                const select = el('select', { className: 'ui-input se-select', attrs: { id, 'data-key': setting.key, 'aria-describedby': describedBy, 'aria-busy': String(!agentsLoaded) } }, [
                    ...options.map((option) => el('option', { text: option.label, attrs: { value: option.value } })),
                    // While the list loads, say so rather than offer a list that is about to grow.
                    ...(agentsLoaded ? [] : [el('option', { text: t('settings.defaultAgent.loading'), attrs: { disabled: '', value: '__loading' } })]),
                ]);
                select.value = selected;
                select.disabled = row.readOnly;
                select.addEventListener('change', () => update(setting, select.value === '' ? null : select.value));
                return { node: select, wide: false };
            }
            switch (setting.type) {
                case 'boolean': {
                    const box = el('input', {
                        className: 'ui-switch',
                        attrs: { type: 'checkbox', role: 'switch', id, 'data-key': setting.key, 'aria-describedby': describedBy },
                    });
                    box.checked = row.value === true;
                    box.disabled = row.readOnly;
                    box.addEventListener('change', () => update(setting, box.checked));
                    return { node: box, wide: false };
                }
                case 'enum': {
                    const labels = setting.options.map((option, index) => setting.optionLabels?.[index] ?? option);
                    if (enumControl(setting) === 'segmented') {
                        const buttons = setting.options.map((option, index) => {
                            const pressed = row.value === option;
                            const button = el('button', {
                                className: 'se-segment',
                                text: labels[index] ?? option,
                                attrs: { type: 'button', 'aria-pressed': String(pressed), id: domId(setting.key, `-${index}`), 'data-key': setting.key, 'data-value': option },
                            });
                            button.disabled = row.readOnly;
                            button.addEventListener('click', () => {
                                if (row.value !== option || !row.modified) { update(setting, option); }
                            });
                            return button;
                        });
                        const group = el('div', { className: 'ui-segmented se-segmented', attrs: { role: 'group', id, 'aria-labelledby': domId(setting.key, '-title'), 'aria-describedby': describedBy } }, buttons);
                        // Left/Right move between the options (each stays a Tab stop too).
                        group.addEventListener('keydown', (event) => {
                            const index = buttons.findIndex((button) => button === event.target);
                            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                            if (index >= 0 && step !== 0) {
                                event.preventDefault();
                                buttons[(index + step + buttons.length) % buttons.length]?.focus();
                            }
                        });
                        return { node: group, wide: false };
                    }
                    const select = el('select', { className: 'ui-input se-select', attrs: { id, 'data-key': setting.key, 'aria-describedby': describedBy } },
                        setting.options.map((option, index) => el('option', { text: labels[index] ?? option, attrs: { value: option } })));
                    select.value = String(row.value);
                    select.disabled = row.readOnly;
                    select.addEventListener('change', () => update(setting, select.value));
                    return { node: select, wide: false };
                }
                case 'number':
                case 'string': {
                    const errorId = domId(setting.key, '-error');
                    const input = el('input', {
                        className: setting.type === 'number' ? 'ui-input se-input is-number' : 'ui-input se-input',
                        attrs: {
                            id,
                            'data-key': setting.key,
                            type: setting.type === 'number' ? 'number' : 'text',
                            spellcheck: 'false',
                            'aria-describedby': `${describedBy} ${errorId}`,
                            ...(setting.type === 'number' ? { min: String(setting.min), max: String(setting.max), step: setting.integer ? '1' : 'any', inputmode: setting.integer ? 'numeric' : 'decimal' } : {}),
                        },
                    });
                    input.value = String(row.value);
                    input.disabled = row.readOnly;
                    const problem = el('p', { className: 'se-field-error', attrs: { id: errorId, hidden: '' } });
                    const check = (): boolean => {
                        const message = controlProblem(setting, input.value);
                        problem.textContent = message ?? '';
                        problem.hidden = message === null;
                        if (message === null) { input.removeAttribute('aria-invalid'); } else { input.setAttribute('aria-invalid', 'true'); }
                        return message === null;
                    };
                    const commit = (): void => {
                        if (!check()) {
                            return;
                        }
                        const value = parseControlValue(setting, input.value);
                        if (value !== null && (value !== row.value || !row.modified)) {
                            update(setting, value);
                        }
                    };
                    input.addEventListener('input', check);
                    input.addEventListener('change', commit);
                    input.addEventListener('keydown', (event) => {
                        if (event.key === 'Enter') { commit(); }
                        if (event.key === 'Escape' && input.value !== String(row.value)) {
                            event.stopPropagation();
                            input.value = String(row.value);
                            check();
                        }
                    });
                    const unit = setting.type === 'number' && setting.unit ? [el('span', { className: 'se-unit', text: setting.unit, attrs: { 'aria-hidden': 'true' } })] : [];
                    return { node: el('div', { className: 'se-field' }, [el('div', { className: 'se-field-line' }, [input, ...unit]), problem]), wide: setting.type === 'string' };
                }
            }
        }

        function renderRow(row: SettingRow, terms: readonly string[]): HTMLElement {
            const { setting } = row;
            const descriptionId = domId(setting.key, '-description');
            const reset = el('button', {
                className: 'ui-button is-ghost is-icon is-sm settings-reset se-reset',
                attrs: { type: 'button', id: domId(setting.key, '-reset'), title: t('settings.reset'), 'aria-label': t('settings.resetNamed', { setting: setting.title }) },
            }, [icon(RESET)]);
            reset.hidden = !row.modified;
            reset.addEventListener('click', () => update(setting, null));
            const searching = terms.length > 0;
            const title = el('label', { className: 'se-title', attrs: { for: domId(setting.key), id: domId(setting.key, '-title') } }, [
                ...(searching ? [el('span', { className: 'se-crumb', text: `${setting.category} › ` })] : []),
                ...marked(setting.title, terms),
            ]);
            const badges: HTMLElement[] = [];
            if (row.modified) {
                badges.push(el('span', { className: 'ui-badge is-accent', text: t('settings.modifiedMark') }));
            }
            if (setting.requiresReload) {
                badges.push(el('span', { className: 'ui-badge', text: t('settings.reloadRequired'), attrs: { title: t('settings.reloadRequiredTitle') } }));
            }
            const { node, wide } = control(row, descriptionId);
            const text = el('div', { className: 'se-row-text' }, [
                // The key sits on the title line, muted, and gives way first when the line is short.
                el('div', { className: 'se-row-head' }, [title, ...badges, el('code', { className: 'se-key', attrs: { title: setting.key } }, marked(setting.key, terms)), reset]),
                el('p', { className: 'se-description', attrs: { id: descriptionId } }, marked(setting.description, terms)),
                ...(row.note ? [el('p', { className: 'se-note', text: row.note })] : []),
            ]);
            const classes = ['se-row'];
            if (row.modified) { classes.push('is-modified'); }
            if (wide) { classes.push('is-wide'); }
            if (setting.type === 'boolean' || setting.type === 'number') { classes.push('is-compact'); }
            if (row.readOnly) { classes.push('is-read-only'); }
            return el('div', { className: classes.join(' '), attrs: { 'data-key': setting.key, 'data-testid': 'settings-row' } }, [
                text,
                el('div', { className: 'se-row-control' }, [node]),
            ]);
        }

        function renderNav(groups: readonly SettingGroup[], searching: boolean): void {
            const categories = settingCategories(report, scope);
            const shown = new Map(groups.map((group) => [group.id, group.rows.length]));
            const filtered = searching || modifiedOnly;
            const items = categories.filter((category) => !filtered || shown.has(category.id)).map((category) => {
                const number = filtered ? shown.get(category.id) ?? 0 : category.modified;
                const label = filtered ? t(number === 1 ? 'settings.countOne' : 'settings.countMany', { count: number }) : t('settings.modifiedCount', { count: number });
                const badge = el('span', {
                    className: filtered ? 'se-nav-count' : 'se-nav-count is-modified',
                    text: String(number),
                    attrs: { title: label, 'aria-label': label },
                });
                badge.hidden = number === 0;
                const button = el('button', {
                    className: 'se-nav-item',
                    attrs: { type: 'button', 'data-category': category.id, 'data-testid': `settings-nav-${categorySlug(category.id)}` },
                }, [icon(categoryIcon(category.id), 'se-nav-icon'), el('span', { className: 'se-nav-label', text: category.label }), badge]);
                button.addEventListener('click', () => goTo(category.id));
                return el('li', {}, [button]);
            });
            navList.replaceChildren(...items);
            nav.hidden = items.length === 0;
            updateStripFade();
        }

        /** Links beside a category's heading: the Agents category leads to the Connectors tab. */
        function sectionActions(category: string): HTMLElement[] {
            if (category !== 'Agents' || !deps.openConnectors || deps.canOpenConnectors?.() === false) {
                return [];
            }
            const link = linkButton(t('settings.manageConnectors'), CONNECTORS, 'settings-open-connectors', () => deps.openConnectors?.());
            link.title = t('settings.manageConnectorsTitle');
            return [link];
        }

        function renderEmpty(searching: boolean): HTMLElement {
            const actions: HTMLElement[] = [];
            if (searching) {
                const button = el('button', { className: 'ui-button', text: t('settings.clearSearch'), attrs: { type: 'button', 'data-testid': 'settings-clear-search' } });
                button.addEventListener('click', () => { setQuery(''); search.focus(); });
                actions.push(button);
            }
            if (modifiedOnly) {
                const button = el('button', { className: 'ui-button', text: t('settings.showAll'), attrs: { type: 'button' } });
                button.addEventListener('click', () => { modifiedOnly = false; render(); });
                actions.push(button);
            }
            const text = searching ? t('settings.emptySearch', { query: query.trim() }) : t('settings.emptyModified');
            return el('div', { className: 'ui-empty se-empty', attrs: { 'data-testid': 'settings-empty' } }, [
                el('div', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(EMPTY)]),
                el('p', { className: 'ui-empty-title', text: t('settings.emptyTitle') }),
                el('p', { className: 'ui-empty-text', text }),
                ...(actions.length > 0 ? [el('div', { className: 'ui-empty-actions' }, actions)] : []),
            ]);
        }

        function render(): void {
            const hasFolder = report.folder !== null;
            if (!hasFolder && scope === 'folder') {
                scope = 'user';
            }
            folderTab.disabled = !hasFolder;
            folderTab.title = hasFolder ? t('settings.scope.folderTitle') : t('settings.scope.folderNone');
            const stop = tablistTabStop(scopeTabs.length, scopeTabs.findIndex((tab) => tab.dataset['scope'] === scope), scopeTabs.map((tab) => tab.disabled));
            scopeTabs.forEach((tab, index) => {
                const selected = tab.dataset['scope'] === scope;
                tab.setAttribute('aria-selected', String(selected));
                tab.tabIndex = index === stop ? 0 : -1;
                tab.classList.toggle('is-active', selected);
            });
            scopeNote.textContent = scope === 'user' ? t('settings.scope.userNote') : t('settings.scope.folderNote');
            openFile.hidden = scope !== 'folder';
            errors.replaceChildren(...report.errors.map((message) => el('p', { className: 'se-error', text: message })));

            const parsed = parseSettingsQuery(query, modifiedOnly);
            const searching = parsed.terms.length > 0;
            const totalModified = settingCategories(report, scope).reduce((sum, category) => sum + category.modified, 0);
            modifiedChip.setAttribute('aria-pressed', String(parsed.modifiedOnly));
            modifiedChip.classList.toggle('is-pressed', parsed.modifiedOnly);
            modifiedCount.textContent = String(totalModified);
            modifiedCount.hidden = totalModified === 0;
            clear.hidden = query === '';

            const focusedElement = document.activeElement instanceof HTMLElement && content.contains(document.activeElement) ? document.activeElement : null;
            const focused = focusedElement?.id || null;
            // Typing not committed yet (no Enter, no blur) survives a redraw from elsewhere.
            const draft = focusedElement instanceof HTMLInputElement && focusedElement.classList.contains('se-input') ? focusedElement.value : null;
            const scrollTop = body.scrollTop;
            const groups = settingRows(report, scope, query, { modifiedOnly });
            const shown = groups.reduce((sum, group) => sum + group.rows.length, 0);
            count.textContent = searching || parsed.modifiedOnly ? t(shown === 1 ? 'settings.countOne' : 'settings.countMany', { count: shown }) : '';
            renderNav(groups, searching);
            content.replaceChildren(...(groups.length === 0
                ? [renderEmpty(searching)]
                : groups.map((group) => el('section', {
                    className: 'se-section',
                    attrs: { 'data-category': group.id, 'aria-labelledby': `${prefix}-cat-${categorySlug(group.id)}` },
                }, [
                    el('div', { className: 'se-section-head' }, [
                        el('h2', { className: 'se-section-title', text: group.category, attrs: { id: `${prefix}-cat-${categorySlug(group.id)}` } }),
                        ...sectionActions(group.id),
                    ]),
                    el('div', { className: 'se-rows' }, group.rows.map((row) => renderRow(row, parsed.terms))),
                ]))));
            body.scrollTop = scrollTop;
            if (focused) {
                let target = content.querySelector<HTMLElement>(`#${CSS.escape(focused)}`);
                // A reset that pressed itself away (the setting is back to its default): the focus goes to the setting's control.
                if (focused.endsWith('-reset') && (target === null || target.hidden)) {
                    target = content.querySelector<HTMLElement>(`#${CSS.escape(focused.slice(0, -'-reset'.length))}`);
                    // A segmented control's id is its group: its pressed option takes the focus.
                    if (target?.getAttribute('role') === 'group') {
                        target = target.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? target.querySelector<HTMLElement>('button');
                    }
                }
                target?.focus();
                if (draft !== null && target instanceof HTMLInputElement && target.value !== draft) {
                    target.value = draft;
                    target.dispatchEvent(new Event('input'));
                }
            }
            active = null;
            if (pinned && groups.some((group) => group.id === pinned?.category)) {
                setActive(pinned.category);
            } else {
                pinned = null;
                followScroll();
            }
        }

        const handle = {
            redraw: render,
            focusSearch(text?: string): void {
                if (text !== undefined) { setQuery(text); }
                search.focus();
                search.select();
            },
        };
        views.add(handle);
        render();
        return {
            element,
            onShow: () => {
                lastShown = handle;
                loadAgents();
                render();
            },
            focus: () => handle.focusSearch(),
            dispose: () => {
                views.delete(handle);
                resize.disconnect();
                strip.dispose();
                if (lastShown === handle) { lastShown = null; }
            },
        };
    }

    function show(next: SettingsReport): void {
        report = next;
        for (const view of views) {
            view.redraw();
        }
    }

    return {
        input: { id: SETTINGS_TAB_ID, title: t('view.settings'), iconPath: GEAR, create: () => createView() },
        show,
        focusSearch: (text) => lastShown?.focusSearch(text),
    };
}
