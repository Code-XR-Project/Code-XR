import * as http from 'http';
import type { Duplex } from 'stream';
import type { HostDisposable } from '../host/codeXRHost';
import { fileToServerMap } from './fileToServerMap';
import { NetworkAccess, type NetworkCertificate, type NetworkOpening } from './networkListener';
import { ScreenBroadcastSignalingServer } from './broadcast/screenBroadcastSignalingServer';
import { CollaborationApplicationMessageContext, CollaborationMessage, CollaborationRoomServer } from './collaboration/collaborationRoomServer';
import { CollaborationProfileManager } from '../collaboration/collaborationProfileManager';
import { ConnectedParticipantSummary } from '../collaboration/connectedParticipant';
import { RemoteSessionAuthority } from '../remote-access/remoteSessionAuthority';
import { isLoopbackAddress, sessionAnalysisRoot } from './analysis/editorNavigation';
import { BUILDING_ASK_MESSAGE, handleBuildingAskMessage, pythonFunctionsMeasure } from './analysis/buildingTalkBridge';
import { REVEAL_IN_SCENE_MESSAGE, revealPayloadOptions, scenePathOf, type RevealInSceneOptions } from './analysis/sceneReveal';
import { buildSceneHighlightPayload, clearSceneHighlightPayload, HIGHLIGHT_IN_SCENE_MESSAGE, type SceneHighlightInput } from './analysis/sceneHighlight';
import { sceneNoteMarkersPayload } from './analysis/sceneNotes';
import { SCENE_NOTE_MARKERS_KIND } from '../agent-prompts/sceneNotes';
import { hostMessageContext, sceneModeOptions, switchSceneMode, type SceneModeResult, type SceneModes } from './analysis/sceneModeControl';
import { refactorMarkersPayload, type AbsoluteRefactorMarker } from './analysis/handsRefactor';
import { REFACTOR_MARKERS_KIND } from '../agent-prompts/handsRefactor';
import { configPayload, statusPayload } from './http/serverInfo';
import { requestPath } from './http/requestPath';
import { addCorsHeaders, sendErrorResponse, sendJsonResponse } from './http/httpRespond';
import { StaticAssetServer } from './http/staticAssets';
import { GuestView } from './remote/guestView';
import { withCurrentScenePreferences } from '../charts/scenePreferences';
import { SCENE_PREFERENCES_MESSAGE } from './analysis/scenePreferencesPush';
import { contentTypeOf, localLibraryFileOf, localSceneLibrariesEnabled, readLocalLibrary, rewriteSceneLibraryUrls } from './http/localSceneLibraries';
import { isOwnOrigin, isReboundName, RemoteAccessPolicy } from './remote/remoteAccessPolicy';
import { sendNotInvited } from './remote/pairingPage';
import { RemotePairingApi } from './remote/remotePairingApi';
import { CollaborationSessionApi } from './collaboration/collaborationSessionApi';
import { VisitorNames } from './collaboration/visitorName';
import { deviceOf, ExpelledPeople } from './collaboration/expelledPeople';
import { PeopleAdmin } from './collaboration/peopleAdmin';
import { ROOM_HANDLERS_WITH_ROOT, VOICE_ROOM_HANDLERS } from './analysis/roomMessageHandlers';
import { AnalysisFeatureHost } from './analysis/analysisFeatureHost';
import { AnalysisMessageRouter } from './analysis/analysisMessageRouter';
import { DependencyGraphBridge } from './analysis/dependencyGraphBridge';
import { HistoricalComparisonBridge } from './analysis/historicalComparisonBridge';
import { ProjectEvolutionBridge } from './analysis/projectEvolutionBridge';
import { LIVE_CHANNEL_PATH } from './live/liveChannelProtocol';
import { attachLiveChannelEndpoint, type LiveChannelEndpoint } from './live/liveChannelEndpoint';
import { getLogger } from '../../platform/logging/sink';
import { resolveTemplatePath } from '../../platform/templatePaths';
import type { CoreContext } from '../host/hostPaths';

const logger = getLogger('SERVER');

const ROOM_PATH = '/codexr-room';
const BROADCAST_PATH = '/codexr-broadcast';
/** What only reads. */
const READING_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
/** A page of another site, open in the same browser, may not act here. */
const isForeignWrite = (req: http.IncomingMessage): boolean => !READING_METHODS.has(req.method ?? 'GET') && !isOwnOrigin(req);
const SOCKET_PATHS: ReadonlySet<string> = new Set([ROOM_PATH, BROADCAST_PATH, LIVE_CHANNEL_PATH]);

