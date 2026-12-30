import * as path from 'path';
import { liveChannelHub } from '../live/liveChannelHub';
import { fileToServerMap } from '../fileToServerMap';
import { CollaborationRoomServer } from '../collaboration/collaborationRoomServer';
import { HistoricalComparisonProgress } from '../../history/historicalComparisonModels';
import { HistoricalComparisonService, describeHistoricalComparisonError } from '../../history/historicalComparisonService';
import { HISTORICAL_COMPARISON_CANCELLED_MESSAGE } from '../../history/historicalComparisonStatus';
import { JobCancelledError } from '../../analysis/launch/jobRunner';
import { GitAnalysisSourceCatalog } from '../../history/gitAnalysisEligibility';
import { ProjectEvolutionService } from '../../history/projectEvolutionService';
import { hasEvolutionMovie } from '../../history/projectEvolutionArtifacts';
import { analysisUpdateEvents } from '../../analysis/refresh/analysisUpdateEvents';
import { DependencyGraphService } from '../../dependencies/dependencyGraphService';
import { AGENT_FLOW_NOT_ATTACHED, agentFlowAvailability, linkAgentFlowForecast, releaseAgentFlow, wireAgentFlow, type AgentFlowWiringInput } from './agentFlowHostWiring';
import { DRILL_DOWN_NOT_ATTACHED, drillDownAvailability, releaseDrillDown, wireDrillDown } from './drillDownHostWiring';
import { HISTORY_DRILL_NOT_ATTACHED, releaseHistoryDrill, wireHistoryDrill } from './historyDrillHostWiring';
import { FUTURES_NOT_ATTACHED, type FuturesSlot, futuresAvailability, releaseFutures, wireFutures } from './futuresHostWiring';
import { FORECAST_NOT_ATTACHED, type ForecastSlot, type ForecastWiringInput, forecastAvailability, releaseForecast, wireForecast } from './forecastHostWiring';
import { AnalysisSourceChangeBatch, AnalysisViewState, AnalysisViewMode, analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';
import { SessionWatcherManager } from '../../analysis/watchers/sessionWatcherManager';
import { UnifiedSessionRegistry } from '../../analysis/session/sessionRegistry';
import { resolveAnalysisServerCapabilities } from '../analysisServerCapabilities';
import { AnalysisAvailabilitySnapshot } from '../collaboration/collaborationSessionApi';
import { getLogger } from '../../../platform/logging/sink';
import type { CoreContext } from '../../host/hostPaths';

/** Debounce of a live refresh after a save; retries back off from it (HIST-1). */
const HISTORICAL_REFRESH_DEBOUNCE_MS = 350;
/** #610: the background evolution movie waits for the analysis and the scene to settle first. */
const EVOLUTION_SEED_DELAY_MS = 30_000;
const HISTORICAL_REFRESH_MAX_ATTEMPTS = 3;

function describeHistoricalRefreshFailure(error: unknown): string {
    const reason = describeHistoricalComparisonError(error);
    return `The comparison stopped following your edits: ${reason} Compare again to resume.`;
}

const logger = getLogger('ANALYSIS_FEATURE_HOST');

/** The slice of the server configuration the analysis features run on. */
export interface AnalysisFeatureHostConfig {
    extensionContext?: CoreContext;
    analysisSessionId?: string;
    staticRoot?: string;
    port: number;
}

/** Late-bound collaboration-room access, provided by the owning server. */
export interface AnalysisRoomHooks {
    getRoom(): CollaborationRoomServer | null;
    getRoomId(): string;
}

/**
 * Owns the per-session analysis feature services (dependency graph, historical
 * comparison, project evolution), their refresh-coordinator wiring, and the
 * LivePanel live-channel delivery. Message and REST handling live in the sibling
 * bridge modules; this host is their shared context.
 */
export class AnalysisFeatureHost {
    public analysisMode: string | undefined;
    public dependencyGraphService: DependencyGraphService | null = null;
    public historicalComparisonService: HistoricalComparisonService | null = null;
    public projectEvolutionService: ProjectEvolutionService | null = null;
    public gitAnalysisSourceCatalog: GitAnalysisSourceCatalog | null = null;
    public agentFlow = AGENT_FLOW_NOT_ATTACHED;
    public drillDown = DRILL_DOWN_NOT_ATTACHED;
    /** The jumps inside the movie and inside the comparison. */
    public historyDrill = HISTORY_DRILL_NOT_ATTACHED;
    public forecast = FORECAST_NOT_ATTACHED;
    public futures = FUTURES_NOT_ATTACHED;

    private analysisUpdateSubscription: (() => void) | null = null;
    private historicalRefreshTimer: NodeJS.Timeout | null = null;
    private historicalRefreshQueued = false;
    /** Consecutive failed live refreshes (HIST-1); reset by a success. */
    private historicalRefreshFailures = 0;
    /** A live refresh was skipped while the XR view was elsewhere; run it on re-entry (HIST-4). */
    private historicalRefreshPendingOnEntry = false;
    /** The room's mode at the last view change, to see History being left (HIST-7). */
    private lastViewMode: AnalysisViewMode | null = null;
    private refreshCoordinatorDisposables: Array<() => void> = [];
    private dependencyRefreshHandler: (batch: AnalysisSourceChangeBatch) => Promise<void> =
        async () => undefined;
    /** The open-time dependency seed, run once the real refresh handler is bound (#614). */
    private dependencySeedPending = false;

    constructor(
        private readonly config: AnalysisFeatureHostConfig,
        private readonly hooks: AnalysisRoomHooks,
    ) {
        if (this.config.extensionContext && this.config.analysisSessionId && this.config.staticRoot) {
            // Every analysis mode shares this launch path; a mode's declared
            // capabilities decide which optional feature services get attached.
            // XR-only services throw for non-XR sessions, so gating construction
            // here is what lets LivePanel/DOM/future modes launch successfully.
            const session = UnifiedSessionRegistry
                .getInstance(this.config.extensionContext)
                .getSession(this.config.analysisSessionId);
            this.analysisMode = session?.analysisMode;
            const capabilities = resolveAnalysisServerCapabilities(session?.analysisMode);
            if (
                session
                && (capabilities.historicalComparison || capabilities.projectEvolution)
            ) {
                this.gitAnalysisSourceCatalog = new GitAnalysisSourceCatalog(
                    session.targetType,
                    session.isDeep === true,
                    path.join(
                        session.savedFilesPath || this.config.staticRoot,
                        'data.json',
                    ),
                );
            }

            if (capabilities.dependencyGraph) {
                this.dependencyGraphService = new DependencyGraphService(
                    this.config.extensionContext,
                    this.config.analysisSessionId,
                    this.config.staticRoot,
                );
                this.refreshCoordinatorDisposables.push(
                    analysisRefreshCoordinator.registerHandler(
                        this.config.analysisSessionId,
                        'dependency-graph',
                        (batch) => this.dependencyRefreshHandler(batch),
                    ),
                );

                // The LivePanel dependency summary shows every metric at once, and
                // agents read dependency-graph.json from the analysis folder (#610):
                // the graph is kept in lockstep with the classic re-analysis in every
                // mode, recomputed on every source change (incrementally, changed
                // files only) and seeded now, whether or not the Dependency graph mode
                // was ever opened. The LivePanel gets each result over its live
                // channel, the XR scene as its dependency-graph entity.
                const dependencySessionId = this.config.analysisSessionId;
                analysisRefreshCoordinator.setBackgroundRefresh(dependencySessionId, 'dependency-graph', true);
                this.refreshCoordinatorDisposables.push(
                    () => analysisRefreshCoordinator.setBackgroundRefresh(dependencySessionId, 'dependency-graph', false),
                );
                // The seed itself waits for the real handler (#614): the dependency
                // bridge binds it only after this constructor returns, and forcing the
                // refresh here ran the placeholder no-op, which the coordinator recorded
                // as a successful refresh of revision 0. Nothing was written until the
                // first source change. setDependencyRefreshHandler() starts it.
                this.dependencySeedPending = true;
            }

            if (capabilities.historicalComparison) {
                this.attachHistoricalComparison(this.config.extensionContext, this.config.analysisSessionId, this.config.staticRoot);
            }

            if (capabilities.projectEvolution) {
                this.projectEvolutionService = new ProjectEvolutionService(
                    this.config.extensionContext,
                    this.config.analysisSessionId,
                    this.config.staticRoot,
                    this.gitAnalysisSourceCatalog ?? undefined,
                );
            }
            this.scheduleEvolutionSeed(this.config.staticRoot);
            this.agentFlow = wireAgentFlow(this.agentFlowWiring(capabilities.agentFlow, session, this.config.analysisSessionId, this.config.staticRoot));
            this.drillDown = wireDrillDown({
                enabled: capabilities.drillDown,
                session,
                sessionId: this.config.analysisSessionId,
                staticRoot: this.config.staticRoot,
                context: this.config.extensionContext,
                disposables: this.refreshCoordinatorDisposables,
                publish: (entity) => this.hooks.getRoom()?.upsertServerEntity(this.hooks.getRoomId(), { ...entity }),
                activate: async (mode) => {
                    await this.activateAnalysisViewMode(mode, mode === 'single' ? 'single.mapping' : 'drill-down');
                },
            });

            this.historyDrill = wireHistoryDrill({
                enabled: capabilities.drillDown,
                session,
                context: this.config.extensionContext,
                evolution: this.projectEvolutionService?.movie ?? null,
                comparison: this.historicalComparisonService?.comparison ?? null,
                publish: (entity) => this.hooks.getRoom()?.upsertServerEntity(this.hooks.getRoomId(), entity),
            });

            this.forecast = this.wireForecastFeature(capabilities.forecast, session, this.config.analysisSessionId, this.config.staticRoot);
            // Storms over the agent's city (#633): Agent Flow joins this forecast, no second model.
            linkAgentFlowForecast(this.agentFlow, this.forecast, this.refreshCoordinatorDisposables);
            // Alternative futures (#1006): an agent's alternatives of one change, as cities beside the base.
            this.futures = this.wireFuturesFeature(capabilities.futures, session, this.config.analysisSessionId, this.config.staticRoot);

            // Shared by every session-bound mode: publish analysis view-state
            // changes over the collaboration channel (no-op without a room).
            this.refreshCoordinatorDisposables.push(
                analysisRefreshCoordinator.onStateChanged(
                    this.config.analysisSessionId,
                    () => this.publishAnalysisViewState(),
                ),
            );
        }
    }

    /**
     * #610: a project-evolution movie is made once in the background, a while
     * after the analysis opens, when the folder has none yet: agents read its
     * frames (evolution/revision-N) without the person ever opening Project
     * evolution. It yields to the person: skipped while a movie is being made,
     * and cancelled when somebody generates one.
     */
    private scheduleEvolutionSeed(staticRoot: string): void {
        if (!this.projectEvolutionService) {
            return;
        }
        const timer = setTimeout(() => { void this.seedEvolution(staticRoot); }, EVOLUTION_SEED_DELAY_MS);
        timer.unref?.();
        this.refreshCoordinatorDisposables.push(() => clearTimeout(timer));
    }

    private async seedEvolution(staticRoot: string): Promise<void> {
        const service = this.projectEvolutionService;
        if (!service || service.isBusy() || await hasEvolutionMovie(staticRoot)) {
            return;
        }
        try {
            if ((await service.getAvailability()).enabled) {
                await analysisRefreshCoordinator.refreshMode(this.config.analysisSessionId ?? '', 'single');
                await service.generate({ mode: 'auto' }, () => undefined, { background: true });
            }
        } catch (error) {
            logger.debug(() => `[Code-XR][Evolution] background movie skipped: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** Agent Flow's slot on this server (agentFlowHostWiring.ts); a file analysis gets the reason instead. */
    private agentFlowWiring(enabled: boolean, target: AgentFlowWiringInput['target'], sessionId: string, staticRoot: string): AgentFlowWiringInput {
        return {
            enabled, target, sessionId, staticRoot,
            context: this.config.extensionContext,
            disposables: this.refreshCoordinatorDisposables,
            publish: (entity) => this.hooks.getRoom()?.upsertServerEntity(this.hooks.getRoomId(), { ...entity }),
            chatRoom: () => {
                const room = this.hooks.getRoom();
                return room ? {
                    getSharedEntity: (kind, id) => room.getServerEntity(this.hooks.getRoomId(), kind, id),
                    upsertSharedEntity: (entity) => room.upsertServerEntity(this.hooks.getRoomId(), entity),
                } : null;
            },
            activate: () => { void this.activateAnalysisViewMode('agent-flow', 'agent-flow'); },
        };
    }

    /** Code forecast's slot on this server (forecastHostWiring.ts); a file analysis gets the reason instead. */
    private wireForecastFeature(enabled: boolean, target: ForecastWiringInput['target'], sessionId: string, staticRoot: string): ForecastSlot {
        return wireForecast({
            enabled, target, sessionId, staticRoot,
            disposables: this.refreshCoordinatorDisposables,
            publish: (entity) => this.hooks.getRoom()?.upsertServerEntity(this.hooks.getRoomId(), { ...entity }),
        });
    }

    /** Alternative futures' slot on this server (futuresHostWiring.ts); a file analysis gets the reason instead. */
    private wireFuturesFeature(enabled: boolean, target: ForecastWiringInput['target'], sessionId: string, staticRoot: string): FuturesSlot {
        return wireFutures({
            enabled, target, sessionId, staticRoot,
            disposables: this.refreshCoordinatorDisposables,
            publish: (entity) => this.hooks.getRoom()?.upsertServerEntity(this.hooks.getRoomId(), { ...entity }),
        });
    }

    /**
     * The comparison service and its live link: working-copy edits refresh
     * the comparison while History is on screen (LivePanel always shows it);
     * a refresh skipped elsewhere runs on re-entry (HIST-4).
     */
    private attachHistoricalComparison(
        extensionContext: CoreContext,
        sessionId: string,
        staticRoot: string,
    ): void {
        this.historicalComparisonService = new HistoricalComparisonService(
            extensionContext,
            sessionId,
            staticRoot,
            this.gitAnalysisSourceCatalog ?? undefined,
        );
        this.analysisUpdateSubscription = analysisUpdateEvents.on((event) => {
            if (event.sessionId !== sessionId) {
                return;
            }
            if (this.isHistoricalViewActive()) {
                this.scheduleHistoricalComparisonRefresh();
            } else {
                this.historicalRefreshPendingOnEntry = this.historicalComparisonService?.hasLiveSource() ?? false;
            }
        });
        this.lastViewMode = analysisRefreshCoordinator.getViewState(sessionId).mode;
        this.refreshCoordinatorDisposables.push(
            analysisRefreshCoordinator.onStateChanged(sessionId, (view) => this.handleHistoricalViewChanged(view)),
        );
    }

    /**
     * Entering History runs a refresh skipped elsewhere (HIST-4); leaving it
     * cancels a comparison with no result yet, told like a Cancel (HIST-7).
     */
    public handleHistoricalViewChanged(view: AnalysisViewState): void {
        const previousMode = this.lastViewMode;
        this.lastViewMode = view.mode;
        if (view.mode === 'historical-compare') {
            if (this.historicalRefreshPendingOnEntry) {
                this.historicalRefreshPendingOnEntry = false;
                this.scheduleHistoricalComparisonRefresh();
            }
            return;
        }
        if (previousMode !== 'historical-compare' || !this.historicalComparisonService) {
            return;
        }
        const jobId = this.historicalComparisonService.getJobStatus()?.id ?? null;
        if (!this.historicalComparisonService.cancelComparisonWithoutResult()) {
            return;
        }
        this.hooks.getRoom()?.broadcastServerMessage(this.hooks.getRoomId(), {
            type: 'historical-comparison-cancelled',
            payload: { message: `${HISTORICAL_COMPARISON_CANCELLED_MESSAGE} You left History.`, jobId },
        });
    }

    /** Session id, valid whenever any feature service exists. */
    public get sessionId(): string {
        return this.config.analysisSessionId!;
    }

    public get hasSession(): boolean {
        return !!this.config.analysisSessionId;
    }

    /**
     * The dependency refresh work is implemented by the dependency bridge; it
     * registers here once constructed. The open-time seed is started here, not
     * in the constructor: a forced refresh runs its handler synchronously, so a
     * seed fired before this binding ran the placeholder and was marked applied
     * without writing dependency-graph.json (#614).
     */
    public setDependencyRefreshHandler(
        handler: (batch: AnalysisSourceChangeBatch) => Promise<void>,
    ): void {
        this.dependencyRefreshHandler = handler;
        if (this.dependencySeedPending && this.config.analysisSessionId) {
            this.dependencySeedPending = false;
            void analysisRefreshCoordinator.forceRefreshMode(this.config.analysisSessionId, 'dependency-graph');
        }
    }

    /** Feature availability, as reported in the collaboration descriptor. */
    public async getAnalysisAvailability(): Promise<AnalysisAvailabilitySnapshot> {
        return {
            historicalComparison: this.historicalComparisonService
                ? await this.historicalComparisonService.getAvailability()
                : {
                    enabled: false,
                    reason: 'Historical comparison is not available for this server.',
                },
            projectEvolution: this.projectEvolutionService
                ? await this.projectEvolutionService.getAvailability()
                : {
                    enabled: false,
                    reason: 'Project evolution is not available for this server.',
                },
            dependencyGraph: this.dependencyGraphService?.getAvailability() ?? {
                enabled: false,
                reason: 'Dependency analysis is not available for this server.',
            },
            agentFlow: agentFlowAvailability(this.agentFlow),
            drillDown: drillDownAvailability(this.drillDown),
            forecast: forecastAvailability(this.forecast),
            futures: futuresAvailability(this.futures),
        };
    }

    public changeAnalysisViewMode(
        mode: AnalysisViewMode,
        controllerView?: string,
    ): AnalysisViewState | null {
        if (!this.config.analysisSessionId) {
            return null;
        }
        return analysisRefreshCoordinator.changeActiveMode(
            this.config.analysisSessionId,
            mode,
            controllerView,
        );
    }

    public getAnalysisViewState(): AnalysisViewState | null {
        if (!this.config.analysisSessionId) {
            return null;
        }
        return analysisRefreshCoordinator.getViewState(this.config.analysisSessionId);
    }

    public updateAnalysisViewIfCurrent(
        expectedMode: AnalysisViewMode,
        expectedViewRevision: number,
        controllerView: string,
    ): AnalysisViewState | null {
        if (!this.config.analysisSessionId) {
            return null;
        }
        return analysisRefreshCoordinator.updateActiveViewIfCurrent(
            this.config.analysisSessionId,
            expectedMode,
            expectedViewRevision,
            controllerView,
        );
    }

    public async activateAnalysisViewMode(
        mode: Exclude<AnalysisViewMode, 'selection'>,
        controllerView: string,
    ): Promise<AnalysisViewState | null> {
        if (!this.config.analysisSessionId) {
            return null;
        }
        const snapshot = this.changeAnalysisViewMode(mode, controllerView);
        // Watcher reconciliation must never gate the collaboration reply: a
        // slow or stuck reconcile left dependency-graph-start unanswered
        // (total silence in the scene) while historical — which does not
        // await it — kept working. Run it in the background and log failures.
        void SessionWatcherManager.reconcileSession(this.config.analysisSessionId).catch((error) => {
            logger.warn('[Code-XR Fix][Server] Session watcher reconciliation failed:', error);
        });
        return snapshot;
    }

    public publishAnalysisViewState(): void {
        if (!this.config.analysisSessionId || !this.hooks.getRoom()) {
            return;
        }
        this.hooks.getRoom()!.upsertServerEntity(
            this.hooks.getRoomId(),
            analysisRefreshCoordinator.getViewState(this.config.analysisSessionId),
        );
    }

    public scheduleHistoricalComparisonRefresh(delayMs = HISTORICAL_REFRESH_DEBOUNCE_MS): void {
        if (!this.historicalComparisonService?.hasLiveSource()) {
            return;
        }
        this.historicalRefreshQueued = true;
        if (this.historicalRefreshTimer) {
            clearTimeout(this.historicalRefreshTimer);
        }
        this.historicalRefreshTimer = setTimeout(() => {
            this.historicalRefreshTimer = null;
            void this.refreshHistoricalComparison();
        }, delayMs);
    }

    /** LivePanel always shows the comparison; XR only while the room is in History. */
    private isHistoricalViewActive(): boolean {
        if (this.analysisMode === 'LivePanel') {
            return true;
        }
        return !!this.config.analysisSessionId
            && analysisRefreshCoordinator.getViewState(this.config.analysisSessionId).mode === 'historical-compare';
    }

    /**
     * Retries a failed live refresh with back-off, at most
     * HISTORICAL_REFRESH_MAX_ATTEMPTS times, and only while History is on
     * screen (HIST-1). It used to retry every 350 ms forever without a word.
     */
    private retryHistoricalRefresh(): boolean {
        if (!this.isHistoricalViewActive()) {
            this.historicalRefreshPendingOnEntry = true;
            return true;
        }
        this.historicalRefreshFailures += 1;
        if (this.historicalRefreshFailures >= HISTORICAL_REFRESH_MAX_ATTEMPTS) {
            return false;
        }
        this.scheduleHistoricalComparisonRefresh(
            HISTORICAL_REFRESH_DEBOUNCE_MS * (2 ** this.historicalRefreshFailures),
        );
        return true;
    }

    private async refreshHistoricalComparison(): Promise<void> {
        if (!this.historicalComparisonService || !this.historicalRefreshQueued) {
            return;
        }
        this.historicalRefreshQueued = false;
        if (this.historicalComparisonService.isBusy()) {
            // Another comparison is running: wait for it, without counting a failure.
            this.scheduleHistoricalComparisonRefresh(HISTORICAL_REFRESH_DEBOUNCE_MS * 2);
            return;
        }
        try {
            const result = await this.historicalComparisonService.refreshActiveComparison((progress) => {
                this.hooks.getRoom()?.broadcastServerMessage(this.hooks.getRoomId(), {
                    type: 'historical-comparison-progress',
                    payload: progress,
                });
            });
            this.historicalRefreshFailures = 0;
            if (result) {
                const drill = this.historyDrill['historical-compare'];
                if (drill) {
                    // The room may be inside a file of the comparison: it stays there, with the new code.
                    await drill.refresh();
                } else {
                    this.hooks.getRoom()?.upsertServerEntity(this.hooks.getRoomId(), {
                        entityKind: 'historical-comparison',
                        entityId: 'main',
                        mode: 'historical-compare',
                        result,
                    });
                }
                this.notifyLivePanelHistoricalUpdated(result.revision);
            }
        } catch (error) {
            if (error instanceof JobCancelledError && error.reason !== 'timeout') {
                // Stopped on purpose: no retry; the next edit refreshes again.
                this.historicalRefreshFailures = 0;
                this.notifyLivePanelHistoricalProgress({ state: 'cancelled', message: HISTORICAL_COMPARISON_CANCELLED_MESSAGE });
                return;
            }
            logger.error('[CodeXR][HistoricalComparison] Live refresh failed:', error);
            if (!this.retryHistoricalRefresh()) {
                this.stopHistoricalLiveRefresh(error);
            }
        }
    }

    /**
     * Gives up on the live link after repeated failures: the room and LivePanel
     * are told why, and the working-copy side stops following edits until a
     * new comparison is made.
     */
    private stopHistoricalLiveRefresh(error: unknown): void {
        this.historicalRefreshFailures = 0;
        this.historicalComparisonService?.suspendLiveRefresh();
        const message = describeHistoricalRefreshFailure(error);
        this.hooks.getRoom()?.broadcastServerMessage(this.hooks.getRoomId(), {
            type: 'historical-comparison-error',
            payload: { code: 'comparison-live-refresh-stopped', message },
        });
        this.notifyLivePanelHistoricalProgress({ state: 'error', message });
    }

    public notifyLivePanelHistoricalProgress(progress: HistoricalComparisonProgress): void {
        const channel = this.getLivePanelChannel();
        if (!channel) {
            return;
        }
        liveChannelHub.publish(channel, 'historical-progress', {
            sessionId: this.config.analysisSessionId,
            state: progress.state,
            message: progress.message,
            revision: progress.revision,
            jobId: progress.jobId,
        });
    }

    public notifyLivePanelHistoricalUpdated(revision?: number): void {
        const channel = this.getLivePanelChannel();
        if (!channel) {
            return;
        }
        liveChannelHub.publish(channel, 'historical-updated', {
            sessionId: this.config.analysisSessionId,
            // Not `revision`: that is the count of the channel, and the envelope wins.
            comparisonRevision: revision,
        });
    }

    /**
     * LivePanel pages have no collaboration room; feature updates reach them
     * over the live channel (/codexr-live), on the channel of the session this
     * server serves (channels are keyed by session id). Returns null for every other mode so the
     * notify helpers are safe to call anywhere.
     */
    private getLivePanelChannel(): string | null {
        if (this.analysisMode !== 'LivePanel') {
            return null;
        }
        return this.config.analysisSessionId || fileToServerMap.findFileByPort(this.config.port);
    }

    public notifyLivePanelDependencyUpdated(revision: number): void {
        // Delivered over the live channel so the page reloads the freshly
        // written dependency-graph.json (see getLivePanelChannel).
        const channel = this.getLivePanelChannel();
        if (!channel) {
            return;
        }
        liveChannelHub.publish(channel, 'dependency-updated', {
            sessionId: this.config.analysisSessionId,
            revision,
        });
    }

    /** Tear down subscriptions, timers and the feature services. */
    public dispose(): void {
        this.analysisUpdateSubscription?.();
        this.analysisUpdateSubscription = null;
        if (this.historicalRefreshTimer) {
            clearTimeout(this.historicalRefreshTimer);
            this.historicalRefreshTimer = null;
        }
        for (const dispose of this.refreshCoordinatorDisposables.splice(0)) {
            dispose();
        }
        if (this.config.analysisSessionId) {
            analysisRefreshCoordinator.disposeSession(this.config.analysisSessionId);
        }
        void this.historicalComparisonService?.dispose();
        this.historicalComparisonService = null;
        void this.projectEvolutionService?.dispose();
        this.projectEvolutionService = null;
        void this.gitAnalysisSourceCatalog?.dispose();
        this.gitAnalysisSourceCatalog = null;
        void this.dependencyGraphService?.dispose();
        this.dependencyGraphService = null;
        this.agentFlow = releaseAgentFlow(this.agentFlow);
        this.drillDown = releaseDrillDown(this.drillDown);
        this.historyDrill = releaseHistoryDrill(this.historyDrill);
        this.forecast = releaseForecast(this.forecast);
        this.futures = releaseFutures(this.futures);
    }
}
