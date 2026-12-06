import { BrowserWindow, clipboard } from '../host/desktop.ts';
import { UnifiedSessionRegistry } from '@codexr/core/analysis/session/sessionRegistry';
import { COLLABORATION_AVATARS } from '@codexr/core/collaboration/collaborationProfile';
import type { HostDisposable } from '@codexr/core/host/codeXRHost';
import { NetworkUtils } from '@codexr/core/server/networkUtils';
import { getActiveServerRegistry } from '@codexr/core/server/registry/activeServerRegistry';
import type { ActiveServer } from '@codexr/core/server/registry/activeServerModel';
import { getServerBindHost } from '@codexr/core/server/serverBindHost';
import { CODEXR_IPC_EVENTS, type RemoveParticipantResult, type ServerAction, type ServerInfo, type ServersSnapshot, type StopAllResult } from '../../shared/codexr.ts';
import type { AnalysisService } from '../analysis/analysisService.ts';
import { isQuickTunnelUrl } from '../analysis/sceneShare.ts';
import { channelLog } from '../log.ts';
import { toServerInfo, type RoomParticipant, type SessionFacts } from './serverSnapshot.ts';

const log = channelLog('core');

/** Changes closer together than this reach the renderer as one snapshot. */
const DEBOUNCE_MS = 150;

/**
 * The part of a server runtime that hosts a collaboration room (HttpServer
 * and the HTTPS servers, core/server/httpServer.ts). Structural, as in the
 * extension's handleServerActions.ts: the registry's runtime type does not
 * declare it.
 */
interface ParticipantHost {
    getConnectedParticipants?: () => RoomParticipant[];
    onConnectedParticipantsChanged?: (listener: (participants: RoomParticipant[]) => void) => () => void;
    removeParticipant?: (peerId: string) => { removed: boolean; sessionRevoked: boolean };
}

function participantHost(server: ActiveServer | undefined): ParticipantHost | undefined {
    return server?.serverInstance as ParticipantHost | undefined;
}

function colorOf(avatarId: string): string | null {
    return COLLABORATION_AVATARS.find((avatar) => avatar.id === avatarId)?.color ?? null;
}

/**
 * #397 (CI5): the running Code-XR servers and who is connected to each, for
 * the Code-XR view. Reads the core's registry and each server's room, and
 * pushes a snapshot to every window when either changes (debounced): the
 * renderer never polls. Actions name a server by its id and are looked up
 * again here; sharing and stopping go through the AnalysisService, which
 * keeps the IDE's sharing policy and closes the scene of a stopped server.
 */
export class ServersService {
    private readonly participantSubscriptions = new Map<string, () => void>();
    private timer: ReturnType<typeof setTimeout> | null = null;

    private readonly analysis: AnalysisService;

    constructor(analysis: AnalysisService, subscriptions: HostDisposable[]) {
        this.analysis = analysis;
        const registry = getActiveServerRegistry();
        subscriptions.push(registry.onRegistryChange(() => {
            this.followParticipants();
            this.schedule();
        }));
        // The kind of a server comes from its analysis session, which may register after the server.
        subscriptions.push(UnifiedSessionRegistry.getInstance(null).onSessionChanged(() => this.schedule()));
        subscriptions.push({
            dispose: () => {
                for (const unsubscribe of this.participantSubscriptions.values()) {
                    unsubscribe();
                }
                this.participantSubscriptions.clear();
                if (this.timer) {
                    clearTimeout(this.timer);
                }
            },
        });
        this.followParticipants();
    }

    snapshot(): ServersSnapshot {
        const sessions = UnifiedSessionRegistry.getInstance(null);
        const lan = getServerBindHost() !== '127.0.0.1';
        const servers: ServerInfo[] = getActiveServerRegistry().getServersByStatus('running').map((server) => {
            const sessionId = server.metadata?.sessionId;
            const session: SessionFacts | undefined = typeof sessionId === 'string' ? sessions.getSession(sessionId) : undefined;
            const protocol = server.certMode === 'http' ? 'http' : 'https';
            let participants: RoomParticipant[] = [];
            try {
                participants = participantHost(server)?.getConnectedParticipants?.() ?? [];
            } catch (error) {
                log.warn(`Could not read the participants of ${server.id}: ${String(error)}`);
            }
            return toServerInfo(server, {
                session,
                participants,
                // The IDE binds loopback (coreRuntime.ts): there is no LAN address to show then.
                lanUrl: lan ? NetworkUtils.getPrimaryExternalUrl(server.port, protocol) : null,
                colorOf,
            });
        });
        return { servers, sharingAllowed: this.analysis.sharingAllowed() };
    }

