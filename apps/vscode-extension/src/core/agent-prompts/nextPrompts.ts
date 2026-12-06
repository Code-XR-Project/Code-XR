/**
 * #586 (D2): "Suggested next prompts" built from Code-XR's measurements. The
 * Code-XR IDE offers them as chips above the chat composer, after the agent's
 * own suggestions, from the function delta of the turn that just ended
 * (#520); the VS Code extension offers them in a QuickPick from the measured
 * hotspots of the current file and the project (#514), since it sees no turns.
 *
 * Pure and host-neutral like hotspotPrompt.ts: no `vscode`, no Node, no DOM.
 * Each suggestion carries its facts (which function, why, the numbers) so a
 * host can word its label in its own language, an English label for hosts
 * without translations, and the English draft for the agent (never sent by
 * the host: the person reads it and presses Send).
 */

import type { MetricThresholds } from '../metrics/functionMetrics';
import { fileName, functionLabel, type FunctionDelta } from '../metrics/functionMetricsDelta';
import { hotspotPrompt, type HotspotTarget } from './hotspotPrompt';

/** What the suggestion asks the agent to do. */
export type NextPromptIntent = 'simplify' | 'tests';

/**
 * Why it is suggested:
 * - `complexity-rose`: the last turn raised the function's cyclomatic complexity;
 * - `new-function`: the last turn added a function complex enough to test;
 * - `hotspot`: one of the most complex functions measured (no turn known).
 */
export type NextPromptReason = 'complexity-rose' | 'new-function' | 'hotspot';

export interface NextPromptSuggestion {
    readonly intent: NextPromptIntent;
    readonly reason: NextPromptReason;
    /** The function, measured now (`lineEnd` equals `lineStart` when only the start is known). */
    readonly target: HotspotTarget;
    /** `complexity-rose`: the complexity before the turn. */
    readonly before?: number;
    /** The CCN limit when the function is now over it (a limit of 0 is off). */
    readonly limit?: number;
    /** The English draft for the agent's composer. */
    readonly prompt: string;
}

/** Where the suggestions come from: the function delta of the last agent turn, or measured hotspots (hottest first). */
export type NextPromptInput =
    | { readonly kind: 'turn'; readonly deltas: readonly FunctionDelta[]; readonly thresholds?: MetricThresholds | null }
    | { readonly kind: 'hotspots'; readonly hotspots: readonly HotspotTarget[]; readonly thresholds?: MetricThresholds | null };

/** The most suggestions a host shows from Code-XR (the agent's own come first). */
export const MAX_NEXT_PROMPTS = 3;
/** A rise smaller than this is noise, unless it crossed the CCN limit. */
export const MIN_COMPLEXITY_RISE = 2;
/** A new function, or a hotspot, simpler than this is not worth a suggestion. */
export const MIN_SUGGESTED_COMPLEXITY = 4;
/** At most this many "simplify" suggestions, so a test suggestion still fits. */
const MAX_SIMPLIFY = 2;

function ccnLimit(thresholds: MetricThresholds | null | undefined): number {
    return thresholds && thresholds.complexity > 0 ? thresholds.complexity : 0;
}

function targetOf(delta: FunctionDelta): HotspotTarget | null {
    const after = delta.after;
    return after
        ? { path: delta.path.replace(/\\/g, '/'), name: delta.name, lineStart: delta.lineStart, lineEnd: delta.lineStart, complexity: after.complexity, lineCount: after.lineCount, parameters: after.parameters }
        : null;
}

function overLimit(complexity: number, limit: number): { readonly limit?: number } {
    return limit > 0 && complexity > limit ? { limit } : {};
}

function simplify(target: HotspotTarget, reason: NextPromptReason, thresholds: MetricThresholds | null | undefined, before?: number): NextPromptSuggestion {
    const note = reason === 'complexity-rose' && before !== undefined
        ? `Its cyclomatic complexity rose from ${before} to ${target.complexity} in your last changes.`
        : undefined;
    return {
        intent: 'simplify',
        reason,
        target,
        ...(before !== undefined ? { before } : {}),
        ...overLimit(target.complexity, ccnLimit(thresholds)),
        prompt: hotspotPrompt(target, 'refactor', thresholds ?? undefined, note),
    };
}

function tests(target: HotspotTarget, reason: NextPromptReason, thresholds: MetricThresholds | null | undefined, before?: number): NextPromptSuggestion {
    const note = reason === 'new-function'
        ? 'You added it in your last changes.'
        : reason === 'complexity-rose' && before !== undefined
            ? `Your last changes raised its cyclomatic complexity from ${before} to ${target.complexity}.`
            : undefined;
    return {
        intent: 'tests',
        reason,
        target,
        ...(before !== undefined ? { before } : {}),
        ...overLimit(target.complexity, ccnLimit(thresholds)),
        prompt: hotspotPrompt(target, 'tests', thresholds ?? undefined, note),
    };
}

