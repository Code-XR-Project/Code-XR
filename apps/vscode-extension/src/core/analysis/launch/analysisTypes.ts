/**
 * The in-scene analyses, one descriptor each.
 *
 * An analysis type is WHAT the table shows (classic, dependency graph,
 * historical comparison, project evolution, agent flow, code forecast, alternative futures); a launch kind (launchKinds.ts)
 * is HOW a page is produced and served (XR, LivePanel, VisualizeDOM). Several
 * host tables used to restate these facts independently: which server
 * features each surface attaches (analysisServerCapabilities.ts), the view
 * each mode opens with (analysisViewModes.ts) and which cached room entity
 * makes a mode available (analysisMessageRouter.ts). They are now derived
 * from this list, so adding an analysis type starts with one entry here (see
 * apps/vscode-extension/docs/adding-an-analysis-type.md for the rest of the
 * checklist).
 *
 * Deliberately pure, importing only the pure paused-features switch (#1113):
 * `analysisViewModes.ts` reads it and must stay require()-able from `out/`
 * without a vscode stub.
 */
import { isFeaturePaused } from './pausedFeatures';

/** A launch surface, as `AnalysisMode` names it. */
export type LaunchKindId = 'XR' | 'LivePanel' | 'VisualizeDOM';

/** The server feature an analysis type needs attached (null: none). */
export type AnalysisServerFeature = 'dependencyGraph' | 'historicalComparison' | 'projectEvolution' | 'agentFlow' | 'drillDown' | 'forecast' | 'futures';

export interface AnalysisSnapshotProbe {
    /** The room entity kind that carries this analysis's result. */
    entityKind: string;
    /** Whether a cached entity is enough to show the analysis at once. */
    isAvailable(snapshot: Record<string, unknown> | null | undefined): boolean;
}

export interface AnalysisTypeDescriptor {
    /** Also the coordinator mode and the in-scene runtime id. */
    id: string;
    label: string;
    /** The controller view the analysis opens with when none is named. */
    controllerView: string;
    /** The server feature it needs; null when it needs none (classic). */
    serverFeature: AnalysisServerFeature | null;
    /** The surfaces that serve it. */
    surfaces: ReadonlyArray<LaunchKindId>;
    /** How the router tells, from the room cache, that its result is ready. */
    snapshotProbe?: AnalysisSnapshotProbe;
}

export const ANALYSIS_TYPES: ReadonlyArray<AnalysisTypeDescriptor> = Object.freeze([
    {
        id: 'single',
        label: 'Classic analysis',
        controllerView: 'single.mapping',
        serverFeature: null,
        surfaces: ['XR', 'LivePanel'],
    },
    {
        id: 'dependency-graph',
        label: 'Dependency graph',
        controllerView: 'dependency.settings',
        serverFeature: 'dependencyGraph',
        surfaces: ['XR', 'LivePanel'],
        snapshotProbe: {
            entityKind: 'dependency-graph',
            isAvailable: (snapshot) => typeof snapshot?.datasetUrl === 'string',
        },
    },
    {
        id: 'historical-compare',
        label: 'Historical comparison',
        controllerView: 'historical.selection',
        serverFeature: 'historicalComparison',
        surfaces: ['XR', 'LivePanel'],
        snapshotProbe: {
            entityKind: 'historical-comparison',
            isAvailable: (snapshot) => !!snapshot?.result,
        },
    },
    {
        id: 'project-evolution',
        label: 'Project evolution',
        controllerView: 'project-evolution',
        serverFeature: 'projectEvolution',
        surfaces: ['XR'],
        snapshotProbe: {
            entityKind: 'project-evolution',
            isAvailable: (snapshot) => !!snapshot?.result,
        },
    },
    {
        // An AI coding agent at work, replayed or live on the table (docs/agent-flow/).
        id: 'agent-flow',
        label: 'Agent flow',
        controllerView: 'agent-flow',
        serverFeature: 'agentFlow',
        surfaces: ['XR'],
        snapshotProbe: {
            entityKind: 'agent-flow',
            isAvailable: (snapshot) => typeof snapshot?.datasetUrl === 'string',
        },
    },
    {
        // Which files change next and which need a fix, learned from Git and drawn as weather (docs/forecast/).
        id: 'forecast',
        label: 'Code forecast',
        controllerView: 'forecast',
        serverFeature: 'forecast',
        surfaces: ['XR'],
        snapshotProbe: {
            entityKind: 'forecast',
            isAvailable: (snapshot) => typeof snapshot?.datasetUrl === 'string',
        },
    },
    {
        // An agent's alternative implementations of one change, as cities beside the base (docs/futures/xr-mode.md).
        id: 'futures',
        label: 'Alternative futures',
        controllerView: 'futures',
        serverFeature: 'futures',
        surfaces: ['XR'],
        snapshotProbe: {
            entityKind: 'futures',
            isAvailable: (snapshot) => typeof snapshot?.datasetUrl === 'string',
        },
    },
    {
        // A file or folder of the analysis, opened from the chart in place (docs/features/DRILL_DOWN_XR.md).
        // Not in the Analyses menu: it is reached from a building or a breadcrumb.
        id: 'drill-down',
        label: 'Drill-down',
        controllerView: 'single.mapping',
        serverFeature: 'drillDown',
        surfaces: ['XR'],
        snapshotProbe: {
            entityKind: 'drill-down',
            isAvailable: (snapshot) => typeof snapshot?.datasetUrl === 'string' && snapshot.datasetUrl.length > 0,
        },
    },
]);

/** The menu every surface opens on; not an analysis itself. */
export const SELECTION_MODE = Object.freeze({ id: 'selection', controllerView: 'visualization-menu' });

export function getAnalysisType(id: string): AnalysisTypeDescriptor | undefined {
    return ANALYSIS_TYPES.find((type) => type.id === id);
}

/** The server features a surface must attach for the analyses it serves. */
export function getServerFeaturesForSurface(surface: string | undefined): Set<AnalysisServerFeature> {
    const features = new Set<AnalysisServerFeature>();
    for (const type of ANALYSIS_TYPES) {
        // #1113: a paused analysis attaches nothing, so no host serves its data.
        if (type.serverFeature && !isFeaturePaused(type.id) && (type.surfaces as ReadonlyArray<string>).includes(surface ?? '')) {
            features.add(type.serverFeature);
        }
    }
    return features;
}
