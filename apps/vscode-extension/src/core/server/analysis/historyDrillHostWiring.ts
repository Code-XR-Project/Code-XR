/**
 * The drill-down of the two Git analyses of an XR server: the movie of the
 * project evolution and the historical comparison. Each one has its own
 * history over its own service; a file analysis has nothing to jump to.
 *
 * Kept out of AnalysisFeatureHost so the host only holds one slot for it.
 */
import type { DrillChartResolver } from '../../drilldown/drillDownService';
import type { HistoryDrillMode } from '../../drilldown/drillDownModels';
import { HistoryDrillService } from '../../drilldown/historyDrillService';
import type { HistoryDrillSource } from '../../history/historyDrill';
import type { HistoricalComparisonResult, ProjectEvolutionResult } from '../../history/historicalComparisonModels';
import type { CoreContext } from '../../host/hostPaths';
import type { UnifiedAnalysisSession } from '../../analysis/session/analysisSession';
import type { SharedEntityState } from '../collaboration/collaborationRoomServer';
import { createConfiguredChartResolver } from './drillDownHostWiring';

export interface HistoryDrillSlot {
    readonly 'project-evolution': HistoryDrillService<ProjectEvolutionResult> | null;
    readonly 'historical-compare': HistoryDrillService<HistoricalComparisonResult> | null;
}

export const HISTORY_DRILL_NOT_ATTACHED: HistoryDrillSlot = Object.freeze({
    'project-evolution': null,
    'historical-compare': null,
});

/** The room entity that holds the result of each analysis. */
const RESULT_ENTITY: Record<HistoryDrillMode, string> = {
    'project-evolution': 'project-evolution',
    'historical-compare': 'historical-comparison',
};

export interface HistoryDrillWiringInput {
    readonly enabled: boolean;
    readonly session: Pick<UnifiedAnalysisSession, 'targetType' | 'targetPath'> | null | undefined;
    readonly context: CoreContext;
    readonly evolution: HistoryDrillSource<ProjectEvolutionResult> | null;
    readonly comparison: HistoryDrillSource<HistoricalComparisonResult> | null;
    readonly publish: (entity: SharedEntityState) => void;
    /** Tests replace the settings lookup. */
    readonly resolveChart?: DrillChartResolver;
}

export function wireHistoryDrill(input: HistoryDrillWiringInput): HistoryDrillSlot {
    const { session } = input;
    if (!input.enabled || session?.targetType !== 'directory') {
        return HISTORY_DRILL_NOT_ATTACHED;
    }
    const resolveChart = input.resolveChart ?? createConfiguredChartResolver(input.context);
    const serviceFor = <Result>(mode: HistoryDrillMode, source: HistoryDrillSource<Result> | null): HistoryDrillService<Result> | null =>
        source && new HistoryDrillService<Result>({
            mode,
            targetPath: session.targetPath,
            source,
            resolveChart,
            publishResult: (result) => input.publish({ entityKind: RESULT_ENTITY[mode], entityId: 'main', mode, result }),
            publish: (entity) => input.publish({ ...entity }),
        });
    return {
        'project-evolution': serviceFor('project-evolution', input.evolution),
        'historical-compare': serviceFor('historical-compare', input.comparison),
    };
}

export function releaseHistoryDrill(slot: HistoryDrillSlot): HistoryDrillSlot {
    slot['project-evolution']?.dispose();
    slot['historical-compare']?.dispose();
    return HISTORY_DRILL_NOT_ATTACHED;
}
