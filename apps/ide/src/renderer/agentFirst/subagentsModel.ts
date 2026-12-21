import type { SubagentView } from '../../shared/agentSession.ts';
import type { MessageKey } from '../../shared/i18n/i18n.ts';

/**
 * #587: the words the chat shows for a subagent's state. Pure (no DOM), so
 * the unit tests read it directly. States are always text, never a colour
 * alone.
 */

const IDLE_REASONS: Readonly<Record<string, MessageKey>> = {
    end_turn: 'chat.subagent.idleDone',
    cancelled: 'chat.subagent.idleStopped',
    max_tokens: 'chat.subagent.idleTokenLimit',
    max_turn_requests: 'chat.subagent.idleTurnLimit',
    refusal: 'chat.subagent.idleRefused',
    error: 'chat.subagent.failed',
};

/** #587: the message key of a subagent's state ("Working", "Waiting for you", "Failed"...). */
export function subagentStateKey(child: Pick<SubagentView, 'state' | 'stopReason'>): MessageKey {
    switch (child.state) {
        case 'running':
            return 'chat.subagent.running';
        case 'requires_action':
            return 'chat.subagent.requiresAction';
        case 'idle':
            return (child.stopReason && IDLE_REASONS[child.stopReason]) || 'chat.subagent.idle';
        case 'unknown':
            return 'chat.subagent.unknown';
        default:
            return 'chat.subagent.unset';
    }
}

/** #587: the attribute value CSS styles a row by (the text says the same). */
export function subagentTone(child: Pick<SubagentView, 'state' | 'stopReason'>): 'running' | 'attention' | 'failed' | 'quiet' {
    if (child.state === 'running') {
        return 'running';
    }
    if (child.state === 'requires_action') {
        return 'attention';
    }
    return child.state === 'idle' && child.stopReason === 'error' ? 'failed' : 'quiet';
}

/** #587: subagents still doing something (shown in the strip's summary). */
export function activeSubagents(children: readonly SubagentView[]): number {
    return children.filter((child) => child.state === 'running' || child.state === 'requires_action').length;
}
