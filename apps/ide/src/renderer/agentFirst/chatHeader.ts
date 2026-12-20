import type { AgentSessionState, ChatSyncAgentView } from '../../shared/agentSession.ts';
import { el, icon } from '../dom.ts';
import { showContextMenu } from '../contextMenu.ts';
import { getLocale, t } from '../../shared/i18n/i18n.ts';
import { formatAgentCost } from '@codexr/core/agent-prompts/agentActivity';
import { createWorktreeBar } from './worktreeBar.ts';
import { branchLabel, branchTitle } from './worktreeModel.ts';
import { formatTokens } from './chatModel.ts';
import { contextWarning } from './contextModel.ts';
import { createContextInspector } from './contextInspector.ts';
import { chatConnectionBanner, chatConnectionLabel } from './agentHubModel.ts';
import { openInEntries } from './openInModel.ts';
import type { ChatViewDeps } from './chatView.ts';
import { errorText } from '../../shared/errorText.ts';

const ICONS = {
    changes: 'M6 3v12M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM18 9a3 3 0 1 0 0-6a3 3 0 1 0 0 6zM18 9c0 6-12 3-12 6',
    branch: 'M6 3v12M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM18 9a3 3 0 1 0 0-6a3 3 0 1 0 0 6zM18 9c0 4-4 5-12 6',
    flow: 'M3 19h18M6 19v-5M10 19V9M14 19v-7M18 19V6M6 14l4-5 4 3 4-6',
    openIn: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    more: 'M5 11h2v2H5zM11 11h2v2h-2zM17 11h2v2h-2z',
} as const;

/**
 * #511: a header button. Below ~640px of chat width (a container query in
 * agentFirst.css) only its icon shows, so it always carries its label as
 * `aria-label`, and a `title` for the pointer.
 */
function headerButton(path: string, label: string, title: string, attrs: Record<string, string>, quiet = true): HTMLButtonElement {
    return el('button', { className: quiet ? 'af-header-button is-quiet' : 'af-header-button', attrs: { type: 'button', 'aria-label': label, title, ...attrs } }, [
        icon(path),
        el('span', { className: 'af-header-label', text: label }),
    ]);
}

function setHeaderLabel(button: HTMLButtonElement, label: string, title: string): void {
    button.setAttribute('aria-label', label);
    button.title = title;
    button.lastElementChild!.textContent = label;
}

function statusText(state: AgentSessionState): string {
    switch (state.status) {
        case 'idle':
            return t('chat.status.idle');
        case 'running':
            return t('chat.status.running');
        case 'awaiting':
            return t('chat.status.awaiting');
        case 'error':
            return t('chat.status.error');
    }
}

export interface ChatHeader {
    readonly element: HTMLElement;
    /** AF12: the bar under the header of a chat with its own worktree. */
    readonly worktreeBar: HTMLElement;
    /** #1096: the line above the composer while the chat's agent is not connected. */
    readonly connectionBanner: HTMLElement;
    update(current: AgentSessionState): void;
    dispose(): void;
}

/**
 * The header of a chat: its title, agent, branch and status, the context meter,
 * and what the person does with the chat as a whole (Worktree, Open in, Agent
 * Flow, export, review of the changes). `state` answers the chat as it is now.
 */
