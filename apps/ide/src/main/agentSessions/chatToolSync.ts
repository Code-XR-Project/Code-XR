import { randomUUID } from 'node:crypto';
import { emptySession, type AgentSessionState, type AgentView, type ImportableSession } from '../../shared/agentSession.ts';
import { isSameOrInside } from '../trust/trustModel.ts';
import { isAuthRequiredError } from './acpMapping.ts';
import { diskProbe, findOnPath } from './agentCatalog.ts';
import {
    CHAT_SYNC_TOOLS,
    OWN_WRITE_GRACE_MS,
    agentSupportsSync,
    canSync,
    chatSyncStoreFolder,
    continueCommand,
    isChatSyncTool,
    planChatSync,
    type ChatSyncToolId,
    type ListedToolSession,
    type SyncedChatState,
} from '@codexr/core/chat-sync/chatSync';
import { openTargets, usableOpenTargets, type OpenTargetEnvironment } from '@codexr/core/chat-sync/openTargets';
import type { AgentSessionServiceOptions, WindowPort } from './agentSessionPorts.ts';
import { REFUSING_HANDLERS, requireString, syncToolOf, withTimeout } from './agentCalls.ts';
import type { ChatHost, Live } from './liveChat.ts';

/** #298: at most this many chats are offered for import, read in at most this many pages. */
const MAX_IMPORT = 200;
const MAX_IMPORT_PAGES = 20;
/** #953: where the sessions removed from the IDE's list are kept (per folder), so sync does not bring them back. */
const DISMISSED_KEY = 'dismissed';
const MAX_DISMISSED = 500;

/** #298: an imported chat's title: the agent's, cleaned, or a neutral one. */
function importTitle(value: unknown): string {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text ? (text.length > 80 ? `${text.slice(0, 79)}...` : text) : 'Imported chat';
}

type Host = Pick<ChatHost, 'liveChat' | 'track' | 'emit' | 'ensureAgent' | 'stopAgent' | 'reportStartFailure' | 'connectAgent' | 'broadcast' | 'sessionsChanged'>;

/**
 * The chats an agent keeps in its own history: importing them (#298) and keeping
 * them in step with the agent's own tool (#953). The agent lists and reads its
 * sessions (ACP `session/list`, `session/load`); the IDE never opens its files.
 */
export class ChatToolSync {
    private readonly options: AgentSessionServiceOptions;
    private readonly host: Host;
    private readonly platform: NodeJS.Platform;
    private readonly now: () => string;

    constructor(options: AgentSessionServiceOptions, host: Host) {
        this.options = options;
        this.host = host;
        this.platform = options.platform ?? process.platform;
        this.now = options.now ?? (() => new Date().toISOString());
    }

    /**
     * #298: the chats the agent keeps in its own history for the open folder
     * (ACP `session/list`), less those already in the IDE. The agent reads its
     * own files; the IDE never opens them.
     */
    async listImportable(window: WindowPort, ref: unknown): Promise<ImportableSession[]> {
        const agentRef = requireString(ref, 'agent', 200);
        const root = this.options.rootOf(window);
        if (!root) {
            throw new Error('Open a folder to import its chats.');
        }
        if (!this.options.isTrusted(window)) {
            throw new Error('This folder is in Restricted Mode. Trust it to start an agent.');
        }
        const known = await this.linkedAgentSessions(root, agentRef);
        const listed = await this.listAgentSessions(agentRef, root);
        return listed
            .filter((info) => !known.has(info.sessionId))
            .map((info) => ({ agentSessionId: info.sessionId, title: importTitle(info.title), updatedAt: info.updatedAt ?? null }))
            .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
            .slice(0, MAX_IMPORT);
    }

