import { t } from '../shared/i18n/i18n.ts';
import type { CodeXRApi, DirEntry, WorkspaceInfo } from '../shared/api.ts';
import { el, fileIcon, icon } from './dom.ts';
import { syncChildren } from './syncChildren.ts';
import type { ExplorerGitDecoration } from '../shared/gitGutter.ts';
import { treeKeyAction } from './treeKeyModel.ts';
import { footprintKeeps, footprintMark, foldersToReveal, type ChatFootprint } from './chatFootprint.ts';
import { treeKeyRow } from './treeKeyboard.ts';
import { askConfirm } from './confirmDialog.ts';
import { errorText } from '../shared/errorText.ts';
import { baseName } from '../shared/baseName.ts';
import { iconButton } from './ui/buttons.ts';

/**
 * The explorer (#14): the open folder as a tree that loads each folder's
 * children only when it is expanded, so a large project opens at once.
 * Keyboard follows the WAI-ARIA tree pattern: Up/Down move, Right expands or
 * enters, Left collapses or goes to the parent, Enter/Space activates, Home/End.
 * F2 renames the focused entry and Delete moves it to the trash; New File and
 * New Folder create inside the focused folder (or the focused file's folder).
 * Each row shows the icon of its language or type (#138, `fileIcons.ts`);
 * a folder's icon opens and closes with it.
 *
 * #285: Cut, Copy and Paste (Ctrl/Cmd+X, C, V while the tree has the focus,
 * or the context menu) keep their clipboard here, in the page: the entry
 * named, never its contents; a cut entry is dimmed until it is pasted. The
 * main process copies or moves inside the folder. The toolbar also collapses
 * every folder and re-lists the loaded ones.
 */

const CHEVRON = 'M9 6l6 6-6 6';
const NEW_FILE = 'M6 3h8l4 4v14H6zM12 11v6M9 14h6';
const NEW_FOLDER = 'M3 6h7l2 2h9v11H3zM12 11v6M9 14h6';
const REFRESH = 'M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5';
const COLLAPSE_ALL = 'M4 4h16v16H4zM8 12h8';
const FILTER = 'M4 5h16l-6 7v6l-4 2v-8z';
/** #720: the no-folder tile. */
const FOLDER = 'M3 6.5A1.5 1.5 0 0 1 4.5 5H10l2 2h7.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z';

const parentOf = (path: string): string => path.split('/').slice(0, -1).join('/');

export interface Explorer {
    /** Lists `workspace`; `rootListing` is its root asked for ahead (#499), used once. */
    show(workspace: WorkspaceInfo | null, rootListing?: Promise<readonly DirEntry[]>): Promise<void>;
    /** The folder picker, after `confirmOpenFolder` agrees. */
    openFolder(): void;
    /** The root (`''`) and every expanded folder: what should follow the disk. */
    expandedFolders(): string[];
    /** Re-lists the loaded folders among `paths` (changed on disk), keeping what is expanded. */
    refresh(paths: readonly string[]): Promise<void>;
    /** Inline name box for a new file / folder in the focused folder. */
    newFile(): Promise<void>;
    newFolder(): Promise<void>;
    /** #167: expands the folders down to `path`, selects its row and shows the explorer's focus on it. */
    reveal(path: string): Promise<boolean>;
    /** #175: the Git state of the changed files and of the folders above them (colour, and a letter on files). */
    setGitDecorations(decorations: ReadonlyMap<string, ExplorerGitDecoration>): void;
    /** #525: the files the active chat edited ("A") and read (a dot); null when no chat is followed. */
    setChatFootprint(footprint: ChatFootprint | null): void;
    /** #540: turns "Files touched by this chat" on or off, as its toolbar button does (the palette's way to it). */
    toggleChatFilter(): void;
    /** #285: the entry operations of the context menu, on a workspace path (`''` is the top folder). */
    rename(path: string): void;
    trash(path: string): void;
    cut(path: string): void;
    copy(path: string): void;
    /** Pastes the clipboard into `path` (a folder) or the folder of `path` (a file). */
    paste(path: string): Promise<void>;
    duplicate(path: string): Promise<void>;
    /** Whether something was cut or copied (Paste is enabled). */
    canPaste(): boolean;
    /** Collapses every folder of the tree. */
    collapseAll(): void;
    /** Re-lists the top folder and every loaded folder. */
    refreshAll(): Promise<void>;
}

