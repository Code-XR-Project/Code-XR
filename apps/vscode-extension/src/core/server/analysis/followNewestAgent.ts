import { AgentVoiceMailbox } from '../../voice/agentVoiceMailbox';
import type { AgentTraceSourceSummary } from '../../agent-flow/agentFlowModels';
import { resolveFollow } from '../../agent-flow/agentFlowFollow';
import { hasAgentFlowScene, openAgentFlowInScenes, waitForAgentFlowScene } from '../../agent-flow/agentFlowScenes';
import { listAgentTraceSources, summarizeSource } from '../../agent-flow/agentTraceSources';

/**
 * Opens Agent Flow in the running scenes of a project on the chat that is
 * open now (#1217, #1218): the newest live agent session, or the newest one
 * recorded when none runs. For a host the person drives by hand (the VS Code
 * extension), where no chat asks for itself as `/code-xr` does.
 */

export interface FollowedAgent {
    /** The session on the table, or null: the scene stays as it was. */
    readonly source: AgentTraceSourceSummary | null;
    /** What the person should know: why there is no session, or that it is a past one. */
    readonly note: string | null;
}

export const NO_AGENT_SESSION = 'no Claude Code or Codex session was found for this folder.';

const CLAUDE_CODE_SOURCE = 'claude-code:';

/** The agent session Agent Flow would follow in `root` now, without touching any scene. */
export function newestAgentSession(root: string): FollowedAgent {
    const sources = listAgentTraceSources(root).map(summarizeSource);
    const { sourceId, note } = resolveFollow('current', sources);
    const source = sources.find((candidate) => candidate.id === sourceId) ?? null;
    return source ? { source, note } : { source: null, note: `Agent Flow is not shown: ${NO_AGENT_SESSION}` };
}

/** The scene talks to the chat it follows, not to another one open in the same folder (#1169). Only Claude Code chats listen. */
export async function talkToFollowedChat(root: string, sourceId: string, mailbox: Pick<AgentVoiceMailbox, 'setOwner'> = new AgentVoiceMailbox()): Promise<void> {
    if (sourceId.startsWith(CLAUDE_CODE_SOURCE)) {
        await mailbox.setOwner(root, sourceId.slice(CLAUDE_CODE_SOURCE.length)).catch(() => undefined);
    }
}

export async function followNewestAgent(root: string, options: { readonly timeoutMs?: number; readonly mailbox?: Pick<AgentVoiceMailbox, 'setOwner'> } = {}): Promise<FollowedAgent> {
    const newest = newestAgentSession(root);
    if (!newest.source) {
        return newest;
    }
    const ready = hasAgentFlowScene(root) || await waitForAgentFlowScene(root, options.timeoutMs ?? 15_000);
    if (!ready || openAgentFlowInScenes(root, newest.source.id) === 0) {
        return { source: null, note: 'Agent Flow could not be opened in this scene. Pick the session in the scene\'s Analyses menu.' };
    }
    await talkToFollowedChat(root, newest.source.id, options.mailbox);
    return newest;
}
