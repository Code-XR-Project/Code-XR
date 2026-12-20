/**
 * The agent-first chat (epic #265): one transcript model for every coding
 * agent the IDE hosts, whether it runs over the Agent Client Protocol (AF1,
 * Claude Code / Codex / Gemini CLI and any custom ACP agent) or is the IDE's
 * own built-in agent (epic #189).
 *
 * Pure data plus a pure reducer, shared by the main process (which keeps the
 * authoritative state and persists it) and the renderer (which applies the
 * same events to draw the chat). No Node host, no DOM, no `vscode`: the VS Code
 * extension (1.3.0) can reuse it as is.
 */

import type { SceneNoteInput } from '@codexr/core/agent-prompts/sceneNotes';
import type { PageElementInput } from '@codexr/core/agent-prompts/pageElements';
import type { FunctionDelta } from '@codexr/core/metrics/functionMetricsDelta';
import type { MetricImpactResult } from '@codexr/core/agent-review/metricImpact';
import type { TerminalCreated } from './api.ts';
import type { ContextMentionKind } from '@codexr/core/agent-prompts/contextMentions';
import type { PromptPlaceholder } from '@codexr/core/agent-prompts/promptLibrary';
import type { BranchCompareMode, BranchMetricsReport } from '@codexr/core/metrics/branchMetricsDelta';
import type { CompareBases } from '@codexr/core/metrics/branchMetricsCompare';
import type { SessionSnooze, SnoozeKind } from '@codexr/core/agent-board/sessionInbox';

/** #523: an ACP session's cumulative cost, as `usage_update.cost` reports it (core `AgentCost`). */
export interface SessionCost {
    readonly amount: number;
    /** An ISO 4217 code ("USD") or another unit ("credits"). */
    readonly currency: string;
}

// ---- Agents ----------------------------------------------------------------

/** The agents the IDE knows how to launch without any configuration (AF2). */
export const AGENT_PRESET_IDS = ['claude', 'codex', 'gemini'] as const;
export type AgentPresetId = (typeof AGENT_PRESET_IDS)[number];

/** An ACP agent the person can start a chat with. */
export interface AcpAgentDefinition {
    readonly id: string;
    readonly name: string;
    /** The executable, resolved without a shell. For presets, set by the catalogue. */
    readonly command: string;
    readonly args: readonly string[];
    /** Extra environment (never secrets: keys come from the key vault at spawn time). */
    readonly env?: Readonly<Record<string, string>>;
    readonly preset?: AgentPresetId;
    /** One line: what the agent is and how it bills ("Uses your Claude subscription or an API key"). */
    readonly description: string;
    /** #313: a local model (epic #310), run by the IDE's own local agent; `command`/`args` are unused then. */
    readonly local?: LocalModelSettings;
}

/** #313: where a local model is served. `server` is a preset id of packages/local-models (servers.ts). */
export interface LocalModelSettings {
    readonly server: string;
    /** The OpenAI-compatible base URL, normalised (ends in /v1 for the known servers). */
    readonly baseUrl: string;
    readonly model: string;
}

/** #313: what the add-local-model form sends. `apiKey` absent keeps the stored key, '' removes it. */
export interface LocalModelInput {
    readonly name: string;
    readonly server: string;
    readonly baseUrl: string;
    readonly model: string;
    readonly apiKey?: string;
}

/** #311: one model a local server offers. */
export interface LocalModelEntry {
    readonly id: string;
    /** Bytes on disk, when the server says (Ollama). */
    readonly size?: number;
    /** e.g. "7.6B", when the server says (Ollama). */
    readonly parameters?: string;
}

export type LocalModelList =
    | { readonly ok: true; readonly models: readonly LocalModelEntry[] }
    | { readonly ok: false; readonly error: string };

/** #314: a local server that answered "Detect". */
export interface DetectedLocalServer {
    readonly server: string;
    readonly label: string;
    readonly baseUrl: string;
    readonly models: readonly LocalModelEntry[];
}

export type AgentAvailability =
    /** Its command was not found (preset not installed, custom path wrong). */
    | 'missing'
    /** Found; not known yet whether it is signed in. */
    | 'available'
    /** Started and answered `initialize` + `session/new`. */
    | 'ready'
    /** `session/new` failed asking for authentication. */
    | 'needs-login'
    | 'error';

/** An agent as the chat's agent picker shows it. */
export interface AgentView {
    /** `acp:<id>` or `builtin:<profileId>`. */
    readonly ref: string;
    readonly name: string;
    readonly kind: 'acp' | 'builtin';
    readonly description: string;
    readonly availability: AgentAvailability;
    /** Why it is missing or failing, in a sentence. */
    readonly detail?: string;
    readonly preset?: AgentPresetId;
    /** The login methods the agent advertised (ACP `authMethods`), shown with the vendor's wording. */
    readonly authMethods?: readonly AuthMethodView[];
    /** AF2: the version of a preset the IDE installed itself (under its own folder); absent otherwise. */
    readonly installedVersion?: string;
    /** #313: a local model's server and model; `hasKey` says an API key is stored (never the key). */
    readonly local?: LocalModelSettings & { readonly hasKey: boolean };
    /** #297: an API key the person gave this agent is kept by the IDE (never sent to the page). */
    readonly keySaved?: boolean;
    /** #953: chat sync with the agent's own tool (presets only); absent for other agents. */
    readonly chatSync?: ChatSyncAgentView;
}

/**
 * #953: two-way chat sync with an agent's own tool (Claude Code, Codex...),
 * as the setup card and the chat header show it. Main fills it from the
 * shared rules in `@codexr/core/chat-sync/chatSync`.
 */
export interface ChatSyncAgentView {
    /** The tool's name ("Claude Code"). */
    readonly tool: string;
    /** `two-way`: can be turned on; `one-way` / `not-possible`: the card says what works instead. */
    readonly verdict: 'two-way' | 'one-way' | 'not-possible';
    /** The `agents.chatSync.<tool>` setting. */
    readonly enabled: boolean;
    /** The folder where the tool keeps its sessions (named when sync is turned on). */
    readonly folder: string;
    /** The tool's command that continues a session, with `{id}` for the session id; null when it has none. */
    readonly continueCommand: string | null;
    /** "Open in": the agent's official apps, in menu order, from `openTargets` in the shared core. */
    readonly openIn: readonly OpenInTargetView[];
}

/** One official app a chat can open in; `unavailable` ones carry why not. */
export interface OpenInTargetView {
    readonly id: string;
    readonly label: string;
    readonly kind: 'terminal' | 'link' | 'share' | 'unavailable';
    readonly why: string;
}

/**
 * AF2: what installing a preset's ACP adapter means, read from the npm
 * registry only when the person asks to install it, and shown before anything
 * is downloaded.
 */
export interface InstallDescription {
    readonly presetId: AgentPresetId;
    readonly agentName: string;
    readonly packageName: string;
    readonly version: string;
    readonly license: string | null;
    /** The package's own unpacked size, bytes (null when the registry does not say). */
    readonly unpackedSize: number | null;
    /** Its dependencies' sizes for this platform that could be read, bytes (a lower bound). */
    readonly dependenciesSize: number | null;
    readonly repository: string | null;
    readonly homepage: string | null;
    /** When this version was published (ISO), when the registry says. */
    readonly published: string | null;
    readonly registry: string;
    /** Direct dependencies, `name@spec`. */
    readonly dependencies: readonly string[];
    /** Platform-specific packages (native binaries) npm will pick one of, with their size here when known. */
    readonly nativeBinaries: readonly { readonly name: string; readonly size: number | null }[];
    /** Packages among the adapter and its direct dependencies that run install scripts. */
    readonly installScripts: readonly string[];
    /** The folder it goes to, and the command that installs it. */
    readonly targetDir: string;
    readonly command: string;
    /** The version installed by the IDE now, if any (an update). */
    readonly installedVersion: string | null;
}

/** AF2: a line of an install's output, or its end. */
export interface InstallProgress {
    readonly presetId: AgentPresetId;
    readonly action: 'install' | 'uninstall';
    readonly line?: string;
    readonly done?: boolean;
    readonly error?: string;
}

export interface AuthMethodView {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    /**
     * `terminal`: the IDE runs the agent's own login in a terminal; `agent`: the
     * agent opens the browser itself; `api-key` (#297): the person pastes a key,
     * kept in the OS secret store and handed to this agent only, as `provider`'s
     * environment variable; `env`: the key must already be in the agent's environment.
     */
    readonly type: 'terminal' | 'agent' | 'env' | 'api-key';
    /** `api-key` methods: whose key it is (`openai`, `google`, `anthropic`). */
    readonly provider?: string;
}

// ---- Transcript ------------------------------------------------------------

export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other';
export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export type ToolContentView =
    | { readonly type: 'text'; readonly text: string }
    /** A file change: `oldText` null for a new file. Paths are absolute, as ACP sends them. */
    | { readonly type: 'diff'; readonly path: string; readonly oldText: string | null; readonly newText: string }
    | { readonly type: 'terminal'; readonly terminalId: string; readonly output: string; readonly exitCode: number | null; readonly truncated?: boolean };

