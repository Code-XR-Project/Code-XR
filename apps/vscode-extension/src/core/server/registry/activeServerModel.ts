/**
 * Active Server Model
 * Type definitions for active server tracking
 */

import type { SceneModeResult, SceneModes } from '../analysis/sceneModeControl';
import type { SceneHighlightInput } from '../analysis/sceneHighlight';
import type { ConnectedParticipantSummary } from '../../collaboration/connectedParticipant';
import type { LanLink } from '../lanLinks';
import type { NetworkCertificate, NetworkOpening } from '../networkListener';
import type { RemoteSessionAuthority } from '../../remote-access/remoteSessionAuthority';

/**
 * Certificate mode used by the server
 */
export type CertMode = 'http' | 'https-default' | 'https-custom';

/**
 * Launch mode for server opening
 */
export type LaunchMode = 'browser' | 'lateralPanel';

/**
 * Server status information
 */
export type ServerStatus = 'running' | 'stopped' | 'error';

/**
 * Active server information
 */
export interface ActiveServer {
    /** Unique identifier for the server */
    id: string;
    
    /** Server port */
    port: number;
    
    /** Complete server URL */
    url: string;
    
    /** Launch mode (browser/lateralPanel) */
    launchMode: LaunchMode;
    
    /** Certificate mode (http/https-default/https-custom) */
    certMode: CertMode;
    
    /** Timestamp when server was launched */
    timestamp: number;
    
    /** Current server status */
    status: ServerStatus;

    /** Optional public tunnel state for this server. */
    remoteAccess?: RemoteAccessState;

    /** The link of the local network, while this server is open to it (lanLinks.ts). */
    lan?: LanLink;
    
    /** HTML file being served (if any) */
    htmlFile?: string;
    
    /** Custom display name for the server (overrides default filename display) */
    customName?: string;
    
    /** Server instance reference for control operations */
    serverInstance?: ActiveServerRuntime;
    
    /** Additional metadata */
    metadata?: ActiveServerMetadata;
}

/**
 * The runtime behind a registered server (HttpServer or one of the HTTPS
 * servers). Declared structurally, with only what the extension calls on it,
 * so this model stays free of the server runtime and of vscode.
 */
export interface ActiveServerRuntime {
    stop(): Promise<void>;
    forceStop(): void;
    createAuthenticatedBrowserUrl(baseUrl: string): string;
    /**
     * #178: asks the scene to reveal a file of its analysed folder; false when the file is not in it.
     * #637: `mode: 'forecast'` switches the scene to the Code Forecast first and focuses the file there;
     * #646: `'dependency-graph'` and `'evolution'` (and `'futures'`, #1006) switch to those analyses first, and `tour: true`
     * with `'forecast'` starts the Briefing tour instead of focusing the file.
     */
    revealInScene?(absolutePath: string, options?: { readonly mode?: 'forecast' | 'dependency-graph' | 'evolution' | 'futures'; readonly fly?: boolean; readonly tour?: true; readonly team?: 'show' | 'replay' | 'tour'; readonly by?: string; readonly function?: string; readonly moveCamera?: true }): boolean;
    /** #934: the host's scene preferences changed: tell the open scene (httpServer.ts). */
    sendScenePreferences?(payload: object): boolean;
    /** #1151: also serves the scene to the local network to who has the link with `key` (networkListener.ts). */
    openToNetwork?(key: string, addresses: readonly string[], certificate?: NetworkCertificate): Promise<NetworkOpening>;
    closeToNetwork?(): boolean;
    /** The people in the scene's room right now (httpServer.ts); roomFollower.ts says when they change. */
    getConnectedParticipants?(): readonly ConnectedParticipantSummary[];
    /** Out, and kept out until the scene closes unless they are a page of this computer (expelledPeople.ts). */
    removeParticipant?(peerId: string): { readonly removed: boolean; readonly keptOut: boolean };
    onConnectedParticipantsChanged?(listener: () => void): () => void;
    /** #1166: sharing with other networks (httpServer.ts, remote/guestView.ts). */
    setRemoteChatVisible?(visible: boolean): void;
    getRemoteSessionAuthority?(): RemoteSessionAuthority;
    /** A new invitation's token, and the public address its guests come in by (null: not shared). */
    createInvitation?(): string;
    setRemotePublicUrl?(publicUrl: string | null): void;
    /** Tells the guests from other networks that the share is over and cuts them; how many were told. */
    endRemoteSessions?(): number;
    notifyLocalViews?(message: string): number;
    /** #541: outlines files (and functions) of its analysed folder in the scene, or clears (null); false when none is in it. */
    highlightInScene?(inputs: readonly SceneHighlightInput[] | null): boolean;
    /** #591: marks the files of its analysed folder that carry a scene note not sent yet (absolute paths; empty clears). */
    showSceneNoteMarkers?(absolutePaths: readonly string[]): boolean;
    /** #1015: the waiting refactor proposals (core/server/analysis/handsRefactor.ts). */
    showRefactorMarkers?(entries: readonly { readonly source: string; readonly name: string; readonly target: string }[]): boolean;
    /** #339: drills the scene's table into a file or folder; false when this server cannot reach it. */
    drillDownInScene?(absolutePath: string, kind: 'file' | 'directory'): boolean;
    /** #399: the analyses the scene's menu offers, and the one it shows (sceneModeControl.ts). */
    getAnalysisModes?(): Promise<SceneModes>;
    /** #399: switches the scene's analysis for everyone in its room, as its menu would. */
    activateAnalysisMode?(mode: string): Promise<SceneModeResult>;
}

/**
 * Registration metadata, stored as given: the fields the extension reads,
 * plus whatever the launcher records (serverType, originalPort, portChanged,
 * launcherId, ...) and its callers add.
 */
export interface ActiveServerMetadata {
    host?: string;
    staticRoot?: string;
    description?: string;
    /** The analysis session the server serves, when the registration names one. */
    sessionId?: string;
    /** What kind of analysis that is: a DOM visualization gives its guests the page (sharingConsent.ts). */
    analysisMode?: string;
    [field: string]: unknown;
}

/**
 * Server action types for UI interactions
 */
export type ServerAction = 'openBrowser' | 'openPanel' | 'copyUrl' | 'stop' | 'details';

/**
 * Registry event types
 */
export type RegistryEventType = 'serverAdded' | 'serverRemoved' | 'serverUpdated' | 'registryCleared';

/**
 * Registry event data
 */
export interface RegistryEvent {
    type: RegistryEventType;
    serverId?: string;
    server?: ActiveServer;
    timestamp: number;
}
import { RemoteAccessState } from '../../remote-access/remoteAccessModel';
