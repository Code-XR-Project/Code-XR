/**
 * "Open in" (Adrián, 12 December 2026): the official apps of a chat's agent
 * that can show the chat, shared by the IDE's chat header and the VS Code
 * extension's Agent chats. Builds on the continue commands of chat sync
 * (#953, `chatSync.ts`).
 */
import { continueCommand, isToolSessionId, type ChatSyncToolId, type ContinueCommand } from './chatSync';

/**
 * Where a chat can be opened outside Code-XR (Adrián, 12 December 2026: an
 * "Open in" entry on each chat). Each target is one official app of the
 * chat's agent that CAN open an existing chat (#984: apps that cannot, such
 * as Claude Desktop, Codex for VS Code and Antigravity, are not listed at
 * all; docs/agents/chat-sync.md says why):
 *
 * - `terminal`: the tool's own CLI resumes the session (`continueCommand`).
 * - `link`: an official deep link opens the session by id in that app.
 * - `share`: Claude Code's Remote Control puts the session on claude.ai and
 *   the Claude mobile app.
 * - `unavailable`: the app exists but cannot open this session; `why` says
 *   why, so the person is told instead of being shown nothing.
 *
 * Links were read in the vendors' documentation on 12 December 2026:
 * `vscode://anthropic.claude-code/open?session=<id>` (code.claude.com/docs/en/vs-code),
 * `codex://threads/<id>` (Codex app "Deep links"), and Claude Desktop's
 * `claude://code/new`, which only starts a new session.
 */
export type OpenTargetKind = 'terminal' | 'link' | 'share' | 'unavailable';

export const OPEN_TARGET_IDS = ['claude-cli', 'claude-vscode', 'claude-web', 'codex-cli', 'codex-app', 'gemini-cli'] as const;
export type OpenTargetId = (typeof OPEN_TARGET_IDS)[number];

export interface OpenTarget {
    readonly id: OpenTargetId;
    readonly tool: ChatSyncToolId;
    readonly kind: OpenTargetKind;
    /** The app's name, as its vendor writes it. */
    readonly label: string;
    /** For `link`: the deep link; null for other kinds. */
    readonly link: string | null;
    /** For `terminal`: the command; null for other kinds. */
    readonly command: ContinueCommand | null;
    /** What happens, or why it cannot, in one sentence. */
    readonly why: string;
}

interface OpenTargetSpec {
    readonly id: OpenTargetId;
    readonly tool: ChatSyncToolId;
    readonly kind: OpenTargetKind;
    readonly label: string;
    readonly why: string;
    readonly link?: (sessionId: string, options: OpenTargetOptions) => string;
}

export interface OpenTargetOptions {
    /** The URI scheme of the VS Code that opens a `vscode://` link (`vscode`, `vscode-insiders`, `cursor`...). Default `vscode`. */
    readonly uriScheme?: string;
}

const OPEN_TARGETS: readonly OpenTargetSpec[] = [
    { id: 'claude-cli', tool: 'claude', kind: 'terminal', label: 'Claude Code (terminal)', why: 'Resumes the chat with claude --resume in a terminal.' },
    {
        id: 'claude-vscode', tool: 'claude', kind: 'link', label: 'Claude Code for VS Code',
        why: 'Opens the chat in the Claude Code extension of VS Code. VS Code must have this folder open; otherwise it starts a new chat.',
        link: (id, options) => `${vscodeScheme(options.uriScheme)}://anthropic.claude-code/open?session=${encodeURIComponent(id)}`,
    },
    { id: 'claude-web', tool: 'claude', kind: 'share', label: 'claude.ai and the Claude app', why: 'Shares the chat with Remote Control, so it continues on claude.ai/code and in the Claude mobile app.' },
    { id: 'codex-cli', tool: 'codex', kind: 'terminal', label: 'Codex CLI (terminal)', why: 'Resumes the chat with codex resume in a terminal.' },
    {
        id: 'codex-app', tool: 'codex', kind: 'link', label: 'Codex app',
        why: 'Opens the chat in the Codex desktop app (codex://threads), which reads the same ~/.codex sessions.',
        link: (id) => `codex://threads/${encodeURIComponent(id)}`,
    },
    { id: 'gemini-cli', tool: 'gemini', kind: 'terminal', label: 'Gemini CLI (terminal)', why: 'Resumes the chat with gemini --resume in a terminal.' },
];

function vscodeScheme(scheme: string | undefined): string {
    return scheme && /^[a-z][a-z0-9+.-]{0,30}$/.test(scheme) ? scheme : 'vscode';
}