/** What the host learns after removing a participant from the session. */
export interface ParticipantRemovalOutcome {
    removed: boolean;
    /** The link does not work for them any more; false for a page of this computer. */
    keptOut: boolean;
}

/**
 * HTTP Server Configuration
 */
export interface HttpServerConfig {
    port: number;
    host?: string;
    staticRoot?: string;
    enableCors?: boolean;
    mainFile?: string; // Optional main file to serve at root
    extensionContext?: CoreContext;
    analysisSessionId?: string;
}

/**
 * HTTP Server instance
 * Provides basic HTTP server functionality for CodeXR
 */
export class HttpServer {
    private server: http.Server | null = null;
    /** Whose requests this one answers: its own server, or the one of an HTTPS server (httpsServerBase.ts). */
    private nodeServer: http.Server | null = null;
    private readonly staticAssets: StaticAssetServer;
    private readonly policy: RemoteAccessPolicy;
    private readonly pairingApi: RemotePairingApi;
    private readonly sessionApi: CollaborationSessionApi;
    private config: HttpServerConfig;
    private isRunning: boolean = false;
    private stopping: Promise<void> | null = null;
    private broadcastSignalingServer: ScreenBroadcastSignalingServer | null = null;
    private collaborationRoomServer: CollaborationRoomServer | null = null;
    private liveChannelEndpoint: LiveChannelEndpoint | null = null;
    private collaborationProfileSubscription: HostDisposable | null = null;
    private readonly remoteSessionAuthority = new RemoteSessionAuthority();
    private remotePublicUrl: string | null = null;
    private readonly guestView = new GuestView(() => this.projectRoot());
    private readonly network = new NetworkAccess();
    /** #1181: the local network reads the chat in Agent Flow and the conversation (#1202), but not where the project is on this computer. */
    private readonly networkView = new GuestView(() => this.projectRoot(), true);
    private readonly visitorNames: VisitorNames;
    private readonly expelled = new ExpelledPeople();
    private readonly peopleAdmin: PeopleAdmin;
    private readonly analysisHost: AnalysisFeatureHost;
    private readonly dependencyBridge: DependencyGraphBridge;
    private readonly historicalBridge: HistoricalComparisonBridge;
    private readonly analysisRouter: AnalysisMessageRouter;

    constructor(config: HttpServerConfig) {
        this.config = {
            host: '0.0.0.0',  //  Listen on all network interfaces for VR/mobile access
            staticRoot: config.extensionContext
                ? resolveTemplatePath(config.extensionContext.extensionPath)
                : undefined,
            enableCors: true,
            ...config,
            port: Number(config.port),
        };
        if (!this.config.staticRoot) {
            throw new Error('SERVER: HttpServer needs a staticRoot or an extension context');
        }

        this.staticAssets = new StaticAssetServer({
            staticRoot: this.config.staticRoot,
            mainFile: this.config.mainFile,
            port: this.config.port,
            host: this.config.host,
        });
        this.policy = new RemoteAccessPolicy(this.remoteSessionAuthority);
        this.pairingApi = new RemotePairingApi({
            authority: this.remoteSessionAuthority,
            getOrigin: (req) => this.policy.originOf(req, this.remotePublicUrl, this.config.port),
            isRemoteRequest: (req) => this.policy.isRemoteRequest(req),
            isInside: (req) => this.policy.isRequestAuthorized(req, '/'),
            isExpelled: (req, installationId) => this.expelled.has(deviceOf(req, this.remoteSessionAuthority.scopeInstallationId(installationId, true))),
            getRoom: () => this.collaborationRoomServer,
        });
        this.visitorNames = new VisitorNames(this.config.port, (req) => this.isLocal(req), (req) => this.isNetworkVisitor(req));
        this.sessionApi = new CollaborationSessionApi({
            port: this.config.port, authority: this.remoteSessionAuthority, visitorNames: this.visitorNames,
            getRoom: () => this.collaborationRoomServer,
            getAnalysisAvailability: () => this.analysisHost.getAnalysisAvailability(),
        });

        // The analysis features: service ownership and lifecycle on the host,
        // room-message and REST handling on the bridges, dispatch on the router.
        const roomHooks = {
            getRoom: () => this.collaborationRoomServer,
            getRoomId: () => this.sessionApi.getCollaborationRoomId(),
        };
        this.peopleAdmin = new PeopleAdmin({ authority: this.remoteSessionAuthority, expelled: this.expelled, ...roomHooks });
        this.analysisHost = new AnalysisFeatureHost(
            {
                extensionContext: this.config.extensionContext,
                analysisSessionId: this.config.analysisSessionId,
                staticRoot: this.config.staticRoot,
                port: this.config.port,
            },
            roomHooks,
        );
        this.dependencyBridge = new DependencyGraphBridge(this.analysisHost, roomHooks);
        this.historicalBridge = new HistoricalComparisonBridge(this.analysisHost);
        this.analysisRouter = new AnalysisMessageRouter(
            this.analysisHost,
            this.dependencyBridge,
            this.historicalBridge,
            new ProjectEvolutionBridge(this.analysisHost),
            roomHooks,
        );

        logger.debug('HTTP server initialized with config:', this.config);
    }

