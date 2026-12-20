import {
    agentConnectionView, agentCompany, groupByCompany, summarizeConnections, summaryText,
    type AgentCompanyId, type AgentConnectionSummary, type AgentConnectionText, type AgentConnectionView,
} from '@codexr/core/agent-connections/agentConnections';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AgentView, ChatConnectionView, ProjectSessions, SessionSummary } from '../../shared/agentSession.ts';

/**
 * #1093: what the Agents home, the Chats view's agent rows, the status bar
 * and a chat header show about the agents' connections, built from the
 * shared model (`@codexr/core/agent-connections`) in the IDE's language.
 * Pure: no DOM.
 */

/** The model's words in the IDE's language. */
export function connectionWords(): AgentConnectionText {
    return {
        'not-installed': t('agentHub.state.notInstalled'),
        'not-checked': t('agentHub.state.notChecked'),
        checking: t('agentHub.state.checking'),
        connected: t('agentHub.state.connected'),
        'needs-sign-in': t('agentHub.state.needsSignIn'),
        error: t('agentHub.state.error'),
        version: t('agentHub.detail.version'),
        apiKey: t('agentHub.detail.apiKey'),
        signedIn: t('agentHub.detail.signedIn'),
        syncOn: t('agentHub.detail.syncOn'),
        syncOff: t('agentHub.detail.syncOff'),
        notChecked: t('agentHub.detail.notChecked'),
        notInstalled: t('agentHub.detail.notInstalled'),
    };
}

/** The connection of one agent as the IDE knows it (`checking` while a probe of it runs). */
export function hubConnection(agent: AgentView, checking = false, words: AgentConnectionText = connectionWords()): AgentConnectionView {
    const sync = agent.chatSync && agent.chatSync.verdict !== 'not-possible' ? agent.chatSync.enabled : undefined;
    return agentConnectionView({
        preset: agent.preset,
        kind: agent.kind,
        local: agent.local !== undefined,
        availability: checking && agent.availability !== 'missing' ? 'checking' : agent.availability,
        detail: agent.detail,
        version: agent.installedVersion,
        keySaved: agent.keySaved === true || agent.local?.hasKey === true,
        syncOn: sync,
    }, words);
}

export function companyOf(agent: AgentView): AgentCompanyId {
    return agentCompany({ preset: agent.preset, kind: agent.kind, local: agent.local !== undefined });
}

const COMPANY_KEYS: Readonly<Record<AgentCompanyId, MessageKey>> = {
    anthropic: 'agentHub.company.anthropic',
    openai: 'agentHub.company.openai',
    google: 'agentHub.company.google',
    local: 'agentHub.company.local',
    custom: 'agentHub.company.custom',
    builtin: 'agentHub.company.builtin',
};

export function companyLabel(id: AgentCompanyId): string {
    return t(COMPANY_KEYS[id]);
}

/** The ACP agents (chats run on them) grouped by company; the IDE's own agents are one row of their own. */
export function agentGroups(agents: readonly AgentView[]): { readonly company: AgentCompanyId; readonly label: string; readonly agents: readonly AgentView[] }[] {
    return groupByCompany(agents.filter((agent) => agent.kind === 'acp'), companyOf)
        .map((group) => ({ company: group.company.id, label: companyLabel(group.company.id), agents: group.agents }));
}

/** The summary of the ACP agents for the status bar, or null when none is set up (nothing to say). */
export function hubSummary(agents: readonly AgentView[], checking: ReadonlySet<string> = new Set()): { readonly summary: AgentConnectionSummary; readonly text: string } | null {
    const words = connectionWords();
    const states = agents.filter((agent) => agent.kind === 'acp').map((agent) => hubConnection(agent, checking.has(agent.ref), words).state);
    const summary = summarizeConnections(states);
    if (summary.connected + summary.notChecked + summary.needsSignIn + summary.failing + summary.checking === 0) {
        return null;
    }
    return {
        summary,
        text: summaryText(summary, {
            none: t('agentHub.summary.none'),
            connected: t('agentHub.summary.connected'),
            notChecked: t('agentHub.summary.notChecked'),
            needsSignIn: t('agentHub.summary.needsSignIn'),
            failing: t('agentHub.summary.failing'),
            checking: t('agentHub.summary.checking'),
        }),
    };
}

export interface RecentChat {
    readonly project: ProjectSessions;
    readonly session: SessionSummary;
}

/** The latest chats across every agent and project, newest first. */
export function recentChats(projects: readonly ProjectSessions[], limit = 6): RecentChat[] {
    return projects
        .flatMap((project) => project.sessions.map((session) => ({ project, session })))
        .sort((a, b) => (a.session.updatedAt < b.session.updatedAt ? 1 : a.session.updatedAt > b.session.updatedAt ? -1 : 0))
        .slice(0, Math.max(0, limit));
}

/** #1096: the chat header's connection words and tone; null when there is nothing to show (not started yet). */
export function chatConnectionLabel(connection: ChatConnectionView | undefined): { readonly text: string; readonly tone: 'ok' | 'busy' | 'warn' | 'crit' } | null {
    switch (connection?.state) {
        case 'connecting': return { text: t('agentHub.conn.connecting'), tone: 'busy' };
        case 'connected': return { text: t('agentHub.conn.connected'), tone: 'ok' };
        case 'reconnecting': return { text: t('agentHub.conn.reconnecting', { attempt: connection.attempt, of: connection.of }), tone: 'warn' };
        case 'disconnected': return { text: t('agentHub.conn.disconnected'), tone: 'crit' };
        default: return null;
    }
}

/** #1096: the line above the composer while the agent is not connected; null while it is (or not started). */
export function chatConnectionBanner(connection: ChatConnectionView | undefined, agent: string): { readonly text: string; readonly reconnect: boolean } | null {
    if (connection?.state === 'reconnecting') {
        return { text: t('agentHub.conn.reconnectingBanner', { agent, attempt: connection.attempt, of: connection.of }), reconnect: false };
    }
    if (connection?.state === 'disconnected') {
        const text = connection.reason
            ? t('agentHub.conn.bannerReason', { agent, reason: connection.reason })
            : t('agentHub.conn.banner', { agent });
        return { text: `${text} ${t('agentHub.conn.bannerHint')}`, reconnect: true };
    }
    return null;
}

/** Two letters for an agent's neutral monogram ("Claude Code" CC, "Codex" CO): no vendor logos are drawn. */
export function monogram(name: string): string {
    const words = name.split(/[\s\-_]+/).filter(Boolean);
    const letters = words.length > 1 ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}` : (words[0] ?? '?').slice(0, 2);
    return letters.slice(0, 2).toUpperCase();
}
