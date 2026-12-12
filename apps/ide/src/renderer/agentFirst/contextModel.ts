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

/** #944: a token count as the inspector shows it: "850", "1.2k", "12k", "1.5M". */
export function compactTokens(value: number): string {
    if (value >= 1_000_000) {
        return `${Math.round(value / 100_000) / 10}M`;
    }
    if (value >= 10_000) {
        return `${Math.round(value / 1000)}k`;
    }
    if (value >= 1000) {
        return `${Math.round(value / 100) / 10}k`;
    }
    return String(Math.max(0, Math.round(value)));
}

/** #944: what the person's last message carried: the labels of its attachments and how many images. */
export function lastMessageAttachments(state: Pick<AgentSessionState, 'items'> | null): { readonly labels: readonly string[]; readonly images: number } | null {
    const items = state?.items ?? [];
    for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item?.kind === 'user') {
            return { labels: item.attachments ?? [], images: item.images?.length ?? 0 };
        }
    }
    return null;
}

/** #944: the inspector's files split by where they sit: the agent's own folder, then the folders above it. */
export function contextFileGroups<T extends { readonly scope: 'folder' | 'parent' }>(files: readonly T[]): { readonly folder: readonly T[]; readonly parents: readonly T[] } {
    return { folder: files.filter((file) => file.scope === 'folder'), parents: files.filter((file) => file.scope === 'parent') };
}