export interface PermissionOptionView {
    readonly id: string;
    readonly name: string;
    readonly kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export type TranscriptItem =
    | {
          readonly kind: 'user';
          readonly id: string;
          readonly text: string;
          readonly at: string;
          /** Labels of attached context ("src/app.ts", "app.ts:10-24"). */
          readonly attachments?: readonly string[];
          /** The checkpoint taken just before this message (AF6), if any. */
          readonly checkpoint?: string;
          /** #431: typed on claude.ai or the Claude mobile app, over Remote Control. */
          readonly remote?: boolean;
          /** #522: the images the message carried. */
          readonly images?: readonly MessageImageView[];
          /** #943: sent with "Send now" into the running turn (agent steering), not as a turn of its own. */
          readonly steered?: boolean;
      }
    | { readonly kind: 'assistant'; readonly id: string; readonly text: string }
    | { readonly kind: 'thought'; readonly id: string; readonly text: string }
    | {
          readonly kind: 'tool';
          /** The ACP `toolCallId`. */
          readonly id: string;
          readonly title: string;
          readonly toolKind: ToolKind;
          readonly status: ToolStatus;
          readonly locations: readonly { readonly path: string; readonly line?: number }[];
          readonly content: readonly ToolContentView[];
          /** The raw input as compact JSON, for the expanded card. */
          readonly rawInput?: string;
          /** Claude Code's own tool name (`Agent`, `Read`...), from the update's `_meta`. */
          readonly toolName?: string;
          /** The Agent/Task call a sub-agent's tool belongs to, from the update's `_meta`. */
          readonly parentToolUseId?: string;
          /** When the call started: Agent Flow draws a reopened chat at its own pace. */
          readonly at?: string;
      }
    | {
          readonly kind: 'permission';
          /** The request id the answer is sent back with. */
          readonly id: string;
          readonly toolCallId?: string;
          readonly title: string;
          readonly options: readonly PermissionOptionView[];
          /** The option chosen, or 'cancelled' when the turn ended first. Absent while waiting. */
          readonly outcome?: string;
          /** When it was asked, and when the person answered. */
          readonly at?: string;
          readonly answeredAt?: string;
      }
    | { readonly kind: 'notice'; readonly id: string; readonly level: 'info' | 'warning' | 'error'; readonly text: string }
    | {
          readonly kind: 'turn-end';
          readonly id: string;
          readonly stopReason: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | 'error';
          readonly at: string;
          /** What the turn did to the live analysis' metrics (AF9), when a scene was open and something moved. */
          readonly metricDelta?: TurnMetricDeltaView;
          /** #943: stopped by "Send now" so a queued message could go first. */
          readonly interrupted?: boolean;
      }
    | {
          /** #588: the agent compacted its context (ACP `compaction_update`), shown as a divider. */
          readonly kind: 'compaction';
          /** The agent's `compactionId`. */
          readonly id: string;
          readonly status: CompactionStatusView;
          /** The summary the agent kept, as text (empty until it sends one). */
          readonly summary: string;
          readonly error?: string;
      };

/** #588: a compaction's lifecycle (ACP `CompactionStatus`; an unknown value keeps the last known one). */
export type CompactionStatusView = 'in_progress' | 'completed' | 'failed' | 'cancelled';

/** #588: the longest compaction summary a transcript keeps. */
export const MAX_COMPACTION_SUMMARY = 64_000;

/**
 * #587: a subagent's foreground-work state, as ACP `subagent_update.state`
 * reports it. An unrecognised state is shown as `unknown`.
 */
export type SubagentStateView = 'running' | 'requires_action' | 'idle' | 'unknown';

/** #587: a child session the agent created and owns (ACP subagents). */
export interface SubagentView {
    /** The child's ACP session id. */
    readonly sessionId: string;
    readonly title?: string;
    readonly description?: string;
    /** Absent while the agent reports no current activity. */
    readonly state?: SubagentStateView;
    /** Why an idle child stopped (`end_turn`, `cancelled`, `error`...), when the agent says. */
    readonly stopReason?: string;
    /** The child advertises `capabilities.cancel`: the IDE may stop its work without stopping the main agent. */
    readonly canCancel: boolean;
}

/** #587: the most subagents a chat lists. */
export const MAX_SUBAGENTS = 50;

// ---- Review of changes (AF5, AF6) and metric deltas (AF9) ------------------

/** One file a chat changed that still awaits review. */
export interface ChangedFileView {
    /** Workspace-relative, forward slashes. */
    readonly path: string;
    readonly status: 'added' | 'modified' | 'deleted';
    readonly additions: number;
    readonly deletions: number;
    readonly binary: boolean;
}

/** The pending changes of a chat; `disabledReason` set (and `files` empty) when checkpoints are off for its project. */
export interface ChatChanges {
    readonly files: readonly ChangedFileView[];
    readonly disabledReason: string | null;
}

/** The two sides of one file: the review base and the disk now. Null for a side where the file does not exist. */
export interface ChangeDiffView {
    readonly path: string;
    readonly oldText: string | null;
    readonly newText: string | null;
}

/**
 * #948 (M8): the edit an agent asks permission for, resolved in main against
 * the file on disk (inside the chat's project only), for the permission card.
 */
export interface PendingEditView {
    /** Absolute, as the agent named it. */
    readonly path: string;
    /** Relative to the chat's project, forward slashes. */
    readonly relativePath: string;
    /** The file now; null when it does not exist yet (a new file). */
    readonly before: string | null;
    /** The file once the edit is applied; null when the edit cannot be placed in the file as it is now. */
    readonly after: string | null;
}

/**
 * #948: the metric impact of a pending edit (core/agent-review/metricImpact),
 * or why there is none: `none` (the request carries no file edit), `stale`
 * (the text it replaces is not in the file any more).
 */
export type PendingEditImpactView = MetricImpactResult | { readonly status: 'none' } | { readonly status: 'stale' };

/** #946: what the Changes view can compare against: the branches of the chat's folder, the current one and the default base. */
export type CompareBasesView = CompareBases;

/** #946: the files changed since a base, with their metric delta (core/metrics/branchMetricsDelta). */
export type BranchCompareView = BranchMetricsReport;

/** #946: what to compare against: the last commit, or the merge base with a branch. */
export interface BranchCompareRequestView {
    readonly mode: BranchCompareMode;
    readonly ref?: string | null;
}

/** One metric of a file or of the project, before and after a turn. */
export interface MetricChangeView {
    readonly metric: string;
    readonly before: number | null;
    readonly after: number | null;
}

/**
 * O11 (#513): whether a turn's delta was measured on data that caught up
 * with the disk.
 * - `fresh`: the analysis refreshed after the turn's changes;
 * - `paused`: the scene shows another analysis (dependency graph, history...),
 *   so the classic view's data was not refreshed;
 * - `timeout`: the refresh did not finish in time;
 * - `not-following`: the scene does not follow changes on disk.
 */
export type MetricDeltaFreshness = 'fresh' | 'paused' | 'timeout' | 'not-following';

/** A compact, serialisable metric delta of one turn (AF9), kept on its turn-end item. */
export interface TurnMetricDeltaView {
    /** One line, from the analysis ("2 files (2 changed): code lines -6 ..."). */
    readonly summary: string;
    /** Project totals that moved. */
    readonly totals: readonly MetricChangeView[];
    /** Files the turn changed, with the metrics that moved (capped). */
    readonly files: readonly { readonly path: string; readonly status: string; readonly changes: readonly MetricChangeView[] }[];
    /** Files left out of `files` by the cap. */
    readonly moreFiles: number;
    /**
     * O11 (#513): absent or `fresh` when measured on refreshed data; any other
     * value means the delta is pending (no totals or files are kept then).
     */
    readonly freshness?: MetricDeltaFreshness;
    /**
     * #520 (O18): the functions the turn added, removed or changed (complexity,
     * parameters, or notably its NLOC), worst first, capped. Measured on the
     * window's function metrics, so present even without a scene.
     */
    readonly functions?: readonly FunctionDelta[];
    /** Functions left out of `functions` by the cap. */
    readonly moreFunctions?: number;
}

export interface PlanEntryView {
    readonly content: string;
    readonly priority: 'high' | 'medium' | 'low';
    readonly status: 'pending' | 'in_progress' | 'completed';
}

export interface SlashCommandView {
    readonly name: string;
    readonly description: string;
    /** Placeholder for the text after the command, when it takes some. */
    readonly hint?: string;
}

export interface ModeView {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
}

/** An agent setting with a fixed list of values (ACP config options: model, mode, thought level...). */
export interface ConfigOptionView {
    readonly id: string;
    readonly name: string;
    readonly category?: string;
    readonly current: string;
    readonly values: readonly { readonly id: string; readonly name: string; readonly description?: string }[];
}

/**
 * What a config option's value shows in its picker. An agent's default
 * ("Default (recommended)") names the model it runs only in its description,
 * so a short description that adds something is shown beside the name:
 * "Default (recommended) - Opus 4.7". Long descriptions stay in the tooltip.
 */
export function configValueLabel(value: { readonly name: string; readonly description?: string }): string {
    const text = value.description?.replace(/\s+/g, ' ').trim() ?? '';
    // Claude Code's own wording when the adapter cannot resolve it: "Use the default model (currently Sonnet 4.5) ...".
    const description = /\bcurrently ([^()·,;]+?)\s*(?:\)|·|,|;|$)/i.exec(text)?.[1]?.trim() ?? text;
    if (!description || description.length > 32 || value.name.toLowerCase().includes(description.toLowerCase())) {
        return value.name;
    }
    return `${value.name} - ${description}`;
}

