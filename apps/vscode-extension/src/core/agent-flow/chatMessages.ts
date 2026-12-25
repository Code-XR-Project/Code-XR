/**
 * The conversation of an agent session: what the person typed and what the
 * agent wrote, from the transcript the agent keeps on this computer (#1224).
 * Agent Flow reads the same files for what the agent does; the chat panel of
 * the scene shows what it says. Tool calls, their results, sub-agents and the
 * context the agent adds by itself are not part of it. Pure: no fs.
 */
import { isSyntheticPrompt, promptText, slashCommandLabel, WRAPPED_CONTEXT } from './claudeCodeTranscript';
import { rolloutPrompt } from './codexRollout';

export interface AgentChatMessage {
    readonly id: string;
    readonly who: 'person' | 'agent';
    readonly text: string;
    readonly at: number;
    /** False for what the agent writes while it is still working. */
    readonly final: boolean;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;
}

function parsed(line: string): Json | null {
    try {
        return asObject(JSON.parse(line));
    } catch {
        return null;
    }
}

function textOf(content: unknown, type: string): string {
    return (Array.isArray(content) ? content : []).map(asObject)
        .map((block) => (block?.type === type && typeof block.text === 'string' ? block.text : '')).filter(Boolean).join('\n\n').trim();
}

/** Gives each message its time and an id of its own, whatever the agent recorded. */
class Stamp {
    private count = 0;
    private last = 0;

    public message(entry: Json, who: AgentChatMessage['who'], text: string, final: boolean): AgentChatMessage {
        const at = Date.parse(String(entry.timestamp ?? ''));
        this.last = Number.isFinite(at) ? at : this.last;
        this.count += 1;
        return { id: typeof entry.uuid === 'string' ? entry.uuid : `m${this.count}-${this.last}`, who, text, at: this.last, final };
    }
}

/** What the person typed, whole, or null for anything else the transcript records as theirs (a command, a notification, a tool's result). */
function personPrompt(content: unknown): string | null {
    const text = promptText(content);
    const typed = text === null || slashCommandLabel(text) ? '' : text.replace(WRAPPED_CONTEXT, ' ').trim();
    return typed && !isSyntheticPrompt(typed) && !typed.startsWith('<task-notification') ? typed : null;
}

const HIDDEN = ['isMeta', 'isSidechain', 'isCompactSummary'];

/** What the person typed; while it was working, it goes in as an attachment and not as a message. */
function claudePrompt(entry: Json): string | null {
    const attachment = entry.type === 'attachment' ? asObject(entry.attachment) : null;
    const queued = attachment?.type === 'queued_command' ? attachment.prompt : null;
    const typed = entry.type === 'user' ? asObject(entry.message)?.content : queued;
    return typed ? personPrompt(typed) : null;
}

export class ClaudeChatReader {
    private readonly stamp = new Stamp();

    public pushLine(line: string): AgentChatMessage[] {
        const entry = line.trim() ? parsed(line) : null;
        if (!entry || HIDDEN.some((mark) => entry[mark] === true)) {
            return [];
        }
        if (entry.type === 'assistant') {
            const message = asObject(entry.message);
            const text = textOf(message?.content, 'text');
            return text ? [this.stamp.message(entry, 'agent', text, message?.stop_reason === 'end_turn')] : [];
        }
        const prompt = claudePrompt(entry);
        return prompt ? [this.stamp.message(entry, 'person', prompt, true)] : [];
    }
}

export class CodexChatReader {
    private readonly stamp = new Stamp();
    private last = '';

    public pushLine(line: string): AgentChatMessage[] {
        const entry = line.trim() ? parsed(line) : null;
        const payload = asObject(entry?.payload);
        if (!entry || !payload) {
            return [];
        }
        switch (`${String(entry.type)}/${String(payload.type)}`) {
            case 'event_msg/task_complete': return this.ended(entry);
            case 'response_item/message': return payload.role === 'user' ? this.prompt(entry, payload) : this.wrote(entry, payload);
            default: return [];
        }
    }

    /** The turn ended: its last message was the answer. */
    private ended(entry: Json): AgentChatMessage[] {
        const answer = this.last;
        this.last = '';
        return answer ? [this.stamp.message(entry, 'agent', answer, true)] : [];
    }

    private prompt(entry: Json, payload: Json): AgentChatMessage[] {
        const prompt = rolloutPrompt(payload);
        return prompt ? [this.stamp.message(entry, 'person', prompt, true)] : [];
    }

    private wrote(entry: Json, payload: Json): AgentChatMessage[] {
        this.last = payload.role === 'assistant' ? textOf(payload.content, 'output_text') : '';
        return this.last ? [this.stamp.message(entry, 'agent', this.last, false)] : [];
    }
}
