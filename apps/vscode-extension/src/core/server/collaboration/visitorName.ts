import { randomBytes } from 'crypto';
import type * as http from 'http';
import { AUTO_AVATAR_ID, sanitizeCollaborationName, type CollaborationProfile } from '../../collaboration/collaborationProfile';
import { CollaborationProfileManager } from '../../collaboration/collaborationProfileManager';
import { CODEXR_COLLABORATION_RUNTIME_OUTPUT_NAME } from '../../analysis/scene-assets/collaborationComponentAsset';
import { readJsonBody, sendErrorResponse } from '../http/httpRespond';
import { renderVisitorNamePage } from '../remote/pairingPage';

/**
 * The name of who comes in from another device of the same network (#1203).
 * Guests from other networks write theirs while they are paired; these have no
 * pairing, so the first page of a shared scene they open is one that asks. It
 * is asked once per scene: the answer is a cookie of the browser, and goes with
 * its room socket.
 */
export class VisitorNames {
    /** Of this server: the answer given to another scene is not asked for again as if it were for this one. */
    private readonly scene = randomBytes(6).toString('hex');
    private readonly cookie: string;

    /** `isLocal`: from this computer; `isVisitor`: from another device of the network. Cookies do not tell the ports of a computer apart, so the name of this one does. */
    constructor(
        port: number,
        private readonly isLocal: (request: http.IncomingMessage) => boolean,
        private readonly isVisitor: (request: http.IncomingMessage) => boolean,
    ) {
        this.cookie = `codexr_visitor_${port}`;
    }

    private answerOf(request: http.IncomingMessage): { scene: string; name: string } | null {
        const entry = (request.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${this.cookie}=`));
        const [, scene, name] = /=([0-9a-f]+)\.(.*)$/.exec(entry ?? '') ?? [];
        if (scene === undefined || name === undefined) {
            return null;
        }
        try {
            return { scene, name: sanitizeCollaborationName(decodeURIComponent(name)) };
        } catch {
            return null;
        }
    }

    /**
     * Who a page with no session is. On this computer, its person as in their
     * settings: not every host opens their page with a session. A visitor, who
     * they said, or null without a name; one given before a restart still
     * counts for a page that reconnects.
     */
    public profileOf(request: http.IncomingMessage): CollaborationProfile | null {
        if (this.isLocal(request)) {
            return CollaborationProfileManager.getInstance()?.getConfiguration().profile ?? null;
        }
        const name = this.isVisitor(request) ? this.answerOf(request)?.name : '';
        return name ? { identityMode: 'custom', customName: name, avatarId: AUTO_AVATAR_ID } : null;
    }

    /** The page that asks, in the place of one that joins a room, to a visitor who has not answered for this scene; else `html`. */
    public pageFor(request: http.IncomingMessage, html: string): string {
        const asks = html.includes(CODEXR_COLLABORATION_RUNTIME_OUTPUT_NAME) && this.isVisitor(request) && this.answerOf(request)?.scene !== this.scene;
        return asks ? renderVisitorNamePage() : html;
    }

    /** `POST { name }`; an empty one goes in as User1, User2.... */
    public async handleAnswer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
        if (request.method !== 'POST') {
            sendErrorResponse(response, 405, 'Method not allowed');
            return;
        }
        const given = await readJsonBody(request).then((body) => body.name, () => null);
        const name = sanitizeCollaborationName(given);
        if (typeof given !== 'string' || (given.trim() && !name)) {
            sendErrorResponse(response, 400, 'A name has between 2 and 32 characters');
            return;
        }
        response.writeHead(204, {
            'Cache-Control': 'no-store',
            'Set-Cookie': `${this.cookie}=${this.scene}.${encodeURIComponent(name)}; HttpOnly; SameSite=Lax; Path=/`,
        });
        response.end();
    }
}
