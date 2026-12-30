import {
    CollaborationApplicationMessageContext,
    CollaborationMessage,
    CollaborationRoomServer,
} from '../collaboration/collaborationRoomServer';
import { AnalysisViewMode, analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';
import { defaultControllerView } from '../../analysis/refresh/analysisViewModes';
import { AnalysisFeatureHost } from './analysisFeatureHost';
import { DependencyGraphBridge } from './dependencyGraphBridge';
import { HistoricalComparisonBridge } from './historicalComparisonBridge';
import { ProjectEvolutionBridge } from './projectEvolutionBridge';
import { AgentFlowBridge } from './agentFlowBridge';
import { DrillDownBridge, historyDrillOf } from './drillDownBridge';
import { ForecastBridge } from './forecastBridge';
import { FuturesBridge } from './futuresBridge';
import { ANALYSIS_TYPES, AnalysisSnapshotProbe } from '../../analysis/launch/analysisTypes';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('ANALYSIS_MESSAGE_ROUTER');

/** Room access the mode-activation handler needs to probe cached snapshots. */
export interface AnalysisRouterRoomHooks {
    getRoom(): CollaborationRoomServer | null;
    getRoomId(): string;
}

type SnapshotMode = Exclude<AnalysisViewMode, 'selection' | 'single'>;

/**
 * The cached room entity each snapshot-backed mode probes on activation, and
 * what makes it usable: a git result, or the dependency dataset URL. Read
 * from the analysis-type descriptors (`snapshotProbe`).
 */
const SNAPSHOT_PROBE_BY_MODE: Readonly<Record<string, AnalysisSnapshotProbe>> = Object.freeze(
    Object.fromEntries(ANALYSIS_TYPES
        .filter((type) => !!type.snapshotProbe)
        .map((type) => [type.id, type.snapshotProbe!])),
);

/**
 * Dispatches collaboration room application messages to their feature
 * bridge. The guard order is part of the contract: analysis-mode and
 * dependency-graph messages are always considered, while historical and
 * project-evolution messages require the historical comparison service
 * to be attached to this server.
 */
/** Modes that open with no data yet: their own picker fills them (a comparison, a movie, an agent session). */
const EMPTY_SHELL_MODES: ReadonlySet<string> = new Set(['historical-compare', 'project-evolution', 'agent-flow', 'forecast', 'futures']);

/**
 * Messages that destroy or stop something everyone shares: deleting the
 * project evolution movie on disk, cancelling a running comparison or
 * movie. Only the host (or the person on this machine) may send them
 * (COLLAB-SYNC-6).
 */
export const HOST_ONLY_MESSAGES: ReadonlySet<string> = new Set([
    'project-evolution-clear',
    'project-evolution-cancel',
    'historical-comparison-cancel',
]);

export class AnalysisMessageRouter {
    constructor(
        private readonly host: AnalysisFeatureHost,
        private readonly dependencyGraph: DependencyGraphBridge,
        private readonly historicalComparison: HistoricalComparisonBridge,
        private readonly projectEvolution: ProjectEvolutionBridge,
        private readonly room: AnalysisRouterRoomHooks,
    ) {
        this.agentFlow = new AgentFlowBridge(host);
        this.drillDown = new DrillDownBridge(
            () => host.drillDown.service,
            () => historyDrillOf(host.historyDrill, host.getAnalysisViewState?.()?.mode),
        );
        this.forecast = new ForecastBridge(() => host.forecast.service, () => host.forecast.reason);
        this.futures = new FuturesBridge(() => host.futures.service, () => host.futures.reason);
    }

    private readonly agentFlow: AgentFlowBridge;
    private readonly drillDown: DrillDownBridge;
    private readonly forecast: ForecastBridge;
    private readonly futures: FuturesBridge;

    private get historicalComparisonService() {
        return this.host.historicalComparisonService;
    }

    private get projectEvolutionService() {
        return this.host.projectEvolutionService;
    }

    public async handleCollaborationMessage(
        messageContext: CollaborationApplicationMessageContext,
        message: CollaborationMessage,
    ): Promise<boolean> {
        if (HOST_ONLY_MESSAGES.has(message.type) && messageContext.role !== 'host' && !messageContext.local) {
            messageContext.send({
                type: 'error',
                payload: { code: 'forbidden', message: 'Only the host can do this.', messageType: message.type },
            });
            return true;
        }
        // Agent Flow, the drill-down, the forecast and the futures own their whole message namespaces.
        if (message.type.startsWith('agent-flow-')) {
            return this.agentFlow.handleMessage(messageContext, message);
        }
        if (message.type.startsWith('drilldown-')) {
            return this.drillDown.handleMessage(messageContext, message);
        }
        if (message.type.startsWith('forecast-')) {
            return this.forecast.handleMessage(messageContext, message);
        }
        if (message.type.startsWith('futures-')) {
            return this.futures.handleMessage(messageContext, message);
        }
        return this.handleModeMessage(messageContext, message);
    }

    private async handleModeMessage(
        messageContext: CollaborationApplicationMessageContext,
        message: CollaborationMessage,
    ): Promise<boolean> {
        if (message.type === 'analysis-mode-selection') {
            this.host.changeAnalysisViewMode('selection', 'visualization-menu');
            return true;
        }
        if (message.type === 'analysis-mode-activate') {
            return this.handleAnalysisModeActivateMessage(message);
        }
        if (message.type === 'dependency-graph-settings') {
            return this.dependencyGraph.handleDependencyGraphSettingsMessage(messageContext, message);
        }
        if (message.type === 'dependency-file-scope-request') {
            return this.dependencyGraph.handleDependencyFileScopeRequestMessage(messageContext, message);
        }
        if (message.type === 'dependency-graph-start') {
            logger.debug(() => `[Code-XR Fix][Server] dependency-graph-start received (room: ${messageContext.roomId})`);
            return this.dependencyGraph.handleDependencyGraphStartMessage(messageContext, message);
        }
        if (!this.historicalComparisonService) {
            return false;
        }
        if (message.type === 'historical-comparison-references-request') {
            return this.historicalComparison.handleHistoricalComparisonReferencesMessage(messageContext);
        }
        if (message.type === 'historical-comparison-start') {
            return this.historicalComparison.handleHistoricalComparisonStartMessage(messageContext, message);
        }
        if (message.type === 'historical-comparison-cancel') {
            return this.historicalComparison.handleHistoricalComparisonCancelMessage(messageContext);
        }
        if (this.projectEvolutionService && message.type === 'project-evolution-references-request') {
            return this.projectEvolution.handleProjectEvolutionReferencesMessage(messageContext);
        }
        if (this.projectEvolutionService && message.type === 'project-evolution-cancel') {
            return this.projectEvolution.handleProjectEvolutionCancelMessage(messageContext);
        }
        if (this.projectEvolutionService && message.type === 'project-evolution-clear') {
            return this.projectEvolution.handleProjectEvolutionClearMessage(messageContext);
        }
        if (this.projectEvolutionService && message.type === 'project-evolution-apply-frame') {
            return this.projectEvolution.handleProjectEvolutionApplyFrameMessage(messageContext, message);
        }
        if (this.projectEvolutionService && message.type === 'project-evolution-start') {
            return this.projectEvolution.handleProjectEvolutionStartMessage(messageContext, message);
        }
        return false;
    }

    private async handleAnalysisModeActivateMessage(message: CollaborationMessage): Promise<boolean> {
        const mode = String(message.payload?.mode || '');
        if (mode === 'single') {
            await this.host.activateAnalysisViewMode(mode, defaultControllerView(mode));
        } else if (Object.prototype.hasOwnProperty.call(SNAPSHOT_PROBE_BY_MODE, mode)) {
            const probe = SNAPSHOT_PROBE_BY_MODE[mode as SnapshotMode];
            const snapshot = this.room.getRoom()?.getServerEntity(this.room.getRoomId(), probe.entityKind, 'main');
            const available = probe.isAvailable(snapshot);
            analysisRefreshCoordinator.setSnapshotAvailable(this.host.sessionId, mode as SnapshotMode, available);
            if (!available && !EMPTY_SHELL_MODES.has(mode)) {
                this.host.changeAnalysisViewMode('selection', 'visualization-menu');
                return true;
            }
            const controllerView = mode === 'historical-compare' && available
                ? 'historical.mapping'
                : defaultControllerView(mode);
            await this.host.activateAnalysisViewMode(mode as SnapshotMode, controllerView);
        }
        return true;
    }
}
