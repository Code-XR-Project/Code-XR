import { t } from '../../shared/i18n/i18n.ts';
import type { CodeXRApi, KeybindingsReport } from '../../shared/api.ts';
import { vscodeKeybinding, withCommandKey, withCommandReset, withKeyAdded, withKeyRemoved, type UserKeybinding } from '../../shared/keybindings.ts';
import { strokeFromEvent, type KeyPlatform } from '../commands/keybindings.ts';
import { el, icon } from '../dom.ts';
import type { CustomEditorInput, CustomEditorView } from '../editor/customEditor.ts';
import {
    conflictsOf, createKeyRecorder, keybindingCounts, keybindingRows, keyCaps, KEYBINDINGS_TAB_ID, sortKeybindingRows,
    type KeybindingFilter, type KeybindingRow, type KeybindingSort, type KeybindingSource,
} from './keybindingsModel.ts';
import './settingsEditor.css';
import './keybindingsEditor.css';

/**
 * #765: Keyboard Shortcuts as an editor tab, beside the Settings tab (#711)
 * and in its look: a header that stays put, with the search, Record Keys
 * (search by pressing the keys), the Modified and Conflicts filters and the
 * link to keybindings.json; then one table row per command of the registry,
 * with or without a key: the command (title and ID), its keys as key caps,
 * the `when` of the user's rule, where the keys come from, and the actions.
 * The columns Command, Keybinding and Source sort.
 *
 * Everything the side-bar pane did (#18, part 3; CI14, #406) is kept:
 * Change records a key that replaces the command's keys in place (Enter
 * saves, Escape cancels, and the commands that hold that key now are named);
 * Add records one more; the x of a key removes that key alone; Remove all
 * leaves the command without a key; Reset brings back the built-in ones.
 * A key held by another command in an overlapping context is marked as a
 * conflict. While a key is being recorded the menu's keys are suspended
 * (`onRecording`); the workbench's own handler skips the recorders
 * (`data-keybinding-recorder`).
 *
 * The table is one Tab stop: Up/Down/Home/End/PageUp/PageDown move between
 * the rows, Enter changes the row's key, and Tab reaches the row's buttons.
 * Changes go through the main process, which stores the rules in
 * keybindings.json; every open view redraws from what comes back. DOM only.
 */

const RESET = 'M4 12a8 8 0 1 0 3-6.2M4 4v5h5';
const EDIT = 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4';
const ADD = 'M12 5v14M5 12h14';
const REMOVE = 'M6 6l12 12M18 6L6 18';
const SEARCH = 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM15.5 15.5L21 21';
const KEYBOARD = 'M3 7h18v10H3zM6 10h1M9 10h1M12 10h1M15 10h1M18 10h0M7 14h10';
const JSON_FILE = 'M8 4H6a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2';
const GEAR = 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1';
const EMPTY = 'M3 7h18v10H3zM7 14h10M14.5 4.5l5 5';

export interface KeybindingsEditorDeps {
    readonly api: CodeXRApi['keybindings'];
    /** The command registry: the commands, their keys in force and their built-in keys. */
    readonly source: KeybindingSource;
    /** The OS (the registry learns it after start-up). */
    platform(): KeyPlatform;
    formatKey(key: string): string;
    onError(message: string): void;
    /** Opens the Settings tab. */
    openSettings(): void;
    /** A recording starts (true) or ends (false): the menu's keys are freed meanwhile. */
    onRecording(recording: boolean): void;
    /** keybindings.json in an editor tab. */
    openJson(): void;
}

export interface KeybindingsEditor {
    readonly input: CustomEditorInput;
    /** The user's rules as the main process stores them: every open view redraws. */
    show(report: KeybindingsReport): void;
    /** Redraws from the registry (a command came or went). */
    refresh(): void;
    /** Focuses the search of the view shown last. */
    focusSearch(): void;
}

type Recording = { readonly id: string; readonly mode: 'change' | 'add' };

let viewCount = 0;

/** The key caps of a key as it is shown: one <kbd> per key, strokes apart. */
function caps(label: string): HTMLElement {
    return el('span', { className: 'kb-caps', attrs: { 'aria-label': label } }, keyCaps(label).map((stroke) =>
        el('span', { className: 'kb-stroke', attrs: { 'aria-hidden': 'true' } }, stroke.map((cap) => el('kbd', { className: 'ui-kbd', text: cap })))));
}

