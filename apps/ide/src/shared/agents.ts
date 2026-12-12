/**
 * The contract of the AI agent hub (epic "AI agent hub inside the Code-XR IDE").
 *
 * Kept apart from api.ts so the agent work and the rest of the IDE do not
 * edit the same file: api.ts only spreads these channels into its own lists.
 * Like api.ts, this module is shared by main, bridge and renderer and must
 * stay free of any Node or DOM import.
 *
 * Secrets never cross this contract towards the renderer: once an API key is
 * saved, the renderer only ever learns that one is configured and its last
 * four characters.
 */

import type { SceneNote } from '@codexr/core/agent-prompts/sceneNotes';
import type { PageElementInput } from '@codexr/core/agent-prompts/pageElements';

/** The providers the IDE knows how to talk to. */
export const PROVIDER_KINDS = ['anthropic', 'openai', 'gemini', 'openrouter', 'nous', 'openai-compatible'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** What the settings form needs to know per kind; the main process adds the wire protocol (providerCatalog.ts). */
export interface ProviderDescriptor {
    readonly label: string;
    readonly defaultBaseUrl: string;
    /** False only for local, OpenAI-compatible servers (Ollama, LM Studio…). */
    readonly requiresKey: boolean;
    /** True when the person may point it at another endpoint. */
    readonly editableBaseUrl: boolean;
    /** Where the person gets a key, shown as a hint in the form. */
    readonly keyHelp: string;
}

export const PROVIDER_DESCRIPTORS: Readonly<Record<ProviderKind, ProviderDescriptor>> = {
    anthropic: { label: 'Anthropic', defaultBaseUrl: 'https://api.anthropic.com/v1', requiresKey: true, editableBaseUrl: false, keyHelp: 'console.anthropic.com, API keys' },
    openai: { label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', requiresKey: true, editableBaseUrl: false, keyHelp: 'platform.openai.com, API keys' },
    gemini: { label: 'Google Gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', requiresKey: true, editableBaseUrl: false, keyHelp: 'aistudio.google.com, Get API key' },
    openrouter: { label: 'OpenRouter', defaultBaseUrl: 'https://openrouter.ai/api/v1', requiresKey: true, editableBaseUrl: false, keyHelp: 'openrouter.ai, Keys' },
    nous: { label: 'Nous Portal', defaultBaseUrl: 'https://inference-api.nousresearch.com/v1', requiresKey: true, editableBaseUrl: false, keyHelp: 'portal.nousresearch.com, API keys' },
    'openai-compatible': { label: 'OpenAI-compatible', defaultBaseUrl: 'http://127.0.0.1:11434/v1', requiresKey: false, editableBaseUrl: true, keyHelp: 'Optional: local servers such as Ollama or LM Studio need none' },
};

/** The wire protocol a provider speaks; several providers share the OpenAI one. */
export type ProviderApiFamily = 'anthropic' | 'openai' | 'gemini';

/** Where an API key is kept. */
export type KeyStorage =
    /** Encrypted with the OS secret store (Keychain, DPAPI, libsecret/kwallet). */
    | 'os-encrypted'
    /** No usable secret store: held in memory until the IDE quits. */
    | 'session-only'
    /** No key (e.g. a local Ollama endpoint). */
    | 'none';

/** A configured provider as the renderer sees it: never the key itself. */
export interface ProviderView {
    readonly id: string;
    readonly kind: ProviderKind;
    readonly label: string;
    /** Only for kinds whose endpoint can change (`openai-compatible`); otherwise the catalogue default. */
    readonly baseUrl: string;
    readonly hasKey: boolean;
    /** Last four characters of the key, to tell keys apart; empty when there is none. */
    readonly keyHint: string;
    readonly keyStorage: KeyStorage;
}

/** What the renderer sends to add or edit a provider. `apiKey` absent keeps the stored one. */
export interface ProviderInput {
    readonly kind: ProviderKind;
    readonly label?: string;
    readonly baseUrl?: string;
    readonly apiKey?: string;
}

/** How safe key storage is on this machine, shown in the providers settings. */
export interface SecretStoreStatus {
    readonly available: boolean;
    /** The secret store's backend (`keyring`, or `basic_text` without an OS keyring). */
    readonly backend: string;
}

export interface ModelInfo {
    readonly id: string;
    readonly label: string;
}

export type ConnectionTestResult =
    | { readonly ok: true; readonly models: readonly ModelInfo[] }
    | { readonly ok: false; readonly error: string };

/** Channels of the agent hub; api.ts merges them into IPC_CHANNELS. */
export const AGENT_IPC_CHANNELS = {
    agentsSecretStore: 'codexr:agents:secret-store',
    agentsListProviders: 'codexr:agents:list-providers',
    agentsSaveProvider: 'codexr:agents:save-provider',
    agentsRemoveProvider: 'codexr:agents:remove-provider',
    agentsTestProvider: 'codexr:agents:test-provider',
    agentsListAgents: 'codexr:agents:list-agents',
    agentsSaveAgent: 'codexr:agents:save-agent',
    agentsRemoveAgent: 'codexr:agents:remove-agent',
    agentsListSessions: 'codexr:agents:list-sessions',
    agentsGetSession: 'codexr:agents:get-session',
    agentsCreateSession: 'codexr:agents:create-session',
    agentsRenameSession: 'codexr:agents:rename-session',
    agentsDeleteSession: 'codexr:agents:delete-session',
    agentsExportSession: 'codexr:agents:export-session',
    agentsSend: 'codexr:agents:send',
    agentsStop: 'codexr:agents:stop',
    agentsTools: 'codexr:agents:tools',
    agentsApprove: 'codexr:agents:approve',
    agentsResolveReview: 'codexr:agents:resolve-review',
    agentsCancelRun: 'codexr:agents:cancel-run',
    agentsListMcpServers: 'codexr:agents:list-mcp-servers',
    agentsSaveMcpServer: 'codexr:agents:save-mcp-server',
    agentsRemoveMcpServer: 'codexr:agents:remove-mcp-server',
    agentsRefreshMcpServer: 'codexr:agents:refresh-mcp-server',
    agentsSetMcpToolEnabled: 'codexr:agents:set-mcp-tool-enabled',
    agentsTestMcpServer: 'codexr:agents:test-mcp-server',
    agentsMcpServerLog: 'codexr:agents:mcp-server-log',
    agentsPreviewMcpImport: 'codexr:agents:preview-mcp-import',
    agentsImportMcpServers: 'codexr:agents:import-mcp-servers',
    agentsAgentMcpServers: 'codexr:agents:agent-mcp-servers',
    agentsSetAgentMcpServer: 'codexr:agents:set-agent-mcp-server',
    agentsUsage: 'codexr:agents:usage',
    agentsSavePrices: 'codexr:agents:save-prices',
    agentsSaveBudget: 'codexr:agents:save-budget',
} as const;

/** What a tool can do, which decides whether it asks first (A7). */
export type ToolRisk = 'read' | 'write' | 'run' | 'network';

export interface ToolInfo {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly risk: ToolRisk;
}

/** How the IDE talks to an MCP server (A12): a local process, or a URL. */
export type McpTransport = 'stdio' | 'http';

/** What the MCP server form sends. */
export interface McpServerInput {
    readonly name: string;
    readonly transport: McpTransport;
    /** stdio: the executable, e.g. "npx". */
    readonly command?: string;
    /** stdio: its arguments, one per entry. */
    readonly args?: readonly string[];
    /** http: the Streamable HTTP endpoint. */
    readonly url?: string;
    /** http: a bearer token, kept in the OS secret store; absent keeps the stored one, '' removes it. */
    readonly token?: string;
    /**
     * stdio (#710): environment variables by name. A string is a new value
     * (kept in the OS secret store, never sent back; '' leaves it unset), null
     * keeps the stored value. A name left out is removed. Absent keeps them all.
     */
    readonly env?: Readonly<Record<string, string | null>>;
    /** #709: the catalogue entry it was added from, for its tile. */
    readonly catalogId?: string;
    readonly enabled: boolean;
}

/** An environment variable of a stdio server (#710): its name and whether a value is stored, never the value. */
export interface McpEnvView {
    readonly name: string;
    readonly set: boolean;
}

/** A tool of an MCP server (#710), with the person's switch. */
export interface McpToolView extends ToolInfo {
    /** The name the server gives it (what `setMcpToolEnabled` takes). */
    readonly toolName: string;
    /** Off: listed here, never offered to agents. */
    readonly enabled: boolean;
}

/** What "Test connection" found (#710). */
export interface McpTestResult {
    readonly ok: boolean;
    readonly toolCount: number;
    /** Time to connect and list the tools. */
    readonly ms: number;
    /** The server's own name and version, from the handshake. */
    readonly serverInfo?: string;
    readonly error?: string;
    readonly server: McpServerView;
}

/** The recent log of a server (#710): its stderr (stdio) and the IDE's connection notes, bounded. */
export interface McpServerLog {
    readonly text: string;
    readonly lineCount: number;
    /** Older lines were dropped to stay within the bound. */
    readonly truncated: boolean;
}

/** One server of a pasted configuration, as the import dialog previews it (#709): never an env value or token. */
export interface McpImportPreviewEntry {
    /** Its key in the pasted JSON: what `importMcpServers` takes. */
    readonly key: string;
    readonly name: string;
    readonly transport: McpTransport | null;
    /** The command line, or the URL. */
    readonly target: string;
    readonly envNames: readonly string[];
    readonly hasToken: boolean;
    readonly enabled: boolean;
    readonly importable: boolean;
    readonly duplicateOf?: string;
    readonly problems: readonly { readonly code: string; readonly severity: 'error' | 'warning'; readonly message: string; readonly subject?: string }[];
}

export interface McpImportPreview {
    /** `mcpServers`, `servers`, `bare` or `single`; null when nothing could be read. */
    readonly format: string | null;
    readonly error?: string;
    readonly entries: readonly McpImportPreviewEntry[];
}

/**
 * #824: one of the person's MCP servers as a coding agent's picker shows it.
 * Never carries a value: the main process resolves secrets when a chat starts.
 */
export interface AgentMcpServerView {
    readonly id: string;
    readonly name: string;
    readonly transport: McpTransport;
    /** The command line, or the URL. */
    readonly target: string;
    readonly catalogId?: string;
    /** Turned on for this agent. */
    readonly chosen: boolean;
    /** Why the agent cannot take it; absent when it can. */
    readonly unsupported?: 'http-unsupported' | 'http-unknown';
    /** Tools turned off in the MCP panel: ACP passes the whole server, so the agent still sees them. */
    readonly disabledTools: number;
}

export interface AgentMcpView {
    readonly agentRef: string;
    /** What the agent advertised in its last `initialize`; null before its first chat. */
    readonly capabilities: { readonly http: boolean; readonly sse: boolean } | null;
    readonly servers: readonly AgentMcpServerView[];
}

/** A chosen entry that was not imported: `code` is what the page translates, `reason` the English fallback. */
export interface McpImportSkip {
    readonly key: string;
    readonly code: string;
    readonly reason: string;
    readonly subject?: string;
}

export interface McpImportOutcome {
    readonly imported: readonly McpServerView[];
    readonly skipped: readonly McpImportSkip[];
    /** True when the person declined the native confirmation: nothing was added. */
    readonly cancelled?: boolean;
}

export type McpServerStatus = 'stopped' | 'connecting' | 'ready' | 'error';

/** An MCP server as the settings show it; never carries the token. */
export interface McpServerView {
    readonly id: string;
    readonly name: string;
    readonly transport: McpTransport;
    readonly command: string;
    readonly args: readonly string[];
    readonly url: string;
    readonly hasToken: boolean;
    /** stdio (#710): its environment variables, names only. */
    readonly env: readonly McpEnvView[];
    readonly catalogId?: string;
    readonly enabled: boolean;
    readonly status: McpServerStatus;
    readonly error?: string;
    /** The server's name and version from its last handshake. */
    readonly serverInfo?: string;
    /** The tools as last listed, under the names agents see (mcp__server__tool), turned-off ones included. */
    readonly tools: readonly McpToolView[];
}

/** One tool call inside an answer, as the chat shows it. */
export interface ToolRunView {
    readonly id: string;
    readonly name: string;
    /** One line: what was asked ("read src/main.ts lines 1-80"). */
    readonly summary: string;
    readonly status: 'running' | 'done' | 'error' | 'denied';
    /** The start of the result, for the collapsible block. */
    readonly result?: string;
    /** A11: the sub-agent a `delegate_task` call started, with its own tools and answer. */
    readonly child?: SubAgentView;
}

/**
 * Tokens of one answer or sub-agent, and what they cost (A13). The two costs
 * are never added together: `estimatedCost` is tokens times the person's
 * price table (absent when the model has no price), `reportedCost` is what
 * the provider said it billed (absent when it says nothing), both in USD.
 */
export interface TokenUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly estimatedCost?: number;
    readonly reportedCost?: number;
}

/** One row of the price table: USD per million tokens for a model id (a trailing * matches a prefix). */
export interface ModelPrice {
    readonly model: string;
    readonly inputPerMillion: number;
    readonly outputPerMillion: number;
}

export interface BudgetSettings {
    /** USD per calendar month; 0 means no budget. */
    readonly monthlyUsd: number;
    /** Share of the budget (0.1-1) at which the chat warns. */
    readonly warnAt: number;
    /** Refuse new model calls once the budget is spent. */
    readonly hardStop: boolean;
}

/** Spend of one group (an agent, a provider, a model) in a month. */
export interface UsageGroup {
    readonly name: string;
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly estimatedCost: number;
    readonly reportedCost: number;
    /** Calls with no price in the table and no reported cost: their cost is unknown. */
    readonly unpricedCalls: number;
}

export interface UsageSummary {
    /** "2026-11". */
    readonly month: string;
    readonly total: UsageGroup;
    readonly byAgent: readonly UsageGroup[];
    readonly byProvider: readonly UsageGroup[];
    readonly byModel: readonly UsageGroup[];
    readonly prices: readonly ModelPrice[];
    readonly budget: BudgetSettings;
    /**
     * What the budget counts: each call's reported cost, or its estimate when
     * the provider reported none. Shown as its own figure, never as either cost.
     */
    readonly budgetSpend: number;
    readonly budgetState: 'none' | 'ok' | 'warning' | 'reached';
}

/** A sub-agent working for a supervisor (A11), as the run tree shows it. */
export interface SubAgentView {
    readonly agent: string;
    readonly model: string;
    readonly task: string;
    readonly status: 'running' | 'done' | 'error' | 'stopped';
    /** Its answer so far. */
    readonly text: string;
    readonly runs: readonly ToolRunView[];
    readonly usage?: TokenUsage;
}

/** A risky tool call waiting for the person (A7). */
export interface ApprovalRequest {
    readonly id: string;
    readonly sessionId: string;
    readonly tool: string;
    readonly title: string;
    /** The agent asking, when it is a sub-agent of the chat's agent (A11). */
    readonly agent?: string;
    /** Exactly what will happen: the command, the file and its change… */
    readonly detail: string;
}

export type ApprovalDecision = 'once' | 'always' | 'deny';

/**
 * A file change an agent proposes (A8). The window shows it as a diff and
 * writes what the person accepts through its normal save path; the main
 * process never writes it.
 */
export interface EditReviewRequest {
    readonly id: string;
    readonly sessionId: string;
    readonly path: string;
    /** The file as the agent read it ('' for a new file). */
    readonly original: string;
    /** Its modification time then, so a file changed meanwhile is not overwritten. */
    readonly originalMtimeMs: number | null;
    readonly proposed: string;
    readonly isNew: boolean;
    /** The agent's one-line reason. */
    readonly summary: string;
}

export interface EditReviewResult {
    readonly outcome: 'applied' | 'rejected' | 'failed';
    /** Hunks accepted out of the total. */
    readonly accepted: number;
    readonly total: number;
    /** Why it failed, or the person's note. */
    readonly message?: string;
}

/** Context attached to a message (A6). The main process reads files itself; only the selection's text crosses. */
export type ChatAttachment =
    | { readonly kind: 'file'; readonly path: string }
    | { readonly kind: 'selection'; readonly path: string; readonly startLine: number; readonly endLine: number; readonly text: string }
    /** #522: an analysis-aware mention chip of the agent-first composer (`@hotspots`, `@metrics:<file>`...). */
    | { readonly kind: 'context'; readonly context: 'hotspots' | 'problems' | 'diff' | 'terminal' | 'metrics'; readonly path?: string }
    /** #522: a pasted or dropped image of the agent-first composer (base64) and its small thumbnail (a data URL). */
    | { readonly kind: 'image'; readonly mimeType: string; readonly data: string; readonly name: string; readonly thumbnail: string }
    /** #591: a note pinned on a scene node (core/agent-prompts/sceneNotes.ts); `note.path` is workspace-relative. */
    | { readonly kind: 'scene-note'; readonly note: SceneNote }
    /** #949: an element picked in the local preview (core/agent-prompts/pageElements.ts), with its screenshot (base64 PNG) and thumbnail (a data URL) when the webview took one. */
    | { readonly kind: 'page-element'; readonly element: PageElementInput; readonly screenshot?: { readonly mimeType: 'image/png'; readonly data: string; readonly thumbnail: string } };

/** Main -> renderer events of the agent hub; api.ts merges them into IPC_EVENTS. */
export const AGENT_IPC_EVENTS = {
    agentsChat: 'codexr:agents:chat',
} as const;

/** A named agent (A4): which provider and model, how it behaves. No secrets. */
export interface AgentProfile {
    readonly id: string;
    readonly name: string;
    /** A configured provider's id; empty when the agent still needs one. */
    readonly providerId: string;
    readonly model: string;
    readonly instructions: string;
    /** 0-2; absent uses the provider's default. */
    readonly temperature?: number;
    /** Tool names this agent may use (A7). */
    readonly tools: readonly string[];
    /** Risky tools the person allowed for this agent with "Always" (A7). */
    readonly alwaysAllow?: readonly string[];
    /** A11: how many sub-agents it may run at once with delegate_task (1-8, default 3). */
    readonly maxParallel?: number;
}

/** What the renderer sends to create (no id) or edit an agent. */
export type AgentProfileInput = Omit<AgentProfile, 'id'>;

/** One message of a chat, as stored and shown. */
export interface ChatMessageView {
    readonly role: 'user' | 'assistant';
    readonly content: string;
    /** ISO time. */
    readonly at: string;
    /** Set on an assistant turn that failed or was stopped. */
    readonly error?: string;
    readonly stopped?: boolean;
    readonly usage?: TokenUsage;
    readonly model?: string;
    /** The provider the answer came from, by its label at the time (A13). */
    readonly provider?: string;
    /** Labels of the context attached to a user turn ("src/main.ts", "app.ts:10-24"). */
    readonly attachments?: readonly string[];
    /** The attached context itself, sent to the model before `content` on every turn; not shown. */
    readonly context?: string;
    /** Tools the agent used while answering (A7). */
    readonly toolRuns?: readonly ToolRunView[];
}

export interface ChatSessionSummary {
    readonly id: string;
    readonly title: string;
    readonly agentId: string;
    readonly updatedAt: string;
    readonly messageCount: number;
}

export interface ChatSession extends ChatSessionSummary {
    readonly messages: readonly ChatMessageView[];
    /** True while an answer is streaming. */
    readonly running: boolean;
}

/** Streaming progress of one answer, pushed to the window that asked. */
export type AgentChatEvent =
    | { readonly sessionId: string; readonly type: 'start'; readonly model: string; readonly trimmed: number }
    | { readonly sessionId: string; readonly type: 'delta'; readonly text: string }
    | { readonly sessionId: string; readonly type: 'tool'; readonly run: ToolRunView }
    | { readonly sessionId: string; readonly type: 'approval'; readonly request: ApprovalRequest }
    | { readonly sessionId: string; readonly type: 'review'; readonly request: EditReviewRequest }
    | { readonly sessionId: string; readonly type: 'end'; readonly message: ChatMessageView };

/** What `window.codexr.agents` offers the renderer. */
export interface AgentsApi {
    /** Whether keys can be stored encrypted on this machine. */
    secretStore(): Promise<SecretStoreStatus>;
    listProviders(): Promise<readonly ProviderView[]>;
    /** Adds a provider (no `id`) or edits one; an absent `apiKey` keeps the stored key. */
    saveProvider(input: ProviderInput, id?: string): Promise<ProviderView>;
    /** Removes the provider and deletes its key. */
    removeProvider(id: string): Promise<void>;
    /** Lists the provider's models with the stored key, or says why it cannot. */
    testProvider(id: string): Promise<ConnectionTestResult>;
    /** Agent profiles (A4); built-in starters are created on first use. */
    listAgents(): Promise<readonly AgentProfile[]>;
    saveAgent(input: AgentProfileInput, id?: string): Promise<AgentProfile>;
    removeAgent(id: string): Promise<void>;
    /** Chats of the folder open in this window (A5), newest first. */
    listSessions(): Promise<readonly ChatSessionSummary[]>;
    getSession(id: string): Promise<ChatSession>;
    createSession(agentId: string): Promise<ChatSession>;
    renameSession(id: string, title: string): Promise<ChatSessionSummary>;
    deleteSession(id: string): Promise<void>;
    /** The chat as Markdown, for saving or copying. */
    exportSession(id: string): Promise<string>;
    /** Sends a message; the answer streams through `onChat`. Resolves once the answer ends. */
    send(sessionId: string, text: string, attachments?: readonly ChatAttachment[]): Promise<void>;
    /** Stops the answer being streamed in this chat, if any. */
    stop(sessionId: string): Promise<void>;
    onChat(listener: (event: AgentChatEvent) => void): () => void;
    /** Every tool an agent can be given (A7). */
    tools(): Promise<readonly ToolInfo[]>;
    /** Answers an approval card. */
    approve(requestId: string, decision: ApprovalDecision): Promise<void>;
    /** Reports what the person did with a proposed edit (A8). */
    resolveReview(requestId: string, result: EditReviewResult): Promise<void>;
    /** Cancels one sub-agent (A11) without stopping the rest of the answer. */
    cancelRun(sessionId: string, runId: string): Promise<void>;
    /** MCP servers (A12). */
    listMcpServers(): Promise<readonly McpServerView[]>;
    /** Adds (no `id`) or edits a server and connects to it to list its tools; a new or changed command asks the person first. */
    saveMcpServer(input: McpServerInput, id?: string): Promise<McpServerView>;
    removeMcpServer(id: string): Promise<void>;
    /** Reconnects and lists the server's tools again. */
    refreshMcpServer(id: string): Promise<McpServerView>;
    /** #710: turns one tool (or every tool, with null) of a server on or off for agents. */
    setMcpToolEnabled(id: string, tool: string | null, enabled: boolean): Promise<McpServerView>;
    /** #710: connects afresh, lists the tools and says how long it took, or why it failed. */
    testMcpServer(id: string): Promise<McpTestResult>;
    /** #710: the server's recent stderr and connection notes. */
    mcpServerLog(id: string): Promise<McpServerLog>;
    /** #709: what a pasted mcpServers / mcp.json configuration would add. */
    previewMcpImport(json: string): Promise<McpImportPreview>;
    /** #709: adds the chosen servers of a pasted configuration; local commands are confirmed natively first, in one dialog. */
    importMcpServers(json: string, keys: readonly string[]): Promise<McpImportOutcome>;
    /** #824: the person's MCP servers as a coding agent (ACP ref) gets them, and which are on for it. */
    agentMcpServers(agentRef: string): Promise<AgentMcpView>;
    /** #824: turns one server on or off for a coding agent; applies when a chat of that agent next starts or reopens. */
    setAgentMcpServer(agentRef: string, serverId: string, enabled: boolean): Promise<AgentMcpView>;
    /** This month's tokens and costs, the price table and the budget (A13). */
    usage(): Promise<UsageSummary>;
    savePrices(prices: readonly ModelPrice[]): Promise<UsageSummary>;
    saveBudget(budget: BudgetSettings): Promise<UsageSummary>;
}
