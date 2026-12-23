import { AGENT_VOICE_SEND_MESSAGE, AGENT_VOICE_STATUS_MESSAGE, handleAgentVoiceSendMessage, handleAgentVoiceStatusMessage } from './agentVoiceBridge';
import { handleVoiceSpeechMessage, handleVoiceStreamMessage } from './voiceSpeechBridge';
import { VOICE_SPEECH_MESSAGE, VOICE_STREAM_MESSAGE } from '../../voice/speechProtocol';
import { handleVoiceOutputMessage } from './voiceOutputBridge';
import { VOICE_TTS_MESSAGE } from '../../voice/voiceOutputProtocol';
import { handleAgentGreetMeMessage } from './agentGreetingBridge';
import { AGENT_GREET_ME_MESSAGE } from '../../voice/agentGreeting';
import type { CollaborationApplicationMessageContext } from '../collaboration/collaborationRoomServer';
import { handleOpenInEditorMessage } from './editorNavigation';
import { handleSceneNoteMessage } from './sceneNotes';
import { SCENE_NOTE_MESSAGE } from '../../agent-prompts/sceneNotes';
import { handleRefactorPreviewMessage, handleRefactorProposeMessage } from './handsRefactor';
import { REFACTOR_PREVIEW_MESSAGE, REFACTOR_PROPOSE_MESSAGE } from '../../agent-prompts/handsRefactor';

/** The room messages HttpServer answers for every analysis, by type. */

type RoomHandler<A extends unknown[]> = (context: CollaborationApplicationMessageContext, payload: unknown, ...rest: A) => Promise<boolean> | boolean;

/** Room messages answered with the session's analysed folder: #16 "Open in editor", #591 scene notes, #1015 refactor proposals, #1159 talking to the agent. */
// Maps, not object literals: a message type such as "constructor" must find nothing.
export const ROOM_HANDLERS_WITH_ROOT: ReadonlyMap<string, RoomHandler<[root: string | null]>> = new Map<string, RoomHandler<[root: string | null]>>([
    ['open-in-editor', handleOpenInEditorMessage],
    [SCENE_NOTE_MESSAGE, handleSceneNoteMessage],
    [REFACTOR_PREVIEW_MESSAGE, handleRefactorPreviewMessage],
    [REFACTOR_PROPOSE_MESSAGE, handleRefactorProposeMessage],
    [AGENT_VOICE_STATUS_MESSAGE, handleAgentVoiceStatusMessage],
    [AGENT_VOICE_SEND_MESSAGE, handleAgentVoiceSendMessage],
]);

/** #687 local speech-to-text, #1164 Code-XR's own voice and #1200 its greeting: answered for every analysis and every host, from the payload alone. */
export const VOICE_ROOM_HANDLERS: ReadonlyMap<string, RoomHandler<[]>> = new Map<string, RoomHandler<[]>>([
    [VOICE_SPEECH_MESSAGE, handleVoiceSpeechMessage],
    [VOICE_STREAM_MESSAGE, handleVoiceStreamMessage],
    [VOICE_TTS_MESSAGE, handleVoiceOutputMessage],
    [AGENT_GREET_ME_MESSAGE, handleAgentGreetMeMessage],
]);
