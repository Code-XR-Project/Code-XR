/**
 * #1159: a host's open chats as listeners of the scene's voice: the chats of
 * the Code-XR IDE, and the Claude Code sessions in VS Code's terminals
 * (#1224). Claude Code with the Code-XR plugin listens by itself.
 *
 * It announces every open chat in the agent-voice mailbox, takes what the
 * person said to it in the scene, sends it as their message (as if typed in
 * the chat, nothing added) and writes back what the agent said, for the scene
 * to show and read aloud: each message of the turn once it is complete (#1164,
 * so the person hears what it is doing), then the rest as its answer. A chat
 * already answering keeps its sentences until it is free, like a message typed
 * while it works.
 */
import { AgentVoiceMailbox, LISTENER_REFRESH_MS, type AgentVoiceKind, type AgentVoiceUtterance } from './agentVoiceMailbox';
import { refusalText } from './voiceRefusal';

const POLL_MS = 1000;

/** An open chat, as the scene's voice sees it. */
export interface VoiceChat {
    readonly sessionId: string;
    readonly root: string;
    readonly label: string;
    /** In a turn (or with a question open): what was said waits. */
    readonly busy: boolean;
}

export interface AgentVoiceChatsOptions<Chat extends VoiceChat> {
    readonly kind: AgentVoiceKind;
    /** The mailbox id of a chat. */
    readonly listenerId: (sessionId: string) => string;
    /** The open chats, newest first. */
    readonly chats: () => readonly Chat[] | Promise<readonly Chat[]>;
    /** Sends the words as the person's message; resolves when the agent's turn ended. */
    readonly prompt: (chat: Chat, text: string) => Promise<void>;
    /** What the agent wrote in that chat's current turn, message by message; `settled` once it will not grow. */
    readonly messages: (sessionId: string) => readonly { readonly text: string; readonly settled: boolean }[];
    readonly mailbox?: AgentVoiceMailbox;
    readonly pollMs?: number;
    readonly now?: () => number;
    readonly log?: (line: string) => void;
}

export class AgentVoiceChats<Chat extends VoiceChat = VoiceChat> {
    private readonly options: AgentVoiceChatsOptions<Chat>;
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

    constructor(options: AgentVoiceChatsOptions<Chat>) {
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
        await Promise.all(ids.map((id) => this.mailbox.withdrawOwn(id)));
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
        const chats = await this.options.chats();
        const current = new Map(chats.map((chat) => [this.options.listenerId(chat.sessionId), chat.sessionId]));
        await this.announce(chats, current, now);
        for (const chat of chats) {
            const id = this.options.listenerId(chat.sessionId);
            await this.takeSaid(id, now);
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

    /** Tells the scenes which chats listen, when they changed or it is time to refresh it. */
    private async announce(chats: readonly Chat[], current: Map<string, string>, now: number): Promise<void> {
        const key = [...current.keys()].join('|');
        if (key !== this.announcedKey || now - this.announcedAt >= LISTENER_REFRESH_MS) {
            // Announced together, a millisecond apart, in the order of the chat list. The scene keeps the order in which
            // chats first appeared (#1164) and, with several, lets the person choose: it never picks one on its own.
            await Promise.all(chats.map((chat, index) => this.mailbox.announce({ id: this.options.listenerId(chat.sessionId), kind: this.options.kind, label: chat.label, root: chat.root }, now + index)));
            await Promise.all([...this.announced.keys()].filter((id) => !current.has(id)).map((id) => this.mailbox.withdrawOwn(id)));
            this.announced = current;
            this.announcedKey = key;
            this.announcedAt = now;
        }
    }

    private async takeSaid(id: string, now: number): Promise<void> {
        for (let next = await this.mailbox.take(id, now); next; next = await this.mailbox.take(id, now)) {
            const queue = this.queues.get(id) ?? [];
            queue.push(next);
            this.queues.set(id, queue);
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
    private async drain(chat: Chat): Promise<void> {
        const id = this.options.listenerId(chat.sessionId);
        for (let next = this.queues.get(id)?.shift(); next; next = this.queues.get(id)?.shift()) {
            try {
                await this.converse(chat, id, next);
            } catch (error) {
                this.answering.delete(id);
                const reason = error instanceof Error ? error.message : String(error);
                this.options.log?.(`Voice: the chat did not take the sentence (${reason})`);
                await this.mailbox.reply(id, next.id || null, refusalText(error, next.lang)).catch(() => null);
            }
        }
    }

    /** One sentence: sent, its messages passed on as they come, and the answer. */
    private async converse(chat: Chat, id: string, sentence: AgentVoiceUtterance): Promise<void> {
        const turn = { utteranceId: sentence.id || null, sent: 0, sessionId: chat.sessionId };
        this.answering.set(id, turn);
        await this.options.prompt(chat, sentence.text);
        this.answering.delete(id);
        await this.sendSettled(id, turn);
        // The answer: what the scene has not heard yet (the last message, usually).
        const messages = this.options.messages(chat.sessionId);
        const rest = messages.slice(turn.sent).map((message) => message.text).join('\n\n');
        await this.mailbox.reply(id, turn.utteranceId, rest || messages.at(-1)?.text || '');
    }
}
