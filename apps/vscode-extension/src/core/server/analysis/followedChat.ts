import type { AgentFlowService } from '../../agent-flow/agentFlowService';
import { logTranscript, type AgentChatRoom } from './agentChatLog';

/**
 * The panel beside the shared screen shows the conversation of the session
 * Agent Flow follows (#1224), not only what is said through the scene: with
 * the VS Code extension alone the chat runs in a terminal or in its own
 * panel. The transcript is read on this computer; who may read the panel is
 * decided where every message of the chat is (remote/guestView.ts).
 *
 * A host asks for it. `/code-xr` does not: there the panel is the scene's own
 * conversation (#1202), and the rest is in the terminal beside it.
 */

let shown = false;

export function showFollowedChat(on: boolean): void {
    shown = on;
}

const CLAUDE_CODE = 'claude-code:';

/** Follows what the service has open; returns what stops it. */
export function followChatInPanel(service: AgentFlowService, room: () => AgentChatRoom | null): () => void {
    if (!shown) {
        return () => undefined;
    }
    return service.onChatMessages((source, messages, first) => {
        const target = room();
        if (target) {
            // A Claude Code chat has the same id here as when it listens to the scene (core/voice/agentVoiceMailbox.ts).
            logTranscript(target, { id: source.id.startsWith(CLAUDE_CODE) ? source.id.slice(CLAUDE_CODE.length) : source.id, label: source.agent }, messages, first);
        }
    });
}
