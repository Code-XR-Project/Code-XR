import { crossedHotspots, formatSigned } from '@codexr/core/agent-review/metricImpact';
import type { PendingEditImpactView, TranscriptItem } from '../../shared/agentSession.ts';
import type { MessageKey } from '../../shared/i18n/i18n.ts';
import { diffLinesForCard, type DiffLine } from './chatModel.ts';

/**
 * #948 (M8): what the permission card of a file edit shows, DOM-free so the
 * unit tests run it: the edit the request's tool call carries, the first
 * lines of its diff, and its metric impact as the card writes it.
 */

/** Lines of the diff the card shows before "+N more lines". */
export const PREVIEW_LINES = 12;

export interface PermissionEdit {
    /** Absolute, as the agent sent it. */
    readonly path: string;
    readonly oldText: string | null;
    readonly newText: string;
}

/** The first file edit of the permission's tool call; null when it edits no file (other permissions keep today's card). */
export function permissionEditOf(items: readonly TranscriptItem[], toolCallId: string | undefined): PermissionEdit | null {
    if (!toolCallId) {
        return null;
    }
    const tool = items.find((item): item is Extract<TranscriptItem, { kind: 'tool' }> => item.kind === 'tool' && item.id === toolCallId);
    const diff = tool?.content.find((block) => block.type === 'diff');
    return diff?.type === 'diff' ? { path: diff.path, oldText: diff.oldText, newText: diff.newText } : null;
}

/** The first `max` lines of the edit's diff and how many changed lines are left out. */
export function previewLines(edit: PermissionEdit, max = PREVIEW_LINES): { readonly lines: readonly DiffLine[]; readonly more: number } {
    const all = diffLinesForCard(edit.oldText, edit.newText);
    const lines = all.slice(0, max);
    // A trailing gap marker on the cut says nothing: "+N more" follows it.
    while (lines.length > 0 && lines.at(-1)?.kind === 'gap') {
        lines.pop();
    }
    const more = all.slice(max).filter((line) => line.kind === 'add' || line.kind === 'remove').length;
    return { lines, more };
}

export type ImpactTone = 'worse' | 'better' | 'neutral';

/** One figure of the impact line: a message key with its values, and whether it is a rise or a fall. */
export interface ImpactPart {
    readonly key: MessageKey;
    readonly values: Readonly<Record<string, string | number>>;
    readonly tone: ImpactTone;
}

export type ImpactView =
    | { readonly kind: 'none' }
    | { readonly kind: 'message'; readonly key: MessageKey; readonly detail?: string }
    | { readonly kind: 'totals'; readonly parts: readonly ImpactPart[]; readonly hotspots: readonly HotspotView[]; readonly limit: number };

/** A function the edit pushes past the limit, with its complexity before (0 when new) and after. */
export interface HotspotView {
    readonly name: string;
    readonly before: number;
    readonly after: number;
}

/** As on the turn rail and the branch compare (core deltaTone): complexity decides the colour; lines and counts alone are neutral. */
function toneOf(delta: number): ImpactTone {
    return delta > 0 ? 'worse' : delta < 0 ? 'better' : 'neutral';
}

/** The impact as the card draws it; `threshold` is the Problems complexity limit (hotspots past it are named). */
export function impactView(result: PendingEditImpactView, threshold: number): ImpactView {
    switch (result.status) {
        case 'none':
            return { kind: 'none' };
        case 'stale':
            return { kind: 'message', key: 'permissionPreview.stale' };
        case 'unsupported':
            return { kind: 'message', key: 'permissionPreview.unsupported' };
        case 'unavailable':
            return {
                kind: 'message',
                key: result.reason === 'timeout' ? 'permissionPreview.timeout' : result.reason === 'too-large' ? 'permissionPreview.tooLarge' : 'permissionPreview.error',
                ...(result.message ? { detail: result.message } : {}),
            };
        case 'ready': {
            const impact = result.impact;
            const before = impact.before ?? { complexity: 0, codeLines: 0, functions: 0 };
            const after = impact.after ?? { complexity: 0, codeLines: 0, functions: 0 };
            const hotspots = crossedHotspots(impact.functions, threshold).map((delta): HotspotView => ({ name: delta.name, before: delta.before?.complexity ?? 0, after: delta.after?.complexity ?? 0 }));
            if (before.complexity === after.complexity && before.codeLines === after.codeLines && before.functions === after.functions) {
                return hotspots.length > 0 ? { kind: 'totals', parts: [], hotspots, limit: threshold } : { kind: 'message', key: 'permissionPreview.unchanged' };
            }
            return {
                kind: 'totals',
                parts: [
                    { key: 'permissionPreview.complexity', values: { delta: formatSigned(after.complexity - before.complexity), before: before.complexity, after: after.complexity }, tone: toneOf(after.complexity - before.complexity) },
                    { key: 'permissionPreview.codeLines', values: { delta: formatSigned(after.codeLines - before.codeLines) }, tone: 'neutral' },
                    { key: 'permissionPreview.functions', values: { delta: formatSigned(after.functions - before.functions) }, tone: 'neutral' },
                ],
                hotspots,
                limit: threshold,
            };
        }
    }
}
