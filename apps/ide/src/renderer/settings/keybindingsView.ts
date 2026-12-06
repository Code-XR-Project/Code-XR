import { t } from '../../shared/i18n/i18n.ts';
import type { CodeXRApi, KeybindingsReport } from '../../shared/api.ts';
import { vscodeKeybinding, withCommandKey, withCommandReset, withKeyAdded, withKeyRemoved, type UserKeybinding } from '../../shared/keybindings.ts';
import { strokeFromEvent, type KeyPlatform } from '../commands/keybindings.ts';
import { el, icon } from '../dom.ts';
import { conflictsOf, createKeyRecorder, keybindingRows, type KeybindingFilter, type KeybindingRow, type KeybindingSource } from './keybindingsModel.ts';

/**
 * The Keyboard Shortcuts view (#18, part 3; CI14, #406), a side-bar pane
 * beside Settings: a filter and one row per command of the registry, with or
 * without a key, each key marked as built in ("Default") or the user's
 * ("User"). Change records a new key that replaces the command's keys; Add
 * records one more; the x beside a key removes that key; Remove leaves the
 * command without a key; Reset brings back the built-in ones. While a key is
 * recorded the view says which commands have it now (they lose it). The
 * filter matches names, IDs and keys; its keyboard button records a key to
 * search for instead (exact match, chords too). "Open Keyboard Shortcuts
 * (JSON)" opens keybindings.json in an editor tab.
 *
 * Every change rewrites the user's rules through the main process, which
 * stores them in `keybindings.json` in VS Code's format; the view redraws
 * from what comes back. Built with DOM APIs only.
 *
 * While a key is being recorded (a new key or a search), the application
 * menu's keys are suspended (`onRecording`), or pressing Ctrl+S to bind it
 * would also save; the workbench's own handler skips the recorder
 * (`data-keybinding-recorder`).
 */

const RESET = 'M4 12a8 8 0 1 0 3-6.2M4 4v5h5';
const EDIT = 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4';
const ADD = 'M12 5v14M5 12h14';
const REMOVE = 'M6 6l12 12M18 6L6 18';
const KEYBOARD = 'M3 7h18v10H3zM6 10h1M9 10h1M12 10h1M15 10h1M18 10h0M7 14h10';
const JSON_FILE = 'M8 4H6a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2';

export interface KeybindingsView {
    show(report: KeybindingsReport): void;
    /** Redraws from the registry (a command came or went, or the rules changed). */
    refresh(): void;
    focus(): void;
    /** #499: the pane came on screen; it draws now if something changed while it was hidden. */
    shown(): void;
}

export interface KeybindingsViewHooks {
    onError(message: string): void;
    /** Goes back to the Settings view. */
    openSettings(): void;
    /** A recording starts (true) or ends (false): the menu's keys are freed meanwhile. */
    onRecording(recording: boolean): void;
    /** CI14: keybindings.json in an editor tab. */
    openJson(): void;
    formatKey(key: string): string;
    /**
     * #499: whether the pane is on screen. A hidden pane is drawn when it is shown
     * (`shown`): one row per command took 20-60 ms of the start-up, before the
     * explorer, for a view nobody had opened. Absent: always drawn.
     */
    isShown?(): boolean;
}

type Recording = { readonly id: string; readonly mode: 'change' | 'add' };