export type SessionStatus =
    /** Waiting for the person. */
    | 'idle'
    /** The agent is working on a prompt. */
    | 'running'
    /** The agent asked for a permission and waits. */
    | 'awaiting'
    /** The last turn failed, or the agent could not start. */
    | 'error';

export interface SessionSummary {
    readonly id: string;
    readonly title: string;
    /** `acp:<id>` or `builtin:<profileId>`. */
    readonly agentRef: string;
    readonly agentName: string;
    /** The project folder the chat belongs to. */
    readonly workspaceRoot: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly status: SessionStatus;
    /** Something happened that the person has not seen yet (AF7). */
    readonly unread: boolean;
    /** Files the agent changed in this chat that are still pending review (AF5). */
    readonly pendingChanges: number;
    /** AF12: the git worktree the chat's agent works in, when the chat was started in one. */
    readonly worktree?: SessionWorktree;
    /** #953: the chat is synced with its agent's own tool (and whether the tool changed it since). */
    readonly sync?: ChatSyncState;
    /**
     * #942 (M1): the chat is snoozed: out of the list and of "needs you" until
     * the time passes or its state changes. Kept by the IDE beside its chat
     * store (`snoozes.json`), never in the agent's session; set by main.
     */
    readonly snooze?: SessionSnooze;
}

/**
 * #953: a chat synced with its agent's own tool. The tool's session is the
 * source of truth: the IDE keeps only the tool's last updated time it has
 * accounted for, never a second copy to reconcile.
 */
export interface ChatSyncState {
    /** The tool's name ("Claude Code"). */
    readonly tool: string;
    /** The tool's updated time of the session the IDE has accounted for (ISO); null before the first sync. */
    readonly baseline: string | null;
    /** The tool wrote to the session since the IDE last read it: the chat reloads from the agent when opened. */
    readonly updatedElsewhere?: boolean;
    /** The tool wrote to the session while this IDE held it open too: the IDE stopped its agent rather than overwrite. */
    readonly conflict?: boolean;
    /** The session was started in the tool and appeared here by sync (not created by the IDE). */
    readonly fromTool?: boolean;
}

/**
 * AF12 (#277): a chat started with "Separate worktree" runs its agent in a git
 * worktree of its own, on its own branch, outside the project. Written by the
 * main process only; the renderer shows it and names the chat by id, never by
 * these paths.
 */
export interface SessionWorktree {
    /** `codexr/agent/<slug>-<id>`. */
    readonly branch: string;
    /** Top of the worktree (under `<userData>/worktrees`). */
    readonly path: string;
    /** Where the agent works: `path` plus the project's sub-folder inside the repository. */
    readonly cwd: string;
    /** The commit the branch started from. */
    readonly baseCommit: string;
    /** Top of the project's main work tree, where merges land. */
    readonly repoRoot: string;
    /** The worktree and its branch were discarded: the chat is kept, read-only. */
    readonly removed?: boolean;
    /**
     * #1004: the worktree belongs to an alternative futures session (the
     * Futures board), which alone commits, merges and removes it; the chat's
     * Worktree bar only shows it.
     */
    readonly owner?: 'futures';
}

/** AF12: whether the window's folder can give a chat its own worktree. */
export interface WorktreeAvailabilityView {
    readonly ok: boolean;
    /** Why not, when `ok` is false. */
    readonly message: string | null;
}

/** AF12: what a worktree chat's agent changed, for the chat header's Worktree bar. */
export interface WorktreeStatusView {
    readonly branch: string;
    /** The project's current branch (where Merge and Squash land), or null when it is detached. */
    readonly into: string | null;
    /** False when the worktree folder is gone (discarded, or deleted outside the IDE). */
    readonly exists: boolean;
    readonly removed: boolean;
    /** Repository-relative, forward slashes. */
    readonly files: readonly { readonly path: string; readonly status: 'added' | 'modified' | 'deleted'; readonly committed: boolean; readonly uncommitted: boolean }[];
    /** Commits on the branch since it started. */
    readonly ahead: number;
    /** Commits on the project's branch that the agent's branch does not have. */
    readonly behind: number;
    readonly hasUncommitted: boolean;
}

export interface WorktreeCommitView {
    /** Null when there was nothing to commit. */
    readonly commit: string | null;
    readonly fileCount: number;
}

export interface WorktreeMergeView {
    readonly strategy: 'merge' | 'squash';
    readonly into: string;
    readonly commit: string | null;
    readonly nothingToMerge: boolean;
}

/**
 * #431: Remote Control of a Claude Code chat, which makes it reachable from
 * claude.ai/code and the Claude mobile app. Main fills it from the agent's
 * slash commands and answers (shared rules in `@codexr/core/claude-sessions`);
 * the renderer only shows it.
 */
export interface RemoteControlView {
    /** The agent offers `/remote-control` (Claude Code's ACP adapter 0.110 or later). */
    readonly available: boolean;
    /** The chat is connected now. Always false when the IDE starts: the connection ends with the agent. */
    readonly active: boolean;
    /** The session's claude.ai link, while active. */
    readonly url: string | null;
    /** Why the last attempt failed, if it did. */
    readonly error?: string;
    /** #984: it failed because Claude Code is not signed in with a claude.ai account (an API key cannot use Remote Control). */
    readonly signIn?: boolean;
}

export interface AgentSessionState extends SessionSummary {
    readonly items: readonly TranscriptItem[];
    readonly plan: readonly PlanEntryView[];
    readonly commands: readonly SlashCommandView[];
    readonly modes: { readonly current: string; readonly available: readonly ModeView[] } | null;
    readonly configOptions: readonly ConfigOptionView[];
    /**
     * Context window use reported by the agent, and (#523) the session's
     * cumulative cost when the agent reports one (absent: it reports none,
     * e.g. a subscription; never shown as zero).
     */
    readonly usage: { readonly used: number; readonly size: number; readonly cost?: SessionCost } | null;
    /** The agent-side session id (ACP), kept to resume with `session/load`. */
    readonly agentSessionId: string | null;
    /**
     * #298: imported from the agent's own history and not read yet: the first
     * `session/load` fills the transcript from the agent's replay.
     */
    readonly historyPending?: boolean;
    /** #431: absent until the agent listed its commands. */
    readonly remoteControl?: RemoteControlView;
    /** #522: the agent accepts images in a prompt (`promptCapabilities.image`); absent until it started. */
    readonly promptImages?: boolean;
    /** #943: the agent takes a message into its running turn (`_session/steering`); absent until it started. */
    readonly steering?: boolean;
    /** #592: the agent can answer a read-only side question in a fork of this chat's session; absent until it started. */
    readonly sideQuestions?: boolean;
    /** #531: the person's messages this chat can be forked from (see `shared/sessionFork.ts`); absent until the agent started. */
    readonly forkable?: readonly string[];
    /** #531: the chat this one was forked from, for the note at the top of its transcript. */
    readonly forkedFrom?: { readonly sessionId: string; readonly title: string };
    /** #587: the subagents of the running agent (they end with its process, so they are never stored). */
    readonly subagents?: readonly SubagentView[];
    /**
     * #586: the prompts the agent predicts the person sends next (ACP
     * `prompt_suggestions_update`), most likely first. Live only: never
     * written to disk nor replayed; absent when there are none.
     */
    readonly promptSuggestions?: readonly PromptSuggestionView[];
    /**
     * #1096: the connection to the chat's agent process. Live only (never
     * stored): absent until the agent first starts in this run of the IDE.
     */
    readonly connection?: ChatConnectionView;
}

/**
 * #1096: how the chat's agent is connected. `reconnecting` carries the
 * attempt (1-based) of `of`; `disconnected` after an unexpected stop the IDE
 * could not recover from (or a stop it was told about), with why.
 */
export type ChatConnectionView =
    | { readonly state: 'connecting' }
    | { readonly state: 'connected' }
    | { readonly state: 'reconnecting'; readonly attempt: number; readonly of: number; readonly reason?: string }
    | { readonly state: 'disconnected'; readonly reason?: string };

/** #586: the most agent suggestions a chat keeps (the chips show fewer). */
export const MAX_PROMPT_SUGGESTIONS = 8;
/** #586: the longest suggestion text kept. */
export const MAX_PROMPT_SUGGESTION_LENGTH = 4000;

/** #586: one prompt the agent suggests: its text, and the workspace files it links (attached as file mentions). */
export interface PromptSuggestionView {
    readonly text: string;
    /** Workspace-relative, forward slashes. */
    readonly files?: readonly string[];
}