export function isOpenTargetId(id: unknown): id is OpenTargetId {
    return typeof id === 'string' && (OPEN_TARGET_IDS as readonly string[]).includes(id);
}

/** The official apps of `tool`, in menu order, for the session `sessionId` (unsafe ids leave only the unavailable ones). */
export function openTargets(tool: ChatSyncToolId, sessionId: string, options: OpenTargetOptions = {}): OpenTarget[] {
    const safe = isToolSessionId(sessionId);
    return OPEN_TARGETS.filter((spec) => spec.tool === tool).map((spec) => {
        const command = spec.kind === 'terminal' && safe ? continueCommand(tool, sessionId) : null;
        const link = spec.link && safe ? spec.link(sessionId, options) : null;
        const usable = spec.kind === 'unavailable' || (spec.kind === 'share' ? safe : command !== null || link !== null);
        return {
            id: spec.id,
            tool,
            kind: usable ? spec.kind : 'unavailable',
            label: spec.label,
            link,
            command,
            why: usable ? spec.why : 'This chat has no session id the app could open yet: send a first message.',
        };
    });
}

/** One target of `tool` (null when `id` is not one of its apps). */
export function openTarget(tool: ChatSyncToolId, id: OpenTargetId, sessionId: string, options: OpenTargetOptions = {}): OpenTarget | null {
    return openTargets(tool, sessionId, options).find((target) => target.id === id) ?? null;
}

// ---- #984: only what works on this computer ---------------------------------

/** The apps whose `link` target needs something installed: Claude Code for VS Code, the Codex app. */
export type LinkAppId = 'claude-vscode' | 'codex-app';

/**
 * What a host found on this computer. A field left out means "not checked",
 * and the target stays listed; `false` means it cannot work here, and the
 * target is left out instead of explaining why.
 */
export interface OpenTargetEnvironment {
    /** Whether the tool's CLI runs here (the agent's own, or on PATH). */
    readonly cli?: Partial<Record<ChatSyncToolId, boolean>>;
    /** Whether the app a link opens is installed. */
    readonly apps?: Partial<Record<LinkAppId, boolean>>;
    /**
     * claude.ai through Remote Control: `ready`; `sign-in` when Claude Code
     * is not signed in with a claude.ai account (an API key cannot use Remote
     * Control); `off` when the person turned it off or the agent does not
     * offer it.
     */
    readonly claudeAi?: 'ready' | 'sign-in' | 'off';
}

/** The one line a host shows instead of claude.ai when Remote Control needs a claude.ai sign-in. */
export const CLAUDE_AI_SIGN_IN = 'claude.ai needs Claude Code signed in with a claude.ai account (Pro, Max, Team or Enterprise), not an API key.';

/**
 * The targets a person can actually use here, in menu order: terminals whose
 * CLI is missing, links whose app is missing, and claude.ai when Remote
 * Control is off are left out. claude.ai that only needs a claude.ai sign-in
 * stays, as `unavailable` with that one actionable line.
 */
export function usableOpenTargets(targets: readonly OpenTarget[], environment: OpenTargetEnvironment): OpenTarget[] {
    const usable: OpenTarget[] = [];
    for (const target of targets) {
        if (target.kind === 'terminal' && environment.cli?.[target.tool] === false) {
            continue;
        }
        if (target.kind === 'link' && environment.apps?.[target.id as LinkAppId] === false) {
            continue;
        }
        if (target.id === 'claude-web') {
            if (environment.claudeAi === 'off') {
                continue;
            }
            if (environment.claudeAi === 'sign-in') {
                usable.push({ ...target, kind: 'unavailable', why: CLAUDE_AI_SIGN_IN });
                continue;
            }
        }
        usable.push(target);
    }
    return usable;
}

/**
 * Where Claude Code for VS Code is installed: VS Code (and its forks) keep
 * extensions under `~/.vscode/extensions` (`.vscode-insiders`, `.cursor`...)
 * on every OS, one folder per version (`anthropic.claude-code-2.1.0`).
 */
export const VSCODE_EXTENSION_FOLDERS = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.vscodium'] as const;

/** Whether a folder name under `<editor>/extensions` is the Claude Code extension. */
export function isClaudeCodeExtensionFolder(name: string): boolean {
    return /^anthropic\.claude-code-\d/i.test(name);
}

/** Where the Codex desktop app lives on macOS; on Windows a host checks the `codex:` link handler instead. */
export function codexAppPaths(home: string): string[] {
    return ['/Applications/Codex.app', `${home.replace(/[\\/]+$/, '')}/Applications/Codex.app`];
}