    /**
     * Start the HTTP server
     * @returns Promise<string> - Server URL
     */
    public async start(): Promise<string> {
        if (this.isRunning) {
            throw new Error('SERVER: HTTP server is already running');
        }

        return new Promise((resolve, reject) => {
            try {
                this.server = http.createServer(this.handleRequest.bind(this));
                this.attachToNodeServer(this.server);

                this.server.on('error', (error: NodeJS.ErrnoException) => {
                    logger.error('HTTP server error:', error);
                    if (this.isRunning) {
                        // It goes on listening (too many open files, #1338).
                        return;
                    }
                    
                    if (error.code === 'EADDRINUSE') {
                        reject(new Error(`SERVER: Port ${this.config.port} is already in use`));
                    } else {
                        reject(new Error(`SERVER: Failed to start HTTP server: ${error.message}`));
                    }
                });

                this.server.on('listening', () => {
                    const address = this.server?.address();
                    const portNumber = Number(this.config.port);
                    
                    logger.debug(() => `HTTP server listening on http://${this.config.host}:${this.config.port}`);
                    logger.debug('Server address info:', address);
                    
                    this.isRunning = true;
                    
                    // Return the localhost URL for browser/panel access
                    const localhostUrl = `http://localhost:${portNumber}`;
                    resolve(localhostUrl);
                });

                // Add graceful shutdown handling
                this.server.on('close', () => {
                    logger.debug('HTTP server closed');
                    this.isRunning = false;
                });

                this.server.listen(this.config.port, this.config.host);
                
            } catch (error) {
                logger.error('Error starting HTTP server:', error);
                reject(error);
            }
        });
    }

    /**
     * Stop the HTTP server
     * @returns Promise<void>
     */
    public stop(): Promise<void> {
        // Stop and Stop all at once: the second waits for the first (#1342).
        this.stopping ??= this.stopNow().finally(() => { this.stopping = null; });
        return this.stopping;
    }

    private async stopNow(): Promise<void> {
        if (!this.server || !this.isRunning) {
            logger.debug('HTTP server is not running');
            return;
        }

        // Release the long-lived connections FIRST: server.close() waits for
        // every socket to drain, and the sockets that never drain on their own
        // are exactly the ones these features own (collaboration/broadcast
        // WebSockets, the live channel). Disposing inside the close
        // callback deadlocks the shutdown.
        this.disposeRuntimeFeatures();
        this.server.closeAllConnections();

        return new Promise((resolve, reject) => {
            this.server!.close((error) => {
                if (error) {
                    logger.error('Error stopping HTTP server:', error);
                    reject(error);
                } else {
                    logger.debug('HTTP server stopped successfully');
                    this.isRunning = false;
                    this.server = null;
                    resolve();
                }
            });
        });
    }

    /** #1151: also serves this scene to the local network, at this computer's `addresses`, to who has the link with `key` (networkListener.ts); without a certificate unless one is given. */
    public async openToNetwork(key: string, addresses: readonly string[], certificate: NetworkCertificate = { kind: 'none' }): Promise<NetworkOpening> {
        const server = this.nodeServer;
        return this.network.open({
            context: this.config.extensionContext, port: this.getListeningPort() ?? this.config.port, addresses, key, certificate,
            onRequest: (request, response) => this.handleRequest(request, response),
            onUpgrade: (request, socket, head) => { server?.emit('upgrade', request, socket, head); },
        }, () => !!server?.listening);
    }

    /** #1181: only this computer (and who came through the tunnel) keeps the scene; false when the network did not have it. */
    public closeToNetwork(): boolean {
        return this.network.close(() => this.collaborationRoomServer?.endNetworkSessions());
    }

