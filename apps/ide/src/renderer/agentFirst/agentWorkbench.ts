import type { AgentSessionMessage, AgentSessionsApi, AgentSessionState, InstallProgress } from '../../shared/agentSession.ts';
import { formatKeybinding } from '../commands/keybindings.ts';
import type { MetricThresholds } from '../../shared/problems.ts';
import type { TerminalCreated } from '../../shared/api.ts';
import type { AttachmentSources } from '../agents/chatAttachments.ts';
import type { ChatAttachment } from '../../shared/agents.ts';
import type { CommandRegistry } from '../commands/commandRegistry.ts';
import type { CustomEditorInput } from '../editor/customEditor.ts';
import type { EditorGroup } from '../editor/editorGroup.ts';
import type { NotificationCenter } from '../notifications.ts';
import type { Workbench } from '../workbench.ts';
import { closeIcon, el, icon } from '../dom.ts';
import { createChatView, type ChatView, type ChatViewDeps } from './chatView.ts';
import { createSessionsView, type SessionsView } from './sessionsView.ts';
import { createInstructionsView, type InstructionsViewDeps } from './instructionsView.ts';
import { chatIdOf, chatTabId, DOCK_HIDDEN_KEY, dockReopenTitle, formatDockHidden, parseDockHidden } from './agentWorkbenchModel.ts';
import { createChangesView, type ChangesView } from './changesView.ts';
import { changesIdOf, changesTabId } from './changesModel.ts';
import { createGettingStartedView, type GettingStartedView } from './gettingStartedView.ts';
import { ONBOARDED_KEY, progressTitle, shouldShowOnboarding } from './agentSetupModel.ts';
import { errorText as setupErrorText } from './agentSetup.ts';
import { attentionText } from './sessionsModel.ts';
import { createAgentsHome, type AgentsHomeDeps } from './agentsHome.ts';
import { hubSummary } from './agentHubModel.ts';
import { createSessionNoticeTracker } from './sessionNotices.ts';
import { createBoardView, type BoardView } from './boardView.ts';
import { BOARD_TAB_ID } from './boardModel.ts';
import { AUTOMATIONS_TAB_ID, type AutomationsApi } from '../../shared/automations.ts';
import { createAutomationsView, type AutomationsView } from '../automations/automationsView.ts';
import { FUTURES_TAB_ID, type FuturesApi } from '../../shared/futures.ts';
import { createFuturesView, type FuturesView } from '../futures/futuresView.ts';
import { askConfirm } from '../confirmDialog.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { FirstRunGuidePhase } from '../tour/firstRunGate.ts';
import { agentNoticeKind, shouldNotifySystem, type AgentNoticeEvent, type AgentNoticeKind } from '@codexr/core/agent-prompts/agentActivity';
import { shouldPlayAgentSound } from '../../shared/workbenchPreferences.ts';
import { currentChatPreferences } from '../preferences/applyPreferences.ts';
import { playAgentChime } from '../preferences/agentSound.ts';
import { lastTurnEndIndex, turnHighlightFiles } from './turnHighlightModel.ts';
import type { TurnSceneHighlight } from '../sceneHighlightStore.ts';
import './agentFirst.css';
import './agentHub.css';

/**
 * The agent-first workbench (epic #265), installed by main.ts on top of the
 * classic one:
 * - AF4 (#269), one layout since 12-dic: the Chats view on the left and the
 *   live analysis column on the right (the scene, or a placeholder until one
 *   opens; the column can be hidden). The Agent / Classic switch was removed:
 *   the two layouts differed only in that placeholder column.
 * - AF7 (#272): the Chats view (sessionsView.ts) and notifications when a
 *   chat that is not on screen finishes or needs an approval.
 * - AF3 (#268): every chat is an editor tab (`chat:<sessionId>`) through the
 *   editor group's custom-editor seam, so chats sit next to files, split and
 *   come back after a restart.
 * - AF2 (#267): installs and removals of agents report as progress
 *   notifications.
 * - AF13 (#278): the first-run guide, in the editor area's welcome view on a
 *   first run, or as a tab (`guide:getting-started`) from the command palette.
 */

export interface AgentWorkbenchOptions {
    readonly workbench: Workbench;
    readonly api: AgentSessionsApi;
    /** #950: the open project's automations (absent: no Automations view). */
    readonly automations?: AutomationsApi;
    /** #1004: alternative futures of the open project (absent: no Futures board). */
    readonly futures?: FuturesApi;
    /** #1004: "Open in XR" on the Futures board: the scene on its futures mode. */
    openFuturesInXr?(): void;
    readonly registry: CommandRegistry;
    readonly notifications: NotificationCenter;
    readonly attachments: AttachmentSources;
    editorGroup(): Promise<EditorGroup>;
    openFile(path: string, line?: number): void;
    copy(text: string): void;
    onStatus(message: string): void;
    /** Opens an https link in the browser (a chat's claude.ai link). */
    openLink?(url: string): Promise<void> | void;
    /** Opens a recent folder in this window (resolves once it is open). */
    openProject(root: string): Promise<void>;
    /** #297: runs a sign-in program in a terminal of its own (`TerminalPanel.runTask`). */
    runInTerminal(label: string, start: (cols: number, rows: number) => Promise<TerminalCreated>): Promise<number | null>;
    /** #708: opens the Connectors page. */
    openConnectors?(): void;
    /** Runs the XR analysis of the open folder (the dock's button). */
    analyseProject(): void;
    /** Whether a folder is open in this window. */
    hasFolder(): boolean;
    /** Asks for a folder to open in this window (File > Open Folder). */
    openFolder(): void;
    /** The workspace calls the project instructions section needs (AF11). */
    readonly instructions: Omit<InstructionsViewDeps, 'openFile' | 'hasFolder' | 'onStatus' | 'listAgents' | 'instructionsDraft' | 'draftInNewChat'>;
    /** #525: a chat tab came on screen / closed (the explorer's footprint follows the chat last shown). */
    onChatShown?(sessionId: string): void;
    onChatClosed?(sessionId: string): void;
    /** #527: the Problems limits, for the regression chip under a chat's turns. */
    metricThresholds?(): MetricThresholds | null;
    /** #523: the `agents.systemNotifications` setting (absent: on). */
    systemNotifications?(): boolean;
    /** #532: the key of a command as the palette shows it ('' without one), for tooltips. */
    keyLabel?(commandId: string): string;
    /**
     * #532: the first-run guide's state, for the guided tour: `absent` (it does not open on its
     * own this time), `open`, `closed` (done, skipped or its tab closed) or `dismissed`
     * ("Don't show again": no tour either). Reported once the guide's first-run check settles.
     */
    onFirstRunGuide?(phase: Exclude<FirstRunGuidePhase, 'pending'>): void;
    /** #538: the OS (`process.platform` names), for the Chats view's Ctrl/Cmd+F. */
    platform?(): string;
    /** #541 (O38): "Show in scene" under a chat's turns and the Chat: Show Last Turn in Scene command. */
    readonly sceneHighlight?: TurnSceneHighlight;
    /** Optional hooks of later stories. */
    readonly chatHooks?: Pick<ChatViewDeps, 'restoreCheckpoint' | 'previewRestore' | 'openChanges' | 'decorateTurn'>;
}

