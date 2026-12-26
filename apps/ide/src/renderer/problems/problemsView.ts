import { filterProblems, groupProblems, PROBLEM_SEVERITIES, problemCounts, type Problem, type ProblemOrigin, type ProblemSeverity } from '../../shared/problems.ts';
import { copyText, el, fileIcon, icon } from '../dom.ts';
import type { PanelHost } from '../panel/panelHost.ts';
import { showContextMenu, type ContextMenuItem } from '../contextMenu.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { canAskAbout, HOTSPOT_INTENTS, intentLabel, type HotspotIntent } from '../agentFirst/askAgent.ts';
import { syncChildren } from '../syncChildren.ts';
import { iconButton } from '../ui/buttons.ts';

/**
 * The Problems view of the bottom panel (#173): what the editor's languages
 * report on the open files and the Code-XR metric checks of the analysed
 * functions, in one list grouped by file. A row opens its file at the
 * problem; its context menu (#287) offers the language server's quick fixes
 * there. The list (shared/problems.ts) is pure; this view only draws it.
 * #514: a metric row's menu also asks the agent about its function.
 */

export const PROBLEM_ICONS: Record<ProblemSeverity, string> = {
    error: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M9 9l6 6M15 9l-6 6',
    warning: 'M12 4L2.5 20h19zM12 10v4.5M12 17.2v.3',
    info: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 11v6M12 7.6v.3',
};
const CHEVRON = 'M9 6l6 6-6 6';
const COLLAPSE = 'M7 10l5-5 5 5M7 19l5-5 5 5';
const SEVERITY_LABEL: Record<ProblemSeverity, string> = { error: 'Errors', warning: 'Warnings', info: 'Infos' };

export interface ProblemsView {
    show(): void;
    /** The languages' markers on the open files (replaces the previous ones). */
    setEditorProblems(problems: readonly Problem[]): void;
    /** The metric problems of the last analysis; `measured` false while none has run. */
    setMetricProblems(problems: readonly Problem[], measured: boolean): void;
    /** #176: the problems a task's last run reported (replaces that task's previous ones). */
    setTaskProblems(task: string, problems: readonly Problem[]): void;
    /** Moves the focus into the filter (View: Focus Problems). */
    focusFilter(): void;
    /** #178: shows the panel filtered to these words (a lens's function). */
    filterTo(text: string): void;
    /** #522: every problem the panel holds (editor, metric and task problems), unfiltered: what `@problems` sends. */
    all(): readonly Problem[];
}

export interface ProblemsHooks {
    open(problem: Problem): void;
    /** #287: opens the problem's file at its range and shows the quick fixes there (Monaco's Ctrl+. menu). */
    quickFix?(problem: Problem): void;
    /** #514: drafts a prompt about a metric problem's function in the active chat. */
    askAgent?(problem: Problem, intent: HotspotIntent): void;
    /** Width taken by the scene column on the right, for the context menu. */
    rightInset?(): number;
    /** The totals changed (the status bar's counts). */
    onCounts(counts: Record<ProblemSeverity, number>): void;
}

