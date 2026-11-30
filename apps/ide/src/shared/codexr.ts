/**
 * The Code-XR view's contract (epic #392): the running servers and who is
 * connected to each (#397), the settings (#400), the scene's analysis and
 * the running analyses (#399). Types, channels and the validation of what the
 * renderer sends, kept apart from api.ts so the view's IPC lives in one place.
 *
 * The renderer names a server by the id the main process gave it in a
 * snapshot and a participant by its peer id; the main process looks both up
 * again in the core's registry, so a stale or forged id only ever finds
 * nothing.
 */

/**
 * #399: the analyses a scene's menu offers (the core's sceneModeControl.ts,
 * restated because the renderer may not import the core's server modules;
 * the main process hands the core's values over as these, so tsc keeps the
 * two in step).
 */
export interface SceneModeOption {
    readonly id: string;
    readonly label: string;
    readonly enabled: boolean;
    readonly reason: string | null;
}

export interface SceneModes {
    /** The scene's current analysis (`selection` is its Analyses menu), or null before it has one. */
    readonly active: string | null;
    readonly modes: readonly SceneModeOption[];
}

export type SceneModeResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** A remote-access state as the view shows it (the core's RemoteAccessState, reduced). */
export type ServerShareStatus = 'stopped' | 'starting' | 'shared' | 'error';

/** One person in a server's collaboration room (the core's ConnectedParticipantSummary). */
export interface ParticipantInfo {
    readonly peerId: string;
    readonly displayName: string;
    readonly role: 'host' | 'guest';
    /** `remote`: came in through the Cloudflare tunnel; `local`: this machine (the IDE binds loopback). */
    readonly scope: 'local' | 'remote';
    readonly client: 'codexr' | 'browser';
    readonly remoteAddress: string;
    /** ISO timestamp, as the core records it. */
    readonly connectedAt: string;
    /** The avatar's colour (a hex colour from the core's palette), or null for an unknown avatar. */
    readonly color: string | null;
}

/** One running Code-XR server, as the Servers section lists it. */
export interface ServerInfo {
    readonly id: string;
    /** The core's custom name (the analysed folder or file), or `localhost:<port>`. */
    readonly name: string;
    /** What it serves, e.g. `XR · deep`, from its analysis session; null when it serves no analysis. */
    readonly kind: string | null;
    readonly port: number;
    readonly protocol: 'http' | 'https';
    /** The address on this machine. */
    readonly localUrl: string;
    /** The address on the local network, or null while servers only listen on loopback (the IDE's default). */
    readonly lanUrl: string | null;
    readonly share: {
        readonly status: ServerShareStatus;
        /** The tunnel's public origin, only while shared. */
        readonly publicUrl?: string | undefined;
        readonly error?: string | undefined;
        /** Guests waiting for a pairing code. */
        readonly pendingRequests: number;
    };
    /** When it started (ms since the epoch). */
    readonly startedAt: number;
    readonly participants: readonly ParticipantInfo[];
}

export interface ServersSnapshot {
    readonly servers: readonly ServerInfo[];
    /** #400: whether cross-network connections (sharing through Cloudflare) are allowed (Settings section). */
    readonly sharingAllowed: boolean;
}

/** #400 (CI8): an avatar a person can pick (the core's COLLABORATION_AVATARS), or `auto`. */
export interface AvatarChoice {
    readonly id: string;
    readonly label: string;
    /** A hex colour from the core's palette; null for `auto`. */
    readonly color: string | null;
}

/** #400 (CI8): the server and collaboration settings the Code-XR view edits. */
export interface CodeXrSettings {
    /** The name guests see; '' for a random name per session (the core's anonymous identity). */
    readonly displayName: string;
    readonly avatarId: string;
    readonly avatars: readonly AvatarChoice[];
    /** The port the next analysis server asks for (a busy one moves to the next free port). */
    readonly defaultPort: number;
    /** Whether scenes may be shared beyond this computer through a Cloudflare quick tunnel. */
    readonly crossNetwork: boolean;
}

/** A change to one or more settings; each field is checked in the main process. */
export interface CodeXrSettingsPatch {
    readonly displayName?: string;
    readonly avatarId?: string;
    readonly defaultPort?: number;
    readonly crossNetwork?: boolean;
}

export const MIN_PORT = 1024;
export const MAX_PORT = 65535;
/** The core's limit (collaborationProfile.ts sanitizeCollaborationName). */
export const MAX_DISPLAY_NAME = 32;

/** What a server row can do; `copy-*` copy from the main process's own state, never from the page. */
export const SERVER_ACTIONS = ['open-browser', 'copy-local', 'copy-lan', 'copy-invitation', 'share', 'stop-sharing', 'stop'] as const;
export type ServerAction = (typeof SERVER_ACTIONS)[number];

export type RemoveParticipantResult =
    | { readonly removed: true; readonly sessionRevoked: boolean }
    | { readonly removed: false; readonly reason: 'gone' | 'host' | 'unsupported' };

export interface StopAllResult {
    readonly requested: number;
    readonly stopped: number;
}

export interface CodeXrViewApi {
    servers(): Promise<ServersSnapshot>;
    serverAction(serverId: string, action: ServerAction): Promise<void>;
    /** Removes a guest from a server's room; the host is refused. */
    removeParticipant(serverId: string, peerId: string): Promise<RemoveParticipantResult>;
    stopAllServers(): Promise<StopAllResult>;
    /** The servers or their participants changed (debounced in the main process). */
    onDidChangeServers(listener: (snapshot: ServersSnapshot) => void): () => void;
    /** The server of this window's scene stopped: the scene closes. */
    onDidCloseScene(listener: (event: SceneClosedEvent) => void): () => void;
    /** #400 */
    settings(): Promise<CodeXrSettings>;
    updateSettings(patch: CodeXrSettingsPatch): Promise<CodeXrSettings>;
    /** Back to the defaults: server settings, display name and avatar, cross-network connections. */
    resetSettings(): Promise<CodeXrSettings>;
    onDidChangeSettings(listener: (settings: CodeXrSettings) => void): () => void;
    /** #399: the analyses this window's scene offers and the one it shows, or null when it shows none. */
    sceneModes(): Promise<SceneModes | null>;
    /** #399: switches this window's scene to another analysis, for everyone in its room. */
    switchSceneMode(mode: string): Promise<SceneModeResult>;
    /** #399: the scene's analysis changed (from the IDE, the scene's own menu, a guest). */
    onDidChangeSceneMode(listener: (event: SceneModeEvent) => void): () => void;
    /** #399: the analysis sessions that are not closed, newest first. */
    analyses(): Promise<readonly AnalysisInfo[]>;
    analysisAction(sessionId: string, action: AnalysisAction): Promise<void>;
    onDidChangeAnalyses(listener: (analyses: readonly AnalysisInfo[]) => void): () => void;
}

/** #399: one analysis session, as the Active analyses section lists it (the core's ActiveAnalysisSummary). */
export interface AnalysisInfo {
    readonly id: string;
    readonly name: string;
    readonly targetPath: string;
    readonly targetType: 'file' | 'directory';
    readonly analysisMode: 'LivePanel' | 'XR' | 'VisualizeDOM';
    readonly isDeep: boolean;
    readonly status: 'creating' | 'analyzing' | 'monitoring' | 'error' | 'closed';
    /** Epoch milliseconds. */
    readonly startedAt: number;
    readonly serverId: string | null;
    readonly url: string | null;
    readonly error: string | null;
}

export const ANALYSIS_ACTIONS = ['open-browser', 'close'] as const;
export type AnalysisAction = (typeof ANALYSIS_ACTIONS)[number];

/** #399: the analysis the scene at `url` shows now (`selection` is its Analyses menu). */
export interface SceneModeEvent {
    readonly url: string;
    readonly active: string;
}

export const CODEXR_IPC_CHANNELS = {
    codexrServers: 'codexr:codexr:servers',
    codexrServerAction: 'codexr:codexr:server-action',
    codexrRemoveParticipant: 'codexr:codexr:remove-participant',
    codexrStopAllServers: 'codexr:codexr:stop-all-servers',
    codexrSettings: 'codexr:codexr:settings',
    codexrUpdateSettings: 'codexr:codexr:update-settings',
    codexrResetSettings: 'codexr:codexr:reset-settings',
    codexrSceneModes: 'codexr:codexr:scene-modes',
    codexrSwitchSceneMode: 'codexr:codexr:switch-scene-mode',
    codexrAnalyses: 'codexr:codexr:analyses',
    codexrAnalysisAction: 'codexr:codexr:analysis-action',
} as const;

/** The server behind a window's scene stopped (#397): the scene at `url` closes. */
export interface SceneClosedEvent {
    readonly url: string;
}

export const CODEXR_IPC_EVENTS = {
    codexrServersChanged: 'codexr:codexr:servers-changed',
    codexrSceneClosed: 'codexr:codexr:scene-closed',
    codexrSettingsChanged: 'codexr:codexr:settings-changed',
    codexrSceneModeChanged: 'codexr:codexr:scene-mode-changed',
    codexrAnalysesChanged: 'codexr:codexr:analyses-changed',
} as const;

/** Server ids are the core registry's (`server-<port>-<timestamp>`); peer ids are the room's. */
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

export function isViewId(value: unknown): value is string {
    return typeof value === 'string' && ID_PATTERN.test(value);
}

export function isServerAction(value: unknown): value is ServerAction {
    return (SERVER_ACTIONS as readonly unknown[]).includes(value);
}

/** A server action from the renderer, or an error naming what was wrong. */
export function parseServerAction(serverId: unknown, action: unknown): { readonly serverId: string; readonly action: ServerAction } {
    if (!isViewId(serverId)) {
        throw new Error('Unknown server.');
    }
    if (!isServerAction(action)) {
        throw new Error(`Unknown server action: ${String(action)}`);
    }
    return { serverId, action };
}

/** An analysis action from the renderer, or an error. */
export function parseAnalysisAction(sessionId: unknown, action: unknown): { readonly sessionId: string; readonly action: AnalysisAction } {
    if (!isViewId(sessionId)) {
        throw new Error('Unknown analysis.');
    }
    if (!(ANALYSIS_ACTIONS as readonly unknown[]).includes(action)) {
        throw new Error(`Unknown analysis action: ${String(action)}`);
    }
    return { sessionId, action: action as AnalysisAction };
}

/** An analysis to switch the scene to, as the scene's menu names it (`dependency-graph`...); the main process checks it is offered. */
export function parseSceneMode(value: unknown): string {
    if (typeof value !== 'string' || !/^[a-z][a-z-]{0,39}$/.test(value)) {
        throw new Error('Unknown analysis.');
    }
    return value;
}

/** A participant to remove, from the renderer, or an error. */
export function parseParticipantRef(serverId: unknown, peerId: unknown): { readonly serverId: string; readonly peerId: string } {
    if (!isViewId(serverId)) {
        throw new Error('Unknown server.');
    }
    if (!isViewId(peerId)) {
        throw new Error('Unknown participant.');
    }
    return { serverId, peerId };
}

/**
 * A settings change from the renderer, checked field by field: unknown
 * fields, wrong types and out-of-range ports are refused. The display name's
 * own rules (2 to 32 characters once control characters are gone) are the
 * core's, applied in the main process.
 */
export function parseSettingsPatch(value: unknown): CodeXrSettingsPatch {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('Expected a settings change.');
    }
    const record = value as Record<string, unknown>;
    const patch: { displayName?: string; avatarId?: string; defaultPort?: number; crossNetwork?: boolean } = {};
    for (const [key, field] of Object.entries(record)) {
        switch (key) {
            case 'displayName':
                if (typeof field !== 'string' || field.length > 200) {
                    throw new Error('The display name must be text.');
                }
                patch.displayName = field;
                break;
            case 'avatarId':
                if (!isViewId(field)) {
                    throw new Error('Unknown avatar.');
                }
                patch.avatarId = field;
                break;
            case 'defaultPort':
                if (typeof field !== 'number' || !Number.isInteger(field) || field < MIN_PORT || field > MAX_PORT) {
                    throw new Error(`The port must be a whole number from ${MIN_PORT} to ${MAX_PORT}.`);
                }
                patch.defaultPort = field;
                break;
            case 'crossNetwork':
                if (typeof field !== 'boolean') {
                    throw new Error('Cross-network connections are on or off.');
                }
                patch.crossNetwork = field;
                break;
            default:
                throw new Error(`Unknown setting: ${key}`);
        }
    }
    return patch;
}
