import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AgentSessionsApi, AgentView } from '../../shared/agentSession.ts';
import type { AgentsApi, McpServerView } from '../../shared/agents.ts';
import type { TerminalCreated } from '../../shared/api.ts';
import { el, icon } from '../dom.ts';
import type { CustomEditorInput, CustomEditorView } from '../editor/customEditor.ts';
import { agentActions, type AgentSetupDeps } from '../agentFirst/agentSetup.ts';
import { errorText } from '../../shared/errorText.ts';
import { localModelForm } from '../agentFirst/localModelForm.ts';
import { createProvidersSection } from '../agents/providersSection.ts';
import { createMcpSection } from '../agents/mcpSection.ts';
import { createUsageSection } from '../agents/usageSection.ts';
import { connectorCardElement, withOverflow } from './connectorCard.ts';
import { createPermissionsSection } from './permissionsSection.ts';
import { rememberedLabel } from './permissionsModel.ts';
import { createAgentMcpPicker, type AgentMcpPicker } from './agentMcpPicker.ts';
import {
    acpAgents, agentCard, CONNECTOR_FILTERS, CONNECTORS_TAB_ID, filterLabel, matchesFilter, mcpHealth, parseFilter, rememberedCounts, sortCards, summarize, summaryText,
    type ConnectorFilter, type ConnectorHealth,
} from './connectorsModel.ts';
import { attachScrollStrip } from '../scrollStrip.ts';
import './connectors.css';

/**
 * #708: the Connectors page, an editor tab (`connectors:`) that gathers what
 * was spread over the Chats view (the CLI agents and local models) and the
 * Agents view (model providers, MCP servers, usage). Nothing is duplicated:
 * an agent's buttons are `agentActions` of the Chats view, the providers are
 * providersSection.ts drawn as cards, the MCP servers are mcpSection.ts
 * mounted as it is, the usage is usageSection.ts. The page adds what none of
 * them had: one summary of what works and what needs the person, a filter,
 * and one card shape for everything.
 */

export interface ConnectorsDeps {
    readonly agentSessions: AgentSessionsApi;
    readonly agents: AgentsApi;
    onStatus(message: string): void;
    /** #297: a terminal sign-in runs in a terminal of its own in the panel. */
    runInTerminal?(label: string, start: (cols: number, rows: number) => Promise<TerminalCreated>): Promise<number | null>;
    /** The Chats view's agent list reloads (and probes) too, so both places agree. */
    refreshChatsAgents(probe: boolean): Promise<void>;
    /** A provider or an MCP server changed: the Agents view reloads. */
    onAgentsChanged(): void;
    showExtensions(): void;
    showAgentsView(): void;
    /** #770: the `agents.rememberDecisions` setting as it stands now (absent: on). */
    rememberDecisionsEnabled?(): boolean;
}

const FILTER_KEY = 'codexr.connectors.filter';

type SectionId = 'agents' | 'providers' | 'mcp' | 'permissions' | 'extensions';
const SECTION_ORDER: readonly SectionId[] = ['agents', 'providers', 'mcp', 'permissions', 'extensions'];
const SECTION_TITLES: Readonly<Record<SectionId, MessageKey>> = {
    agents: 'connectors.section.agents',
    providers: 'connectors.section.providers',
    mcp: 'connectors.section.mcp',
    permissions: 'connectors.section.permissions',
    extensions: 'connectors.section.extensions',
};
const SECTION_TEXTS: Readonly<Record<SectionId, MessageKey>> = {
    agents: 'connectors.section.agentsText',
    providers: 'connectors.section.providersText',
    mcp: 'connectors.section.mcpText',
    permissions: 'connectors.section.permissionsText',
    extensions: 'connectors.section.extensionsText',
};
const ICONS = {
    refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
    plus: 'M12 5v14M5 12h14',
    arrow: 'M5 12h14M13 6l6 6-6 6',
    chevron: 'M9 6l6 6-6 6',
    plug: 'M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4',
    alert: 'M12 8v5M12 16.5h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
    filter: 'M4 5h16l-6 7.5V19l-4-2v-4.5z',
} as const;

/** The tab's glyph: a plug. */
const PLUG_ICON = 'M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4';

let pageCounter = 0;

export function createConnectorsInput(deps: ConnectorsDeps): CustomEditorInput {
    return {
        id: CONNECTORS_TAB_ID,
        title: t('connectors.title'),
        iconPath: PLUG_ICON,
        create(): CustomEditorView {
            return createConnectorsPage(deps);
        },
    };
}

