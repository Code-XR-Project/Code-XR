import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isSameOrInside } from '../common/containment';
import { replaceFile } from '../common/replaceFile';
import { KeyedSerialQueue } from '../common/serialTasks';

/**
 * Talking to the agent from the scene (#1159): the scene's microphone sends
 * what the person said to the AI chat they have open (a Claude Code session,
 * or a chat of the Code-XR IDE), never to a model of Code-XR's own.
 *
 * The scene and the chat run in different processes (the scene's server is
 * the VS Code extension, the IDE or the Agent Kit; the chat is Claude Code in
 * a terminal, in an editor or in the IDE), so they meet in a mailbox on this
 * computer, under `~/.codexr/agent-voice/` (or `$CODEXR_HOME/agent-voice/`):
 *
 *   listeners/<id>.json        a chat that can take a sentence: { id, kind, label, root, pid, updatedAt }
 *   inbox/<id>/<at>-<n>.json   a sentence for that chat: { id, text, lang, at }
 *   replies/<id>.json          its latest messages: { items: [{ id, listenerId, utteranceId, text, at, final }] }
 *                              (what it says while it works, final: false, and its answer, final: true; #1164)
 *
 * A listener writes its file again at least every LISTENER_REFRESH_MS while it
 * waits (agent detection is "a listener whose file is fresh"); a chat that
 * closed stops refreshing and drops out by itself, even when it crashed.
 * Nothing here reads files of the project or analysis data: only the text
 * the person said goes to the chat (#1120: the agent data tools stay paused).
 */

export type AgentVoiceKind = 'claude-code' | 'ide-chat';

export interface AgentVoiceListener {
    /** Unique and file-name safe: the chat's session id, or a generated one. */
    readonly id: string;
    readonly kind: AgentVoiceKind;
    /** What the scene shows: "Claude Code · my-repo". */
    readonly label: string;
    /** The folder the chat works in (its repository). */
    readonly root: string;
    readonly pid: number;
    readonly updatedAt: number;
    /** When this chat first announced itself; the list is ordered by it, so it never reshuffles on a heartbeat. */
    readonly since: number;
}

export interface AgentVoiceUtterance {
    readonly id: string;
    readonly text: string;
    readonly lang: string;
    readonly at: number;
}

export interface AgentVoiceReply {
    readonly id: string;
    readonly listenerId: string;
    readonly utteranceId: string | null;
    readonly text: string;
    readonly at: number;
    /** False for what the chat says while it is still working (between tool calls); true for its answer (#1164). */
    readonly final: boolean;
}

/** A listener refreshes its file this often while it waits. */
export const LISTENER_REFRESH_MS = 15_000;
/** Older than this, a listener's chat is taken as gone. */
export const LISTENER_FRESH_MS = 45_000;
/** What one sentence may carry. */
export const UTTERANCE_MAX_CHARS = 2_000;
/** What the scene is given of an answer (it shows and reads aloud only the prose, #1159). */
export const REPLY_MAX_CHARS = 6_000;
/** The messages of a chat kept for the scene to catch up on. */
export const REPLIES_KEPT = 30;
/** How long the messages of a chat that says nothing more are kept. */
const REPLIES_KEPT_MS = 24 * 60 * 60 * 1000;
/** A sentence nobody took within this time is dropped: said long ago, it would surprise. */
export const UTTERANCE_TTL_MS = 120_000;
const POLL_MS = 400;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export function agentVoiceHome(env: NodeJS.ProcessEnv = process.env): string {
    const base = env['CODEXR_HOME'] ? path.resolve(env['CODEXR_HOME']) : path.join(os.homedir(), '.codexr');
    return path.join(base, 'agent-voice');
}

export function isListenerId(value: unknown): value is string {
    return typeof value === 'string' && ID_PATTERN.test(value);
}

