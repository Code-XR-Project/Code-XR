import * as path from 'node:path';
import { claudeConfigDir } from '../../agent-flow/agentTraceSources';
import { ClaudeChatReader, type AgentChatMessage } from '../../agent-flow/chatMessages';
import { interactiveClaudeCodeProcesses, type ClaudeCodeProcess } from '../../agent-flow/claudeCodeSessionRegistry';
import { JsonlTail } from '../../agent-flow/jsonlTail';
import { ancestorsOf, isInForeground } from '../../host/processTree';
import { AgentVoiceChats, type VoiceChat } from '../../voice/agentVoiceChats';
import { AgentVoiceMailbox, isListenerId } from '../../voice/agentVoiceMailbox';
import { VoiceRefusal } from '../../voice/voiceRefusal';
import { wordsOf } from './agentChatLog';
import { claudeCodeTranscriptFile } from './lastTurn';

/**
 * Talking from the scene to the Claude Code of a terminal of this host
 * (#1224), for who has no Code-XR plugin in Claude Code: the sentence is typed
 * in that terminal, and the answer read from the transcript Claude Code keeps.
 *
 * Nothing is guessed. Claude Code says in its own record which process it is
 * and what it is doing: the chat is offered only when that process was started
 * from one terminal of this window and from no other, and it is typed to only
 * while it waits for a prompt, so a sentence never answers a permission
 * question, and only while its terminal gives it the keys: with Claude Code
 * suspended (Ctrl+Z) the shell would run the sentence. What the person left
 * half-written in it goes with the sentence: nothing tells that it is there.
 * A chat the plugin already listens for is left to the plugin.
 */

export interface HostTerminal {
    /** The shell of the terminal. */
    readonly pid: number;
    /** Writes in it, with Enter or without. */
    send(text: string, enter: boolean): void;
}

interface TerminalChat extends VoiceChat {
    readonly pid: number;
    readonly terminal: HostTerminal;
}

/** The turn of a typed sentence, from the moment the transcript has it. */
class TypedTurn {
    readonly messages: AgentChatMessage[] = [];
    taken = false;
    answered = false;
    private idleSince: number | null = null;
    private readonly text: string;

    constructor(text: string) {
        this.text = text;
    }

    read(messages: readonly AgentChatMessage[]): void {
        for (const message of messages) {
            if (message.who === 'person') {
                // What was half-written in the terminal comes before it.
                this.taken ||= wordsOf(message.text).endsWith(this.text);
            } else if (this.taken && !this.answered) {
                this.messages.push(message);
                this.answered = message.final;
            }
        }
    }

    /** Idle for a while without an answer: the person stopped it. */
    stopped(idle: boolean): boolean {
        this.idleSince = this.taken && idle ? this.idleSince ?? Date.now() : null;
        return this.idleSince !== null && Date.now() - this.idleSince > STOPPED_MS;
    }
}

export interface TerminalChatsOptions {
    readonly terminals: () => Promise<readonly HostTerminal[]>;
    readonly configDir?: string;
    readonly mailbox?: AgentVoiceMailbox;
    readonly ancestors?: (pid: number) => Promise<readonly number[]>;
    readonly inForeground?: (pid: number) => Promise<boolean>;
    readonly log?: (line: string) => void;
    readonly pollMs?: number;
    /** How long Claude Code has to take what was typed. */
    readonly takenMs?: number;
}

/** Enter comes after the words: together, a terminal application takes them as pasted text and waits. */
const ENTER_AFTER_MS = 150;
const TAKEN_MS = 20_000;
const STOPPED_MS = 3_000;
const ASK_AGAIN_MS = 30_000;

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

export class TerminalChats {
    private readonly options: TerminalChatsOptions;
    private readonly configDir: string;
    private readonly mailbox: AgentVoiceMailbox;
    private readonly voice: AgentVoiceChats<TerminalChat>;
    /** Which processes started each `claude`: asked once, it does not change (again later when the system did not say). */
    private readonly started = new Map<number, { readonly at: number; readonly above: readonly number[] }>();
    private readonly turns = new Map<string, TypedTurn>();

    // Plain assignments (no parameter properties): the IDE loads core with Node's type stripping.
    constructor(options: TerminalChatsOptions) {
        this.options = options;
        this.configDir = options.configDir ?? claudeConfigDir();
        this.mailbox = options.mailbox ?? new AgentVoiceMailbox();
        this.voice = new AgentVoiceChats<TerminalChat>({
            kind: 'claude-code',
            // The id with which the plugin announces the same chat.
            listenerId: (sessionId) => sessionId,
            mailbox: this.mailbox,
            pollMs: options.pollMs,
            chats: () => this.chats(),
            prompt: (chat, text) => this.type(chat, text),
            messages: (sessionId) => (this.turns.get(sessionId)?.messages ?? []).map(({ text, final }) => ({ text, settled: !final })),
            log: options.log,
        });
    }