/** #944: one instruction file the chat's agent loads on its own (core/agent-context/instructionFiles). */
export interface ContextFileView {
    /** Absolute, with the host's separators. */
    readonly path: string;
    /** Relative to the repository root (else the agent's folder), with `/`. */
    readonly display: string;
    /** The path relative to the open folder, for the editor; null when the file is outside it (a parent folder, a worktree). */
    readonly workspacePath: string | null;
    readonly scope: 'folder' | 'parent';
    /** Agent product names ("Claude Code", "Codex"...). */
    readonly readBy: readonly string[];
    readonly chars: number;
    /** An estimate: characters / 4, never the agent's own count. */
    readonly tokens: number;
    readonly oversize: boolean;
}

/** #944: an MCP server handed to the chat's agent when its session started. */
export interface ContextMcpServerView {
    readonly name: string;
    readonly transport: 'stdio' | 'http' | 'sse';
}

/** #944: what the context inspector behind the chat's context meter shows, besides the meter and the last message. */
export interface ContextInspectionView {
    /** The folder the agent works in (its worktree, or the project). */
    readonly folder: string;
    readonly repoRoot: string | null;
    /** Estimated tokens past which a file is flagged. */
    readonly threshold: number;
    readonly files: readonly ContextFileView[];
    readonly totalTokens: number;
    /** The MCP servers passed in the agent's last `session/new` / `session/load`; null until its agent started in this run. */
    readonly mcpServers: readonly ContextMcpServerView[] | null;
}

/** #945: the first message of a chat that drafts (or improves) the project's AGENTS.md / CLAUDE.md. */
export interface InstructionsDraftView {
    readonly file: 'AGENTS.md' | 'CLAUDE.md';
    /** The file exists: the message asks to improve it. */
    readonly exists: boolean;
    /** A Code-XR analysis was open, so the brief has measurements. */
    readonly analysed: boolean;
    /** The whole message, Code-XR brief included (English: it is addressed to the agent). */
    readonly text: string;
}

/** #538: the most chats one search returns. */
export const MAX_CHAT_SEARCH_HITS = 200;

/** #538: a chat that matched a search; ranges index the title / the snippet's text. */
export interface ChatSearchHitView {
    readonly sessionId: string;
    readonly titleMatches: readonly { readonly start: number; readonly end: number }[];
    /** Where the transcript matched, as one line, or null when only the title did. */
    readonly snippet: { readonly text: string; readonly match: { readonly start: number; readonly end: number } } | null;
}

export interface ChatSearchResult {
    /** The query as it was sent. */
    readonly query: string;
    readonly hits: readonly ChatSearchHitView[];
    /** A newer search of the same window started first: `hits` is empty and means nothing. */
    readonly cancelled: boolean;
    /** More chats matched than `MAX_CHAT_SEARCH_HITS`. */
    readonly truncated: boolean;
}

/** #538: where a chat export was written. */
export interface ChatExportResult {
    /** The file, as the person chose it in the save dialog. */
    readonly path: string;
}

/** #298: a chat the agent keeps in its own history (ACP `session/list`), offered for import. */
export interface ImportableSession {
    readonly agentSessionId: string;
    readonly title: string;
    /** ISO time of its last activity, when the agent says. */
    readonly updatedAt: string | null;
}

/** A project and its chats, for the sessions sidebar (AF7). */
export interface ProjectSessions {
    readonly root: string;
    readonly name: string;
    /** True for the folder open in the calling window. */
    readonly current: boolean;
    readonly sessions: readonly SessionSummary[];
}

// ---- Events ----------------------------------------------------------------

/**
 * What changes a session. The main process produces them (from ACP
 * `session/update` notifications, from the built-in agent, or from the
 * person's actions) and applies them with `applySessionEvent`; the renderer
 * receives the same events and applies the same function.
 */
export type SessionEvent =
    | { readonly type: 'user'; readonly id: string; readonly text: string; readonly at: string; readonly attachments?: readonly string[]; readonly checkpoint?: string; readonly remote?: boolean; readonly images?: readonly MessageImageView[]; readonly steered?: boolean }
    /** #522: what the agent accepts in a prompt (its `promptCapabilities`), learned when it starts. */
    | { readonly type: 'prompt-capabilities'; readonly image: boolean; readonly steer?: boolean; readonly side?: boolean }
    /** #531: the messages the chat can be forked from changed. */
    | { readonly type: 'fork-support'; readonly messages: readonly string[] }
    /** #586: the agent replaced its suggested next prompts (an empty list withdraws them). */
    | { readonly type: 'prompt-suggestions'; readonly suggestions: readonly PromptSuggestionView[] }
    | { readonly type: 'assistant-chunk'; readonly text: string }
    | { readonly type: 'thought-chunk'; readonly text: string }
    | {
          readonly type: 'tool';
          readonly id: string;
          readonly title?: string;
          readonly toolKind?: ToolKind;
          readonly status?: ToolStatus;
          readonly locations?: readonly { readonly path: string; readonly line?: number }[];
          /** Replaces the card's content when present (ACP semantics). */
          readonly content?: readonly ToolContentView[];
          readonly rawInput?: string;
          /** Claude Code's own tool name (`_meta.claudeCode.toolName`). */
          readonly toolName?: string;
          /** The sub-agent's launching Agent/Task call (`_meta.claudeCode.parentToolUseId`). */
          readonly parentToolUseId?: string;
      }
    /** Appends output to one terminal shown in a tool card (the IDE runs the terminal itself). */
    | { readonly type: 'terminal-output'; readonly terminalId: string; readonly output: string; readonly exitCode?: number | null; readonly truncated?: boolean }
    | { readonly type: 'permission'; readonly id: string; readonly toolCallId?: string; readonly title: string; readonly options: readonly PermissionOptionView[] }
    | { readonly type: 'permission-resolved'; readonly id: string; readonly outcome: string }
    | { readonly type: 'plan'; readonly entries: readonly PlanEntryView[] }
    | { readonly type: 'commands'; readonly commands: readonly SlashCommandView[] }
    | { readonly type: 'modes'; readonly current: string; readonly available?: readonly ModeView[] }
    | { readonly type: 'config'; readonly options: readonly ConfigOptionView[] }
    | { readonly type: 'usage'; readonly used: number; readonly size: number; readonly cost?: SessionCost }
    | { readonly type: 'notice'; readonly id: string; readonly level: 'info' | 'warning' | 'error'; readonly text: string }
    | { readonly type: 'status'; readonly status: SessionStatus }
    | { readonly type: 'turn-end'; readonly id: string; readonly stopReason: Extract<TranscriptItem, { kind: 'turn-end' }>['stopReason']; readonly at: string; readonly interrupted?: boolean }
    | { readonly type: 'title'; readonly title: string }
    | { readonly type: 'agent-session'; readonly agentSessionId: string }
    /** #298: the imported history was read (false) or is still to read (true). */
    | { readonly type: 'history'; readonly pending: boolean }
    /**
     * #953: the chat's sync with its tool changed (null: no longer synced).
     * `reload`: the tool changed the session, so the transcript is dropped and
     * read again from the agent when the chat next starts.
     */
    | { readonly type: 'sync'; readonly sync: ChatSyncState | null; readonly reload?: boolean }
    | { readonly type: 'pending-changes'; readonly count: number }
    /** AF9: attaches the metric delta of the turn that ended with `turnId`. */
    | { readonly type: 'metric-delta'; readonly turnId: string; readonly delta: TurnMetricDeltaView }
    /** AF12: the chat's worktree was created or discarded. */
    | { readonly type: 'worktree'; readonly worktree: SessionWorktree }
    /** #431: Remote Control became available, connected, disconnected or failed. */
    | { readonly type: 'remote-control'; readonly remote: RemoteControlView }
    | { readonly type: 'read' }
    /**
     * #587: a subagent announced or patched (ACP `subagent_update`). An absent
     * field is unchanged, `null` clears it.
     */
    | {
          readonly type: 'subagent';
          readonly sessionId: string;
          readonly title?: string | null;
          readonly description?: string | null;
          readonly state?: { readonly state: SubagentStateView; readonly stopReason?: string } | null;
          readonly canCancel?: boolean;
      }
    /** #587: the agent's process ended, and its subagents with it. */
    | { readonly type: 'subagents-reset' }
    /** #1096: the connection to the agent changed (live only). */
    | { readonly type: 'connection'; readonly connection: ChatConnectionView }
    /** #588: a compaction created or patched (ACP `compaction_update`); `summary` replaces, `null` clears. */
    | { readonly type: 'compaction'; readonly id: string; readonly status?: CompactionStatusView; readonly summary?: string | null; readonly error?: string | null }
    /** #588: text appended to a compaction's summary (ACP `compaction_summary_chunk`). */
    | { readonly type: 'compaction-chunk'; readonly id: string; readonly text: string };

/** Main -> renderer: an event for one session, or a session list change. */
/** #943: a message of the person that starts a turn (one sent with "Send now" into a running turn does not). */
export function startsTurn(item: TranscriptItem | undefined): item is Extract<TranscriptItem, { kind: 'user' }> {
    return item?.kind === 'user' && item.steered !== true;
}