    /**
     * #298, #953: the sessions the agent keeps in its own history for `root`
     * (ACP `session/list`, every page up to a bound), read by the agent itself:
     * the IDE never opens the tool's files.
     */
    private async listAgentSessions(agentRef: string, root: string): Promise<ListedToolSession[]> {
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent keeps a history to import.');
        }
        const resolution = await this.options.catalog.resolve(definition);
        if (!resolution.found) {
            throw new Error(resolution.detail);
        }
        const connection = this.host.connectAgent(resolution.launch, root, REFUSING_HANDLERS);
        const timeout = this.options.startTimeoutMs ?? 60_000;
        try {
            const init = await withTimeout(connection.initialize(), timeout, 'The agent did not answer initialize in time.');
            if (!agentSupportsSync(init.agentCapabilities)) {
                throw new Error(`${definition.name} cannot list or reopen its earlier chats, so there is nothing to import.`);
            }
            const found: ListedToolSession[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < MAX_IMPORT_PAGES; page += 1) {
                const response = await withTimeout(connection.listSessions(root, cursor), timeout, 'The agent did not list its chats in time.');
                for (const info of response.sessions) {
                    if (typeof info.sessionId !== 'string' || !info.sessionId || info.sessionId.length > 200) {
                        continue;
                    }
                    // Only the chats of this folder: an agent may ignore the filter.
                    if (typeof info.cwd === 'string' && !isSameOrInside(root, info.cwd, this.platform)) {
                        continue;
                    }
                    found.push({ sessionId: info.sessionId, cwd: typeof info.cwd === 'string' ? info.cwd : null, title: typeof info.title === 'string' ? info.title : null, updatedAt: typeof info.updatedAt === 'string' ? info.updatedAt : null });
                }
                cursor = typeof response.nextCursor === 'string' && response.nextCursor ? response.nextCursor : undefined;
                if (!cursor || found.length >= MAX_IMPORT) {
                    break;
                }
            }
            return found;
        } catch (error) {
            if (isAuthRequiredError(error)) {
                throw new Error(`${definition.name} needs you to sign in first.`);
            }
            throw error;
        } finally {
            connection.close();
        }
    }

    /** #298: adds chats of the agent's history to the folder's list; each reads its messages when first opened. */
    async importSessions(window: WindowPort, ref: unknown, sessions: unknown): Promise<number> {
        const agentRef = requireString(ref, 'agent', 200);
        const root = this.options.rootOf(window);
        if (!root) {
            throw new Error('Open a folder to import its chats.');
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            throw new Error('Only an ACP agent keeps a history to import.');
        }
        if (!Array.isArray(sessions) || sessions.length > MAX_IMPORT) {
            throw new Error(`Import at most ${MAX_IMPORT} chats at a time.`);
        }
        const known = await this.linkedAgentSessions(root, agentRef);
        let added = 0;
        for (const raw of sessions as unknown[]) {
            const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
            const agentSessionId = record['agentSessionId'];
            if (typeof agentSessionId !== 'string' || !agentSessionId || agentSessionId.length > 200 || known.has(agentSessionId)) {
                continue;
            }
            const updatedAt = typeof record['updatedAt'] === 'string' && !Number.isNaN(Date.parse(record['updatedAt'])) ? new Date(record['updatedAt']).toISOString() : this.now();
            const base = emptySession({ id: randomUUID(), title: importTitle(record['title']), agentRef, agentName: definition.name, workspaceRoot: root, createdAt: updatedAt, updatedAt });
            const state: AgentSessionState = { ...base, agentSessionId, historyPending: true };
            known.add(agentSessionId);
            this.host.track(state, root, window.id);
            await this.options.store.saveNow(state);
            added += 1;
        }
        if (added > 0) {
            this.host.sessionsChanged();
        }
        return added;
    }

    /** The agent-side ids of the folder's chats with `agentRef`, so a chat is not imported twice. */
    private async linkedAgentSessions(root: string, agentRef: string): Promise<Set<string>> {
        const ids = new Set<string>();
        for (const { summary, agentSessionId } of await this.options.store.chats(root)) {
            const id = this.host.liveChat(summary.id)?.state.agentSessionId ?? agentSessionId;
            if (summary.agentRef === agentRef && id) {
                ids.add(id);
            }
        }
        return ids;
    }

    async enabled(tool: ChatSyncToolId): Promise<boolean> {
        return canSync(tool) && (await this.options.chatSync?.enabled(tool)) === true;
    }

    /** #953: the agent's sync with its own tool, for the setup card and the chat header. */
    async withChatSync(view: AgentView): Promise<AgentView> {
        const tool = isChatSyncTool(view.preset) ? view.preset : null;
        if (!tool || !this.options.chatSync) {
            return view;
        }
        const info = CHAT_SYNC_TOOLS[tool];
        const command = continueCommand(tool, 'SESSION');
        // #984: Open in lists only what works on this computer.
        const environment = await this.openInEnvironment(tool, view);
        return {
            ...view,
            chatSync: {
                tool: info.name,
                verdict: info.verdict,
                enabled: await this.enabled(tool),
                folder: chatSyncStoreFolder(tool, { home: this.options.homeDir, env: process.env }),
                continueCommand: command ? command.line.replace('SESSION', '{id}') : null,
                openIn: usableOpenTargets(openTargets(tool, 'SESSION'), environment).map((target) => ({
                    id: target.id,
                    label: target.label,
                    kind: target.kind,
                    why: target.why,
                })),
            },
        };
    }

    /** #984: the CLIs, apps and claude.ai setting Open in depends on, as found now. */
    private async openInEnvironment(tool: ChatSyncToolId, view: AgentView): Promise<OpenTargetEnvironment> {
        const command = continueCommand(tool, 'SESSION');
        const installed = view.availability !== 'missing';
        let cli = installed;
        if (tool !== 'claude' && command) {
            // Claude Code's terminal is the adapter's own CLI; the others are found on PATH.
            cli = !!(await findOnPath(command.bin, process.env, this.platform, diskProbe).catch(() => null));
        }
        const apps = this.options.openExternal ? await (this.options.openInApps?.() ?? Promise.resolve({})) : { 'claude-vscode': false, 'codex-app': false };
        const mode = tool === 'claude' ? await this.options.claudeRemoteControl?.mode() : undefined;
        return {
            cli: { [tool]: cli },
            apps,
            ...(tool === 'claude' ? { claudeAi: mode === 'never' ? 'off' as const : 'ready' as const } : {}),
        };
    }

    /**
     * #953: turns sync with the agent's own tool on or off (#985: on by
     * default, and without a confirmation). Off, the chats stay in the list as they
     * are, without the sync marks.
     */
    async setChatSync(window: WindowPort, ref: unknown, on: unknown): Promise<AgentView | false> {
        const agentRef = requireString(ref, 'agent', 200);
        const definition = this.options.catalog.definition(agentRef);
        const tool = syncToolOf(this.options.catalog, agentRef);
        if (!definition || !tool || !this.options.chatSync) {
            throw new Error('Only Claude Code and Codex chats can be synced with their own tools.');
        }
        if (!canSync(tool)) {
            throw new Error(CHAT_SYNC_TOOLS[tool].why);
        }
        // #985: local and reversible (it reads the tool's own list, writes nothing there), so nothing is asked.
        const turnOn = on === true;
        await this.options.chatSync.set(tool, turnOn);
        const root = this.options.rootOf(window);
        if (!turnOn && root) {
            for (const { summary } of await this.options.store.chats(root)) {
                if (summary.agentRef !== agentRef || !(this.host.liveChat(summary.id)?.state ?? summary).sync) {
                    continue;
                }
                const live = await this.loadChat(root, summary.id);
                if (live?.state.sync) {
                    this.host.emit(live, { type: 'sync', sync: null });
                    await this.options.store.saveNow(live.state);
                }
            }
            this.host.sessionsChanged();
        }
        this.host.broadcast({ kind: 'agents-changed' });
        this.options.chatSync.changed?.();
        return this.withChatSync(await this.options.catalog.view(definition));
    }

    /** A chat of the folder, loaded (tracked) so events reach its window; null once it is gone. */
    private async loadChat(root: string, id: string): Promise<Live | null> {
        const known = this.host.liveChat(id);
        if (known) {
            return known;
        }
        const state = await this.options.store.load(root, id);
        return state ? this.host.liveChat(id) ?? this.host.track(state, root, null) : null;
    }

    /** What a sync pass compares of the folder's chats with `agentRef`; a chat that is not open is not loaded for it. */
    private async syncedChats(root: string, agentRef: string): Promise<(SyncedChatState & { readonly id: string })[]> {
        return (await this.options.store.chats(root)).filter((chat) => chat.summary.agentRef === agentRef).flatMap((chat) => {
            const live = this.host.liveChat(chat.summary.id);
            const agentSessionId = live?.state.agentSessionId ?? chat.agentSessionId;
            return agentSessionId ? [{
                id: chat.summary.id,
                agentSessionId,
                baseline: (live ? live.state.sync : chat.summary.sync)?.baseline ?? null,
                ownWriteUntil: live?.ownWriteUntil ?? 0,
                turnActive: live?.turnActive ?? false,
                connected: !!live && (live.agent !== null || live.starting !== null),
            }] : [];
        });
    }

    /**
     * #953: one sync pass of the window's folder with the agent's own tool.
     * The agent lists its sessions (ACP `session/list`); sessions started in
     * the tool become chats here, marked as the tool's, and a chat the tool
     * changed since the IDE last read it is marked "Updated in <tool>" and
     * reads its history again from the agent (`session/load`). When the IDE
     * holds that session open too, it stops its own agent and warns instead
     * of writing over the tool's turn (one writer at a time).
     */
    async syncChats(window: WindowPort, ref: unknown): Promise<{ readonly added: number; readonly updated: number }> {
        const agentRef = requireString(ref, 'agent', 200);
        const tool = syncToolOf(this.options.catalog, agentRef);
        const root = this.options.rootOf(window);
        if (!tool || !root || !(await this.enabled(tool)) || !this.options.isTrusted(window) || !this.options.spawnAllowed) {
            return { added: 0, updated: 0 };
        }
        const definition = this.options.catalog.definition(agentRef);
        if (!definition) {
            return { added: 0, updated: 0 };
        }
        const name = CHAT_SYNC_TOOLS[tool].name;
        const listed = await this.listAgentSessions(agentRef, root);
        const chats = await this.syncedChats(root, agentRef);
        const byAgentSession = new Map(chats.map((chat) => [chat.agentSessionId, chat.id]));
        const chatOf = (agentSessionId: string): Promise<Live | null> => this.loadChat(root, byAgentSession.get(agentSessionId) ?? '');
        const plan = planChatSync(root, chats, listed, { dismissed: this.dismissedSessions(root), isInside: (parent, child) => isSameOrInside(parent, child, this.platform) });
        for (const adopt of plan.adopt) {
            const live = await chatOf(adopt.agentSessionId);
            if (live) {
                this.host.emit(live, { type: 'sync', sync: { ...(live.state.sync ?? {}), tool: name, baseline: adopt.updatedAt } });
                this.options.store.save(live.state);
            }
        }
        let updated = 0;
        for (const change of plan.updated) {
            const live = await chatOf(change.agentSessionId);
            if (!live) {
                continue;
            }
            updated += 1;
            const fromTool = live.state.sync?.fromTool === true;
            if (change.conflict) {
                // One writer at a time: the tool wrote while this IDE holds the session open.
                this.host.emit(live, { type: 'notice', id: randomUUID(), level: 'warning', text: `${name} also wrote to this session while it was open here. The IDE let go of it so it does not write over ${name}'s turn, and reads the conversation again from ${name}. Close it in one place before you continue in the other.` });
                await this.host.stopAgent(live);
                live.ownWriteUntil = Date.now() + OWN_WRITE_GRACE_MS;
            }
            this.host.emit(live, { type: 'sync', sync: { tool: name, baseline: change.updatedAt, updatedElsewhere: true, ...(change.conflict ? { conflict: true } : {}), ...(fromTool ? { fromTool: true } : {}) }, reload: true });
            await this.options.store.saveNow(live.state);
            this.reloadIfOpen(live, window);
        }
        let added = 0;
        for (const session of plan.add) {
            const updatedAt = session.updatedAt && !Number.isNaN(Date.parse(session.updatedAt)) ? new Date(session.updatedAt).toISOString() : this.now();
            const base = emptySession({ id: randomUUID(), title: importTitle(session.title), agentRef, agentName: definition.name, workspaceRoot: root, createdAt: updatedAt, updatedAt });
            const state: AgentSessionState = { ...base, agentSessionId: session.sessionId, historyPending: true, sync: { tool: name, baseline: updatedAt, fromTool: true } };
            this.host.track(state, root, null);
            await this.options.store.saveNow(state);
            added += 1;
        }
        if (added > 0 || updated > 0) {
            this.host.sessionsChanged();
        }
        return { added, updated };
    }

    /** #953: a chat the tool changed reads its history again now if a window shows it; its agent lets go after the replay. */
    private reloadIfOpen(live: Live, window: WindowPort): void {
        if (live.ownerId === null || live.agent || live.starting || this.options.rootOf(window) !== live.root) {
            return;
        }
        void this.host.ensureAgent(live, window)
            .then(() => {
                if (!live.turnActive) {
                    void this.host.stopAgent(live);
                    live.ownWriteUntil = Date.now() + OWN_WRITE_GRACE_MS;
                }
            })
            .catch((error: unknown) => this.host.reportStartFailure(live, error));
    }

    /** #953: sessions removed from the IDE's list, which sync never adds back (the tool keeps them). */
    private dismissedSessions(root: string): Set<string> {
        const stored = this.options.chatSync?.dismissed.get<Record<string, unknown>>(DISMISSED_KEY);
        const list = stored && typeof stored === 'object' ? stored[root] : undefined;
        return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
    }

    async dismiss(root: string, agentSessionId: string): Promise<void> {
        const store = this.options.chatSync?.dismissed;
        if (!store) {
            return;
        }
        const stored = store.get<Record<string, unknown>>(DISMISSED_KEY);
        const all: Record<string, unknown> = stored && typeof stored === 'object' ? { ...stored } : {};
        const ids = [...this.dismissedSessions(root)].filter((id) => id !== agentSessionId);
        all[root] = [...ids, agentSessionId].slice(-MAX_DISMISSED);
        await store.update(DISMISSED_KEY, all);
    }
}