    /** From this computer. */
    private isLocal(request: http.IncomingMessage): boolean {
        return this.policy.isLocalRequest(request, isLoopbackAddress);
    }

    /** Whether a socket may be opened: with a session through the tunnel, and by nobody who was expelled. */
    private letIn(request: http.IncomingMessage): boolean {
        return this.policy.isWebSocketAuthorized(request) && (this.isLocal(request) || this.expelled.letIn(request));
    }

    /** What a visitor gets of what this server says; undefined for this computer, which gets everything. */
    private viewOf(request: http.IncomingMessage): GuestView | undefined {
        if (this.policy.isRemoteRequest(request)) {
            return this.guestView;
        }
        return this.isLocal(request) ? undefined : this.networkView;
    }

    /**
     * Drop every open socket without waiting for a graceful close.
     */
    public forceStop(): void {
        this.disposeRuntimeFeatures();
        const server = this.server;
        this.server = null;
        this.isRunning = false;
        if (server) {
            // close() stops accepting connections and releases the port; it
            // was never called here, so a force-stopped server kept listening
            // with no entry left in the tree to stop it from.
            server.close(() => undefined);
            server.closeAllConnections();
        }
    }

    /** The port the listener is actually bound to, or null when not listening. */
    public getListeningPort(): number | null {
        const address = this.nodeServer?.address();
        return address && typeof address === 'object' ? address.port : null;
    }

    /**
     * Check if server is running
     * @returns boolean
     */
    public getIsRunning(): boolean {
        return this.isRunning;
    }

    /**
     * Get server configuration
     * @returns HttpServerConfig
     */
    public getConfig(): HttpServerConfig {
        return { ...this.config };
    }

    /**
     * Get server URL
     * @returns string | null
     */
    public getServerUrl(): string | null {
        if (!this.isRunning) {
            return null;
        }
        return `http://${this.config.host}:${this.config.port}`;
    }

    public getRemoteSessionAuthority(): RemoteSessionAuthority {
        return this.remoteSessionAuthority;
    }

    public getConnectedParticipants(): ConnectedParticipantSummary[] {
        return this.collaborationRoomServer?.getConnectedParticipants(this.sessionApi.getCollaborationRoomId()) ?? [];
    }

    /**
     * Disconnect one participant on the host's behalf, as when they are
     * expelled inside the scene (PeopleAdmin.expel).
     */
    public removeParticipant(peerId: string): ParticipantRemovalOutcome {
        const result = this.collaborationRoomServer?.removeParticipant(this.sessionApi.getCollaborationRoomId(), peerId);
        return { removed: !!result?.removed, keptOut: !!result?.removed && !result.local };
    }

    public onConnectedParticipantsChanged(
        listener: (participants: ConnectedParticipantSummary[]) => void,
    ): () => void {
        if (!this.collaborationRoomServer) {
            return () => undefined;
        }
        return this.collaborationRoomServer.onParticipantsChanged((changedRoomId, participants) => {
            if (changedRoomId === this.sessionApi.getCollaborationRoomId()) {
                listener(participants);
            }
        });
    }

    public createInvitation(): string {
        return this.remoteSessionAuthority.createInvitation();
    }

    public setRemotePublicUrl(publicUrl: string | null): void {
        this.remotePublicUrl = publicUrl;
    }

    /** #1166: whether guests from other networks see the words of the chat in Agent Flow (guestView.ts) and the conversation from the scene (#1202): only once told so (#1219). */
    public setRemoteChatVisible(visible: boolean): void {
        this.guestView.chatVisible = this.guestView.conversationVisible = visible;
        // #1202: who is already here gets the conversation, or loses it, now.
        this.collaborationRoomServer?.republishConversation(this.sessionApi.getCollaborationRoomId());
    }

    /** #1166: ends the sessions of the guests from other networks, who see it on their page; how many there were. */
    public endRemoteSessions(): number {
        const guests = this.collaborationRoomServer?.endRemoteSessions() ?? 0;
        [this.broadcastSignalingServer, this.liveChannelEndpoint].forEach((sockets) => sockets?.closeWhere((request) => this.policy.isRemoteRequest(request)));
        this.remoteSessionAuthority.revokeRemote();
        return guests;
    }

