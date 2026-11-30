import { getActiveServerRegistry } from '../../server/registry/activeServerRegistry';
import type { ActiveServer } from '../../server/registry/activeServerModel';
import { ServerControl } from '../../server/serverControl';
import { LaunchControl } from '../launch/launchControl';
import { SessionWatcherManager } from '../watchers/sessionWatcherManager';
import type { AnalysisMode, AnalysisStatus, TargetType, UnifiedAnalysisSession } from './analysisSession';
import { UnifiedSessionRegistry } from './sessionRegistry';

/**
 * #399 (CI7): the analyses a host lists as running, and closing one.
 * Host-neutral: the Code-XR IDE's side bar today, the extension later.
 */

/** One analysis session that is not closed, as a host lists it. */
export interface ActiveAnalysisSummary {
    id: string;
    /** The analysed folder or file's own name. */
    name: string;
    targetPath: string;
    targetType: TargetType;
    analysisMode: AnalysisMode;
    isDeep: boolean;
    status: AnalysisStatus;
    /** Epoch milliseconds. */
    startedAt: number;
    /** The running server that serves it, if any. */
    serverId: string | null;
    url: string | null;
    error: string | null;
}

/** The running server that serves a session: named in its registration, else by the session's own record. */
export function serverOfSession(session: Pick<UnifiedAnalysisSession, 'id' | 'serverId'>, servers: readonly ActiveServer[]): ActiveServer | undefined {
    return servers.find((server) => server.status === 'running' && server.metadata?.sessionId === session.id)
        ?? servers.find((server) => server.status === 'running' && session.serverId !== undefined && server.id === session.serverId);
}

/** Every session that is not closed (an error stays listed, so it can be closed), newest first. */
export function activeAnalyses(sessions: readonly UnifiedAnalysisSession[], servers: readonly ActiveServer[]): ActiveAnalysisSummary[] {
    return sessions
        .filter((session) => session.status !== 'closed')
        .map((session) => {
            const server = serverOfSession(session, servers);
            return {
                id: session.id,
                name: session.targetName,
                targetPath: session.targetPath,
                targetType: session.targetType,
                analysisMode: session.analysisMode,
                isDeep: session.isDeep,
                status: session.status,
                startedAt: new Date(session.startTime).getTime(),
                serverId: server?.id ?? null,
                url: server?.url ?? null,
                error: session.error ?? null,
            };
        })
        .sort((a, b) => b.startedAt - a.startedAt);
}

/** The running analyses of this process. */
export function listActiveAnalyses(): ActiveAnalysisSummary[] {
    return activeAnalyses(UnifiedSessionRegistry.getInstance(null).getAllSessions(), getActiveServerRegistry().getServersByStatus('running'));
}

/**
 * Closes an analysis, as the extension's Active Analyses view does: a launch
 * still in progress is aborted (LAUNCHER-7), its server stops, its watcher
 * stops and the session closes. `stopServer` lets a host stop the server its
 * own way (its tunnel, its scene). False when the session is gone or its
 * server would not stop.
 */
export async function closeActiveAnalysis(
    sessionId: string,
    stopServer: (serverId: string) => Promise<boolean> = (serverId) => ServerControl.stopServer(serverId, { silent: true }),
): Promise<boolean> {
    const registry = UnifiedSessionRegistry.getInstance(null);
    const session = registry.getSession(sessionId);
    if (!session || session.status === 'closed') {
        return false;
    }
    const server = serverOfSession(session, getActiveServerRegistry().getServersByStatus('running'));
    await LaunchControl.getInstance().close(sessionId);
    if (server && !await stopServer(server.id)) {
        return false;
    }
    await SessionWatcherManager.stopSession(sessionId);
    // Stopping the server closes the session it is registered with; one with no server closes here.
    if (registry.getSession(sessionId)?.status !== 'closed') {
        registry.closeSession(sessionId);
    }
    return true;
}