export function createProblemsView(host: PanelHost, hooks: ProblemsHooks): ProblemsView {
    let editorProblems: readonly Problem[] = [];
    let metricProblems: readonly Problem[] = [];
    let measured = false;
    /** #176: what each task's problem matchers found on its last run, by task. */
    const taskProblems = new Map<string, readonly Problem[]>();
    const severities = new Set<ProblemSeverity>(PROBLEM_SEVERITIES);
    let origin: ProblemOrigin | 'all' = 'all';
    const collapsed = new Set<string>();
    let frame = 0;
    /** The rows already made: every keystroke may bring new editor problems, and the metric ones stay the same. */
    const problemRows = new WeakMap<Problem, HTMLElement>();
    let fileRows = new Map<string, { readonly count: number; readonly collapsed: boolean; readonly row: HTMLElement }>();
    /** The row Tab stops at. */
    let tabStop: HTMLElement | null = null;

    const filter = el('input', {
        className: 'problems-filter',
        attrs: { type: 'text', placeholder: 'Filter (e.g. text, !exclude)', 'aria-label': 'Filter problems', spellcheck: 'false', 'data-testid': 'problems-filter' },
    });
    const toggles = new Map<ProblemSeverity, { readonly button: HTMLButtonElement; readonly count: HTMLElement }>();
    const toggleBar = el('span', { className: 'problems-toggles' });
    for (const severity of PROBLEM_SEVERITIES) {
        const count = el('span', { text: '0' });
        const toggle = el('button', {
            className: `problems-toggle is-${severity}`,
            attrs: { type: 'button', 'aria-pressed': 'true', title: `Show ${SEVERITY_LABEL[severity]}`, 'data-testid': `problems-toggle-${severity}` },
        }, [icon(PROBLEM_ICONS[severity]), count]);
        toggle.addEventListener('click', () => {
            if (severities.has(severity)) { severities.delete(severity); } else { severities.add(severity); }
            toggle.setAttribute('aria-pressed', String(severities.has(severity)));
            render();
        });
        toggles.set(severity, { button: toggle, count });
        toggleBar.append(toggle);
    }
    const originPicker = el('select', { className: 'problems-origin', attrs: { 'aria-label': 'Problem source', 'data-testid': 'problems-origin' } }, [
        el('option', { text: 'All sources', attrs: { value: 'all' } }),
        el('option', { text: 'Code-XR metrics', attrs: { value: 'metrics' } }),
        el('option', { text: 'Editor', attrs: { value: 'editor' } }),
        el('option', { text: 'Tasks', attrs: { value: 'task' } }),
    ]);
    const collapseButton = iconButton('Collapse All', COLLAPSE, 'problems-collapse');
    const list = el('div', { className: 'problems-list', attrs: { role: 'tree', 'aria-label': 'Problems', 'data-testid': 'problems-list' } });
    const message = el('p', { className: 'muted problems-message', attrs: { 'data-testid': 'problems-message' } });
    const body = el('div', { className: 'problems-body', attrs: { 'data-testid': 'problems-body' } }, [message, list]);

    host.register({
        id: 'problems',
        label: 'Problems',
        body,
        center: el('div', { className: 'problems-center' }, [filter, toggleBar, originPicker]),
        actions: [collapseButton],
        onShow: () => render(),
    });

    function all(): Problem[] {
        return [...editorProblems, ...metricProblems, ...[...taskProblems.values()].flat()];
    }

    function schedule(): void {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(render);
    }

    function render(): void {
        cancelAnimationFrame(frame);
        const everything = all();
        const counts = problemCounts(everything);
        for (const [severity, toggle] of toggles) {
            toggle.count.textContent = String(counts[severity]);
        }
        const total = counts.error + counts.warning + counts.info;
        host.setBadge('problems', total > 0 ? String(total) : null);
        hooks.onCounts(counts);
        if (!host.isShowing('problems')) {
            return; // drawn when it is shown
        }

        const shown = filterProblems(everything, { text: filter.value, severities, origin });
        const groups = groupProblems(shown);
        message.textContent = total === 0
            ? (measured ? 'No problems have been detected in the workspace.' : 'No problems have been detected in the open files. Analyse the project to check its functions against the metric limits.')
            : shown.length === 0 ? `No problems match the filter (${total} hidden).` : '';
        message.hidden = message.textContent === '';
        const focusedKey = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.problems-list [data-key]')?.dataset['key'];
        const rows: HTMLElement[] = [];
        const files: typeof fileRows = new Map();
        for (const group of groups) {
            const isCollapsed = collapsed.has(group.path);
            const count = group.problems.length;
            const known = fileRows.get(group.path);
            const file = known?.count === count && known.collapsed === isCollapsed ? known : { count, collapsed: isCollapsed, row: groupRow(group.path, count, isCollapsed) };
            files.set(group.path, file);
            rows.push(file.row);
            if (!isCollapsed) {
                group.problems.forEach((problem, index) => rows.push(rowOf(problem, `${group.path}#${index}`)));
            }
        }
        fileRows = files;
        syncChildren(list, rows);
        const restored = focusedKey ? rows.find((row) => row.dataset['key'] === focusedKey) : undefined;
        setTabStop(restored ?? rows[0] ?? null);
        restored?.focus();
    }

    function setTabStop(row: HTMLElement | null): void {
        if (tabStop && tabStop !== row) {
            tabStop.tabIndex = -1;
        }
        tabStop = row;
        if (row) {
            row.tabIndex = 0;
        }
    }

    function rowOf(problem: Problem, key: string): HTMLElement {
        let row = problemRows.get(problem);
        if (!row) {
            row = problemRow(problem);
            problemRows.set(problem, row);
        }
        if (row.dataset['key'] !== key) {
            row.dataset['key'] = key;
        }
        return row;
    }

    function groupRow(path: string, count: number, isCollapsed: boolean): HTMLElement {
        const name = path.slice(path.lastIndexOf('/') + 1);
        const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
        const row = el('div', {
            className: isCollapsed ? 'problems-file is-collapsed' : 'problems-file',
            attrs: { role: 'treeitem', 'aria-level': '1', 'aria-expanded': String(!isCollapsed), title: path, 'data-path': path, 'data-key': path, tabindex: '-1' },
        }, [
            icon(CHEVRON, 'problems-chevron'),
            fileIcon(name, 'file'),
            el('span', { className: 'problems-file-name', text: name }),
            el('span', { className: 'problems-file-folder muted', text: folder }),
            el('span', { className: 'problems-count', text: String(count) }),
        ]);
        const flip = (): void => {
            if (collapsed.has(path)) { collapsed.delete(path); } else { collapsed.add(path); }
            render();
        };
        row.addEventListener('click', flip);
        row.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ' || (event.key === 'ArrowLeft' && !isCollapsed) || (event.key === 'ArrowRight' && isCollapsed)) {
                event.preventDefault();
                flip();
            }
        });
        return row;
    }

    function problemRow(problem: Problem): HTMLElement {
        const where = `[Ln ${problem.startLine}, Col ${problem.startColumn}]`;
        const origin = problem.code ? `${problem.source}(${problem.code})` : problem.source;
        const row = el('div', {
            className: `problems-row is-${problem.severity}`,
            attrs: { role: 'treeitem', 'aria-level': '2', title: `${problem.message} ${origin} ${where}`, 'data-origin': problem.origin, tabindex: '-1' },
        }, [
            icon(PROBLEM_ICONS[problem.severity], 'problems-severity'),
            el('span', { className: 'problems-text', text: problem.message }),
            el('span', { className: 'problems-source muted', text: origin }),
            el('span', { className: 'problems-where muted', text: where }),
        ]);
        row.setAttribute('aria-label', `${problem.severity}: ${problem.message} ${origin} ${where}`);
        row.addEventListener('click', () => hooks.open(problem));
        row.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            showProblemMenu(problem, event.clientX, event.clientY);
        });
        row.addEventListener('keydown', (event) => {
            if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                event.preventDefault();
                const box = row.getBoundingClientRect();
                showProblemMenu(problem, box.left + 24, box.bottom);
            } else if (event.key === 'Enter') {
                event.preventDefault();
                hooks.open(problem);
            } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                collapsed.add(problem.path);
                render();
                list.querySelector<HTMLElement>(`.problems-file[data-key="${CSS.escape(problem.path)}"]`)?.focus();
            }
        });
        return row;
    }

    /** #287: a problem's context menu. The metric checks are Code-XR's own and have no fixes. */
    function showProblemMenu(problem: Problem, x: number, y: number): void {
        const quickFix = hooks.quickFix;
        const askAgent = hooks.askAgent;
        const ask: ContextMenuItem[] = askAgent && canAskAbout(problem) ? [{
            label: t('askAgent.menu'),
            testId: 'problems-menu-ask-agent',
            submenu: HOTSPOT_INTENTS.map((intent) => ({
                label: intentLabel(intent), run: () => askAgent(problem, intent), testId: `problems-menu-ask-agent-${intent}`,
            })),
        }] : [];
        showContextMenu([
            { label: 'Go to Problem', run: () => hooks.open(problem), testId: 'problems-menu-open' },
            { label: 'Quick Fix...', run: () => quickFix?.(problem), enabled: quickFix !== undefined && problem.origin !== 'metrics', testId: 'problems-menu-quick-fix' },
            ...ask,
            { separator: true },
            { label: 'Copy Message', run: () => copyText(problem.message), testId: 'problems-menu-copy' },
        ], x, y, { label: 'Problem', ...(hooks.rightInset ? { rightInset: hooks.rightInset } : {}) });
    }

    // Up and down move between rows, as in a tree.
    list.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
            return;
        }
        const rows = [...list.querySelectorAll<HTMLElement>('[data-key]')];
        const index = rows.indexOf(event.target as HTMLElement);
        const next = event.key === 'Home' ? rows[0] : event.key === 'End' ? rows.at(-1)
            : rows[Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), rows.length - 1)];
        if (next) {
            event.preventDefault();
            setTabStop(next);
            next.focus();
        }
    });
    filter.addEventListener('input', schedule);
    filter.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            list.querySelector<HTMLElement>('[data-key]')?.focus();
        } else if (event.key === 'Escape' && filter.value) {
            event.stopPropagation();
            filter.value = '';
            render();
        }
    });
    originPicker.addEventListener('change', () => {
        origin = originPicker.value as ProblemOrigin | 'all';
        render();
    });
    collapseButton.addEventListener('click', () => {
        for (const group of groupProblems(all())) { collapsed.add(group.path); }
        render();
    });
    render();

    return {
        show(): void {
            host.show('problems');
        },
        setEditorProblems(problems: readonly Problem[]): void {
            editorProblems = problems;
            schedule();
        },
        setMetricProblems(problems: readonly Problem[], wasMeasured: boolean): void {
            metricProblems = problems;
            measured = wasMeasured;
            schedule();
        },
        setTaskProblems(task: string, problems: readonly Problem[]): void {
            if (problems.length === 0) {
                taskProblems.delete(task);
            } else {
                taskProblems.set(task, problems);
            }
            schedule();
        },
        focusFilter(): void {
            host.show('problems');
            filter.focus();
        },
        filterTo(text: string): void {
            filter.value = text;
            host.show('problems');
        },
        all,
    };
}
