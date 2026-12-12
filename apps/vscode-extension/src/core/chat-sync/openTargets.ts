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
 * chat's agent:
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

export const OPEN_TARGET_IDS = ['claude-cli', 'claude-vscode', 'claude-web', 'claude-desktop', 'codex-cli', 'codex-app', 'codex-vscode', 'gemini-cli', 'antigravity'] as const;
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
    { id: 'claude-desktop', tool: 'claude', kind: 'unavailable', label: 'Claude Desktop', why: 'Claude Desktop has no link that opens an existing Claude Code session (claude://code/new only starts a new one). Use claude.ai instead.' },
    { id: 'codex-cli', tool: 'codex', kind: 'terminal', label: 'Codex CLI (terminal)', why: 'Resumes the chat with codex resume in a terminal.' },
    {
        id: 'codex-app', tool: 'codex', kind: 'link', label: 'Codex app',
        why: 'Opens the chat in the Codex desktop app (codex://threads), which reads the same ~/.codex sessions.',
        link: (id) => `codex://threads/${encodeURIComponent(id)}`,
    },
    { id: 'codex-vscode', tool: 'codex', kind: 'unavailable', label: 'Codex for VS Code', why: 'The Codex extension for VS Code has no link that opens a chat. Open it from its own history, or use the Codex app.' },
    { id: 'gemini-cli', tool: 'gemini', kind: 'terminal', label: 'Gemini CLI (terminal)', why: 'Resumes the chat with gemini --resume in a terminal.' },
    { id: 'antigravity', tool: 'gemini', kind: 'unavailable', label: 'Antigravity', why: 'Antigravity keeps its chats apart from Gemini CLI and has no way to open one from outside the app.' },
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
