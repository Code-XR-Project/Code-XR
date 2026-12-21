import type { SystemNoticeRequest } from '../../shared/agentSession.ts';

/**
 * #523: a system notification as the renderer asks for it, checked before the
 * core shows it: the page is untrusted, so the text is plain, on one line and
 * bounded, and anything malformed is refused (null). Pure, unit-tested.
 */

export const MAX_NOTICE_TITLE = 120;
export const MAX_NOTICE_BODY = 300;

function plain(value: unknown, max: number): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    // Control characters (newlines included) become spaces: one line each, as every OS shows them best.
    const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) {
        return null;
    }
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function parseSystemNotice(value: unknown): SystemNoticeRequest | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const record = value as Record<string, unknown>;
    const title = plain(record['title'], MAX_NOTICE_TITLE);
    const body = record['body'] === '' ? '' : plain(record['body'], MAX_NOTICE_BODY);
    if (title === null || body === null) {
        return null;
    }
    return { title, body, attention: record['attention'] === true };
}
