/**
 * Deleting the Claude Code chats of an analysed folder (#1139): the
 * transcripts Claude Code keeps in `<config dir>/projects/<encoded cwd>/<id>.jsonl`
 * and each one's side folder `<id>/` (its sub-agents' transcripts and tool
 * results). Used by the Agent Flow session picker (one chat) and by the Agent
 * Kit's `/code-xr clean-chats` (all of them).
 *
 * Safe by construction:
 * - only transcripts the listing finds for this root, with a recorded cwd
 *   inside it (the encoded folder name alone is lossy);
 * - never a running session (Claude Code's process registry, else a
 *   transcript written in the last minutes), never `exceptSessionId`;
 * - never anything outside `<config dir>/projects`: real paths are resolved,
 *   and a symbolic link (file, side folder or project folder) is refused,
 *   not followed.
 *
 * Plain Node (fs, path): shared by the extension, the IDE and the Agent Kit.
 */
import * as fs from 'fs';
import * as path from 'path';
import { isSameOrInside } from '../common/containment';
import { type AgentTraceSource, claudeCodeTranscriptFiles, claudeCodeTranscriptLive, type DiscoveryOptions } from './agentTraceSources';
import { claudeConfigDir, isChatOfRoot } from './sessionStores';

export interface DeleteClaudeCodeChatsOptions {
    /** The analysed folder: chats whose working directory is it or a folder inside it. */
    root: string;
    /**
     * Which chats: Claude Code session ids (a `claude-code:` prefix, as the
     * session picker names them, is accepted), or 'all'. Default 'all'.
     */
    sessionIds?: readonly string[] | 'all';
    /** A session never deleted (the chat that asked for the clean-up). */
    exceptSessionId?: string | null;
    /** Claude Code's config folder; default `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
    claudeDir?: string;
    /** Home folder used for the default config folder (tests). */
    home?: string;
    /** Only say what would be deleted: `deleted` lists the chats, nothing is removed. */
    dryRun?: boolean;
}

export type ClaudeCodeChatSkipReason = 'live' | 'excepted' | 'not-found' | 'unsafe' | 'failed';

export interface DeletedClaudeCodeChat {
    sessionId: string;
    /** The transcript removed. */
    file: string;
    /** The side folder removed with it (sub-agents, tool results), when there was one. */
    folder: string | null;
}

export interface DeleteClaudeCodeChatsResult {
    deleted: DeletedClaudeCodeChat[];
    skipped: Array<{ sessionId: string; reason: ClaudeCodeChatSkipReason; detail?: string }>;
}

/** No limit on how many transcripts a clean-up considers. */
const ALL = Number.MAX_SAFE_INTEGER;
const SESSION_ID = /^[A-Za-z0-9][\w-]*$/;

function normalizeId(id: string): string {
    return id.startsWith('claude-code:') ? id.slice('claude-code:'.length) : id;
}

/** The entry's real path when it is a plain file / folder (not a link) inside `projects`; null otherwise. */
function safeEntry(entry: string, projects: string, kind: 'file' | 'dir'): string | null {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(entry); } catch { return null; }
    if (stat.isSymbolicLink() || (kind === 'file' ? !stat.isFile() : !stat.isDirectory())) { return null; }
    let real: string;
    try { real = fs.realpathSync(entry); } catch { return null; }
    return real !== projects && isSameOrInside(projects, real) ? real : null;
}

type Skip = DeleteClaudeCodeChatsResult['skipped'][number];

/** `<config dir>/projects` as a real path, or null when it is missing or a link. */
function realProjectsDir(configDir: string): string | null {
    const dir = path.join(configDir, 'projects');
    try {
        const stat = fs.lstatSync(dir);
        return stat.isSymbolicLink() || !stat.isDirectory() ? null : fs.realpathSync(dir);
    } catch {
        return null;
    }
}

function requestedIds(sessionIds: DeleteClaudeCodeChatsOptions['sessionIds'], all: () => string[]): string[] {
    return sessionIds === undefined || sessionIds === 'all' ? all() : [...new Set(sessionIds.map(normalizeId))];
}

/** A chat's side folder: its real path, null when there is none, false when it is a link or not a folder. */
function sideFolderOf(entry: string, projects: string): string | null | false {
    if (!fs.existsSync(entry) && !isLink(entry)) { return null; }
    return safeEntry(entry, projects, 'dir') ?? false;
}

/** Deletes one chat that passed the listing checks, after the path checks; returns what it removed or why not. */
function deleteOne(sessionId: string, transcriptFile: string, projects: string, dryRun: boolean): DeletedClaudeCodeChat | Skip {
    const file = safeEntry(transcriptFile, projects, 'file');
    const projectDir = safeEntry(path.dirname(transcriptFile), projects, 'dir');
    if (!file || !projectDir || path.dirname(file) !== projectDir) { return { sessionId, reason: 'unsafe' }; }
    const folder = sideFolderOf(path.join(projectDir, sessionId), projects);
    if (folder === false) { return { sessionId, reason: 'unsafe', detail: 'its side folder is a link or not a folder' }; }
    if (dryRun) { return { sessionId, file, folder }; }
    try {
        // The side folder first: a transcript without its folder is still a whole chat if this stops half way.
        // rmSync removes links inside it as links, it never follows them.
        if (folder) { fs.rmSync(folder, { recursive: true, force: true }); }
        fs.unlinkSync(file);
        return { sessionId, file, folder };
    } catch (error) {
        return { sessionId, reason: 'failed', detail: (error as Error)?.message ?? String(error) };
    }
}