    /** Sends every window a new snapshot (the sharing switch changed...). */
    refresh(): void {
        this.schedule();
    }

    async run(serverId: string, action: ServerAction, openExternal: (url: string) => Promise<void>): Promise<void> {
        const server = getActiveServerRegistry().getServer(serverId);
        if (!server) {
            throw new Error('This server is no longer running.');
        }
        switch (action) {
            case 'open-browser':
                return this.analysis.openServerInBrowser(serverId, openExternal);
            case 'copy-local':
                clipboard.writeText(server.url);
                return;
            case 'copy-lan': {
                const lanUrl = this.snapshot().servers.find((candidate) => candidate.id === serverId)?.lanUrl;
                if (!lanUrl) {
                    throw new Error('Servers only listen on this computer: there is no network address. Share the server to reach it from elsewhere.');
                }
                clipboard.writeText(lanUrl);
                return;
            }
            case 'copy-invitation': {
                const invitation = server.remoteAccess?.invitationUrl;
                if (!isQuickTunnelUrl(invitation)) {
                    throw new Error('This server is not shared.');
                }
                clipboard.writeText(invitation);
                return;
            }
            case 'share':
                await this.analysis.shareServer(serverId);
                return;
            case 'stop-sharing':
                return this.analysis.stopSharingServer(serverId);
            case 'stop':
                await this.analysis.stopServer(serverId);
                return;
        }
    }

    /**
     * Removes a guest from a server's room (the core's removeParticipant: their
     * sockets close and a remote session is revoked). The host is refused here
     * as well as in the renderer.
     */
    removeParticipant(serverId: string, peerId: string): RemoveParticipantResult {
        const host = participantHost(getActiveServerRegistry().getServer(serverId));
        const participant = host?.getConnectedParticipants?.().find((candidate) => candidate.peerId === peerId);
        if (!host || !participant) {
            return { removed: false, reason: 'gone' };
        }
        if (participant.role === 'host') {
            return { removed: false, reason: 'host' };
        }
        if (typeof host.removeParticipant !== 'function') {
            return { removed: false, reason: 'unsupported' };
        }
        const outcome = host.removeParticipant(peerId);
        this.schedule();
        return outcome.removed ? { removed: true, sessionRevoked: outcome.sessionRevoked } : { removed: false, reason: 'gone' };
    }

    stopAll(): Promise<StopAllResult> {
        return this.analysis.stopAllServers();
    }

    /** One subscription per running server's room; servers that went are let go. */
    private followParticipants(): void {
        const running = new Map(getActiveServerRegistry().getAllServers().map((server) => [server.id, server]));
        for (const [id, unsubscribe] of this.participantSubscriptions) {
            if (!running.has(id)) {
                unsubscribe();
                this.participantSubscriptions.delete(id);
            }
        }
        for (const [id, server] of running) {
            const subscribe = participantHost(server)?.onConnectedParticipantsChanged;
            if (this.participantSubscriptions.has(id) || typeof subscribe !== 'function') {
                continue;
            }
            try {
                this.participantSubscriptions.set(id, subscribe.call(server.serverInstance, () => this.schedule()));
            } catch (error) {
                log.warn(`Could not follow the participants of ${id}: ${String(error)}`);
            }
        }
    }

    private schedule(): void {
        if (this.timer) {
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            const snapshot = this.snapshot();
            for (const win of BrowserWindow.getAllWindows()) {
                if (!win.webContents.isDestroyed()) {
                    win.webContents.send(CODEXR_IPC_EVENTS.codexrServersChanged, snapshot);
                }
            }
        }, DEBOUNCE_MS);
    }
}