export function createKeybindingsView(
    container: HTMLElement,
    api: CodeXRApi['keybindings'],
    source: KeybindingSource,
    platform: KeyPlatform,
    hooks: KeybindingsViewHooks,
): KeybindingsView {
    let report: KeybindingsReport = { entries: [], errors: [], file: null };
    let filter: KeybindingFilter = '';
    let recording: Recording | null = null;
    let searchingKeys = false;
    const searchRecorder = createKeyRecorder();

    const search = el('input', {
        className: 'search-input settings-filter',
        attrs: { type: 'search', placeholder: t('keybindings.search'), 'aria-label': t('keybindings.searchLabel'), 'data-testid': 'keybindings-filter', spellcheck: 'false' },
    });
    const recordKeys = el('button', {
        className: 'icon-button',
        attrs: { type: 'button', title: t('keybindings.recordKeysTitle'), 'aria-label': t('keybindings.recordKeys'), 'aria-pressed': 'false', 'data-testid': 'keybindings-record-search' },
    }, [icon(KEYBOARD)]);
    const openJson = el('button', {
        className: 'icon-button',
        attrs: { type: 'button', title: t('command.workbench.openKeybindingsFile'), 'aria-label': t('command.workbench.openKeybindingsFile'), 'data-testid': 'keybindings-open-json' },
    }, [icon(JSON_FILE)]);
    openJson.addEventListener('click', () => hooks.openJson());
    const back = el('button', { className: 'link-button', text: t('keybindings.back'), attrs: { type: 'button', 'data-testid': 'keybindings-back' } });
    back.addEventListener('click', () => hooks.openSettings());
    const fileNote = el('p', { className: 'muted small settings-scope-note', attrs: { 'data-testid': 'keybindings-file' } });
    const count = el('p', { className: 'muted small settings-scope-note', attrs: { 'data-testid': 'keybindings-count', role: 'status' } });
    const errors = el('div', { className: 'settings-errors', attrs: { role: 'status' } });
    const list = el('div', { className: 'settings-list keybindings-list', attrs: { 'data-testid': 'keybindings-list' } });

    container.replaceChildren(
        el('h2', { className: 'side-bar-title', text: t('keybindings.title') }),
        el('div', { className: 'settings-head' }, [
            el('div', { className: 'keybindings-search' }, [search, recordKeys, openJson]),
            fileNote,
            count,
            back,
        ]),
        errors,
        list,
    );
    search.addEventListener('input', () => {
        if (!searchingKeys) {
            filter = search.value;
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
        hooks.onRecording(on || recording !== null);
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
        const stroke = strokeFromEvent(event, platform);
        if (stroke !== null) {
            searchRecorder.press(stroke);
            const value = searchRecorder.value() ?? '';
            search.value = hooks.formatKey(value);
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
            hooks.onRecording(recording !== null);
        }
    });

    function save(entries: UserKeybinding[], what: string): void {
        api.update(entries).then(show, (error: unknown) => {
            hooks.onError(t('keybindings.couldNotChange', { what, error: String(error).replace(/^Error invoking remote method '[^']*': (Error: )?/, '') }));
            render();
        });
    }

    function startRecording(id: string, mode: Recording['mode']): void {
        recording = { id, mode };
        hooks.onRecording(true);
        render();
    }

    function stopRecording(): void {
        if (recording !== null) {
            recording = null;
            hooks.onRecording(searchingKeys);
        }
    }

    /** The key as the file keeps it: VS Code's syntax for this OS ("ctrl+shift+k"). */
    function fileKey(value: string): string {
        return vscodeKeybinding(value, platform) ?? value;
    }

    function commandLabel(command: { readonly title: string; readonly category?: string }): string {
        return command.category ? `${command.category}: ${command.title}` : command.title;
    }

    function recorderRow(row: KeybindingRow, mode: Recording['mode']): HTMLElement {
        const recorder = createKeyRecorder();
        const input = el('input', {
            className: 'settings-input keybinding-recorder',
            attrs: {
                type: 'text', readonly: '', 'data-keybinding-recorder': '', 'data-testid': 'keybinding-recorder',
                'aria-label': mode === 'add' ? t('keybindings.anotherKeyFor', { name: row.label }) : t('keybindings.newKeyFor', { name: row.label }), placeholder: t('keybindings.pressKeys'),
            },
        });
        const hint = el('p', {
            className: 'muted small settings-description',
            text: mode === 'add'
                ? t('keybindings.addHint')
                : t('keybindings.replaceHint'),
        });
        const conflict = el('p', { className: 'settings-note small keybinding-conflict', attrs: { 'data-testid': 'keybinding-conflict', role: 'status' } });
        const update = (): void => {
            const value = recorder.value();
            input.value = value === null ? '' : hooks.formatKey(value);
            const others = value === null ? [] : conflictsOf(source, row.id, value, platform);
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
                return;
            }
            if (plain && event.key === 'Enter') {
                const value = recorder.value();
                if (value !== null) {
                    stopRecording();
                    const key = fileKey(value);
                    save(mode === 'add' ? withKeyAdded(report.entries, row.id, key, platform) : withCommandKey(report.entries, row.id, key, row.defaults.length > 0), row.label);
                }
                return;
            }
            const stroke = strokeFromEvent(event, platform);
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
        return el('div', { className: 'settings-row is-recording', attrs: { 'data-command': row.id, 'data-testid': 'keybinding-row' } }, [
            el('div', { className: 'settings-row-head' }, [el('span', { className: 'settings-title' }, labelNodes(row))]),
            el('div', { className: 'settings-control' }, [input]),
            hint,
            conflict,
        ]);
    }

    function labelNodes(row: KeybindingRow): Node[] {
        return [
            ...(row.category ? [el('span', { className: 'settings-category', text: `${row.category}: ` })] : []),
            document.createTextNode(row.title),
        ];
    }

    function iconButton(path: string, label: string, row: KeybindingRow, testId: string, run: () => void): HTMLButtonElement {
        const node = el('button', { className: 'icon-button', attrs: { type: 'button', title: label, 'aria-label': `${label}: ${row.label}`, 'data-testid': testId } }, [icon(path)]);
        node.addEventListener('click', run);
        return node;
    }

    function renderRow(row: KeybindingRow): HTMLElement {
        if (recording?.id === row.id) {
            return recorderRow(row, recording.mode);
        }
        const change = iconButton(EDIT, row.keys.length === 0 ? t('keybindings.add') : t('keybindings.change'), row, 'keybinding-change', () => startRecording(row.id, 'change'));
        const add = iconButton(ADD, t('keybindings.addAnother'), row, 'keybinding-add', () => startRecording(row.id, 'add'));
        add.hidden = row.keys.length === 0;
        const remove = iconButton(REMOVE, t('keybindings.removeAll'), row, 'keybinding-remove', () => save(withCommandKey(report.entries, row.id, null, row.defaults.length > 0), row.label));
        remove.hidden = row.keys.length === 0;
        const reset = iconButton(RESET, t('keybindings.reset'), row, 'keybinding-reset', () => save(withCommandReset(report.entries, row.id, row.defaults, platform), row.label));
        reset.hidden = !row.modified;
        // Each key: the key, where it comes from (built in or the user's) and a button that removes that key alone.
        const keys = row.keys.length === 0
            ? [el('span', { className: 'muted small', text: t('keybindings.noKey') })]
            : row.keys.map((key, index) => {
                const label = row.labels[index] ?? key;
                const user = row.sources[index] === 'user';
                const drop = el('button', {
                    className: 'icon-button keybinding-drop',
                    attrs: { type: 'button', title: t('keybindings.removeKey', { key: label }), 'aria-label': t('keybindings.removeKeyFrom', { key: label, name: row.label }), 'data-testid': 'keybinding-remove-key' },
                }, [icon(REMOVE)]);
                drop.addEventListener('click', () => save(withKeyRemoved(report.entries, row.id, key, row.defaults, platform), row.label));
                return el('span', { className: user ? 'keybinding-key is-user' : 'keybinding-key', attrs: { 'data-key': key } }, [
                    el('kbd', { className: 'quick-input-key', text: label }),
                    el('span', { className: 'keybinding-source small', text: user ? t('keybindings.user') : t('keybindings.default'), attrs: { 'data-testid': 'keybinding-source' } }),
                    drop,
                ]);
            });
        return el('div', { className: row.modified ? 'settings-row is-modified' : 'settings-row', attrs: { 'data-command': row.id, 'data-testid': 'keybinding-row' } }, [
            el('div', { className: 'settings-row-head' }, [el('span', { className: 'settings-title' }, labelNodes(row)), change, add, remove, reset]),
            el('div', { className: 'keybinding-keys', attrs: { 'data-testid': 'keybinding-keys' } }, keys),
            el('code', { className: 'settings-key muted small', text: row.id }),
        ]);
    }

    let stale = false;
    function render(): void {
        if (hooks.isShown && !hooks.isShown()) {
            stale = true;
            return;
        }
        stale = false;
        fileNote.textContent = report.file
            ? t('keybindings.fileNote')
            : t('keybindings.fileNoteMemory');
        fileNote.title = report.file ?? '';
        errors.replaceChildren(...report.errors.map((message) => el('p', { className: 'settings-error small', text: message })));
        const rows = keybindingRows(source, filter, hooks.formatKey, platform);
        if (recording !== null && !rows.some((row) => row.id === recording?.id)) {
            stopRecording();
        }
        const total = source.list().length;
        count.textContent = rows.length === total ? t('keybindings.countAll', { total }) : t('keybindings.countSome', { shown: rows.length, total });
        list.replaceChildren(...(rows.length === 0
            ? [el('p', { className: 'muted side-note', text: typeof filter === 'string' ? t('keybindings.noMatch') : t('keybindings.noKeyMatch') })]
            : rows.map(renderRow)));
    }

    function show(next: KeybindingsReport): void {
        report = next;
        render();
    }
    render();

    return {
        show,
        refresh: render,
        focus: () => search.focus(),
        shown: () => {
            if (stale) {
                render();
            }
        },
    };
}
