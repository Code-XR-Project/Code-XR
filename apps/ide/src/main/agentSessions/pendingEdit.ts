import { applyPendingEdit } from '@codexr/core/agent-review/metricImpact';
import type { TranscriptItem } from '../../shared/agentSession.ts';

/**
 * #948 (M8): the file edit a permission request carries. An ACP agent puts
 * the edit on the request's tool call as `diff` content (Claude Code: the
 * Edit's old and new snippet, or a Write's whole text with no old text); the
 * service has already merged it into the tool item, so the request is found
 * by its tool call id. Several diffs of one file (a multi-edit) are applied
 * in order; diffs of other files are left to their own cards.
 */

export interface PendingDiff {
    readonly path: string;
    readonly oldText: string | null;
    readonly newText: string;
}

/** The diffs of the tool call's first edited file, in order; empty when the call edits no file. */
export function pendingDiffs(items: readonly TranscriptItem[], toolCallId: string): PendingDiff[] {
    const tool = items.find((item): item is Extract<TranscriptItem, { kind: 'tool' }> => item.kind === 'tool' && item.id === toolCallId);
    const diffs = (tool?.content ?? []).flatMap((block) => (block.type === 'diff' ? [{ path: block.path, oldText: block.oldText, newText: block.newText }] : []));
    const first = diffs[0];
    return first ? diffs.filter((diff) => diff.path === first.path) : [];
}

/** The file after every diff, from `current` (null: it does not exist); null when a diff does not apply. */
export function applyDiffs(current: string | null, diffs: readonly PendingDiff[]): string | null {
    let text = current;
    for (const diff of diffs) {
        const applied = applyPendingEdit(text, diff.oldText, diff.newText);
        if (!applied) {
            return null;
        }
        text = applied.after;
    }
    return text;
}
