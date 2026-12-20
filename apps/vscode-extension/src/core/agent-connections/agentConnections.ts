/**
 * #1094 (epic #1093): one model of the agents a person connects to Code-XR,
 * grouped by the company behind them, with the state of each connection,
 * the next thing to do about it, a summary for a status bar and the
 * back-off used to reconnect an agent that stopped unexpectedly.
 *
 * Pure: no host, no Node, no `vscode`, no DOM. The IDE (Agents home, Chats
 * view, chat header, status bar) and the VS Code extension (AI agents
 * section) both build their rows from it, so both say the same thing about
 * Claude Code, Codex, Gemini CLI, local models and custom ACP agents.
 */

/** The companies (or kinds of source) behind the agents, in the order a list shows them. */
export const AGENT_COMPANY_IDS = ['anthropic', 'openai', 'google', 'local', 'custom', 'builtin'] as const;
export type AgentCompanyId = (typeof AGENT_COMPANY_IDS)[number];

export interface AgentCompany {
    readonly id: AgentCompanyId;
    /** The company's name, or what the group is ("Local models"). */
    readonly label: string;
    /** Two letters for a neutral monogram (no vendor logos are drawn). */
    readonly monogram: string;
}

export const AGENT_COMPANIES: Readonly<Record<AgentCompanyId, AgentCompany>> = {
    anthropic: { id: 'anthropic', label: 'Anthropic', monogram: 'An' },
    openai: { id: 'openai', label: 'OpenAI', monogram: 'Op' },
    google: { id: 'google', label: 'Google', monogram: 'Go' },
    local: { id: 'local', label: 'Local models', monogram: 'Lo' },
    custom: { id: 'custom', label: 'Your agents', monogram: 'Cu' },
    builtin: { id: 'builtin', label: 'Code-XR', monogram: 'XR' },
};

/** The agents Code-XR knows by name (the IDE's presets, the extension's chat-sync tools). */
const PRESET_COMPANY: Readonly<Record<string, AgentCompanyId>> = {
    claude: 'anthropic',
    codex: 'openai',
    gemini: 'google',
};

/** What a host knows about one agent: enough to place it and say how its connection is. */
export interface AgentConnectionFacts {
    /** `claude` / `codex` / `gemini` for the known agents. */
    readonly preset?: string | undefined;
    readonly kind?: 'acp' | 'builtin' | 'tool' | undefined;
    /** A local model (Ollama, LM Studio...). */
    readonly local?: boolean | undefined;
    /**
     * The host's availability word: `missing`, `available` (found, not
     * checked), `ready` (answered), `needs-login`, `error`; the IDE's
     * `AgentAvailability` values. `checking` while a probe runs.
     */
    readonly availability: 'missing' | 'available' | 'ready' | 'needs-login' | 'error' | 'checking';
    /** Why it is missing or failing, in a sentence. */
    readonly detail?: string | undefined;
    readonly version?: string | undefined;
    /** An API key the host keeps for it. */
    readonly keySaved?: boolean | undefined;
    /** Two-way chat sync with the agent's own tool: on, off, or not possible (undefined). */
    readonly syncOn?: boolean | undefined;
}

export type AgentConnectionState = 'not-installed' | 'not-checked' | 'checking' | 'connected' | 'needs-sign-in' | 'error';

/** The one thing a row offers first. */
export type AgentConnectionAction = 'install' | 'sign-in' | 'check' | 'new-chat' | 'fix';

/** The tone a host paints the state with (its own status tokens). */
export type AgentConnectionTone = 'ok' | 'warn' | 'crit' | 'idle' | 'busy';

export interface AgentConnectionView {
    readonly company: AgentCompanyId;
    readonly state: AgentConnectionState;
    readonly tone: AgentConnectionTone;
    /** Short, for a badge: "Connected", "Needs sign-in". */
    readonly label: string;
    /** One line under the name: version, sign-in, sync, or the failure. */
    readonly detail: string;
    readonly action: AgentConnectionAction;
    /** Whether a chat can be started now (a not-checked agent can: it is checked on start). */
    readonly canChat: boolean;
}