    /** #1166: a notice on the pages open on this computer, and on no other; how many got it. */
    public notifyLocalViews(message: string): number {
        return this.collaborationRoomServer?.sendToLocalViews(this.sessionApi.getCollaborationRoomId(), { type: 'host-notice', payload: { message } }) ?? 0;
    }

    /** #178: sends `reveal-in-scene` to the room when `absolutePath` is under the analysed folder (#637: with the mode to show it in). */
    public revealInScene(absolutePath: string, options: RevealInSceneOptions = {}): boolean {
        const root = this.analysedFolder();
        // #1013: a team action names no file, so it reaches every scene of this server.
        const teamAction = options.mode === 'forecast' && !!options.team;
        const scenePath = teamAction ? '' : (root === null ? null : scenePathOf(root, absolutePath));
        if (scenePath === null) {
            return false;
        }
        return this.tellRoom(REVEAL_IN_SCENE_MESSAGE, { path: scenePath, ...revealPayloadOptions(options) });
    }

    /** #934: sends `scene-preferences` (the host's payload) to the room, so an open scene follows a change; false without a room. */
    public sendScenePreferences(payload: object): boolean {
        return this.tellRoom(SCENE_PREFERENCES_MESSAGE, { ...payload });
    }

    /**
     * #541: sends `highlight-in-scene` to the room: the files of `inputs`
     * under the analysed folder (relative paths), or a clear for null. False
     * when no file is under it (nothing is sent then) or there is no room.
     */
    public highlightInScene(inputs: readonly SceneHighlightInput[] | null): boolean {
        let payload = clearSceneHighlightPayload();
        if (inputs !== null) {
            const root = this.analysedFolder();
            const built = root === null ? null : buildSceneHighlightPayload(root, inputs);
            if (built === null) {
                return false;
            }
            payload = built;
        }
        return this.tellRoom(HIGHLIGHT_IN_SCENE_MESSAGE, payload);
    }

    /**
     * #591: tells the room which files of its analysed folder carry a scene
     * note not sent yet (`scene-note-markers`); an empty list clears them.
     * False without a room.
     */
    public showSceneNoteMarkers(absolutePaths: readonly string[]): boolean {
        return this.publishWithRoot(SCENE_NOTE_MARKERS_KIND, (root) => sceneNoteMarkersPayload(root, absolutePaths));
    }

    /**
     * #1015 (HR3): tells the room which refactor proposals from its scene are
     * still waiting (`scene-refactor-markers`); an empty list clears them.
     * False without a room.
     */
    public showRefactorMarkers(entries: readonly AbsoluteRefactorMarker[]): boolean {
        return this.publishWithRoot(REFACTOR_MARKERS_KIND, (root) => refactorMarkersPayload(root, entries));
    }

    private analysedFolder(): string | null {
        return sessionAnalysisRoot(this.config.extensionContext, this.config.analysisSessionId);
    }

    /** Says something to everyone in the room now; false without a room. */
    private tellRoom(type: string, payload: object): boolean {
        this.collaborationRoomServer?.broadcastServerMessage(this.sessionApi.getCollaborationRoomId(), { type, payload });
        return !!this.collaborationRoomServer;
    }

    /** The outermost folder a scene names: the one the drill-down may go up to, which holds the analysed one. */
    private projectRoot(): string | null {
        return this.analysisHost.drillDown.service?.root ?? this.analysedFolder();
    }

    /** Publishes a server-owned entity that needs the session's analysed folder; false without a room or a folder. Who joins later gets it too. */
    private publishWithRoot(entityKind: string, payloadOf: (root: string) => object): boolean {
        const root = this.analysedFolder();
        if (!this.collaborationRoomServer || root === null) {
            return false;
        }
        this.collaborationRoomServer.upsertServerEntity(this.sessionApi.getCollaborationRoomId(), { ...payloadOf(root), entityKind, entityId: 'main' });
        return true;
    }

    /**
     * #339: drills the table into a file or folder the host named, when it is
     * inside this server's drill-down boundary. The jump runs in the
     * background; its progress and errors reach the scene through the entity.
     */
    public drillDownInScene(absolutePath: string, kind: 'file' | 'directory'): boolean {
        const service = this.analysisHost.drillDown.service;
        if (!service?.covers(absolutePath)) {
            return false;
        }
        service.open(absolutePath, kind).catch((error) => {
            logger.warn('[CodeXR][DrillDown] Host request failed:', error);
        });
        return true;
    }

