import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { getHost, hasHost } from '../../host/hostRegistry';
import { fileToServerMap, type ServerInfo } from '../fileToServerMap';
import { getActiveServerRegistry } from '../registry/activeServerRegistry';
import { DEFAULT_COLLABORATION_PROFILE } from '../../collaboration/collaborationProfile';
import {
    CollaborationConfiguration,
    CollaborationProfileManager,
} from '../../collaboration/collaborationProfileManager';
import { RemoteSessionAuthority } from '../../remote-access/remoteSessionAuthority';
import { sendErrorResponse, sendJsonResponse } from '../http/httpRespond';
import type { CollaborationRoomServer } from './collaborationRoomServer';
import { handleNameChange } from './nameChange';
import type { VisitorNames } from './visitorName';

/** Availability of one optional analysis feature, as reported to browsers. */
export interface FeatureAvailability {
    enabled: boolean;
    reason?: string | null;
}

export interface AnalysisAvailabilitySnapshot {
    historicalComparison: FeatureAvailability;
    projectEvolution: FeatureAvailability;
    dependencyGraph: FeatureAvailability;
    agentFlow: FeatureAvailability;
    drillDown: FeatureAvailability;
    forecast: FeatureAvailability;
    futures: FeatureAvailability;
}

let cachedAppIdentity: { appName: string; appVersion: string | null } | null = null;

/**
 * The app serving the scene and its version (#1128: stamped into an Agent
 * Flow replay file), read once from the install root's package.json: the
 * extension's in VS Code, the IDE's in the Code-XR IDE. Null when unknown.
 */
export function appIdentity(): { appName: string; appVersion: string | null } {
    if (cachedAppIdentity) { return cachedAppIdentity; }
    let identity: { appName: string; appVersion: string | null } = { appName: 'Code-XR', appVersion: null };
    try {
        if (hasHost()) {
            const manifest = JSON.parse(fs.readFileSync(path.join(getHost().paths.installRoot, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
            identity = {
                appName: manifest.name === 'code-xr-ide' ? 'Code-XR IDE' : 'Code-XR',
                appVersion: typeof manifest.version === 'string' && /^\d+\.\d+\.\d+[\w.+-]*$/.test(manifest.version) ? manifest.version : null,
            };
        }
    } catch {
        // No readable manifest: the version stays unknown.
    }
    if (hasHost()) { cachedAppIdentity = identity; }
    return identity;
}

/** What the collaboration session endpoints need from their host server. */
export interface CollaborationSessionApiDeps {
    port: number;
    authority: RemoteSessionAuthority;
    visitorNames: VisitorNames;
    getAnalysisAvailability(): Promise<AnalysisAvailabilitySnapshot>;
    getRoom(): CollaborationRoomServer | null;
}

/**
 * The `/api/collaboration/*` surface: the session descriptor a browser scene
 * bootstraps from, the name each person gives, and the bundled avatar model stream. Also owns the room-id
 * derivation shared with the WebSocket wiring.
 */
export class CollaborationSessionApi {
    constructor(private readonly deps: CollaborationSessionApiDeps) {}

    /** False when `apiPath` is not one of these. */
    public async handle(apiPath: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
        switch (apiPath) {
            case '/collaboration/session':
                await this.handleSessionDescriptor(req, res);
                return true;
            case '/collaboration/name':
                await handleNameChange(req, res, this.deps);
                return true;
            case '/collaboration/avatar-model':
                await this.serveAvatarModel(req, res);
                return true;
            default:
                return false;
        }
    }

    public async handleSessionDescriptor(
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): Promise<void> {
        sendJsonResponse(res, 200, await this.buildCollaborationSessionDescriptor(req));
    }

    public async serveAvatarModel(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendErrorResponse(res, 405, 'Method not allowed');
            return;
        }

        const modelPath = CollaborationProfileManager.getInstance()?.getAvatarModelPath();
        if (!modelPath) {
            sendErrorResponse(res, 404, 'Avatar model is not installed');
            return;
        }
        const stats = await fs.promises.stat(modelPath);
        res.writeHead(200, {
            'Content-Type': 'model/gltf-binary',
            'Content-Length': stats.size,
            'Cache-Control': 'public, max-age=604800, immutable',
            'X-CodeXR-Asset-Source': 'RobotExpressive-by-Tomas-Laulhe-CC0',
        });
        if (req.method === 'HEAD') {
            res.end();
            return;
        }
        fs.createReadStream(modelPath)
            .on('error', () => sendErrorResponse(res, 500, 'Unable to read avatar model'))
            .pipe(res);
    }

    /** The room every scene served by this port collaborates in. */
    public getCollaborationRoomId(): string {
        return `codexr-session:${this.activeServerId(this.sessionMapping())}`;
    }

    private sessionMapping(): ServerInfo | null {
        const fileUri = fileToServerMap.findFileByPort(this.deps.port);
        return fileUri ? fileToServerMap.getServerInfo(fileUri) : null;
    }

    /**
     * The server's id in the active-server registry, which names its room.
     * The session's mapping is only written once the launch returns, and a
     * scene opened in a panel (the IDE's, VS Code's lateral panel) asks for
     * its room before that: the registry, filled before the page opens,
     * answers then, so every client of one server joins the same room.
     */
    private activeServerId(mapping: ServerInfo | null): string {
        return mapping?.activeServerId
            || getActiveServerRegistry().getServerByPort(this.deps.port)?.id
            || `port-${this.deps.port}`;
    }

    private async buildCollaborationSessionDescriptor(
        req: http.IncomingMessage,
    ): Promise<Record<string, unknown>> {
        const mapping = this.sessionMapping();
        const activeServerId = this.activeServerId(mapping);
        const collaborationConfiguration = CollaborationProfileManager.getInstance()?.getConfiguration()
            ?? this.getDefaultCollaborationConfiguration();
        const session = this.deps.authority.resolveCookie(req.headers.cookie);
        const profile = session?.profile ?? this.deps.visitorNames.profileOf(req) ?? DEFAULT_COLLABORATION_PROFILE;
        const { historicalComparison, projectEvolution, dependencyGraph, agentFlow, drillDown, forecast, futures } =
            await this.deps.getAnalysisAvailability();

        return {
            roomId: `codexr-session:${activeServerId}`,
            activeServerId,
            // The map is keyed by session id; the analysed path is the entry's fileUri.
            fileUri: mapping?.fileUri || null,
            capabilities: {
                collaboration: true,
                presence: true,
                media: true,
                historicalComparison: historicalComparison.enabled,
                historicalComparisonReason: historicalComparison.reason,
                projectEvolution: projectEvolution.enabled,
                projectEvolutionReason: projectEvolution.reason,
                dependencyGraph: dependencyGraph.enabled,
                dependencyGraphReason: dependencyGraph.reason,
                agentFlow: agentFlow.enabled,
                agentFlowReason: agentFlow.reason,
                drillDown: drillDown.enabled,
                drillDownReason: drillDown.reason,
                forecast: forecast.enabled,
                forecastReason: forecast.reason,
                futures: futures.enabled,
                futuresReason: futures.reason,
            },
            ...appIdentity(),
            roomSocketPath: '/codexr-room',
            broadcastSocketPath: '/codexr-broadcast',
            collaborationProfile: profile,
            avatarModelAvailable: collaborationConfiguration.avatarModelAvailable,
            profileRevision: collaborationConfiguration.revision,
        };
    }

    private getDefaultCollaborationConfiguration(): CollaborationConfiguration {
        return {
            profile: { ...DEFAULT_COLLABORATION_PROFILE },
            avatarModelAvailable: false,
            revision: 0,
        };
    }
}
