/**
 * Paused features (#1113): the one switch that takes a whole feature out of
 * Code-XR without deleting its code.
 *
 * Code-XR is developed by one person, so work concentrates on Agent Flow.
 * Code Forecast (with everything drawn from it: its Weather, Knowledge,
 * Climate and Team layers, the briefing and newcomer tours, the failure
 * predictor, Agent Flow's storms and clouds) and Alternative futures are
 * paused: their code, tests and docs stay in the tree, but no host offers
 * them. Later the same day (#1119) the project briefing, the file risk lens
 * and "Ask This File" (talk to the buildings) were paused too, so only Agent
 * Flow is left. Every surface that would reach them asks `isFeaturePaused` here:
 *
 * - analysis types (analysisTypes.ts): a paused type attaches no server
 *   service, so the scene never gets its data and Agent Flow gets no forecast;
 * - the scene's Analyses menu (analysis-mode runtime, PAUSED_MODES): hidden;
 * - commands, the risk lens' "Show in XR", the agents' analysis queries
 *   (MCP tools) and the IDE's futures board and commands;
 * - the briefing command, the risk CodeLens and its commands, "Ask This File"
 *   (palette, editor menus through the `codeXR.paused.<id>` context keys),
 *   the scene's "Ask" button and voice question, and the server's
 *   building-ask answer.
 *
 * To bring a feature back, set its entry to false here, in the browser mirror
 * (templates/components/codexr/analysis-mode/analysisModeRuntime/constantsAndDomUtils.js)
 * and in the IDE's (apps/ide/src/shared/pausedFeatures.ts), kept equal by
 * test/analysis/pausedFeatures.test.cjs; the commands hidden from the palette
 * are listed there too.
 */
export type PausableFeature = 'forecast' | 'futures' | 'briefing' | 'fileRisk' | 'buildingTalk';

export const PAUSED_FEATURES: Readonly<Record<PausableFeature, boolean>> = Object.freeze({
    forecast: true,
    futures: true,
    briefing: true,
    fileRisk: true,
    buildingTalk: true,
});

/** Every pausable feature, paused or not (for the context keys the menus read). */
export const PAUSABLE_FEATURES: readonly PausableFeature[] = Object.freeze(Object.keys(PAUSED_FEATURES) as PausableFeature[]);

/** Tests only (#1119): a paused feature's own tests switch it back on around their body. */
const testOverrides = new Map<string, boolean>();

/** True when the feature is paused: no host may offer it. Unknown ids are never paused. */
export function isFeaturePaused(feature: string): boolean {
    const override = testOverrides.get(feature);
    if (override !== undefined) {
        return override;
    }
    return Object.prototype.hasOwnProperty.call(PAUSED_FEATURES, feature)
        && PAUSED_FEATURES[feature as PausableFeature] === true;
}

/**
 * Tests only: runs `body` as if `feature` were on, so the code a pause keeps
 * in the tree stays tested. Lists computed at load (ANALYSIS_QUERIES) do not
 * change; tests read their ALL_ variants.
 */
export async function withFeatureUnpaused<T>(feature: PausableFeature, body: () => T | Promise<T>): Promise<T> {
    testOverrides.set(feature, false);
    try {
        return await body();
    } finally {
        testOverrides.delete(feature);
    }
}

/** The paused features, in a stable order (for messages and the browser mirror's test). */
export function pausedFeatureIds(): PausableFeature[] {
    return (Object.keys(PAUSED_FEATURES) as PausableFeature[]).filter((feature) => PAUSED_FEATURES[feature]).sort();
}

const PAUSED_LABELS: Readonly<Record<PausableFeature, string>> = Object.freeze({
    forecast: 'Code Forecast',
    futures: 'Alternative futures',
    briefing: 'The project briefing',
    fileRisk: 'The file risk lens',
    buildingTalk: 'Ask This File',
});

/** What a host says when someone reaches a paused feature (a command, a link). */
export function pausedFeatureMessage(feature: PausableFeature): string {
    return `${PAUSED_LABELS[feature]} is paused for now: Code-XR is focusing on Agent Flow.`;
}
