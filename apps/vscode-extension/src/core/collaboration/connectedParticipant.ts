/** Which client joined a collaborative session: the CodeXR extension or a plain browser. */
export type CollaborationClientKind = 'codexr' | 'browser';

export interface ConnectedParticipantSummary {
    peerId: string;
    displayName: string;
    avatarId: string;
    clientKind: CollaborationClientKind;
    /** This computer, its local network, or another network through the tunnel. */
    connectionScope: 'local' | 'network' | 'remote';
    connectedAt: string;
    role: 'host' | 'guest';
    remoteAddress: string;
}

/**
 * Whether the person of this computer may remove them: anybody but their own
 * page while it is the host. The role alone does not say it, since the host
 * can give it to a guest (#1376).
 */
export function isRemovable(participant: Pick<ConnectedParticipantSummary, 'role' | 'connectionScope'>): boolean {
    return participant.role !== 'host' || participant.connectionScope !== 'local';
}
