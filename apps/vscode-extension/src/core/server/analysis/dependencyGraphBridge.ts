import * as http from 'http';
import {
    CollaborationApplicationMessageContext,
    CollaborationMessage,
    CollaborationRoomServer,
} from '../collaboration/collaborationRoomServer';
import { AnalysisSourceChangeBatch, analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';
import { sendErrorResponse, sendJsonResponse } from '../http/httpRespond';
import { AnalysisFeatureHost } from './analysisFeatureHost';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('DEPENDENCY_GRAPH_BRIDGE');

// Vocabularies a dependency-graph-settings message may write into the shared
// room entity; anything else is dropped. Immutable, so built once per module.
const allowedLayouts = new Set(['force-3d', 'hierarchical', 'metric-space']);
const allowedRelations = new Set([
    'import', 'include', 'require', 'inheritance', 'implementation', 'call', 'contains',
]);
const allowedMetrics = new Set([
    'degree', 'fanIn', 'fanOut', 'totalLines', 'relationCount',
    'cycleSize', 'language',
]);
const allowedEdgeEncodings = new Set([
    'relation-type', 'intensity-color', 'intensity-width', 'intensity-combined',
]);
// Flow-particle preferences are room-shared; ids mirror the runtime's
// FLOW_SIZE_OPTIONS / FLOW_SPEED_OPTIONS catalogues.
const allowedFlowSizes = new Set(['s', 'm', 'l', 'xl']);
const allowedFlowSpeeds = new Set(['x05', 'x1', 'x2', 'x3']);

/**
 * The scope a settings message asks for, or null when it is not a safe
 * relative directory/file path: backslashes become slashes, then absolute
 * paths, `..` segments and paths over 1024 characters are refused.
 */
function sanitizeDependencyScope(
    requested: unknown,
): { kind: 'directory' | 'file'; relativePath: string } | null {
    if (!requested || typeof requested !== 'object') {
        return null;
    }
    const requestedScope = requested as Record<string, unknown>;
    if (requestedScope.kind !== 'directory' && requestedScope.kind !== 'file') {
        return null;
    }
    if (typeof requestedScope.relativePath !== 'string') {
        return null;
    }
    const relativePath = requestedScope.relativePath.replace(/\\/g, '/');
    return isSafeRelativePath(relativePath)
        ? { kind: requestedScope.kind, relativePath }
        : null;
}

function isSafeRelativePath(relativePath: string): boolean {
    return relativePath.length <= 1024
        && !relativePath.startsWith('/')
        && !relativePath.split('/').includes('..');
}

/** `{ [field]: value }` when String(value) is in the vocabulary, else `{}`. */
function pickAllowed(field: string, value: unknown, allowed: ReadonlySet<string>): Record<string, unknown> {
    return allowed.has(String(value)) ? { [field]: value } : {};
}

// The room entity a dependency-graph-start writes when the room has no
// earlier value for a field. Copied on every use: an entity never shares
// these objects with another start.
const DEFAULT_RELATION_FILTERS: Readonly<Record<string, boolean>> = {
    import: true,
    include: true,
    require: true,
    inheritance: true,
    implementation: true,
    call: false,
    contains: true,
};
const DEFAULT_MAPPING: Readonly<Record<string, string>> = {
    size: 'degree',
    height: 'fanIn',
    color: 'language',
    x: 'fanOut',
    z: 'fanIn',
};

/**
 * The persisted settings of the graph of a room: each field the room
 * already holds (truthy; `showExternal` when boolean) wins over its default.
 * The scalar defaults mirror the runtime's FLOW_DEFAULTS and layout catalogue.
 * The initial scope is read only when the room holds none.
 */
function restoreDependencyEntityState(
    existingDependencyState: Record<string, unknown> | null | undefined,
    getInitialScope: () => { kind: 'file' | 'directory'; relativePath: string },
): Record<string, unknown> {
    return {
        layout: existingDependencyState?.layout || 'force-3d',
        showExternal: typeof existingDependencyState?.showExternal === 'boolean'
            ? existingDependencyState.showExternal
            : false,
        edgeEncoding: existingDependencyState?.edgeEncoding || 'relation-type',
        flowSize: existingDependencyState?.flowSize || 'm',
        flowSpeed: existingDependencyState?.flowSpeed || 'x1',
        relationFilters: existingDependencyState?.relationFilters || { ...DEFAULT_RELATION_FILTERS },
        mapping: existingDependencyState?.mapping || { ...DEFAULT_MAPPING },
        scope: existingDependencyState?.scope || { ...getInitialScope() },
    };
}

/**
 * How often a graph that is still being made says so again: the scene takes
 * 20 seconds of silence as "did not respond", and a project of thousands of
 * files needs longer than that between two steps.
 */
const PROGRESS_REPEAT_MS = 8_000;

/** Room access shared by every analysis bridge. */
export interface AnalysisBridgeRoomHooks {
    getRoom(): CollaborationRoomServer | null;
    getRoomId(): string;
}

/**
 * Dependency-graph feature bridge: the room messages that configure and start
 * the graph, the LivePanel REST summary, and the incremental refresh handler
 * the coordinator drives on every source change.
 */
export class DependencyGraphBridge {
    constructor(
        private readonly host: AnalysisFeatureHost,
        private readonly room: AnalysisBridgeRoomHooks,
    ) {
        this.host.setDependencyRefreshHandler((batch) => this.refreshDependencyGraph(batch));
    }

    /** The service lives on the host; null when the mode has no dependency graph. */
    private get dependencyGraphService() {
        return this.host.dependencyGraphService;
    }

    /**
     * LivePanel-only REST endpoint: generates/refreshes the dependency graph for the
     * active directory/project session and returns the raw dataset. Rankings, cycle
     * grouping, and breakdowns are derived client-side (see directoryAnalysismain.js).
     */
    public async handleDependencyGraphSummary(
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): Promise<void> {
        if (req.method !== 'POST') {
            sendErrorResponse(res, 405, 'Method not allowed');
            return;
        }
        if (!this.dependencyGraphService) {
            sendErrorResponse(res, 404, 'Dependency graph service is not available for this session.');
            return;
        }
        const availability = this.dependencyGraphService.getAvailability();
        if (!availability.enabled) {
            sendErrorResponse(res, 400, availability.reason || 'Dependency graph is not available.');
            return;
        }
        const scope = this.dependencyGraphService.getInitialScope();
        if (scope.kind !== 'directory') {
            sendErrorResponse(
                res,
                400,
                'Dependency graph summary is only available for directory or project LivePanel analyses.',
            );
            return;
        }
        try {
            // One that is already running is joined: every server makes the graph as it opens.
            const dataset = await this.dependencyGraphService.analyze();
            sendJsonResponse(res, 200, dataset);
        } catch (error) {
            sendErrorResponse(
                res,
                500,
                error instanceof Error ? error.message : 'Dependency graph analysis failed.',
            );
        }
    }

    public handleDependencyGraphSettingsMessage(
        messageContext: CollaborationApplicationMessageContext,
        message: CollaborationMessage,
    ): boolean {
        const payload = message.payload || {};
        const scope = sanitizeDependencyScope(payload.scope);
        const relationFilters = Object.fromEntries(
            Object.entries(payload.relationFilters || {})
                .filter(([key, value]) => allowedRelations.has(key) && typeof value === 'boolean'),
        );
        const mapping = Object.fromEntries(
            Object.entries(payload.mapping || {})
                .filter(([, value]) => allowedMetrics.has(String(value))),
        );
        const before = this.room.getRoom()?.getServerEntity(this.room.getRoomId(), 'dependency-graph', 'main');
        messageContext.upsertSharedEntity({
            entityKind: 'dependency-graph',
            entityId: 'main',
            ...pickAllowed('layout', payload.layout, allowedLayouts),
            ...(typeof payload.showExternal === 'boolean' ? { showExternal: payload.showExternal } : {}),
            ...pickAllowed('edgeEncoding', payload.edgeEncoding, allowedEdgeEncodings),
            ...pickAllowed('flowSize', payload.flowSize, allowedFlowSizes),
            ...pickAllowed('flowSpeed', payload.flowSpeed, allowedFlowSpeeds),
            ...(Object.keys(relationFilters).length ? { relationFilters: { ...(before?.relationFilters as object | undefined), ...relationFilters } } : {}),
            ...(Object.keys(mapping).length ? { mapping: { ...(before?.mapping as object | undefined), ...mapping } } : {}),
            ...this.scopeWithItsDataset(scope),
        });
        return true;
    }

    /**
     * A scope only ever enters the room together with the dataset that draws
     * it (DEPGRAPH-4): a folder takes the project dataset, a file takes its own
     * file dataset. A file the room has no dataset for is not accepted here;
     * the client asks for it with dependency-file-scope-request instead, or a
     * reload, a late joiner or another participant got an empty table.
     */
    private scopeWithItsDataset(
        scope: { kind: 'directory' | 'file'; relativePath: string } | null,
    ): Record<string, unknown> {
        if (!scope) {
            return {};
        }
        const entity = this.room.getRoom()?.getServerEntity(this.room.getRoomId(), 'dependency-graph', 'main');
        const projectDatasetUrl = typeof entity?.projectDatasetUrl === 'string' ? entity.projectDatasetUrl : '';
        if (scope.kind === 'directory') {
            return projectDatasetUrl ? { scope, datasetUrl: projectDatasetUrl } : { scope };
        }
        const fileDatasetUrl = typeof entity?.fileDatasetUrl === 'string' ? entity.fileDatasetUrl : '';
        return fileDatasetUrl && entity?.fileDatasetPath === scope.relativePath
            ? { scope, datasetUrl: fileDatasetUrl }
            : {};
    }

    public async handleDependencyFileScopeRequestMessage(
        messageContext: CollaborationApplicationMessageContext,
        message: CollaborationMessage,
    ): Promise<boolean> {
        if (!this.dependencyGraphService) {
            return false;
        }
        try {
            const relativePath = String(message.payload?.relativePath || '');
            const dataset = await this.dependencyGraphService.analyzeFileScope(
                relativePath,
                (progressMessage) => messageContext.send({
                    type: 'dependency-graph-progress',
                    payload: { message: progressMessage },
                }),
            );
            const fileDatasetUrl = `/dependencies/dependency-scope-${dataset.revision}.json`;
            const filePath = dataset.targetRelativePath || relativePath;
            // projectDatasetUrl is kept by the merge: the way back up needs it.
            messageContext.upsertSharedEntity({
                entityKind: 'dependency-graph',
                entityId: 'main',
                mode: 'dependency-graph',
                status: 'ready',
                message: 'File dependency scope ready.',
                datasetUrl: fileDatasetUrl,
                fileDatasetUrl,
                fileDatasetPath: filePath,
                revision: dataset.revision,
                scope: { kind: 'file', relativePath: filePath },
            });
        } catch (error) {
            messageContext.send({
                type: 'dependency-graph-error',
                payload: { message: error instanceof Error ? error.message : String(error) },
            });
        }
        return true;
    }

    public async handleDependencyGraphStartMessage(
        messageContext: CollaborationApplicationMessageContext,
        message: CollaborationMessage,
    ): Promise<boolean> {
        const dependencyGraphService = this.acceptDependencyGraphStart(messageContext);
        if (!dependencyGraphService) {
            return true;
        }
        const existingDependencyState = this.room.getRoom()?.getServerEntity(
            this.room.getRoomId(),
            'dependency-graph',
            'main',
        );
        const hasCachedDataset = typeof existingDependencyState?.datasetUrl === 'string'
            && existingDependencyState.datasetUrl.length > 0;
        const forceFullRefresh = message.payload?.forceFull === true;
        const restoring = hasCachedDataset && !forceFullRefresh;
        logger.debug(() => `[Code-XR Fix][Server] dependency-graph-start accepted (cached: ${hasCachedDataset}, forceFull: ${forceFullRefresh})`);
        analysisRefreshCoordinator.setSnapshotAvailable(
            this.host.sessionId,
            'dependency-graph',
            hasCachedDataset,
        );
        await this.host.activateAnalysisViewMode('dependency-graph', 'dependency.settings');
        messageContext.upsertSharedEntity({
            entityKind: 'dependency-graph',
            entityId: 'main',
            mode: 'dependency-graph',
            status: restoring ? 'ready' : 'analyzing',
            message: restoring
                ? 'Restoring dependency graph...'
                : 'Scanning project dependencies...',
            ...restoreDependencyEntityState(
                existingDependencyState,
                () => dependencyGraphService.getInitialScope(),
            ),
        });
        if (!restoring) {
            logger.debug('[Code-XR Fix][Server] dependency-graph refresh requested for session', this.host.sessionId);
            analysisRefreshCoordinator.requestRefresh(
                this.host.sessionId,
                'dependency-graph',
            );
        }
        return true;
    }

    /**
     * The service when a dependency-graph-start may run; otherwise the
     * requester gets the reason (no service, unavailable) and null. One while
     * the graph is being made (every server makes it as it opens, #610) is a
     * start like any other: it waits for that run, which publishes "ready".
     */
    private acceptDependencyGraphStart(
        messageContext: CollaborationApplicationMessageContext,
    ): NonNullable<AnalysisFeatureHost['dependencyGraphService']> | null {
        if (!this.dependencyGraphService) {
            // Answer instead of silently dropping: the scene shows the reason
            // and the extension host log names the misconfiguration.
            logger.warn(`[Code-XR Fix][Server] dependency-graph-start received but no dependency service is attached (mode: ${this.host.analysisMode})`);
            messageContext.send({
                type: 'dependency-graph-error',
                payload: { message: 'Dependency analysis is not attached to this analysis server.' },
            });
            return null;
        }
        const availability = this.dependencyGraphService.getAvailability();
        if (!availability.enabled) {
            messageContext.send({
                type: 'dependency-graph-error',
                payload: { message: availability.reason },
            });
            return null;
        }
        return this.dependencyGraphService;
    }

    /**
     * Coordinator handler: incremental re-analysis from a source change batch,
     * republishing the room entity (re-deriving a file scope when the room is
     * scoped to one file) and pushing the LivePanel its update over the live channel.
     */
    private async refreshDependencyGraph(batch: AnalysisSourceChangeBatch): Promise<void> {
        if (!this.dependencyGraphService) {
            return;
        }
        const service = this.dependencyGraphService;
        logger.debug(() => `[Code-XR Fix][Server] dependency analysis starting (revision ${batch.sourceRevision})`);
        const progress = this.startProgress();
        try {
            this.room.getRoom()?.upsertServerEntity(this.room.getRoomId(), {
                entityKind: 'dependency-graph',
                entityId: 'main',
                status: 'analyzing',
                message: 'Refreshing changed project dependencies...',
            });
            const dataset = await this.dependencyGraphService.analyze({
                sourceRevision: batch.sourceRevision,
                changedFiles: batch.changedFiles,
                addedFiles: batch.addedFiles,
                removedFiles: batch.removedFiles,
                forceFullScan: batch.forceRefresh || !this.dependencyGraphService.hasGeneratedDataset(),
            }, progress.tell);
            this.host.agentFlow.service?.dependenciesChanged();
            const currentEntity = this.room.getRoom()?.getServerEntity(
                this.room.getRoomId(),
                'dependency-graph',
                'main',
            );
            const currentScope = currentEntity?.scope && typeof currentEntity.scope === 'object'
                ? currentEntity.scope as Record<string, unknown>
                : null;
            if (
                dataset.targetType === 'directory'
                && currentScope?.kind === 'file'
                && typeof currentScope.relativePath === 'string'
            ) {
                await this.publishFileScopeRefresh(dataset, currentScope.relativePath);
                return;
            }
            this.room.getRoom()?.upsertServerEntity(this.room.getRoomId(), {
                entityKind: 'dependency-graph',
                entityId: 'main',
                mode: 'dependency-graph',
                status: 'ready',
                message: 'Dependency graph refreshed.',
                datasetUrl: `/dependencies/dependency-graph-${dataset.revision}.json`,
                // Both URLs travel with the scope (DEPGRAPH-4); a file dataset
                // from before this revision is stale (DEPGRAPH-8).
                projectDatasetUrl: `/dependencies/dependency-graph-${dataset.revision}.json`,
                fileDatasetUrl: '',
                fileDatasetPath: '',
                revision: dataset.revision,
                sourceRevision: dataset.sourceRevision,
                // The graph is made as the server opens, before anybody starts the
                // mode: the scene draws it as it is, and without a scope the graph
                // of one file is drawn as an empty folder.
                ...restoreDependencyEntityState(currentEntity, () => service.getInitialScope()),
            });
            this.host.notifyLivePanelDependencyUpdated(dataset.revision);
        } catch (error) {
            logger.error('[Code-XR Fix][Server] dependency analysis failed:', error);
            this.room.getRoom()?.upsertServerEntity(this.room.getRoomId(), {
                entityKind: 'dependency-graph',
                entityId: 'main',
                status: 'error',
                message: error instanceof Error ? error.message : String(error),
            });
            this.room.getRoom()?.broadcastServerMessage(this.room.getRoomId(), {
                type: 'dependency-graph-error',
                payload: { message: error instanceof Error ? error.message : String(error) },
            });
            throw error;
        } finally {
            progress.stop();
        }
    }

    /** Tells the room each step of an analysis, and the last one again until it stops. */
    private startProgress(): { tell: (message: string) => void; stop: () => void } {
        let last = 'Refreshing changed project dependencies...';
        const broadcast = (): void => this.room.getRoom()?.broadcastServerMessage(this.room.getRoomId(), {
            type: 'dependency-graph-progress',
            payload: { message: last },
        });
        const repeat = setInterval(broadcast, PROGRESS_REPEAT_MS);
        return {
            tell: (message) => {
                last = message;
                broadcast();
            },
            stop: () => clearInterval(repeat),
        };
    }

    /** Re-derives the room's file scope after a project refresh, both URLs with it. */
    private async publishFileScopeRefresh(
        dataset: { revision: number; sourceRevision?: number },
        relativePath: string,
    ): Promise<void> {
        if (!this.dependencyGraphService) {
            return;
        }
        const fileDataset = await this.dependencyGraphService.analyzeFileScope(relativePath);
        const fileDatasetUrl = `/dependencies/dependency-scope-${fileDataset.revision}.json`;
        const filePath = fileDataset.targetRelativePath || relativePath;
        this.room.getRoom()?.upsertServerEntity(this.room.getRoomId(), {
            entityKind: 'dependency-graph',
            entityId: 'main',
            mode: 'dependency-graph',
            status: 'ready',
            message: 'File dependencies refreshed.',
            datasetUrl: fileDatasetUrl,
            fileDatasetUrl,
            fileDatasetPath: filePath,
            projectDatasetUrl: `/dependencies/dependency-graph-${dataset.revision}.json`,
            revision: fileDataset.revision,
            sourceRevision: dataset.sourceRevision,
            scope: { kind: 'file', relativePath: filePath },
        });
    }
}