export function createKeybindingsEditor(deps: KeybindingsEditorDeps): KeybindingsEditor {
    let report: KeybindingsReport = { entries: [], errors: [], file: null };
    const views = new Set<{ redraw(): void; focusSearch(): void }>();
    let lastShown: { focusSearch(): void } | null = null;
    /** Recording in any view: the menu stays suspended until every view stops. */
    let recordingViews = 0;
    function setRecording(delta: number): void {
        const before = recordingViews > 0;
        recordingViews = Math.max(0, recordingViews + delta);
        if ((recordingViews > 0) !== before) {
            deps.onRecording(recordingViews > 0);
        }
    }

    function save(entries: UserKeybinding[], what: string, onFail: () => void): void {
        deps.api.update(entries).then(show, (error: unknown) => {
            deps.onError(t('keybindings.couldNotChange', { what, error: String(error).replace(/^Error invoking remote method '[^']*': (Error: )?/, '') }));
            onFail();
        });
    }

    function createView(): CustomEditorView {
        viewCount += 1;
        const prefix = `kb${viewCount}`;
        let filter: KeybindingFilter = '';
        let modifiedOnly = false;
        let conflictsOnly = false;
        let sort: { by: KeybindingSort; descending: boolean } = { by: 'command', descending: false };
        let recording: Recording | null = null;
        let searchingKeys = false;
        /** The row with the table's Tab stop. */
        let activeId: string | null = null;
        const searchRecorder = createKeyRecorder();
        const platform = (): KeyPlatform => deps.platform();

        // The header.
        const link = (label: string, path: string, testId: string, run: () => void): HTMLButtonElement => {
            // The label hides in a narrow tab (CSS): it stays as the tooltip and the accessible name.
            const button = el('button', { className: 'ui-button is-ghost is-sm se-link', attrs: { type: 'button', 'data-testid': testId, title: label, 'aria-label': label } }, [icon(path), el('span', { className: 'se-link-label', text: label })]);
            button.addEventListener('click', run);
            return button;
        };
        const settingsLink = link(t('view.settings'), GEAR, 'keybindings-back', () => deps.openSettings());
        const jsonLink = link(t('keybindings.openJson'), JSON_FILE, 'keybindings-open-json', () => deps.openJson());
        const search = el('input', {
            className: 'se-search-input kb-search-input',
            attrs: { type: 'search', placeholder: t('keybindings.search'), 'aria-label': t('keybindings.searchLabel'), 'data-testid': 'keybindings-filter', spellcheck: 'false', autocomplete: 'off' },
        });
        const recordKeys = el('button', {
            className: 'kb-record',
            attrs: { type: 'button', title: t('keybindings.recordKeysTitle'), 'aria-label': t('keybindings.recordKeys'), 'aria-pressed': 'false', 'data-testid': 'keybindings-record-search' },
        }, [icon(KEYBOARD), el('span', { className: 'kb-record-label', text: t('keybindings.recordKeys') })]);
        const searchBox = el('div', { className: 'se-search kb-search' }, [icon(SEARCH, 'se-search-icon'), search, recordKeys]);
        const chip = (label: string, title: string, testId: string): { button: HTMLButtonElement; count: HTMLElement } => {
            const count = el('span', { className: 'se-chip-count' });
            const button = el('button', { className: 'se-chip', attrs: { type: 'button', 'aria-pressed': 'false', title, 'data-testid': testId } }, [el('span', { text: label }), count]);
            return { button, count };
        };
        const modifiedChip = chip(t('keybindings.modifiedFilter'), t('keybindings.modifiedFilterTitle'), 'keybindings-modified-filter');
        const conflictsChip = chip(t('keybindings.conflictsFilter'), t('keybindings.conflictsFilterTitle'), 'keybindings-conflicts-filter');
        const count = el('span', { className: 'se-count', attrs: { 'data-testid': 'keybindings-count', role: 'status' } });
        const fileNote = el('p', { className: 'se-scope-note', attrs: { 'data-testid': 'keybindings-file' } });
        const errors = el('div', { className: 'se-errors', attrs: { role: 'status' } });
        const header = el('header', { className: 'se-header' }, [
            el('div', { className: 'se-frame kb-frame se-header-inner' }, [
                el('div', { className: 'se-titlebar' }, [
                    el('h1', { className: 'se-heading', text: t('keybindings.title') }),
                    el('span', { className: 'se-spacer' }),
                    jsonLink,
                    settingsLink,
                ]),
                el('div', { className: 'se-searchbar' }, [searchBox, modifiedChip.button, conflictsChip.button, count]),
                fileNote,
                errors,
            ]),
        ]);

        // The table.
        const sortButton = (by: KeybindingSort, label: string): { th: HTMLTableCellElement; button: HTMLButtonElement } => {
            const button = el('button', { className: 'kb-sort', attrs: { type: 'button', 'data-sort': by } }, [el('span', { text: label }), el('span', { className: 'kb-sort-mark', attrs: { 'aria-hidden': 'true' } })]);
            button.addEventListener('click', () => {
                sort = sort.by === by ? { by, descending: !sort.descending } : { by, descending: false };
                render();
            });
            return { th: el('th', { className: `kb-col-${by}`, attrs: { scope: 'col' } }, [button]), button };
        };
        const sorts = [sortButton('command', t('keybindings.col.command')), sortButton('key', t('keybindings.col.key'))];
        const sourceSort = sortButton('source', t('keybindings.col.source'));
        const head = el('thead', {}, [el('tr', {}, [
            sorts[0]!.th, sorts[1]!.th,
            el('th', { className: 'kb-col-when', text: t('keybindings.col.when'), attrs: { scope: 'col' } }),
            sourceSort.th,
            el('th', { className: 'kb-col-actions', attrs: { scope: 'col' } }, [el('span', { className: 'kb-sr', text: t('keybindings.col.actions') })]),
        ])]);
        const tbody = el('tbody', { attrs: { 'data-testid': 'keybindings-list' } });
        const table = el('table', { className: 'kb-table', attrs: { 'aria-label': t('keybindings.title'), 'aria-rowcount': '0' } }, [head, tbody]);
        const empty = el('div', { className: 'ui-empty kb-empty', attrs: { hidden: '', 'data-testid': 'keybindings-empty' } });
        const body = el('div', { className: 'se-body' }, [el('div', { className: 'se-frame kb-frame kb-body' }, [table, empty])]);
        const element = el('div', { className: 'keybindings-editor', attrs: { 'data-testid': 'keybindings-editor' } }, [header, body]);

        element.addEventListener('keydown', (event) => {
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f' && !(event.target instanceof HTMLElement && event.target.hasAttribute('data-keybinding-recorder'))) {
                event.preventDefault();
                event.stopPropagation();
                search.focus();
                search.select();
            }
        });
        for (const { button } of [modifiedChip, conflictsChip]) {
            button.addEventListener('click', () => {
                if (button === modifiedChip.button) { modifiedOnly = !modifiedOnly; } else { conflictsOnly = !conflictsOnly; }
                body.scrollTop = 0;
                render();
            });
        }

        // The search, and Record Keys (search by pressing a key).
        search.addEventListener('input', () => {
            if (!searchingKeys) {
                filter = search.value;
                body.scrollTop = 0;
                render();
            }
        });
        function setSearchingKeys(on: boolean): void {
            if (searchingKeys === on) {
                return;
            }
            searchingKeys = on;
            recordKeys.setAttribute('aria-pressed', String(on));
            recordKeys.classList.toggle('is-active', on);
            search.toggleAttribute('data-keybinding-recorder', on);
            search.placeholder = on ? t('keybindings.recording') : t('keybindings.search');
            searchRecorder.clear();
            search.value = '';
            filter = '';
            setRecording(on ? 1 : -1);
            render();
        }
        // The search box keeps the focus: a blur would end the key search the button toggles.
        recordKeys.addEventListener('mousedown', (event) => event.preventDefault());
        recordKeys.addEventListener('click', () => {
            setSearchingKeys(!searchingKeys);
            search.focus();
        });
        search.addEventListener('keydown', (event) => {
            if (!searchingKeys) {
                if (event.key === 'Escape' && search.value !== '') {
                    event.preventDefault();
                    event.stopPropagation();
                    search.value = '';
                    filter = '';
                    render();
                } else if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    focusRow(rows()[0] ?? null);
                }
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) {
                return;
            }
            const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
            if (plain && event.key === 'Escape') {
                setSearchingKeys(false);
                return;
            }
            if (plain && event.key === 'Backspace') {
                searchRecorder.clear();
                search.value = '';
                filter = '';
                render();
                return;
            }
            const stroke = strokeFromEvent(event, platform());
            if (stroke !== null) {
                searchRecorder.press(stroke);
                const value = searchRecorder.value() ?? '';
                search.value = deps.formatKey(value);
                filter = { key: value };
                render();
            }
        });
        search.addEventListener('blur', () => {
            if (searchingKeys) {
                searchingKeys = false;
                recordKeys.setAttribute('aria-pressed', 'false');
                recordKeys.classList.remove('is-active');
                search.removeAttribute('data-keybinding-recorder');
                search.placeholder = t('keybindings.search');
                setRecording(-1);
            }
        });

        // Recording a key for a row.
        function startRecording(id: string, mode: Recording['mode']): void {
            if (recording === null) { setRecording(1); }
            recording = { id, mode };
            activeId = id;
            render();
        }
        function stopRecording(): void {
            if (recording !== null) {
                recording = null;
                setRecording(-1);
            }
        }
        /** The key as the file keeps it: VS Code's syntax for this OS ("ctrl+shift+k"). */
        const fileKey = (value: string): string => vscodeKeybinding(value, platform()) ?? value;
        const commandLabel = (command: { readonly title: string; readonly category?: string }): string => (command.category ? `${command.category}: ${command.title}` : command.title);

        function recorderCell(row: KeybindingRow, mode: Recording['mode'], detail: HTMLElement): HTMLElement {
            const recorder = createKeyRecorder();
            const input = el('input', {
                className: 'ui-input kb-recorder keybinding-recorder',
                attrs: {
                    type: 'text', readonly: '', 'data-keybinding-recorder': '', 'data-testid': 'keybinding-recorder',
                    'aria-label': mode === 'add' ? t('keybindings.anotherKeyFor', { name: row.label }) : t('keybindings.newKeyFor', { name: row.label }),
                    placeholder: t('keybindings.pressKeys'), 'aria-describedby': `${prefix}-recorder-hint`,
                },
            });
            const preview = el('span', { className: 'kb-recorder-caps', attrs: { 'aria-hidden': 'true' } });
            const conflict = el('p', { className: 'kb-conflict-note keybinding-conflict', attrs: { 'data-testid': 'keybinding-conflict', role: 'status' } });
            detail.replaceChildren(
                el('p', { className: 'kb-recorder-hint', text: mode === 'add' ? t('keybindings.addHint') : t('keybindings.replaceHint'), attrs: { id: `${prefix}-recorder-hint` } }),
                conflict,
            );
            const update = (): void => {
                const value = recorder.value();
                input.value = value === null ? '' : deps.formatKey(value);
                preview.replaceChildren(...(value === null ? [] : [caps(deps.formatKey(value))]));
                const others = value === null ? [] : conflictsOf(deps.source, row.id, value, platform());
                conflict.textContent = others.length === 0
                    ? ''
                    : others.length === 1 ? t('keybindings.conflictOne', { list: others.map(commandLabel).join(', ') }) : t('keybindings.conflictMany', { count: others.length, list: others.map(commandLabel).join(', ') });
            };
            input.addEventListener('keydown', (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (event.repeat) {
                    return;
                }
                const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
                if (plain && event.key === 'Escape') {
                    stopRecording();
                    render();
                    focusRowById(row.id);
                    return;
                }
                if (plain && event.key === 'Enter') {
                    const value = recorder.value();
                    if (value !== null) {
                        stopRecording();
                        const key = fileKey(value);
                        save(mode === 'add' ? withKeyAdded(report.entries, row.id, key, platform()) : withCommandKey(report.entries, row.id, key, row.defaults.length > 0), row.label, render);
                        render();
                        focusRowById(row.id);
                    }
                    return;
                }
                const stroke = strokeFromEvent(event, platform());
                if (stroke !== null) {
                    recorder.press(stroke);
                    update();
                }
            });
            input.addEventListener('blur', () => {
                // Clicking elsewhere cancels, as Escape does.
                if (recording?.id === row.id) {
                    stopRecording();
                    render();
                }
            });
            queueMicrotask(() => input.focus());
            return el('div', { className: 'kb-recorder-line' }, [input, preview]);
        }

        function actionButton(path: string, label: string, row: KeybindingRow, testId: string, run: () => void): HTMLButtonElement {
            const node = el('button', { className: 'ui-button is-ghost is-icon is-sm kb-action', attrs: { type: 'button', title: label, 'aria-label': `${label}: ${row.label}`, 'data-testid': testId, tabindex: '-1' } }, [icon(path)]);
            node.addEventListener('click', run);
            return node;
        }

        function renderRow(row: KeybindingRow): HTMLElement[] {
            const recordingHere = recording?.id === row.id ? recording : null;
            const detail = el('td', { className: 'kb-detail-cell', attrs: { colspan: '5' } });
            const keysCell = el('td', { className: 'kb-keys', attrs: { 'data-testid': 'keybinding-keys' } });
            if (recordingHere) {
                keysCell.append(recorderCell(row, recordingHere.mode, detail));
            } else if (row.keys.length === 0) {
                // Most commands have no key: an empty cell, as VS Code draws it; screen readers still hear it.
                keysCell.append(el('span', { className: 'kb-sr', text: t('keybindings.noKey') }));
            } else {
                row.keys.forEach((key, index) => {
                    const label = row.labels[index] ?? key;
                    const user = row.sources[index] === 'user';
                    const others = row.conflicts[index] ?? [];
                    const drop = el('button', {
                        className: 'kb-drop',
                        attrs: { type: 'button', tabindex: '-1', title: t('keybindings.removeKey', { key: label }), 'aria-label': t('keybindings.removeKeyFrom', { key: label, name: row.label }), 'data-testid': 'keybinding-remove-key' },
                    }, [icon(REMOVE)]);
                    drop.addEventListener('click', () => save(withKeyRemoved(report.entries, row.id, key, row.defaults, platform()), row.label, render));
                    const otherNames = others.map((id) => commandLabel(deps.source.list().find((command) => command.id === id) ?? { title: id }));
                    keysCell.append(el('span', { className: user ? 'kb-binding is-user' : 'kb-binding', attrs: { 'data-key': key, 'data-testid': 'keybinding-key' } }, [
                        caps(label),
                        el('span', { className: 'kb-sr', text: user ? t('keybindings.user') : t('keybindings.default'), attrs: { 'data-testid': 'keybinding-source' } }),
                        ...(others.length > 0 ? [el('span', {
                            className: 'ui-badge is-warn kb-conflict',
                            text: t('keybindings.conflict'),
                            attrs: { title: t('keybindings.conflictWith', { list: otherNames.join(', ') }), 'data-testid': 'keybinding-conflict-mark' },
                        })] : []),
                        drop,
                    ]));
                });
            }
            const whens = row.whens.filter((when): when is string => when !== null);
            const whenCell = el('td', { className: whens.length === 0 ? 'kb-when is-empty' : 'kb-when' }, whens.length === 0
                ? [el('span', { className: 'kb-sr', text: t('keybindings.whenAlways') })]
                : whens.map((when) => el('code', { className: 'kb-when-clause', text: when, attrs: { title: when } })));
            const sourceCell = el('td', { className: 'kb-source' }, [row.keys.length === 0 && !row.modified
                ? el('span', { className: 'kb-sr', text: t('keybindings.noKey') })
                : row.modified
                    ? el('span', { className: 'ui-badge is-accent', text: t('keybindings.user') })
                    : el('span', { className: 'kb-default', text: t('keybindings.default') })]);
            const change = actionButton(EDIT, row.keys.length === 0 ? t('keybindings.add') : t('keybindings.change'), row, 'keybinding-change', () => startRecording(row.id, 'change'));
            const add = actionButton(ADD, t('keybindings.addAnother'), row, 'keybinding-add', () => startRecording(row.id, 'add'));
            add.hidden = row.keys.length === 0;
            const remove = actionButton(REMOVE, t('keybindings.removeAll'), row, 'keybinding-remove', () => save(withCommandKey(report.entries, row.id, null, row.defaults.length > 0), row.label, render));
            remove.hidden = row.keys.length === 0;
            const reset = actionButton(RESET, t('keybindings.reset'), row, 'keybinding-reset', () => save(withCommandReset(report.entries, row.id, row.defaults, platform()), row.label, render));
            reset.hidden = !row.modified;
            const classes = ['kb-row'];
            if (row.modified) { classes.push('is-modified'); }
            if (recordingHere) { classes.push('is-recording'); }
            if (row.conflicts.some((list) => list.length > 0)) { classes.push('has-conflict'); }
            const tr = el('tr', { className: classes.join(' '), attrs: { 'data-command': row.id, 'data-testid': 'keybinding-row', tabindex: '-1', 'aria-label': row.label } }, [
                el('td', { className: 'kb-command' }, [
                    el('div', { className: 'kb-title' }, [
                        ...(row.category ? [el('span', { className: 'kb-category', text: `${row.category}: ` })] : []),
                        document.createTextNode(row.title),
                    ]),
                    el('code', { className: 'kb-id', text: row.id }),
                ]),
                keysCell,
                whenCell,
                sourceCell,
                el('td', { className: 'kb-actions' }, [change, add, remove, reset]),
            ]);
            tr.addEventListener('dblclick', (event) => {
                if (!(event.target instanceof HTMLElement && event.target.closest('button, input'))) {
                    startRecording(row.id, 'change');
                }
            });
            tr.addEventListener('focusin', () => setActive(row.id));
            return recordingHere ? [tr, el('tr', { className: 'kb-detail' }, [detail])] : [tr];
        }

        // One Tab stop for the table: the active row (and its buttons).
        const rows = (): HTMLTableRowElement[] => [...tbody.querySelectorAll<HTMLTableRowElement>('tr.kb-row')];
        function setActive(id: string | null): void {
            activeId = id;
            const all = rows();
            const current = all.find((row) => row.dataset['command'] === id) ?? all[0];
            for (const row of all) {
                const on = row === current;
                row.tabIndex = on ? 0 : -1;
                row.classList.toggle('is-active', on && row.contains(document.activeElement));
                for (const button of row.querySelectorAll<HTMLButtonElement>('.kb-action, .kb-drop')) {
                    button.tabIndex = on ? 0 : -1;
                }
            }
        }
        function focusRow(row: HTMLTableRowElement | null): void {
            if (row) {
                setActive(row.dataset['command'] ?? null);
                row.focus();
            }
        }
        function focusRowById(id: string): void {
            focusRow(rows().find((row) => row.dataset['command'] === id) ?? null);
        }
        tbody.addEventListener('keydown', (event) => {
            const row = event.target instanceof HTMLTableRowElement ? event.target : null;
            if (!row || event.altKey || event.ctrlKey || event.metaKey) {
                return;
            }
            const all = rows();
            const index = all.indexOf(row);
            const page = Math.max(1, Math.floor(body.clientHeight / Math.max(1, row.offsetHeight)) - 1);
            const target = ({ ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: all.length - 1, PageDown: index + page, PageUp: index - page } as Record<string, number>)[event.key];
            if (target !== undefined) {
                event.preventDefault();
                focusRow(all[Math.max(0, Math.min(all.length - 1, target))] ?? null);
                return;
            }
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                const id = row.dataset['command'];
                if (id) { startRecording(id, 'change'); }
            }
        });

        function emptyText(): string {
            const searching = typeof filter !== 'string' || filter.trim() !== '';
            if (!searching && conflictsOnly) { return t('keybindings.noConflicts'); }
            if (!searching && modifiedOnly) { return t('keybindings.noModified'); }
            return typeof filter === 'string' ? t('keybindings.noMatch') : t('keybindings.noKeyMatch');
        }
        /** #854: the rules keybindings.json has that the IDE cannot read, with the way to fix them. */
        function errorBanner(messages: readonly string[]): HTMLElement {
            const open = el('button', { className: 'ui-button is-sm', text: t('keybindings.openJson'), attrs: { type: 'button', 'data-testid': 'keybindings-error-open-json' } });
            open.addEventListener('click', () => deps.openJson());
            return el('div', { className: 'se-error kb-error', attrs: { 'data-testid': 'keybindings-errors' } }, [
                el('div', { className: 'kb-error-text' }, messages.map((message) => el('p', { text: message }))),
                open,
            ]);
        }
        function renderEmpty(): void {
            const searching = typeof filter !== 'string' || filter.trim() !== '';
            const clear = el('button', { className: 'ui-button', text: searching ? t('settings.clearSearch') : t('keybindings.showAll'), attrs: { type: 'button', 'data-testid': 'keybindings-clear-search' } });
            clear.addEventListener('click', () => {
                if (searchingKeys) { setSearchingKeys(false); }
                search.value = '';
                filter = '';
                modifiedOnly = false;
                conflictsOnly = false;
                render();
                search.focus();
            });
            empty.replaceChildren(
                el('div', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(EMPTY)]),
                el('p', { className: 'ui-empty-title', text: t('keybindings.emptyTitle') }),
                el('p', { className: 'ui-empty-text', text: emptyText() }),
                el('div', { className: 'ui-empty-actions' }, [clear]),
            );
        }

        function render(): void {
            fileNote.textContent = report.file ? t('keybindings.fileNote') : t('keybindings.fileNoteMemory');
            fileNote.title = report.file ?? '';
            errors.replaceChildren(...(report.errors.length === 0 ? [] : [errorBanner(report.errors)]));
            const os = platform();
            const all = keybindingRows(deps.source, '', deps.formatKey, os, { entries: report.entries });
            const counts = keybindingCounts(all);
            const shown = sortKeybindingRows(keybindingRows(deps.source, filter, deps.formatKey, os, { entries: report.entries, modifiedOnly, conflictsOnly }), sort.by, sort.descending);
            if (recording !== null && !shown.some((row) => row.id === recording?.id)) {
                stopRecording();
            }
            for (const [chipParts, on, number] of [[modifiedChip, modifiedOnly, counts.modified], [conflictsChip, conflictsOnly, counts.conflicts]] as const) {
                chipParts.button.setAttribute('aria-pressed', String(on));
                chipParts.button.classList.toggle('is-pressed', on);
                chipParts.count.textContent = String(number);
                chipParts.count.hidden = number === 0;
            }
            const total = all.length;
            count.textContent = shown.length === total ? t('keybindings.countAll', { total }) : t('keybindings.countSome', { shown: shown.length, total });
            for (const { th, button } of [...sorts, sourceSort]) {
                const on = button.dataset['sort'] === sort.by;
                th.setAttribute('aria-sort', on ? (sort.descending ? 'descending' : 'ascending') : 'none');
                button.classList.toggle('is-sorted', on);
                button.classList.toggle('is-descending', on && sort.descending);
            }
            const focusedRow = document.activeElement instanceof HTMLElement && tbody.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('tr.kb-row')?.dataset['command'] ?? null : null;
            const focusedTestId = focusedRow && document.activeElement instanceof HTMLElement ? document.activeElement.dataset['testid'] ?? null : null;
            const scrollTop = body.scrollTop;
            tbody.replaceChildren(...shown.flatMap(renderRow));
            table.setAttribute('aria-rowcount', String(shown.length + 1));
            table.hidden = shown.length === 0;
            empty.hidden = shown.length > 0;
            if (shown.length === 0) {
                renderEmpty();
            }
            body.scrollTop = scrollTop;
            setActive(activeId);
            if (focusedRow && recording === null) {
                const rowElement = rows().find((row) => row.dataset['command'] === focusedRow);
                const target = focusedTestId ? rowElement?.querySelector<HTMLElement>(`[data-testid="${focusedTestId}"]:not([hidden])`) : null;
                (target ?? rowElement)?.focus();
            }
        }

        const handle = {
            redraw: render,
            focusSearch(): void {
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
                render();
            },
            onHide: () => {
                if (recording !== null) { stopRecording(); }
            },
            focus: () => handle.focusSearch(),
            dispose: () => {
                stopRecording();
                if (searchingKeys) { setSearchingKeys(false); }
                views.delete(handle);
                if (lastShown === handle) { lastShown = null; }
            },
        };
    }

    function show(next: KeybindingsReport): void {
        report = next;
        for (const view of views) {
            view.redraw();
        }
    }

    return {
        input: { id: KEYBINDINGS_TAB_ID, title: t('keybindings.title'), iconPath: KEYBOARD, create: () => createView() },
        show,
        refresh: () => { for (const view of views) { view.redraw(); } },
        focusSearch: () => lastShown?.focusSearch(),
    };
}
