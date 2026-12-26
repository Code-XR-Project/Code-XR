import { ANALYSIS_TYPES, type AnalysisServerFeature } from '../../analysis/launch/analysisTypes';
import type { AnalysisAvailabilitySnapshot } from '../collaboration/collaborationSessionApi';
import type { CollaborationApplicationMessageContext, CollaborationMessage } from '../collaboration/collaborationRoomServer';
import type { SharedEntityState } from '../collaboration/roomTypes';
import { getActiveServerRegistry } from '../registry/activeServerRegistry';
import type { ActiveServerRuntime } from '../registry/activeServerModel';

/**
 * #399 (CI7): switching a scene's analysis (classic, dependency graph,
 * historical comparison, project evolution, agent flow, code forecast) from the host, the
 * Code-XR IDE's side bar today and the extension later. Host-neutral: the
 * host names a server, and the server routes the very room message its
 * in-scene Analyses menu sends (`analysis-mode-activate`, or
 * `dependency-graph-start` for a graph not computed yet) through its own
 * AnalysisMessageRouter, as if the person had picked it in the scene. The
 * room's authoritative analysis view then moves every participant.
 */

/** One analysis a scene's Analyses menu offers, and whether it can open now. */
export interface SceneModeOption {
    id: string;
    label: string;
    enabled: boolean;
    /** Why it cannot open (no Git history, a file analysis...), when it cannot. */
    reason: string | null;
}

export interface SceneModes {
    /** The scene's current view (`selection` is the Analyses menu), or null before it has one. */
    active: string | null;
    modes: SceneModeOption[];
}

export type SceneModeResult = { ok: true } | { ok: false; message: string };

const AVAILABILITY_OF: Readonly<Record<AnalysisServerFeature, keyof AnalysisAvailabilitySnapshot>> = {
    dependencyGraph: 'dependencyGraph',
    historicalComparison: 'historicalComparison',
    projectEvolution: 'projectEvolution',
    agentFlow: 'agentFlow',
    drillDown: 'drillDown',
    forecast: 'forecast',
    futures: 'futures',
};

/** The sender a host-sent message carries: the server itself, as in its own entity updates. */
export const HOST_PEER_ID = 'server';

/** Reached from a building or a breadcrumb, never from the Analyses menu (analysisTypes.ts). */
const NOT_IN_MENU: ReadonlySet<string> = new Set(['drill-down']);

/**
 * The analyses the in-scene menu offers on a surface (`XR`, `LivePanel`),
 * in the menu's order, each with the server's availability.
 */
export function sceneModeOptions(surface: string | undefined, availability: AnalysisAvailabilitySnapshot): SceneModeOption[] {
    return ANALYSIS_TYPES
        .filter((type) => !NOT_IN_MENU.has(type.id) && (type.surfaces as ReadonlyArray<string>).includes(surface ?? ''))
        .map((type) => {
            const feature = type.serverFeature ? availability[AVAILABILITY_OF[type.serverFeature]] : null;
            const enabled = feature ? feature.enabled : true;
            return { id: type.id, label: type.label, enabled, reason: enabled ? null : feature?.reason ?? 'Not available for this analysis.' };
        });
}

/**
 * The room message the in-scene menu sends to open `mode`: a dependency graph
 * with no dataset yet is started (the server computes it, then opens it),
 * every other analysis is activated.
 */
export function sceneModeMessage(mode: string, dependencyDatasetReady: boolean): CollaborationMessage {
    const base = { peerId: HOST_PEER_ID, entityKind: '', entityId: '' };
    if (mode === 'dependency-graph' && !dependencyDatasetReady) {
        return { ...base, type: 'dependency-graph-start', payload: {} };
    }
    return { ...base, type: 'analysis-mode-activate', payload: { mode } };
}

/** Where a host-sent message's effects go: the room, and the replies meant for its sender. */
export interface HostRoomPort {
    upsertServerEntity(roomId: string, entity: SharedEntityState): void;
    broadcastServerMessage(roomId: string, payload: Record<string, unknown>): void;
}

/**
 * The context a message the host sends on its own behalf runs in: it acts
 * as the host on this machine, its shared-entity writes are the server's,
 * and what the router would reply to its sender is collected in `replies`.
 */
export function hostMessageContext(room: HostRoomPort, roomId: string, replies: Record<string, unknown>[]): CollaborationApplicationMessageContext {
    return {
        peerId: HOST_PEER_ID,
        roomId,
        local: true,
        role: 'host',
        send: (payload) => {
            replies.push(payload);
        },
        broadcast: (payload) => room.broadcastServerMessage(roomId, payload),
        // The host itself has no view in the room: the others are everybody.
        broadcastToOthers: (payload) => room.broadcastServerMessage(roomId, payload),
        senderName: () => '',
        getSharedEntity: () => null,
        upsertSharedEntity: (entity) => room.upsertServerEntity(roomId, entity),
        removeSharedEntity: () => undefined,
        welcomeOnce: () => null,
    };
}

/** The first error the router answered with (`dependency-graph-error`, `error`), as a message. */
export function replyError(replies: readonly Record<string, unknown>[]): string | null {
    for (const reply of replies) {
        const type = typeof reply.type === 'string' ? reply.type : '';
        if (type === 'error' || type.endsWith('-error')) {
            const payload = reply.payload as { message?: unknown } | undefined;
            return typeof payload?.message === 'string' && payload.message ? payload.message : 'The scene refused the change.';
        }
    }
    return null;
}

/**
 * Switches a scene through its server's own room routing (`dispatch`), after
 * checking the mode is one its menu offers now. The server's port, so the
 * rule is tested without a server.
 */
export async function switchSceneMode(
    port: {
        modes(): Promise<SceneModes>;
        dependencyDatasetReady(): boolean;
        dispatch(message: CollaborationMessage, replies: Record<string, unknown>[]): Promise<boolean>;
    },
    mode: string,
): Promise<SceneModeResult> {
    const option = (await port.modes()).modes.find((candidate) => candidate.id === mode);
    if (!option) {
        return { ok: false, message: 'This scene does not offer that analysis.' };
    }
    if (!option.enabled) {
        return { ok: false, message: option.reason ?? `${option.label} is not available here.` };
    }
    const replies: Record<string, unknown>[] = [];
    const handled = await port.dispatch(sceneModeMessage(mode, port.dependencyDatasetReady()), replies);
    const error = replyError(replies);
    if (error) {
        return { ok: false, message: error };
    }
    return handled ? { ok: true } : { ok: false, message: `${option.label} is not available here.` };
}

function runtimeOf(serverId: string): ActiveServerRuntime | undefined {
    const server = getActiveServerRegistry().getServer(serverId);
    return server?.status === 'running' ? server.serverInstance : undefined;
}

/** The analyses a running server's scene offers, or null when it offers none (no analysis, not running). */
export async function sceneModesOf(serverId: string): Promise<SceneModes | null> {
    const runtime = runtimeOf(serverId);
    return typeof runtime?.getAnalysisModes === 'function' ? runtime.getAnalysisModes() : null;
}

/** Switches a running server's scene to `mode`, for everyone in its room. */
export async function activateSceneMode(serverId: string, mode: string): Promise<SceneModeResult> {
    const runtime = runtimeOf(serverId);
    if (typeof runtime?.activateAnalysisMode !== 'function') {
        return { ok: false, message: 'This server shows no analysis scene.' };
    }
    return runtime.activateAnalysisMode(mode);
}
