import { handleVoiceInterpretMessage } from './voiceInterpretBridge';
import { VOICE_INTERPRET_MESSAGE } from '../../voice/voiceIntentCatalogue';
import { handleVoicePartialMessage, handleVoiceSpeechMessage, handleVoiceTranscribeMessage } from './voiceSpeechBridge';
import { VOICE_SPEECH_MESSAGE, VOICE_TRANSCRIBE_MESSAGE, VOICE_TRANSCRIBE_PARTIAL_MESSAGE } from '../../voice/speechProtocol';
import type { CollaborationApplicationMessageContext } from '../collaboration/collaborationRoomServer';
import { handleOpenInEditorMessage } from './editorNavigation';
import { handleSceneNoteMessage } from './sceneNotes';
import { SCENE_NOTE_MESSAGE } from '../../agent-prompts/sceneNotes';
import { handleRefactorPreviewMessage, handleRefactorProposeMessage } from './handsRefactor';
import { REFACTOR_PREVIEW_MESSAGE, REFACTOR_PROPOSE_MESSAGE } from '../../agent-prompts/handsRefactor';

/** The room messages HttpServer answers for every analysis, by type. */

type RoomHandler<A extends unknown[]> = (context: CollaborationApplicationMessageContext, payload: unknown, ...rest: A) => Promise<boolean> | boolean;

/** Room messages answered with the session's analysed folder: #16 "Open in editor", #591 scene notes, #1015 refactor proposals. */
// Maps, not object literals: a message type such as "constructor" must find nothing.
export const ROOM_HANDLERS_WITH_ROOT: ReadonlyMap<string, RoomHandler<[root: string | null]>> = new Map<string, RoomHandler<[root: string | null]>>([
    ['open-in-editor', handleOpenInEditorMessage],
    [SCENE_NOTE_MESSAGE, handleSceneNoteMessage],
    [REFACTOR_PREVIEW_MESSAGE, handleRefactorPreviewMessage],
    [REFACTOR_PROPOSE_MESSAGE, handleRefactorProposeMessage],
]);

/** #682 voice: answered for every analysis and every host, from the payload alone. */
export const VOICE_ROOM_HANDLERS: ReadonlyMap<string, RoomHandler<[]>> = new Map<string, RoomHandler<[]>>([
    [VOICE_INTERPRET_MESSAGE, handleVoiceInterpretMessage],
    [VOICE_SPEECH_MESSAGE, handleVoiceSpeechMessage],
    [VOICE_TRANSCRIBE_MESSAGE, handleVoiceTranscribeMessage],
    [VOICE_TRANSCRIBE_PARTIAL_MESSAGE, handleVoicePartialMessage],
]);
