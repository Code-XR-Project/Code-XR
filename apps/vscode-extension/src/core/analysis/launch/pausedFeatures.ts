/**
 * Paused features (#1113): the one switch that takes a whole feature out of
 * Code-XR without deleting its code.
 *
 * Code-XR is developed by one person, so work concentrates on Agent Flow.
 * Code Forecast (with everything drawn from it: its Weather, Knowledge,
 * Climate and Team layers, the briefing and newcomer tours, the failure
 * predictor, Agent Flow's storms and clouds) and Alternative futures are
 * paused: their code, tests and docs stay in the tree, but no host offers
 * them. Every surface that would reach them asks `isFeaturePaused` here:
 *
 * - analysis types (analysisTypes.ts): a paused type attaches no server
 *   service, so the scene never gets its data and Agent Flow gets no forecast;
 * - the scene's Analyses menu (analysis-mode runtime, PAUSED_MODES): hidden;
 * - commands, the risk lens' "Show in XR", the agents' analysis queries
 *   (MCP tools) and the IDE's futures board and commands.
 *
 * To bring a feature back, set its entry to false (and the browser mirror in
 * templates/components/codexr/analysis-mode/analysisModeRuntime/constantsAndDomUtils.js,
 * kept equal by test/analysis/pausedFeatures.test.cjs).
 */
export type PausableFeature = 'forecast' | 'futures';

export const PAUSED_FEATURES: Readonly<Record<PausableFeature, boolean>> = Object.freeze({
    forecast: true,
    futures: true,
});

/** True when the feature is paused: no host may offer it. Unknown ids are never paused. */
export function isFeaturePaused(feature: string): boolean {
    return Object.prototype.hasOwnProperty.call(PAUSED_FEATURES, feature)
        && PAUSED_FEATURES[feature as PausableFeature] === true;
}

/** The paused features, in a stable order (for messages and the browser mirror's test). */
export function pausedFeatureIds(): PausableFeature[] {
    return (Object.keys(PAUSED_FEATURES) as PausableFeature[]).filter((feature) => PAUSED_FEATURES[feature]).sort();
}

const PAUSED_LABELS: Readonly<Record<PausableFeature, string>> = Object.freeze({
    forecast: 'Code Forecast',
    futures: 'Alternative futures',
});

/** What a host says when someone reaches a paused feature (a command, a link). */
export function pausedFeatureMessage(feature: PausableFeature): string {
    return `${PAUSED_LABELS[feature]} is paused for now: Code-XR is focusing on Agent Flow.`;
}
