/**
 * #1113: features paused to focus on Agent Flow, as the IDE's renderer and
 * bridge see them. The source of truth is the shared core's switch
 * (apps/vscode-extension/src/core/analysis/launch/pausedFeatures.ts), which
 * the renderer may not import; test/pausedFeatures.test.ts keeps the two equal.
 *
 * While a feature is paused the IDE offers nothing of it: no Futures board,
 * button or command; no team-ghost commands or Team settings; no reveal that
 * asks the scene for the Code Forecast. Its code stays.
 */
export type PausableFeature = 'forecast' | 'futures';

export const PAUSED_FEATURES: Readonly<Record<PausableFeature, boolean>> = Object.freeze({
    forecast: true,
    futures: true,
});

export function isFeaturePaused(feature: PausableFeature): boolean {
    return PAUSED_FEATURES[feature] === true;
}
