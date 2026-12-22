/**
 * #1159: the IDE's open chats as listeners of the scene's voice.
 *
 * The scene (served by the same core server as in VS Code) posts what the
 * person said to the agent-voice mailbox; Claude Code with the Code-XR plugin
 * takes it there by itself. In the IDE the chats are the IDE's own (each one a
 * Claude Code or other ACP agent session), so this announces every open chat,
 * takes its sentences, sends them as the person's message (as if typed in the
 * chat, nothing added) and writes back what the agent said, for the scene to
 * show and read aloud: each message of the turn once it is complete (#1164,
 * so the person hears what it is doing), then the rest as its answer. A chat already answering keeps its sentences until it
 * is free, like a message typed while it works.
 */
import { AgentVoiceMailbox, LISTENER_REFRESH_MS, type AgentVoiceUtterance } from '@codexr/core/voice/agentVoiceMailbox';
import type { VoiceChat } from './agentSessionService.ts';

const POLL_MS = 1000;

export interface AgentVoiceChatsOptions {
    /** The open chats, newest first. */
    readonly chats: () => readonly VoiceChat[];
    /** Sends the words as the person's message; resolves when the agent's turn ended. */
    readonly prompt: (chat: VoiceChat, text: string) => Promise<void>;
    /** What the agent wrote in that chat's current turn, message by message; `settled` once it will not grow. */
    readonly messages: (sessionId: string) => readonly { readonly text: string; readonly settled: boolean }[];
    readonly mailbox?: AgentVoiceMailbox;
    readonly pollMs?: number;
    readonly now?: () => number;
    readonly log?: (line: string) => void;
}

/** A session id as a mailbox listener id (letters, digits, `-`, `_`). */
export function voiceListenerId(sessionId: string): string {
    return `ide-${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 80);
}

export class AgentVoiceChats {
    private readonly options: AgentVoiceChatsOptions;
    private readonly mailbox: AgentVoiceMailbox;
    private timer: ReturnType<typeof setInterval> | null = null;
    /** Listener id -> session id, as last announced. */
    private announced = new Map<string, string>();
    private announcedKey = '';
    private announcedAt = 0;
    private readonly queues = new Map<string, AgentVoiceUtterance[]>();
    private readonly running = new Map<string, Promise<void>>();
    /** Listener id -> the sentence being answered and how many of its turn's messages went to the scene. */
    private readonly answering = new Map<string, { utteranceId: string | null; sent: number; sessionId: string }>();
    private ticking: Promise<void> | null = null;

    constructor(options: AgentVoiceChatsOptions) {
        this.options = options;
        this.mailbox = options.mailbox ?? new AgentVoiceMailbox();
    }

    start(): void {
        if (!this.timer) {
            this.timer = setInterval(() => void this.tick(), this.options.pollMs ?? POLL_MS);
            this.timer.unref?.();
        }
    }

    /** Stops listening; the chats leave the scene at once instead of going stale. */
    async stop(): Promise<void> {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        await this.ticking;
        const ids = [...this.announced.keys()];
        this.announced = new Map();
        this.announcedKey = '';
        await Promise.all(ids.map((id) => this.mailbox.withdraw(id)));
    }

    /** One pass: announce, take what was said, send it. Overlapping passes share one. */
    tick(): Promise<void> {
        this.ticking ??= this.pass().catch((error: unknown) => {
            this.options.log?.(`Voice: ${error instanceof Error ? error.message : String(error)}`);
        }).finally(() => {
            this.ticking = null;
        });
        return this.ticking;
    }

    private async pass(): Promise<void> {
        const now = (this.options.now ?? Date.now)();
        const chats = this.options.chats();
        const current = new Map(chats.map((chat) => [voiceListenerId(chat.sessionId), chat.sessionId]));
        const key = [...current.keys()].join('|');
        if (key !== this.announcedKey || now - this.announcedAt >= LISTENER_REFRESH_MS) {
            // Announced together, a millisecond apart, in the order of the chat list. The scene keeps the order in which
            // chats first appeared (#1164) and, with several, lets the person choose: it never picks one on its own.
            await Promise.all(chats.map((chat, index) => this.mailbox.announce({ id: voiceListenerId(chat.sessionId), kind: 'ide-chat', label: chat.label, root: chat.root }, now + index)));
            await Promise.all([...this.announced.keys()].filter((id) => !current.has(id)).map((id) => this.mailbox.withdraw(id)));
            this.announced = current;
            this.announcedKey = key;
            this.announcedAt = now;
        }
        for (const chat of chats) {
            const id = voiceListenerId(chat.sessionId);
            for (let next = await this.mailbox.take(id, now); next; next = await this.mailbox.take(id, now)) {
                const queue = this.queues.get(id) ?? [];
                queue.push(next);
                this.queues.set(id, queue);
            }
            if (!chat.busy && !this.running.has(id) && this.queues.get(id)?.length) {
                const drained = this.drain(chat).finally(() => this.running.delete(id));
                this.running.set(id, drained);
            }
        }
        for (const [id, turn] of this.answering) {
            await this.sendSettled(id, turn);
        }
        for (const id of this.queues.keys()) {
            if (!current.has(id)) {
                this.queues.delete(id);
            }
        }
    }

    /** The turn's messages that are complete (something came after them) and not sent yet, to the scene as it works. */
    private async sendSettled(id: string, turn: { utteranceId: string | null; sent: number; sessionId: string }): Promise<void> {
        const messages = this.options.messages(turn.sessionId);
        while (turn.sent < messages.length && messages[turn.sent]?.settled) {
            const text = messages[turn.sent]!.text;
            turn.sent += 1;
            await this.mailbox.reply(id, turn.utteranceId, text, Date.now(), false);
        }
    }

    /** Resolves once every sentence taken so far has been answered (for tests and shutdown logs). */
    async idle(): Promise<void> {
        await this.ticking;
        await Promise.all(this.running.values());
    }

    /** Sends the chat's sentences one after another, each after the previous answer. */
    private async drain(chat: VoiceChat): Promise<void> {
        const id = voiceListenerId(chat.sessionId);
        for (let next = this.queues.get(id)?.shift(); next; next = this.queues.get(id)?.shift()) {
            const turn = { utteranceId: next.id || null, sent: 0, sessionId: chat.sessionId };
            try {
                this.answering.set(id, turn);
                await this.options.prompt(chat, next.text);
                this.answering.delete(id);
                await this.sendSettled(id, turn);
                // The answer: what the scene has not heard yet (the last message, usually).
                const messages = this.options.messages(chat.sessionId);
                const rest = messages.slice(turn.sent).map((message) => message.text).join('\n\n');
                await this.mailbox.reply(id, turn.utteranceId, rest || messages.at(-1)?.text || '');
            } catch (error) {
                this.answering.delete(id);
                const reason = error instanceof Error ? error.message : String(error);
                this.options.log?.(`Voice: the chat did not take the sentence (${reason})`);
                await this.mailbox.reply(id, next.id || null, `The chat did not take it: ${reason}`).catch(() => null);
            }
        }
    }
}