/** Deletes Claude Code chats of a folder; returns what was deleted and what was left, and why. */
export function deleteClaudeCodeChats(options: DeleteClaudeCodeChatsOptions): DeleteClaudeCodeChatsResult {
    const result: DeleteClaudeCodeChatsResult = { deleted: [], skipped: [] };
    const configDir = options.claudeDir ?? claudeConfigDir({ home: options.home });
    const projects = realProjectsDir(configDir);
    if (!projects) {
        result.skipped.push(...requestedIds(options.sessionIds, () => []).map((sessionId) => ({ sessionId, reason: 'not-found' as const })));
        return result;
    }
    const discoveryOptions = { claudeConfigDir: configDir, limit: ALL };
    const transcripts = claudeCodeTranscriptFiles(options.root, discoveryOptions)
        // Only a transcript that says where it ran: the folder name alone is lossy.
        .filter((transcript) => transcript.cwd !== null && isChatOfRoot(options.root, transcript.cwd) && SESSION_ID.test(transcript.sessionId));
    const byId = new Map(transcripts.map((transcript) => [transcript.sessionId, transcript.file]));
    const except = options.exceptSessionId ? normalizeId(options.exceptSessionId) : null;
    for (const sessionId of requestedIds(options.sessionIds, () => [...byId.keys()])) {
        const file = byId.get(sessionId);
        const outcome: DeletedClaudeCodeChat | Skip = !file ? { sessionId, reason: 'not-found' }
            : sessionId === except ? { sessionId, reason: 'excepted' }
                // Read fresh: a chat started a moment ago must not be deleted on a cached answer.
                : claudeCodeTranscriptLive(file, discoveryOptions, true) ? { sessionId, reason: 'live' }
                    : deleteOne(sessionId, file, projects, options.dryRun === true);
        if ('reason' in outcome) { result.skipped.push(outcome); } else { result.deleted.push(outcome); }
    }
    return result;
}

function isLink(entry: string): boolean {
    try { return fs.lstatSync(entry).isSymbolicLink(); } catch { return false; }
}

const RUNNING_MESSAGE = 'This chat is still running: end it in Claude Code (/exit) before deleting it.';

function skipMessage(skip: Skip | undefined): string {
    switch (skip?.reason) {
        case 'live': return RUNNING_MESSAGE;
        case 'unsafe': return 'This chat was not deleted: its files are not plain files inside Claude Code\'s projects folder.';
        case 'not-found': return 'That agent session is no longer available. Refresh the list.';
        default: return `This chat could not be deleted${skip?.detail ? `: ${skip.detail}` : '.'}`;
    }
}

/**
 * The session picker's Delete (#1139): deletes the Claude Code chat behind a
 * listed source, or throws an Error the scene can show.
 */
export function deleteClaudeCodeChatOrExplain(root: string, source: AgentTraceSource | undefined, discovery: DiscoveryOptions = {}): DeletedClaudeCodeChat {
    if (!source) { throw new Error(skipMessage({ sessionId: '', reason: 'not-found' })); }
    if (source.kind !== 'claude-code') { throw new Error('Only Claude Code chats can be deleted from here.'); }
    if (source.isLive()) { throw new Error(RUNNING_MESSAGE); }
    const result = deleteClaudeCodeChats({ root, sessionIds: [source.id], claudeDir: discovery.claudeConfigDir, home: discovery.home });
    const [deleted] = result.deleted;
    if (!deleted) { throw new Error(skipMessage(result.skipped[0])); }
    return deleted;
}

export const chatsOf = (count: number): string => `${count} Claude Code chat${count === 1 ? '' : 's'}`;

/** What was kept, in one clause; empty when nothing was. */
export function keptClause(result: DeleteClaudeCodeChatsResult): string {
    const live = result.skipped.filter((skip) => skip.reason === 'live').length;
    const parts = [
        ...(result.skipped.some((skip) => skip.reason === 'excepted') ? ['this chat'] : []),
        ...(live ? [`${live} live one${live === 1 ? '' : 's'}`] : []),
    ];
    return parts.length ? ` Kept: ${parts.join(' and ')}.` : '';
}

/** The chats that could not be deleted (not live, not this one), with why. */
export function failures(result: DeleteClaudeCodeChatsResult): DeleteClaudeCodeChatsResult['skipped'] {
    return result.skipped.filter((skip) => skip.reason === 'failed' || skip.reason === 'unsafe');
}

/** The chats that could not be deleted, in one clause; empty when none. */
export function failedClause(result: DeleteClaudeCodeChatsResult): string {
    const list = failures(result);
    return list.length ? ` ${list.length} could not be deleted: ${list.map((entry) => `${entry.sessionId} (${entry.detail ?? entry.reason})`).join(', ')}.` : '';
}
