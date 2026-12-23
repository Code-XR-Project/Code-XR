/**
 * The invitation inside a link to join a shared scene (`/join?invite=<token>`),
 * as people really paste it (#1195). A terminal narrower than the link prints it
 * on two lines, and a copy of both brings the line break and the spaces of the
 * second one along, in the middle of the token or of the word `invite`.
 */

/** 128 random bits: enough for a link that lives while the scene is shared, and as short as a terminal needs it. */
export const INVITATION_TOKEN_BYTES = 16;
/** The same in base64url. */
const INVITATION_TOKEN_LENGTH = 22;

/** The token in `link`, without the spaces a copy added; '' when there is none. No token has a space or a plus. */
export function invitationTokenOf(link: URL): string {
    return new URLSearchParams(link.search.replace(/%20|%09|%0a|%0d|\+|\s/gi, '')).get('invite') ?? '';
}

/** Whether nothing of the token is missing: a shorter one is a link that was copied in part. */
export function isWholeInvitationToken(token: string): boolean {
    return token.length === INVITATION_TOKEN_LENGTH && /^[a-zA-Z0-9_-]+$/.test(token);
}
