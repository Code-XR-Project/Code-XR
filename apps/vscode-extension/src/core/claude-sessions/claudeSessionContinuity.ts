/**
 * #431: one Claude Code session everywhere. The pure rules both hosts (the
 * Code-XR IDE and the VS Code extension) share to hand a chat between
 * Code-XR, claude.ai (web and mobile) and the Claude CLI or Desktop:
 *
 * - Remote Control: the Claude Code ACP adapter (`claude-agent-acp` 0.110 and
 *   later) serves `/remote-control [name]` and `/remote-control off` itself,
 *   through the Agent SDK, and answers with the session's claude.ai URL. A
 *   host sends the command as a prompt and reads the answer with
 *   `parseRemoteControlReply`. Messages typed on claude.ai come back to the
 *   host as `user_message_chunk` updates.
 * - Teleport: `claude --teleport <cloud session id>` copies a claude.ai/code
 *   session (its transcript and branch) into the folder, where it becomes an
 *   ordinary local session that the host imports.
 * - Resume: `claude --resume <local session id> [--remote-control]` continues a
 *   local session in a terminal, optionally reachable from claude.ai.
 *
 * Nothing here touches the network, a process or the file system: the hosts
 * run the commands, with the person's consent.
 */

/** The adapter command name, as `available_commands_update` lists it. */
export const REMOTE_CONTROL_COMMAND = 'remote-control';

/** The prompt that turns Remote Control on (`on`) or off. */
export function remoteControlPrompt(on: boolean): string {
    return on ? `/${REMOTE_CONTROL_COMMAND}` : `/${REMOTE_CONTROL_COMMAND} off`;
}

/** Whether a session's advertised slash commands include Remote Control. */
export function offersRemoteControl(commands: readonly { readonly name: string }[]): boolean {
    return commands.some((command) => command.name === REMOTE_CONTROL_COMMAND);
}

/** Whether a prompt is the Remote Control command (on or off). */
export function isRemoteControlPrompt(text: string): boolean {
    return /^\/remote-control(?:\s|$)/.test(text.trim());
}

export type RemoteControlReply =
    | { readonly state: 'on'; readonly url: string | null }
    | { readonly state: 'off' }
    | { readonly state: 'failed'; readonly reason: string };

const CLAUDE_URL = /https:\/\/claude\.ai\/[^\s)>\]"'`]+/;

/**
 * Reads the adapter's answer to `/remote-control`, or the notice it sends when
 * Claude Code starts Remote Control with the session (`remoteControlAtStartup`).
 * Null for any other text.
 */
export function parseRemoteControlReply(text: string): RemoteControlReply | null {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (/^Remote Control is off\b/i.test(flat)) {
        return { state: 'off' };
    }
    const failed = /^Could not (?:start|stop) Remote Control:? ?(.*)$/i.exec(flat);
    if (failed) {
        return { state: 'failed', reason: failed[1]?.trim() || 'Claude Code refused it.' };
    }
    if (/^Remote Control (?:is active|connected)\b/i.test(flat)) {
        const url = CLAUDE_URL.exec(flat);
        return { state: 'on', url: url ? url[0].replace(/[.,;:]+$/, '') : null };
    }
    return null;
}

const CLOUD_SESSION_ID = /^session_[A-Za-z0-9]{6,120}$/;

/**
 * The claude.ai/code session id in what the person pasted: the id itself
 * (`session_...`) or a link that contains it. Null when there is none, so a
 * host never passes free text to the CLI.
 */