    start(): void {
        this.voice.start();
    }

    stop(): Promise<void> {
        return this.voice.stop();
    }

    /** One pass, and everything taken in it answered (tests). */
    async settle(): Promise<void> {
        await this.voice.tick();
        await this.voice.idle();
    }

    /** The sessions that run in a terminal of this host and that nobody else listens for. */
    private async chats(): Promise<TerminalChat[]> {
        const processes = interactiveClaudeCodeProcesses(this.configDir).filter(({ sessionId, status }) => status !== null && isListenerId(sessionId));
        const terminals = processes.length ? await this.options.terminals() : [];
        if (!terminals.length) {
            return [];
        }
        const placed: TerminalChat[] = [];
        for (const running of processes) {
            const above = [running.pid, ...await this.ancestors(running.pid)];
            const inside = terminals.filter((terminal) => above.includes(terminal.pid));
            const listening = await this.mailbox.listenerPid(running.sessionId);
            const free = listening === null || listening === process.pid;
            if (inside.length === 1 && inside[0] && free && await this.hasTheKeys(running.pid)) {
                placed.push({ ...running, terminal: inside[0], root: running.cwd, label: `Claude Code \u00b7 ${path.basename(running.cwd) || running.cwd}`, busy: running.status !== 'idle' });
            }
        }
        // Two in one terminal (one suspended behind the other): which one reads the keys is not known.
        return placed.filter((chat) => placed.filter((other) => other.terminal.pid === chat.terminal.pid).length === 1);
    }

    private async ancestors(pid: number): Promise<readonly number[]> {
        const known = this.started.get(pid);
        if (known && (known.above.length || Date.now() - known.at < ASK_AGAIN_MS)) {
            return known.above;
        }
        const above = await (this.options.ancestors ?? ancestorsOf)(pid);
        this.started.set(pid, { at: Date.now(), above });
        return above;
    }

    private now(chat: TerminalChat): ClaudeCodeProcess | undefined {
        return interactiveClaudeCodeProcesses(this.configDir).find(({ pid, sessionId }) => pid === chat.pid && sessionId === chat.sessionId);
    }

    private hasTheKeys(pid: number): Promise<boolean> {
        return (this.options.inForeground ?? isInForeground)(pid);
    }

    /** Waiting for a prompt, or gone. */
    private isIdle(chat: TerminalChat): boolean {
        const running = this.now(chat);
        return !running || running.status === 'idle';
    }

    /** Types the sentence and follows its turn until the answer. */
    private async type(chat: TerminalChat, sentence: string): Promise<void> {
        // A leading `!` or `/` would run a command instead of telling Claude.
        const text = wordsOf(sentence);
        if (!text) {
            throw new VoiceRefusal('there is nothing to say.', 'no hay nada que decirle.');
        }
        if (this.now(chat)?.status !== 'idle' || !await this.hasTheKeys(chat.pid)) {
            throw new VoiceRefusal('it is not waiting for a message. Say it again when it is.', 'ahora no espera un mensaje. Repítelo cuando termine.');
        }
        const tail = this.tailOf(chat, 0);
        tail?.read();
        const turn = new TypedTurn(text);
        this.turns.set(chat.sessionId, turn);
        chat.terminal.send(text, false);
        await pause(ENTER_AFTER_MS);
        if (!await this.hasTheKeys(chat.pid)) {
            throw new VoiceRefusal('its terminal is showing something else now.', 'su terminal muestra ahora otra cosa.');
        }
        chat.terminal.send('', true);
        await this.follow(chat, turn, tail);
    }

    private async follow(chat: TerminalChat, turn: TypedTurn, open: JsonlTail<AgentChatMessage> | null): Promise<void> {
        const deadline = Date.now() + (this.options.takenMs ?? TAKEN_MS);
        // The first message of a session creates its transcript.
        for (let tail = open; !turn.answered; tail ??= this.tailOf(chat)) {
            await pause(Math.min(this.options.pollMs ?? 500, 500));
            turn.read(tail?.read() ?? []);
            if (!turn.taken && Date.now() > deadline) {
                throw new VoiceRefusal('the terminal did not send it. Look at what it shows.', 'la terminal no lo ha enviado. Mira lo que muestra.');
            }
            if (turn.stopped(this.isIdle(chat))) {
                return;
            }
        }
    }

    private tailOf(chat: TerminalChat, lastBytes?: number): JsonlTail<AgentChatMessage> | null {
        const file = claudeCodeTranscriptFile(chat.sessionId, this.configDir);
        return file ? new JsonlTail(file, new ClaudeChatReader(), lastBytes) : null;
    }
}