export type AgentSessionMessage =
    | { readonly kind: 'event'; readonly sessionId: string; readonly event: SessionEvent; readonly updatedAt: string }
    | { readonly kind: 'sessions-changed' }
    /**
     * #537: chats owned by another window streamed events that change what an
     * agent does now (a tool, the plan, its answer). Sent, batched, to every
     * window but the owner (which gets the events themselves), so the agent
     * board can read those chats again instead of polling them.
     */
    | { readonly kind: 'sessions-activity'; readonly sessionIds: readonly string[] }
    | { readonly kind: 'agents-changed' }
    /** #770: the remembered "always" answers changed (one added, revoked or cleared). */
    | { readonly kind: 'decisions-changed' }
    | ({ readonly kind: 'install-progress' } & InstallProgress)
    /** #523: the person clicked this chat's system notification: open it. */
    | { readonly kind: 'open-chat'; readonly sessionId: string }
    /** #592: progress of a side question of this chat (never part of its transcript). */
    | { readonly kind: 'side'; readonly sessionId: string; readonly sideId: string; readonly event: SideQuestionEvent };

/**
 * #592: what a side question streams. `text` chunks add up to the answer;
 * `activity` names what the agent does meanwhile (a file it reads); `end`
 * comes once, with `error` when it failed; the fork is gone by then.
 */
export type SideQuestionEvent =
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'activity'; readonly text: string }
    | { readonly type: 'refused'; readonly title: string }
    | { readonly type: 'end'; readonly stopReason: string; readonly error?: string };

/** #537: whether an event changes the step a board card shows (so the other windows hear of it). */
export function changesAgentStep(type: SessionEvent['type']): boolean {
    return type === 'tool' || type === 'plan' || type === 'assistant-chunk';
}

/** #523: a system notification the renderer asks for (bounded in main, shown only while the window is not focused). */
export interface SystemNoticeRequest {
    readonly title: string;
    readonly body: string;
    /** Approvals: the window also asks for the person's attention (taskbar, Dock). */
    readonly attention: boolean;
}

// ---- Reducer ---------------------------------------------------------------

export const MAX_TERMINAL_OUTPUT = 64_000;

function replaceLast<T>(items: readonly T[], value: T): T[] {
    const copy = items.slice();
    copy[copy.length - 1] = value;
    return copy;
}

/** A new, empty session. */
export function emptySession(summary: Omit<SessionSummary, 'status' | 'unread' | 'pendingChanges'>): AgentSessionState {
    return {
        ...summary,
        status: 'idle',
        unread: false,
        pendingChanges: 0,
        items: [],
        plan: [],
        commands: [],
        modes: null,
        configOptions: [],
        usage: null,
        agentSessionId: null,
    };
}

/**
 * Applies one event. Pure: returns a new state and never mutates the old one,
 * so the renderer can compare references to redraw only what changed.
 */
export function applySessionEvent(state: AgentSessionState, event: SessionEvent, updatedAt: string = state.updatedAt): AgentSessionState {
    const items = state.items;
    const last = items[items.length - 1];
    const touch = (next: Partial<AgentSessionState>): AgentSessionState => ({ ...state, ...next, updatedAt });
    switch (event.type) {
        case 'user': {
            // #586: a new prompt makes the suggestions for the last one stale.
            const { promptSuggestions: _stale, ...current } = state;
            return {
                ...current,
                updatedAt,
                items: [...items, { kind: 'user', id: event.id, text: event.text, at: event.at, ...(event.attachments?.length ? { attachments: event.attachments } : {}), ...(event.checkpoint ? { checkpoint: event.checkpoint } : {}), ...(event.remote ? { remote: true } : {}), ...(event.images?.length ? { images: event.images } : {}), ...(event.steered ? { steered: true } : {}) }],
                // #431: a message from claude.ai starts a turn the IDE did not send, so no turn-end follows it here.
                status: event.remote ? state.status : 'running',
                // A new prompt starts a new plan only when the agent sends one.
            };
        }
        case 'assistant-chunk':
            if (last?.kind === 'assistant') {
                return touch({ items: replaceLast(items, { ...last, text: last.text + event.text }) });
            }
            return touch({ items: [...items, { kind: 'assistant', id: `a${items.length}`, text: event.text }] });
        case 'thought-chunk':
            if (last?.kind === 'thought') {
                return touch({ items: replaceLast(items, { ...last, text: last.text + event.text }) });
            }
            return touch({ items: [...items, { kind: 'thought', id: `t${items.length}`, text: event.text }] });
        case 'tool': {
            const index = items.findIndex((item) => item.kind === 'tool' && item.id === event.id);
            if (index < 0) {
                const card: TranscriptItem = {
                    kind: 'tool',
                    id: event.id,
                    title: event.title ?? 'Tool',
                    toolKind: event.toolKind ?? 'other',
                    status: event.status ?? 'pending',
                    locations: event.locations ?? [],
                    content: event.content ?? [],
                    at: updatedAt,
                    ...(event.rawInput !== undefined ? { rawInput: event.rawInput } : {}),
                    ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
                    ...(event.parentToolUseId !== undefined ? { parentToolUseId: event.parentToolUseId } : {}),
                };
                return touch({ items: [...items, card] });
            }
            const old = items[index] as Extract<TranscriptItem, { kind: 'tool' }>;
            const updated: TranscriptItem = {
                ...old,
                ...(event.title !== undefined ? { title: event.title } : {}),
                ...(event.toolKind !== undefined ? { toolKind: event.toolKind } : {}),
                ...(event.status !== undefined ? { status: event.status } : {}),
                ...(event.locations !== undefined ? { locations: event.locations } : {}),
                ...(event.content !== undefined ? { content: mergeTerminalOutput(old.content, event.content) } : {}),
                ...(event.rawInput !== undefined ? { rawInput: event.rawInput } : {}),
                ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
                ...(event.parentToolUseId !== undefined ? { parentToolUseId: event.parentToolUseId } : {}),
            };
            const copy = items.slice();
            copy[index] = updated;
            return touch({ items: copy });
        }
        case 'terminal-output': {
            let changed = false;
            const copy = items.map((item) => {
                if (item.kind !== 'tool' || !item.content.some((block) => block.type === 'terminal' && block.terminalId === event.terminalId)) {
                    return item;
                }
                changed = true;
                return {
                    ...item,
                    content: item.content.map((block) => {
                        if (block.type !== 'terminal' || block.terminalId !== event.terminalId) {
                            return block;
                        }
                        const output = block.output + event.output;
                        const truncated = output.length > MAX_TERMINAL_OUTPUT;
                        return {
                            ...block,
                            output: truncated ? output.slice(output.length - MAX_TERMINAL_OUTPUT) : output,
                            exitCode: event.exitCode === undefined ? block.exitCode : event.exitCode,
                            ...(truncated || block.truncated || event.truncated ? { truncated: true } : {}),
                        };
                    }),
                };
            });
            return changed ? touch({ items: copy }) : state;
        }
        case 'permission':
            return touch({
                items: [...items, { kind: 'permission', id: event.id, title: event.title, options: event.options, at: updatedAt, ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}) }],
                status: 'awaiting',
            });
        case 'permission-resolved': {
            const copy = items.map((item) => (item.kind === 'permission' && item.id === event.id ? { ...item, outcome: event.outcome, answeredAt: updatedAt } : item));
            const stillWaiting = copy.some((item) => item.kind === 'permission' && item.outcome === undefined);
            return touch({ items: copy, status: stillWaiting ? 'awaiting' : state.status === 'awaiting' ? 'running' : state.status });
        }
        case 'plan':
            return touch({ plan: event.entries });
        case 'commands':
            return touch({ commands: event.commands });
        case 'prompt-capabilities':
            if (state.promptImages === event.image && state.steering === (event.steer ?? false) && state.sideQuestions === (event.side ?? false)) {
                return state;
            }
            return touch({ promptImages: event.image, steering: event.steer ?? false, sideQuestions: event.side ?? false });
        case 'fork-support':
            return { ...state, forkable: event.messages };
        case 'prompt-suggestions': {
            // #586: not activity (no updatedAt): the list only replaces the last one.
            const { promptSuggestions: _previous, ...rest } = state;
            return event.suggestions.length > 0 ? { ...rest, promptSuggestions: event.suggestions } : (state.promptSuggestions ? rest : state);
        }
        case 'modes':
            return touch({ modes: { current: event.current, available: event.available ?? state.modes?.available ?? [] } });
        case 'config':
            return touch({ configOptions: event.options });
        case 'usage': {
            // #523: the cost is cumulative; an update that leaves it out keeps the last one reported.
            const cost = event.cost ?? state.usage?.cost;
            return touch({ usage: { used: event.used, size: event.size, ...(cost ? { cost } : {}) } });
        }
        case 'notice':
            return touch({ items: [...items, { kind: 'notice', id: event.id, level: event.level, text: event.text }] });
        case 'status':
            return touch({ status: event.status });
        case 'turn-end': {
            // Any permission still open was cancelled with the turn.
            const closed = items.map((item) => (item.kind === 'permission' && item.outcome === undefined ? { ...item, outcome: 'cancelled' } : item));
            return touch({
                items: [...closed, { kind: 'turn-end', id: event.id, stopReason: event.stopReason, at: event.at, ...(event.interrupted ? { interrupted: true } : {}) }],
                status: event.stopReason === 'error' ? 'error' : 'idle',
                unread: true,
            });
        }
        case 'title':
            return touch({ title: event.title });
        case 'agent-session':
            return touch({ agentSessionId: event.agentSessionId });
        case 'history': {
            const { historyPending: _dropped, ...rest } = state;
            // #298, #953: the replayed messages are history, not a turn: the chat is idle once they are read.
            return event.pending ? { ...state, historyPending: true } : { ...rest, status: rest.status === 'running' ? 'idle' : rest.status };
        }
        case 'sync': {
            const { sync: _previous, ...rest } = state;
            const next: AgentSessionState = event.sync ? { ...rest, sync: event.sync } : rest;
            return event.reload ? { ...next, items: [], historyPending: true } : next;
        }
        case 'pending-changes':
            return touch({ pendingChanges: event.count });
        case 'metric-delta': {
            const index = items.findIndex((item) => item.kind === 'turn-end' && item.id === event.turnId);
            const target = items[index];
            if (!target || target.kind !== 'turn-end') {
                return state;
            }
            const copy = items.slice();
            copy[index] = { ...target, metricDelta: event.delta };
            return { ...state, items: copy };
        }
        case 'worktree':
            return touch({ worktree: event.worktree });
        case 'remote-control':
            return { ...state, remoteControl: event.remote };
        case 'read':
            return state.unread ? { ...state, unread: false } : state;
        case 'subagent':
            return applySubagent(state, event);
        case 'connection':
            // #1096: not activity (no updatedAt): a reconnection does not move the chat up the list.
            return { ...state, connection: event.connection };
        case 'subagents-reset': {
            if (!state.subagents) {
                return state;
            }
            const { subagents: _dropped, ...rest } = state;
            return rest;
        }
        case 'compaction':
        case 'compaction-chunk':
            return applyCompaction(state, event, touch);
    }
}

