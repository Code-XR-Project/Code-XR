import type { FutureAgentResult, FutureAgentRunner } from '@codexr/core/futures/futuresOrchestrator';
import type { AgentSessionState, SessionEvent, SessionWorktree } from '../../shared/agentSession.ts';
import { PERMISSION_ACTIVITY_PREFIX } from './futuresView.ts';

/**
 * #1004: the IDE's agent for an alternative future: a NORMAL Claude Code
 * chat (project rule: agent chats in the IDE always rely on Claude Code
 * sessions), bound to the worktree the futures controller already created
 * for that future, titled `futureTitle(future)` and sent the core's prompt.
 * The person follows it, and answers its permission requests, like any chat.
 *
 * - Binding: `chats.createInWorktree` stores the future's worktree record on
 *   the chat with owner `futures`, so the chat works in it but never commits,
 *   merges or removes it (the futures service does, then marks it removed).
 * - Turn end: `chats.prompt` resolves when the chat's turn ended (the chat
 *   service awaits the agent's `session/prompt` answer and records a
 *   `turn-end`); its stop reason decides ok or not. A failure inside the turn
 *   is recorded by the chat as an error notice plus `turn-end: error`, and
 *   that notice is the future's error.
 * - Live report: tool calls become the activity line, a permission request
 *   becomes "Waiting for your permission in chat ...", the Claude Code session
 *   id and the chat id are reported as soon as they are known.
 * - Cancel: the futures signal cancels the chat's turn.
 */

export interface FutureChatsPort {
    /** A chat of `agentRef` bound to an existing worktree, titled `title`. */
    createInWorktree(agentRef: string, worktree: SessionWorktree, title: string): Promise<AgentSessionState>;
    /** Sends a message; resolves once the turn ended (whatever its outcome). */
    prompt(chatId: string, text: string): Promise<void>;
    cancel(chatId: string): Promise<void>;
    get(chatId: string): Promise<AgentSessionState>;
    observe(chatId: string, listener: (event: SessionEvent, state: AgentSessionState) => void): () => void;
}

/** The agent every future runs: Claude Code over ACP. */
export const CLAUDE_CODE_REF = 'acp:claude';

const MAX_ACTIVITY = 160;

function clip(value: string, max = MAX_ACTIVITY): string {
    const line = value.replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

/** The activity line for a tool call, or null when it says nothing new. */
export function toolActivity(event: Extract<SessionEvent, { type: 'tool' }>): string | null {
    if (event.parentToolUseId) {
        return null;
    }
    const location = event.locations?.[0]?.path;
    const title = event.title?.trim();
    if (title) {
        return clip(title);
    }
    if (event.toolName) {
        return clip(location ? `${event.toolName} ${location.split(/[\\/]/).pop() ?? ''}` : event.toolName);
    }
    return null;
}

/** What a chat's last turn came to, as a future's result. */
export function futureResultOf(state: AgentSessionState): FutureAgentResult {
    const items = state.items;
    let endIndex = -1;
    for (let index = items.length - 1; index >= 0; index -= 1) {
        if (items[index]?.kind === 'turn-end') {
            endIndex = index;
            break;
        }
    }
    const end = endIndex >= 0 ? items[endIndex] : undefined;
    const before = endIndex >= 0 ? items.slice(0, endIndex) : items;
    let summary: string | null = null;
    let errorText: string | null = null;
    for (let index = before.length - 1; index >= 0; index -= 1) {
        const item = before[index];
        if (!item || item.kind === 'user') {
            break;
        }
        if (summary === null && item.kind === 'assistant' && item.text.trim()) {
            summary = item.text.trim();
        }
        if (errorText === null && item.kind === 'notice' && item.level === 'error') {
            errorText = item.text;
        }
    }
    const agentSessionId = state.agentSessionId ?? null;
    if (!end || end.kind !== 'turn-end') {
        return { ok: false, error: errorText ?? 'The chat ended without an answer.', summary, agentSessionId };
    }
    switch (end.stopReason) {
        case 'end_turn':
        case 'max_turn_requests':
        case 'max_tokens':
            // The agent stopped on its own; whatever it changed is measured.
            return { ok: true, summary, agentSessionId };
        case 'cancelled':
            return { ok: false, error: 'Cancelled in the chat.', summary, agentSessionId };
        case 'refusal':
            return { ok: false, error: 'The agent refused the task.', summary, agentSessionId };
        default:
            return { ok: false, error: errorText ?? 'The agent stopped with an error; see its chat.', summary, agentSessionId };
    }
}

export function chatFutureAgent(chats: FutureChatsPort, agentRef: string = CLAUDE_CODE_REF): FutureAgentRunner {
    return async (run) => {
        if (run.signal.aborted) {
            return { ok: false, error: 'Cancelled.' };
        }
        const worktree: SessionWorktree = {
            branch: run.worktree.branch,
            path: run.worktree.path,
            cwd: run.worktree.cwd,
            baseCommit: run.worktree.baseCommit,
            repoRoot: run.worktree.repoRoot,
        };
        const chat = await chats.createInWorktree(agentRef, worktree, run.title);
        const chatId = chat.id;
        run.report({ chatId, activity: 'Starting Claude Code' });
        let waiting = 0;
        const stop = chats.observe(chatId, (event, state) => {
            switch (event.type) {
                case 'agent-session':
                    run.report({ agentSessionId: event.agentSessionId });
                    break;
                case 'permission':
                    waiting += 1;
                    run.report({ activity: clip(`${PERMISSION_ACTIVITY_PREFIX} in chat ${state.title}: ${event.title}`) });
                    break;
                case 'permission-resolved':
                    waiting = Math.max(0, waiting - 1);
                    if (waiting === 0) {
                        run.report({ activity: 'Working' });
                    }
                    break;
                case 'tool': {
                    const activity = waiting === 0 ? toolActivity(event) : null;
                    if (activity) {
                        run.report({ activity });
                    }
                    break;
                }
                default:
                    break;
            }
        });
        const onAbort = (): void => {
            void chats.cancel(chatId).catch(() => undefined);
        };
        run.signal.addEventListener('abort', onAbort, { once: true });
        try {
            await chats.prompt(chatId, run.prompt);
            const result = futureResultOf(await chats.get(chatId));
            return run.signal.aborted ? { ...result, ok: false, error: 'Cancelled.' } : result;
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        } finally {
            run.signal.removeEventListener('abort', onAbort);
            stop();
        }
    };
}
