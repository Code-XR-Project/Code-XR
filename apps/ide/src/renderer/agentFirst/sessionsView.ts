import { t } from '../../shared/i18n/i18n.ts';
import { companyLabel, companyOf } from './agentHubModel.ts';
import type { AgentSessionMessage, AgentSessionsApi, AgentView, ProjectSessions, SessionSummary } from '../../shared/agentSession.ts';
import type { TerminalCreated } from '../../shared/api.ts';
import { el, icon } from '../dom.ts';
import {
    attentionCounts, availabilityLabel, cycleChat, defaultAgent, filterLabel, focusAfterRender, INBOX_VIEW_KEY, needsYou, nextAttention, parseCollapsed, rovingIndex, serializeCollapsed, shortTime,
    snoozedSessions, snoozeText, sortLabel, splitCommand, statusLabel, visibleSessions,
    type AttentionCounts,
} from './sessionsModel.ts';
import { INBOX_FILTERS, INBOX_SORTS, nextSnoozeWake, parseInboxView, serializeInboxView, SNOOZE_KINDS, type InboxView, type SnoozeKind } from '@codexr/core/agent-board/sessionInbox';
import { showContextMenu, type ContextMenuItem } from '../contextMenu.ts';
import { agentActions, type AgentSetupDeps } from './agentSetup.ts';
import { branchLabel, branchTitle, parseWorktreeChoice } from './worktreeModel.ts';
import { localModelForm } from './localModelForm.ts';
import { highlightParts, type TextRange } from '@codexr/core/agent-transcript/transcriptSearch';
import { createChatSearchController, searchProjects, searchStatus, type SessionMatch } from './chatSearch.ts';
import { formatKeybinding, matchesKeybinding, parseKeybinding, type KeyPlatform } from '../commands/keybindings.ts';
import { currentChatPreferences, onChatPreferences } from '../preferences/applyPreferences.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * The left column of the agent-first workbench (AF7, #272): the person's
 * projects and, under each, its chats with what they are doing (working,
 * waiting for an approval, done and not read, failed). Above them, the
 * Agent / Classic switch (AF4) and New chat with its agent picker; below, the
 * agents the IDE can run and whether each is installed and signed in (AF1,
 * AF2). Everything goes through `window.codexr.agentSessions`.
 */

export interface SessionsViewDeps {
    readonly api: AgentSessionsApi;
    /** Opens a chat of the window's own folder. */
    openChat(sessionId: string): void;
    /** Opens a chat of another project: the window switches folder first. */
    openChatInProject(root: string, sessionId: string): void;
    /** Opens another project (from the recent list). */
    openProject(root: string): void;
    /** The chat open in the active tab, highlighted in the list. */
    activeChat(): string | null;
    onStatus(message: string): void;
    /** AF4: the current layout mode and how to change it. */
    /** Called when the attention counts change (for the status bar). */
    onAttention?(counts: AttentionCounts): void;
    /** #297: runs an agent's terminal sign-in in a terminal of its own. */
    runInTerminal?(label: string, start: (cols: number, rows: number) => Promise<TerminalCreated>): Promise<number | null>;
    /** Shows the Agents view, where the IDE's own agents chat (epic #189). */
    openBuiltinAgents?(): void;
    /** A chat was deleted: its tab closes. */
    onRemoved?(sessionId: string): void;
    /** Sections shown under the agents list (the project instructions of AF11). */
    readonly extraSections?: readonly HTMLElement[];
    /** #530: opens the agent board tab (a button beside the layout switch). */
    openBoard?(): void;
    /** #950: opens the Automations tab (an icon button beside the board's). */
    openAutomations?(): void;
    /** #1004: opens the Futures board's start form (an icon button beside Automations). */
    openFutures?(): void;
    /** #708: opens the Connectors page (a link under the agents list). */
    openConnectors?(): void;
    /** #538: the OS, for Ctrl+F or Cmd+F (`process.platform` names); guessed from the user agent without it. */
    platform?(): string;
}

export interface SessionsView {
    refresh(): Promise<void>;
    handle(message: AgentSessionMessage): void;
    /** "New chat" with the default agent, or the given one. */
    newChat(agentRef?: string): Promise<void>;
    /** Redraws the highlight of the active chat. */
    setActive(sessionId: string | null): void;
    agents(): readonly AgentView[];
    /** Reloads the agents list (and starts each installed one once to check it, when `probe`). */
    refreshAgents(probe?: boolean): Promise<void>;
    /** Called whenever the agents list changes (the first-run guide follows it). */
    onAgentsChange(listener: (agents: readonly AgentView[]) => void): void;
    /** #1095: the projects and chats as the list read them last, and when they change (the Agents home follows them). */
    projects(): readonly ProjectSessions[];
    onProjectsChange(listener: (projects: readonly ProjectSessions[]) => void): void;
    /** #1095: what an agent's setup actions need (the Agents home builds the same actions as the rows). */
    readonly setupDeps: AgentSetupDeps;
    /** #1095: opens the add-local-model form under the agents list. */
    addLocalModel(): void;
    focusSearch(): void;
    /** #538: whether the keyboard focus is in the Chats view (Ctrl/Cmd+F then searches the chats). */
    hasFocus(): boolean;
    /**
     * #508: opens a chat that needs the person: the next one after the active
     * chat (`next`, the command) or the most urgent one (`urgent`, the status
     * bar). False when there is none.
     */
    openNeedingAttention(which: 'next' | 'urgent'): boolean;
    /**
     * #942: opens the previous (-1) or next (1) chat of the window's project
     * as the list shows it (filter, sort, snoozed out), wrapping round. False when there is none.
     */
    cycle(step: 1 | -1): boolean;
}