function readFilter(): ConnectorFilter {
    try {
        return parseFilter(localStorage.getItem(FILTER_KEY));
    } catch {
        return 'all';
    }
}

function createConnectorsPage(deps: ConnectorsDeps): CustomEditorView {
    const page = ++pageCounter;
    const idOf = (name: string): string => `cn-${page}-${name}`;
    let filter: ConnectorFilter = readFilter();
    let agents: readonly AgentView[] = [];
    let agentsError: string | null = null;
    let mcpServers: readonly McpServerView[] = [];
    let remembered: ReadonlyMap<string, number> = new Map();
    const checking = new Set<string>();
    let disposed = false;
    /**
     * #824: each coding agent's "MCP servers" disclosure, kept across redraws of
     * the agent grid (a probe redraws every card) so an open picker, its focus
     * and its switches stay where they are. The picker is built on first open.
     */
    const agentMcp = new Map<string, { details: HTMLDetailsElement; count: HTMLElement; picker: AgentMcpPicker | null }>();

    const button = (text: string, options: { title?: string; className?: string; icon?: string; testid?: string } = {}): HTMLButtonElement => el('button', {
        className: options.className ?? 'ui-button is-sm cn-action',
        attrs: { type: 'button', ...(options.title ? { title: options.title } : {}), ...(options.testid ? { 'data-testid': options.testid } : {}) },
    }, [...(options.icon ? [icon(options.icon, 'cn-icon')] : []), el('span', { text })]);

    // ---- Header -------------------------------------------------------------
    const summary = el('p', { className: 'cn-summary', attrs: { role: 'status', 'data-testid': 'cn-summary' } });
    const filterButtons = CONNECTOR_FILTERS.map((value) => {
        const chip = el('button', { className: 'cn-chip', text: filterLabel(value), attrs: { type: 'button', 'data-filter': value, 'aria-pressed': String(value === filter) } });
        chip.addEventListener('click', () => setFilter(value));
        return chip;
    });
    const refreshAll = button(t('connectors.refresh'), { title: t('connectors.refreshTitle'), icon: ICONS.refresh, testid: 'cn-refresh' });
    refreshAll.addEventListener('click', () => void reloadAll());
    const header = el('header', { className: 'cn-header' }, [
        el('div', { className: 'cn-header-top' }, [
            el('div', { className: 'cn-header-text' }, [
                el('h1', { className: 'cn-title', text: t('connectors.title'), attrs: { id: idOf('title') } }),
                el('p', { className: 'cn-lead', text: t('connectors.description') }),
            ]),
        ]),
        // #855: one tool row under the title: what stands (summary), what to show (filter) and Refresh beside it.
        el('div', { className: 'cn-header-bar' }, [
            summary,
            el('div', { className: 'cn-header-tools' }, [
                el('div', { className: 'ui-segmented cn-chips', attrs: { role: 'group', 'aria-label': t('connectors.filterLabel'), 'data-testid': 'cn-filters' } }, filterButtons),
                refreshAll,
            ]),
        ]),
    ]);

    // ---- Sections -------------------------------------------------------------
    const navCounts = new Map<SectionId, HTMLElement>();
    const sections = new Map<SectionId, HTMLElement>();
    function section(id: SectionId, actions: readonly HTMLElement[], body: readonly HTMLElement[]): HTMLElement {
        const headingId = idOf(`${id}-heading`);
        const count = el('span', { className: 'cn-section-count', attrs: { 'aria-hidden': 'true' } });
        navCounts.set(id, count);
        const node = el('section', { className: 'cn-section', attrs: { 'aria-labelledby': headingId, 'data-section': id, 'data-testid': `cn-section-${id}` } }, [
            el('header', { className: 'cn-section-head' }, [
                el('div', { className: 'cn-section-text' }, [
                    el('h2', { className: 'cn-section-title', attrs: { id: headingId } }, [el('span', { text: t(SECTION_TITLES[id]) }), count]),
                    el('p', { className: 'cn-section-lead', text: t(SECTION_TEXTS[id]) }),
                ]),
                ...(actions.length > 0 ? [el('div', { className: 'cn-section-actions' }, [...actions])] : []),
            ]),
            ...body,
        ]);
        sections.set(id, node);
        return node;
    }

    // AI agents.
    const agentGrid = el('div', { className: 'cn-grid', attrs: { 'data-testid': 'cn-agents' } });
    const agentNotice = el('div', { className: 'cn-notice-slot' });
    const localSlot = el('div', { className: 'cn-form-slot', attrs: { 'data-testid': 'cn-local-slot' } });
    const checkAll = button(t('connectors.checkAll'), { title: t('connectors.checkAllTitle'), icon: ICONS.refresh, testid: 'cn-check-all' });
    checkAll.addEventListener('click', () => void probeAll());
    const addLocal = button(t('connectors.addLocal'), { title: t('connectors.addLocalTitle'), icon: ICONS.plus, className: 'ui-button is-primary is-sm cn-action', testid: 'cn-add-local' });
    addLocal.addEventListener('click', () => openLocalForm(null));

    // Model providers: the Agents view's section, drawn as cards.
    const providers = createProvidersSection(deps.agents, {
        onStatus: deps.onStatus,
        onChanged: () => {
            deps.onAgentsChanged();
            scheduleCounts();
        },
    }, { layout: 'cards' });
    const addProvider = button(t('connectors.addProvider'), { icon: ICONS.plus, className: 'ui-button is-primary is-sm cn-action', testid: 'cn-add-provider' });
    addProvider.addEventListener('click', () => providers.addProvider());
    const usage = createUsageSection(deps.agents, { onStatus: deps.onStatus });
    const usageDetails = el('details', { className: 'cn-usage', attrs: { 'data-testid': 'cn-usage' } }, [
        el('summary', { className: 'cn-usage-summary' }, [icon(ICONS.chevron, 'cn-icon cn-chevron'), el('span', { text: t('connectors.usage') })]),
        el('div', { className: 'cn-usage-body' }, [usage.element]),
    ]);
    usageDetails.addEventListener('toggle', () => {
        if (usageDetails.open) {
            usage.refresh().catch((error: unknown) => deps.onStatus(errorText(error)));
        }
    });

    // MCP servers: mounted as it is (its inside belongs to mcpSection.ts).
    const mcp = createMcpSection(deps.agents, {
        onStatus: deps.onStatus,
        onChanged: () => {
            deps.onAgentsChanged();
            void loadMcp();
        },
    });
    const mcpMount = el('div', { className: 'cn-mcp-mount', attrs: { 'data-testid': 'cn-mcp' } }, [mcp.element]);
    const mcpFilterEmpty = el('div', { attrs: { hidden: '' } });
    const providersFilterEmpty = el('div', { attrs: { hidden: '' } });
    const agentsRefreshMcp = button(t('connectors.refresh'), { icon: ICONS.refresh, title: t('connectors.refreshTitle'), testid: 'cn-mcp-refresh' });
    agentsRefreshMcp.addEventListener('click', () => void Promise.all([mcp.refresh(), loadMcp()]).catch((error: unknown) => deps.onStatus(errorText(error))));

    // #770: remembered "always" answers. The main process owns them; this lists and revokes.
    const permissions = createPermissionsSection(deps.agentSessions, {
        onStatus: deps.onStatus,
        onChanged: (list) => {
            remembered = rememberedCounts(list);
            renderAgents();
        },
        ...(deps.rememberDecisionsEnabled ? { rememberEnabled: deps.rememberDecisionsEnabled } : {}),
        monogramOf: (ref) => {
            const agent = agents.find((candidate) => candidate.ref === ref);
            return agent && agent.kind === 'acp' ? agentCard(agent).monogram : null;
        },
    });

    // Extensions: a card that opens the Extensions view.
    const openExtensions = button(t('connectors.extensions.open'), { icon: ICONS.arrow, testid: 'cn-open-extensions' });
    openExtensions.addEventListener('click', () => deps.showExtensions());
    const extensionsCard = el('article', { className: 'ui-card cn-card cn-link-card', attrs: { 'aria-labelledby': idOf('ext-title'), 'data-kind': 'extensions' } }, [
        el('header', { className: 'cn-card-head' }, [
            el('span', { className: 'cn-tile', text: 'EX', attrs: { 'aria-hidden': 'true', 'data-kind': 'extensions' } }),
            el('div', { className: 'cn-card-title' }, [
                el('h4', { className: 'cn-card-name', text: t('connectors.extensions.cardTitle'), attrs: { id: idOf('ext-title') } }),
                el('span', { className: 'cn-card-kind', text: 'Open VSX' }),
            ]),
        ]),
        el('p', { className: 'cn-card-text', text: t('connectors.extensions.cardText') }),
        el('div', { className: 'cn-card-actions' }, [openExtensions]),
    ]);

    const sectionList = el('div', { className: 'cn-sections' }, [
        section('agents', [checkAll, addLocal], [agentNotice, localSlot, agentGrid]),
        section('providers', [addProvider], [providers.element, providersFilterEmpty, usageDetails]),
        section('mcp', [agentsRefreshMcp], [mcpMount, mcpFilterEmpty]),
        section('permissions', [], [permissions.element]),
        section('extensions', [], [el('div', { className: 'cn-grid' }, [extensionsCard])]),
    ]);

    // In-page navigation: a column on wide tabs, a strip on narrow ones.
    const navButtons = SECTION_ORDER.map((id) => {
        const count = el('span', { className: 'cn-nav-count', attrs: { 'data-testid': `cn-nav-count-${id}` } });
        navCounts.set(`nav-${id}` as SectionId, count);
        const item = el('button', { className: 'cn-nav-item', attrs: { type: 'button', 'data-section': id } }, [el('span', { className: 'cn-nav-label', text: t(SECTION_TITLES[id]) }), count]);
        item.addEventListener('click', () => goTo(id));
        return item;
    });
    // The section chosen from the nav or a link: near the end of the page it cannot reach the top,
    // and the "scrolled to the bottom" rule below must not light the last entry instead.
    let chosen: SectionId | null = null;
    function goTo(id: SectionId): void {
        chosen = id;
        const target = sections.get(id);
        if (target) {
            // Only the page scrolls: scrollIntoView would also move the editor area when the section cannot reach the top.
            scroller.scrollTo({ top: scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top, behavior: 'smooth' });
        }
        target?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
        markNav(id);
    }
    const nav = el('nav', { className: 'cn-nav', attrs: { 'aria-label': t('connectors.navLabel') } }, navButtons);
    // #855: a narrow page lays the sections out as one sideways-scrolling row with faded edges.
    const navStrip = attachScrollStrip(nav, () => getComputedStyle(nav).flexDirection === 'row');
    for (const node of sectionList.querySelectorAll<HTMLElement>('.cn-section-title')) {
        node.tabIndex = -1;
    }
    function markNav(id: SectionId): void {
        for (const item of navButtons) {
            if (item.dataset['section'] === id) {
                item.setAttribute('aria-current', 'true');
                navStrip.reveal(item);
            } else {
                item.removeAttribute('aria-current');
            }
        }
    }
    markNav('agents');

    const scroller = el('div', { className: 'cn-scroll' }, [
        el('div', { className: 'cn-frame' }, [header, el('div', { className: 'cn-body' }, [nav, sectionList])]),
    ]);
    const element = el('div', { className: 'cn-page', attrs: { 'aria-labelledby': idOf('title'), role: 'region', 'data-testid': 'connectors-view' } }, [scroller]);

    // The section in view lights its nav entry up.
    let scrollFrame = 0;
    for (const type of ['wheel', 'touchstart', 'keydown'] as const) {
        scroller.addEventListener(type, () => {
            chosen = null;
        }, { passive: true });
    }
    scroller.addEventListener('scroll', () => {
        if (scrollFrame) {
            return;
        }
        scrollFrame = requestAnimationFrame(() => {
            scrollFrame = 0;
            const top = scroller.getBoundingClientRect().top + 96;
            let current: SectionId = 'agents';
            for (const [id, node] of sections) {
                if (node.getBoundingClientRect().top <= top) {
                    current = id;
                }
            }
            if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) {
                const picked = chosen ? sections.get(chosen) : undefined;
                const box = scroller.getBoundingClientRect();
                const visible = picked ? picked.getBoundingClientRect().top < box.bottom - 48 : false;
                current = chosen && visible ? chosen : 'extensions';
            }
            markNav(current);
        });
    });

    // ---- Agents -------------------------------------------------------------
    const setupDeps: AgentSetupDeps = {
        api: deps.agentSessions,
        onStatus: deps.onStatus,
        ...(deps.runInTerminal ? { runInTerminal: deps.runInTerminal } : {}),
        refresh: async (probe) => {
            await loadAgents(probe);
            await deps.refreshChatsAgents(false).catch(() => undefined);
        },
        replace: (view) => {
            checking.delete(view.ref);
            agents = agents.map((other) => (other.ref === view.ref ? view : other));
            renderAgents();
            void deps.refreshChatsAgents(false).catch(() => undefined);
        },
        editLocal: (agent) => openLocalForm(agent),
    };

    function closeLocalForm(): void {
        localSlot.replaceChildren();
        addLocal.disabled = false;
    }
    function openLocalForm(editing: AgentView | null): void {
        addLocal.disabled = true;
        const form = localModelForm(editing, {
            api: deps.agentSessions,
            onStatus: deps.onStatus,
            onSaved: () => {
                closeLocalForm();
                void setupDeps.refresh(false);
            },
            onClose: () => {
                closeLocalForm();
                addLocal.focus();
            },
        });
        localSlot.replaceChildren(el('div', { className: 'cn-form-panel', attrs: { role: 'group', 'aria-label': editing ? t('connectors.localForm.edit', { name: editing.name }) : t('connectors.localForm.add') } }, [
            el('p', { className: 'cn-form-title', text: editing ? t('connectors.localForm.edit', { name: editing.name }) : t('connectors.localForm.add') }),
            form,
        ]));
        localSlot.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        form.querySelector<HTMLElement>(editing ? 'input[data-testid="af-local-model"]' : 'button[data-testid="af-local-detect"]')?.focus();
    }

    /** "2 on": Code-XR (always on) and the servers turned on for this agent. */
    function setAgentMcpCount(entry: { count: HTMLElement }, chosen: number): void {
        const total = chosen + 1;
        entry.count.textContent = total === 1 ? t('connectors.agentMcp.countOne') : t('connectors.agentMcp.count', { count: total });
    }

    async function loadAgentMcpCount(ref: string): Promise<void> {
        const entry = agentMcp.get(ref);
        if (!entry || entry.picker) {
            return;
        }
        try {
            const view = await deps.agents.agentMcpServers(ref);
            setAgentMcpCount(entry, view.servers.filter((server) => server.chosen).length);
        } catch {
            entry.count.textContent = '';
        }
    }

    function agentMcpDetails(agent: AgentView): HTMLDetailsElement {
        const existing = agentMcp.get(agent.ref);
        if (existing) {
            return existing.details;
        }
        const count = el('span', { className: 'cn-more-count', attrs: { 'data-testid': 'cn-agent-mcp-count' } });
        const details = el('details', { className: 'cn-card-more', attrs: { 'data-testid': 'cn-agent-mcp' } }, [
            el('summary', { className: 'cn-card-more-summary' }, [
                icon(ICONS.chevron, 'cn-icon cn-chevron'),
                el('span', { text: t('connectors.agentMcp.summary') }),
                count,
            ]),
        ]);
        const entry: { details: HTMLDetailsElement; count: HTMLElement; picker: AgentMcpPicker | null } = { details, count, picker: null };
        agentMcp.set(agent.ref, entry);
        details.addEventListener('toggle', () => {
            if (!details.open) {
                return;
            }
            if (entry.picker) {
                void entry.picker.refresh();
                return;
            }
            const picker = createAgentMcpPicker(deps.agents, agent.ref);
            entry.picker = picker;
            details.append(el('div', { className: 'cn-card-more-body' }, [picker.element]));
            // The count follows the switches (the picker marks each row's data-chosen once the main process answers).
            const recount = (): void => setAgentMcpCount(entry, picker.element.querySelectorAll('.agent-mcp-row[data-chosen="true"]').length);
            new MutationObserver(recount).observe(picker.element, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-chosen'] });
        });
        void loadAgentMcpCount(agent.ref);
        return details;
    }

    /** The MCP servers changed (the panel below): every agent's list and count is read again. */
    function refreshAgentMcp(): void {
        for (const [ref, entry] of agentMcp) {
            if (entry.picker) {
                void entry.picker.refresh();
            } else {
                void loadAgentMcpCount(ref);
            }
        }
    }

    function renderAgents(): void {
        if (agentsError !== null) {
            const retry = button(t('connectors.error.retry'), { className: 'ui-button is-primary is-sm cn-action' });
            retry.addEventListener('click', () => void loadAgents(false));
            agentNotice.replaceChildren(emptyState(t('connectors.error.title'), agentsError, [retry], 'crit', ICONS.alert));
            agentGrid.replaceChildren();
            updateCounts();
            return;
        }
        const acp = acpAgents(agents);
        for (const ref of [...agentMcp.keys()]) {
            if (!acp.some((agent) => agent.ref === ref)) {
                agentMcp.delete(ref);
            }
        }
        const builtins = agents.filter((agent) => agent.kind === 'builtin');
        // #855: the order is the one before a check, so a card does not jump to the end while it is being checked.
        const order = new Map(sortCards(acp.map((agent) => agentCard(agent))).map((card, index) => [card.key, index]));
        const cards = acp.map((agent) => agentCard(agent, checking.has(agent.ref))).sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
        const byKey = new Map(acp.map((agent) => [`agent:${agent.ref}`, agent]));
        const shown = cards.filter((card) => matchesFilter(card.health, filter));
        const nodes = shown.map((card) => {
            const agent = byKey.get(card.key);
            const actions = agent ? withOverflow(agentActions(agent, setupDeps), agent.name) : null;
            const node = connectorCardElement(card, actions ? [actions] : []);
            if (agent) {
                node.dataset['ref'] = agent.ref;
                // #824: the MCP servers this coding agent gets in its chats; #855: once it is installed (a choice for
                // an agent that cannot start yet only makes its card taller).
                if (agent.availability !== 'missing') {
                    node.append(agentMcpDetails(agent));
                }
                const label = rememberedLabel(remembered.get(agent.ref) ?? 0);
                if (label) {
                    // #770: how many "always" answers this agent has, and the way to them.
                    const link = el('button', {
                        className: 'cn-remembered',
                        text: label,
                        attrs: { type: 'button', title: t('connectors.rememberedLink', { name: agent.name }), 'data-testid': 'cn-remembered' },
                    });
                    link.addEventListener('click', () => goTo('permissions'));
                    node.querySelector('.cn-card-head')?.after(link);
                }
            }
            return node;
        });
        if (builtins.length > 0 && filter !== 'attention') {
            const open = button(t('connectors.builtin.open'), { icon: ICONS.arrow });
            open.addEventListener('click', () => deps.showAgentsView());
            nodes.push(connectorCardElement({
                key: 'agent:builtin', kind: 'agent', name: t('connectors.kind.builtin'), monogram: 'XR', kindLabel: 'Code-XR IDE',
                tone: 'idle', statusWord: t('connectors.builtin.count', { count: builtins.length }), health: 'idle',
                description: t('connectors.builtin.text', { names: builtins.map((agent) => agent.name).join(', ') }), facts: [],
            }, [open]));
        }
        agentGrid.replaceChildren(...nodes);
        if (acp.length === 0) {
            const add = button(t('connectors.addLocal'), { className: 'ui-button is-primary is-sm cn-action', icon: ICONS.plus });
            add.addEventListener('click', () => openLocalForm(null));
            agentNotice.replaceChildren(emptyState(t('connectors.empty.agentsTitle'), t('connectors.empty.agentsText'), [add], 'normal', ICONS.plug));
        } else if (shown.length === 0) {
            agentNotice.replaceChildren(filterEmpty());
        } else {
            agentNotice.replaceChildren();
        }
        updateCounts();
    }

    async function loadAgents(probe = false): Promise<void> {
        try {
            agents = await deps.agentSessions.listAgents();
            agentsError = null;
        } catch (error) {
            agentsError = errorText(error);
        }
        if (disposed) {
            return;
        }
        renderAgents();
        // The Permissions cards show each agent's own tile and name: draw them again with the list just read.
        void permissions.refresh();
        if (probe) {
            await probeAll();
        }
    }

    async function probeAll(): Promise<void> {
        const targets = acpAgents(agents).filter((agent) => agent.availability !== 'missing');
        for (const agent of targets) {
            checking.add(agent.ref);
        }
        checkAll.disabled = targets.length > 0;
        setCheckAllLabel(targets.length > 0);
        renderAgents();
        await Promise.all(targets.map((agent) => deps.agentSessions.probeAgent(agent.ref).then((view) => {
            agents = agents.map((other) => (other.ref === view.ref ? view : other));
        }).catch((error: unknown) => deps.onStatus(`${agent.name}: ${errorText(error)}`)).finally(() => {
            checking.delete(agent.ref);
            if (!disposed) {
                renderAgents();
            }
        })));
        checkAll.disabled = false;
        setCheckAllLabel(false);
        void deps.refreshChatsAgents(false).catch(() => undefined);
    }

    /** #855: the button says the probes are running, not only greys out. */
    function setCheckAllLabel(busy: boolean): void {
        const label = checkAll.querySelector('span');
        if (label) {
            label.textContent = busy ? t('connectors.checking') : t('connectors.checkAll');
        }
        checkAll.toggleAttribute('aria-busy', busy);
    }

    // ---- MCP and providers: counts and filter over their own markup ----------
    async function loadMcp(): Promise<void> {
        try {
            mcpServers = await deps.agents.listMcpServers();
        } catch {
            mcpServers = [];
        }
        if (!disposed) {
            applyFilter();
            refreshAgentMcp();
        }
    }

    function applyFilter(): void {
        // Providers: each card says its health.
        const providerCards = [...providers.element.querySelectorAll<HTMLElement>('.cn-card[data-health]')];
        let providersShown = 0;
        for (const card of providerCards) {
            const shown = matchesFilter(card.dataset['health'] as ConnectorHealth, filter);
            card.hidden = !shown;
            providersShown += shown ? 1 : 0;
        }
        setFilterEmpty(providersFilterEmpty, providerCards.length > 0 && providersShown === 0);
        // MCP: the rows of mcpSection.ts carry their server's id; the health comes from the list read here.
        const health = mcpHealth(mcpServers);
        const rows = [...mcpMount.querySelectorAll<HTMLElement>('[data-mcp-id]')];
        let mcpShown = 0;
        for (const row of rows) {
            const shown = matchesFilter(health.get(row.dataset['mcpId'] ?? '') ?? 'idle', filter);
            row.hidden = !shown;
            mcpShown += shown ? 1 : 0;
        }
        setFilterEmpty(mcpFilterEmpty, rows.length > 0 && mcpShown === 0);
        updateCounts();
    }

    function setFilterEmpty(slot: HTMLElement, empty: boolean): void {
        slot.hidden = !empty;
        slot.replaceChildren(...(empty ? [filterEmpty()] : []));
    }

    function filterEmpty(): HTMLElement {
        const all = button(t('connectors.empty.showAll'));
        all.addEventListener('click', () => setFilter('all'));
        return emptyState(t('connectors.empty.filterTitle'), filter === 'connected' ? t('connectors.empty.filterConnected') : t('connectors.empty.filterAttention'), [all], 'quiet', ICONS.filter);
    }

    /**
     * #855: the summary as a dot and a word per part (never colour alone), the
     * text unchanged ("3 connected · 1 needs attention"). The attention part is
     * a button: it shows only what needs the person.
     */
    let summaryKey = '';
    function renderSummary(all: ReturnType<typeof summarize>): void {
        summary.dataset['attention'] = String(all.attention);
        // Drawn again only when it says something else: a live region that is rewritten is read out again.
        const key = `${all.connected}/${all.attention}/${filter}`;
        if (key === summaryKey) {
            return;
        }
        summaryKey = key;
        const part = (tone: 'ok' | 'warn' | 'idle', text: string): HTMLElement => el('span', { className: 'cn-summary-part', attrs: { 'data-tone': tone } }, [
            el('span', { className: `ui-dot is-${tone}`, attrs: { 'aria-hidden': 'true' } }),
            el('span', { text }),
        ]);
        if (all.connected === 0 && all.attention === 0) {
            summary.replaceChildren(part('idle', summaryText(all)));
            return;
        }
        const connected = all.connected === 1 ? t('connectors.summaryConnectedOne') : t('connectors.summaryConnected', { count: all.connected });
        const nodes: HTMLElement[] = [part(all.connected > 0 ? 'ok' : 'idle', connected)];
        if (all.attention > 0) {
            const text = all.attention === 1 ? t('connectors.summaryAttentionOne') : t('connectors.summaryAttentionMany', { count: all.attention });
            const show = el('button', {
                className: 'cn-summary-part cn-summary-link',
                attrs: { type: 'button', 'data-tone': 'warn', title: t('connectors.summaryShowAttention'), 'data-testid': 'cn-summary-attention', 'aria-pressed': String(filter === 'attention') },
            }, [el('span', { className: 'ui-dot is-warn', attrs: { 'aria-hidden': 'true' } }), el('span', { text })]);
            show.addEventListener('click', () => {
                setFilter(filter === 'attention' ? 'all' : 'attention');
                // The summary is drawn again: focus stays on its button (or the chip of the filter now on).
                (summary.querySelector<HTMLElement>('[data-testid="cn-summary-attention"]') ?? filterButtons.find((chip) => chip.dataset['filter'] === filter))?.focus();
            });
            nodes.push(el('span', { className: 'cn-summary-sep', text: ' · ', attrs: { 'aria-hidden': 'true' } }), show);
        }
        summary.replaceChildren(...nodes);
    }

    function updateCounts(): void {
        const agentHealths = acpAgents(agents).map((agent) => agentCard(agent, checking.has(agent.ref)).health);
        const providerHealths = [...providers.element.querySelectorAll<HTMLElement>('.cn-card[data-health]')].map((card) => card.dataset['health'] as ConnectorHealth);
        const mcpHealths = mcpServers.map((server) => mcpHealth([server]).get(server.id) ?? 'idle');
        const all = summarize([...agentHealths, ...providerHealths, ...mcpHealths]);
        renderSummary(all);
        const counts: Record<SectionId, ConnectorHealth[]> = { agents: agentHealths, providers: providerHealths, mcp: mcpHealths, permissions: [], extensions: [] };
        for (const id of ['agents', 'providers', 'mcp'] as const) {
            const list = counts[id];
            const attention = list.filter((health) => health === 'attention').length;
            for (const node of [navCounts.get(id), navCounts.get(`nav-${id}` as SectionId)]) {
                if (!node) {
                    continue;
                }
                node.textContent = list.length > 0 ? String(list.length) : '';
                node.dataset['attention'] = String(attention > 0);
                node.title = summaryText(summarize(list));
            }
        }
        // Permissions: a plain count, nothing in it "needs attention".
        let total = 0;
        for (const count of remembered.values()) {
            total += count;
        }
        for (const node of [navCounts.get('permissions'), navCounts.get('nav-permissions' as SectionId)]) {
            if (node) {
                node.textContent = total > 0 ? String(total) : '';
                node.dataset['attention'] = 'false';
                node.title = rememberedLabel(total) ?? '';
            }
        }
    }

    // The two mounted sections redraw themselves after an edit: filter and count again.
    let countsFrame = 0;
    function scheduleCounts(): void {
        if (countsFrame || disposed) {
            return;
        }
        countsFrame = requestAnimationFrame(() => {
            countsFrame = 0;
            applyFilter();
        });
    }
    const observer = new MutationObserver(() => scheduleCounts());
    observer.observe(providers.element, { childList: true, subtree: true });
    observer.observe(mcpMount, { childList: true, subtree: true });

    function setFilter(next: ConnectorFilter): void {
        filter = next;
        try {
            localStorage.setItem(FILTER_KEY, next);
        } catch {
            // A preference only.
        }
        for (const chip of filterButtons) {
            chip.setAttribute('aria-pressed', String(chip.dataset['filter'] === next));
        }
        element.dataset['filter'] = next;
        renderAgents();
        applyFilter();
    }
    element.dataset['filter'] = filter;

    async function reloadAll(probe = false): Promise<void> {
        refreshAll.disabled = true;
        try {
            await Promise.all([
                loadAgents(probe),
                providers.refresh().catch((error: unknown) => deps.onStatus(errorText(error))),
                mcp.refresh().catch((error: unknown) => deps.onStatus(errorText(error))),
                loadMcp(),
                usageDetails.open ? usage.refresh().catch(() => undefined) : Promise.resolve(),
            ]);
        } finally {
            refreshAll.disabled = false;
            applyFilter();
        }
    }

    const offMessages = deps.agentSessions.onMessage((message) => {
        if (message.kind === 'agents-changed' && !disposed) {
            void loadAgents(false);
        } else if (message.kind === 'decisions-changed' && !disposed) {
            void permissions.refresh();
        }
    });

    renderAgents();

    return {
        element,
        onShow(): void {
            // Read again each time the tab comes back: the Chats and Agents views may have changed things meanwhile.
            void reloadAll(false);
        },
        dispose(): void {
            disposed = true;
            navStrip.dispose();
            observer.disconnect();
            offMessages();
            if (countsFrame) {
                cancelAnimationFrame(countsFrame);
            }
        },
    };
}

/** An empty or error state: what happened, what to do, and the button that does it. */
function emptyState(title: string, text: string, actions: readonly HTMLElement[], tone: 'normal' | 'crit' | 'quiet' = 'normal', glyph?: string): HTMLElement {
    return el('div', { className: `ui-empty cn-empty${tone === 'crit' ? ' is-error' : ''}`, attrs: { 'data-tone': tone, ...(tone === 'crit' ? { role: 'alert' } : {}) } }, [
        // #855: every empty and error state of the page carries the same glyph tile.
        ...(glyph ? [el('span', { className: 'ui-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon(glyph)])] : []),
        el('p', { className: 'ui-empty-title', text: title }),
        el('p', { className: 'ui-empty-text', text }),
        ...(actions.length > 0 ? [el('div', { className: 'ui-empty-actions' }, [...actions])] : []),
    ]);
}