/** Single spaces, no control characters, at most `max` characters. */
export function cleanText(value: unknown, max: number): string {
    if (typeof value !== 'string') {
        return '';
    }
    return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function samePath(a: string, b: string): boolean {
    const left = path.resolve(a);
    const right = path.resolve(b);
    return process.platform === 'win32' || process.platform === 'darwin' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function inside(child: string, parent: string): boolean {
    return samePath(child, parent) || isSameOrInside(parent, child);
}

/** The top of the Git repository holding `folder` (`.git` is a folder, or a file in a worktree), or null. */
export function gitTopOf(folder: string, exists: (file: string) => boolean = fs.existsSync): string | null {
    for (let current = path.resolve(folder); ; current = path.dirname(current)) {
        if (exists(path.join(current, '.git'))) {
            return current;
        }
        if (path.dirname(current) === current) {
            return null;
        }
    }
}

/**
 * A chat in `listenerRoot` hears a scene of `sceneRoot` when both work in the same Git repository (a scene of a
 * sub-folder, a chat in a sub-folder). #1164: a chat in a folder that merely CONTAINS the project (Desktop\Desarrollo
 * around Desktop\Desarrollo\codexr-demo-lab) is another job and never hears it; without Git, only the same folder.
 */
export function rootsMatch(sceneRoot: string, listenerRoot: string, exists: (file: string) => boolean = fs.existsSync): boolean {
    if (samePath(sceneRoot, listenerRoot)) {
        return true;
    }
    if (!inside(sceneRoot, listenerRoot) && !inside(listenerRoot, sceneRoot)) {
        return false;
    }
    const top = gitTopOf(sceneRoot, exists);
    const other = gitTopOf(listenerRoot, exists);
    return top !== null && other !== null && samePath(top, other);
}

async function readJson(file: string): Promise<unknown> {
    try {
        return JSON.parse(await fs.promises.readFile(file, 'utf8')) as unknown;
    } catch {
        return null;
    }
}

/** Like cleanText, but keeps the line breaks (an answer's code blocks are found by them). */
export function cleanMultiline(value: unknown, max: number): string {
    if (typeof value !== 'string') {
        return '';
    }
    return value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function writeJson(file: string, value: unknown): Promise<void> {
    return replaceFile(file, JSON.stringify(value));
}

function isListenerRecord(value: Record<string, unknown>): value is Record<string, unknown> & { id: string; kind: AgentVoiceKind; root: string } {
    const kind = value['kind'];
    return isListenerId(value['id']) && (kind === 'claude-code' || kind === 'ide-chat') && typeof value['root'] === 'string' && value['root'] !== '';
}

function numberOr(value: unknown, fallback: number): number {
    return typeof value === 'number' ? value : fallback;
}

function parseListener(raw: unknown): AgentVoiceListener | null {
    if (!raw || typeof raw !== 'object' || !isListenerRecord(raw as Record<string, unknown>)) {
        return null;
    }
    const value = raw as Record<string, unknown> & { id: string; kind: AgentVoiceKind; root: string };
    return {
        id: value.id,
        kind: value.kind,
        label: cleanText(value['label'], 120) || (value.kind === 'ide-chat' ? 'Code-XR IDE chat' : 'Claude Code'),
        root: value.root,
        pid: numberOr(value['pid'], 0),
        updatedAt: numberOr(value['updatedAt'], 0),
        since: numberOr(value['since'], numberOr(value['updatedAt'], 0)),
    };
}

/** A sentence read from the inbox, or null when it is empty or older than its TTL. */
function parseUtterance(raw: unknown, now: number): AgentVoiceUtterance | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const value = raw as Record<string, unknown>;
    const text = cleanText(value['text'], UTTERANCE_MAX_CHARS);
    const at = numberOr(value['at'], 0);
    if (!text || now - at > UTTERANCE_TTL_MS) {
        return null;
    }
    return { id: typeof value['id'] === 'string' ? value['id'].slice(0, 64) : '', text, lang: value['lang'] === 'es' ? 'es' : 'en', at };
}

/** One message of a chat read from its replies file, or null when it is empty or malformed. */
function parseReply(raw: unknown, listenerId: string): AgentVoiceReply | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const value = raw as Record<string, unknown>;
    const text = cleanMultiline(value['text'], REPLY_MAX_CHARS);
    if (!text) {
        return null;
    }
    return {
        id: typeof value['id'] === 'string' ? value['id'] : '',
        listenerId,
        utteranceId: typeof value['utteranceId'] === 'string' ? value['utteranceId'] : null,
        text,
        at: numberOr(value['at'], 0),
        final: value['final'] !== false,
    };
}

export class AgentVoiceMailbox {
    // A plain field, not a parameter property: the IDE's tests load core with Node's type stripping.
    private readonly home: string;
    /** The answers of one chat share a file. */
    private readonly writing = new KeyedSerialQueue<string>();

    constructor(home: string = agentVoiceHome()) {
        this.home = home;
    }

    private listenerFile(id: string): string {
        return path.join(this.home, 'listeners', `${id}.json`);
    }

    private inboxDir(id: string): string {
        return path.join(this.home, 'inbox', id);
    }

    private replyFile(id: string): string {
        return path.join(this.home, 'replies', `${id}.json`);
    }

    /** Says (again) that this chat can take sentences now. */
    async announce(listener: Omit<AgentVoiceListener, 'updatedAt' | 'pid' | 'since'> & { readonly pid?: number }, now: number = Date.now()): Promise<AgentVoiceListener> {
        if (!isListenerId(listener.id)) {
            throw new Error(`Not a listener id: ${String(listener.id)}`);
        }
        const before = parseListener(await readJson(this.listenerFile(listener.id)));
        const since = before && now - before.updatedAt <= LISTENER_FRESH_MS ? before.since : now;
        const written: AgentVoiceListener = { id: listener.id, kind: listener.kind, label: cleanText(listener.label, 120), root: path.resolve(listener.root), pid: listener.pid ?? process.pid, updatedAt: now, since };
        await writeJson(this.listenerFile(listener.id), written);
        if (since === now) {
            await this.forgetOldReplies(now);
        }
        return written;
    }

    /** The chat closed: it is no longer offered, and what was waiting for it is dropped. */
    async withdraw(id: string): Promise<void> {
        if (!isListenerId(id)) {
            return;
        }
        await fs.promises.rm(this.listenerFile(id), { force: true });
        await fs.promises.rm(this.inboxDir(id), { recursive: true, force: true });
    }

    /** The process that says now that this chat listens, or null. */
    async listenerPid(id: string, now: number = Date.now()): Promise<number | null> {
        const listener = isListenerId(id) ? parseListener(await readJson(this.listenerFile(id))) : null;
        return listener && now - listener.updatedAt <= LISTENER_FRESH_MS ? listener.pid : null;
    }

    /** Like `withdraw`, unless another process listens for the same chat by now: then it is theirs. */
    async withdrawOwn(id: string): Promise<void> {
        const pid = await this.listenerPid(id);
        if (pid === null || pid === process.pid) {
            await this.withdraw(id);
        }
    }

    private ownerFile(sceneRoot: string): string {
        const key = path.resolve(sceneRoot);
        const hash = crypto.createHash('sha256').update(process.platform === 'win32' || process.platform === 'darwin' ? key.toLowerCase() : key).digest('hex').slice(0, 24);
        return path.join(this.home, 'owners', `${hash}.json`);
    }

    /** #1164: the chat that opened the scene of `sceneRoot` (`/code-xr`): the scene talks to it first and never leaves it on its own. */
    async setOwner(sceneRoot: string, listenerId: string, now: number = Date.now()): Promise<void> {
        if (!isListenerId(listenerId)) {
            return;
        }
        await writeJson(this.ownerFile(sceneRoot), { root: path.resolve(sceneRoot), id: listenerId, at: now });
    }

    /** The chat that last opened the scene of `sceneRoot`, or null. */
    async owner(sceneRoot: string): Promise<string | null> {
        const raw = await readJson(this.ownerFile(sceneRoot));
        const id = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['id'] : null;
        return isListenerId(id) ? id : null;
    }

    /** The window of `from` goes on as the chat `to` (`/clear`): the scenes that `from` opened talk to `to` (#1296). */
    async handOver(from: string, to: string, now: number = Date.now()): Promise<void> {
        const folder = path.join(this.home, 'owners');
        const names = await fs.promises.readdir(folder).catch(() => [] as string[]);
        for (const name of names.filter((entry) => entry.endsWith('.json'))) {
            const raw = await readJson(path.join(folder, name));
            const owned = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
            if (owned['id'] === from && isListenerId(to)) {
                await writeJson(path.join(folder, name), { ...owned, id: to, at: now });
            }
        }
    }

    /** The answers of chats that wrote none for a day: a scene reads only new ones. */
    private async forgetOldReplies(now: number): Promise<void> {
        const folder = path.join(this.home, 'replies');
        for (const name of await fs.promises.readdir(folder).catch(() => [] as string[])) {
            const file = path.join(folder, name);
            const written = await fs.promises.stat(file).then((stat) => stat.mtimeMs, () => now);
            if (now - written > REPLIES_KEPT_MS) {
                await fs.promises.rm(file, { force: true }).catch(() => undefined);
            }
        }
    }

    /** The chats a scene of `sceneRoot` can talk to, oldest first (a stable order: a heartbeat never reshuffles it). */
    async listeners(sceneRoot: string, now: number = Date.now()): Promise<AgentVoiceListener[]> {
        let names: string[];
        try {
            names = await fs.promises.readdir(path.join(this.home, 'listeners'));
        } catch {
            return [];
        }
        const found: AgentVoiceListener[] = [];
        for (const name of names.filter((entry) => entry.endsWith('.json'))) {
            const listener = parseListener(await readJson(path.join(this.home, 'listeners', name)));
            if (!listener) {
                continue;
            }
            if (now - listener.updatedAt > LISTENER_FRESH_MS) {
                // Its chat is gone: tidy up after it (a crash never withdraws).
                await this.withdraw(listener.id).catch(() => undefined);
                continue;
            }
            if (rootsMatch(sceneRoot, listener.root)) {
                found.push(listener);
            }
        }
        return found.sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
    }

    /** Leaves a sentence for one chat; null when that chat is not listening (for this scene). */
    async post(sceneRoot: string, listenerId: string | null, text: string, lang: string, now: number = Date.now()): Promise<{ readonly listener: AgentVoiceListener; readonly utterance: AgentVoiceUtterance } | null> {
        const listeners = await this.listeners(sceneRoot, now);
        // #1164: unnamed, a sentence goes only to the chat that opened the scene, or to the one chat there is; never a guess.
        const owner = listenerId ? null : await this.owner(sceneRoot);
        const listener = listenerId ? listeners.find((entry) => entry.id === listenerId) : listeners.find((entry) => entry.id === owner) ?? (listeners.length === 1 ? listeners[0] : undefined);
        const clean = cleanText(text, UTTERANCE_MAX_CHARS);
        if (!listener || !clean) {
            return null;
        }
        const utterance: AgentVoiceUtterance = { id: `${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`, text: clean, lang: lang === 'es' ? 'es' : 'en', at: now };
        await writeJson(path.join(this.inboxDir(listener.id), `${String(now).padStart(15, '0')}-${utterance.id}.json`), utterance);
        return { listener, utterance };
    }

    /** The oldest sentence waiting for this chat, taken out of the inbox; stale ones are dropped on the way. */
    async take(listenerId: string, now: number = Date.now()): Promise<AgentVoiceUtterance | null> {
        if (!isListenerId(listenerId)) {
            return null;
        }
        const dir = this.inboxDir(listenerId);
        let names: string[];
        try {
            names = (await fs.promises.readdir(dir)).filter((name) => name.endsWith('.json')).sort();
        } catch {
            return null;
        }
        for (const name of names) {
            const file = path.join(dir, name);
            const raw = await readJson(file);
            await fs.promises.rm(file, { force: true });
            const utterance = parseUtterance(raw, now);
            if (utterance) {
                return utterance;
            }
        }
        return null;
    }

    /**
     * What a chat calls while it is open: announces it, then waits up to
     * `timeoutMs` for a sentence, announcing it again on the way. Resolves
     * null when nothing came (call again) or when `signal` aborted.
     */
    async wait(listener: Omit<AgentVoiceListener, 'updatedAt' | 'pid' | 'since'>, timeoutMs: number, signal?: AbortSignal): Promise<AgentVoiceUtterance | null> {
        const end = Date.now() + Math.max(0, timeoutMs);
        let announcedAt = 0;
        while (!signal?.aborted) {
            const now = Date.now();
            if (now - announcedAt >= LISTENER_REFRESH_MS) {
                await this.announce(listener, now);
                announcedAt = now;
            }
            const next = await this.take(listener.id, now);
            if (next || now >= end) {
                return next;
            }
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, Math.min(POLL_MS, Math.max(0, end - now)));
                signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
            });
        }
        return null;
    }

    /**
     * What the chat said in answer to a sentence it took, for the scene to show:
     * each message of its turn as it comes (`final` false), then its answer.
     */
    async reply(listenerId: string, utteranceId: string | null, text: string, now: number = Date.now(), final: boolean = true): Promise<AgentVoiceReply | null> {
        const clean = cleanMultiline(text, REPLY_MAX_CHARS);
        if (!isListenerId(listenerId) || !clean) {
            return null;
        }
        return this.writing.run(listenerId, () => this.addReply(listenerId, utteranceId, clean, now, final));
    }

    private async addReply(listenerId: string, utteranceId: string | null, text: string, now: number, final: boolean): Promise<AgentVoiceReply> {
        const kept = await this.readReplies(listenerId);
        // Strictly increasing, so a scene asking "after the last one I saw" never misses one written in the same millisecond.
        const at = Math.max(now, (kept.at(-1)?.at ?? 0) + 1);
        const written: AgentVoiceReply = { id: `${at.toString(36)}-${crypto.randomBytes(3).toString('hex')}`, listenerId, utteranceId: utteranceId ? utteranceId.slice(0, 64) : null, text, at, final };
        await writeJson(this.replyFile(listenerId), { items: [...kept, written].slice(-REPLIES_KEPT) });
        return written;
    }

    private async readReplies(listenerId: string): Promise<AgentVoiceReply[]> {
        const raw = await readJson(this.replyFile(listenerId));
        if (!raw || typeof raw !== 'object') {
            return [];
        }
        const value = raw as Record<string, unknown>;
        // A file an earlier build wrote holds one answer, not a list.
        const items = Array.isArray(value['items']) ? value['items'] : [value];
        const parsed: AgentVoiceReply[] = [];
        for (const item of items) {
            const reply = parseReply(item, listenerId);
            if (reply) {
                parsed.push(reply);
            }
        }
        return parsed.sort((a, b) => a.at - b.at);
    }

    /** A chat's messages that came after `since`, oldest first. */
    async replies(listenerId: string, since: number): Promise<AgentVoiceReply[]> {
        if (!isListenerId(listenerId)) {
            return [];
        }
        return (await this.readReplies(listenerId)).filter((reply) => reply.at > since);
    }

    /** The last answer of a chat, when it came after `since`. */
    async lastReply(listenerId: string, since: number): Promise<AgentVoiceReply | null> {
        return (await this.replies(listenerId, since)).filter((reply) => reply.final).at(-1) ?? null;
    }
}
