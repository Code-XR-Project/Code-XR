import { el, icon } from '../dom.ts';
import { t } from '../../shared/i18n/i18n.ts';
import type { AgentSessionsApi, AgentView, ProjectSessions } from '../../shared/agentSession.ts';
import { agentActions, type AgentSetupDeps } from './agentSetup.ts';
import { agentGroups, hubConnection, hubSummary, monogram, recentChats, type RecentChat } from './agentHubModel.ts';
import { shortTime, statusLabel } from './sessionsModel.ts';

/**
 * #1095 (epic #1093): the Agents home. The IDE opens on the person's agents,
 * not on a file: every agent grouped by the company behind it, with its
 * connection (installed, signed in, version, chat sync) and the one thing
 * to do next, a check of every connection at once, and the latest chats of
 * every agent. Editing files stays one tab away.
 *
 * The same element is drawn in the editor area's welcome (before any tab
 * opens) and in the `agents:home` tab; each instance follows the Chats
 * view's agents and projects.
 */

export interface AgentsHomeDeps {
    readonly api: Pick<AgentSessionsApi, 'probeAgent'>;
    /** The agents as the Chats view read them, and when they change. */
    agents(): readonly AgentView[];
    onAgentsChange(listener: (agents: readonly AgentView[]) => void): void;
    projects(): readonly ProjectSessions[];
    onProjectsChange(listener: (projects: readonly ProjectSessions[]) => void): void;
    /** Install, sign in, check... the same actions as the Chats view's rows. */
    readonly setup: AgentSetupDeps;
    newChat(agentRef: string): void;
    openChat(chat: RecentChat): void;
    showChats(): void;
    hasFolder(): boolean;
    openFolder(): void;
    openBuiltinAgents?(): void;
    addLocalModel?(): void;
    openConnectors?(): void;
}

export interface AgentsHome {
    readonly element: HTMLElement;
    render(): void;
    /** Starts every installed agent once; resolves when all answered. */
    checkAll(): Promise<void>;
    dispose(): void;
}

const ICONS = {
    chat: 'M4 5h16v11H9l-5 4z',
    refresh: 'M20 12a8 8 0 1 1-3-6.2M20 4v5h-5',
    chevron: 'M9 6l6 6-6 6',
    folder: 'M3 6h7l2 2h9v11H3z',
} as const;

/** Every home on screen checks through the same set, so two homes never probe twice. */
const checking = new Set<string>();
const homes = new Set<AgentsHome>();