const LAST_AGENT_KEY = 'codexr.agentFirst.lastAgent';
/** AF12: the last state of "Separate worktree". */
const WORKTREE_CHOICE_KEY = 'codexr.agentFirst.separateWorktree';
/** #508: the projects folded in the list, kept across restarts. */
const COLLAPSED_KEY = 'codexr.agentFirst.collapsedProjects';
/** #942: whether the "Snoozed" group is open (it starts folded). */
const SNOOZED_OPEN_KEY = 'codexr.agentFirst.snoozedOpen';
/** setTimeout's longest delay; a later snooze wake is checked again then. */
const MAX_TIMER_MS = 2_147_000_000;
const SNOOZE_LABELS: Readonly<Record<SnoozeKind, 'chats.snooze.hour' | 'chats.snooze.tomorrow' | 'chats.snooze.change'>> = {
    hour: 'chats.snooze.hour',
    tomorrow: 'chats.snooze.tomorrow',
    change: 'chats.snooze.change',
};
const ICONS = {
    plus: 'M12 5v14M5 12h14',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
    edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
    refresh: 'M20 12a8 8 0 1 1-3-6.2M20 4v5h-5',
    folder: 'M3 6h7l2 2h9v11H3z',
    chevron: 'M9 6l6 6-6 6',
    search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM20 20l-4-4',
    board: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    sync: 'M4 12a8 8 0 0 1 14-5.3M20 4v5h-5M20 12a8 8 0 0 1-14 5.3M4 20v-5h5',
    automations: 'M13 3 4 14h7l-1 7 9-11h-7l1-7z',
    futures: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
    filter: 'M4 6h16M7 12h10M10 18h4',
    snooze: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z',
} as const;

/** The status dot of an agent row: the colour repeats the badge's words. */
const AGENT_DOT: Record<AgentView['availability'], string> = {
    ready: 'is-ok',
    available: 'is-idle',
    'needs-login': 'is-warn',
    error: 'is-crit',
    missing: 'is-missing',
};

