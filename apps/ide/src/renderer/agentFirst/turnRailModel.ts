import { buildTurnNavigator, type TurnNavigatorEntry, type TurnTone } from '@codexr/core/agent-transcript/turnNavigator';
import type { TranscriptItem, TurnMetricDeltaView } from '../../shared/agentSession.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { metricDeltaHeadline } from './changesModel.ts';

/**
 * #589 (D5): what the turn navigator rail shows: one mark per turn the person
 * started, its tone (from the shared core's rule, core/agent-transcript/
 * turnNavigator) and the label that says it in words (aria-label and
 * tooltip), so the tone never rests on the mark's colour or shape alone.
 */

export interface TurnMark {
    readonly entry: TurnNavigatorEntry;
    /** "Turn 2: Fix the login. Metrics worse: Complexity max 4 -> 9". */
    readonly label: string;
}

/** The rail shows from this many turns on (one turn needs no navigation). */
export const MIN_RAIL_TURNS = 2;

const TONE_KEYS: Readonly<Record<TurnTone, MessageKey>> = {
    worse: 'turnRail.tone.worse',
    better: 'turnRail.tone.better',
    neutral: 'turnRail.tone.neutral',
    unmeasured: 'turnRail.tone.unmeasured',
};

export function toneText(tone: TurnTone): string {
    return t(TONE_KEYS[tone]);
}

/** The tone in words, with the delta's headline (or why it is pending) when the turn has one. */
export function markToneText(tone: TurnTone, delta: TurnMetricDeltaView | null): string {
    const detail = delta ? metricDeltaHeadline(delta).trim() : '';
    return detail ? t('turnRail.toneDetail', { tone: toneText(tone), detail }) : toneText(tone);
}

/** The marks of a transcript, in order. */
export function turnMarks(items: readonly TranscriptItem[]): TurnMark[] {
    const deltas = new Map<string, TurnMetricDeltaView>();
    for (const item of items) {
        if (item.kind === 'turn-end' && item.metricDelta) {
            deltas.set(item.id, item.metricDelta);
        }
    }
    return buildTurnNavigator(items).map((entry) => {
        const delta = entry.turnEndId === null ? null : deltas.get(entry.turnEndId) ?? null;
        return {
            entry,
            label: t('turnRail.mark', { number: entry.index + 1, prompt: entry.promptPreview, tone: markToneText(entry.tone, delta) }),
        };
    });
}

/** A key that identifies what the rail draws, to skip redrawing an unchanged rail. */
export function marksSignature(marks: readonly TurnMark[]): string {
    return marks.map((mark) => `${mark.entry.itemId}\u0000${mark.entry.tone}\u0000${mark.label}`).join('\u0001');
}

/** Where an arrow key moves the focus among `count` marks; null for any other key. */
export function nextMarkIndex(current: number, key: string, count: number): number | null {
    if (count === 0) {
        return null;
    }
    switch (key) {
        case 'ArrowDown':
        case 'ArrowRight':
            return Math.min(count - 1, current + 1);
        case 'ArrowUp':
        case 'ArrowLeft':
            return Math.max(0, current - 1);
        case 'Home':
            return 0;
        case 'End':
            return count - 1;
        default:
            return null;
    }
}
