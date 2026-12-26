import * as http from 'http';
import * as crypto from 'crypto';
import { nameLanguageOf } from '../../collaboration/anonymousName';
import { CollaborationProfile, DEFAULT_COLLABORATION_PROFILE } from '../../collaboration/collaborationProfile';
import { invitationTokenOf, isWholeInvitationToken } from '../../remote-access/invitationLink';
import { RemoteSessionAuthority } from '../../remote-access/remoteSessionAuthority';
import { CollaborationRoomServer } from '../collaboration/collaborationRoomServer';
import { renderInvitationErrorPage, renderPairingPage, sendGuestPage, sendNotInvited } from './pairingPage';
import {
    getRemoteAddress,
    readBearerToken,
    readJsonBody,
    sendErrorResponse,
    sendJsonResponse,
} from '../http/httpRespond';

/** What the pairing endpoints need from the server that hosts them. */
export interface RemotePairingApiDeps {
    authority: RemoteSessionAuthority;
    /** Origin the guest should be sent back to (tunnel URL when remote). */
    getOrigin(req: http.IncomingMessage): string;
    isRemoteRequest(req: http.IncomingMessage): boolean;
    /** Whether who asks may see the scene already. */
    isInside(req: http.IncomingMessage): boolean;
    /** Whether that installation of Code-XR was expelled (#1228); a browser is stopped before it gets here. */
    isExpelled(req: http.IncomingMessage, installationId: string): boolean;
    /** The collaboration room, once the server has attached it. */
    getRoom(): CollaborationRoomServer | null;
}

/**
 * The REST surface of the remote pairing flow (`/join` and `/api/remote/*`):
 * identity reservation, pairing request/confirmation, the one-shot browser
 * token exchange that mints the session cookie, and live profile updates.
 */
export class RemotePairingApi {
    constructor(private readonly deps: RemotePairingApiDeps) {}

    public async handlePairingRequest(
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): Promise<void> {
        if (req.method !== 'POST') {
            sendErrorResponse(res, 405, 'Method not allowed');
            return;
        }
        try {
            const payload = await readJsonBody(req);
            const isCodeXR = payload.clientKind === 'codexr';
            if (isCodeXR && this.deps.isExpelled(req, String(payload.installationId || ''))) {
                sendErrorResponse(res, 403, 'The host removed you from this session.');
                return;
            }
            const browserProfile = {
                identityMode: payload.identityMode === 'custom' ? 'custom' : 'anonymous',
                customName: String(payload.customName || ''),
                avatarId: DEFAULT_COLLABORATION_PROFILE.avatarId,
            } satisfies CollaborationProfile;
            const result = this.deps.authority.createPairingRequest({
                invitationToken: String(payload.invitationToken || ''),
                remoteAddress: getRemoteAddress(req),
                installationId: isCodeXR
                    ? String(payload.installationId || '')
                    : `browser-${crypto.randomUUID()}`,
                profile: isCodeXR
                    ? payload.profile as CollaborationProfile
                    : browserProfile,
                clientKind: isCodeXR ? 'codexr' : 'browser',
                identityToken: isCodeXR ? undefined : String(payload.identityToken || ''),
            });
            sendJsonResponse(res, 202, result);
        } catch (error) {
            this.sendPairingError(res, error);
        }
    }

    public async handleBrowserIdentity(
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): Promise<void> {
        if (req.method !== 'POST') {
            sendErrorResponse(res, 405, 'Method not allowed');
            return;
        }
        try {
            const payload = await readJsonBody(req);
            const result = this.deps.authority.createBrowserIdentity({
                invitationToken: String(payload.invitationToken || ''),
                remoteAddress: getRemoteAddress(req),
                language: nameLanguageOf(req.headers['accept-language']),
            });
            sendJsonResponse(res, 200, result);
        } catch (error) {
            this.sendPairingError(res, error);
        }
    }

    public async handlePairingConfirmation(
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): Promise<void> {
        if (req.method !== 'POST') {
            sendErrorResponse(res, 405, 'Method not allowed');
            return;
        }
        try {
            const payload = await readJsonBody(req);
            const result = this.deps.authority.confirmPairing(
                String(payload.requestId || ''),
                String(payload.code || ''),
                getRemoteAddress(req),
            );
            const origin = this.deps.getOrigin(req);
            const browserUrl = new URL('/api/remote/browser', origin);
            browserUrl.searchParams.set('token', result.browserToken);
            sendJsonResponse(res, 200, {
                extensionToken: result.extensionToken,
                browserUrl: browserUrl.toString(),
                expiresAt: result.expiresAt,
            });
        } catch (error) {
            this.sendPairingError(res, error);
        }
    }