/** #587: a subagent row created or patched with ACP's patch semantics. */
function applySubagent(state: AgentSessionState, event: Extract<SessionEvent, { type: 'subagent' }>): AgentSessionState {
    const list = state.subagents ?? [];
    const index = list.findIndex((child) => child.sessionId === event.sessionId);
    if (index < 0 && list.length >= MAX_SUBAGENTS) {
        return state;
    }
    const base: SubagentView = index < 0 ? { sessionId: event.sessionId, canCancel: false } : list[index]!;
    const { title: oldTitle, description: oldDescription, state: oldState, stopReason: oldStopReason, ...rest } = base;
    const title = event.title === undefined ? oldTitle : event.title ?? undefined;
    const description = event.description === undefined ? oldDescription : event.description ?? undefined;
    const work = event.state === undefined ? (oldState ? { state: oldState, stopReason: oldStopReason } : undefined) : event.state ?? undefined;
    const next: SubagentView = {
        ...rest,
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        ...(work ? { state: work.state } : {}),
        ...(work?.state === 'idle' && work.stopReason ? { stopReason: work.stopReason } : {}),
        canCancel: event.canCancel ?? base.canCancel,
    };
    const copy = list.slice();
    if (index < 0) {
        copy.push(next);
    } else {
        copy[index] = next;
    }
    return { ...state, subagents: copy };
}

/** #588: a compaction divider created (at the end of the transcript) or patched in place. */
function applyCompaction(
    state: AgentSessionState,
    event: Extract<SessionEvent, { type: 'compaction' | 'compaction-chunk' }>,
    touch: (next: Partial<AgentSessionState>) => AgentSessionState,
): AgentSessionState {
    const items = state.items;
    const index = items.findIndex((item) => item.kind === 'compaction' && item.id === event.id);
    const old: Extract<TranscriptItem, { kind: 'compaction' }> = index >= 0
        ? (items[index] as Extract<TranscriptItem, { kind: 'compaction' }>)
        : { kind: 'compaction', id: event.id, status: 'in_progress', summary: '' };
    let next: Extract<TranscriptItem, { kind: 'compaction' }>;
    if (event.type === 'compaction-chunk') {
        next = { ...old, summary: (old.summary + event.text).slice(0, MAX_COMPACTION_SUMMARY) };
    } else {
        const { error: oldError, ...rest } = old;
        const error = event.error === undefined ? oldError : event.error ?? undefined;
        next = {
            ...rest,
            ...(event.status ? { status: event.status } : {}),
            ...(event.summary !== undefined ? { summary: (event.summary ?? '').slice(0, MAX_COMPACTION_SUMMARY) } : {}),
            ...(error ? { error } : {}),
        };
    }
    if (index < 0) {
        return touch({ items: [...items, next] });
    }
    const copy = items.slice();
    copy[index] = next;
    return touch({ items: copy });
}

/** ACP replaces a tool card's content; keep the output the IDE already streamed into its terminals. */
function mergeTerminalOutput(old: readonly ToolContentView[], next: readonly ToolContentView[]): readonly ToolContentView[] {
    return next.map((block) => {
        if (block.type !== 'terminal') {
            return block;
        }
        const previous = old.find((candidate) => candidate.type === 'terminal' && candidate.terminalId === block.terminalId);
        return previous && previous.type === 'terminal' && previous.output.length > block.output.length ? { ...block, output: previous.output, exitCode: block.exitCode ?? previous.exitCode } : block;
    });
}

/** The summary of a session, for lists. */
export function summarize(state: AgentSessionState): SessionSummary {
    return {
        id: state.id,
        title: state.title,
        agentRef: state.agentRef,
        agentName: state.agentName,
        workspaceRoot: state.workspaceRoot,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        status: state.status,
        unread: state.unread,
        pendingChanges: state.pendingChanges,
        ...(state.worktree ? { worktree: state.worktree } : {}),
        ...(state.sync ? { sync: state.sync } : {}),
    };
}

/** A chat's first title: the start of the first message, on one line. */
export function titleFromPrompt(text: string): string {
    const line = text.replace(/\s+/g, ' ').trim();
    if (!line) {
        return 'New chat';
    }
    return line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line;
}

// ---- IPC -------------------------------------------------------------------

/**
 * What a message carries besides its text. `path` is workspace-relative.
 * `inline` (#528): only there to fill a prompt library placeholder
 * (`{{selection}}`, `{{file}}`, `{{problems}}`); not sent as a block of its own.
 */
export type PromptAttachment =
    | { readonly kind: 'file'; readonly path: string; readonly inline?: boolean }
    | {
          readonly kind: 'selection';
          readonly path: string;
          readonly startLine?: number;
          readonly endLine?: number;
          /** The selected text; files are read by the main process. */
          readonly text?: string;
          readonly inline?: boolean;
      }
    /**
     * #522: an analysis-aware mention, resolved in the main process (`hotspots`,
     * `diff`, `metrics` of `path`). `problems` and `terminal` live in the
     * window's UI, which sends their `text` as a snapshot; the main process
     * cleans, caps and formats it.
     */
    | { readonly kind: 'context'; readonly context: ContextMentionKind; readonly path?: string; readonly text?: string; readonly inline?: boolean }
    /** #522: a pasted or dropped image (base64), sent only to agents that accept images; `thumbnail` is a small data URL kept on the message. */
    | { readonly kind: 'image'; readonly mimeType: string; readonly data: string; readonly name?: string; readonly thumbnail?: string }
    /** #591: a note pinned on a scene node; the main process checks it and turns the message's notes into one text block (`sceneNotesPrompt`). */
    | { readonly kind: 'scene-note'; readonly note: SceneNoteInput }
    /**
     * #949: an element picked in the local preview; the main process checks it and turns the message's elements into one text
     * block (`pageElementsPrompt`). Its screenshot goes as an image to an agent that accepts images, and is left out otherwise.
     */
    | { readonly kind: 'page-element'; readonly element: PageElementInput; readonly screenshot?: { readonly mimeType: 'image/png'; readonly data: string } };

/** #528: a prompt of the library, offered as a slash command beside the agent's own. */
export interface PromptCommandView {
    readonly name: string;
    readonly description: string;
    readonly source: 'builtin' | 'project';
    /** The placeholders its text uses: the window sends the snapshots these need. */
    readonly placeholders: readonly PromptPlaceholder[];
}

/** #522: an image of the person's message, as the transcript shows it. */
export interface MessageImageView {
    readonly name: string;
    readonly thumbnail?: string;
}

/**
 * #770: an "always allow" / "always reject" answer the IDE remembers for an
 * agent and a tool kind, and applies to that agent's later requests without
 * asking. The main process owns the store; the page only lists and revokes.
 */
export interface RememberedDecision {
    /** `acp:<id>`. */
    readonly agentRef: string;
    /** The agent's name, or its ref when the agent is no longer known. */
    readonly agentName: string;
    readonly toolKind: ToolKind;
    readonly decision: 'allow' | 'reject';
    /** ISO time it was given; null for answers remembered before #770 recorded it. */
    readonly rememberedAt: string | null;
}

