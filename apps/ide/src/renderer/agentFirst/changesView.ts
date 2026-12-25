import type { ReviewHunk } from '@codexr/core/agent-review/hunkReview';
import type { BranchFileDelta, BranchFileStatus, BranchMetricsReport } from '@codexr/core/metrics/branchMetricsDelta';
import type { AgentSessionsApi, ChangedFileView, ChatChanges, CompareBasesView } from '../../shared/agentSession.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { formatKeybinding } from '../commands/keybindings.ts';
import { el, fileIcon } from '../dom.ts';
import type { ChangesDiff, CommentZone, CommentZoneHandlers } from './changesDiff.ts';
import { changesSummary, nextSelection, statusLetter } from './changesModel.ts';
import { compareBaseText, compareOptions, compareRequestOf, compareSummary, metricChips, notMeasuredText, TURN_VALUE, unmeasuredText } from './changesCompareModel.ts';
import { createReviewGuidelinesView } from './reviewGuidelinesView.ts';
import type { GuidelineDirEntry } from './reviewGuidelinesModel.ts';
import { createReviewComments, hunkCommentLine, hunkLabel, isSaveKey, isStaleHunkError, reviewableHunks, type DiffSides } from './changesReview.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * The Changes tab of a chat (AF5, #270): every file the chat changed that
 * still awaits review, with its status and line counts, a Monaco diff of the
 * selected one (its review base on the left, the disk on the right), and Keep
 * or Undo per file or for all. It refreshes when the chat reports a new
 * pending count, and when it is shown again.
 *
 * #521 (O19): a modified text file is also reviewed hunk by hunk (Keep or
 * Undo per part, in a list above the diff), and any line of the disk side can
 * carry a comment for the agent (the gutter glyph, the context menu or a
 * hunk's Comment button). "Send comments" drafts them, as one follow-up
 * prompt, in the chat's composer: the person reads it and presses Send.
 *
 * #946 (M6): "Compare against" switches the list from the chat's changes to
 * every file changed in the chat's folder since the last commit or the merge
 * base with a branch, read only, each source file with its change in
 * complexity, lines of code and functions (the shared core measures both
 * versions), and a total row. Files the analyser does not read keep their diff.
 */

export interface ChangesViewDeps {
    readonly api: AgentSessionsApi;
    openFile(path: string): void;
    onStatus(message: string): void;
    /** #521: puts text in this chat's composer without sending it; false when the chat could not be opened. */
    draft?(text: string): Promise<boolean>;
    /** #590: one folder of the project (`workspace.listDirectory`), to find the REVIEW.md files that apply. */
    listDirectory?(path: string): Promise<readonly GuidelineDirEntry[]>;
}

export interface ChangesView {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
    dispose(): void;
}

const CONFIRM_MS = 4000;
const STATUS_KEYS = { added: 'changes.status.added', modified: 'changes.status.modified', deleted: 'changes.status.deleted', renamed: 'changes.status.renamed' } as const satisfies Record<BranchFileStatus, MessageKey>;
const COMPARE_LETTERS: Readonly<Record<BranchFileStatus, string>> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };
const PLATFORM = navigator.userAgent.includes('Macintosh') ? 'darwin' : navigator.userAgent.includes('Windows') ? 'win32' : 'linux';