    public handleBrowserTokenExchange(
        req: http.IncomingMessage,
        res: http.ServerResponse,
        requestUrl: string,
    ): void {
        if (req.method !== 'GET') {
            sendErrorResponse(res, 405, 'Method not allowed');
            return;
        }
        const token = new URL(requestUrl, 'https://codexr.local').searchParams.get('token') || '';
        const session = this.deps.authority.exchangeBrowserToken(token);
        if (!session) {
            // It is good once: opened again by who is in already, it only leads to the scene (#1383).
            if (this.deps.isInside(req)) {
                res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' });
                res.end();
            } else {
                sendNotInvited(req, res);
            }
            return;
        }
        const secure = this.deps.isRemoteRequest(req) ? '; Secure' : '';
        res.writeHead(303, {
            Location: '/',
            'Cache-Control': 'no-store',
            'Set-Cookie': `codexr_session=${session.sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${secure}`,
        });
        res.end();
    }

    public async handleRemoteProfileUpdate(
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): Promise<void> {
        if (req.method !== 'PUT') {
            sendErrorResponse(res, 405, 'Method not allowed');
            return;
        }
        try {
            const token = readBearerToken(req);
            const payload = await readJsonBody(req);
            const sessions = this.deps.authority.updateExtensionProfile(
                token,
                payload.profile as CollaborationProfile,
            );
            for (const session of sessions) {
                this.deps.getRoom()?.updateSessionProfile(session.sessionId, session.profile);
            }
            sendJsonResponse(res, 200, { profile: sessions[0]?.profile });
        } catch {
            sendErrorResponse(res, 404, 'Resource not found');
        }
    }

    public servePairingPage(res: http.ServerResponse, requestUrl: string): void {
        const invitationToken = invitationTokenOf(new URL(requestUrl, 'https://codexr.local'));
        if (!isWholeInvitationToken(invitationToken)) {
            sendGuestPage(res, 404, renderInvitationErrorPage(
                'This link is incomplete',
                'A part of it is missing. If it takes two lines where you copied it, copy both of them, or use its QR code.',
            ));
            return;
        }
        if (!this.deps.authority.isInvitationValid(invitationToken)) {
            // A guest clicking a stale link gets an explanation, not raw JSON.
            sendGuestPage(res, 404, renderInvitationErrorPage(
                'This invitation is no longer valid',
                'Invitation links only work while the host is sharing the server. Ask the host for a new link.',
            ));
            return;
        }
        sendGuestPage(res, 200, renderPairingPage(invitationToken));
    }

    /** Map authority error codes onto the HTTP statuses guests rely on. */
    private sendPairingError(res: http.ServerResponse, error: unknown): void {
        const code = error instanceof Error ? error.message : '';
        if (code === 'too-many-pairing-requests') {
            sendErrorResponse(res, 429, 'Too many pending requests');
            return;
        }
        if (code === 'invalid-pairing-code') {
            sendErrorResponse(res, 401, 'Invalid pairing code. Ask the host for a new one.');
            return;
        }
        if (code === 'pairing-code-revoked') {
            sendErrorResponse(res, 401, 'This code is no longer valid. Ask the host for a new one.');
            return;
        }
        if (code === 'pairing-address-changed') {
            sendErrorResponse(res, 409, 'Your network changed since you asked. Ask to enter again.');
            return;
        }
        if (code === 'pairing-attempts-exceeded') {
            sendErrorResponse(res, 429, 'Pairing attempts exceeded');
            return;
        }
        if (code === 'pairing-expired') {
            sendErrorResponse(res, 410, 'Pairing request expired');
            return;
        }
        if (code === 'invalid-profile') {
            sendErrorResponse(res, 400, 'Invalid collaboration profile');
            return;
        }
        if (code === 'invalid-browser-identity') {
            sendErrorResponse(res, 401, 'Invalid browser identity');
            return;
        }
        sendErrorResponse(res, 404, 'Resource not found');
    }
}
