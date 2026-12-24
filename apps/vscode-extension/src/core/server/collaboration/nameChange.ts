import type * as http from 'http';
import { sanitizeCollaborationName } from '../../collaboration/collaborationProfile';
import { CollaborationProfileManager } from '../../collaboration/collaborationProfileManager';
import type { RemoteSessionAuthority } from '../../remote-access/remoteSessionAuthority';
import { readJsonBody, sendErrorResponse } from '../http/httpRespond';
import { isWebSocketOriginAllowed } from '../remote/remoteAccessPolicy';
import type { CollaborationRoomServer } from './collaborationRoomServer';
import { deviceOf } from './expelledPeople';
import type { VisitorNames } from './visitorName';

export interface NameChangeDeps {
    readonly authority: RemoteSessionAuthority;
    readonly visitorNames: VisitorNames;
    getRoom(): CollaborationRoomServer | null;
}

/**
 * `POST /api/collaboration/name { name }`: what a person of the scene is called
 * from now on, asked by the page a visitor sees first (#1203) and by the panel
 * of people (#1228); an empty one is User1, User2.... Everybody changes their
 * own: a guest of the tunnel, their session's; a visitor of the local network,
 * their browser's; anybody else is this computer's person, whose name is the
 * one of their settings, here and in every other scene.
 */
export async function handleNameChange(request: http.IncomingMessage, response: http.ServerResponse, deps: NameChangeDeps): Promise<void> {
    if (request.method !== 'POST') {
        sendErrorResponse(response, 405, 'Method not allowed');
        return;
    }
    // Another web page open on this computer may send this too.
    if (!isWebSocketOriginAllowed(request)) {
        sendErrorResponse(response, 403, 'Only the scene can do this.');
        return;
    }
    const given = await readJsonBody(request).then((body) => body.name, () => null);
    const customName = sanitizeCollaborationName(given);
    if (typeof given !== 'string' || (given.trim() && !customName)) {
        sendErrorResponse(response, 400, 'A name has between 2 and 32 characters');
        return;
    }
    if (!await rename(request, response, customName, deps)) {
        sendErrorResponse(response, 503, 'The name cannot be saved here');
        return;
    }
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    response.end();
}

/** False when this computer keeps no profile. */
async function rename(request: http.IncomingMessage, response: http.ServerResponse, customName: string, { authority, visitorNames, getRoom }: NameChangeDeps): Promise<boolean> {
    const session = authority.resolveCookie(request.headers.cookie);
    if (session?.remote) {
        const renamed = authority.renameSession(session.sessionId, customName);
        if (renamed) {
            getRoom()?.updateSessionProfile(renamed.sessionId, renamed.profile);
        }
        return true;
    }
    if (visitorNames.isVisitor(request)) {
        response.setHeader('Set-Cookie', visitorNames.cookieFor(customName));
        getRoom()?.updateDeviceProfile(deviceOf(request).id, visitorNames.profileCalled(customName));
        return true;
    }
    const manager = CollaborationProfileManager.getInstance();
    await manager?.updateProfile({ ...manager.getConfiguration().profile, identityMode: customName ? 'custom' : 'anonymous', customName });
    return !!manager;
}
