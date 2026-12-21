import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { encodeClaudeProjectDir } from './claudeCodeTranscript';
import { isWithinRoot, LIVE_WINDOW_MS } from './agentTraceSources';

/**
 * The Claude Code chats of a repository, and deleting them (#1139).
 *
 * Claude Code keeps each chat as `<config>/projects/<encoded cwd>/<session>.jsonl`,
 * with a `<session>/` folder beside it for the sub-agents' transcripts and
 * large tool results. A chat belongs to the repository when its working
 * directory is the root or a folder inside it (the same rule Agent Flow uses
 * to list them). Deleting never touches the chat that asks for it nor a live
 * one (written to in the last LIVE_WINDOW_MS), and nothing outside the
 * projects folder.
 */

export interface ClaudeCodeChat {
    readonly sessionId: string;
    readonly file: string;
    readonly updatedAt: number;
    readonly live: boolean;
}

export interface ClaudeCodeChatsOptions {
    /** The repository root. */
    readonly root: string;
    /** Claude Code's config folder; default CLAUDE_CONFIG_DIR, else ~/.claude. */
    readonly claudeDir?: string;
    /** For tests: the clock. */
    readonly now?: number;
}

export interface DeleteClaudeCodeChatsOptions extends ClaudeCodeChatsOptions {
    /** Which chats: their session ids, or every chat of the repository. */
    readonly sessionIds: readonly string[] | 'all';
    /** The chat running the deletion: always kept. */
    readonly exceptSessionId?: string | null;
    /** Only say what would be deleted. */
    readonly dryRun?: boolean;
}

export interface DeleteClaudeCodeChatsResult {
    /** Deleted (or, with dryRun, to delete) session ids. */
    readonly deleted: string[];
    /** Kept because they are live. */
    readonly keptLive: string[];
    /** The excepted chat, when it is one of the repository's. */
    readonly keptSelf: string | null;
    /** Could not be deleted, with why. */
    readonly failed: { sessionId: string; error: string }[];
}

const SESSION_ID = /^[A-Za-z0-9._-]+$/;

export function claudeConfigDir(claudeDir?: string): string {
    return claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
}

/** The first `cwd` a transcript records, from its first 64 KB; null when none. */
function recordedCwd(file: string): string | null {
    let text: string;
    try {
        const fd = fs.openSync(file, 'r');
        try {
            const buffer = Buffer.alloc(64 * 1024);
            const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
            text = buffer.subarray(0, read).toString('utf8');
        } finally {
            fs.closeSync(fd);
        }
    } catch {
        return null;
    }
    for (const line of text.split('\n')) {
        try {
            const entry: unknown = JSON.parse(line);
            const cwd = entry && typeof entry === 'object' ? (entry as { cwd?: unknown }).cwd : undefined;
            if (typeof cwd === 'string' && cwd) {
                return cwd;
            }
        } catch {
            // A partial last line, or not JSON.
        }
    }
    return null;
}

/** A `<session>.jsonl` file of a project folder as a chat of `root`, or null when it is not one. */
function chatOf(projectDir: string, ownFolder: boolean, name: string, root: string, now: number): ClaudeCodeChat | null {
    const sessionId = name.slice(0, -'.jsonl'.length);
    if (!name.endsWith('.jsonl') || !SESSION_ID.test(sessionId)) {
        return null;
    }
    const file = path.join(projectDir, name);
    const stat = (() => { try { return fs.statSync(file); } catch { return null; } })();
    if (!stat?.isFile()) {
        return null;
    }
    // The encoded name is lossy (`a-b` and `a/b` collide): the recorded cwd decides;
    // a transcript with none belongs only to the root's own folder.
    const cwd = recordedCwd(file);
    const ours = cwd ? isWithinRoot(root, cwd) : ownFolder;
    return ours ? { sessionId, file, updatedAt: stat.mtimeMs, live: now - stat.mtimeMs < LIVE_WINDOW_MS } : null;
}

const readDir = (dir: string): string[] => {
    try { return fs.readdirSync(dir); } catch { return []; }
};

/** Every Claude Code chat of the repository, newest first. */
export function listClaudeCodeChats(options: ClaudeCodeChatsOptions): ClaudeCodeChat[] {
    const projectsDir = path.join(claudeConfigDir(options.claudeDir), 'projects');
    const root = path.resolve(options.root);
    const encodedRoot = encodeClaudeProjectDir(root);
    const now = options.now ?? Date.now();
    const chats: ClaudeCodeChat[] = [];
    for (const dir of readDir(projectsDir).filter((name) => name === encodedRoot || name.startsWith(`${encodedRoot}-`))) {
        const projectDir = path.join(projectsDir, dir);
        for (const name of readDir(projectDir)) {
            const chat = chatOf(projectDir, dir === encodedRoot, name, root, now);
            if (chat) {
                chats.push(chat);
            }
        }
    }
    return chats.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Removes a chat's transcript and its `<session>/` folder; the error message, or null. */
function removeChat(chat: ClaudeCodeChat): string | null {
    try {
        fs.rmSync(chat.file, { force: true });
        fs.rmSync(chat.file.slice(0, -'.jsonl'.length), { recursive: true, force: true });
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

/** Deletes Claude Code chats of the repository: the transcript and its `<session>/` folder. */
export function deleteClaudeCodeChats(options: DeleteClaudeCodeChatsOptions): DeleteClaudeCodeChatsResult {
    const wanted = options.sessionIds === 'all' ? null : new Set(options.sessionIds);
    const result = { deleted: [] as string[], keptLive: [] as string[], keptSelf: null as string | null, failed: [] as { sessionId: string; error: string }[] };
    for (const chat of listClaudeCodeChats(options).filter((entry) => !wanted || wanted.has(entry.sessionId))) {
        if (options.exceptSessionId && chat.sessionId === options.exceptSessionId) {
            result.keptSelf = chat.sessionId;
        } else if (chat.live) {
            result.keptLive.push(chat.sessionId);
        } else {
            const error = options.dryRun ? null : removeChat(chat);
            if (error) {
                result.failed.push({ sessionId: chat.sessionId, error });
            } else {
                result.deleted.push(chat.sessionId);
            }
        }
    }
    return result;
}
