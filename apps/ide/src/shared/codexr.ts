/**
 * The Code-XR view's contract (epic #392): the running servers and who is
 * connected to each (#397). Types, channels and the validation of what the
 * renderer sends, kept apart from api.ts so the view's IPC lives in one place.
 *
 * The renderer names a server by the id the main process gave it in a
 * snapshot and a participant by its peer id; the main process looks both up
 * again in the core's registry, so a stale or forged id only ever finds
 * nothing.
 */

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
}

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
}

export const CODEXR_IPC_CHANNELS = {
    codexrServers: 'codexr:codexr:servers',
    codexrServerAction: 'codexr:codexr:server-action',
    codexrRemoveParticipant: 'codexr:codexr:remove-participant',
    codexrStopAllServers: 'codexr:codexr:stop-all-servers',
} as const;

/** The server behind a window's scene stopped (#397): the scene at `url` closes. */
export interface SceneClosedEvent {
    readonly url: string;
}

export const CODEXR_IPC_EVENTS = {
    codexrServersChanged: 'codexr:codexr:servers-changed',
    codexrSceneClosed: 'codexr:codexr:scene-closed',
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