    /** #399: the analyses this scene's menu offers, and the one it shows. */
    public async getAnalysisModes(): Promise<SceneModes> {
        return {
            active: this.analysisHost.getAnalysisViewState()?.mode ?? null,
            modes: sceneModeOptions(this.analysisHost.analysisMode, await this.analysisHost.getAnalysisAvailability()),
        };
    }

    /**
     * #399: switches the scene's analysis on the host's behalf, through the
     * same room message the in-scene menu sends (sceneModeControl.ts), so
     * every participant follows the room's analysis view.
     */
    public async activateAnalysisMode(mode: string): Promise<SceneModeResult> {
        const room = this.collaborationRoomServer;
        if (!room || !this.config.analysisSessionId) {
            return { ok: false, message: 'This server shows no analysis scene.' };
        }
        const roomId = this.sessionApi.getCollaborationRoomId();
        return switchSceneMode({
            modes: () => this.getAnalysisModes(),
            dependencyDatasetReady: () => {
                const datasetUrl = room.getServerEntity(roomId, 'dependency-graph', 'main')?.datasetUrl;
                return typeof datasetUrl === 'string' && datasetUrl.length > 0;
            },
            dispatch: async (message, replies) => this.handleRoomMessage(hostMessageContext(room, roomId, replies), message),
        }, mode);
    }

    public createAuthenticatedBrowserUrl(baseUrl: string): string {
        const profileManager = CollaborationProfileManager.getInstance();
        if (!profileManager) {
            return baseUrl;
        }
        const token = this.remoteSessionAuthority.createLocalBrowserToken(
            profileManager.getInstallationId(),
            profileManager.getConfiguration().profile,
        );
        const target = new URL('/api/remote/browser', baseUrl);
        target.searchParams.set('token', token);
        return target.toString();
    }

    public disposeRuntimeFeatures(): void {
        this.network.close();
        this.peopleAdmin.dispose();
        this.collaborationProfileSubscription?.dispose();
        this.collaborationProfileSubscription = null;
        this.collaborationRoomServer?.dispose();
        this.collaborationRoomServer = null;
        this.liveChannelEndpoint?.dispose();
        this.liveChannelEndpoint = null;
        this.broadcastSignalingServer?.dispose();
        this.broadcastSignalingServer = null;
        this.remoteSessionAuthority.revokeAll();
        this.analysisHost.dispose();
    }

    /**
     * Handle incoming HTTP requests
     * @param req - HTTP request
     * @param res - HTTP response
     */
    public handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
        const startTime = Date.now();
        const requestUrl = req.url || '/';
        const safeRequestUrl = requestPath(requestUrl);
        const method = req.method || 'GET';
        if (safeRequestUrl === null) {
            sendErrorResponse(res, 400, 'Bad request');
            return;
        }
        
        logger.debug(() => `${method} ${safeRequestUrl} - Processing request`);

        if (this.refuse(req, res, requestUrl)) {
            return;
        }

        // Add CORS headers if enabled
        if (this.config.enableCors) {
            addCorsHeaders(req, res);
        }

        // Handle preflight requests
        if (method === 'OPTIONS') {
            res.writeHead(200);
            res.end();
            return;
        }