export function createAgentsHome(deps: AgentsHomeDeps): AgentsHome {
    /** The cards opened to show their set-up actions, by ref (kept across redraws). */
    const opened = new Set<string>();
    let bodyIds = 0;

    const summaryBadge = el('span', { className: 'ui-badge ah-summary', attrs: { 'data-testid': 'ah-summary' } });
    const checkButton = el('button', { className: 'ui-button', attrs: { type: 'button', title: t('agentHub.home.checkAllTitle'), 'data-testid': 'ah-check-all' } }, [icon(ICONS.refresh), el('span', { text: t('agentHub.home.checkAll') })]);
    checkButton.addEventListener('click', () => void home.checkAll());
    const head = el('header', { className: 'ah-head' }, [
        el('div', { className: 'ah-heading' }, [
            el('p', { className: 'ah-kicker', text: t('agentHub.home.kicker') }),
            el('h1', { className: 'ah-title', text: t('agentHub.home.title') }),
            el('p', { className: 'ah-subtitle', text: t('agentHub.home.subtitle') }),
        ]),
        el('div', { className: 'ah-head-actions' }, [summaryBadge, checkButton]),
    ]);
    const folderButton = el('button', { className: 'ui-button is-primary is-sm', attrs: { type: 'button', 'data-testid': 'ah-open-folder' } }, [icon(ICONS.folder), el('span', { text: t('agentHub.home.openFolder') })]);
    folderButton.addEventListener('click', () => deps.openFolder());
    const folderNote = el('div', { className: 'ah-folder-note', attrs: { hidden: '', 'data-testid': 'ah-no-folder' } }, [el('p', { text: t('agentHub.home.noFolder') }), folderButton]);
    const groups = el('div', { className: 'ah-groups', attrs: { role: 'region', 'aria-label': t('agentHub.home.agentsLabel'), 'data-testid': 'ah-groups' } });
    const links = el('div', { className: 'ah-links' });
    const recentList = el('ul', { className: 'ah-recent-list', attrs: { 'data-testid': 'ah-recent' } });
    const allChats = el('button', { className: 'ui-button is-ghost is-sm', text: t('agentHub.home.allChats'), attrs: { type: 'button' } });
    allChats.addEventListener('click', () => deps.showChats());
    const recent = el('section', { className: 'ah-recent' }, [
        el('div', { className: 'ah-section-head' }, [el('h2', { className: 'ah-section-title', text: t('agentHub.home.recent') }), allChats]),
        recentList,
    ]);
    const element = el('section', { className: 'agents-home', attrs: { 'data-testid': 'agents-home' } }, [
        head,
        folderNote,
        groups,
        links,
        recent,
        el('p', { className: 'ah-files-note', text: t('agentHub.home.filesNote') }),
    ]);

    function card(agent: AgentView): HTMLElement {
        const view = hubConnection(agent, checking.has(agent.ref));
        const setup = agentActions(agent, deps.setup);
        const bodyId = `ah-card-body-${bodyIds++}`;
        const body = el('div', { className: 'ah-card-body', attrs: { id: bodyId } }, [
            ...(agent.detail && view.state !== 'not-installed' ? [] : [el('p', { className: 'ah-card-about', text: agent.description })]),
            setup,
        ]);
        body.hidden = !opened.has(agent.ref);
        const more = el('button', {
            className: 'ui-button is-ghost is-sm ah-more',
            attrs: { type: 'button', 'aria-expanded': String(!body.hidden), 'aria-controls': bodyId, title: t('agentHub.home.setupTitle', { agent: agent.name }) },
        }, [el('span', { text: t('agentHub.home.setup') }), icon(ICONS.chevron, 'ah-more-chevron')]);
        const setOpen = (open: boolean): void => {
            body.hidden = !open;
            more.setAttribute('aria-expanded', String(open));
            if (open) {
                opened.add(agent.ref);
            } else {
                opened.delete(agent.ref);
            }
        };
        more.addEventListener('click', () => setOpen(body.hidden));
        const primary = primaryButton(agent, view.action, view.label, setup, () => setOpen(true));
        return el('li', { className: 'ah-card ui-card', attrs: { 'data-state': view.state, 'data-ref': agent.ref, 'data-testid': 'ah-card' } }, [
            el('div', { className: 'ah-card-top' }, [
                el('span', { className: 'ah-monogram', text: monogram(agent.name), attrs: { 'aria-hidden': 'true' } }),
                el('div', { className: 'ah-card-name' }, [
                    el('h3', { className: 'ah-card-title', text: agent.name }),
                    el('p', { className: 'ah-card-detail', text: view.detail, attrs: { title: view.detail } }),
                ]),
                el('span', { className: `ui-badge ah-state is-${view.tone}`, attrs: { 'data-testid': 'ah-state' } }, [
                    el('span', { className: `ui-dot is-${view.tone}`, attrs: { 'aria-hidden': 'true' } }),
                    el('span', { text: view.label }),
                ]),
            ]),
            el('div', { className: 'ah-card-actions' }, [...(primary ? [primary] : []), more]),
            body,
        ]);
    }

    /** The one action a card offers first; Install and Sign in press the matching set-up button and open the card. */
    function primaryButton(agent: AgentView, action: string, label: string, setup: HTMLElement, open: () => void): HTMLButtonElement | null {
        const button = (text: string, testId: string): HTMLButtonElement => el('button', { className: 'ui-button is-sm', text, attrs: { type: 'button', 'data-testid': testId } });
        switch (action) {
            case 'new-chat': {
                const chat = el('button', { className: 'ui-button is-primary is-sm', attrs: { type: 'button', title: t('agentHub.home.newChatTitle', { agent: agent.name }), 'data-testid': 'ah-new-chat' } }, [icon(ICONS.chat), el('span', { text: t('agentHub.home.newChat') })]);
                chat.disabled = !deps.hasFolder();
                chat.addEventListener('click', () => deps.newChat(agent.ref));
                return chat;
            }
            case 'install':
            case 'sign-in': {
                const target = action === 'install'
                    ? setup.querySelector<HTMLButtonElement>('.af-install-button')
                    : setup.querySelector<HTMLButtonElement>('.af-agent-actions > button');
                if (!target) {
                    return null;
                }
                const proxy = el('button', { className: 'ui-button is-primary is-sm', text: target.textContent ?? label, attrs: { type: 'button', title: target.title, 'data-testid': `ah-${action}` } });
                proxy.addEventListener('click', () => {
                    open();
                    target.click();
                });
                return proxy;
            }
            case 'check': {
                const busy = button(t('agentHub.state.checking'), 'ah-checking');
                busy.disabled = true;
                return busy;
            }
            default:
                return null;
        }
    }

    function renderGroups(): void {
        const agents = deps.agents();
        groups.replaceChildren(...agentGroups(agents).map((group) => el('section', { className: 'ah-group', attrs: { 'data-company': group.company } }, [
            el('h2', { className: 'ah-group-title', text: group.label }),
            el('ul', { className: 'ah-cards' }, group.agents.map(card)),
        ])));
        const builtins = agents.filter((agent) => agent.kind === 'builtin');
        const link = (text: string, run: () => void): HTMLButtonElement => {
            const button = el('button', { className: 'ui-button is-ghost is-sm', text, attrs: { type: 'button' } });
            button.addEventListener('click', run);
            return button;
        };
        links.replaceChildren(
            ...(deps.addLocalModel ? [link(t('agentHub.home.addLocal'), deps.addLocalModel)] : []),
            ...(deps.openConnectors ? [link(t('agentHub.home.connectors'), deps.openConnectors)] : []),
            ...(builtins.length && deps.openBuiltinAgents ? [link(`${t('agentHub.home.ideAgents')} (${builtins.length})`, deps.openBuiltinAgents)] : []),
        );
        const summary = hubSummary(agents, checking);
        summaryBadge.hidden = summary === null;
        summaryBadge.textContent = summary?.text ?? '';
        summaryBadge.className = `ui-badge ah-summary${summary ? ` is-${summary.summary.tone === 'idle' || summary.summary.tone === 'busy' ? 'accent' : summary.summary.tone}` : ''}`;
        checkButton.disabled = checking.size > 0 || !agents.some((agent) => agent.kind === 'acp' && agent.availability !== 'missing');
        folderNote.hidden = deps.hasFolder();
    }

    function renderRecent(): void {
        const now = Date.now();
        const chats = recentChats(deps.projects());
        recentList.replaceChildren(...(chats.length === 0
            ? [el('li', { className: 'ah-recent-empty', text: t('agentHub.home.recentEmpty') })]
            : chats.map((chat) => {
                const row = el('button', { className: 'ah-recent-row', attrs: { type: 'button', 'data-testid': 'ah-recent-row' } }, [
                    el('span', { className: `ui-dot ah-recent-dot is-${chat.session.status === 'error' ? 'crit' : chat.session.status === 'awaiting' ? 'warn' : chat.session.status === 'running' ? 'busy' : 'idle'}`, attrs: { 'aria-hidden': 'true' } }),
                    el('span', { className: 'ah-recent-title', text: chat.session.title }),
                    el('span', { className: 'ah-recent-meta', text: `${chat.session.agentName} · ${chat.project.name} · ${statusLabel(chat.session)}` }),
                    el('span', { className: 'ah-recent-time', text: shortTime(chat.session.updatedAt, now) }),
                ]);
                row.addEventListener('click', () => deps.openChat(chat));
                return el('li', {}, [row]);
            })));
    }

    const home: AgentsHome = {
        element,
        render(): void {
            renderGroups();
            renderRecent();
        },
        async checkAll(): Promise<void> {
            const targets = deps.agents().filter((agent) => agent.kind === 'acp' && agent.availability !== 'missing' && !checking.has(agent.ref));
            for (const agent of targets) {
                checking.add(agent.ref);
            }
            renderAll();
            checkButton.querySelector('span')?.replaceChildren(t('agentHub.home.checking'));
            await Promise.all(targets.map((agent) => deps.api.probeAgent(agent.ref)
                .then((view) => {
                    checking.delete(agent.ref);
                    deps.setup.replace(view);
                })
                .catch(() => undefined)
                .finally(() => {
                    checking.delete(agent.ref);
                    renderAll();
                })));
            for (const each of homes) {
                each.element.querySelector('[data-testid="ah-check-all"] span')?.replaceChildren(t('agentHub.home.checkAll'));
            }
        },
        dispose(): void {
            homes.delete(home);
        },
    };
    homes.add(home);
    deps.onAgentsChange(() => {
        if (homes.has(home)) {
            renderGroups();
        }
    });
    deps.onProjectsChange(() => {
        if (homes.has(home)) {
            renderRecent();
        }
    });
    home.render();
    return home;
}

function renderAll(): void {
    for (const home of homes) {
        home.render();
    }
}