export const AGENT_SESSION_CHANNELS = {
    listAgents: 'codexr:agent-sessions:list-agents',
    probeAgent: 'codexr:agent-sessions:probe-agent',
    saveCustomAgent: 'codexr:agent-sessions:save-custom-agent',
    removeCustomAgent: 'codexr:agent-sessions:remove-custom-agent',
    saveLocalModel: 'codexr:agent-sessions:save-local-model',
    removeLocalModel: 'codexr:agent-sessions:remove-local-model',
    listLocalModels: 'codexr:agent-sessions:list-local-models',
    listDecisions: 'codexr:agent-sessions:list-decisions',
    revokeDecision: 'codexr:agent-sessions:revoke-decision',
    clearDecisions: 'codexr:agent-sessions:clear-decisions',
    detectLocalServers: 'codexr:agent-sessions:detect-local-servers',
    login: 'codexr:agent-sessions:login',
    signInWithKey: 'codexr:agent-sessions:sign-in-with-key',
    forgetKey: 'codexr:agent-sessions:forget-key',
    listProjects: 'codexr:agent-sessions:list-projects',
    get: 'codexr:agent-sessions:get',
    create: 'codexr:agent-sessions:create',
    prompt: 'codexr:agent-sessions:prompt',
    cancel: 'codexr:agent-sessions:cancel',
    cancelSubagent: 'codexr:agent-sessions:cancel-subagent',
    steer: 'codexr:agent-sessions:steer',
    askSide: 'codexr:agent-sessions:ask-side',
    closeSide: 'codexr:agent-sessions:close-side',
    respondPermission: 'codexr:agent-sessions:respond-permission',
    setMode: 'codexr:agent-sessions:set-mode',
    setConfigOption: 'codexr:agent-sessions:set-config-option',
    rename: 'codexr:agent-sessions:rename',
    remove: 'codexr:agent-sessions:remove',
    markRead: 'codexr:agent-sessions:mark-read',
    reconnect: 'codexr:agent-sessions:reconnect',
    snooze: 'codexr:agent-sessions:snooze',
    unsnooze: 'codexr:agent-sessions:unsnooze',
    watchInXr: 'codexr:agent-sessions:watch-in-xr',
    changes: 'codexr:agent-sessions:changes',
    changeDiff: 'codexr:agent-sessions:change-diff',
    keepChanges: 'codexr:agent-sessions:keep-changes',
    undoChanges: 'codexr:agent-sessions:undo-changes',
    keepHunks: 'codexr:agent-sessions:keep-hunks',
    undoHunks: 'codexr:agent-sessions:undo-hunks',
    previewRestore: 'codexr:agent-sessions:preview-restore',
    pendingEdit: 'codexr:agent-sessions:pending-edit',
    pendingEditImpact: 'codexr:agent-sessions:pending-edit-impact',
    restoreCheckpoint: 'codexr:agent-sessions:restore-checkpoint',
    compareBases: 'codexr:agent-sessions:compare-bases',
    compareChanges: 'codexr:agent-sessions:compare-changes',
    compareDiff: 'codexr:agent-sessions:compare-diff',
    fork: 'codexr:agent-sessions:fork',
    worktreeAvailability: 'codexr:agent-sessions:worktree-availability',
    worktreeStatus: 'codexr:agent-sessions:worktree-status',
    worktreeCommit: 'codexr:agent-sessions:worktree-commit',
    worktreeMerge: 'codexr:agent-sessions:worktree-merge',
    worktreeDiscard: 'codexr:agent-sessions:worktree-discard',
    listImportable: 'codexr:agent-sessions:list-importable',
    importSessions: 'codexr:agent-sessions:import-sessions',
    setRemoteControl: 'codexr:agent-sessions:set-remote-control',
    importFromWeb: 'codexr:agent-sessions:import-from-web',
    continueInTerminal: 'codexr:agent-sessions:continue-in-terminal',
    openInApp: 'codexr:agent-sessions:open-in-app',
    setChatSync: 'codexr:agent-sessions:set-chat-sync',
    describeInstall: 'codexr:agent-sessions:describe-install',
    install: 'codexr:agent-sessions:install',
    uninstall: 'codexr:agent-sessions:uninstall',
    systemNotify: 'codexr:agent-sessions:system-notify',
    listPrompts: 'codexr:agent-sessions:list-prompts',
    searchChats: 'codexr:agent-sessions:search-chats',
    exportMarkdown: 'codexr:agent-sessions:export-markdown',
    contextFiles: 'codexr:agent-sessions:context-files',
    instructionsDraft: 'codexr:agent-sessions:instructions-draft',
} as const;

export const AGENT_SESSION_EVENTS = {
    message: 'codexr:agent-sessions:message',
} as const;

/** The integrated terminal a terminal login method runs in (see `AgentSessionsApi.login`). */
export interface LoginTerminal {
    /** #297: the terminal as the terminal API reports it, so the panel shows it like a task's. */
    readonly terminal: TerminalCreated;
    readonly title: string;
    /** The program and arguments that run, shown at the top of the terminal (no secret is ever in them). */
    readonly command: string;
}

