import type { ParticipantInfo, RemoveParticipantResult, ServerAction, ServerInfo, StopAllResult } from '../../shared/codexr.ts';

/**
 * #397 (CI5): the Servers section's view model: labels, order, and which
 * actions a server or a participant offers. Pure, so it is unit-tested;
 * serversSection.ts draws it.
 */

/** How long ago, short: `just now`, `5 min`, `2 h 5 min`, `3 d`. Unknown times give ''. */
export function elapsedLabel(since: string | number, now: number): string {
    const start = typeof since === 'number' ? since : Date.parse(since);
    if (!Number.isFinite(start)) {
        return '';
    }
    const seconds = Math.max(0, Math.floor((now - start) / 1000));
    if (seconds < 60) {
        return 'just now';
    }
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
        return `${minutes} min`;
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
        const rest = minutes % 60;
        return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
    }
    return `${Math.floor(hours / 24)} d`;
}

/** `connected 5 min ago`, `connected just now`. */
export function connectedLabel(connectedAt: string, now: number): string {
    const elapsed = elapsedLabel(connectedAt, now);
    return elapsed === '' ? '' : elapsed === 'just now' ? 'connected just now' : `connected ${elapsed} ago`;
}

export function userCountLabel(count: number): string {
    return count === 1 ? '1 user' : `${count} users`;
}

/** Newest server first, as they were started. */
export function sortServers(servers: readonly ServerInfo[]): ServerInfo[] {
    return [...servers].sort((a, b) => b.startedAt - a.startedAt || a.port - b.port);
}

/** The host first, then guests in the order they joined. */
export function sortParticipants(participants: readonly ParticipantInfo[]): ParticipantInfo[] {
    const time = (p: ParticipantInfo): number => {
        const value = Date.parse(p.connectedAt);
        return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
    };
    return [...participants].sort((a, b) => (a.role === b.role ? 0 : a.role === 'host' ? -1 : 1) || time(a) - time(b) || a.displayName.localeCompare(b.displayName));
}

/** `XR · deep · port 3000` (the protocol shows in its address). */
export function serverDescription(server: ServerInfo): string {
    return [server.kind ?? 'Server', `port ${server.port}`].join(' · ');
}

/** The shared badge's text, or '' while the server is not shared. */
export function shareBadge(server: ServerInfo): string {
    switch (server.share.status) {
        case 'shared': return server.share.pendingRequests > 0 ? `Shared · ${server.share.pendingRequests} waiting` : 'Shared';
        case 'starting': return 'Sharing...';
        case 'error': return 'Share failed';
        default: return '';
    }
}

/** `host · local · 127.0.0.1` (how long they have been connected goes on its own line: `connectedLabel`). */
export function participantDetail(participant: ParticipantInfo): string {
    return [participant.role, participant.scope, participant.remoteAddress].filter((part) => part !== '').join(' · ');
}

/** Not the page of this computer while it is the host: the role can be given to a guest (as the core's isRemovable, #1376). */
export function canRemove(participant: ParticipantInfo): boolean {
    return participant.role !== 'host' || participant.scope !== 'local';
}

/** The question asked before removing someone, with what it does to them (as in the extension). */
export function removeQuestion(participant: ParticipantInfo): string {
    const consequence = participant.scope === 'remote'
        ? 'The link will not work for them again while this server is open. You can let them back in from the People panel of the scene.'
        : 'They are on this computer, so they can open the scene again unless you stop the server.';
    return `Remove ${participant.displayName} from the session?\n\n${consequence}`;
}

export function removeOutcome(participant: ParticipantInfo, result: RemoveParticipantResult): string {
    if (result.removed) {
        return result.keptOut
            ? `${participant.displayName} was removed, and cannot come back in with the link.`
            : `${participant.displayName} was removed from the session.`;
    }
    switch (result.reason) {
        case 'host': return 'The host of the session cannot be removed.';
        case 'unsupported': return 'This server does not support removing participants.';
        default: return `${participant.displayName} had already left the session.`;
    }
}

export interface ServerActionItem {
    readonly action: ServerAction;
    readonly label: string;
    /** Asked before it runs (stopping a server). */
    readonly confirm?: string;
}

/**
 * What a server offers, in menu order. A network address only when there is
 * one (the IDE serves on loopback), an invitation only while shared.
 */
export function serverActions(server: ServerInfo, sharingAllowed = true): ServerActionItem[] {
    const items: ServerActionItem[] = [
        { action: 'open-browser', label: 'Open in browser' },
        { action: 'copy-local', label: 'Copy local address' },
    ];
    if (server.lanUrl) {
        items.push({ action: 'copy-lan', label: 'Copy network address' });
    }
    if (server.share.status === 'shared') {
        items.push({ action: 'copy-invitation', label: 'Copy invitation link' });
    }
    if (server.share.status === 'shared' || server.share.status === 'starting') {
        items.push({ action: 'stop-sharing', label: 'Stop sharing' });
    } else if (sharingAllowed) {
        // #400: with cross-network connections off (Settings), nothing offers to share.
        items.push({ action: 'share', label: 'Share through Cloudflare' });
    }
    const users = server.participants.filter((participant) => participant.role === 'guest').length;
    items.push({
        action: 'stop',
        label: 'Stop server',
        confirm: `Stop the server ${server.name} (port ${server.port})?${users > 0 ? `\n\n${users === 1 ? 'The guest' : `The ${users} guests`} connected to it will be disconnected.` : ''}`,
    });
    return items;
}

export function stopAllQuestion(servers: readonly ServerInfo[]): string {
    return servers.length === 1 ? 'Stop the running server?' : `Stop all ${servers.length} servers?`;
}

export function stopAllOutcome(result: StopAllResult): string {
    if (result.requested === 0) {
        return 'No server was running.';
    }
    return result.stopped === result.requested
        ? `Stopped ${result.stopped} ${result.stopped === 1 ? 'server' : 'servers'}.`
        : `Stopped ${result.stopped} of ${result.requested} servers; the others were removed from the list but did not shut down cleanly (see the Output panel).`;
}

/** What the status line says once an action ran. */
export function actionDone(action: ServerAction): string {
    switch (action) {
        case 'copy-local': return 'Local address copied.';
        case 'copy-lan': return 'Network address copied.';
        case 'copy-invitation': return 'Invitation link copied: guests join through it and a pairing code.';
        case 'share': return 'Sharing through Cloudflare.';
        case 'stop-sharing': return 'Sharing stopped; remote sessions were revoked.';
        case 'stop': return 'Server stopped.';
        default: return '';
    }
}
