import type { AgentFlowFollowInfo } from '@codexr/core/agent-context/agentActions';
import { describeFollow, resolveFollow, type FollowCandidate, type FollowContext, type FollowResolution } from '@codexr/core/agent-flow/agentFlowFollow';
import { openAgentFlowInScenes, waitForAgentFlowScene } from '@codexr/core/agent-flow/agentFlowService';
import { listAgentTraceSources, summarizeSource } from '@codexr/core/agent-flow/agentTraceSources';
import { claudeCodeTranscriptFile } from '@codexr/core/agent-flow/sessionStores';

/** Which chat the open scene follows in Agent Flow (#1124). */

export interface ChatFollowerOptions {
    /** The folder of the open scene, or null when none is. */
    readonly target: () => string | null;
    /** Who is asking, for "the current session". */
    readonly context: () => FollowContext;
    /** The scene shows the Claude Code session that was asked for by its id. */
    readonly onOwnChat: (sessionId: string) => Promise<void>;
    /** How long to wait for the scene's Agent Flow to come up (ms). */
    readonly sceneTimeoutMs?: number;
    /** How often `followWhenStarted` looks for the chat (ms). */
    readonly pollMs?: number;
}

const sourcesOf = (target: string): FollowCandidate[] => listAgentTraceSources(target).map(summarizeSource);

export class ChatFollower {
    private readonly options: ChatFollowerOptions;
    private followed: AgentFlowFollowInfo | null = null;
    /** Waiting for a chat's transcript to appear (followWhenStarted). */
    private wait: NodeJS.Timeout | null = null;

    public constructor(options: ChatFollowerOptions) {
        this.options = options;
    }

    /** What the scene follows, when it was asked for. */
    public get current(): AgentFlowFollowInfo | null {
        return this.followed;
    }

    /**
     * Opens Agent Flow in the scene of `target` on the session `follow` names.
     * The mode and the session are the server's state, published to the
     * scene's room: a page that connects later gets both in the room snapshot
     * it joins with, so it lands in Agent Flow too.
     */
    public async follow(target: string, follow: string | null): Promise<void> {
        const resolution = resolveFollow(follow, sourcesOf(target), this.options.context());
        let summary = describeFollow(resolution);
        let sourceId = resolution.sourceId;
        if (sourceId) {
            const ready = await waitForAgentFlowScene(target, this.options.sceneTimeoutMs ?? 15_000);
            const reached = ready ? openAgentFlowInScenes(target, sourceId) : 0;
            if (reached === 0) {
                sourceId = null;
                summary = 'Agent Flow could not be opened in this scene; it shows its default view. Pick the session in the scene\'s Analyses menu.';
            }
        }
        const candidate = sourceId ? resolution.candidate : null;
        this.followed = {
            sourceId,
            agent: candidate?.agent ?? null,
            label: candidate?.label ?? null,
            live: candidate?.live ?? false,
            summary,
        };
        const own = sourceId ? askedById(resolution, follow) : null;
        if (own) {
            await this.options.onOwnChat(own);
        }
    }

    /**
     * Follows a Claude Code chat that has no transcript yet (#1144): Claude
     * Code writes it with the chat's first message, and `/code-xr` answered
     * without a model turn can be the first thing typed. Looks for the file
     * until it is there, the scene stops, or another chat is asked for.
     */
    public followWhenStarted(sessionId: string): void {
        this.stopWaiting();
        this.wait = setInterval(() => {
            const target = this.options.target();
            if (target === null) {
                this.stopWaiting();
                return;
            }
            if (claudeCodeTranscriptFile(sessionId) && resolveFollow(sessionId, sourcesOf(target)).exact) {
                this.stopWaiting();
                void this.follow(target, sessionId).catch(() => undefined);
            }
        }, this.options.pollMs ?? 1500);
        this.wait.unref();
    }

    /** The scene is closed: it follows nobody, and no chat is waited for. */
    public stop(): void {
        this.stopWaiting();
        this.followed = null;
    }

    private stopWaiting(): void {
        if (this.wait) {
            clearInterval(this.wait);
            this.wait = null;
        }
    }
}

/** The Claude Code session `follow` named by its id, when that is the one found. */
function askedById({ exact, candidate }: FollowResolution, follow: string | null): string | null {
    return exact && candidate?.kind === 'claude-code' && follow && candidate.id.endsWith(follow)
        ? candidate.id.slice(candidate.id.indexOf(':') + 1)
        : null;
}
