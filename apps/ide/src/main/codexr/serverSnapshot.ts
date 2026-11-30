import type { ParticipantInfo, ServerInfo, ServerShareStatus } from '../../shared/codexr.ts';
import { isQuickTunnelUrl } from '../analysis/sceneShare.ts';

/**
 * #397 (CI5): the Servers section's view of the core's registry entries and
 * room participants. Pure (no Electron, no core singletons), so what the
 * renderer may see is unit-tested: only plain values cross, a public URL only
 * when it is a quick tunnel's, and nothing from a page.
 */

/** What is read of an `ActiveServer` (core/server/registry/activeServerModel.ts). */
export interface RegistryServer {
    readonly id: string;
    readonly port: number;
    readonly url: string;
    readonly certMode: string;
    readonly timestamp: number;
    readonly status: string;
    readonly customName?: string | undefined;
    readonly remoteAccess?: unknown;
}

/** What is read of an analysis session (core/analysis/session/analysisSession.ts). */
export interface SessionFacts {
    readonly analysisMode: string;
    readonly targetType: string;
    readonly isDeep: boolean;
}

/** A participant as the core's room reports it (ConnectedParticipantSummary). */
export interface RoomParticipant {
    readonly peerId: string;
    readonly displayName: string;
    readonly avatarId: string;
    readonly clientKind: string;
    readonly connectionScope: string;
    readonly connectedAt: string;
    readonly role: string;
    readonly remoteAddress: string;
}

const SHARE_STATUSES: ReadonlySet<string> = new Set<ServerShareStatus>(['stopped', 'starting', 'shared', 'error']);
const MAX_TEXT = 200;

function text(value: unknown, fallback = ''): string {
    return typeof value === 'string' ? value.slice(0, MAX_TEXT) : fallback;
}

/** `XR · deep`, `LivePanel · file`...; null without a session. */
export function sessionKindLabel(session: SessionFacts | undefined): string | null {
    if (!session) {
        return null;
    }
    const scope = session.isDeep ? 'deep' : session.targetType === 'file' ? 'file' : 'folder';
    return `${session.analysisMode} · ${scope}`;
}

export function toParticipantInfo(participant: RoomParticipant, colorOf: (avatarId: string) => string | null): ParticipantInfo {
    return {
        peerId: text(participant.peerId),
        displayName: text(participant.displayName, 'Someone') || 'Someone',
        role: participant.role === 'host' ? 'host' : 'guest',
        scope: participant.connectionScope === 'remote' ? 'remote' : 'local',
        client: participant.clientKind === 'codexr' ? 'codexr' : 'browser',
        remoteAddress: text(participant.remoteAddress),
        connectedAt: text(participant.connectedAt),
        color: colorOf(participant.avatarId),
    };
}

function shareOf(remote: unknown): ServerInfo['share'] {
    const record = typeof remote === 'object' && remote !== null ? remote as Record<string, unknown> : {};
    const status = typeof record['status'] === 'string' && SHARE_STATUSES.has(record['status']) ? record['status'] as ServerShareStatus : 'stopped';
    const pending = typeof record['pendingRequests'] === 'number' && Number.isFinite(record['pendingRequests']) ? Math.max(0, Math.floor(record['pendingRequests'])) : 0;
    const publicUrl = status === 'shared' && isQuickTunnelUrl(record['publicUrl']) ? new URL(record['publicUrl']).origin : undefined;
    const error = status === 'error' ? text(record['error'], 'The remote connection failed.') || 'The remote connection failed.' : undefined;
    return { status, publicUrl, error, pendingRequests: pending };
}

export function toServerInfo(
    server: RegistryServer,
    facts: {
        readonly session?: SessionFacts | undefined;
        readonly participants: readonly RoomParticipant[];
        /** The LAN address, or null while servers listen on loopback only. */
        readonly lanUrl: string | null;
        readonly colorOf: (avatarId: string) => string | null;
    },
): ServerInfo {
    return {
        id: server.id,
        name: server.customName?.trim().slice(0, MAX_TEXT) || `localhost:${server.port}`,
        kind: sessionKindLabel(facts.session),
        port: server.port,
        protocol: server.certMode === 'http' ? 'http' : 'https',
        localUrl: server.url,
        lanUrl: facts.lanUrl,
        share: shareOf(server.remoteAccess),
        startedAt: server.timestamp,
        participants: facts.participants.map((participant) => toParticipantInfo(participant, facts.colorOf)),
    };
}
