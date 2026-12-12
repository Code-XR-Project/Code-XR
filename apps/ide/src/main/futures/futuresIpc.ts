import { isSupportedExtension } from '@codexr/core/analysis/languages/supportedLanguages';
import { sourcePathCheck } from '@codexr/core/metrics/branchMetricsCompare';
import { branchMetricsMeasure } from '@codexr/core/futures/futuresOrchestrator';
import type { IpcMainInvokeEvent, WebContents } from '../host/desktop.ts';
import { FUTURES_IPC_CHANNELS, FUTURES_IPC_EVENTS } from '../../shared/futures.ts';
import type { AgentSessionsRuntime } from '../agentSessions/agentSessionsRuntime.ts';
import { channelLog } from '../log.ts';
import { isWorkspaceTrusted } from '../trust/workspaceTrust.ts';
import { currentWorkspaceInfo } from '../workspace/workspaceWindows.ts';
import { CLAUDE_CODE_REF } from './chatFutureAgent.ts';
import { FuturesService, type FuturesWindow } from './futuresService.ts';

type Handle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;

const log = channelLog('ide');

/**
 * #1004: the main-process side of `window.codexr.futures`, registered
 * through ipc.ts's `handle` (trusted frames only). The calling window decides
 * the folder (never a path from the page); the start form is validated in
 * futuresInput.ts, a future is named by its letter, and the chats each future
 * drives are the window's own Claude Code chats (agentSessionService), bound
 * to the future's worktree.
 */
export function registerFuturesHandlers(handle: Handle, agentSessions: AgentSessionsRuntime, isSmoke: boolean): FuturesService {
    const measureFiles = agentSessions.measureFiles;
    const service = new FuturesService({
        worktreeStorageDir: agentSessions.worktreeStorageDir,
        measure: measureFiles ? branchMetricsMeasure(measureFiles, sourcePathCheck(isSupportedExtension)) : null,
        runsAllowed: !isSmoke,
        watch: !isSmoke,
        log: (line) => log.info(`[futures] ${line}`),
    });
    const windows = new Map<number, FuturesWindow>();
    const windowOf = (contents: WebContents): FuturesWindow => {
        let window = windows.get(contents.id);
        if (!window) {
            const { service: chats, portOf } = agentSessions;
            const port = () => portOf(contents);
            const created: FuturesWindow = {
                id: contents.id,
                root: () => (contents.isDestroyed() ? null : currentWorkspaceInfo(contents)?.root ?? null),
                trusted: () => !contents.isDestroyed() && isWorkspaceTrusted(contents),
                isDestroyed: () => contents.isDestroyed(),
                send: (state) => {
                    if (!contents.isDestroyed()) {
                        contents.send(FUTURES_IPC_EVENTS.futuresChanged, state);
                    }
                },
                chats: {
                    createInWorktree: (agentRef, worktree, title) => chats.createInWorktree(port(), agentRef, worktree, title),
                    prompt: (chatId, text) => chats.prompt(port(), chatId, text, []),
                    cancel: (chatId) => chats.cancel(port(), chatId),
                    get: (chatId) => chats.get(port(), chatId),
                    observe: (chatId, listener) => chats.observe(chatId, listener),
                    markWorktreeRemoved: (chatId) => chats.markWorktreeRemoved(port(), chatId),
                    claudeCode: async () => {
                        const claude = (await chats.listAgents(port())).find((agent) => agent.ref === CLAUDE_CODE_REF);
                        if (!claude || claude.availability === 'missing') {
                            return { ok: false, message: 'Claude Code is not installed. Install it from the Chats view (New chat > Claude Code), then try again.' };
                        }
                        if (claude.availability === 'needs-login') {
                            return { ok: false, message: 'Claude Code needs you to sign in. Start a Claude Code chat and sign in, then try again.' };
                        }
                        return { ok: true, message: null };
                    },
                },
            };
            window = created;
            windows.set(contents.id, created);
            contents.once('destroyed', () => {
                windows.delete(created.id);
                service.windowClosed(created.id);
            });
        }
        return window;
    };
    const C = FUTURES_IPC_CHANNELS;
    handle(C.futuresState, (event) => service.state(windowOf(event.sender)));
    handle(C.futuresStart, (event, input) => service.start(windowOf(event.sender), input));
    handle(C.futuresCancel, (event) => service.cancel(windowOf(event.sender)));
    handle(C.futuresAdopt, (event, futureId) => service.adopt(windowOf(event.sender), futureId));
    handle(C.futuresDiscard, (event) => service.discard(windowOf(event.sender)));
    return service;
}