/** What `window.codexr.agentSessions` offers the renderer. */
export interface AgentSessionsApi {
    /** Every agent a chat can use: ACP presets and custom agents, and the built-in agent's profiles. */
    listAgents(): Promise<readonly AgentView[]>;
    /** Starts the agent once to learn whether it is installed and signed in (no prompt is sent). */
    probeAgent(ref: string): Promise<AgentView>;
    saveCustomAgent(input: Omit<AcpAgentDefinition, 'id' | 'preset'>, id?: string): Promise<AgentView>;
    removeCustomAgent(id: string): Promise<void>;
    /** #313: adds (no `id`) or edits a local model; the key, if any, goes to the OS secret store. */
    saveLocalModel(input: LocalModelInput, id?: string): Promise<AgentView>;
    removeLocalModel(id: string): Promise<void>;
    /**
     * #311: the models a local server offers. Without `apiKey`, a saved local
     * model's stored key (`id`) is used, if it has one.
     */
    listLocalModels(server: string, baseUrl: string, apiKey?: string, id?: string): Promise<LocalModelList>;
    /** #770: every remembered "always allow" / "always reject" answer, newest first. */
    listDecisions(): Promise<readonly RememberedDecision[]>;
    /** #770: forgets one (the agent asks again next time); answers the list that remains. */
    revokeDecision(agentRef: string, toolKind: string): Promise<readonly RememberedDecision[]>;
    /** #770: forgets them all; answers how many there were. */
    clearDecisions(): Promise<number>;
    /** #314: probes the known servers' default ports on this machine, once, now. */
    detectLocalServers(): Promise<readonly DetectedLocalServer[]>;
    /**
     * Runs one of the agent's login methods. An `agent` method resolves once
     * the agent finished its own login (it may open the browser). A `terminal`
     * method resolves as soon as the agent's login program runs, directly and
     * with no shell, in a new integrated terminal of this window sized
     * `cols` x `rows`; the window shows it through `TerminalPanel.runTask`.
     * The agent is probed again when the program exits (`agents-changed`).
     */
    login(ref: string, methodId: string, cols?: number, rows?: number): Promise<LoginTerminal | null>;
    /**
     * #297: an `api-key` method. The key is kept in the OS secret store (or for
     * this run only, without one), passed to this agent alone as its provider's
     * environment variable on every start, and the agent signs in with it.
     */
    signInWithKey(ref: string, methodId: string, apiKey: string): Promise<AgentView>;
    /** #297: forgets the key given to this agent; it starts without it from now on. */
    forgetKey(ref: string): Promise<AgentView>;
    /** Recent projects and their chats, the window's own folder first. */
    listProjects(): Promise<readonly ProjectSessions[]>;
    get(sessionId: string): Promise<AgentSessionState>;
    /**
     * A new chat in the folder open in this window; with `worktree`, in a git
     * worktree and branch of its own (AF12), refused when the folder cannot have one.
     */
    create(agentRef: string, options?: { readonly worktree?: boolean }): Promise<AgentSessionState>;
    /** Sends a message; events stream through `onMessage`. Resolves when the turn ends. */
    prompt(sessionId: string, text: string, attachments?: readonly PromptAttachment[]): Promise<void>;
    /** Stops the running turn; with `sendNow` (#943) its end is marked as interrupted for a queued message. */
    cancel(sessionId: string, options?: { readonly sendNow?: boolean }): Promise<void>;
    /**
     * #943: "Send now" into the running turn (`_session/steering`), without
     * stopping it. `injected`: it is in the turn and in the transcript;
     * `idle`: no turn runs any more, send it as usual; `unsupported`: the
     * agent cannot steer, interrupt instead.
     */
    steer(sessionId: string, text: string, attachments?: readonly PromptAttachment[]): Promise<'injected' | 'idle' | 'unsupported'>;
    /**
     * #592: asks a read-only side question in a fork of the chat's session
     * (the running turn goes on). Progress arrives as `side` messages; the
     * fork is closed when the answer ends or `closeSide` stops it.
     */
    askSide(sessionId: string, question: string): Promise<{ readonly sideId: string }>;
    /** #592: stops a side question that is still answering and closes its fork; nothing when it ended. */
    closeSide(sessionId: string, sideId: string): Promise<void>;
    /** #587: stops one subagent's work (refused unless the child advertised `cancel`); the main agent keeps going. */
    cancelSubagent(sessionId: string, subagentSessionId: string): Promise<void>;
    respondPermission(sessionId: string, requestId: string, optionId: string): Promise<void>;
    setMode(sessionId: string, modeId: string): Promise<void>;
    setConfigOption(sessionId: string, optionId: string, valueId: string): Promise<void>;
    rename(sessionId: string, title: string): Promise<SessionSummary>;
    /** Deletes a chat; with `removeWorktree`, also its worktree and branch (AF12), else they are kept. */
    remove(sessionId: string, options?: { readonly removeWorktree?: boolean }): Promise<void>;
    markRead(sessionId: string): Promise<void>;
    /** #1096: starts the chat's agent again now (Reconnect), resuming its session; rejects with why it could not. */
    reconnect(sessionId: string): Promise<void>;
    /** #942 (M1): snoozes a chat for an hour, until tomorrow morning, or until its state changes. */
    snooze(sessionId: string, kind: SnoozeKind): Promise<void>;
    /** #942 (M1): brings a snoozed chat back now. */
    unsnooze(sessionId: string): Promise<void>;
    /** Agent Flow (#319): opens the chat on the table of the project's XR scenes; how many it reached (0: none open). */
    watchInXr(sessionId: string): Promise<{ readonly scenes: number }>;
    /** AF5: the files the chat changed that still await review. */
    changes(sessionId: string): Promise<ChatChanges>;
    /** AF5: one pending file, as it was at its review base and as it is on disk. */
    changeDiff(sessionId: string, path: string): Promise<ChangeDiffView>;
    /** AF5: accepts these files (or all) as they are now: they stop being pending. */
    keepChanges(sessionId: string, paths: readonly string[] | 'all'): Promise<ChatChanges>;
    /** AF5: puts these files (or all) back as they were at their review base. */
    undoChanges(sessionId: string, paths: readonly string[] | 'all'): Promise<ChatChanges>;
    /** #521: accepts these hunks of one file (ids of core/agent-review `splitHunks`): its review base takes them, the disk is untouched. */
    keepHunks(sessionId: string, path: string, hunkIds: readonly string[]): Promise<ChatChanges>;
    /** #521: puts these hunks of one file back as they were at its review base, on disk; the other hunks stay. */
    undoHunks(sessionId: string, path: string, hunkIds: readonly string[]): Promise<ChatChanges>;
    /** #948: the file edit a tool call asks permission for, as the file is now and would be after it (null: the call edits no file). */
    pendingEdit(sessionId: string, toolCallId: string): Promise<PendingEditView | null>;
    /** #948: the Code-XR metric impact of that edit, measured off the interface thread with a timeout. */
    pendingEditImpact(sessionId: string, toolCallId: string): Promise<PendingEditImpactView>;
    /** AF6: the files `restoreCheckpoint` would write, without writing anything. */
    previewRestore(sessionId: string, checkpointId: string): Promise<readonly string[]>;
    /** AF6: puts every file back as it was before the message with this checkpoint; returns the paths written. */
    restoreCheckpoint(sessionId: string, checkpointId: string): Promise<readonly string[]>;
    /** #946: the branches the Changes view can compare the chat's folder against. */
    compareBases(sessionId: string): Promise<CompareBasesView>;
    /** #946: every file changed in the chat's folder since the last commit or the merge base with a branch, with its metric delta. */
    compareChanges(sessionId: string, request: BranchCompareRequestView): Promise<BranchCompareView>;
    /** #946: one file as it was at `commit` (a base `compareChanges` returned) and as it is on disk. */
    compareDiff(sessionId: string, commit: string, path: string, oldPath: string | null): Promise<ChangeDiffView>;
    /**
     * #531: a new chat of the same project that continues this one from the end of
     * `messageId`'s turn, titled "<title> (fork)". With `worktree`, in a worktree of
     * its own (AF12). Without one, the project's files go back to that point, which
     * main refuses unless `restore` says the person confirmed it (see
     * `forkRestoreCheckpoint`). Refused for a message not in `forkable`.
     */
    fork(sessionId: string, messageId: string, options?: { readonly worktree?: boolean; readonly restore?: boolean }): Promise<AgentSessionState>;
    /** AF12: whether a new chat of this window's folder can have its own worktree. */
    worktreeAvailability(): Promise<WorktreeAvailabilityView>;
    /** AF12: what the chat's agent changed on its branch, ahead/behind the project's branch. */
    worktreeStatus(sessionId: string): Promise<WorktreeStatusView>;
    /** AF12: commits everything in the chat's worktree on its branch. */
    worktreeCommit(sessionId: string, message: string): Promise<WorktreeCommitView>;
    /** AF12: merges (`--no-ff`) or squashes the chat's branch into the project's current branch; refused with the reason when it is not safe. */
    worktreeMerge(sessionId: string, strategy: 'merge' | 'squash'): Promise<WorktreeMergeView>;
    /** AF12: removes the chat's worktree and deletes its branch; the chat is kept, read-only. */
    worktreeDiscard(sessionId: string): Promise<void>;
    /**
     * #298: the chats the agent keeps in its own history for the open folder
     * (ACP `session/list`), less the ones already in the IDE. The agent reads
     * them itself; the IDE never opens the vendor's files.
     */
    listImportable(ref: string): Promise<readonly ImportableSession[]>;
    /** #298: adds those chats to the list; each one's messages are read from the agent when it is first opened. Resolves with how many were added. */
    importSessions(ref: string, sessions: readonly ImportableSession[]): Promise<number>;
    /**
     * #431: shares the chat with claude.ai/code and the Claude mobile app (Remote
     * Control) or stops sharing it. Turning it on asks first, in a native dialog.
     * Resolves with the chat's new Remote Control state; false when the person declined.
     */
    setRemoteControl(sessionId: string, on: boolean): Promise<RemoteControlView | false>;
    /**
     * #431: brings a claude.ai/code session (its link or `session_...` id) into
     * the folder with `claude --teleport`, run by the agent's own Claude CLI in a
     * new integrated terminal, after a native confirmation. Null when declined.
     */
    importFromWeb(ref: string, link: string, cols?: number, rows?: number): Promise<LoginTerminal | null>;
    /**
     * #431: continues the chat with the Claude CLI in a new integrated terminal
     * (`claude --resume`). The IDE lets go of the chat first, so one process writes it.
     */
    continueInTerminal(sessionId: string, cols?: number, rows?: number): Promise<LoginTerminal>;
    /** "Open in": opens the chat in an official app of its agent by deep link; resolves to the app's name. */
    openInApp(sessionId: string, target: string): Promise<string>;
    /**
     * #953: turns chat sync with the agent's own tool on (main asks natively
     * first, saying which folder and that the tool stays the source of truth)
     * or off. False when the person declined.
     */
    setChatSync(ref: string, on: boolean): Promise<AgentView | false>;
    /**
     * AF2: reads from the npm registry what installing a preset's adapter
     * would download (the only network call, made because the person asked).
     */
    describeInstall(presetId: string): Promise<InstallDescription>;
    /**
     * AF2: installs (or updates to the latest version) a preset's adapter into
     * the IDE's own folder, after the person confirms in a native dialog.
     * Output streams as `install-progress`; resolves false when declined.
     */
    install(presetId: string): Promise<boolean>;
    /** AF2: removes an adapter the IDE installed, after a native confirmation. */
    uninstall(presetId: string): Promise<boolean>;
    /**
     * #523: a system notification for this chat, shown only while this window
     * is not focused (main checks); a click on it focuses the window and sends
     * `open-chat`. Resolves whether it was shown.
     */
    systemNotify(sessionId: string, notice: SystemNoticeRequest): Promise<boolean>;
    /** #528: the prompt library of the chat's project (`.codexr/prompts/*.md`) and the built-in prompts, read now. */
    listPrompts(sessionId: string): Promise<readonly PromptCommandView[]>;
    /** #944: the instruction files the chat's agent loads from its folder (read now) and the MCP servers its session got. */
    contextFiles(sessionId: string): Promise<ContextInspectionView>;
    /** #945: the message that asks an agent to write or improve AGENTS.md / CLAUDE.md, with the Code-XR brief of this window's folder. */
    instructionsDraft(file: 'AGENTS.md' | 'CLAUDE.md'): Promise<InstructionsDraftView>;
    /**
     * #538: the chats of the listed projects whose title or transcript holds
     * `query` (case- and accent-insensitive, `core/agent-transcript`), read in
     * main from the stored chats, at most `MAX_CHAT_SEARCH_HITS`. A newer search
     * from the same window cancels this one: it then resolves `cancelled`.
     */
    searchChats(query: string): Promise<ChatSearchResult>;
    /**
     * #538: writes the chat as Markdown (`core/agent-transcript`) where the
     * person chooses in the system's save dialog. Null when cancelled.
     */
    exportMarkdown(sessionId: string): Promise<ChatExportResult | null>;
    onMessage(listener: (message: AgentSessionMessage) => void): () => void;
}