/** Which company an agent belongs to. */
export function agentCompany(facts: Pick<AgentConnectionFacts, 'preset' | 'kind' | 'local'>): AgentCompanyId {
    if (facts.local) {
        return 'local';
    }
    if (facts.kind === 'builtin') {
        return 'builtin';
    }
    const known = facts.preset ? PRESET_COMPANY[facts.preset] : undefined;
    return known ?? 'custom';
}

export function agentConnectionState(facts: AgentConnectionFacts): AgentConnectionState {
    switch (facts.availability) {
        case 'missing': return 'not-installed';
        case 'available': return 'not-checked';
        case 'checking': return 'checking';
        case 'ready': return 'connected';
        case 'needs-login': return 'needs-sign-in';
        default: return 'error';
    }
}

const LABELS: Readonly<Record<AgentConnectionState, string>> = {
    'not-installed': 'Not installed',
    'not-checked': 'Installed',
    checking: 'Checking',
    connected: 'Connected',
    'needs-sign-in': 'Needs sign-in',
    error: 'Not working',
};

const TONES: Readonly<Record<AgentConnectionState, AgentConnectionTone>> = {
    'not-installed': 'idle',
    'not-checked': 'idle',
    checking: 'busy',
    connected: 'ok',
    'needs-sign-in': 'warn',
    error: 'crit',
};

const ACTIONS: Readonly<Record<AgentConnectionState, AgentConnectionAction>> = {
    'not-installed': 'install',
    'not-checked': 'new-chat',
    checking: 'check',
    connected: 'new-chat',
    'needs-sign-in': 'sign-in',
    error: 'fix',
};

/** The words a host may replace (its own language); English by default. */
export type AgentConnectionText = Partial<Record<AgentConnectionState | 'version' | 'apiKey' | 'signedIn' | 'syncOn' | 'syncOff' | 'notChecked' | 'notInstalled' | 'checking', string>>;

const DEFAULT_TEXT: Required<AgentConnectionText> = {
    ...LABELS,
    version: 'v{version}',
    apiKey: 'API key saved',
    signedIn: 'Signed in',
    syncOn: 'Chats synced',
    syncOff: 'Chat sync off',
    notChecked: 'Not checked yet: it is checked when a chat starts',
    notInstalled: 'Install it to chat with it',
    checking: 'Starting it once to check the connection',
};

/** Everything a row shows about one agent. `text` translates the words. */
export function agentConnectionView(facts: AgentConnectionFacts, text: AgentConnectionText = {}): AgentConnectionView {
    const words = { ...DEFAULT_TEXT, ...text };
    const state = agentConnectionState(facts);
    const parts: string[] = [];
    if (facts.version) {
        parts.push(words.version.replace('{version}', facts.version));
    }
    const said = stateDetail(state, facts, words);
    if (said) {
        parts.push(said);
    }
    if (state !== 'not-installed' && facts.syncOn !== undefined) {
        parts.push(facts.syncOn ? words.syncOn : words.syncOff);
    }
    return {
        company: agentCompany(facts),
        state,
        tone: TONES[state],
        label: words[state],
        detail: parts.join(' · '),
        action: ACTIONS[state],
        canChat: state === 'connected' || state === 'not-checked',
    };
}

/** The part of the detail line that depends on the state. */
function stateDetail(state: AgentConnectionState, facts: AgentConnectionFacts, words: Required<AgentConnectionText>): string {
    if (state === 'connected') {
        return facts.keySaved ? words.apiKey : words.signedIn;
    }
    if (state === 'not-installed') {
        // A custom agent's detail names the command that was not found; the known agents just say to install them.
        return facts.detail && facts.kind !== 'tool' && !facts.preset ? oneLine(facts.detail) : words.notInstalled;
    }
    const fixed: Partial<Record<AgentConnectionState, string>> = { 'not-checked': words.notChecked, checking: words.checking };
    return fixed[state] ?? (facts.detail ? oneLine(facts.detail) : '');
}

function oneLine(text: string): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > 140 ? `${flat.slice(0, 139)}…` : flat;
}

