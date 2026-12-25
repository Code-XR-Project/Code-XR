import type { AgentFlowFollowInfo } from '@codexr/core/agent-context/agentActions';
import { describeFollow, resolveFollow, type FollowCandidate, type FollowContext, type FollowResolution } from '@codexr/core/agent-flow/agentFlowFollow';
import { followedAgentSessions, openAgentFlowInScenes, waitForAgentFlowScene } from '@codexr/core/agent-flow/agentFlowService';
import { agentTraceSourcesWith, summarizeSource } from '@codexr/core/agent-flow/agentTraceSources';
import { claudeCodeTranscriptFile } from '@codexr/core/agent-flow/sessionStores';

/** Which chat the open scene follows in Agent Flow (#1124). */

export interface ChatFollowerOptions {
    /** The folder of the open scene, or null when none is. */
    readonly target: () => string | null;
    /** Who is asking, for "the current session". */
    readonly context: () => FollowContext;
    /** The scene shows the Claude Code session that was asked for by its id, at `since`. */
    readonly onOwnChat: (sessionId: string, since: number) => Promise<void>;
    /** How long to wait for the scene's Agent Flow to come up (ms). */
    readonly sceneTimeoutMs?: number;
    /** How often `followWhenStarted` looks for the chat (ms). */
    readonly pollMs?: number;
}

const CLAUDE_CODE = 'claude-code:';

/** What to do when a chat that was waited for has a transcript. */
type Start = (target: string, sessionId: string) => Promise<void>;

/** `asked`: a chat by its id, or what `follow` can be told instead. */
const sourcesOf = (target: string, asked: string | null): FollowCandidate[] => agentTraceSourcesWith(target, `${CLAUDE_CODE}${asked ?? ''}`).map(summarizeSource);

export class ChatFollower {
    private readonly options: ChatFollowerOptions;
    private followed: AgentFlowFollowInfo | null = null;
    /** Chats whose transcript has not appeared, with what to do then: the one asked for, and those that go on after `/clear`. */
    private readonly waits = new Map<string, { readonly timer: NodeJS.Timeout; readonly start: Start }>();
    /** The chats the scene is switching to: its Agent Flow can take a while to come up. */
    private readonly switching = new Map<string, Promise<void>>();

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
     * it joins with, so it lands in Agent Flow too. `since`: when it was asked for.
     */
    public follow(target: string, follow: string | null, { show = true, since = Date.now() } = {}): Promise<void> {
        const switched = this.switchTo(target, follow, show, since);
        if (follow) {
            this.isSwitching(follow, switched);
        }
        return switched;
    }

    private isSwitching(sessionId: string, switched: Promise<void>): void {
        const done = switched.catch(() => undefined).then(() => {
            if (this.switching.get(sessionId) === done) {
                this.switching.delete(sessionId);
            }
        });
        this.switching.set(sessionId, done);
    }

    private async switchTo(target: string, follow: string | null, show: boolean, since: number): Promise<void> {
        const resolution = resolveFollow(follow, sourcesOf(target, follow), this.options.context());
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
            await this.options.onOwnChat(own, since);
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
        this.whenStarted(sessionId, (target, id) => {
            // The person asked for this one: whoever went on meanwhile does not take the scene from it.
            this.stopWaiting();
            return this.follow(target, id);
        });
    }

    /**
     * The window of the chat `from` goes on as `to` (`/clear`, `/resume`;
     * #1304): a scene that shows `from` shows `to` from its first message, in
     * whatever view it is. One that shows another chat stays with it.
     */
    public goesOn(from: string, to: string): void {
        const wait = this.waits.get(from);
        if (wait) {
            // It ended before its first message, as when /clear is typed twice (#1331).
            this.stopWaitingFor(from);
            this.whenStarted(to, wait.start);
            return;
        }
        const switched = this.switching.get(from);
        if (switched) {
            // So does a chat that ends before the scene is there.
            this.isSwitching(to, switched.then(() => this.goesOn(from, to)));
            return;
        }
        const shows = (target: string | null): boolean => target !== null && followedAgentSessions(target).includes(`${CLAUDE_CODE}${from}`);
        if (shows(this.options.target())) {
            this.whenStarted(to, async (target, id) => {
                if (shows(target)) {
                    await this.follow(target, id, { show: false });
                }
            });
        }
    }

    private whenStarted(sessionId: string, start: Start): void {
        this.stopWaitingFor(sessionId);
        const timer = setInterval(() => {
            const target = this.options.target();
            if (target === null) {
                this.stopWaiting();
                return;
            }
            if (claudeCodeTranscriptFile(sessionId) && resolveFollow(sessionId, sourcesOf(target, sessionId)).exact) {
                this.stopWaitingFor(sessionId);
                void start(target, sessionId).catch(() => undefined);
            }
        }, this.options.pollMs ?? 1500);
        timer.unref();
        this.waits.set(sessionId, { timer, start });
    }

    /** The scene is closed: it follows nobody, and no chat is waited for. */
    public stop(): void {
        this.stopWaiting();
        this.followed = null;
    }

    private stopWaitingFor(sessionId: string): void {
        clearInterval(this.waits.get(sessionId)?.timer);
        this.waits.delete(sessionId);
    }

    private stopWaiting(): void {
        for (const sessionId of [...this.waits.keys()]) {
            this.stopWaitingFor(sessionId);
        }
    }
}

/** The Claude Code session `follow` named by its id, when that is the one found. */
function askedById({ exact, candidate }: FollowResolution, follow: string | null): string | null {
    return exact && candidate?.kind === 'claude-code' && follow && candidate.id.endsWith(follow)
        ? candidate.id.slice(candidate.id.indexOf(':') + 1)
        : null;
}