export function createChatHeader(sessionId: string, deps: ChatViewDeps, state: () => AgentSessionState | null): ChatHeader {
    const title = el('h2', { className: 'af-chat-title', text: t('chat.title') });
    const agentLabel = el('span', { className: 'af-chat-agent muted' });
    const statusPill = el('span', { className: 'af-status-pill', attrs: { 'data-testid': 'af-chat-status' } });
    // #1096: how the chat's agent is connected (nothing until it first starts).
    const connectionChip = el('span', { className: 'af-conn-chip', attrs: { hidden: '', 'data-testid': 'af-chat-connection' } });
    const connectionText = el('span', { className: 'af-conn-text' });
    const reconnectButton = el('button', { className: 'ui-button is-sm', text: t('agentHub.conn.reconnect'), attrs: { type: 'button', 'data-testid': 'af-chat-reconnect' } });
    const connectionBanner = el('div', { className: 'af-conn-banner', attrs: { role: 'status', hidden: '', 'data-testid': 'af-chat-connection-banner' } }, [
        el('span', { className: 'ui-dot is-crit af-conn-banner-dot', attrs: { 'aria-hidden': 'true' } }),
        connectionText,
        reconnectButton,
    ]);
    reconnectButton.addEventListener('click', () => {
        reconnectButton.disabled = true;
        deps.api.reconnect(sessionId)
            .catch((error: unknown) => deps.onStatus(t('agentHub.conn.failed', { reason: errorText(error) })))
            .finally(() => {
                reconnectButton.disabled = false;
            });
    });
    const changesButton = headerButton(ICONS.changes, t('chat.changes'), t('chat.changes'), { hidden: '', 'data-testid': 'af-chat-changes' }, false);
    changesButton.addEventListener('click', () => {
        const current = state();
        if (current) {
            deps.openChanges?.(current);
        }
    });
    // #944: the meter is a button: it opens the context inspector (instruction files, MCP servers, attachments).
    const usageMeter = el('button', { className: 'af-usage muted', attrs: { type: 'button', hidden: '', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-testid': 'af-chat-usage' } });
    const inspector = createContextInspector({
        load: () => deps.api.contextFiles(sessionId),
        state,
        openFile: (path) => deps.openFile(path),
        copy: (text) => deps.copy(text),
        onStatus: (message) => deps.onStatus(message),
    });
    usageMeter.addEventListener('click', () => inspector.toggle(usageMeter));
    // AF12: the branch of a chat that runs in its own worktree, and its Worktree bar.
    const branchBadge = el('span', { className: 'af-badge af-branch', attrs: { hidden: '', 'data-testid': 'af-chat-branch' } });
    const worktreeBar = createWorktreeBar(sessionId, { api: deps.api, onStatus: deps.onStatus });
    const worktreeButton = headerButton(ICONS.branch, t('chat.worktree'), t('chat.worktreeTitle'), { hidden: '', 'aria-expanded': 'false', 'data-testid': 'af-chat-worktree' });
    worktreeButton.addEventListener('click', () => {
        worktreeBar.toggle();
        worktreeButton.setAttribute('aria-expanded', String(worktreeBar.isOpen));
    });
    // Agent Flow (#319): the chat on the table of the project's XR scene.
    const watchButton = headerButton(ICONS.flow, t('chat.watchXr'), t('chat.watchXrTitle'), { 'data-testid': 'af-chat-watch-xr' });
    watchButton.addEventListener('click', () => {
        watchButton.disabled = true;
        deps.api.watchInXr(sessionId)
            .then(({ scenes }) => {
                deps.onStatus(scenes > 0 ? t('chat.watchXrFollowing') : t('chat.watchXrNoScene'));
            })
            .catch((error: unknown) => deps.onStatus(errorText(error)))
            .finally(() => {
                watchButton.disabled = false;
            });
    });
    // #984: opening the chat's claude.ai link says what happened, and when no browser takes it (a
    // machine with no default browser, or a launcher that fails) it points at Copy link instead of
    // showing the launcher's raw error.
    const openChatLink = (url: string): void => {
        void Promise.resolve()
            .then(() => deps.openLink?.(url))
            .then(() => deps.onStatus(t('chat.openIn.opened', { app: 'claude.ai' })), () => deps.onStatus(t('chat.openIn.noBrowser')));
    };
    // #431: one Claude Code session everywhere. #984: claude.ai is an entry of Open in; once the chat is
    // shared, its badge opens it, copies its link or stops sharing (no separate Share button).
    const remoteBadge = el('button', { className: 'af-badge af-remote', attrs: { type: 'button', hidden: '', 'aria-haspopup': 'menu', 'data-testid': 'af-chat-remote-link' } });
    remoteBadge.addEventListener('click', () => {
        const url = state()?.remoteControl?.url ?? null;
        const rect = remoteBadge.getBoundingClientRect();
        showContextMenu([
            { label: t('chat.remoteMenu.open'), enabled: !!url && !!deps.openLink, testId: 'af-remote-open', run: () => url && openChatLink(url) },
            {
                label: t('chat.remoteMenu.copy'), enabled: !!url, testId: 'af-remote-copy', run: () => {
                    if (url) {
                        deps.copy(url);
                        deps.onStatus(t('chat.remoteCopied'));
                    }
                },
            },
            {
                label: t('chat.remoteMenu.stop'), testId: 'af-remote-stop', run: () => {
                    deps.api.setRemoteControl(sessionId, false)
                        .then((remote) => {
                            if (remote !== false) {
                                deps.onStatus(remote.error ? t('chat.shareFailed', { error: remote.error }) : t('chat.unshared'));
                            }
                        })
                        .catch((error: unknown) => deps.onStatus(errorText(error)));
                },
            },
        ], rect.left, rect.bottom + 2, { label: t('chat.remoteBadge') });
    });
    // #431, #953: the agent's own CLI resumes a session (claude --resume, codex resume, gemini --resume): an "Open in" entry.
    let agentSync: ChatSyncAgentView | null = null;
    let agentSyncRef: string | null = null;
    const continueLine = (current: AgentSessionState | null): string | null => {
        const template = agentSync?.continueCommand;
        return template && current?.agentSessionId ? template.replace('{id}', current.agentSessionId) : null;
    };
    const continueInTerminal = (): void => {
        const run = deps.runInTerminal;
        if (!run) {
            return;
        }
        run(agentSync ? `${agentSync.tool}: ${state()?.title ?? t('chat.title')}` : t('chat.terminalLabel', { title: state()?.title ?? t('chat.title') }), (cols, rows) => deps.api.continueInTerminal(sessionId, cols, rows).then((opened) => ({ ...opened.terminal, command: opened.command })))
            .catch((error: unknown) => deps.onStatus(errorText(error)));
    };
    // Adrian, 12-dic: "Open in" lists the official apps of the chat's agent (shared core `openTargets`).
    // #984: only the ones that can open it here.
    const shareAndOpen = (): void => {
        const open = (url: string | null | undefined): void => {
            if (url) {
                openChatLink(url);
            }
        };
        const remote = state()?.remoteControl;
        if (remote?.active) {
            open(remote.url);
            return;
        }
        deps.onStatus(t('chat.openIn.waiting'));
        deps.api.setRemoteControl(sessionId, true)
            .then((remote) => {
                if (remote === false) {
                    return;
                }
                if (remote.error) {
                    // #1053: a missing claude.ai sign-in (an API key) is said as what to do, not as the raw reason.
                    deps.onStatus(remote.signIn ? t('chat.openIn.why.claudeWebSignIn') : t('chat.shareFailed', { error: remote.error }));
                } else if (remote.url) {
                    open(remote.url);
                } else {
                    deps.onStatus(t('chat.shared'));
                }
            })
            .catch((error: unknown) => deps.onStatus(errorText(error)));
    };
    const openInButton = headerButton(ICONS.openIn, t('chat.openIn'), t('chat.openInTitle'), { hidden: '', 'aria-haspopup': 'menu', 'data-testid': 'af-chat-open-in' });
    openInButton.addEventListener('click', () => {
        const current = state();
        if (!current || !agentSync) {
            return;
        }
        const remote = current.remoteControl;
        const entries = openInEntries(agentSync.openIn, {
            hasSession: !!current.agentSessionId,
            busy: current.status === 'running' || current.status === 'awaiting',
            canRunTerminal: !!deps.runInTerminal,
            canOpenLinks: !!deps.openLink,
            claudeAi: remote?.available === false ? 'none' : remote?.active ? 'shared' : remote?.signIn ? 'sign-in' : 'ready',
        }, (key) => t(key));
        const rect = openInButton.getBoundingClientRect();
        showContextMenu(entries.map((entry) => ({
            label: entry.label,
            enabled: entry.enabled,
            testId: `af-open-in-${entry.id}`,
            title: entry.why,
            run: () => {
                switch (entry.action) {
                    case 'terminal':
                        continueInTerminal();
                        break;
                    case 'link':
                        deps.api.openInApp(sessionId, entry.id)
                            .then(() => deps.onStatus(t('chat.openIn.opened', { app: entry.label })))
                            .catch((error: unknown) => deps.onStatus(errorText(error)));
                        break;
                    case 'share':
                    case 'open-shared':
                        shareAndOpen();
                        break;
                    default:
                        deps.onStatus(entry.why);
                }
            },
        })), rect.left, rect.bottom + 2, { label: t('chat.openIn') });
    });
    // #538: the chat's less frequent actions, in a menu (Export as Markdown).
    const moreButton = headerButton(ICONS.more, t('chat.more'), t('chat.more'), { 'aria-haspopup': 'menu', 'data-testid': 'af-chat-more' });
    moreButton.addEventListener('click', () => {
        const rect = moreButton.getBoundingClientRect();
        const line = continueLine(state());
        showContextMenu([
            { label: t('chat.exportMarkdown'), enabled: state() !== null, testId: 'af-chat-export', run: () => {
                const current = state();
                if (current) {
                    deps.exportMarkdown?.(current);
                }
            } },
            // #953: the tool's own command, to run it anywhere.
            ...(line && agentSync ? [{ label: t('chat.continueCopy', { tool: agentSync.tool }), enabled: true, testId: 'af-chat-copy-continue', run: () => {
                deps.copy(line);
                deps.onStatus(t('chat.continueCopied', { command: line }));
            } }] : []),
        ], rect.left, rect.bottom + 2, { label: t('chat.more') });
    });
    const element = el('header', { className: 'af-chat-header' }, [
        el('div', { className: 'af-chat-heading' }, [title, el('div', { className: 'af-chat-sub' }, [agentLabel, connectionChip, branchBadge, remoteBadge, statusPill])]),
        usageMeter,
        worktreeButton,
        openInButton,
        watchButton,
        ...(deps.exportMarkdown ? [moreButton] : []),
        changesButton,
    ]);

    /** #431: the "On claude.ai" badge follows the chat's Remote Control state (#984: no Share button). */
    function renderRemote(current: AgentSessionState): void {
        const remote = current.remoteControl;
        remoteBadge.hidden = !remote?.active;
        remoteBadge.textContent = t('chat.remoteBadge');
        remoteBadge.title = remote?.url ? t('chat.remoteBadgeUrlTitle', { url: remote.url }) : t('chat.remoteBadgeTitle');
        if (agentSyncRef !== current.agentRef) {
            agentSyncRef = current.agentRef;
            void deps.api.listAgents().then((agents) => {
                agentSync = agents.find((agent) => agent.ref === current.agentRef)?.chatSync ?? null;
                const now = state();
                if (now) {
                    renderRemote(now);
                }
            }, () => undefined);
        }
        openInButton.hidden = !agentSync || agentSync.openIn.length === 0 || !!current.worktree?.removed;
    }

    /** #1096: the header chip and, while the agent is not connected, the line above the composer. */
    function renderConnection(current: AgentSessionState): void {
        // A chat whose worktree is gone is read-only: there is nothing to connect.
        const connection = current.worktree?.removed ? undefined : current.connection;
        const label = chatConnectionLabel(connection);
        connectionChip.hidden = label === null;
        connectionChip.textContent = label?.text ?? '';
        connectionChip.dataset['tone'] = label?.tone ?? '';
        const banner = chatConnectionBanner(connection, current.agentName);
        connectionBanner.hidden = banner === null;
        connectionText.textContent = banner?.text ?? '';
        connectionBanner.dataset['state'] = connection?.state ?? '';
        reconnectButton.hidden = banner?.reconnect !== true;
        reconnectButton.title = t('agentHub.conn.reconnectTitle', { agent: current.agentName });
    }

    return {
        element,
        worktreeBar: worktreeBar.element,
        connectionBanner,
        update(current): void {
            title.textContent = current.title;
            agentLabel.textContent = current.agentName;
            statusPill.textContent = statusText(current);
            statusPill.dataset['status'] = current.status;
            renderConnection(current);
            changesButton.hidden = current.pendingChanges === 0 || !deps.openChanges;
            setHeaderLabel(changesButton, t('chat.changesCount', { count: current.pendingChanges }), t('chat.changesTitle', { count: current.pendingChanges }));
            // #944: shown as soon as the chat is loaded, so the inspector is there before the first answer.
            usageMeter.hidden = false;
            usageMeter.classList.remove('is-low');
            usageMeter.textContent = t('chat.contextUnknown');
            usageMeter.title = t('chat.contextOpen');
            if (current.usage) {
                // #523: "Context 41k / 200k · $0.42"; no figure (never $0.00) when the agent reports no cost.
                const cost = formatAgentCost(current.usage.cost, getLocale());
                usageMeter.textContent = t('chat.context', { tokens: formatTokens(current.usage.used, current.usage.size) }) + (cost ? ` · ${cost}` : '');
                usageMeter.title = `${t('chat.contextTitle', { used: current.usage.used.toLocaleString(), size: current.usage.size.toLocaleString() })}\n${cost ? t('chat.costTitle', { cost }) : t('chat.costNone')}\n${t('chat.contextOpen')}`;
                // #588: 20 % or less of the window left: said in words, not only by the colour.
                const low = contextWarning(current.usage);
                usageMeter.classList.toggle('is-low', low !== null);
                if (low) {
                    usageMeter.textContent += ` · ${t('chat.contextLow', { percent: low.percentLeft })}`;
                    usageMeter.title += `\n${t('chat.contextLowTitle')}`;
                }
            }
            const worktree = current.worktree;
            branchBadge.hidden = !worktree;
            worktreeButton.hidden = !worktree;
            if (worktree) {
                branchBadge.textContent = worktree.removed ? t('chat.discarded', { branch: branchLabel(worktree) }) : branchLabel(worktree);
                branchBadge.title = branchTitle(worktree);
                worktreeBar.update(current);
            }
            renderRemote(current);
        },
        dispose: () => inspector.dispose(),
    };
}