export function parseCloudSessionRef(input: string): string | null {
    const text = input.trim();
    if (CLOUD_SESSION_ID.test(text)) {
        return text;
    }
    const match = /(?:^|[/=?&#])(session_[A-Za-z0-9]{6,120})(?=$|[/?&#])/.exec(text);
    if (match && /^https:\/\/(?:[a-z0-9-]+\.)?claude\.ai\//i.test(text)) {
        return match[1];
    }
    return null;
}

const LOCAL_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `id` is a local Claude Code session id (the name of its transcript). */
export function isLocalSessionId(id: string): boolean {
    return LOCAL_SESSION_ID.test(id);
}

/** The Claude CLI arguments that bring a claude.ai/code session into the current folder. */
export function teleportArgs(cloudSessionId: string): string[] {
    if (!CLOUD_SESSION_ID.test(cloudSessionId)) {
        throw new Error('That is not a Claude Code on the web session id.');
    }
    return ['--teleport', cloudSessionId];
}

/** The Claude CLI arguments that continue a local session, reachable from claude.ai when `remoteControl`. */
export function resumeArgs(localSessionId: string, options: { readonly remoteControl?: boolean } = {}): string[] {
    if (!isLocalSessionId(localSessionId)) {
        throw new Error('That is not a Claude Code session id.');
    }
    return ['--resume', localSessionId, ...(options.remoteControl ? ['--remote-control'] : [])];
}

/** One command line to show or type (the ids are validated, so nothing needs quoting). */
export function commandLine(args: readonly string[], bin = 'claude'): string {
    return [bin, ...args].join(' ');
}

/** What every host says before it shares a chat: the only network-facing step of a chat. */
export const REMOTE_CONTROL_CONSENT =
    'Remote Control makes this Claude Code session reachable from claude.ai/code and the Claude mobile app, signed in with the same Claude account. '
    + 'The code keeps running on this computer; messages and tool results travel through Anthropic\'s servers. It needs a claude.ai sign-in (Pro, Max, Team or Enterprise), not an API key. '
    + 'Turn it off at any time.';

/** What a host says when it brings a claude.ai session in. */
export const TELEPORT_HINT =
    'Claude Code copies the claude.ai/code session into this folder (its conversation and its branch). It needs the same repository, a clean git tree and the branch pushed. '
    + 'When it is done, quit Claude Code in the terminal; the chat is then in this folder\'s Claude Code history.';

// ---- #456: automatic continuity (Remote Control at startup) -----------------

/** How a host treats Remote Control for its Claude Code chats: ask once, always on, or never. */
export const AUTO_REMOTE_CONTROL_MODES = ['ask', 'always', 'never'] as const;
export type AutoRemoteControlMode = (typeof AUTO_REMOTE_CONTROL_MODES)[number];

export function isAutoRemoteControlMode(value: unknown): value is AutoRemoteControlMode {
    return typeof value === 'string' && (AUTO_REMOTE_CONTROL_MODES as readonly string[]).includes(value);
}

/** Claude Code's own setting: start Remote Control with every session. */
export const REMOTE_CONTROL_AT_STARTUP = 'remoteControlAtStartup';

/**
 * The ACP `_meta` that makes Claude Code's adapter start Remote Control with
 * this session only (`session/new` and `session/load`), as the setting would
 * for all of them. The adapter then sends a `Remote Control connected` notice
 * with the claude.ai link. Null when Remote Control is not wanted.
 */
export function remoteControlSessionMeta(on: boolean): { claudeCode: { options: { settings: Record<string, boolean> } } } | null {
    return on ? { claudeCode: { options: { settings: { [REMOTE_CONTROL_AT_STARTUP]: true } } } } : null;
}

/** The one-time question a host asks before it shares chats automatically. */
export const AUTO_REMOTE_CONTROL_QUESTION = 'Continue your Claude Code chats on claude.ai automatically?';

export const AUTO_REMOTE_CONTROL_CONSENT =
    'Every Claude Code chat will start with Remote Control, so you can open it from claude.ai/code or the Claude mobile app, signed in with the same Claude account, without pressing anything. '
    + 'The code keeps running on this computer; messages and tool results travel through Anthropic\'s servers. It needs a claude.ai sign-in (Pro, Max, Team or Enterprise), not an API key. '
    + 'You can change it at any time in the settings, and stop sharing any single chat.';

/**
 * #456: Claude Code's `settings.json` with `remoteControlAtStartup` set (`on`)
 * or removed, every other key kept. `text` is the file's content, or null when
 * it does not exist. Throws on a file that is not a JSON object, so a host
 * never overwrites settings it could not read.
 */
export function withRemoteControlAtStartup(text: string | null, on: boolean): string {
    let settings: Record<string, unknown> = {};
    if (text !== null && text.trim() !== '') {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw new Error('Claude Code\'s settings.json is not valid JSON; fix it first.');
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Claude Code\'s settings.json is not a JSON object; fix it first.');
        }
        settings = { ...(parsed as Record<string, unknown>) };
    }
    if (on) {
        settings[REMOTE_CONTROL_AT_STARTUP] = true;
    } else {
        delete settings[REMOTE_CONTROL_AT_STARTUP];
    }
    return `${JSON.stringify(settings, null, 2)}\n`;
}

/** Whether Claude Code's `settings.json` text turns Remote Control on for every session. */
export function remoteControlAtStartupIn(text: string | null): boolean {
    if (!text) {
        return false;
    }
    try {
        const parsed: unknown = JSON.parse(text);
        return !!parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>)[REMOTE_CONTROL_AT_STARTUP] === true;
    } catch {
        return false;
    }
}

// ---- #987: Remote Control that is already being changed ---------------------

/**
 * Whether Claude Code's adapter refused `/remote-control` because another
 * Remote Control change is still running, as when it connects Remote Control
 * by itself right after the session opens (`remoteControlAtStartup`). It is
 * not a failure: the change in flight ends with its own notice.
 */
export function isRemoteControlInFlight(message: string): boolean {
    return /Remote Control is already being changed|Another command is still running/i.test(message);
}

/**
 * Whether a Remote Control failure means Claude Code is not signed in with a
 * claude.ai account (Remote Control does not work with an API key), so a host
 * can say that instead of the raw error.
 */
export function needsClaudeAiSignIn(reason: string): boolean {
    return /api[ _-]?key|claude\.ai (?:account|sign|log)|not (?:signed|logged) in|log ?in|sign ?in|subscription|oauth|unauthori[sz]ed|authenticat/i.test(reason);
}

/** What a host asks the first time a chat is opened on claude.ai (#986): this chat, every chat, or cancel. */
export const OPEN_ON_CLAUDE_AI_QUESTION = 'Continue this chat on claude.ai?';

export const OPEN_ON_CLAUDE_AI_DETAIL =
    'The chat opens on claude.ai/code and in the Claude mobile app, signed in with the same Claude account. '
    + 'The code keeps running on this computer; messages and tool results travel through Anthropic\'s servers. It needs a claude.ai sign-in (Pro, Max, Team or Enterprise), not an API key.\n\n'
    + '"Every chat" shares your next Claude Code chats as they start, so they are on claude.ai without asking again. Change it in the settings.';
