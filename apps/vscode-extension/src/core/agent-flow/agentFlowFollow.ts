/**
 * Which agent session a scene opened from an agent chat follows in Agent Flow
 * (#1124, KX1): `/code-xr` in Claude Code opens the scene already following
 * the session it was typed in, Codex follows its newest live rollout of the
 * project, and the Gemini CLI writes no transcript Code-XR can read yet.
 *
 * Pure: takes the sources of the root (newest first, as
 * `listAgentTraceSources` gives them) and answers a source id with the
 * sentence the agent relays. Shared by every host that opens a scene for an
 * agent (the Agent Kit today); no fs, no vscode.
 */
import type { AgentTraceSourceKind } from './agentFlowModels';

/** The scene view an agent can ask for; `null`/absent keeps the scene's default mode. */
export type AgentSceneView = 'agent-flow';

/** The agents whose sessions Agent Flow can or cannot follow, as `follow` names them. */
export type FollowAgent = 'claude-code' | 'codex' | 'gemini';

/** What the resolver needs to know about one source. */
export interface FollowCandidate {
    readonly id: string;
    readonly kind: AgentTraceSourceKind;
    readonly agent: string;
    readonly label: string;
    readonly updatedAt: number;
    readonly live: boolean;
}

export interface FollowContext {
    /** The MCP client's name (`clientInfo.name`): tells which agent "current" means. */
    readonly clientName?: string | null;
    /** The session id the environment names (Claude Code: `CLAUDE_CODE_SESSION_ID`). */
    readonly envSessionId?: string | null;
}

export interface FollowResolution {
    /** The source to open, or null: the scene stays in its default mode. */
    readonly sourceId: string | null;
    readonly candidate: FollowCandidate | null;
    /** True when the asked session was found as asked (not a fallback). */
    readonly exact: boolean;
    /** Why the answer is not exactly what was asked, for the agent to relay; null when it is. */
    readonly note: string | null;
}

/** Placeholders a client may leave unsubstituted (`${CLAUDE_SESSION_ID}` outside Claude Code). */
const PLACEHOLDER = /^\$\{?[A-Z_]+\}?$|^\$ARGUMENTS/;

/** The agent an MCP client name belongs to, when it says. */
export function agentOfClient(clientName: string | null | undefined): FollowAgent | null {
    const name = (clientName ?? '').toLowerCase();
    if (name.includes('claude')) { return 'claude-code'; }
    if (name.includes('codex')) { return 'codex'; }
    if (name.includes('gemini') || name.includes('antigravity')) { return 'gemini'; }
    return null;
}

const AGENT_NAMES: Readonly<Record<FollowAgent, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };

/** The `follow` value with the keywords normalised: 'current', an agent, or an id. */
export function normaliseFollow(follow: string | null | undefined): string {
    const value = (follow ?? '').trim();
    if (!value || PLACEHOLDER.test(value) || value.toLowerCase() === 'current') { return 'current'; }
    const lower = value.toLowerCase();
    if (lower === 'claude' || lower === 'claude-code') { return 'claude-code'; }
    if (lower === 'codex' || lower === 'gemini' || lower === 'newest') { return lower; }
    return value;
}

