/**
 * #509: at most one toast per chat. "X finished", "X needs your approval" and
 * "X failed" used to stack up one per event overnight; now a new event for a
 * chat replaces its previous toast, and opening or reading the chat closes it.
 * Pure: it holds the handles the notification center returns, no DOM.
 */

export interface NoticeHandle {
    close(): void;
}

export interface SessionNoticeTracker {
    /**
     * What a notice shown later must present to `show`: a notice prepared
     * before the chat was opened (its title is read asynchronously) is dropped.
     */
    claim(sessionId: string): number;
    /** Shows the chat's notice (`open` makes it), closing the previous one. False when `claim` went stale. */
    show(sessionId: string, claim: number, open: () => NoticeHandle): boolean;
    /** The chat was opened or read: its notice closes, and pending ones are dropped. */
    close(sessionId: string): void;
    /** The notice closed by itself (its X, its action, its timeout). */
    forget(sessionId: string, handle: NoticeHandle): void;
    /** How many chats have a notice on screen (tests). */
    readonly size: number;
}

export function createSessionNoticeTracker(): SessionNoticeTracker {
    const handles = new Map<string, NoticeHandle>();
    const generations = new Map<string, number>();
    const generation = (sessionId: string): number => generations.get(sessionId) ?? 0;
    return {
        claim: generation,
        show(sessionId, claim, open): boolean {
            if (claim !== generation(sessionId)) {
                return false;
            }
            handles.get(sessionId)?.close();
            handles.set(sessionId, open());
            return true;
        },
        close(sessionId): void {
            generations.set(sessionId, generation(sessionId) + 1);
            const handle = handles.get(sessionId);
            handles.delete(sessionId);
            handle?.close();
        },
        forget(sessionId, handle): void {
            if (handles.get(sessionId) === handle) {
                handles.delete(sessionId);
            }
        },
        get size(): number {
            return handles.size;
        },
    };
}
