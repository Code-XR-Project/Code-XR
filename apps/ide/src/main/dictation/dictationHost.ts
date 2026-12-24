import { handleDictationMessage } from '@codexr/core/server/analysis/dictationHost';
import { BrowserWindow, session, type WebContents } from '../host/desktop.ts';
import { DICTATION_IPC_CHANNELS, DICTATION_IPC_EVENTS } from '../../shared/dictation.ts';
import { log } from '../log.ts';
import { allowDictationMicrophone } from './dictationMicrophonePolicy.ts';
import type { IpcHandle } from '../ipcHandle.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #951: dictation in the chat composer, the main-process side. Each message
 * of the speech protocol goes to the shared host (`@codexr/core/server/
 * analysis/dictationHost`), which answers with the scene's own handlers: the local
 * speech model under the core's storage (`speech-models/`, the one the
 * scene's consent card downloads), its audio preparation and transcript
 * cleaning. Answers go to the calling window only. The call returns at once:
 * a transcription can take seconds and its answer comes as an event.
 *
 * The microphone: the windows' session (`defaultSession`) answers audio for
 * a window that armed dictation in the last few seconds
 * (dictationMicrophonePolicy.ts) and refuses everything else, as before.
 */
export function registerDictationHandlers(handle: IpcHandle, appOrigins: ReadonlySet<string>): void {
    const armed = new Map<number, number>();
    handle(DICTATION_IPC_CHANNELS.dictationSend, (event, message) => {
        const contents = event.sender;
        const page = { id: `window-${contents.id}`, send: (reply: unknown) => sendTo(contents, reply) };
        handleDictationMessage(page, message).then((handled) => {
            if (!handled) {
                log.warn('Dictation: ignored a message that is not part of the speech protocol');
            }
        }, (error: unknown) => log.warn(`Dictation: the speech host failed: ${errorText(error)}`));
    });
    handle(DICTATION_IPC_CHANNELS.dictationArm, (event) => {
        armed.set(event.sender.id, Date.now());
    });
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
        const isWindow = BrowserWindow.fromWebContents(contents) !== null;
        const allowed = isWindow && allowDictationMicrophone(permission, details, armed.get(contents.id) ?? null, Date.now(), appOrigins);
        if (allowed) {
            armed.delete(contents.id);
            log.info('Workbench: granted the microphone for dictation');
        } else {
            log.warn(`Workbench: denied permission request: ${permission}`);
        }
        callback(allowed);
    });
}

function sendTo(contents: WebContents, message: unknown): void {
    if (!contents.isDestroyed()) {
        contents.send(DICTATION_IPC_EVENTS.dictationMessage, message);
    }
}