function newestOf(candidates: readonly FollowCandidate[], kind?: AgentTraceSourceKind): FollowCandidate | null {
    const pool = kind ? candidates.filter((candidate) => candidate.kind === kind) : candidates;
    return [...pool].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

/** A source by its id (`claude-code:<id>`) or by the agent's own session id. */
function byId(candidates: readonly FollowCandidate[], id: string): FollowCandidate | null {
    const exact = candidates.find((candidate) => candidate.id === id);
    if (exact) { return exact; }
    return candidates.find((candidate) => {
        const name = candidate.id.slice(candidate.id.indexOf(':') + 1);
        return name === id || name.endsWith(`-${id}`);
    }) ?? null;
}

function found(candidate: FollowCandidate, exact: boolean, note: string | null = null): FollowResolution {
    return { sourceId: candidate.id, candidate, exact, note };
}

/** The newest session of the project, with the note saying the asked one was not found. */
function fallback(candidates: readonly FollowCandidate[], missing: string): FollowResolution {
    const newest = newestOf(candidates);
    if (!newest) {
        return { sourceId: null, candidate: null, exact: false, note: `${missing} No agent session of this project was found, so the scene opens in its default mode.` };
    }
    return found(newest, false, `${missing} Agent Flow follows the newest session of this project instead (${newest.agent}).`);
}

/** The newest session of one agent: a live one first, else the newest recorded. */
function newestOfAgent(candidates: readonly FollowCandidate[], agent: Exclude<FollowAgent, 'gemini'>, preferId: string | null): FollowResolution {
    const own = candidates.filter((candidate) => candidate.kind === agent);
    if (preferId) {
        const preferred = byId(own, preferId);
        if (preferred) { return found(preferred, true); }
    }
    const live = newestOf(own.filter((candidate) => candidate.live));
    if (live) { return found(live, !preferId, preferId ? `The ${AGENT_NAMES[agent]} session of this chat has no transcript in this project yet; Agent Flow follows the newest live ${AGENT_NAMES[agent]} session.` : null); }
    const newest = newestOf(own);
    if (newest) { return found(newest, false, `No ${AGENT_NAMES[agent]} session of this project is running now; Agent Flow shows the newest one recorded.`); }
    return fallback(candidates, `No ${AGENT_NAMES[agent]} session of this project was found.`);
}

export const GEMINI_NOT_SUPPORTED = 'Agent Flow does not support Gemini CLI sessions yet (the Gemini CLI keeps no transcript Code-XR can follow), so the scene opens in its default mode.';

/**
 * Resolves `follow` against the root's sources:
 *
 * - `current` (or empty): the session of the agent that asked: in Claude Code
 *   the environment's session id when it has a transcript, else the newest live
 *   session of that agent; for an unknown client the newest session;
 * - `claude-code` / `codex`: the newest live session of that agent;
 * - `gemini`: none (not supported yet);
 * - `newest`: the newest session of any agent;
 * - anything else: a source id (`claude-code:<id>`, `codex:rollout-…`) or an
 *   agent's own session id; not found → the newest session, with a note.
 */
export function resolveFollow(follow: string | null | undefined, candidates: readonly FollowCandidate[], context: FollowContext = {}): FollowResolution {
    const value = normaliseFollow(follow);
    const clientAgent = agentOfClient(context.clientName);
    const agent = agentAsked(value, clientAgent);
    if (agent === 'gemini') {
        return { sourceId: null, candidate: null, exact: false, note: GEMINI_NOT_SUPPORTED };
    }
    if (agent) {
        // The environment's session id is Claude Code's: it says nothing about a Codex session.
        return newestOfAgent(candidates, agent, agent === 'claude-code' ? envIdOf(context) : null);
    }
    if (value === 'current') {
        return currentOfUnknownAgent(candidates, envIdOf(context));
    }
    if (value === 'newest') {
        const newest = newestOf(candidates);
        return newest ? found(newest, true) : fallback(candidates, '');
    }
    return byIdOrOwnAgent(candidates, value, clientAgent);
}

/** The agent `follow` names, directly or (for "current") through the client. */
function agentAsked(value: string, clientAgent: FollowAgent | null): FollowAgent | null {
    if (value === 'current') { return clientAgent; }
    return value === 'claude-code' || value === 'codex' || value === 'gemini' ? value : null;
}

function envIdOf(context: FollowContext): string | null {
    return context.envSessionId?.trim() || null;
}

/** "current" from a client that did not say which agent it is: the environment's session, else the newest live one. */
function currentOfUnknownAgent(candidates: readonly FollowCandidate[], envId: string | null): FollowResolution {
    const own = envId ? byId(candidates, envId) : null;
    if (own) { return found(own, true); }
    const newest = newestOf(candidates.filter((candidate) => candidate.live)) ?? newestOf(candidates);
    if (!newest) { return fallback(candidates, ''); }
    return found(newest, newest.live, newest.live ? null : 'No agent session of this project is running now; Agent Flow shows the newest one recorded.');
}

/** A session id: that session, else the newest live one of the asking agent, else the newest of the project. */
function byIdOrOwnAgent(candidates: readonly FollowCandidate[], value: string, clientAgent: FollowAgent | null): FollowResolution {
    const asked = byId(candidates, value);
    if (asked) { return found(asked, true); }
    const missing = `The session ${value} was not found in this project.`;
    if (clientAgent === 'claude-code' || clientAgent === 'codex') {
        const own = newestOfAgent(candidates, clientAgent, null);
        return own.candidate ? { ...own, exact: false, note: [missing, own.note ?? `Agent Flow follows the newest live ${AGENT_NAMES[clientAgent]} session of this project instead.`].join(' ') } : own;
    }
    return fallback(candidates, missing);
}

/** The sentence an agent relays about what the scene follows. */
export function describeFollow(resolution: FollowResolution): string {
    const candidate = resolution.candidate;
    const head = candidate
        ? `Agent Flow: following the ${candidate.agent} session "${candidate.label}"${candidate.live ? ' live' : ''}.`
        : 'Agent Flow: not following any session.';
    return resolution.note ? `${head} ${resolution.note}`.trim() : head;
}
