import { contextLeftPercent, isContextLow } from '@codexr/core/agent-prompts/contextBudget';
import type { AgentSessionState, CompactionStatusView } from '../../shared/agentSession.ts';
import type { MessageKey } from '../../shared/i18n/i18n.ts';

/**
 * #588: what the chat says about its context window: whether the usage meter
 * warns (20 % or less left, the core's threshold) and the heading of a
 * compaction divider. Pure (no DOM), so the unit tests read it directly.
 */

/** #588: the usage meter's warning, or null while enough context is left (or the window is unknown). */
export function contextWarning(usage: AgentSessionState['usage']): { readonly percentLeft: number } | null {
    if (!usage || !isContextLow(usage.used, usage.size)) {
        return null;
    }
    return { percentLeft: contextLeftPercent(usage.used, usage.size) ?? 0 };
}

/** #588: the divider's heading for a compaction in this state. */
export function compactionKey(status: CompactionStatusView): MessageKey {
    switch (status) {
        case 'completed':
            return 'chat.compaction.completed';
        case 'failed':
            return 'chat.compaction.failed';
        case 'cancelled':
            return 'chat.compaction.cancelled';
        default:
            return 'chat.compaction.inProgress';
    }
}
