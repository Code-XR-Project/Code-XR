import type { SceneShareState, SceneShareStatus } from '../../shared/api.ts';

/**
 * Pure pieces of sharing a scene through a Cloudflare quick tunnel (#155),
 * kept free of the host and of the core so they are unit-tested. The tunnel
 * itself is the core's `RemoteAccessManager`, as in the extension.
 */

const STATUSES: ReadonlySet<string> = new Set<SceneShareStatus>(['stopped', 'starting', 'shared', 'error']);
const MAX_ERROR_LENGTH = 500;

export const STOPPED: SceneShareState = Object.freeze({ status: 'stopped' });

/** A quick tunnel's address: `https://<name>.trycloudflare.com`, nothing else. */
export function isQuickTunnelUrl(value: unknown): value is string {
    if (typeof value !== 'string' || value.length > 2048) {
        return false;
    }
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        return false;
    }
    return parsed.protocol === 'https:'
        && /^[a-z0-9-]+\.trycloudflare\.com$/i.test(parsed.hostname)
        && parsed.port === ''
        && parsed.username === '' && parsed.password === '';
}

/**
 * The header's view of the core's `RemoteAccessState` (or of nothing: a
 * server never shared). Anything unexpected reads as `stopped`; a public URL
 * is only passed on while shared and only when it is a quick tunnel's.
 */
export function toSceneShareState(remote: unknown): SceneShareState {
    if (typeof remote !== 'object' || remote === null) {
        return STOPPED;
    }
    const record = remote as Record<string, unknown>;
    const status = record['status'];
    if (typeof status !== 'string' || !STATUSES.has(status)) {
        return STOPPED;
    }
    if (status === 'shared') {
        const publicUrl = record['publicUrl'];
        return isQuickTunnelUrl(publicUrl) ? { status, publicUrl: new URL(publicUrl).origin } : STOPPED;
    }
    if (status === 'error') {
        const error = typeof record['error'] === 'string' && record['error'] !== '' ? record['error'] : 'The remote connection failed.';
        return { status, error: error.slice(0, MAX_ERROR_LENGTH) };
    }
    return { status: status as SceneShareStatus };
}

export function sameShareState(a: SceneShareState, b: SceneShareState): boolean {
    return a.status === b.status && a.publicUrl === b.publicUrl && a.error === b.error;
}

/** #1461: the person is told what the guests will see before there is a link, and may say no. */
export async function shareIfAgreed(agree: () => Promise<boolean>, share: () => Promise<unknown>): Promise<SceneShareState> {
    return await agree() ? toSceneShareState(await share()) : STOPPED;
}

/**
 * Starts a share when its turn comes, behind the analyses that are starting.
 * Whether sharing is allowed is asked first, to answer at once, and again in
 * its turn: the person may have turned it off meanwhile (#1327).
 */
export function shareInTurn<T>(turns: { run<R>(task: () => Promise<R>): Promise<R> }, assertAllowed: () => void, start: () => Promise<T>): Promise<T> {
    assertAllowed();
    return turns.run(async () => {
        assertAllowed();
        return start();
    });
}