export interface AgentWorkbench {
    readonly sessions: SessionsView;
    openChat(sessionId: string): Promise<void>;
    newChat(agentRef?: string): Promise<void>;
    /**
     * #514: puts `text` in the composer of the active chat (the one on screen,
     * else the last one shown that is still open), or of a new chat when there
     * is none, and focuses it. Never sends it. False when no chat could be opened.
     */
    draftInChat(text: string): Promise<boolean>;
    /** #591: like `draftInChat`, for a chip (a scene note): the active chat's composer, or a new chat's. */
    attachInChat(item: ChatAttachment, options?: { readonly reveal?: boolean }): Promise<boolean>;
    /**
     * #1021: sends `text` in the active chat (queued when a turn runs). With
     * no chat open it is drafted in a new chat's composer instead, unsent,
     * because the agent of a new chat is the person's choice. False when no
     * chat could take it.
     */
    sendInChat(text: string): Promise<'sent' | 'queued' | 'drafted' | false>;
    /** Turns a saved tab id into a chat tab; main.ts registers it on the editor group. */
    resolveCustomEditor(id: string): CustomEditorInput | null;
    /** The folder of the window changed: chats of the old folder close, the list reloads. */
    folderChanged(): void;
    /**
     * #538: Ctrl/Cmd+F while the Chats view has the focus searches the chats
     * (the application menu owns the key): true when it did.
     */
    findInChats(): boolean;
    /** CI3: an analysis of this window runs (its title and progress), or none (null). */
    analysisProgress(progress: { readonly title: string; readonly message?: string | undefined; readonly percent?: number | undefined } | null): void;
}

/** #523: the text of a system notification, by what happened. */
const SYSTEM_NOTICE_KEYS = { approval: 'agents.notify.approval', finished: 'agents.notify.finished', failed: 'agents.notify.failed' } as const satisfies Record<AgentNoticeKind, MessageKey>;
const GUIDE_TAB_ID = 'guide:getting-started';
/** #1095: the Agents home as a tab. */
const HOME_TAB_ID = 'agents:home';
/** #509: how long a "finished" toast stays when nobody reads it. */
const FINISHED_TOAST_MS = 10_000;
const DOCK_ART = 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5';
/** #1095: the Agents home tab's glyph (a house). */
const HOME_ICON = 'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6';