export function createSessionsView(container: HTMLElement, deps: SessionsViewDeps): SessionsView {
    let projects: readonly ProjectSessions[] = [];
    let agents: readonly AgentView[] = [];
    let active: string | null = null;
    const collapsed = readCollapsed();
    /** #942: the list's filter and sort, kept per user. */
    let view: InboxView = readStored(INBOX_VIEW_KEY, parseInboxView);
    let snoozedOpen = readStored(SNOOZED_OPEN_KEY, (raw) => raw === '1');
    /** #942: wakes the list when the first timed snooze ends. */
    let wakeTimer = 0;
    /** #942: the "Needs you" order the last walk saw (see `nextAttention`). */
    let walkOrder: readonly string[] = [];
    let refreshTimer = 0;
    /** Lists asked for, and the newest one drawn: answers can come out of order. */
    let refreshTurn = 0;
    let shownTurn = 0;
    /** #509: a rename field or a delete confirmation is open: drawing the list again would destroy it. */
    let editing = false;
    /** #509: the row that holds the list's single Tab stop (roving tabindex), by its `data-key`. */
    let focusKey: string | null = null;
    /** The agent rows opened to show their detail and actions, by ref (kept across redraws). */
    const expandedAgents = new Set<string>();
    let agentBodyIds = 0;

    const lastAgent = (): string | null => {
        try {
            return localStorage.getItem(LAST_AGENT_KEY);
        } catch {
            return null;
        }
    };
    const rememberAgent = (ref: string): void => {
        try {
            localStorage.setItem(LAST_AGENT_KEY, ref);
        } catch {
            // Storage is a convenience only.
        }
    };

    const storedWorktreeChoice = (): boolean => {
        try {
            return parseWorktreeChoice(localStorage.getItem(WORKTREE_CHOICE_KEY));
        } catch {
            return false;
        }
    };
    const rememberWorktreeChoice = (on: boolean): void => {
        try {
            localStorage.setItem(WORKTREE_CHOICE_KEY, on ? '1' : '0');
        } catch {
            // Storage is a convenience only.
        }
    };

    // ---- New chat ----------------------------------------------------------
    const agentSelect = el('select', { className: 'af-select af-new-agent', attrs: { 'aria-label': 'Agent for a new chat', 'data-testid': 'af-new-agent' } });
    const newChatButton = el('button', { className: 'ui-button is-primary af-new-chat', attrs: { type: 'button', 'data-testid': 'af-new-chat' } }, [icon(ICONS.plus), el('span', { text: 'New chat' })]);
    newChatButton.addEventListener('click', () => void newChat(agentSelect.value || undefined));
    // #713: a change of agents.defaultAgent moves the picker to that agent (when it is usable).
    let preferredAgent = currentChatPreferences().defaultAgent;
    onChatPreferences((prefs) => {
        if (prefs.defaultAgent === preferredAgent) {
            return;
        }
        preferredAgent = prefs.defaultAgent;
        const ref = defaultAgent(agents, lastAgent(), preferredAgent)?.ref;
        if (ref && [...agentSelect.options].some((option) => option.value === ref && !option.disabled)) {
            agentSelect.value = ref;
        }
    });

    // AF12: "Separate worktree", offered only when the window's folder can have one; the choice is remembered.
    const worktreeBox = el('input', { attrs: { type: 'checkbox', 'data-testid': 'af-new-worktree' } });
    worktreeBox.checked = storedWorktreeChoice();
    worktreeBox.addEventListener('change', () => rememberWorktreeChoice(worktreeBox.checked));
    const worktreeOption = el('label', {
        className: 'af-new-worktree',
        attrs: { hidden: '', title: 'Run the new chat\'s agent in its own git worktree and branch, outside the project, so several agents can work in parallel. Merge or discard its work from the chat\'s Worktree bar.' },
    }, [worktreeBox, el('span', { text: 'Separate worktree' })]);
    /** The folder the availability was read for, so it is read again only when the folder changes. */
    let worktreeRoot: string | null | undefined;
    let worktreeAvailable = false;
    async function refreshWorktreeAvailability(root: string | null): Promise<void> {
        if (root === worktreeRoot) {
            return;
        }
        worktreeRoot = root;
        const availability = root ? await deps.api.worktreeAvailability().catch(() => ({ ok: false, message: null })) : { ok: false, message: null };
        if (worktreeRoot !== root) {
            return;
        }
        worktreeAvailable = availability.ok;
        worktreeOption.hidden = !availability.ok;
    }
    // Trust or the repository (a first commit) may change while the folder stays: read it again on focus.
    window.addEventListener('focus', () => {
        const root = worktreeRoot;
        worktreeRoot = undefined;
        void refreshWorktreeAvailability(root ?? null);
    });

    // #538: titles filter at once; transcripts are searched in main, debounced, and the latest query wins.
    // #540: the shortcut in the tooltip is this platform's (Cmd+F on macOS, Ctrl+F elsewhere).
    const searchPlatform = keyPlatform(deps.platform?.());
    const searchLabel = t('chats.searchLabel', { key: formatKeybinding('CmdOrCtrl+F', searchPlatform) });
    const search = el('input', {
        className: 'agents-input af-search',
        attrs: { type: 'search', placeholder: t('chats.searchPlaceholder'), 'aria-label': searchLabel, title: searchLabel, 'aria-keyshortcuts': `${searchPlatform === 'darwin' ? 'Meta' : 'Control'}+F Escape`, 'data-testid': 'af-search' },
    });
    const searchField = el('div', { className: 'af-search-field' }, [icon(ICONS.search, 'af-search-icon'), search]);
    const searchStatusLine = el('p', { className: 'af-search-status muted', attrs: { role: 'status', 'data-testid': 'af-search-status' } });
    const chatSearch = createChatSearchController({
        search: (text) => deps.api.searchChats(text),
        onChange: () => renderProjects(),
    });
    search.addEventListener('keydown', (event) => {
        // #509: Down from the search moves into the list.
        if (event.key === 'ArrowDown') {
            const first = rows()[0];
            if (first) {
                event.preventDefault();
                first.focus();
            }
        } else if (event.key === 'Escape' && search.value !== '') {
            // #538: Esc clears the search (a second Esc goes on to the workbench).
            event.preventDefault();
            event.stopPropagation();
            search.value = '';
            chatSearch.input('');
        }
    });
    search.addEventListener('input', () => chatSearch.input(search.value));
    const findKey = parseKeybinding('CmdOrCtrl+F', searchPlatform);
    container.addEventListener('keydown', (event) => {
        if (matchesKeybinding(event, findKey) && !event.defaultPrevented) {
            event.preventDefault();
            event.stopPropagation();
            focusSearch();
        }
    });
    function focusSearch(): void {
        search.focus();
        search.select();
    }

    // ---- Lists -------------------------------------------------------------
    const projectList = el('div', { className: 'af-projects', attrs: { 'data-testid': 'af-projects' } });
    // #508: the pinned "Needs you" group, above the projects.
    const needsList = el('ul', { className: 'af-session-list' });
    const needsSection = el('section', { className: 'af-project af-needs-you', attrs: { 'aria-label': t('chats.needsYou'), 'data-testid': 'af-needs-you', hidden: '' } }, [
        el('h3', { className: 'af-section-title', text: t('chats.needsYou') }),
        needsList,
    ]);
    // #942: the filter and sort menu, beside the Projects title; a line under it says what is filtered.
    const viewButton = el('button', {
        className: 'icon-button af-view-button',
        attrs: { type: 'button', title: t('chats.viewMenu'), 'aria-label': t('chats.viewMenu'), 'aria-haspopup': 'menu', 'data-testid': 'af-view-menu' },
    }, [icon(ICONS.filter)]);
    viewButton.addEventListener('click', () => {
        const box = viewButton.getBoundingClientRect();
        showContextMenu(viewMenuItems(), box.left, box.bottom + 2, { label: t('chats.viewMenu') });
    });
    const filterText = el('span', { className: 'af-filter-text' });
    const filterClear = el('button', { className: 'link-button af-filter-clear', text: t('chats.filterClear'), attrs: { type: 'button', 'data-testid': 'af-filter-clear' } });
    filterClear.addEventListener('click', () => setView({ ...view, filter: 'all' }));
    const filterLine = el('p', { className: 'af-filter-line muted', attrs: { 'data-testid': 'af-filter-line', hidden: '' } }, [filterText, filterClear]);
    // #942: the snoozed chats, folded at the bottom of the list.
    const snoozedList = el('ul', { className: 'af-session-list' });
    const snoozedHead = el('button', { className: 'af-project-head af-snoozed-head', attrs: { type: 'button', 'aria-expanded': 'false', 'data-testid': 'af-snoozed-head' } });
    snoozedHead.addEventListener('click', () => {
        snoozedOpen = !snoozedOpen;
        writeStored(SNOOZED_OPEN_KEY, snoozedOpen ? '1' : '0');
        renderProjects();
    });
    const snoozedSection = el('section', { className: 'af-project af-snoozed', attrs: { 'aria-label': t('chats.snoozed'), 'data-testid': 'af-snoozed', hidden: '' } }, [snoozedHead, snoozedList]);
    const lists = el('div', { className: 'af-lists' }, [
        needsSection,
        el('h3', { className: 'af-section-title' }, [el('span', { text: t('chats.projects') }), viewButton]),
        filterLine,
        projectList,
        snoozedSection,
    ]);
    const agentList = el('ul', { className: 'af-agent-list', attrs: { 'data-testid': 'af-agents' } });
    const agentsRefresh = iconButton('Check the agents again', ICONS.refresh, () => void refreshAgents(true));
    // #313: local models are added below the list, in a form that opens in place.
    const localSlot = el('div', { className: 'af-local-slot', attrs: { 'data-testid': 'af-local-slot' } });
    const addLocalButton = el('button', { className: 'af-row-button af-add-local', attrs: { type: 'button', 'data-testid': 'af-add-local', title: 'Use a model served by Ollama, LM Studio, llama.cpp, vLLM, Jan or any OpenAI-compatible server' } }, [icon(ICONS.plus), el('span', { text: 'Add local model' })]);
    const closeLocalForm = (): void => {
        localSlot.replaceChildren();
        addLocalButton.hidden = false;
    };
    const openLocalForm = (editing: AgentView | null): void => {
        addLocalButton.hidden = true;
        const form = localModelForm(editing, {
            api: deps.api,
            onStatus: deps.onStatus,
            onSaved: () => {
                closeLocalForm();
                void refreshAgents(false);
            },
            onClose: closeLocalForm,
        });
        localSlot.replaceChildren(form);
        form.querySelector<HTMLElement>(editing ? 'input[data-testid="af-local-model"]' : 'button[data-testid="af-local-detect"]')?.focus();
    };
    addLocalButton.addEventListener('click', () => openLocalForm(null));
    // #708: every connector (agents, providers, MCP servers) is managed on one page too.
    const connectorsLink = el('button', { className: 'link-button af-connectors-link', text: t('connectors.manage'), attrs: { type: 'button', title: t('connectors.manageTitle'), 'data-testid': 'af-open-connectors' } });
    connectorsLink.addEventListener('click', () => deps.openConnectors?.());
    connectorsLink.hidden = !deps.openConnectors;
    const agentsSection = el('details', { className: 'af-agents', attrs: { open: '' } }, [
        el('summary', { className: 'af-section-title' }, [el('span', { text: t('view.agents') }), agentsRefresh]),
        agentList,
        el('div', { className: 'af-local-add-row' }, [addLocalButton, connectorsLink]),
        localSlot,
        // The sign-in explanation, folded: one quiet line until the person asks for it.
        el('details', { className: 'af-agents-about' }, [
            el('summary', { text: 'How agents sign in' }),
            el('p', { className: 'muted af-agents-note', text: 'Claude Code, Codex and Gemini CLI run with their own sign-in: your subscription or API key stays with the vendor\'s tool, and Code-XR never sees its tokens. Local models run on your own machine.' }),
        ]),
    ]);

    // #530: the agent board, every chat of every project as a card.
    const boardButton = el('button', { className: 'ui-button is-ghost af-board-button', attrs: { type: 'button', title: t('board.openTitle'), 'data-testid': 'af-open-board' } }, [icon(ICONS.board), el('span', { text: t('board.openButton') })]);
    boardButton.addEventListener('click', () => deps.openBoard?.());
    // #950: the project's automations, a tab beside the board.
    const automationsButton = el('button', { className: 'ui-button is-ghost is-icon af-automations-button', attrs: { type: 'button', title: t('automations.openTitle'), 'aria-label': t('automations.openButton'), 'data-testid': 'af-open-automations' } }, [icon(ICONS.automations)]);
    automationsButton.addEventListener('click', () => deps.openAutomations?.());
    // #1004: alternative futures of the project: the board's start form.
    const futuresButton = el('button', { className: 'ui-button is-ghost is-icon af-futures-button', attrs: { type: 'button', title: t('futures.openTitle'), 'aria-label': t('futures.openButton'), 'data-testid': 'af-open-futures' } }, [icon(ICONS.futures)]);
    futuresButton.addEventListener('click', () => deps.openFutures?.());
    container.replaceChildren(el('div', { className: 'af-sessions' }, [
        ...(deps.openBoard ? [el('div', { className: 'af-head-row' }, [boardButton, ...(deps.openAutomations ? [automationsButton] : []), ...(deps.openFutures ? [futuresButton] : [])])] : []),
        el('div', { className: 'af-new-row' }, [newChatButton, el('span', { className: 'af-select-wrap' }, [agentSelect])]),
        worktreeOption,
        searchField,
        searchStatusLine,
        lists,
        agentsSection,
        ...(deps.extraSections ?? []),
    ]));

    const agentListeners: ((list: readonly AgentView[]) => void)[] = [];
    const projectListeners: ((list: readonly ProjectSessions[]) => void)[] = [];
    const setupDeps: AgentSetupDeps = {
        api: deps.api,
        onStatus: deps.onStatus,
        ...(deps.runInTerminal ? { runInTerminal: deps.runInTerminal } : {}),
        refresh: (probe) => refreshAgents(probe),
        editLocal: (agent) => openLocalForm(agent),
        replace: (view) => {
            agents = agents.map((other) => (other.ref === view.ref ? view : other));
            renderAgents();
        },
    };

    function iconButton(label: string, path: string, onClick: () => void): HTMLButtonElement {
        const button = el('button', { className: 'icon-button', attrs: { type: 'button', title: label, 'aria-label': label } }, [icon(path)]);
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            onClick();
        });
        return button;
    }

    function renderAgents(): void {
        const chosen = agentSelect.value || defaultAgent(agents, lastAgent(), currentChatPreferences().defaultAgent)?.ref || '';
        // The IDE's own agents (epic #189) keep their chat in the Agents view for now.
        agentSelect.replaceChildren(...agents.filter((agent) => agent.kind === 'acp').map((agent) => {
            const option = el('option', { text: agent.availability === 'missing' ? `${agent.name} (not installed)` : agent.name, attrs: { value: agent.ref } });
            option.disabled = agent.availability === 'missing';
            option.selected = agent.ref === chosen;
            return option;
        }));
        newChatButton.disabled = !agents.some((agent) => agent.kind === 'acp' && agent.availability !== 'missing');
        if (newChatButton.disabled) {
            // Never an empty picker: say why New chat is off (visual polish V3).
            agentSelect.prepend(el('option', { text: 'No agent yet', attrs: { value: '', disabled: '', selected: '' } }));
        }
        const builtins = agents.filter((agent) => agent.kind === 'builtin');
        const builtinRow: HTMLElement[] = [];
        if (builtins.length > 0) {
            const open = el('button', { className: 'ui-button is-ghost is-sm af-agent-quick', text: 'Open', attrs: { type: 'button', title: 'Chat with these agents in the Agents view' } });
            open.addEventListener('click', () => deps.openBuiltinAgents?.());
            builtinRow.push(agentRow({
                ref: 'builtin',
                availability: 'available',
                name: 'IDE agents',
                dot: 'is-idle',
                badge: el('span', { className: 'af-badge af-agent-count', text: String(builtins.length), attrs: { title: `${builtins.length} agents` } }),
                detail: `${builtins.map((agent) => agent.name).join(', ')}: the IDE's own agents, with a provider and API key set up in the Agents view.`,
                quick: deps.openBuiltinAgents ? open : null,
                setup: null,
            }));
        }
        agentList.replaceChildren(...agents.filter((agent) => agent.kind === 'acp').map((agent) => {
            const setup = agentActions(agent, setupDeps);
            // The one action a row offers without opening it: Install, or the first way to sign in.
            const quick = agent.availability === 'missing' ? setup.querySelector<HTMLButtonElement>('.af-install-button')
                : agent.availability === 'needs-login' ? setup.querySelector<HTMLButtonElement>('.af-agent-actions > button')
                    : null;
            return agentRow({
                ref: agent.ref,
                availability: agent.availability,
                name: agent.name,
                company: companyLabel(companyOf(agent)),
                version: agent.installedVersion ?? null,
                dot: AGENT_DOT[agent.availability],
                badge: el('span', { className: 'af-badge', attrs: { 'data-availability': agent.availability }, text: availabilityLabel(agent) }),
                detail: agent.detail ?? agent.description,
                quick,
                setup,
            });
        }), ...builtinRow);
        for (const listener of agentListeners) {
            listener(agents);
        }
    }

    /**
     * One agent as one row: its name, a status dot and badge, and at most one
     * quiet action (Install, Sign in, Open). What the agent is, how to install
     * it by hand and the rest of its actions fold under the row, opened by the
     * row itself (a disclosure button); the open rows are kept across redraws.
     */
    function agentRow(row: {
        ref: string;
        availability: string;
        name: string;
        /** #1095: the company behind the agent (Anthropic, OpenAI, Google, Local models...). */
        company?: string;
        version?: string | null;
        dot: string;
        badge: HTMLElement;
        detail: string;
        quick: HTMLButtonElement | null;
        setup: HTMLElement | null;
    }): HTMLElement {
        const bodyId = `af-agent-body-${agentBodyIds++}`;
        const isOpen = expandedAgents.has(row.ref);
        const toggle = el('button', {
            className: 'af-agent-toggle',
            attrs: { type: 'button', 'aria-expanded': String(isOpen), 'aria-controls': bodyId, title: row.detail },
        }, [
            icon(ICONS.chevron, 'af-agent-chevron'),
            el('span', { className: `ui-dot af-agent-dot ${row.dot}`, attrs: { 'aria-hidden': 'true' } }),
            el('span', { className: 'af-agent-name', text: row.name }),
            ...(row.company ? [el('span', { className: 'af-agent-company', text: row.company })] : []),
            ...(row.version ? [el('span', { className: 'af-agent-version muted', text: row.version, attrs: { title: 'Installed by Code-XR IDE' } })] : []),
            // With a quick action in its place, the badge's words stay for a screen reader.
            ...(row.quick ? [el('span', { className: 'sr-only', text: row.badge.textContent ?? '' })] : []),
        ]);
        const detail = splitCommand(row.detail);
        const body = el('div', { className: 'af-agent-body', attrs: { id: bodyId } }, [
            el('p', { className: 'muted af-agent-detail', text: detail.text }),
            ...(detail.command ? [el('code', { className: 'af-agent-command', text: detail.command })] : []),
            ...(row.setup ? [row.setup] : []),
        ]);
        body.hidden = !isOpen;
        const setOpen = (open: boolean): void => {
            body.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
            if (open) {
                expandedAgents.add(row.ref);
            } else {
                expandedAgents.delete(row.ref);
            }
        };
        toggle.addEventListener('click', () => setOpen(body.hidden));
        // The quick action's answer (what Install would download, a key field) opens under the row.
        row.quick?.addEventListener('click', () => setOpen(true));
        row.quick?.classList.add('af-agent-quick');
        return el('li', { className: 'af-agent', attrs: { 'data-availability': row.availability, 'data-ref': row.ref } }, [
            el('div', { className: 'af-agent-main' }, [toggle, ...(row.quick ? [row.quick] : [row.badge])]),
            body,
        ]);
    }

    function readStored<T>(key: string, parse: (raw: string | null) => T): T {
        try {
            return parse(localStorage.getItem(key));
        } catch {
            return parse(null);
        }
    }
    function writeStored(key: string, value: string): void {
        try {
            localStorage.setItem(key, value);
        } catch {
            // Storage is a convenience only.
        }
    }

    function setView(next: InboxView): void {
        view = next;
        writeStored(INBOX_VIEW_KEY, serializeInboxView(view));
        renderProjects();
    }

    function viewMenuItems(): ContextMenuItem[] {
        return [
            ...INBOX_FILTERS.map((filter) => ({ label: filterLabel(filter), checked: view.filter === filter, run: () => setView({ ...view, filter }), testId: `af-filter-${filter}` })),
            { separator: true } as const,
            ...INBOX_SORTS.map((sort) => ({ label: sortLabel(sort), checked: view.sort === sort, run: () => setView({ ...view, sort }), testId: `af-sort-${sort}` })),
        ];
    }

    function readCollapsed(): Set<string> {
        try {
            return parseCollapsed(localStorage.getItem(COLLAPSED_KEY));
        } catch {
            return new Set();
        }
    }
    function rememberCollapsed(): void {
        try {
            localStorage.setItem(COLLAPSED_KEY, serializeCollapsed(collapsed));
        } catch {
            // Storage is a convenience only.
        }
    }

    /** Every chat row, the pinned group's first, in the order the arrows walk. */
    function rows(): HTMLElement[] {
        return [...lists.querySelectorAll<HTMLElement>('.af-session[data-key]')];
    }
    function rowByKey(key: string): HTMLElement | null {
        return rows().find((row) => row.dataset['key'] === key) ?? null;
    }
    /** #509: one Tab stop in the list: the row last focused, else the active chat, else the first. */
    function applyRoving(): void {
        const all = rows();
        const chosen = all.find((row) => row.dataset['key'] === focusKey)
            ?? all.find((row) => row.dataset['session'] === active)
            ?? all[0];
        for (const row of all) {
            row.tabIndex = row === chosen ? 0 : -1;
        }
        focusKey = chosen?.dataset['key'] ?? null;
    }

    function renderProjects(): void {
        // #509: a background refresh waits while a rename or a delete confirmation is open; closing either draws the list.
        if (editing) {
            return;
        }
        // #509: what had the focus, so that it gets it back once the list is drawn again.
        const focused = document.activeElement instanceof HTMLElement && lists.contains(document.activeElement) ? document.activeElement : null;
        const focusedRow = focused?.closest<HTMLElement>('[data-key]') ?? null;
        const before = [...lists.querySelectorAll<HTMLElement>('[data-key]')];
        const previous = focusedRow ? { key: focusedRow.dataset['key'] ?? '', index: before.indexOf(focusedRow) } : null;
        const focusedHead = focused?.classList.contains('af-project-head') === true ? focused.closest<HTMLElement>('.af-project')?.dataset['root'] ?? null : null;

        const now = Date.now();
        const searchState = chatSearch.state();
        const query = searchState.query.trim();
        // #942: the pinned group belongs to the unfiltered list; a filter shows its own chats only.
        const pinned = query || view.filter !== 'all' ? [] : needsYou(projects);
        needsList.replaceChildren(...pinned.map((entry) => sessionRow(entry.project, entry.session, now, 'needs')));
        needsSection.hidden = pinned.length === 0;
        const { projects: found, matches } = searchProjects(projects, query, searchState.hits);
        // #942: under a filter, a project with no chat to show is left out (the window's own stays, folded or not).
        const shown = view.filter === 'all' ? found : found.filter((project) => visibleSessions(project, view).length > 0);
        if (shown.length === 0) {
            projectList.replaceChildren(el('p', { className: 'muted side-note', text: query ? (searchState.pending ? t('chats.searching') : t('chats.noMatch')) : view.filter !== 'all' ? t('chats.filterEmpty') : t('chats.empty') }));
        } else {
            projectList.replaceChildren(...shown.map((project) => projectSection(project, now, query !== '', matches)));
        }
        filterLine.hidden = view.filter === 'all';
        filterText.textContent = t('chats.filterShowing', { filter: filterLabel(view.filter) });
        viewButton.classList.toggle('is-active', view.filter !== 'all' || view.sort !== 'activity');
        renderSnoozed(found, now);
        renderSearchStatus(found.reduce((sum, project) => sum + project.sessions.length, 0));

        const target = focusAfterRender(previous, rows().map((row) => row.dataset['key'] ?? ''));
        if (target) {
            focusKey = target;
        }
        applyRoving();
        if (target) {
            rowByKey(target)?.focus();
        } else if (focusedHead !== null) {
            [...projectList.querySelectorAll<HTMLElement>('.af-project')].find((section) => section.dataset['root'] === focusedHead)?.querySelector<HTMLElement>('.af-project-head')?.focus();
        }
    }

    function renderSnoozed(found: readonly ProjectSessions[], now: number): void {
        const snoozed = snoozedSessions(found);
        snoozedSection.hidden = snoozed.length === 0;
        snoozedHead.setAttribute('aria-expanded', String(snoozedOpen));
        snoozedHead.replaceChildren(
            icon(ICONS.chevron, 'af-project-chevron'),
            icon(ICONS.snooze, 'af-project-icon'),
            el('span', { className: 'af-project-name', text: t('chats.snoozed') }),
            el('span', { className: 'af-project-count muted', text: String(snoozed.length) }),
        );
        snoozedList.replaceChildren(...(snoozedOpen ? snoozed.map((entry) => sessionRow(entry.project, entry.session, now, 'snoozed')) : []));
    }

    /** #942: a refresh when the first timed snooze ends, so the chat comes back on time. */
    function scheduleWake(): void {
        window.clearTimeout(wakeTimer);
        wakeTimer = 0;
        const snoozes = projects.flatMap((project) => project.sessions.flatMap((session) => (session.snooze ? [session.snooze] : [])));
        const wake = nextSnoozeWake(snoozes);
        if (wake === null) {
            return;
        }
        const delay = Math.min(MAX_TIMER_MS, Math.max(0, Date.parse(wake) - Date.now()) + 500);
        wakeTimer = window.setTimeout(() => {
            wakeTimer = 0;
            refresh().catch(() => undefined);
        }, delay);
    }

    function snooze(session: SessionSummary, kind: SnoozeKind): void {
        deps.api.snooze(session.id, kind).then(async () => {
            await refresh();
            const snoozed = projects.flatMap((project) => project.sessions).find((candidate) => candidate.id === session.id)?.snooze;
            deps.onStatus(t('chats.snooze.done', { title: session.title, when: snoozed ? snoozeText(snoozed, new Date()) : '' }));
        }).catch((error: unknown) => deps.onStatus(errorText(error)));
    }

    function unsnooze(session: SessionSummary): void {
        deps.api.unsnooze(session.id).then(() => refresh()).catch((error: unknown) => deps.onStatus(errorText(error)));
    }

    /** #942: the chat row's menu (right click, Shift+F10 or the menu key). */
    function showRowMenu(row: HTMLElement, project: ProjectSessions, session: SessionSummary, x: number, y: number): void {
        const items: ContextMenuItem[] = [
            { label: t('chats.menu.open'), run: () => openSession(project, session.id), testId: 'af-session-menu-open' },
            session.snooze
                ? { label: t('chats.unsnooze'), run: () => unsnooze(session), testId: 'af-session-unsnooze' }
                : { label: t('chats.snooze.menu'), testId: 'af-session-snooze', submenu: SNOOZE_KINDS.map((kind) => ({ label: t(SNOOZE_LABELS[kind]), run: () => snooze(session, kind), testId: `af-snooze-${kind}` })) },
            { separator: true },
            { label: t('contextMenu.rename'), keybinding: 'F2', run: () => rename(row, session), testId: 'af-session-menu-rename' },
            { label: t('contextMenu.delete'), keybinding: 'Delete', run: () => remove(row, session), testId: 'af-session-menu-delete' },
        ];
        showContextMenu(items, x, y, { label: t('chats.menuLabel') });
    }

    function renderSearchStatus(shown: number): void {
        const status = searchStatus(chatSearch.state(), shown);
        const text = status.key === 'none' ? ''
            : status.key === 'searching' ? t('chats.searching')
                : status.key === 'failed' ? t('chats.searchFailed', { error: status.error ?? '' })
                    : status.key === 'truncated' ? t('chats.searchTruncated', { count: status.count })
                        : status.count === 1 ? t('chats.matchOne') : t('chats.matchCount', { count: status.count });
        // Written only when it changes, so a screen reader is not told the same count on every refresh.
        // Never hidden: a live region that appears together with its text is not announced.
        if (searchStatusLine.textContent !== text) {
            searchStatusLine.textContent = text;
        }
    }

    function projectSection(project: ProjectSessions, now: number, searching: boolean, matches: ReadonlyMap<string, SessionMatch>): HTMLElement {
        const isCollapsed = collapsed.has(project.root) && !searching;
        const sessions = visibleSessions(project, view);
        const head = el('button', { className: `af-project-head${project.current ? ' is-current' : ''}`, attrs: { type: 'button', 'aria-expanded': String(!isCollapsed), title: project.root } }, [
            icon(ICONS.chevron, 'af-project-chevron'),
            icon(ICONS.folder, 'af-project-icon'),
            el('span', { className: 'af-project-name', text: project.name }),
            el('span', { className: 'af-project-count muted', text: String(sessions.length) }),
        ]);
        head.addEventListener('click', () => {
            if (collapsed.has(project.root)) {
                collapsed.delete(project.root);
            } else {
                collapsed.add(project.root);
            }
            rememberCollapsed();
            renderProjects();
        });
        const children: HTMLElement[] = [head];
        if (!project.current) {
            const open = el('button', { className: 'af-link-button af-project-open', text: 'Open project', attrs: { type: 'button' } });
            open.addEventListener('click', () => deps.openProject(project.root));
            children.push(open);
        }
        if (!isCollapsed) {
            children.push(el('ul', { className: 'af-session-list' }, sessions.map((session) => sessionRow(project, session, now, project.root, matches.get(session.id)))));
        }
        return el('section', { className: 'af-project', attrs: { 'data-root': project.root, 'data-current': String(project.current) } }, children);
    }

    function openSession(project: ProjectSessions, sessionId: string): void {
        if (project.current) {
            deps.openChat(sessionId);
        } else {
            deps.openChatInProject(project.root, sessionId);
        }
    }

    /** `group` tells the pinned copy of a chat (`needs`) from its row under its project (the project's folder). */
    function sessionRow(project: ProjectSessions, session: SessionSummary, now: number, group: string, match?: SessionMatch): HTMLElement {
        const sub = group === 'snoozed'
            // #942: until when first, so a narrow column still shows it; another project's chat says which.
            ? [session.snooze ? capitalize(snoozeText(session.snooze, new Date(now))) : '', project.current ? '' : project.name, session.agentName]
            : [...(group === 'needs' ? [project.name] : []), session.agentName, statusLabel(session)];
        const when = shortTime(session.updatedAt, now);
        const row = el('li', {
            className: `af-session${session.id === active ? ' is-active' : ''}${session.unread ? ' is-unread' : ''}`,
            attrs: {
                tabindex: '-1',
                role: 'button',
                'aria-keyshortcuts': 'F2 Delete Shift+F10',
                'aria-haspopup': 'menu',
                'data-session': session.id,
                'data-key': `${group}\n${session.id}`,
                'data-status': session.status,
                'data-testid': 'af-session',
                title: `${session.title} (${statusLabel(session)})`,
            },
        }, [
            el('span', { className: 'af-dot', attrs: { 'data-status': session.status, 'data-unread': String(session.unread), 'aria-label': statusLabel(session) } }),
            el('span', { className: 'af-session-main' }, [
                el('span', { className: 'af-session-line' }, [
                    highlighted('af-session-title', session.title, match?.titleRanges ?? []),
                    ...(when ? [el('span', { className: 'af-session-time', text: when })] : []),
                ]),
                el('span', { className: 'af-session-sub muted', text: sub.filter(Boolean).join(' · ') }),
                ...syncUpdatedLine(session),
                // #538: where the transcript matched, as one line.
                ...(match?.snippet ? [highlighted('af-session-snippet', match.snippet.text, [match.snippet.match])] : []),
            ]),
            ...(session.worktree ? [el('span', { className: `af-badge af-branch${session.worktree.removed ? ' is-removed' : ''}`, text: branchLabel(session.worktree), attrs: { title: branchTitle(session.worktree), 'data-testid': 'af-session-branch' } })] : []),
            ...syncBadges(session),
            ...(session.pendingChanges > 0 ? [el('span', { className: 'af-badge af-pending', text: String(session.pendingChanges), attrs: { title: `${session.pendingChanges} changed file(s) to review` } })] : []),
            el('span', { className: 'af-session-actions' }, [
                // #509: one Tab stop per list; the row's F2 and Delete reach these from the keyboard.
                outOfTabOrder(iconButton('Rename (F2)', ICONS.edit, () => rename(row, session))),
                outOfTabOrder(iconButton('Delete (Delete)', ICONS.trash, () => remove(row, session))),
            ]),
        ]);
        const open = (): void => openSession(project, session.id);
        row.addEventListener('click', open);
        row.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            showRowMenu(row, project, session, event.clientX, event.clientY);
        });
        row.addEventListener('focus', () => {
            focusKey = row.dataset['key'] ?? null;
            applyRoving();
        });
        row.addEventListener('keydown', (event) => {
            if (event.target !== row) {
                return;
            }
            const all = rows();
            const next = rovingIndex(event.key, all.indexOf(row), all.length);
            if (next !== null) {
                event.preventDefault();
                all[next]?.focus();
            } else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                open();
            } else if (event.key === 'F2') {
                event.preventDefault();
                rename(row, session);
            } else if (event.key === 'Delete') {
                event.preventDefault();
                remove(row, session);
            } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                event.preventDefault();
                const box = row.getBoundingClientRect();
                showRowMenu(row, project, session, box.left + 24, box.bottom);
            }
        });
        return row;
    }

    /** #953: "Updated in <tool>", on a line of its own under the row's subtitle, when the tool changed the chat since. */
    function syncUpdatedLine(session: SessionSummary): HTMLElement[] {
        const sync = session.sync;
        if (!sync?.updatedElsewhere) {
            return [];
        }
        return [el('span', { className: 'af-session-sync-line' }, [
            el('span', { className: 'af-badge af-sync-updated', text: t('chats.sync.updated', { tool: sync.tool }), attrs: { title: t(sync.conflict ? 'chats.sync.conflictTitle' : 'chats.sync.updatedTitle', { tool: sync.tool }), 'data-testid': 'af-session-sync-updated' } }),
        ])];
    }

    /** #953: the mark of the tool a synced chat lives in. */
    function syncBadges(session: SessionSummary): HTMLElement[] {
        const sync = session.sync;
        if (!sync) {
            return [];
        }
        const title = t(sync.fromTool ? 'chats.sync.fromToolTitle' : 'chats.sync.badgeTitle', { tool: sync.tool });
        return [el('span', { className: 'af-sync-mark', attrs: { title, role: 'img', 'aria-label': title, 'data-testid': 'af-session-sync', 'data-tool': sync.tool } }, [icon(ICONS.sync)])];
    }

    function outOfTabOrder(button: HTMLButtonElement): HTMLButtonElement {
        button.tabIndex = -1;
        return button;
    }

    function rename(row: HTMLElement, session: SessionSummary): void {
        const titleElement = row.querySelector<HTMLElement>('.af-session-title');
        if (!titleElement || editing) {
            return;
        }
        const field = el('input', { className: 'agents-input af-rename', attrs: { value: session.title, 'aria-label': 'Chat title' } });
        editing = true;
        titleElement.replaceWith(field);
        field.focus();
        field.select();
        let done = false;
        const finish = (save: boolean): void => {
            if (done) {
                return;
            }
            done = true;
            editing = false;
            const title = field.value.trim();
            if (save && title && title !== session.title) {
                deps.api.rename(session.id, title).then(() => refresh()).catch((error: unknown) => {
                    deps.onStatus(errorText(error));
                    renderProjects();
                });
            } else {
                renderProjects();
            }
        };
        field.addEventListener('click', (event) => event.stopPropagation());
        field.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
                finish(true);
            } else if (event.key === 'Escape') {
                finish(false);
            }
        });
        field.addEventListener('blur', () => finish(true));
    }

    function remove(row: HTMLElement, session: SessionSummary): void {
        // A native confirm would block the window; ask inline instead.
        if (!row.isConnected || editing) {
            return;
        }
        const yes = el('button', { className: 'secondary-button is-danger af-small-button', text: 'Delete', attrs: { type: 'button' } });
        const no = el('button', { className: 'secondary-button af-small-button', text: 'Cancel', attrs: { type: 'button' } });
        // AF12: a chat with a live worktree asks whether its worktree and branch go too (on by default).
        const hasWorktree = !!session.worktree && !session.worktree.removed;
        const alsoWorktree = el('input', { attrs: { type: 'checkbox', 'data-testid': 'af-delete-worktree' } });
        alsoWorktree.checked = true;
        const confirm = el('li', { className: `af-confirm${hasWorktree ? ' has-worktree' : ''}${session.sync ? ' has-sync' : ''}`, attrs: { 'data-key': row.dataset['key'] ?? '' } }, [
            el('span', { text: `Delete "${session.title}"?` }),
            ...(hasWorktree && session.worktree ? [el('label', { className: 'af-confirm-worktree', attrs: { title: `Remove the worktree folder and delete the branch ${session.worktree.branch}. Unchecked, both are kept.` } }, [alsoWorktree, el('span', { text: `Also remove its worktree and branch ${branchLabel(session.worktree)}` })])] : []),
            yes,
            no,
            // #953: a synced chat stays in its tool.
            ...(session.sync ? [el('span', { className: 'af-confirm-note', text: t('chats.sync.deleteNote', { tool: session.sync.tool }), attrs: { 'data-testid': 'af-delete-sync-note' } })] : []),
        ]);
        editing = true;
        row.replaceWith(confirm);
        yes.focus();
        const cancel = (): void => {
            editing = false;
            renderProjects();
        };
        yes.addEventListener('click', () => {
            editing = false;
            deps.api.remove(session.id, { removeWorktree: hasWorktree && alsoWorktree.checked }).then(() => {
                deps.onRemoved?.(session.id);
                return refresh();
            }).catch((error: unknown) => {
                deps.onStatus(errorText(error));
                renderProjects();
            });
        });
        no.addEventListener('click', cancel);
        confirm.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancel();
            }
        });
    }

    async function refreshAgents(probe = false): Promise<void> {
        agents = await deps.api.listAgents();
        renderAgents();
        if (probe) {
            for (const agent of agents.filter((candidate) => candidate.kind === 'acp' && candidate.availability !== 'missing')) {
                deps.api.probeAgent(agent.ref).then((view) => {
                    agents = agents.map((other) => (other.ref === view.ref ? view : other));
                    renderAgents();
                }).catch(() => undefined);
            }
        }
    }

    async function refresh(): Promise<void> {
        const turn = ++refreshTurn;
        const listed = await deps.api.listProjects();
        if (turn < shownTurn) {
            // A later list is on screen already: this one is older.
            return;
        }
        shownTurn = turn;
        projects = listed;
        renderProjects();
        for (const listener of projectListeners) {
            listener(projects);
        }
        scheduleWake();
        // #538: a chat that changed may now match (or not): its transcript is searched again, a little later.
        chatSearch.refresh();
        void refreshWorktreeAvailability(projects.find((project) => project.current)?.root ?? null);
        deps.onAttention?.(attentionCounts(projects));
    }

    function refreshSoon(): void {
        if (refreshTimer) {
            return;
        }
        refreshTimer = window.setTimeout(() => {
            refreshTimer = 0;
            refresh().catch(() => undefined);
        }, 250);
    }

    async function newChat(agentRef?: string): Promise<void> {
        const ref = agentRef ?? defaultAgent(agents, lastAgent(), currentChatPreferences().defaultAgent)?.ref;
        if (!ref) {
            deps.onStatus('No agent is installed yet. See the Agents section of the chats column.');
            return;
        }
        rememberAgent(ref);
        try {
            const session = await deps.api.create(ref, { worktree: worktreeAvailable && worktreeBox.checked });
            await refresh();
            deps.openChat(session.id);
        } catch (error) {
            deps.onStatus(errorText(error));
        }
    }

    refreshAgents().catch((error: unknown) => deps.onStatus(`Agents unavailable: ${errorText(error)}`));
    refresh().catch((error: unknown) => deps.onStatus(`Chats unavailable: ${errorText(error)}`));

    return {
        refresh,
        handle(message: AgentSessionMessage): void {
            if (message.kind === 'agents-changed') {
                refreshAgents().catch(() => undefined);
                return;
            }
            if (message.kind === 'sessions-changed') {
                refreshSoon();
                return;
            }
            if (message.kind === 'install-progress' || message.kind === 'open-chat' || message.kind === 'sessions-activity' || message.kind === 'decisions-changed') {
                return;
            }
            const type = message.event.type;
            if (type === 'status' || type === 'turn-end' || type === 'title' || type === 'permission' || type === 'permission-resolved' || type === 'pending-changes' || type === 'user' || type === 'read') {
                refreshSoon();
            }
        },
        newChat,
        setActive(sessionId: string | null): void {
            active = sessionId;
            for (const row of lists.querySelectorAll<HTMLElement>('.af-session')) {
                row.classList.toggle('is-active', row.dataset['session'] === sessionId);
            }
        },
        agents: () => agents,
        refreshAgents,
        onAgentsChange(listener): void {
            agentListeners.push(listener);
        },
        projects: () => projects,
        onProjectsChange(listener): void {
            projectListeners.push(listener);
        },
        setupDeps,
        addLocalModel: () => {
            openLocalForm(null);
        },
        focusSearch,
        hasFocus(): boolean {
            return document.activeElement instanceof Node && container.contains(document.activeElement);
        },
        openNeedingAttention(which): boolean {
            const entry = which === 'next' ? nextAttention(projects, active ?? deps.activeChat(), walkOrder) : needsYou(projects)[0] ?? null;
            // #942: the order this walk saw, so the next step goes on after a chat that opening it read.
            walkOrder = needsYou(projects).map((candidate) => candidate.session.id);
            if (!entry) {
                return false;
            }
            openSession(entry.project, entry.session.id);
            return true;
        },
        cycle(step): boolean {
            const target = cycleChat(projects, view, active ?? deps.activeChat(), step);
            const project = projects.find((candidate) => candidate.current);
            if (!target || !project) {
                return false;
            }
            openSession(project, target);
            return true;
        },
    };
}

/** #538: a text with its matches as `<mark>` elements (text nodes only, never markup). */
function highlighted(className: string, text: string, ranges: readonly TextRange[]): HTMLElement {
    const span = el('span', { className });
    for (const part of highlightParts(text, ranges)) {
        span.append(part.match ? el('mark', { className: 'af-match', text: part.text }) : document.createTextNode(part.text));
    }
    return span;
}

function capitalize(text: string): string {
    return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

function keyPlatform(platform: string | undefined): KeyPlatform {
    const name = platform ?? (navigator.userAgent.includes('Macintosh') ? 'darwin' : navigator.userAgent.includes('Windows') ? 'win32' : 'linux');
    return name as KeyPlatform;
}
