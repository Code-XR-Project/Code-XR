import type { AgentFlowFollowInfo } from '@codexr/core/agent-context/agentActions';
import { describeFollow, resolveFollow, type FollowCandidate, type FollowContext, type FollowResolution } from '@codexr/core/agent-flow/agentFlowFollow';
import { followedAgentSessions, openAgentFlowInScenes, waitForAgentFlowScene } from '@codexr/core/agent-flow/agentFlowService';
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

const CLAUDE_CODE = 'claude-code:';

/** What to do when a chat that was waited for has a transcript. */
type Start = (target: string, sessionId: string) => Promise<void>;

const sourcesOf = (target: string): FollowCandidate[] => listAgentTraceSources(target).map(summarizeSource);

export class ChatFollower {
    private readonly options: ChatFollowerOptions;
    private followed: AgentFlowFollowInfo | null = null;
    /** Waiting for a chat's transcript to appear (followWhenStarted). */
    private wait: { readonly timer: NodeJS.Timeout; readonly sessionId: string; readonly start: Start } | null = null;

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
    public async follow(target: string, follow: string | null, show = true): Promise<void> {
        const resolution = resolveFollow(follow, sourcesOf(target), this.options.context());
        let summary = describeFollow(resolution);
        let sourceId = resolution.sourceId;
        if (sourceId) {
            const ready = await waitForAgentFlowScene(target, this.options.sceneTimeoutMs ?? 15_000);
            const reached = ready ? openAgentFlowInScenes(target, sourceId, show) : 0;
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
        this.whenStarted(sessionId, (target, id) => this.follow(target, id));
    }

    /**
     * The window of the chat `from` goes on as `to` (`/clear`, `/resume`;
     * #1304): a scene that shows `from` shows `to` from its first message, in
     * whatever view it is. One that shows another chat stays with it.
     */
    public goesOn(from: string, to: string): void {
        if (this.wait?.sessionId === from) {
            // It ended before its first message, as when /clear is typed twice (#1331).
            this.whenStarted(to, this.wait.start);
            return;
        }
        const shows = (target: string | null): boolean => target !== null && followedAgentSessions(target).includes(`${CLAUDE_CODE}${from}`);
        if (shows(this.options.target())) {
            this.whenStarted(to, async (target, id) => {
                if (shows(target)) {
                    await this.follow(target, id, false);
                }
            });
        }
    }

    private whenStarted(sessionId: string, start: Start): void {
        this.stopWaiting();
        const timer = setInterval(() => {
            const target = this.options.target();
            if (target === null) {
                this.stopWaiting();
                return;
            }
            if (claudeCodeTranscriptFile(sessionId) && resolveFollow(sessionId, sourcesOf(target)).exact) {
                this.stopWaiting();
                void start(target, sessionId).catch(() => undefined);
            }
        }, this.options.pollMs ?? 1500);
        timer.unref();
        this.wait = { timer, sessionId, start };
    }

    /** The scene is closed: it follows nobody, and no chat is waited for. */
    public stop(): void {
        this.stopWaiting();
        this.followed = null;
    }

    private stopWaiting(): void {
        if (this.wait) {
            clearInterval(this.wait.timer);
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
