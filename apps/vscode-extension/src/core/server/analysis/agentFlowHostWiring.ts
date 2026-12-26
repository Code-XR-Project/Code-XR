/**
 * Agent Flow on an analysis server (#319): its sources are the agent sessions
 * of the analysed folder, its dataset lives under the static root, and its
 * entity is published to the room on every change. A file analysis has no
 * city for an agent to move through, so it gets the reason instead.
 *
 * Kept out of AnalysisFeatureHost so the host only holds one slot for the mode.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AgentFlowService, registerAgentFlowController, type AgentFlowForecastSource, type AgentFlowFunctionProvider } from '../../agent-flow/agentFlowService';
import type { ForecastService } from '../../forecast/forecastService';
import type { AgentFlowEntity, AgentFlowFileFunctions } from '../../agent-flow/agentFlowModels';
import { analysisRefreshCoordinator } from '../../analysis/refresh/analysisRefreshCoordinator';
import { ExecutePython } from '../../analysis/python/executePython';
import { runInBatches } from '../../metrics/fileVersionMeasure';
import { parseFunctionMetrics } from '../../metrics/functionMetrics';
import type { AgentChatRoom } from './agentChatLog';
import { followChatInPanel } from './followedChat';
import type { CoreContext } from '../../host/hostPaths';

export interface AgentFlowSlot {
    readonly service: AgentFlowService | null;
    readonly reason: string;
}

export const AGENT_FLOW_NOT_ATTACHED: AgentFlowSlot = Object.freeze({
    service: null,
    reason: 'Agent flow is not available for this server.',
});

export interface AgentFlowWiringInput {
    /** False when the server's capabilities leave Agent Flow out. */
    readonly enabled: boolean;
    /** The analysed target; none for a server without a session. */
    readonly target: { readonly targetType: string; readonly targetPath: string } | null | undefined;
    readonly sessionId: string;
    readonly staticRoot: string;
    /** Upserts the entity into the room (no-op without one). */
    readonly publish: (entity: AgentFlowEntity) => void;
    /** The room's conversation with the AI (#1224), or null while there is no room. */
    readonly chatRoom?: () => AgentChatRoom | null;
    /** Switches the scenes of this server to the agent-flow mode. */
    readonly activate: () => void;
    /** Where the wiring's disposers go (the host's refresh disposables). */
    readonly disposables: Array<() => void>;
    /** Runs the backend's functions mode (the floors); without it buildings have none. */
    readonly context?: CoreContext;
}

export function toFloorFunctions(payload: unknown): AgentFlowFileFunctions[] {
    // A file the analyzer could not read (held open by the agent on Windows, a
    // parse error) answers status 'error' with no functions: it says nothing
    // about the file's functions, so it must not replace the ones known (#465).
    const readable = Array.isArray(payload)
        ? payload.filter((entry) => !(entry && typeof entry === 'object' && (entry as { status?: unknown }).status === 'error'))
        : payload;
    return parseFunctionMetrics(readable).map((file) => ({
        path: file.path,
        functions: file.functions.map((fn) => ({ name: fn.name, lineStart: fn.lineStart, lineEnd: fn.lineEnd })),
    }));
}

/**
 * The floors' functions from the Python backend (`--mode functions`): the
 * whole folder once when a session opens, then only the files the agent
 * wrote and those that changed after each re-analysis. Host-neutral: the IDE runs the same core.
 */
export function createPythonFunctionProvider(
    root: string,
    backend: () => Pick<ExecutePython, 'executeFunctionMetrics' | 'executeFunctionMetricsForFiles'>,
): AgentFlowFunctionProvider {
    return async (paths) => {
        const python = backend();
        if (paths === null) {
            return toFloorFunctions(await python.executeFunctionMetrics(root, 'directory', root));
        }
        // Gone from disk: no functions (its floors come down). A file that cannot be read has no answer (they stay).
        const there = (rel: string): boolean => fs.existsSync(path.join(root, rel));
        const gone = paths.filter((rel) => !there(rel)).map((rel) => ({ path: rel, functions: [] }));
        const files = paths.filter(there).map((rel) => path.join(root, rel));
        const payload = await runInBatches(root, files, (target, batch) => python.executeFunctionMetricsForFiles(target, batch));
        return [...gone, ...toFloorFunctions(payload)];
    };
}

export function wireAgentFlow(input: AgentFlowWiringInput): AgentFlowSlot {
    if (!input.enabled || !input.target) {
        return AGENT_FLOW_NOT_ATTACHED;
    }
    if (input.target.targetType === 'file') {
        return { service: null, reason: 'Agent flow needs a folder or project analysis.' };
    }
    const root = input.target.targetPath;
    const { context } = input;
    const service = new AgentFlowService({
        root,
        staticRoot: input.staticRoot,
        functions: context ? createPythonFunctionProvider(root, () => new ExecutePython(context)) : undefined,
    });
    input.disposables.push(
        service.onEntity((entity) => {
            analysisRefreshCoordinator.setSnapshotAvailable(input.sessionId, 'agent-flow', typeof entity.datasetUrl === 'string');
            input.publish(entity);
        }),
        analysisRefreshCoordinator.registerHandler(input.sessionId, 'agent-flow', async ({ changedFiles, addedFiles, removedFiles }) => {
            // Its dataset is made from data.json, which only the classic refresh writes.
            await analysisRefreshCoordinator.refreshMode(input.sessionId, 'single');
            service.requestRefresh([...changedFiles, ...addedFiles, ...removedFiles]);
        }),
        followChatInPanel(service, () => input.chatRoom?.() ?? null),
        registerAgentFlowController({ service, activate: input.activate }),
    );
    return { service, reason: '' };
}

/** The `agentFlow` entry of the server's availability snapshot. */
export function agentFlowAvailability(slot: AgentFlowSlot): { enabled: boolean; reason: string | null } {
    return slot.service ? { enabled: true, reason: null } : { enabled: false, reason: slot.reason };
}

/** Disposes the slot's service and returns the empty slot. */
export function releaseAgentFlow(slot: AgentFlowSlot): AgentFlowSlot {
    slot.service?.dispose();
    return AGENT_FLOW_NOT_ATTACHED;
}

/**
 * Code Forecast as Agent Flow reads it (#633): the service's entity and
 * last dataset; `ensure` starts the first computation in the background
 * (never a forced recompute: that stays the forecast bridge's local-only
 * request), once, and an error is not retried behind the person's back.
 */
export function agentFlowForecastSource(service: ForecastService): AgentFlowForecastSource {
    return {
        state: () => {
            const entity = service.getEntity();
            return { status: entity.status, message: entity.message, dataset: service.getDataset() };
        },
        ensure: () => {
            if (service.getEntity().status === 'idle' && !service.isBusy()) {
                void service.run().catch(() => undefined);
            }
        },
        onChange: (listener) => service.onEntity(() => listener()),
    };
}

/** Joins the server's forecast to its Agent Flow datasets; a no-op when either is missing. */
export function linkAgentFlowForecast(agentFlow: AgentFlowSlot, forecast: { readonly service: ForecastService | null }, disposables: Array<() => void>): void {
    const flow = agentFlow.service;
    if (!flow || !forecast.service) { return; }
    flow.setForecastSource(agentFlowForecastSource(forecast.service));
    disposables.push(() => flow.setForecastSource(null));
}
