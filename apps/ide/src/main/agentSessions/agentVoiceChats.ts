/** #1159: the IDE's open chats as listeners of the scene's voice (core/voice/agentVoiceChats.ts). */
import { AgentVoiceChats as VoiceChats, type AgentVoiceChatsOptions } from '@codexr/core/voice/agentVoiceChats';
import type { VoiceChat } from './agentSessionService.ts';

/** A session id as a mailbox listener id (letters, digits, `-`, `_`). */
export function voiceListenerId(sessionId: string): string {
    return `ide-${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 80);
}

export class AgentVoiceChats extends VoiceChats<VoiceChat> {
    constructor(options: Omit<AgentVoiceChatsOptions<VoiceChat>, 'kind' | 'listenerId'>) {
        super({ ...options, kind: 'ide-chat', listenerId: voiceListenerId });
    }
}
