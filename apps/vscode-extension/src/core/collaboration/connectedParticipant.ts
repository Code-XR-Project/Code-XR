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
