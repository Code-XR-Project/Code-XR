import type { AgentSessionMessage, AgentSessionsApi } from '../shared/agentSession.ts';
import { chatFootprint, footprintMayChange, type ChatFootprint } from './chatFootprint.ts';

/**
 * #525 (O23): keeps the explorer's chat footprint on the chat last shown. The
 * agent workbench says which chat came on screen and which closed; this asks
 * for the chat's transcript and pending changes through the existing session
 * calls (no new IPC) and redraws after each tool call, pending-changes count
 * or end of turn of that chat, at most a few times a second.
 */
export interface ChatFootprintFeed {
    /** A chat tab came on screen: the footprint follows it. */
    chatShown(sessionId: string): void;
    /** A chat tab closed: if it was the one followed, the footprint goes. */
    chatClosed(sessionId: string): void;
    dispose(): void;
}

const REFRESH_MS = 300;

export function createChatFootprintFeed(
    api: Pick<AgentSessionsApi, 'get' | 'changes' | 'onMessage'>,
    apply: (footprint: ChatFootprint | null) => void,
): ChatFootprintFeed {
    let current: string | null = null;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function load(sessionId: string, mine: number): Promise<void> {
        try {
            const state = await api.get(sessionId);
            const changes = await api.changes(sessionId).then((result) => result.files.map((file) => file.path), () => []);
            if (mine === generation && current === sessionId) {
                apply(chatFootprint(state, changes));
            }
        } catch {
            // The chat is gone (deleted here or in another window).
            if (mine === generation && current === sessionId) {
                current = null;
                apply(null);
            }
        }
    }

    function refresh(delay: number): void {
        clearTimeout(timer);
        const sessionId = current;
        const mine = ++generation;
        if (sessionId === null) {
            apply(null);
            return;
        }
        timer = setTimeout(() => void load(sessionId, mine), delay);
    }

    const unsubscribe = api.onMessage((message: AgentSessionMessage) => {
        if (message.kind === 'event' && message.sessionId === current && footprintMayChange(message.event.type)) {
            refresh(REFRESH_MS);
        }
    });

    return {
        chatShown(sessionId) {
            if (sessionId !== current) {
                current = sessionId;
                refresh(0);
            }
        },
        chatClosed(sessionId) {
            if (sessionId === current) {
                current = null;
                refresh(0);
            }
        },
        dispose() {
            clearTimeout(timer);
            unsubscribe();
        },
    };
}
