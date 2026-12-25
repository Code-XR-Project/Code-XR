import type * as http from 'http';
import type { RemoteSessionAuthority } from '../../remote-access/remoteSessionAuthority';
import type { CollaborationApplicationMessageContext, CollaborationMessage, CollaborationRoomServer, ParticipantRemovalResult } from './collaborationRoomServer';
import { deviceOf, type ExpelledPeople, type ExpelledPerson } from './expelledPeople';
import { isAdministrator } from './roomAudience';

/**
 * What the administrators of a scene see in its panel of people, and nobody
 * else gets (#1228): who wants to join and their code, where everybody comes
 * from, who was expelled. Said again when any of it changes, and to who asks:
 * a page that just opened, or whose person was just made host.
 */
export const PEOPLE_ADMIN_MESSAGE = 'people-admin';

export interface PeopleAdminState {
    readonly waiting: readonly { readonly id: string; readonly name: string; readonly code: string | null }[];
    readonly expelled: readonly ExpelledPerson[];
    /** By peer: `local` is this computer. */
    readonly origins: Readonly<Record<string, 'local' | 'network' | 'remote'>>;
}

export interface PeopleAdminDeps {
    readonly authority: RemoteSessionAuthority;
    readonly expelled: ExpelledPeople;
    getRoom(): CollaborationRoomServer | null;
    getRoomId(): string;
}

export class PeopleAdmin {
    private readonly release: (() => void)[];
    private expiry: NodeJS.Timeout | null = null;

    constructor(private readonly deps: PeopleAdminDeps) {
        const { authority } = deps;
        this.release = [
            authority.onPairingRequest(() => this.publish()),
            authority.onPairingFailed(() => this.publish()),
            authority.onPendingRequestsChanged(() => this.publish()),
        ];
    }

    public dispose(): void {
        this.release.forEach((release) => release());
        clearTimeout(this.expiry ?? undefined);
    }

    public publish(): void {
        // A request that expires is noticed only when somebody looks.
        clearTimeout(this.expiry ?? undefined);
        const pending = this.deps.authority.listPendingPairingRequests();
        if (pending.length) {
            const next = Math.min(...pending.map(({ expiresAt }) => expiresAt));
            this.expiry = setTimeout(() => this.publish(), Math.max(0, next - Date.now()) + 50).unref();
        }
        this.deps.getRoom()?.sendToAdministrators(this.deps.getRoomId(), { type: PEOPLE_ADMIN_MESSAGE, payload: this.state() });
    }

    private state(): PeopleAdminState {
        const { authority, expelled, getRoom, getRoomId } = this.deps;
        return {
            waiting: authority.listPendingPairingRequests().map(({ requestId, displayName, code }) => ({ id: requestId, name: displayName, code })),
            expelled: expelled.list(),
            origins: Object.fromEntries((getRoom()?.getConnectedParticipants(getRoomId()) ?? []).map(({ peerId, connectionScope }) => [peerId, connectionScope])),
        };
    }

    /**
     * Whoever was removed leaves completely and the link does not work for them
     * again: `closeSockets` ends what else they had open, their other tabs go,
     * and a remote guest's session is revoked (COLLAB-ROOM-3, COLLAB-SYNC-10).
     * A page of this computer is its person's, who is only disconnected.
     */
    public expel({ removed, local, remote, sessionId, displayName, devices }: ParticipantRemovalResult, closeSockets: (isOut: (request: http.IncomingMessage) => boolean) => void): void {
        if (!removed || local) {
            return;
        }
        const { authority, expelled, getRoom } = this.deps;
        expelled.expel(displayName ?? '', devices ?? []);
        closeSockets((request) => expelled.has(deviceOf(request)) || (!!sessionId && authority.resolveCookie(request.headers.cookie)?.sessionId === sessionId));
        getRoom()?.disconnectDevices((device) => expelled.has(device));
        if (remote && sessionId) {
            authority.revokeSession(sessionId);
        }
        this.publish();
    }

    /** False when the message is not the panel's. */
    public handle(context: CollaborationApplicationMessageContext, { type, payload }: CollaborationMessage): boolean {
        if (!type.startsWith('people-')) {
            return false;
        }
        const administrator = isAdministrator(context);
        if (type === 'people-request') {
            // Everybody's page asks; who may not see it is just not answered.
            if (administrator) {
                context.send({ type: PEOPLE_ADMIN_MESSAGE, payload: this.state() });
            }
            return true;
        }
        if (!administrator) {
            throw new Error('Only the host can do this.');
        }
        const id = String(payload?.id ?? '');
        switch (type) {
            case 'people-new-code':
                try {
                    this.deps.authority.regeneratePairingCode(id);
                } catch {
                    throw new Error('Their request ran out. They have to ask to enter again.');
                }
                return true;
            case 'people-let-back':
                this.deps.expelled.letBackIn(id);
                this.publish();
                return true;
            default:
                return false;
        }
    }
}