export function createChangesView(sessionId: string, deps: ChangesViewDeps): ChangesView {
    let files: readonly ChangedFileView[] = [];
    let selected: string | null = null;
    let busy = false;
    let disposed = false;
    let diff: ChangesDiff | null = null;
    let diffLoading: Promise<ChangesDiff> | null = null;
    let showToken = 0;
    // #521: the hunks and both sides of the file on screen, the comments of this tab, the box being typed in.
    let hunks: readonly ReviewHunk[] = [];
    let sides: DiffSides | null = null;
    let sidesPath: string | null = null;
    const comments = createReviewComments();
    /** `text`: what is typed and not saved yet; the box is drawn again whenever the tab is shown or a turn ends. */
    let editing: { readonly path: string; readonly line: number; readonly text?: string } | null = null;
    // #946: what the list compares against (TURN_VALUE: the chat's own changes), its last report and the branches.
    let compareValue = TURN_VALUE;
    let report: BranchMetricsReport | null = null;
    let bases: CompareBasesView | null = null;
    let basesLoading: Promise<void> | null = null;
    let compareToken = 0;

    const picker = el('select', { className: 'ui-input af-compare-select', attrs: { 'data-testid': 'af-changes-compare', 'aria-label': t('changes.compare.label'), title: t('changes.compare.title') } });
    const comparePicker = el('label', { className: 'af-compare' }, [el('span', { className: 'af-compare-label', text: t('changes.compare.label') }), picker]);
    const summary = el('span', { className: 'af-changes-summary muted', attrs: { 'data-testid': 'af-changes-summary' } });
    const keepAll = el('button', { className: 'secondary-button', text: t('changes.keepAll'), attrs: { type: 'button', 'data-testid': 'af-changes-keep-all', title: t('changes.keepAllTitle') } });
    const undoAll = el('button', { className: 'secondary-button is-danger', text: t('changes.undoAll'), attrs: { type: 'button', 'data-testid': 'af-changes-undo-all', title: t('changes.undoAllTitle') } });
    const sendComments = el('button', { className: 'secondary-button', attrs: { type: 'button', hidden: '', 'data-testid': 'af-changes-send-comments', title: t('changes.comments.sendTitle') } });
    const hunkList = el('ol', { className: 'af-hunk-list', attrs: { hidden: '', 'aria-label': t('changes.hunks.label'), 'data-testid': 'af-changes-hunks' } });
    const notice = el('p', { className: 'af-changes-notice muted', attrs: { hidden: '', role: 'status' } });
    const list = el('ul', { className: 'af-changes-list', attrs: { 'aria-label': t('changes.list'), 'data-testid': 'af-changes-list' } });
    const diffTitle = el('span', { className: 'af-changes-diff-title' });
    const openButton = el('button', { className: 'af-link-button', text: t('changes.openFile'), attrs: { type: 'button', hidden: '' } });
    const diffNote = el('p', { className: 'af-changes-diff-note muted', attrs: { hidden: '' } });
    const diffHost = el('div', { className: 'af-changes-diff-host', attrs: { 'data-testid': 'af-changes-diff' } });
    // #590: the project's REVIEW.md files that apply to these changes.
    const listDirectory = deps.listDirectory;
    const guidelines = listDirectory ? createReviewGuidelinesView({ listDirectory, openFile: (path) => deps.openFile(path) }) : null;
    const element = el('section', { className: 'af-changes', attrs: { 'data-testid': 'af-changes', 'data-session': sessionId } }, [
        el('header', { className: 'af-changes-header' }, [
            el('div', { className: 'af-chat-heading' }, [el('h2', { className: 'af-chat-title', text: t('chat.changes') }), summary]),
            el('span', { className: 'af-spacer' }),
            comparePicker,
            sendComments,
            keepAll,
            undoAll,
        ]),
        notice,
        ...(guidelines ? [guidelines.element] : []),
        el('div', { className: 'af-changes-body' }, [
            list,
            el('div', { className: 'af-changes-diff' }, [el('div', { className: 'af-changes-diff-head' }, [diffTitle, el('span', { className: 'af-spacer' }), openButton]), diffNote, hunkList, diffHost]),
        ]),
    ]);

    openButton.addEventListener('click', () => {
        if (selected) {
            deps.openFile(selected);
        }
    });
    sendComments.addEventListener('click', () => void draftComments());
    renderPicker();
    void loadBases();
    picker.addEventListener('focus', () => void loadBases());
    picker.addEventListener('pointerdown', () => void loadBases());
    picker.addEventListener('change', () => {
        compareValue = picker.value;
        // A comparison still running is dropped, and with it its hold on the buttons.
        compareToken += 1;
        busy = false;
        report = null;
        selected = null;
        void refresh();
    });
    keepAll.addEventListener('click', () => void act(() => deps.api.keepChanges(sessionId, 'all'), t('changes.keptAll')));
    let undoArmed: ReturnType<typeof setTimeout> | null = null;
    undoAll.addEventListener('click', () => {
        if (!undoArmed) {
            undoAll.textContent = files.length === 1 ? t('changes.undoConfirmOne') : t('changes.undoConfirmMany', { count: files.length });
            undoArmed = setTimeout(disarmUndo, CONFIRM_MS);
            return;
        }
        disarmUndo();
        void act(() => deps.api.undoChanges(sessionId, 'all'), t('changes.undoneAll'));
    });
    function disarmUndo(): void {
        if (undoArmed) {
            clearTimeout(undoArmed);
        }
        undoArmed = null;
        undoAll.textContent = t('changes.undoAll');
    }

    async function act(run: () => Promise<ChatChanges>, done: string): Promise<void> {
        if (busy) {
            return;
        }
        busy = true;
        renderButtons();
        try {
            apply(await run());
            deps.onStatus(done);
        } catch (error) {
            deps.onStatus(errorText(error));
        } finally {
            busy = false;
            renderButtons();
            keepFocus();
        }
    }

    /** #540: the row or button that had the focus was redrawn (or went disabled): the focus stays in the tab. */
    function keepFocus(): void {
        if (disposed || (document.activeElement !== document.body && document.activeElement !== null)) {
            return;
        }
        const row = list.querySelector<HTMLElement>('.af-changes-row.is-selected') ?? list.querySelector<HTMLElement>('.af-changes-row');
        (row ?? (keepAll.disabled ? null : keepAll))?.focus();
    }
    /** #540: the hunk list position to focus once it is drawn again after Keep or Undo on a hunk. */
    let refocusHunk: number | null = null;

    function renderButtons(): void {
        renderSendComments();
        const comparing = compareValue !== TURN_VALUE;
        keepAll.hidden = comparing;
        undoAll.hidden = comparing;
        keepAll.disabled = busy || files.length === 0;
        undoAll.disabled = busy || files.length === 0;
        for (const button of [...list.querySelectorAll('button'), ...hunkList.querySelectorAll('button')]) {
            button.disabled = busy;
        }
    }

    function apply(changes: ChatChanges): void {
        if (disposed || compareValue !== TURN_VALUE) {
            return;
        }
        const previousIndex = selected === null ? 0 : Math.max(0, files.findIndex((file) => file.path === selected));
        files = changes.files;
        summary.textContent = changesSummary(files);
        notice.hidden = changes.disabledReason === null && files.length > 0;
        notice.textContent = changes.disabledReason !== null
            ? t('changes.disabled', { reason: changes.disabledReason })
            : t('changes.nothing');
        const next = nextSelection(files, selected, previousIndex);
        void guidelines?.update(files.map((file) => file.path));
        renderList(next);
        renderButtons();
        if (next !== selected || next === null) {
            select(next);
        } else {
            void showDiff(next);
        }
    }

    function renderList(active: string | null): void {
        list.replaceChildren(...files.map((file) => {
            const slash = file.path.lastIndexOf('/');
            const name = file.path.slice(slash + 1);
            const folder = slash >= 0 ? file.path.slice(0, slash) : '';
            const keep = el('button', { className: 'af-link-button', text: t('changes.hunk.keep'), attrs: { type: 'button', title: t('changes.file.keepTitle', { path: file.path }), 'data-action': 'keep' } });
            const undo = el('button', { className: 'af-link-button is-danger', text: t('changes.hunk.undo'), attrs: { type: 'button', title: t('changes.file.undoTitle', { path: file.path }), 'data-action': 'undo' } });
            keep.addEventListener('click', (event) => {
                event.stopPropagation();
                void act(() => deps.api.keepChanges(sessionId, [file.path]), t('changes.file.kept', { path: file.path }));
            });
            undo.addEventListener('click', (event) => {
                event.stopPropagation();
                void act(() => deps.api.undoChanges(sessionId, [file.path]), t('changes.file.undone', { path: file.path }));
            });
            const row = el('li', {
                className: `af-changes-row${file.path === active ? ' is-selected' : ''}`,
                attrs: { 'data-path': file.path, 'data-status': file.status, tabindex: '0', role: 'button', 'aria-label': `${file.path}, ${t(STATUS_KEYS[file.status])}` },
            }, [
                el('span', { className: 'af-changes-status', text: statusLetter(file.status), attrs: { 'data-status': file.status, title: t(STATUS_KEYS[file.status]) } }),
                fileIcon(name, 'file'),
                el('span', { className: 'af-changes-name', text: name, attrs: { title: file.path } }),
                el('span', { className: 'af-changes-folder muted', text: folder }),
                el('span', { className: 'af-diff-counts' }, file.binary ? [el('span', { className: 'muted', text: t('changes.binary') })] : [el('span', { className: 'is-add', text: `+${file.additions}` }), el('span', { className: 'is-remove', text: ` -${file.deletions}` })]),
                el('span', { className: 'af-changes-actions' }, [keep, undo]),
            ]);
            row.addEventListener('click', () => select(file.path));
            row.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select(file.path);
                }
            });
            return row;
        }));
    }

    function select(filePath: string | null): void {
        selected = filePath;
        for (const row of list.querySelectorAll<HTMLElement>('.af-changes-row')) {
            row.classList.toggle('is-selected', row.dataset['path'] === filePath);
        }
        void showDiff(filePath);
    }

    function loadDiff(): Promise<ChangesDiff> {
        diffLoading ??= import('./changesDiff.ts').then(({ createChangesDiff }) => {
            const created = createChangesDiff(diffHost, { onCommentRequest: openComment });
            if (disposed) {
                created.dispose();
            } else {
                diff = created;
            }
            return created;
        });
        return diffLoading;
    }

    async function showDiff(filePath: string | null): Promise<void> {
        if (report) {
            await showCompareDiff(filePath);
            return;
        }
        const token = ++showToken;
        const file = files.find((candidate) => candidate.path === filePath) ?? null;
        diffTitle.textContent = file ? file.path : '';
        openButton.hidden = !file || file.status === 'deleted';
        diffNote.hidden = true;
        if (!file || file.binary) {
            setHunks([], null, null);
        }
        if (!file) {
            diff?.clear();
            return;
        }
        if (file.binary) {
            diff?.clear();
            diffNote.hidden = false;
            diffNote.textContent = t('changes.binaryNote');
            return;
        }
        try {
            const [editor, shown] = await Promise.all([loadDiff(), deps.api.changeDiff(sessionId, file.path)]);
            if (token !== showToken || disposed) {
                return;
            }
            editor.show(file.path, shown.oldText ?? '', shown.newText ?? '');
            setHunks(reviewableHunks(file, shown) ?? [], shown, file.path);
            renderComments();
        } catch (error) {
            if (token === showToken) {
                diffNote.hidden = false;
                diffNote.textContent = t('changes.diffFailed', { error: errorText(error) });
            }
        }
    }

    // ---- Hunks (#521) ----------------------------------------------------------
    function setHunks(next: readonly ReviewHunk[], nextSides: DiffSides | null, path: string | null): void {
        hunks = next;
        sides = nextSides;
        sidesPath = path;
        hunkList.hidden = hunks.length === 0;
        hunkList.replaceChildren(...hunks.map((hunk, index) => {
            const jump = el('button', { className: 'af-hunk-label', text: hunkLabel(hunk), attrs: { type: 'button', title: t('changes.hunk.show') } });
            jump.addEventListener('click', () => diff?.reveal(hunkCommentLine(hunk)));
            const keep = el('button', { className: 'af-link-button', text: t('changes.hunk.keep'), attrs: { type: 'button', title: t('changes.hunk.keepTitle'), 'data-action': 'keep-hunk' } });
            const undo = el('button', { className: 'af-link-button is-danger', text: t('changes.hunk.undo'), attrs: { type: 'button', title: t('changes.hunk.undoTitle'), 'data-action': 'undo-hunk' } });
            const comment = el('button', { className: 'af-link-button', text: t('changes.hunk.comment'), attrs: { type: 'button', title: t('changes.hunk.commentTitle'), 'data-action': 'comment-hunk' } });
            keep.addEventListener('click', () => void actOnHunk('keep', hunk));
            undo.addEventListener('click', () => void actOnHunk('undo', hunk));
            comment.addEventListener('click', () => {
                diff?.reveal(hunkCommentLine(hunk));
                openComment(hunkCommentLine(hunk));
            });
            return el('li', { className: 'af-hunk', attrs: { 'data-hunk': hunk.id, 'data-index': String(index) } }, [jump, el('span', { className: 'af-spacer' }), comment, keep, undo]);
        }));
        renderButtons();
        if (refocusHunk !== null && (path !== null || nextSides === null)) {
            const labels = [...hunkList.querySelectorAll<HTMLElement>('.af-hunk-label')];
            const target = labels[Math.min(refocusHunk, labels.length - 1)];
            refocusHunk = null;
            if (target) {
                target.focus();
            } else {
                keepFocus();
            }
        }
    }

    async function actOnHunk(kind: 'keep' | 'undo', hunk: ReviewHunk): Promise<void> {
        const path = sidesPath;
        if (busy || !path) {
            return;
        }
        busy = true;
        refocusHunk = hunkList.contains(document.activeElement) ? Math.max(0, hunks.indexOf(hunk)) : null;
        let failedAt: number | null = null;
        renderButtons();
        try {
            apply(await (kind === 'keep' ? deps.api.keepHunks(sessionId, path, [hunk.id]) : deps.api.undoHunks(sessionId, path, [hunk.id])));
            deps.onStatus(t(kind === 'keep' ? 'changes.hunk.kept' : 'changes.hunk.undone', { path }));
        } catch (error) {
            const message = errorText(error);
            if (isStaleHunkError(message)) {
                deps.onStatus(t('changes.hunk.stale', { path }));
                void refresh();
            } else {
                deps.onStatus(message);
                // Nothing is redrawn: the focus goes back to the hunk's own label, once enabled again.
                failedAt = refocusHunk;
                refocusHunk = null;
            }
        } finally {
            busy = false;
            renderButtons();
            if (failedAt !== null) {
                hunkList.querySelectorAll<HTMLElement>('.af-hunk-label')[failedAt]?.focus();
            }
        }
    }

    // ---- Line comments (#521) ------------------------------------------------
    function openComment(line: number): void {
        if (!selected || !sides || sidesPath !== selected) {
            return;
        }
        editing = { path: selected, line };
        renderComments();
    }

    const zoneHandlers: CommentZoneHandlers = {
        typing(line, text) {
            if (sidesPath) {
                editing = { path: sidesPath, line, text };
            }
        },
        save(line, text) {
            if (sidesPath && sides) {
                comments.set(sidesPath, line, text.trim(), sides);
            }
            editing = null;
            renderComments();
            diff?.focusLine(line);
        },
        cancel(line) {
            editing = null;
            renderComments();
            diff?.focusLine(line);
        },
        edit(line) {
            openComment(line);
        },
        remove(line) {
            const existing = sidesPath ? comments.get(sidesPath, line) : null;
            if (existing) {
                comments.remove(existing.id);
            }
            renderComments();
            diff?.focusLine(line);
        },
        isSaveKey: (event) => isSaveKey(event, PLATFORM),
        saveKeyLabel: formatKeybinding('CmdOrCtrl+Enter', PLATFORM),
    };

    function renderComments(): void {
        renderSendComments();
        if (!diff || !sidesPath || sidesPath !== selected) {
            return;
        }
        const open = editing?.path === sidesPath ? editing.line : null;
        const zones: CommentZone[] = comments.forPath(sidesPath).map((entry) => ({ line: entry.line, text: (entry.line === open ? editing?.text : undefined) ?? entry.text, editing: entry.line === open }));
        if (open !== null && !zones.some((zone) => zone.line === open)) {
            zones.push({ line: open, text: editing?.text ?? '', editing: true });
        }
        diff.setComments(zones, zoneHandlers);
    }

    function renderSendComments(): void {
        sendComments.hidden = comments.count === 0 || !deps.draft;
        sendComments.textContent = t('changes.comments.send', { count: comments.count });
        sendComments.disabled = busy;
    }

    async function draftComments(): Promise<void> {
        const text = comments.prompt();
        if (!deps.draft || text === '') {
            return;
        }
        if (await deps.draft(text)) {
            comments.clear();
            editing = null;
            renderComments();
            deps.onStatus(t('changes.comments.drafted'));
        } else {
            deps.onStatus(t('changes.comments.noChat'));
        }
    }

    // ---- Compare against the last commit or a branch (#946) ------------------
    function renderPicker(): void {
        const options = compareOptions(bases);
        const option = (entry: { readonly value: string; readonly label: string }): HTMLOptionElement => el('option', { text: entry.label, attrs: { value: entry.value } });
        const children: HTMLElement[] = options.fixed.map(option);
        if (options.branches.length > 0) {
            children.push(el('optgroup', { attrs: { label: t('changes.compare.branches') } }, options.branches.map(option)));
        }
        picker.replaceChildren(...children);
        picker.value = compareValue;
        if (picker.value !== compareValue) {
            // The branch picked is gone: back to the chat's own changes.
            compareValue = TURN_VALUE;
            picker.value = TURN_VALUE;
        }
    }

    function loadBases(): Promise<void> {
        basesLoading ??= deps.api.compareBases(sessionId).then((loaded) => {
            bases = loaded;
            if (!disposed && document.activeElement !== picker) {
                renderPicker();
            } else if (!disposed) {
                // Rebuilding a focused select closes it: only add what is missing.
                const known = new Set([...picker.options].map((entry) => entry.value));
                const missing = compareOptions(bases).branches.filter((entry) => !known.has(entry.value));
                if (missing.length > 0) {
                    renderPicker();
                }
            }
        }).catch(() => {
            basesLoading = null;
        });
        return basesLoading;
    }

    async function refreshCompare(): Promise<void> {
        const request = compareRequestOf(compareValue);
        if (!request) {
            return;
        }
        const token = ++compareToken;
        busy = true;
        summary.textContent = t('changes.compare.measuring');
        notice.hidden = true;
        guidelines?.element.toggleAttribute('hidden', true);
        setHunks([], null, null);
        renderButtons();
        try {
            const next = await deps.api.compareChanges(sessionId, request);
            if (token !== compareToken || disposed || compareRequestOf(compareValue) === null) {
                return;
            }
            report = next;
            const previousIndex = selected === null ? 0 : Math.max(0, next.files.findIndex((file) => file.path === selected));
            summary.textContent = compareSummary(next);
            summary.title = compareBaseText(next);
            const left = notMeasuredText(next);
            notice.hidden = left === null && next.files.length > 0;
            notice.textContent = left ?? t('changes.compare.nothing');
            renderCompareList();
            const keep = next.files.some((file) => file.path === selected) ? selected : next.files[Math.min(previousIndex, next.files.length - 1)]?.path ?? null;
            select(keep);
        } catch (error) {
            if (token === compareToken) {
                report = null;
                list.replaceChildren();
                diff?.clear();
                summary.textContent = '';
                notice.hidden = false;
                notice.textContent = t('changes.compare.failed', { error: errorText(error) });
            }
        } finally {
            if (token === compareToken) {
                busy = false;
                renderButtons();
            }
        }
    }

    function chipsOf(file: BranchFileDelta, maxFiles: number): HTMLElement {
        if (file.measure !== 'measured' || !file.delta) {
            const why = unmeasuredText(file, maxFiles);
            return el('span', { className: 'af-compare-metrics', attrs: { 'data-measure': file.measure } }, [el('span', { className: 'af-compare-none', text: why.text, attrs: { title: why.title } })]);
        }
        return el('span', { className: 'af-compare-metrics', attrs: { 'data-measure': 'measured' } }, metricChips(file.before, file.after, file.delta).map((chip) => el('span', {
            className: 'af-compare-chip',
            text: chip.text,
            attrs: { 'data-tone': chip.tone, 'data-metric': chip.key, title: chip.title },
        })));
    }

    function renderCompareList(): void {
        if (!report) {
            return;
        }
        const current = report;
        const totalChips = metricChips(current.totals.before, current.totals.after, current.totals.delta).map((chip) => el('span', {
            className: 'af-compare-chip', text: chip.text, attrs: { 'data-tone': chip.tone, 'data-metric': chip.key, title: chip.title },
        }));
        const total = el('li', { className: 'af-compare-total', attrs: { 'data-testid': 'af-changes-compare-total', title: t('changes.compare.totalTitle', { count: current.totals.measuredFiles }) } }, [
            el('span', { className: 'af-compare-total-label', text: t('changes.compare.total') }),
            el('span', { className: 'af-compare-metrics' }, totalChips),
        ]);
        list.replaceChildren(...(current.files.length > 0 ? [total] : []), ...current.files.map((file) => {
            const slash = file.path.lastIndexOf('/');
            const name = file.path.slice(slash + 1);
            const folder = file.oldPath ? `${file.oldPath} ->` : slash >= 0 ? file.path.slice(0, slash) : '';
            const row = el('li', {
                className: `af-changes-row is-compare${file.path === selected ? ' is-selected' : ''}`,
                attrs: { 'data-path': file.path, 'data-status': file.status, 'data-tone': file.tone, tabindex: '0', role: 'button', 'aria-label': `${file.path}, ${t(STATUS_KEYS[file.status])}` },
            }, [
                el('span', { className: 'af-changes-line' }, [
                    el('span', { className: 'af-changes-status', text: COMPARE_LETTERS[file.status], attrs: { 'data-status': file.status, title: t(STATUS_KEYS[file.status]) } }),
                    fileIcon(name, 'file'),
                    el('span', { className: 'af-changes-name', text: name, attrs: { title: file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path } }),
                    el('span', { className: 'af-changes-folder muted', text: folder }),
                    el('span', { className: 'af-diff-counts' }, file.binary ? [el('span', { className: 'muted', text: t('changes.binary') })] : [el('span', { className: 'is-add', text: `+${file.additions}` }), el('span', { className: 'is-remove', text: ` -${file.deletions}` })]),
                ]),
                chipsOf(file, current.maxFiles),
            ]);
            row.addEventListener('click', () => select(file.path));
            row.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select(file.path);
                }
            });
            return row;
        }));
    }

    async function showCompareDiff(filePath: string | null): Promise<void> {
        const token = ++showToken;
        const file = report?.files.find((candidate) => candidate.path === filePath) ?? null;
        const commit = report?.base.commit ?? '';
        diffTitle.textContent = file ? (file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path) : '';
        openButton.hidden = !file || file.status === 'deleted';
        diffNote.hidden = true;
        setHunks([], null, null);
        if (!file) {
            diff?.clear();
            return;
        }
        if (file.binary) {
            diff?.clear();
            diffNote.hidden = false;
            diffNote.textContent = t('changes.binaryNote');
            return;
        }
        try {
            const [editor, shown] = await Promise.all([loadDiff(), deps.api.compareDiff(sessionId, commit, file.path, file.oldPath)]);
            if (token !== showToken || disposed) {
                return;
            }
            editor.show(file.path, shown.oldText ?? '', shown.newText ?? '');
            diff?.setComments([], zoneHandlers);
        } catch (error) {
            if (token === showToken) {
                diffNote.hidden = false;
                diffNote.textContent = t('changes.diffFailed', { error: errorText(error) });
            }
        }
    }

    async function refresh(): Promise<void> {
        if (compareValue !== TURN_VALUE) {
            await refreshCompare();
            return;
        }
        report = null;
        summary.removeAttribute('title');
        guidelines?.element.toggleAttribute('hidden', false);
        try {
            apply(await deps.api.changes(sessionId));
        } catch (error) {
            notice.hidden = false;
            notice.textContent = errorText(error);
        }
    }

    summary.textContent = t('changes.loading');
    renderButtons();

    return {
        element,
        refresh,
        dispose(): void {
            disposed = true;
            compareToken += 1;
            disarmUndo();
            diff?.dispose();
        },
    };
}