        // Route the request
        this.routeRequest(req, res, requestUrl)
            .then(() => {
                const duration = Date.now() - startTime;
                logger.debug(() => `${method} ${safeRequestUrl} - Completed in ${duration}ms`);
            })
            .catch((error) => {
                logger.error(`${method} ${safeRequestUrl} - Error:`, error);
                sendErrorResponse(res, 500, 'Internal Server Error');
            });
    }

    /** Whether who asks may not have this; answered here then. */
    private refuse(req: http.IncomingMessage, res: http.ServerResponse, requestUrl: string): boolean {
        if (!this.policy.isRemoteRequest(req) && isReboundName(req)) {
            sendErrorResponse(res, 403, 'Open this scene at localhost, or with the link its host shares.');
            return true;
        }
        if (!this.isLocal(req) && this.expelled.refuse(req, res)) {
            return true;
        }
        if (!this.policy.isRequestAuthorized(req, requestUrl)) {
            sendNotInvited(req, res);
            return true;
        }
        const visitor = this.viewOf(req);
        if (visitor && !visitor.guard(req, res)) {
            return true;
        }
        if (isForeignWrite(req)) {
            sendErrorResponse(res, 403, 'Another site may not do this.');
            return true;
        }
        return false;
    }

    /**
     * Route incoming requests
     * @param req - HTTP request
     * @param res - HTTP response
     * @param url - Request URL
     */
    private async routeRequest(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        url: string
    ): Promise<void> {
        // A host that serves the scene libraries itself (the Code-XR IDE):
        // pages sent to this machine load them from here, not from the CDNs.
        const localLibraries = localSceneLibrariesEnabled() && !this.policy.isRemoteRequest(req);
        // #934: every page gets the scene preferences in force now, so a scene reloaded after a change follows it.
        const rewriteHtml = (html: string): string => this.visitorNames.pageFor(req, withCurrentScenePreferences(localLibraries ? rewriteSceneLibraryUrls(html) : html));
        if (localLibraries && url.startsWith('/__codexr/')) {
            await this.serveLocalLibrary(res, url);
            return;
        }

        // Root path - serve main page
        if (url === '/' || url === '/index.html') {
            await this.staticAssets.serveMainPage(res, rewriteHtml);
            return;
        }

        if (url.startsWith('/join')) {
            this.pairingApi.servePairingPage(res, url);
            return;
        }

        // Health check endpoint
        if (url === '/health') {
            sendJsonResponse(res, 200, {
                status: 'healthy',
                timestamp: new Date().toISOString(),
                server: 'Code-XR HTTP Server'
            });
            return;
        }

        // API endpoints
        if (url.startsWith('/api/')) {
            await this.handleApiRequest(req, res, url);
            return;
        }

        // Static files
        if (await this.isHiddenFrom(req, url)) {
            sendErrorResponse(res, 404, 'File not found');
            return;
        }
        await this.staticAssets.serveStaticFile(req, res, url, rewriteHtml);
    }

    /** Whether `url` is a hidden file, for a visitor (#1276). */
    private async isHiddenFrom(req: http.IncomingMessage, url: string): Promise<boolean> {
        return this.viewOf(req) !== undefined && this.staticAssets.isHiddenFile(url);
    }

    /** Somebody on another device of the network (#1203): not this computer, nor a guest of the tunnel, nor a page this computer's person opened as themselves. */
    private isNetworkVisitor(req: http.IncomingMessage): boolean {
        return !this.policy.isRemoteRequest(req) && !this.isLocal(req) && !this.remoteSessionAuthority.resolveCookie(req.headers.cookie);
    }

    /** A vendored scene library (localSceneLibraries.ts); anything else under the route is not found. */
    private async serveLocalLibrary(res: http.ServerResponse, url: string): Promise<void> {
        const file = localLibraryFileOf(new URL(url, 'http://codexr.local').pathname);
        const body = file ? await readLocalLibrary(file) : null;
        if (!file || !body) {
            sendErrorResponse(res, 404, 'File not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': contentTypeOf(file), 'Cache-Control': 'public, max-age=86400' });
        res.end(body);
    }

    /**
     * Handle API requests
     * @param req - HTTP request
     * @param res - HTTP response
     * @param url - Request URL
     */
    private async handleApiRequest(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        url: string
    ): Promise<void> {
        const apiPath = new URL(url, 'http://codexr.local').pathname.replace('/api', '');
        if (await this.sessionApi.handle(apiPath, req, res)) {
            return;
        }

        switch (apiPath) {
            case '/status':
                sendJsonResponse(res, 200, statusPayload(this.config.port));
                break;

            case '/config':
                sendJsonResponse(res, 200, configPayload(this.config));
                break;

            case '/remote/pair/request':
                await this.pairingApi.handlePairingRequest(req, res);
                break;

            case '/remote/identity':
                await this.pairingApi.handleBrowserIdentity(req, res);
                break;

            case '/remote/pair/confirm':
                await this.pairingApi.handlePairingConfirmation(req, res);
                break;

            case '/remote/browser':
                this.pairingApi.handleBrowserTokenExchange(req, res, url);
                break;

            case '/remote/profile':
                await this.pairingApi.handleRemoteProfileUpdate(req, res);
                break;

            case '/dependency-graph/summary':
                await this.dependencyBridge.handleDependencyGraphSummary(req, res);
                break;

            case '/historical/references':
                await this.historicalBridge.handleHistoricalReferences(req, res);
                break;

            case '/historical/compare':
                await this.historicalBridge.handleHistoricalCompare(req, res);
                break;

            case '/historical/cancel':
                await this.historicalBridge.handleHistoricalCancel(req, res);
                break;

            case '/historical/status':
                this.historicalBridge.handleHistoricalStatus(req, res);
                break;

            default:
                sendErrorResponse(res, 404, 'API endpoint not found');
        }
    }

    /** Room messages for the analysis; #16 "Open in editor", #1159 "agent-voice-*" and #1000 "building-ask" are answered for every analysis and every host. */
    private handleRoomMessage(
        messageContext: CollaborationApplicationMessageContext,
        message: CollaborationMessage,
    ): Promise<boolean> | boolean {
        if (this.peopleAdmin.handle(messageContext, message)) {
            return true;
        }
        const folder = this.analysedFolder();
        const withRoot = ROOM_HANDLERS_WITH_ROOT.get(message.type);
        if (withRoot) {
            return withRoot(messageContext, message.payload, folder, this.config.staticRoot ?? null);
        }
        const voice = VOICE_ROOM_HANDLERS.get(message.type);
        if (voice) {
            return voice(messageContext, message.payload);
        }
        if (message.type === BUILDING_ASK_MESSAGE) {
            const roots = { analysisRoot: this.config.staticRoot ?? null, folder, measureFunctions: pythonFunctionsMeasure(this.config.extensionContext) };
            return handleBuildingAskMessage(messageContext, message.payload, roots);
        }
        return this.analysisRouter.handleCollaborationMessage(messageContext, message);
    }

    public attachToNodeServer(server: http.Server): void {
        if (this.nodeServer) {
            return;
        }
        this.nodeServer = server;
        // Each endpoint leaves the other paths to their owner; one that nobody has would stay open for ever.
        server.on('upgrade', (request: http.IncomingMessage, socket: Duplex) => {
            if (!SOCKET_PATHS.has(requestPath(request.url) ?? '')) {
                socket.destroy();
            }
        });
        // Live updates (live reload, LivePanel) share the upgrade event and the
        // room's authorisation policy; channels are keyed like the watchers publish.
        this.liveChannelEndpoint = attachLiveChannelEndpoint(server, {
            authorize: (request) => this.letIn(request),
            resolveChannel: () => fileToServerMap.findFileByPort(this.config.port) ?? null,
            guestViewOf: (request) => this.viewOf(request),
        });
        const roomId = (): string => this.sessionApi.getCollaborationRoomId();
        this.collaborationRoomServer = new CollaborationRoomServer(server, ROOM_PATH, {
            roomId,
            authorizeUpgrade: (request) => this.letIn(request),
            resolveSession: (request) => this.remoteSessionAuthority.resolveCookie(request.headers.cookie),
            resolveProfile: (request) => this.visitorNames.profileOf(request),
            anonymousNames: this.remoteSessionAuthority.anonymousNames,
            isLocalRequest: (request) => this.isLocal(request),
            guestViewOf: (request) => this.viewOf(request),
            handleApplicationMessage: (messageContext, message) => this.handleRoomMessage(messageContext, message),
        });
        // Expelled from the scene or by the host: their screen-broadcast and live sockets close too (COLLAB-ROOM-3).
        this.collaborationRoomServer.onParticipantRemoved((_roomId, result) => this.peopleAdmin.expel(result, (isOut) => {
            [this.broadcastSignalingServer, this.liveChannelEndpoint].forEach((sockets) => sockets?.closeWhere((request) => !this.isLocal(request) && isOut(request)));
        }));
        this.collaborationRoomServer.onParticipantsChanged(() => this.peopleAdmin.publish());
        if (this.config.analysisSessionId) {
            this.analysisHost.publishAnalysisViewState();
        }
        const profileManager = CollaborationProfileManager.getInstance();
        this.collaborationProfileSubscription = profileManager?.onDidChange((configuration) => {
            const sessions = this.remoteSessionAuthority.updateInstallationProfile(
                profileManager.getInstallationId(),
                configuration.profile,
            );
            for (const session of sessions) {
                this.collaborationRoomServer?.updateSessionProfile(session.sessionId, session.profile);
            }
            this.collaborationRoomServer?.updateLocalProfile(configuration.profile);
        }) ?? null;
        this.broadcastSignalingServer = new ScreenBroadcastSignalingServer(
            server,
            BROADCAST_PATH,
            (request) => this.letIn(request),
            // Guests arriving through the tunnel cannot be reached peer-to-peer,
            // so their media is relayed by this server instead.
            (request) => (this.policy.isRemoteRequest(request) ? 'remote' : 'local'),
            roomId,
            (request) => (this.isLocal(request) ? 'this computer' : deviceOf(request).id),
        );
    }

}