export function installAgentWorkbench(options: AgentWorkbenchOptions): AgentWorkbench {
    const { workbench, api } = options;
    const views = new Set<ChatView>();
    let activeChatId: string | null = null;
    /** #514: the chat shown last (it stays the target of a draft while a file tab covers it). */
    let lastChatId: string | null = null;
    /** #514: a draft waiting for the chat that `sessions.newChat` is about to open. */
    let pendingDraft: string | null = null;

    // ---- Dock placeholder (AF8) --------------------------------------------
    const analyse = el('button', { className: 'ui-button is-primary', text: 'Analyse this project', attrs: { type: 'button', 'data-testid': 'af-dock-analyse' } });
    analyse.addEventListener('click', () => options.analyseProject());
    const dockNote = el('p', { className: 'ui-empty-text' });
    const art = el('span', { className: 'ui-empty-icon af-dock-art', attrs: { 'aria-hidden': 'true' } }, [icon(DOCK_ART)]);
    const hideDock = el('button', { className: 'icon-button', attrs: { type: 'button', title: t('dock.hide'), 'aria-label': t('dock.hide'), 'data-testid': 'af-dock-hide' } }, [closeIcon()]);
    hideDock.addEventListener('click', () => {
        setDockHidden(true);
        reopenDock.focus();
    });
    // #532: a slim vertical tab at the right edge while the column is hidden.
    const reopenDock = el('button', { className: 'af-dock-reopen', attrs: { type: 'button', 'data-testid': 'af-dock-reopen' } }, [el('span', { className: 'af-dock-reopen-label', text: t('dock.reopen') })]);
    reopenDock.addEventListener('click', () => {
        setDockHidden(false);
        hideDock.focus();
    });
    // CI3: the dock says what is happening instead of "Waiting" while the first analysis runs.
    const live = el('span', { className: 'af-live', text: t('dock.live.waiting'), attrs: { 'data-state': 'idle', 'data-testid': 'af-dock-live' } });
    const dockBar = el('div', { className: 'progress-bar' });
    const dockTrack = el('div', { className: 'progress-track', attrs: { role: 'progressbar', 'aria-label': 'Analysis progress' } }, [dockBar]);
    const dockStep = el('p', { className: 'muted small af-dock-step' });
    const dockProgress = el('div', { className: 'af-dock-progress', attrs: { 'data-testid': 'af-dock-progress' } }, [dockTrack, dockStep]);
    dockProgress.hidden = true;
    let dockAnalysis: { readonly title: string; readonly message?: string | undefined; readonly percent?: number | undefined } | null = null;
    workbench.dockArea.replaceChildren(
        el('header', { className: 'af-dock-head' }, [el('span', { text: 'Live analysis' }), live, el('span', { className: 'af-spacer' }), hideDock]),
        el('div', { className: 'af-dock-body ui-empty' }, [art, el('h3', { className: 'ui-empty-title', text: 'See your project change while the AI works' }), dockNote, el('div', { className: 'ui-empty-actions' }, [analyse]), dockProgress]),
        reopenDock,
    );
    function renderDock(): void {
        const folder = options.hasFolder();
        const running = dockAnalysis !== null && folder;
        // #508: with no folder open there is nothing to wait for.
        live.textContent = running ? t('dock.live.analysing') : folder ? t('dock.live.waiting') : t('dock.live.noFolder');
        live.dataset['state'] = running ? 'running' : 'idle';
        dockNote.textContent = running
            ? `${dockAnalysis?.title ?? ''} The scene opens here when it is ready.`
            : folder
            ? 'The XR scene of this project appears here and follows every file the agent changes. It starts on its own when a folder opens, once the analysis environment is ready.'
            : 'Open a folder to analyse it. Its XR scene, LivePanel or dependency graph stays in this column while you chat with the agent.';
        analyse.hidden = !folder || running;
        dockProgress.hidden = !running;
        const percent = dockAnalysis?.percent;
        dockTrack.classList.toggle('is-indeterminate', percent === undefined);
        dockBar.style.width = percent === undefined ? '' : `${Math.max(0, Math.min(100, percent))}%`;
        dockStep.textContent = dockAnalysis?.message ?? '';
    }
    function setDockHidden(hidden: boolean, remember = true): void {
        const shell = workbench.dockArea.parentElement;
        shell?.classList.toggle('dock-hidden', hidden);
        const title = dockReopenTitle(options.keyLabel?.('layout.toggleLiveAnalysis') ?? '');
        reopenDock.title = title;
        reopenDock.setAttribute('aria-label', title);
        if (!remember) {
            return;
        }
        try {
            localStorage.setItem(DOCK_HIDDEN_KEY, formatDockHidden(hidden));
        } catch {
            // Remembering the column is a convenience.
        }
    }

    // ---- Chats as editor tabs (AF3) ----------------------------------------
    function chatDeps(): ChatViewDeps {
        return {
            api,
            attachments: options.attachments,
            openFile: options.openFile,
            copy: options.copy,
            onStatus: options.onStatus,
            ...(options.openLink ? { openLink: options.openLink } : {}),
            onDidChange: (state) => {
                for (const view of views) {
                    if (view.sessionId === state.id) {
                        titleSetters.get(view)?.(state.title);
                    }
                }
            },
            // AF5/AF6: the review of the chat's changes and its checkpoints.
            openChanges: (state) => void openChanges(state.id, state.title),
            previewRestore: (state, checkpointId) => api.previewRestore(state.id, checkpointId),
            restoreCheckpoint: async (state, checkpointId) => {
                const written = await api.restoreCheckpoint(state.id, checkpointId);
                options.onStatus(written.length === 0 ? 'Nothing to restore.' : `Restored ${written.length} file${written.length === 1 ? '' : 's'}.`);
                refreshChanges(state.id);
            },
            // #531: the fork opens in a tab of its own; a restore changed the source chat's pending files.
            forkChat: async (state, messageId, forkOptions) => {
                const fork = await api.fork(state.id, messageId, forkOptions);
                if (forkOptions.restore) {
                    refreshChanges(state.id);
                }
                await openChat(fork.id);
            },
            runInTerminal: options.runInTerminal,
            // #948: the full diff of a pending edit, in the editor's diff view.
            openDiff: (path, original, modified, title) => void options.editorGroup().then((group) => group.compareTexts(path, original, modified, title)),
            exportMarkdown: (state) => exportChat(state.id),
            ...(options.metricThresholds ? { metricThresholds: options.metricThresholds } : {}),
            ...(options.sceneHighlight ? { sceneHighlight: options.sceneHighlight } : {}),
            // #951: dictation in the composer, with the key the person bound to chat.dictate.
            dictation: window.codexr.dictation,
            dictationKey: () => {
                const key = options.registry.keybindings('chat.dictate')[0];
                return key ? formatKeybinding(key, options.platform?.() ?? 'linux') : '';
            },
            ...options.chatHooks,
        };
    }

    // ---- Changes tabs (AF5) --------------------------------------------------
    const changesViews = new Map<string, Set<ChangesView>>();
    function refreshChanges(sessionId: string): void {
        for (const view of changesViews.get(sessionId) ?? []) {
            view.refresh().catch(() => undefined);
        }
    }

    function changesInput(sessionId: string, chatTitle = 'Chat'): CustomEditorInput {
        return {
            id: changesTabId(sessionId),
            title: `Changes: ${chatTitle}`,
            iconName: 'changes.diff',
            create(context) {
                // AF12: the files of a worktree chat are in its worktree, not in the folder the editor shows.
                let worktreePath: string | null = null;
                const openFile = (path: string): void => {
                    if (worktreePath) {
                        options.onStatus(`${path} is in this chat's worktree (${worktreePath}). The editor shows the main project; merge the branch to bring it in.`);
                        return;
                    }
                    options.openFile(path);
                };
                // #521: "Send comments" drafts the follow-up in this chat's own composer.
                // #590: REVIEW.md files are looked up in the open folder; a worktree chat's files are not there.
                const listDirectory = (path: string): Promise<readonly { readonly name: string; readonly kind: string }[]> => (worktreePath ? Promise.resolve([]) : options.instructions.listDirectory(path));
                const view = createChangesView(sessionId, { api, openFile, onStatus: options.onStatus, draft: (text) => draftInSession(sessionId, text), listDirectory });
                const set = changesViews.get(sessionId) ?? new Set<ChangesView>();
                set.add(view);
                changesViews.set(sessionId, set);
                api.get(sessionId).then((state) => {
                    worktreePath = state.worktree?.path ?? null;
                    context.setTitle(`Changes: ${state.title}`);
                }, (error: unknown) => {
                    if (/That chat no longer exists/.test(errorText(error))) {
                        context.close();
                    }
                });
                return {
                    element: view.element,
                    onShow: () => void view.refresh(),
                    dispose: () => {
                        view.dispose();
                        set.delete(view);
                        if (set.size === 0) {
                            changesViews.delete(sessionId);
                        }
                    },
                };
            },
        };
    }

    async function openChanges(sessionId: string, chatTitle?: string): Promise<void> {
        const group = await options.editorGroup();
        await group.openCustom(changesInput(sessionId, chatTitle), { preview: false });
    }
    const titleSetters = new WeakMap<ChatView, (title: string) => void>();
    const tabClosers = new Map<string, () => void>();

    function chatInput(sessionId: string, title = 'Chat'): CustomEditorInput {
        return {
            id: chatTabId(sessionId),
            title,
            iconName: 'chat.md',
            create(context) {
                const view = createChatView(sessionId, chatDeps());
                // A restored tab whose chat was deleted (here or in another window) closes itself.
                api.get(sessionId).catch((error: unknown) => {
                    if (/That chat no longer exists/.test(errorText(error))) {
                        context.close();
                    }
                });
                views.add(view);
                titleSetters.set(view, (next) => context.setTitle(next));
                tabClosers.set(sessionId, () => context.close());
                return {
                    element: view.element,
                    onShow: () => {
                        activeChatId = sessionId;
                        lastChatId = sessionId;
                        sessions.setActive(sessionId);
                        options.onChatShown?.(sessionId);
                        // #509: the chat is on screen: its toast has done its job.
                        notices.close(sessionId);
                        api.markRead(sessionId).catch(() => undefined);
                    },
                    onHide: () => {
                        if (activeChatId === sessionId) {
                            activeChatId = null;
                            sessions.setActive(null);
                        }
                    },
                    focus: () => view.focus(),
                    dispose: () => {
                        view.dispose();
                        views.delete(view);
                        if (lastChatId === sessionId) {
                            lastChatId = null;
                        }
                        tabClosers.delete(sessionId);
                        options.onChatClosed?.(sessionId);
                    },
                };
            },
        };
    }

    // Registered by main.ts when the editor group is created (it loads Monaco,
    // so it must not be created here at startup): restored chat tabs resolve through it.
    function resolveCustomEditor(id: string): CustomEditorInput | null {
        if (id === GUIDE_TAB_ID) {
            return guideInput();
        }
        if (id === HOME_TAB_ID) {
            return homeInput();
        }
        if (id === BOARD_TAB_ID) {
            return boardInput();
        }
        if (id === AUTOMATIONS_TAB_ID) {
            return automationsInput();
        }
        if (id === FUTURES_TAB_ID) {
            return futuresInput();
        }
        const sessionId = chatIdOf(id);
        if (sessionId) {
            return chatInput(sessionId);
        }
        const changesOf = changesIdOf(id);
        return changesOf ? changesInput(changesOf) : null;
    }

    async function openChat(sessionId: string): Promise<void> {
        const group = await options.editorGroup();
        let title = 'Chat';
        try {
            title = (await api.get(sessionId)).title;
        } catch {
            // The view reports the error itself.
        }
        await group.openCustom(chatInput(sessionId, title), { preview: false });
    }

    // ---- Agent board (#530) ----------------------------------------------------
    const boards = new Set<BoardView>();
    function boardInput(): CustomEditorInput {
        return {
            id: BOARD_TAB_ID,
            title: t('board.title'),
            iconName: 'board.md',
            create() {
                const board = createBoardView({
                    api,
                    onStatus: options.onStatus,
                    openChat: (card) => {
                        if (card.current) {
                            void openChat(card.id);
                            return;
                        }
                        options.openProject(card.projectRoot).then(() => openChat(card.id)).catch((error: unknown) => options.onStatus(errorText(error)));
                    },
                });
                boards.add(board);
                return {
                    element: board.element,
                    onShow: () => board.show(),
                    onHide: () => board.hide(),
                    focus: () => board.focus(),
                    dispose: () => {
                        board.dispose();
                        boards.delete(board);
                    },
                };
            },
        };
    }

    async function openBoard(): Promise<void> {
        const group = await options.editorGroup();
        await group.openCustom(boardInput(), { preview: false });
    }

    // ---- Automations (#950) ----------------------------------------------------
    const automationViews = new Set<AutomationsView>();
    function automationsInput(): CustomEditorInput | null {
        const automations = options.automations;
        if (!automations) {
            return null;
        }
        return {
            id: AUTOMATIONS_TAB_ID,
            title: t('automations.title'),
            iconName: 'automations.md',
            create() {
                const view = createAutomationsView({
                    api: automations,
                    agents: api,
                    openChat: (sessionId) => void openChat(sessionId).catch((error: unknown) => options.onStatus(errorText(error))),
                    confirm: askConfirm,
                    onStatus: options.onStatus,
                });
                automationViews.add(view);
                return {
                    element: view.element,
                    onShow: () => void view.refresh(),
                    onHide: () => undefined,
                    focus: () => view.focus(),
                    dispose: () => {
                        view.dispose();
                        automationViews.delete(view);
                    },
                };
            },
        };
    }

    async function openAutomations(): Promise<void> {
        const input = automationsInput();
        if (input) {
            const group = await options.editorGroup();
            await group.openCustom(input, { preview: false });
        }
    }

    // ---- Alternative futures (#1004) -------------------------------------------
    const futuresViews = new Set<FuturesView>();
    function futuresInput(): CustomEditorInput | null {
        const futures = options.futures;
        if (!futures) {
            return null;
        }
        return {
            id: FUTURES_TAB_ID,
            title: t('futures.title'),
            iconName: 'futures.md',
            create() {
                const view = createFuturesView({
                    api: futures,
                    openChat: (sessionId) => void openChat(sessionId).catch((error: unknown) => options.onStatus(errorText(error))),
                    // The future's diff is its chat's Changes view, on the future's worktree.
                    openDiff: (sessionId, title) => void openChanges(sessionId, title).catch((error: unknown) => options.onStatus(errorText(error))),
                    openInXr: () => options.openFuturesInXr?.(),
                    confirm: askConfirm,
                    onStatus: options.onStatus,
                });
                futuresViews.add(view);
                return {
                    element: view.element,
                    onShow: () => void view.refresh(),
                    onHide: () => undefined,
                    focus: () => view.focus(),
                    dispose: () => {
                        view.dispose();
                        futuresViews.delete(view);
                    },
                };
            },
        };
    }

    /** Opens the Futures board; `explore` opens its start form too. */
    async function openFutures(explore: boolean): Promise<void> {
        const input = futuresInput();
        if (!input) {
            return;
        }
        const group = await options.editorGroup();
        await group.openCustom(input, { preview: false });
        if (explore) {
            for (const view of futuresViews) {
                view.showForm();
            }
        }
    }

    // ---- Drafts from the analysis (#514) -------------------------------------
    function viewOf(sessionId: string): ChatView | undefined {
        return [...views].reverse().find((view) => view.sessionId === sessionId);
    }

    /** #521: like `draftInChat`, but always in this chat (opened, or brought to the front, first). */
    async function draftInSession(sessionId: string, text: string): Promise<boolean> {
        try {
            await openChat(sessionId);
        } catch {
            return false;
        }
        const view = viewOf(sessionId);
        view?.insert(text);
        return view !== undefined;
    }

    /** #591: a chip waiting for the chat that `sessions.newChat` is about to open. */
    let pendingAttachment: ChatAttachment | null = null;

    async function attachInChat(item: ChatAttachment, attachOptions: { readonly reveal?: boolean } = {}): Promise<boolean> {
        const target = activeChatId ?? lastChatId;
        // #949: a chat already on screen (beside the preview) takes the chip where it is; the preview stays in front.
        // Any copy of the chat counts (a split may have left a hidden one behind the preview).
        const shown = target ? [...views].reverse().find((view) => view.sessionId === target && view.element.isConnected && view.element.getClientRects().length > 0) : undefined;
        if (attachOptions.reveal === false && shown) {
            shown.attach(item);
            return true;
        }
        if (target && viewOf(target)) {
            await openChat(target);
            viewOf(target)?.attach(item);
            return true;
        }
        pendingAttachment = item;
        try {
            await sessions.newChat();
            return pendingAttachment === null;
        } finally {
            pendingAttachment = null;
        }
    }

    async function sendInChat(text: string): Promise<'sent' | 'queued' | 'drafted' | false> {
        const target = activeChatId ?? lastChatId;
        if (target && viewOf(target)) {
            await openChat(target);
            const outcome = viewOf(target)?.submitText(text) ?? null;
            if (outcome) {
                return outcome;
            }
            // Not loaded yet: the text waits in its composer for the person's Send.
            viewOf(target)?.insert(text);
            return 'drafted';
        }
        return (await draftInNewChat(undefined, text)) ? 'drafted' : false;
    }

    async function draftInChat(text: string): Promise<boolean> {
        const target = activeChatId ?? lastChatId;
        if (target && viewOf(target)) {
            await openChat(target);
            viewOf(target)?.insert(text);
            return true;
        }
        return draftInNewChat(undefined, text);
    }

    /** #514/#945: a new chat (with `agentRef`, else the default agent) whose composer holds `text`, unsent. */
    async function draftInNewChat(agentRef: string | undefined, text: string): Promise<boolean> {
        // The sessions view opens the chat it creates synchronously before
        // newChat resolves (openChat below takes the draft), or reports why not.
        pendingDraft = text;
        try {
            await sessions.newChat(agentRef);
            return pendingDraft === null;
        } finally {
            pendingDraft = null;
        }
    }

    // ---- Chats view (AF7) and project instructions (AF11) ------------------
    const instructions = createInstructionsView({
        ...options.instructions,
        openFile: (path) => options.openFile(path),
        hasFolder: options.hasFolder,
        onStatus: options.onStatus,
        // #945: "Draft / Improve with agent": the message (with the Code-XR brief) waits in a new chat's composer.
        listAgents: () => api.listAgents(),
        instructionsDraft: (file) => api.instructionsDraft(file),
        draftInNewChat: (agentRef, text) => draftInNewChat(agentRef, text),
    });
    const sessions = createSessionsView(workbench.chatsView, {
        api,
        openChat: (id) => {
            const draft = pendingDraft;
            const attachment = pendingAttachment;
            pendingDraft = null;
            pendingAttachment = null;
            void openChat(id).then(() => {
                if (draft !== null) {
                    viewOf(id)?.insert(draft);
                }
                if (attachment !== null) {
                    viewOf(id)?.attach(attachment);
                }
            });
        },
        openChatInProject: (root, id) => {
            options.openProject(root).then(() => openChat(id)).catch((error: unknown) => options.onStatus(errorText(error)));
        },
        openProject: (root) => {
            options.openProject(root).catch((error: unknown) => options.onStatus(errorText(error)));
        },
        activeChat: () => activeChatId,
        onStatus: options.onStatus,
        ...(options.platform ? { platform: options.platform } : {}),
        runInTerminal: options.runInTerminal,
        extraSections: [instructions.element],
        openBuiltinAgents: () => workbench.showView('agents'),
        ...(options.openConnectors ? { openConnectors: options.openConnectors } : {}),
        onRemoved: (id) => tabClosers.get(id)?.(),
        openBoard: () => void openBoard().catch((error: unknown) => options.onStatus(errorText(error))),
        ...(options.automations ? { openAutomations: () => void openAutomations().catch((error: unknown) => options.onStatus(errorText(error))) } : {}),
        ...(options.futures ? { openFutures: () => void openFutures(true).catch((error: unknown) => options.onStatus(errorText(error))) } : {}),
        onAttention: (counts) => {
            // #508: the status bar says what is going on, finished chats included; the Chats item counts the "Needs you" group.
            const text = attentionText(counts);
            attention.textContent = text;
            attention.hidden = text === '';
            attention.title = counts.needsYou > 0 ? t('chats.attention.openUrgent') : t('chats.attention.showChats');
            workbench.setActivityBadge('chats', counts.needsYou, text);
        },
    });
    // ---- Agents home (#1095) -------------------------------------------------
    const homeDeps = (): AgentsHomeDeps => ({
        api,
        agents: () => sessions.agents(),
        onAgentsChange: (listener) => sessions.onAgentsChange(listener),
        projects: () => sessions.projects(),
        onProjectsChange: (listener) => sessions.onProjectsChange(listener),
        setup: sessions.setupDeps,
        newChat: (ref) => void sessions.newChat(ref),
        openChat: (chat) => {
            if (chat.project.current) {
                void openChat(chat.session.id);
                return;
            }
            options.openProject(chat.project.root).then(() => openChat(chat.session.id)).catch((error: unknown) => options.onStatus(errorText(error)));
        },
        showChats: () => workbench.showView('chats'),
        hasFolder: () => options.hasFolder(),
        openFolder: () => options.openFolder(),
        openBuiltinAgents: () => workbench.showView('agents'),
        addLocalModel: () => {
            workbench.showView('chats');
            sessions.addLocalModel();
        },
        ...(options.openConnectors ? { openConnectors: options.openConnectors } : {}),
    });
    const inlineHome = createAgentsHome(homeDeps());
    const welcomeSection = workbench.editorArea.querySelector<HTMLElement>('[data-testid="welcome"]');
    if (welcomeSection) {
        welcomeSection.classList.add('has-agents-home');
        welcomeSection.insertBefore(inlineHome.element, welcomeSection.querySelector('.welcome-build'));
    }
    function homeInput(): CustomEditorInput {
        return {
            id: HOME_TAB_ID,
            title: t('agentHub.home.tab'),
            iconPath: HOME_ICON,
            create() {
                const home = createAgentsHome(homeDeps());
                return {
                    element: el('div', { className: 'agents-home-tab' }, [home.element]),
                    onShow: () => home.render(),
                    dispose: () => home.dispose(),
                };
            },
        };
    }
    async function showHome(): Promise<void> {
        const group = await options.editorGroup();
        group.openCustom(homeInput(), { preview: false });
    }
    // The status bar's summary of the agents' connections; a click opens the home.
    const agentsStatus = el('button', { className: 'status-item status-agents', attrs: { type: 'button', hidden: '', title: t('agentHub.status.title'), 'data-testid': 'ah-status' } }, [
        el('span', { className: 'ui-dot', attrs: { 'aria-hidden': 'true' } }),
        el('span', { className: 'status-agents-text' }),
    ]);
    agentsStatus.addEventListener('click', () => void showHome().catch((error: unknown) => options.onStatus(errorText(error))));
    sessions.onAgentsChange((agents) => {
        const summary = hubSummary(agents);
        agentsStatus.hidden = summary === null;
        const dot = agentsStatus.querySelector('.ui-dot');
        if (dot) {
            dot.className = `ui-dot is-${summary?.summary.tone ?? 'idle'}`;
        }
        agentsStatus.querySelector('.status-agents-text')?.replaceChildren(summary ? t('agentHub.status.text', { summary: summary.text }) : '');
    });

    const attention = el('button', { className: 'status-item', attrs: { type: 'button', hidden: '', 'data-testid': 'af-attention', title: t('chats.attention.showChats') } });
    // #508: clicking opens the chat that needs the person most, or the list when none does.
    attention.addEventListener('click', () => {
        if (!sessions.openNeedingAttention('urgent')) {
            workbench.showView('chats');
        }
    });
    workbench.editorStatus.parentElement?.prepend(attention);
    workbench.editorStatus.parentElement?.prepend(agentsStatus);

    // ---- Messages from the main process -------------------------------------
    const lastSeen = new Map<string, AgentSessionState['status']>();
    /** #509: one toast per chat. */
    const notices = createSessionNoticeTracker();
    api.onMessage((message: AgentSessionMessage) => {
        if (message.kind === 'install-progress') {
            installProgress(message);
            return;
        }
        if (message.kind === 'open-chat') {
            // #523: the person clicked the chat's system notification.
            void openChat(message.sessionId);
            return;
        }
        for (const view of views) {
            view.handle(message);
        }
        if (message.kind === 'event' && (message.event.type === 'pending-changes' || message.event.type === 'turn-end')) {
            refreshChanges(message.sessionId);
        }
        // #541: a new turn takes the last turn's outlines out of the scene.
        if (message.kind === 'event' && message.event.type === 'user') {
            options.sceneHighlight?.turnStarted();
        }
        sessions.handle(message);
        for (const board of boards) {
            board.handle(message);
        }
        // #945: an agent installed or removed changes which "Draft with agent" buttons show.
        if (message.kind === 'agents-changed') {
            instructions.refresh().catch(() => undefined);
        }
        notifyIfHidden(message);
        if (message.kind === 'sessions-changed') {
            refreshHasChat();
        }
    });

    // ---- Installing agents (AF2) --------------------------------------------
    function installProgress(progress: InstallProgress): void {
        const name = sessions.agents().find((agent) => agent.preset === progress.presetId)?.name ?? progress.presetId;
        const key = `agent-install-${progress.presetId}`;
        if (!progress.done) {
            options.notifications.progress(key, { title: progressTitle(progress, name), message: progress.line });
            return;
        }
        options.notifications.endProgress(key);
        if (progress.error) {
            options.notifications.notify('error', progress.action === 'install' ? `${name} could not be installed.` : `${name} could not be removed.`, { detail: progress.error });
        } else {
            options.notifications.notify('info', progress.action === 'install' ? `${name} is installed. Sign in or start a chat.` : `${name} was removed.`);
        }
    }

    // ---- First run (AF13) ---------------------------------------------------
    const guides = new Set<GettingStartedView>();
    let hasChat = false;
    let inlineGuide: GettingStartedView | null = null;
    let closeGuideTab: (() => void) | null = null;
    /** #532: the guide opened on its own at launch and has not closed yet (the tour waits for it). */
    let firstRunGuideOpen = false;
    const firstRunGuideClosed = (how: 'closed' | 'dismissed'): void => {
        if (firstRunGuideOpen || how === 'dismissed') {
            firstRunGuideOpen = false;
            options.onFirstRunGuide?.(how);
        }
    };
    const readOnboarded = (): string | null => {
        try {
            return localStorage.getItem(ONBOARDED_KEY);
        } catch {
            return null;
        }
    };
    function finishGuide(how: 'closed' | 'dismissed' = 'closed'): void {
        try {
            localStorage.setItem(ONBOARDED_KEY, 'true');
        } catch {
            // Without storage the guide may show again; nothing else depends on it.
        }
        inlineGuide?.element.remove();
        if (inlineGuide) {
            guides.delete(inlineGuide);
            inlineGuide = null;
        }
        // Reported before the tab closes, whose own "closed" would let the tour start after a dismissal.
        firstRunGuideClosed(how);
        closeGuideTab?.();
    }
    function createGuide(): GettingStartedView {
        return createGettingStartedView({
            setup: {
                api,
                onStatus: options.onStatus,
                runInTerminal: options.runInTerminal,
                refresh: (probe) => sessions.refreshAgents(probe),
                replace: () => void sessions.refreshAgents(false),
            },
            hasFolder: options.hasFolder,
            hasChat: () => hasChat,
            agents: () => sessions.agents(),
            openFolder: options.openFolder,
            startChat: async (ref) => {
                const before = hasChat;
                await sessions.newChat(ref);
                await refreshHasChat();
                if (hasChat && !before) {
                    finishGuide();
                }
            },
            skip: () => finishGuide('closed'),
            dismiss: () => finishGuide('dismissed'),
        });
    }
    function guideInput(): CustomEditorInput {
        return {
            id: GUIDE_TAB_ID,
            title: 'Getting Started',
            iconName: 'guide.md',
            create(context) {
                const guide = createGuide();
                guides.add(guide);
                closeGuideTab = () => context.close();
                return {
                    element: el('div', { className: 'af-guide-tab' }, [guide.element]),
                    onShow: () => guide.render(),
                    dispose: () => {
                        guides.delete(guide);
                        closeGuideTab = null;
                        // #532: closing the first-run guide's tab lets the tour start.
                        firstRunGuideClosed('closed');
                    },
                };
            },
        };
    }
    function renderGuides(): void {
        for (const guide of guides) {
            guide.render();
        }
    }
    async function refreshHasChat(): Promise<void> {
        try {
            hasChat = (await api.listProjects()).some((project) => project.sessions.length > 0);
        } catch {
            // Keeps the last answer.
        }
        renderGuides();
    }
    async function showGettingStarted(): Promise<void> {
        const group = await options.editorGroup();
        group.openCustom(guideInput(), { preview: false });
    }
    sessions.onAgentsChange(() => renderGuides());
    // The guide opens on its own only on a first run: never once done or skipped, never for someone with chats.
    void refreshHasChat().then(() => {
        if (!shouldShowOnboarding(readOnboarded(), hasChat)) {
            options.onFirstRunGuide?.('absent');
            return;
        }
        firstRunGuideOpen = true;
        options.onFirstRunGuide?.('open');
        const welcome = workbench.editorArea.querySelector<HTMLElement>('[data-testid="welcome"]');
        if (welcome?.isConnected) {
            inlineGuide = createGuide();
            guides.add(inlineGuide);
            welcome.append(inlineGuide.element);
        } else {
            void showGettingStarted();
        }
    });

    function notifyIfHidden(message: AgentSessionMessage): void {
        if (message.kind !== 'event') {
            return;
        }
        const { sessionId, event } = message;
        const visible = activeChatId === sessionId && document.hasFocus();
        notifySystem(sessionId, event);
        // #713: the chime of notifications.agentSound (off by default).
        const soundKind = agentNoticeKind(event);
        if (shouldPlayAgentSound(soundKind, document.hasFocus(), currentChatPreferences())) {
            playAgentChime(soundKind === 'finished' ? 'up' : 'down');
        }
        // #540: the in-app toast says what the system notification says (agents.notify.*), in the IDE's language.
        if (event.type === 'permission' && !visible) {
            notify(sessionId, 'warning', 'approval');
        } else if (event.type === 'turn-end' && !visible && event.stopReason !== 'cancelled') {
            notify(sessionId, event.stopReason === 'error' ? 'error' : 'info', event.stopReason === 'error' ? 'failed' : 'finished');
        }
        if (event.type === 'status') {
            lastSeen.set(sessionId, event.status);
        }
        // #509: read here or in another window: its toast closes.
        if (event.type === 'read') {
            notices.close(sessionId);
        }
    }

    /**
     * #523: with the window in the background, an operating-system notification
     * too (main shows it only while the window is not focused; a click sends `open-chat`).
     */
    function notifySystem(sessionId: string, event: AgentNoticeEvent): void {
        const kind = shouldNotifySystem(event, document.hasFocus(), options.systemNotifications?.() ?? true);
        if (!kind) {
            return;
        }
        api.get(sessionId).then((state) => {
            const body = t(SYSTEM_NOTICE_KEYS[kind], { agent: state.agentName });
            return api.systemNotify(sessionId, { title: state.title, body, attention: kind === 'approval' });
        }).catch(() => undefined);
    }

    function notify(sessionId: string, severity: 'info' | 'warning' | 'error', kind: AgentNoticeKind): void {
        // #509: the title is read asynchronously; a chat opened meanwhile drops this toast.
        const claim = notices.claim(sessionId);
        const show = (message: string): void => {
            notices.show(sessionId, claim, () => {
                const handle = options.notifications.notify(severity, message, {
                    actions: [{ label: t('agents.notify.openChat'), run: () => void openChat(sessionId) }],
                    // A finished chat is news, not a question: it fades (paused while read); approvals and failures stay.
                    ...(severity === 'info' ? { timeoutMs: FINISHED_TOAST_MS } : {}),
                    onDismiss: () => notices.forget(sessionId, handle),
                });
                return handle;
            });
        };
        api.get(sessionId).then((state) => {
            show(`${state.title}: ${t(SYSTEM_NOTICE_KEYS[kind], { agent: state.agentName })}`);
        }).catch(() => show(t(SYSTEM_NOTICE_KEYS[kind], { agent: t('agents.notify.someAgent') })));
    }

    options.registry.register({ id: 'chat.new', category: 'Chat', title: t('command.chat.new'), run: () => void sessions.newChat() });
    // #1095: the Agents home and a check of every connection.
    options.registry.register({ id: 'agents.showHome', category: 'Agents', title: t('agentHub.home.command'), run: () => {
        showHome().catch((error: unknown) => options.onStatus(errorText(error)));
    } });
    options.registry.register({ id: 'agents.checkConnections', category: 'Agents', title: t('agentHub.home.checkCommand'), run: () => void inlineHome.checkAll() });
    options.registry.register({ id: 'chat.showGettingStarted', category: 'Chat', title: t('command.chat.showGettingStarted'), run: () => {
        showGettingStarted().catch((error: unknown) => options.onStatus(setupErrorText(error)));
    } });
    options.registry.register({ id: 'chat.openBoard', category: 'Chat', title: t('board.open'), run: () => {
        openBoard().catch((error: unknown) => options.onStatus(errorText(error)));
    } });
    // #951: dictation in the composer of the chat on screen (else the last one shown).
    options.registry.register({ id: 'chat.dictate', category: 'Chat', title: t('dictation.command'), run: () => {
        const target = activeChatId ?? lastChatId;
        const view = target ? viewOf(target) : undefined;
        if (!view) {
            options.onStatus(t('dictation.noChat'));
            return;
        }
        view.focus();
        view.toggleDictation();
    } });
    if (options.automations) {
        options.registry.register({ id: 'chat.openAutomations', category: 'Chat', title: t('automations.open'), run: () => {
            openAutomations().catch((error: unknown) => options.onStatus(errorText(error)));
        } });
    }
    if (options.futures) {
        options.registry.register({ id: 'futures.explore', category: 'Chat', title: t('futures.command.explore'), run: () => {
            openFutures(true).catch((error: unknown) => options.onStatus(errorText(error)));
        } });
        options.registry.register({ id: 'futures.show', category: 'Chat', title: t('futures.command.show'), run: () => {
            openFutures(false).catch((error: unknown) => options.onStatus(errorText(error)));
        } });
    }
    options.registry.register({ id: 'chat.showChats', category: 'Chat', title: t('command.chat.showChats'), run: () => workbench.showView('chats') });
    // #942: these keys (Ctrl/Cmd+Shift+J, Ctrl+[ and Ctrl+]) mean something to a shell, so the terminal keeps them.
    const outsideTerminal = (): boolean => !(document.activeElement instanceof Element && document.activeElement.closest('.xterm') !== null);
    // #508/#942: walks the "Needs you" group, from the chat on screen (approvals, then failures, then unread).
    options.registry.register({ id: 'chat.nextNeedingAttention', category: 'Chat', title: t('chats.nextNeedingAttention'), enabled: outsideTerminal, run: () => {
        if (!sessions.openNeedingAttention('next')) {
            options.onStatus(t('chats.nothingNeedsYou'));
        }
    } });
    // #592: the side question box of the chat on screen (else the last one shown that is still open).
    options.registry.register({ id: 'chat.askSide', category: 'Chat', title: t('command.chat.askSide'), run: () => {
        const target = activeChatId ?? lastChatId;
        const view = target ? viewOf(target) : undefined;
        if (!view) {
            options.onStatus(t('side.noChat'));
            return;
        }
        view.askSide();
    } });
    // #942: the previous / next chat of this project's list, as it is filtered and sorted.
    for (const [id, title, step] of [['chat.previousChat', t('chats.previousChat'), -1], ['chat.nextChat', t('chats.nextChat'), 1]] as const) {
        options.registry.register({ id, category: 'Chat', title, enabled: outsideTerminal, run: () => {
            if (!sessions.cycle(step)) {
                options.onStatus(t('chats.noOtherChat'));
            }
        } });
    }
    options.registry.register({ id: 'chat.searchChats', category: 'Chat', title: t('chats.searchCommand'), run: () => {
        workbench.showView('chats');
        sessions.focusSearch();
    } });
    // #538: the chat on screen (else the last one shown that is still open), as Markdown.
    options.registry.register({ id: 'chat.exportMarkdown', category: 'Chat', title: t('chat.exportCommand'), run: () => {
        const target = activeChatId ?? lastChatId;
        if (!target || !viewOf(target)) {
            options.onStatus(t('chat.exportNoChat'));
            return;
        }
        void exportChat(target);
    } });

    // #541 (O38): the last finished turn of the chat on screen (else the last one shown) in the scene.
    options.registry.register({ id: 'chat.showLastTurnInScene', category: 'Chat', title: t('chat.sceneHighlight.command'), run: () => {
        const target = activeChatId ?? lastChatId;
        const state = target ? viewOf(target)?.state ?? null : null;
        const hooks = options.sceneHighlight;
        if (!state || !hooks) {
            options.onStatus(t('chat.sceneHighlight.noChat'));
            return;
        }
        const end = lastTurnEndIndex(state.items);
        if (end < 0) {
            options.onStatus(t('chat.sceneHighlight.noTurn'));
            return;
        }
        void hooks.show(turnHighlightFiles(state, end));
    } });
    options.registry.register({ id: 'chat.clearSceneHighlight', category: 'Chat', title: t('chat.sceneHighlight.clearCommand'), run: () => void options.sceneHighlight?.clear() });

    async function exportChat(sessionId: string): Promise<void> {
        try {
            const written = await api.exportMarkdown(sessionId);
            if (written) {
                options.onStatus(t('chat.exported', { path: written.path }));
            }
        } catch (error) {
            options.onStatus(t('chat.exportFailed', { error: errorText(error) }));
        }
    }
    options.registry.register({ id: 'layout.toggleLiveAnalysis', category: 'View', title: t('command.layout.toggleLiveAnalysis'), run: () => {
        const shell = workbench.dockArea.parentElement;
        setDockHidden(!shell?.classList.contains('dock-hidden'));
    } });

    setDockHidden(readDockHidden(), false);
    // #269: the window opens on the Chats view, with the live analysis column on the right.
    workbench.showView('chats');
    renderDock();
    instructions.refresh().catch(() => undefined);

    return {
        sessions,
        openChat,
        newChat: (agentRef?: string) => sessions.newChat(agentRef),
        draftInChat,
        attachInChat,
        sendInChat,
        resolveCustomEditor,
        findInChats(): boolean {
            if (!sessions.hasFocus()) {
                return false;
            }
            sessions.focusSearch();
            return true;
        },
        analysisProgress(progress): void {
            dockAnalysis = progress;
            renderDock();
        },
        folderChanged(): void {
            renderDock();
            renderGuides();
            workbench.showView('chats');
            sessions.refresh().catch(() => undefined);
            for (const view of automationViews) {
                void view.refresh();
            }
            for (const view of futuresViews) {
                void view.refresh();
            }
            for (const board of boards) {
                board.refresh().catch(() => undefined);
            }
            instructions.refresh().catch(() => undefined);
        },
    };
}

function readDockHidden(): boolean {
    try {
        return parseDockHidden(localStorage.getItem(DOCK_HIDDEN_KEY));
    } catch {
        return parseDockHidden(null);
    }
}

function errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