/** A rise of at least MIN_COMPLEXITY_RISE, or any rise that crossed the CCN limit (0: off). */
function isWorthSimplifying(before: number, after: number, limit: number): boolean {
    const rise = after - before;
    return rise >= MIN_COMPLEXITY_RISE || (rise > 0 && limit > 0 && after > limit && before <= limit);
}

function fromTurn(deltas: readonly FunctionDelta[], thresholds: MetricThresholds | null | undefined): { simplify: NextPromptSuggestion[]; tests: NextPromptSuggestion[]; fallback: NextPromptSuggestion[] } {
    const limit = ccnLimit(thresholds);
    const risen: { target: HotspotTarget; before: number }[] = [];
    const added: HotspotTarget[] = [];
    for (const delta of deltas) {
        const target = targetOf(delta);
        if (target && delta.status === 'changed' && delta.before && isWorthSimplifying(delta.before.complexity, target.complexity, limit)) {
            risen.push({ target, before: delta.before.complexity });
        } else if (target && delta.status === 'added' && target.complexity >= MIN_SUGGESTED_COMPLEXITY) {
            added.push(target);
        }
    }
    // The biggest rise first; then path and position so the order is stable.
    risen.sort((a, b) => (b.target.complexity - b.before) - (a.target.complexity - a.before) || a.target.path.localeCompare(b.target.path) || a.target.lineStart - b.target.lineStart);
    added.sort((a, b) => b.complexity - a.complexity || a.path.localeCompare(b.path) || a.lineStart - b.lineStart);
    return {
        simplify: risen.map((entry) => simplify(entry.target, 'complexity-rose', thresholds, entry.before)),
        tests: added.map((target) => tests(target, 'new-function', thresholds)),
        // Tests for the function that grew most, when nothing new needs them.
        fallback: risen.slice(0, 1).map((entry) => tests(entry.target, 'complexity-rose', thresholds, entry.before)),
    };
}

function fromHotspots(hotspots: readonly HotspotTarget[], thresholds: MetricThresholds | null | undefined): { simplify: NextPromptSuggestion[]; tests: NextPromptSuggestion[]; fallback: NextPromptSuggestion[] } {
    const seen = new Set<string>();
    const hot = hotspots.filter((target) => {
        const key = `${target.path}\u0000${target.name}\u0000${target.lineStart}`;
        if (target.complexity < MIN_SUGGESTED_COMPLEXITY || seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
    return {
        simplify: hot.map((target) => simplify(target, 'hotspot', thresholds)),
        tests: hot.slice(0, 1).map((target) => tests(target, 'hotspot', thresholds)),
        fallback: [],
    };
}

/**
 * Up to `limit` suggestions: at most two "simplify" ones (the biggest rises,
 * or the hottest functions), then "add tests" ones (new complex functions, or
 * the hottest function), then tests for the function that grew most. Empty
 * when nothing measured is worth a nudge.
 */
export function nextPromptSuggestions(input: NextPromptInput, limit = MAX_NEXT_PROMPTS): NextPromptSuggestion[] {
    const max = Math.max(0, Math.floor(limit));
    const parts = input.kind === 'turn' ? fromTurn(input.deltas, input.thresholds) : fromHotspots(input.hotspots, input.thresholds);
    const out = parts.simplify.slice(0, Math.min(MAX_SIMPLIFY, max));
    for (const candidate of [...parts.tests, ...parts.fallback, ...parts.simplify.slice(MAX_SIMPLIFY)]) {
        if (out.length >= max) {
            break;
        }
        if (!out.some((taken) => taken.intent === candidate.intent && taken.target.path === candidate.target.path && taken.target.name === candidate.target.name && taken.target.lineStart === candidate.target.lineStart)) {
            out.push(candidate);
        }
    }
    return out;
}

/**
 * The suggestion as one English line, for hosts without translations:
 * "Simplify `route()` in api.ts: its cyclomatic complexity rose from 4 to 11
 * in the last turn (limit 10)".
 */
export function nextPromptLabel(suggestion: NextPromptSuggestion): string {
    const { target } = suggestion;
    const head = `${suggestion.intent === 'simplify' ? 'Simplify' : 'Add tests for'} \`${functionLabel(target.name)}\` in ${fileName(target.path)}`;
    const limit = suggestion.limit !== undefined ? ` (limit ${suggestion.limit})` : '';
    switch (suggestion.reason) {
        case 'complexity-rose':
            return `${head}: its cyclomatic complexity rose from ${suggestion.before ?? '?'} to ${target.complexity} in the last turn${limit}`;
        case 'new-function':
            return `${head}: it is new, with cyclomatic complexity ${target.complexity}${limit}`;
        case 'hotspot':
            return `${head}: a hotspot with cyclomatic complexity ${target.complexity}${limit}`;
    }
}