interface TreeNode {
    readonly entry: DirEntry;
    readonly row: HTMLElement;
    readonly item: HTMLLIElement;
    group: HTMLUListElement | null;
    /** Its first listing, while it is read. */
    loading: Promise<HTMLUListElement> | null;
    expanded: boolean;
}

export function createExplorer(
    container: HTMLElement,
    api: CodeXRApi['workspace'],
    callbacks: {
        /** #167: a single click opens a preview (`preview` true); Enter and a double click open for keeps. */
        onOpenFile(path: string, preview: boolean): void;
        onError(message: string): void;
        /** Asked before the picker opens; false keeps the current folder (unsaved editors). */
        confirmOpenFolder(): Promise<boolean>;
        /** A new folder was opened from the picker. */
        onOpened?(workspace: WorkspaceInfo): void;
        /** A folder was expanded or collapsed (the watched set changes). */
        onExpandedChange?(): void;
        /** An entry was created from the explorer. */
        onCreated?(path: string, kind: DirEntry['kind']): void;
        /** An entry (and everything below it) was renamed, or (#285) moved by cut and paste, from the explorer. */
        onRenamed?(from: string, to: string): void;
        /** An entry (and everything below it) was moved to the trash from the explorer. */
        onTrashed?(path: string): void;
        /** #16, #285: a right click (or the context-menu key) on an entry, or on the tree's free space (`''`, the top folder). */
        onContextMenu?(path: string, kind: DirEntry['kind'], x: number, y: number): void;
        /** A recent folder was opened from the empty explorer. */
        confirmOpenRecent?(): boolean;
    },
): Explorer {
    const title = el('h2', { className: 'side-bar-title', text: t('view.explorer') });
    const actions = el('div', { className: 'side-bar-actions' }, [
        iconButton(t('explorer.newFile'), NEW_FILE, 'new-file', () => void createEntry('file')),
        iconButton(t('explorer.newFolder'), NEW_FOLDER, 'new-folder', () => void createEntry('directory')),
        iconButton(t('explorer.refresh'), REFRESH, 'explorer-refresh', () => void refreshAll()),
        iconButton(t('explorer.collapseAll'), COLLAPSE_ALL, 'explorer-collapse-all', () => collapseAll()),
    ]);
    // #525: "Files touched by this chat" hides every other row.
    const chatFilter = iconButton(t('explorer.chatFilter'), FILTER, 'explorer-chat-filter', () => setChatFilter(!chatFilterOn));
    chatFilter.setAttribute('aria-pressed', 'false');
    actions.prepend(chatFilter);
    const filterNote = el('p', { className: 'muted side-note small explorer-filter-note', attrs: { hidden: '', 'data-testid': 'explorer-filter-note' } });
    actions.hidden = true;
    const header = el('div', { className: 'side-bar-header' }, [title, actions]);
    const body = el('div', { className: 'explorer-body' });
    container.replaceChildren(header, body);

    const nodes = new Map<HTMLElement, TreeNode>();
    let tree: HTMLUListElement | null = null;
    /** Counts the calls to `show`: a folder that is listed after the next one was opened is not drawn. */
    let shows = 0;
    /** Per group, the listing asked for last and the last one drawn: an older answer does not replace a newer one. */
    const listings = new WeakMap<HTMLUListElement, { asked: number; drawn: number }>();
    /** #285: what Cut or Copy named, until it is pasted (cut) or replaced. */
    let clipboard: { readonly path: string; readonly mode: 'cut' | 'copy' } | null = null;

    body.addEventListener('contextmenu', (event) => {
        if (!tree || !callbacks.onContextMenu || (event.target as HTMLElement).tagName === 'INPUT') {
            return;
        }
        const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
        const node = row ? nodes.get(row) : undefined;
        event.preventDefault();
        if (node) {
            focusRow(node.row);
            // The context-menu key fires on the focused row without a pointer position.
            const at = event.clientX === 0 && event.clientY === 0 ? node.row.getBoundingClientRect() : null;
            callbacks.onContextMenu(node.entry.path, node.entry.kind, at ? at.left + 16 : event.clientX, at ? at.bottom : event.clientY);
        } else {
            callbacks.onContextMenu('', 'directory', event.clientX, event.clientY);
        }
    });

    const openButton = (): HTMLButtonElement => {
        const button = el('button', { className: 'primary-button', text: t('explorer.openFolder'), attrs: { type: 'button', 'data-testid': 'open-folder' } });
        button.addEventListener('click', openFolder);
        return button;
    };

    async function openFolder(): Promise<void> {
        if (!await callbacks.confirmOpenFolder()) {
            return;
        }
        api.openFolder().then((info) => {
            if (info) {
                callbacks.onOpened?.(info);
                void show(info);
            }
        }, (error: unknown) => callbacks.onError(`Could not open the folder: ${String(error)}`));
    }

    async function loadChildren(parent: string, level: number, listed?: Promise<readonly DirEntry[]>): Promise<HTMLUListElement> {
        const group = el('ul', { attrs: { role: parent === '' ? 'tree' : 'group' } });
        await fillGroup(group, parent, level, listed);
        return group;
    }

    /**
     * Lists `parent` into `group`. Rows already there for the same path and
     * kind are kept as they are (with their expanded subtree and focus); rows
     * for entries that disappeared are dropped with their descendants.
     */
    async function fillGroup(group: HTMLUListElement, parent: string, level: number, listed?: Promise<readonly DirEntry[]>): Promise<void> {
        const turns = listings.get(group) ?? { asked: 0, drawn: 0 };
        listings.set(group, turns);
        const turn = ++turns.asked;
        let entries: readonly DirEntry[];
        try {
            // #499: a listing asked for ahead (the folder's root at start-up), or asked again if it failed.
            entries = await (listed ? listed.catch(() => api.listDirectory(parent)) : api.listDirectory(parent));
        } catch (error) {
            callbacks.onError(`Could not list ${parent || 'the folder'}: ${String(error)}`);
            return;
        }
        if (turn < turns.drawn) {
            return;
        }
        turns.drawn = turn;
        const existing = new Map<string, TreeNode>();
        for (const row of group.querySelectorAll<HTMLElement>(':scope > li > [role="treeitem"]')) {
            const node = nodes.get(row);
            if (node) { existing.set(`${node.entry.kind}:${node.entry.path}`, node); }
        }
        const items = entries.map((entry) => {
            const key = `${entry.kind}:${entry.path}`;
            const kept = existing.get(key);
            if (kept) {
                existing.delete(key);
                kept.row.classList.toggle('is-ignored', entry.ignored);
                return kept.item;
            }
            return renderItem(entry, level);
        });
        for (const gone of existing.values()) {
            forget(gone.item);
        }
        // The box of a new entry's name has no row of its own: it stays.
        syncChildren(group, items, (child) => child instanceof HTMLLIElement && child.querySelector(':scope > [role="treeitem"]') === null);
    }

    // #175: rows follow the last Git status; a row rendered later picks its state up in renderItem.
    // #525: and the active chat's footprint (an "A" for an edit, a dot for a read).
    let gitDecorations: ReadonlyMap<string, ExplorerGitDecoration> = new Map();
    let footprint: ChatFootprint | null = null;
    let chatFilterOn = false;
    function decorate(row: HTMLElement, path: string): void {
        const decoration = gitDecorations.get(path);
        const state = decoration?.state ?? '';
        const agent = footprintMark(footprint, path) ?? '';
        const signature = `${state}|${decoration?.letter ?? ''}|${agent}`;
        if ((row.dataset['decor'] ?? '||') === signature) {
            return;
        }
        row.dataset['decor'] = signature;
        if (state) {
            row.dataset['git'] = state;
        } else {
            delete row.dataset['git'];
        }
        if (agent) {
            row.dataset['agent'] = agent;
        } else {
            delete row.dataset['agent'];
        }
        row.querySelector('.tree-git-letter')?.remove();
        row.querySelector('.tree-agent-mark')?.remove();
        const agentLabel = agent === 'edited' ? t('explorer.agentEdited') : agent === 'read' ? t('explorer.agentRead') : '';
        if (agent) {
            row.append(el('span', { className: 'tree-agent-mark', text: agent === 'edited' ? 'A' : '\u2022', attrs: { 'aria-hidden': 'true' } }));
        }
        if (decoration?.letter) {
            row.append(el('span', { className: 'tree-git-letter', text: decoration.letter, attrs: { 'aria-hidden': 'true' } }));
        }
        const base = row.dataset['path'] ?? path;
        row.title = `${base}${state ? ` (${state})` : ''}${agentLabel ? ` - ${agentLabel}` : ''}`;
        // The marks are hidden from screen readers: the row says it in its name.
        const label = row.querySelector('.tree-label')?.textContent ?? '';
        if (agentLabel) {
            row.setAttribute('aria-label', `${label}, ${agentLabel}`);
        } else {
            row.removeAttribute('aria-label');
        }
    }
    function setGitDecorations(decorations: ReadonlyMap<string, ExplorerGitDecoration>): void {
        gitDecorations = decorations;
        for (const node of nodes.values()) {
            decorate(node.row, node.entry.path);
        }
    }
    /** Folders the filter already opened for this chat: one the person closes again stays closed. */
    const revealed = new Set<string>();
    function setChatFootprint(next: ChatFootprint | null): void {
        if (next?.sessionId !== footprint?.sessionId) {
            revealed.clear();
        }
        footprint = next;
        for (const node of nodes.values()) {
            decorate(node.row, node.entry.path);
        }
        applyChatFilter();
    }
    function setChatFilter(on: boolean): void {
        chatFilterOn = on;
        revealed.clear();
        applyChatFilter();
    }
    /** Hides the rows the chat did not touch (with the filter on) and opens the folders down to the touched files. */
    function applyChatFilter(): void {
        chatFilter.setAttribute('aria-pressed', String(chatFilterOn));
        const label = footprint ? t('explorer.chatFilterOf', { name: footprint.chatTitle }) : t('explorer.chatFilter');
        chatFilter.title = label;
        chatFilter.setAttribute('aria-label', label);
        for (const node of nodes.values()) {
            node.item.hidden = chatFilterOn && !footprintKeeps(footprint, node.entry.path, node.entry.kind);
        }
        filterNote.hidden = !chatFilterOn || (footprint !== null && footprint.files.size > 0);
        filterNote.textContent = footprint ? t('explorer.chatFilterEmpty') : t('explorer.chatFilterNoChat');
        if (chatFilterOn) {
            void revealFootprint();
        }
    }
    async function revealFootprint(): Promise<void> {
        for (const folder of foldersToReveal(footprint)) {
            const node = nodeAt(folder);
            if (!node || revealed.has(folder)) {
                continue;
            }
            revealed.add(folder);
            if (!node.expanded) {
                await toggle(node, true);
            }
        }
    }

    function forget(item: HTMLElement): void {
        for (const row of item.querySelectorAll<HTMLElement>('[role="treeitem"]')) {
            nodes.delete(row);
        }
    }

    function nodeAt(path: string): TreeNode | undefined {
        for (const node of nodes.values()) {
            if (node.entry.path === path) { return node; }
        }
        return undefined;
    }

    function renderItem(entry: DirEntry, level: number): HTMLLIElement {
        const isDir = entry.kind === 'directory';
        const row = el('div', {
            className: `tree-row${entry.ignored ? ' is-ignored' : ''}`,
            attrs: {
                role: 'treeitem',
                tabindex: '-1',
                'aria-level': String(level),
                'aria-selected': 'false',
                'data-path': entry.path,
                title: entry.path,
                ...(isDir ? { 'aria-expanded': 'false' } : {}),
            },
        }, [
            isDir ? icon(CHEVRON, 'tree-chevron') : el('span', { className: 'tree-chevron-space' }),
            fileIcon(entry.name, entry.kind),
            el('span', { className: 'tree-label', text: entry.name }),
        ]);
        row.style.paddingLeft = `${4 + (level - 1) * 12}px`;
        const item = el('li', { attrs: { role: 'none' } }, [row]);
        nodes.set(row, { entry, row, item, group: null, loading: null, expanded: false });
        decorate(row, entry.path);
        item.hidden = chatFilterOn && !footprintKeeps(footprint, entry.path, entry.kind);
        row.classList.toggle('is-cut', clipboard?.mode === 'cut' && clipboard.path === entry.path);
        return item;
    }

    async function toggle(node: TreeNode, expand = !node.expanded): Promise<void> {
        if (node.entry.kind !== 'directory' || node.expanded === expand) {
            return;
        }
        node.expanded = expand;
        node.row.setAttribute('aria-expanded', String(expand));
        node.row.querySelector(':scope > .file-icon')?.replaceWith(fileIcon(node.entry.name, 'directory', expand));
        if (expand && !node.group) {
            // Closed and opened again while it is read: the same reading serves both.
            node.loading ??= loadChildren(node.entry.path, Number(node.row.getAttribute('aria-level')) + 1);
            const group = await node.loading;
            node.loading = null;
            if (!node.group) {
                node.group = group;
                node.item.append(group);
            }
        }
        if (node.group) {
            node.group.hidden = !node.expanded;
        }
        callbacks.onExpandedChange?.();
    }

    function activate(node: TreeNode, preview = false): void {
        focusRow(node.row);
        if (node.entry.kind === 'directory') {
            void toggle(node);
        } else {
            callbacks.onOpenFile(node.entry.path, preview);
        }
    }

    async function reveal(path: string): Promise<boolean> {
        const parts = path.split('/');
        for (let depth = 1; depth < parts.length; depth++) {
            const folder = nodeAt(parts.slice(0, depth).join('/'));
            if (!folder || folder.entry.kind !== 'directory') {
                return false;
            }
            if (!folder.expanded) {
                await toggle(folder, true);
            }
        }
        const node = nodeAt(path);
        if (!node) {
            return false;
        }
        focusRow(node.row);
        node.row.scrollIntoView({ block: 'nearest' });
        return true;
    }

    function focusRow(row: HTMLElement): void {
        for (const other of nodes.values()) {
            other.row.setAttribute('tabindex', '-1');
            other.row.setAttribute('aria-selected', 'false');
        }
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-selected', 'true');
        row.focus();
    }

    function visibleRows(): HTMLElement[] {
        return tree ? [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter((row) => !row.closest('[hidden]')) : [];
    }

    function onKeyDown(event: KeyboardEvent): void {
        if ((event.target as HTMLElement).tagName === 'INPUT') {
            return; // the inline name box handles its own keys
        }
        const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
        const node = row ? nodes.get(row) : undefined;
        if (!row || !node) {
            return;
        }
        // #525: the arrows, Home and End follow the shared tree model.
        const rows = visibleRows();
        const action = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
            ? null
            : treeKeyAction(event.key, rows.map(treeKeyRow), rows.indexOf(row));
        if (action) {
            event.preventDefault();
            const subject = rows[action.index];
            const subjectNode = subject ? nodes.get(subject) : undefined;
            if (action.kind === 'focus' && subject) {
                focusRow(subject);
                subject.scrollIntoView({ block: 'nearest' });
            } else if (subjectNode) {
                void toggle(subjectNode, action.kind === 'expand');
            }
            return;
        }
        switch (event.key) {
            case 'Enter':
            case ' ':
                activate(node);
                break;
            case 'F2':
                void renameEntry(node);
                break;
            case 'Delete':
                void trashEntry(node);
                break;
            case 'Backspace':
                if (!event.metaKey) { return; } // Cmd+Backspace: the macOS delete shortcut
                void trashEntry(node);
                break;
            default: {
                // #285: Ctrl+C / X / V (Cmd on macOS) while the tree has the focus.
                const key = event.key.toLowerCase();
                if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !['c', 'x', 'v'].includes(key)) {
                    return;
                }
                if (key === 'v') {
                    void paste(node.entry.path);
                } else {
                    setClipboard(node.entry.path, key === 'x' ? 'cut' : 'copy');
                }
                break;
            }
        }
        event.preventDefault();
    }

    async function show(workspace: WorkspaceInfo | null, rootListing?: Promise<readonly DirEntry[]>): Promise<void> {
        const turn = ++shows;
        nodes.clear();
        tree = null;
        clipboard = null;
        actions.hidden = !workspace;
        if (!workspace) {
            title.textContent = t('view.explorer');
            // #720: the shared empty state, Open Folder as its action, the recent folders under it.
            const open = openButton();
            open.className = 'ui-button is-primary';
            body.replaceChildren(el('div', { className: 'ui-empty explorer-empty', attrs: { 'data-testid': 'explorer-empty' } }, [
                el('span', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(FOLDER)]),
                el('p', { className: 'ui-empty-text', text: t('explorer.noFolder') }),
                el('div', { className: 'ui-empty-actions' }, [open]),
            ]));
            void showRecent();
            return;
        }
        title.textContent = workspace.name;
        title.title = workspace.root;
        const root = await loadChildren('', 1, rootListing);
        if (turn !== shows) {
            forget(root);
            return;
        }
        root.className = 'tree';
        root.setAttribute('aria-label', t('explorer.filesOf', { name: workspace.name }));
        root.setAttribute('data-testid', 'explorer-tree');
        root.addEventListener('click', (event) => {
            if ((event.target as HTMLElement).tagName === 'INPUT') {
                return;
            }
            const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
            const node = row ? nodes.get(row) : undefined;
            if (node) { activate(node, true); }
        });
        root.addEventListener('dblclick', (event) => {
            const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
            const node = row ? nodes.get(row) : undefined;
            if (node && node.entry.kind === 'file') { callbacks.onOpenFile(node.entry.path, false); }
        });
        root.addEventListener('keydown', onKeyDown);
        tree = root;
        body.replaceChildren(filterNote, root);
        revealed.clear();
        applyChatFilter();
        const first = root.querySelector<HTMLElement>('[role="treeitem"]');
        first?.setAttribute('tabindex', '0');
        if (!first) {
            body.append(el('p', { className: 'muted side-note small', text: t('explorer.emptyFolder') }));
        }
        callbacks.onExpandedChange?.();
    }

    /** Recent folders under the Open Folder button, while nothing is open. */
    async function showRecent(): Promise<void> {
        let folders: readonly string[];
        try {
            folders = await api.recentFolders();
        } catch {
            return;
        }
        if (tree || folders.length === 0) {
            return;
        }
        const list = el('ul', { className: 'recent-list', attrs: { 'aria-label': t('explorer.recentFolders'), 'data-testid': 'recent-folders' } });
        for (const folder of folders) {
            const name = baseName(folder);
            const button = el('button', { className: 'recent-item', attrs: { type: 'button', title: folder } }, [
                el('span', { className: 'recent-name', text: name }),
                el('span', { className: 'recent-path muted small', text: folder }),
            ]);
            button.addEventListener('click', () => {
                if (callbacks.confirmOpenRecent && !callbacks.confirmOpenRecent()) {
                    return;
                }
                api.openRecent(folder).then((info) => {
                    callbacks.onOpened?.(info);
                    void show(info);
                }, (error: unknown) => {
                    callbacks.onError(String(error));
                    void show(null);
                });
            });
            list.append(el('li', {}, [button]));
        }
        body.append(el('h3', { className: 'side-bar-subtitle', text: t('explorer.recent') }), list);
    }

    function selectedNode(): TreeNode | undefined {
        const row = tree?.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]');
        return row ? nodes.get(row) : undefined;
    }

    /**
     * An inline name box. Enter resolves with the trimmed name, Escape or
     * leaving the box resolves with null. `select` picks the part to replace.
     */
    function askName(host: HTMLElement, initial: string, label: string, select: [number, number] = [0, initial.length]): Promise<string | null> {
        const input = el('input', { className: 'tree-input', attrs: { type: 'text', 'aria-label': label, spellcheck: 'false', 'data-testid': 'explorer-name-input' } });
        input.value = initial;
        host.append(input);
        input.focus();
        input.setSelectionRange(...select);
        return new Promise((resolve) => {
            let done = false;
            const finish = (value: string | null): void => {
                if (done) { return; }
                done = true;
                input.remove();
                resolve(value?.trim() ? value.trim() : null);
            };
            input.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') { event.preventDefault(); finish(input.value); }
                if (event.key === 'Escape') { event.preventDefault(); finish(null); }
                event.stopPropagation();
            });
            input.addEventListener('blur', () => finish(null));
        });
    }

    async function createEntry(kind: DirEntry['kind']): Promise<void> {
        if (!tree) {
            return;
        }
        const selected = selectedNode();
        let parent = '';
        let group: HTMLUListElement = tree;
        let level = 1;
        const folderNode = selected?.entry.kind === 'directory' ? selected : selected ? nodeAt(parentOf(selected.entry.path)) : undefined;
        if (folderNode) {
            await toggle(folderNode, true);
            if (folderNode.group) {
                parent = folderNode.entry.path;
                group = folderNode.group;
                level = Number(folderNode.row.getAttribute('aria-level')) + 1;
            }
        }
        const row = el('div', { className: 'tree-row is-editing' }, [el('span', { className: 'tree-chevron-space' }), fileIcon('', kind)]);
        row.style.paddingLeft = `${4 + (level - 1) * 12}px`;
        const placeholder = el('li', { attrs: { role: 'none' } }, [row]);
        group.prepend(placeholder);
        const name = await askName(row, '', kind === 'directory' ? t('explorer.newFolderName') : t('explorer.newFileName'));
        placeholder.remove();
        if (!name) {
            return;
        }
        try {
            const created = await api.createEntry(parent, name, kind);
            await refresh([parent]);
            const node = nodeAt(created);
            if (node) { focusRow(node.row); }
            callbacks.onCreated?.(created, kind);
        } catch (error) {
            callbacks.onError(`Could not create ${name}: ${errorText(error)}`);
        }
    }

    async function renameEntry(node: TreeNode): Promise<void> {
        const label = node.row.querySelector<HTMLElement>('.tree-label');
        const old = node.entry.name;
        const dot = node.entry.kind === 'file' ? old.lastIndexOf('.') : -1;
        if (label) { label.hidden = true; }
        node.row.classList.add('is-editing');
        const name = await askName(node.row, old, `Rename ${old}`, [0, dot > 0 ? dot : old.length]);
        node.row.classList.remove('is-editing');
        if (label) { label.hidden = false; }
        if (!name || name === old) {
            node.row.focus();
            return;
        }
        try {
            const renamed = await api.rename(node.entry.path, name);
            await refresh([parentOf(node.entry.path)]);
            const moved = nodeAt(renamed);
            if (moved) { focusRow(moved.row); }
            followClipboard(node.entry.path, renamed);
            callbacks.onRenamed?.(node.entry.path, renamed);
        } catch (error) {
            callbacks.onError(`Could not rename ${old}: ${errorText(error)}`);
            node.row.focus();
        }
    }

    async function trashEntry(node: TreeNode): Promise<void> {
        const what = node.entry.kind === 'directory' ? `the folder ${node.entry.name} and everything in it` : node.entry.name;
        if (!await askConfirm(`Move ${what} to the trash?`)) {
            node.row.focus();
            return;
        }
        const rows = visibleRows();
        const next = rows[rows.indexOf(node.row) + 1] ?? rows[rows.indexOf(node.row) - 1];
        const nextPath = next ? nodes.get(next)?.entry.path : undefined;
        try {
            await api.trash(node.entry.path);
            await refresh([parentOf(node.entry.path)]);
            const neighbour = nextPath ? nodeAt(nextPath) : undefined;
            if (neighbour) { focusRow(neighbour.row); }
            followClipboard(node.entry.path, null);
            callbacks.onTrashed?.(node.entry.path);
        } catch (error) {
            callbacks.onError(`Could not move ${node.entry.name} to the trash: ${errorText(error)}`);
        }
    }

    /** #285: Cut or Copy names `path`; only a cut entry is dimmed. */
    function setClipboard(path: string, mode: 'cut' | 'copy'): void {
        clipboard = { path, mode };
        markCut();
    }

    function markCut(): void {
        for (const node of nodes.values()) {
            node.row.classList.toggle('is-cut', clipboard?.mode === 'cut' && clipboard.path === node.entry.path);
        }
    }

    /** The clipboard follows its entry when it (or a folder above it) is renamed or moved, and is dropped when it is trashed. */
    function followClipboard(from: string, to: string | null): void {
        if (!clipboard || (clipboard.path !== from && !clipboard.path.startsWith(`${from}/`))) {
            return;
        }
        clipboard = to === null ? null : { path: to + clipboard.path.slice(from.length), mode: clipboard.mode };
        markCut();
    }

    /** The folder a paste on `path` lands in: the folder itself, or a file's folder. */
    function folderOf(path: string): string {
        if (path === '') {
            return '';
        }
        return nodeAt(path)?.entry.kind === 'directory' ? path : parentOf(path);
    }

    async function paste(path: string): Promise<void> {
        if (!clipboard) {
            return;
        }
        const { path: from, mode } = clipboard;
        const folder = folderOf(path);
        const name = from.split('/').pop() ?? from;
        try {
            const pasted = mode === 'cut' ? await api.moveEntry(from, folder) : await api.copyEntry(from, folder);
            if (mode === 'cut') {
                clipboard = null;
                markCut();
            }
            await refresh(mode === 'cut' ? [parentOf(from), folder] : [folder]);
            await reveal(pasted);
            if (mode === 'cut' && pasted !== from) {
                // Open editors follow, as they do a rename.
                callbacks.onRenamed?.(from, pasted);
            }
        } catch (error) {
            callbacks.onError(`Could not ${mode === 'cut' ? 'move' : 'copy'} ${name}: ${errorText(error)}`);
        }
    }

    async function duplicate(path: string): Promise<void> {
        const name = path.split('/').pop() ?? path;
        try {
            const copied = await api.copyEntry(path, parentOf(path));
            await refresh([parentOf(path)]);
            await reveal(copied);
        } catch (error) {
            callbacks.onError(`Could not duplicate ${name}: ${errorText(error)}`);
        }
    }

    function collapseAll(): void {
        const selected = selectedNode();
        let changed = false;
        for (const node of nodes.values()) {
            if (!node.expanded) {
                continue;
            }
            node.expanded = false;
            node.row.setAttribute('aria-expanded', 'false');
            node.row.querySelector(':scope > .file-icon')?.replaceWith(fileIcon(node.entry.name, 'directory', false));
            if (node.group) { node.group.hidden = true; }
            changed = true;
        }
        // The selection moves to its top-level entry, the one row of its branch still shown.
        const top = selected ? nodeAt(selected.entry.path.split('/')[0] ?? '') : undefined;
        if (top && top !== selected) {
            focusRow(top.row);
        }
        if (changed) {
            callbacks.onExpandedChange?.();
        }
    }

    async function refreshAll(): Promise<void> {
        if (!tree) {
            return;
        }
        await refresh(['', ...[...nodes.values()].filter((node) => node.group).map((node) => node.entry.path)]);
    }

    /** Runs `action` on the row of `path`, when the tree shows it. */
    function onNode(path: string, action: (node: TreeNode) => Promise<void>): void {
        const node = nodeAt(path);
        if (node) { void action(node); }
    }

    function expandedFolders(): string[] {
        if (!tree) {
            return [];
        }
        return ['', ...[...nodes.values()].filter((node) => node.expanded && !node.row.closest('[hidden]')).map((node) => node.entry.path)];
    }

    async function refresh(paths: readonly string[]): Promise<void> {
        if (!tree) {
            return;
        }
        // A rebuilt row loses the keyboard focus; give it back to the same entry (the watcher refreshes after a paste).
        const focused = tree.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset['path'] ?? null : null;
        for (const path of new Set(paths)) {
            if (path === '') {
                await fillGroup(tree, '', 1);
                continue;
            }
            const node = nodeAt(path);
            if (node?.group && node.entry.kind === 'directory') {
                await fillGroup(node.group, path, Number(node.row.getAttribute('aria-level')) + 1);
            }
        }
        if (!tree.querySelector('[role="treeitem"][tabindex="0"]')) {
            tree.querySelector<HTMLElement>('[role="treeitem"]')?.setAttribute('tabindex', '0');
        }
        const row = focused === null ? undefined : nodeAt(focused)?.row;
        if (row && !row.contains(document.activeElement) && (document.activeElement === document.body || document.activeElement === null)) {
            focusRow(row);
        }
    }

    return {
        show, openFolder, expandedFolders, refresh, newFile: () => createEntry('file'), newFolder: () => createEntry('directory'), reveal, setGitDecorations, setChatFootprint,
        toggleChatFilter: () => setChatFilter(!chatFilterOn),
        rename: (path) => onNode(path, renameEntry),
        trash: (path) => onNode(path, trashEntry),
        cut: (path) => setClipboard(path, 'cut'),
        copy: (path) => setClipboard(path, 'copy'),
        paste,
        duplicate,
        canPaste: () => clipboard !== null,
        collapseAll,
        refreshAll,
    };
}
