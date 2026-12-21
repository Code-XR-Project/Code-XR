import { nextPromptSuggestions, type NextPromptSuggestion } from '@codexr/core/agent-prompts/nextPrompts';
import { fileName, functionLabel } from '@codexr/core/metrics/functionMetricsDelta';
import type { AgentSessionState, TurnMetricDeltaView } from '../../shared/agentSession.ts';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { MetricThresholds } from '../../shared/problems.ts';

/**
 * #586 (D2): what the chips over the composer offer, pure (no DOM): the
 * agent's suggested next prompts first (ACP `prompt_suggestions_update`),
 * then Code-XR's, built by the shared core from the function delta of the
 * turn that just ended (#520).
 */

/** The most chips the row shows. */
export const MAX_SUGGESTION_CHIPS = 4;
/** The most Code-XR chips, so the agent's own suggestions keep most of the row. */
const MAX_CODEXR_CHIPS = 2;

export interface SuggestionChipView {
    readonly source: 'agent' | 'codexr';
    /** The chip's one line. */
    readonly label: string;
    /** What clicking puts in the composer (the agent's text, or Code-XR's draft). */
    readonly text: string;
    /** Workspace files to attach as mentions with it. */
    readonly files: readonly string[];
}

/** The metric delta of the latest turn, when that turn has ended and nothing was sent since. */
export function latestTurnDelta(state: Pick<AgentSessionState, 'items'>): TurnMetricDeltaView | null {
    for (let index = state.items.length - 1; index >= 0; index -= 1) {
        const item = state.items[index];
        if (item?.kind === 'user') {
            return null;
        }
        if (item?.kind === 'turn-end') {
            return item.metricDelta ?? null;
        }
    }
    return null;
}

const LABEL_KEYS: Readonly<Record<`${NextPromptSuggestion['intent']}:${NextPromptSuggestion['reason']}`, MessageKey>> = {
    'simplify:complexity-rose': 'suggestions.simplify.rose',
    'simplify:new-function': 'suggestions.simplify.new',
    'simplify:hotspot': 'suggestions.simplify.hotspot',
    'tests:complexity-rose': 'suggestions.tests.rose',
    'tests:new-function': 'suggestions.tests.new',
    'tests:hotspot': 'suggestions.tests.hotspot',
};

/** A Code-XR suggestion as one translated line ("Simplify route() in api.ts: its complexity rose from 4 to 11 in the last turn"). */
export function codexrSuggestionLabel(suggestion: NextPromptSuggestion): string {
    const label = t(LABEL_KEYS[`${suggestion.intent}:${suggestion.reason}`], {
        fn: functionLabel(suggestion.target.name),
        file: fileName(suggestion.target.path),
        before: suggestion.before ?? 0,
        after: suggestion.target.complexity,
    });
    return suggestion.limit !== undefined ? t('suggestions.overLimit', { label, limit: suggestion.limit }) : label;
}

/** One line for a chip: the text on a single line (the full text is the chip's tooltip). */
function oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/** The chips for a chat now: the agent's first, then Code-XR's, at most MAX_SUGGESTION_CHIPS. */
export function suggestionChips(state: Pick<AgentSessionState, 'items' | 'promptSuggestions'>, thresholds: MetricThresholds | null): SuggestionChipView[] {
    const delta = latestTurnDelta(state);
    const codexr: SuggestionChipView[] = delta?.functions?.length
        ? nextPromptSuggestions({ kind: 'turn', deltas: delta.functions, thresholds }, MAX_CODEXR_CHIPS).map((suggestion) => ({
            source: 'codexr',
            label: codexrSuggestionLabel(suggestion),
            text: suggestion.prompt,
            files: [],
        }))
        : [];
    const room = MAX_SUGGESTION_CHIPS - Math.min(codexr.length, 1);
    const agent: SuggestionChipView[] = (state.promptSuggestions ?? []).slice(0, room).map((suggestion) => ({
        source: 'agent',
        label: oneLine(suggestion.text),
        text: suggestion.text,
        files: suggestion.files ?? [],
    }));
    return [...agent, ...codexr].slice(0, MAX_SUGGESTION_CHIPS);
}

/** Identifies a set of chips, so a dismissed set stays hidden until it changes. */
export function suggestionsKey(chips: readonly SuggestionChipView[]): string {
    return JSON.stringify(chips.map((chip) => [chip.source, chip.text, chip.files]));
}
