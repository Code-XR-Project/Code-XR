import * as path from 'node:path';
import type { McpToolHandler, McpToolResult } from '@codexr/core/agent-context/mcpProtocol';
import { AgentVoiceMailbox, isListenerId } from '@codexr/core/voice/agentVoiceMailbox';
import { sessionOf } from '../cli/typedText';

/**
 * Talking to Claude from the scene (#1159): the plugin's hooks module
 * (plugin/hooks/voice.js) keeps one `voice_listen` call open while the Claude
 * Code session runs, so the session shows up as a chat the scene can talk to
 * (core/voice/agentVoiceMailbox.ts). When the person speaks in the scene, the
 * call returns the sentence and the module submits it as the person's prompt;
 * when Claude's turn ends, `voice_reply` hands the answer back to the scene.
 *
 * Served only with the launcher (`codexr mcp --launcher`) and only to the
 * hooks, like run_command (`_meta.ui.visibility: ['app']`): Claude is never
 * offered these tools, and they give it nothing. Only the person's own words
 * reach the chat (#1120: the agent data tools stay paused).
 */

export const VOICE_LISTEN_TOOL = 'voice_listen';
export const VOICE_REPLY_TOOL = 'voice_reply';
export const VOICE_LEAVE_TOOL = 'voice_leave';
/** How long one `voice_listen` call waits before it returns empty (the hooks call again). */
export const VOICE_LISTEN_MS = 20_000;
const MAX_LISTEN_MS = 25_000;

export interface AgentVoiceOptions {
    readonly root: string;
    readonly mailbox?: AgentVoiceMailbox;
    /** The window of one chat goes on as another one (`/clear`). */
    readonly onGoesOn?: (from: string, to: string) => Promise<void>;
}

/** What the scene shows for this chat. */
export function listenerLabel(root: string): string {
    return `Claude Code · ${path.basename(path.resolve(root)) || root}`;
}

function json(value: unknown): McpToolResult {
    return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function listenerOfCall(args: Record<string, unknown>): string | null {
    const session = sessionOf(args);
    return isListenerId(session) ? session : null;
}

const APP_ONLY = { ui: { visibility: ['app'] } } as const;

/** The three tools; a newer `voice_listen` of the same session ends the older one (a reloaded hooks module). */
export function agentVoiceHandlers(options: AgentVoiceOptions): McpToolHandler[] {
    const mailbox = options.mailbox ?? new AgentVoiceMailbox();
    const waits = new Map<string, AbortController>();
    const listenerOf = (id: string) => ({ id, kind: 'claude-code' as const, label: listenerLabel(options.root), root: options.root });

    const listen: McpToolHandler = {
        tool: {
            name: VOICE_LISTEN_TOOL,
            title: 'Code-XR voice: wait for the scene',
            description: '[Code-XR] Internal: the plugin\'s hooks call it to hear the person speak in the Code-XR scene. Never call it yourself.',
            inputSchema: { type: 'object', properties: { session: { type: 'string' }, wait_ms: { type: 'number' }, after: { type: 'string', description: 'The session this window had before /clear or /resume.' } }, required: ['session'] },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            _meta: APP_ONLY,
        },
        async call(args) {
            const session = listenerOfCall(args);
            if (!session) {
                return { content: [{ type: 'text', text: 'voice_listen needs the session id.' }], isError: true };
            }
            waits.get(session)?.abort();
            const controller = new AbortController();
            waits.set(session, controller);
            const waitMs = typeof args['wait_ms'] === 'number' && Number.isFinite(args['wait_ms']) ? Math.min(MAX_LISTEN_MS, Math.max(0, args['wait_ms'])) : VOICE_LISTEN_MS;
            try {
                if (isListenerId(args['after'])) {
                    await mailbox.handOver(args['after'], session);
                    await options.onGoesOn?.(args['after'], session).catch(() => undefined);
                }
                const utterance = await mailbox.wait(listenerOf(session), waitMs, controller.signal);
                if (controller.signal.aborted && !utterance) {
                    return json({ superseded: true });
                }
                return json({ utterance: utterance ? { id: utterance.id, text: utterance.text, lang: utterance.lang } : null });
            } finally {
                if (waits.get(session) === controller) {
                    waits.delete(session);
                }
            }
        },
    };

    const reply: McpToolHandler = {
        tool: {
            name: VOICE_REPLY_TOOL,
            title: 'Code-XR voice: answer to the scene',
            description: '[Code-XR] Internal: the plugin\'s hooks call it with what Claude says in answer to a sentence said in the scene. Never call it yourself.',
            // `final` false: a message of the turn while it still works (#1164); left out or true: the answer.
            inputSchema: { type: 'object', properties: { session: { type: 'string' }, utterance: { type: 'string' }, text: { type: 'string' }, final: { type: 'boolean' } }, required: ['session', 'text'] },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            _meta: APP_ONLY,
        },
        async call(args) {
            const session = listenerOfCall(args);
            const text = typeof args['text'] === 'string' ? args['text'] : '';
            if (!session) {
                return { content: [{ type: 'text', text: 'voice_reply needs the session id.' }], isError: true };
            }
            const written = await mailbox.reply(session, typeof args['utterance'] === 'string' ? args['utterance'] : null, text, Date.now(), args['final'] !== false);
            return json({ ok: !!written });
        },
    };

    const leave: McpToolHandler = {
        tool: {
            name: VOICE_LEAVE_TOOL,
            title: 'Code-XR voice: stop listening',
            description: '[Code-XR] Internal: the plugin\'s hooks call it when the session ends. Never call it yourself.',
            inputSchema: { type: 'object', properties: { session: { type: 'string' } }, required: ['session'] },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            _meta: APP_ONLY,
        },
        async call(args) {
            const session = listenerOfCall(args);
            if (session) {
                waits.get(session)?.abort();
                await mailbox.withdraw(session);
            }
            return json({ ok: true });
        },
    };

    return [listen, reply, leave];
}