/** Agents grouped by company, companies in `AGENT_COMPANY_IDS` order, agents in their given order; empty groups left out. */
export function groupByCompany<T>(agents: readonly T[], companyOf: (agent: T) => AgentCompanyId): { readonly company: AgentCompany; readonly agents: readonly T[] }[] {
    const groups = new Map<AgentCompanyId, T[]>();
    for (const agent of agents) {
        const id = companyOf(agent);
        const list = groups.get(id) ?? [];
        list.push(agent);
        groups.set(id, list);
    }
    return AGENT_COMPANY_IDS.filter((id) => groups.has(id)).map((id) => ({ company: AGENT_COMPANIES[id], agents: groups.get(id) ?? [] }));
}

export interface AgentConnectionSummary {
    readonly connected: number;
    readonly notChecked: number;
    readonly needsSignIn: number;
    readonly failing: number;
    readonly notInstalled: number;
    readonly checking: number;
    /** The worst tone of the agents a person set up (installed ones). */
    readonly tone: AgentConnectionTone;
}

/** Counts by state, for the status bar and the home's header. */
export function summarizeConnections(states: readonly AgentConnectionState[]): AgentConnectionSummary {
    const count = (state: AgentConnectionState): number => states.filter((s) => s === state).length;
    const summary = {
        connected: count('connected'),
        notChecked: count('not-checked'),
        needsSignIn: count('needs-sign-in'),
        failing: count('error'),
        notInstalled: count('not-installed'),
        checking: count('checking'),
    };
    const tone: AgentConnectionTone = summary.failing > 0 ? 'crit'
        : summary.needsSignIn > 0 ? 'warn'
            : summary.checking > 0 ? 'busy'
                : summary.connected > 0 ? 'ok'
                    : 'idle';
    return { ...summary, tone };
}

export type AgentSummaryText = Partial<Record<'none' | 'connected' | 'notChecked' | 'needsSignIn' | 'failing' | 'checking', string>>;

const DEFAULT_SUMMARY_TEXT: Required<AgentSummaryText> = {
    none: 'No agent set up',
    connected: '{n} connected',
    notChecked: '{n} not checked',
    needsSignIn: '{n} needs sign-in',
    failing: '{n} not working',
    checking: 'checking {n}',
};

/** "2 connected, 1 needs sign-in": the problems first, then the good news. */
export function summaryText(summary: AgentConnectionSummary, text: AgentSummaryText = {}): string {
    const words = { ...DEFAULT_SUMMARY_TEXT, ...text };
    const parts: string[] = [];
    const add = (n: number, key: Exclude<keyof AgentSummaryText, 'none'>): void => {
        if (n > 0) {
            parts.push(words[key].replace('{n}', String(n)));
        }
    };
    add(summary.failing, 'failing');
    add(summary.needsSignIn, 'needsSignIn');
    add(summary.checking, 'checking');
    add(summary.connected, 'connected');
    add(summary.notChecked, 'notChecked');
    return parts.length ? parts.join(', ') : words.none;
}

// ---- Reconnection ------------------------------------------------------------

/** How a host reconnects an agent that stopped while nobody asked it to. */
export const RECONNECT_POLICY = {
    /** Attempts before the chat says it is disconnected and waits for the person. */
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 8_000,
    /** An agent that ran this long counts as healthy again: the attempt count starts over. */
    healthyAfterMs: 60_000,
} as const;

/**
 * The wait before reconnection attempt `attempt` (1-based): 1 s, 2 s, 4 s...
 * capped; null once the attempts are used up.
 */
export function reconnectDelay(attempt: number, policy: { readonly maxAttempts: number; readonly baseDelayMs: number; readonly maxDelayMs: number } = RECONNECT_POLICY): number | null {
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > policy.maxAttempts) {
        return null;
    }
    return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
}

/**
 * Whether an agent's exit should be reconnected on its own: only an exit
 * nobody asked for (not a stop, a closed window or a deleted chat), with an
 * error, and only while a reconnection makes sense (the agent is still
 * installed and its folder trusted: the host checks those when it tries).
 */
export function shouldReconnect(exit: { readonly error: boolean; readonly requested: boolean }): boolean {
    return exit.error && !exit.requested;
}
