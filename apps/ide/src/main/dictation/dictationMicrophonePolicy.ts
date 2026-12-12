import { DICTATION_ARM_MS } from '../../shared/dictation.ts';
import { originOf } from '../security.ts';

/**
 * #951: when the workbench (an app window's own page) may have the
 * microphone, for dictation in the chat composer. The scene view keeps its
 * own rule (analysis/sceneMicrophonePolicy.ts); before this the app's windows
 * were refused every permission, and they still are for anything else.
 *
 * Granted: audio alone (never the camera), to a page on the app's own origin,
 * and only within DICTATION_ARM_MS of the renderer's `dictation.arm`, which
 * it sends when the person presses the microphone button or the dictation key.
 * So the operating system's own prompt (Windows privacy settings, macOS's
 * NSMicrophoneUsageDescription prompt) appears on the first dictation and
 * nothing else in the window can open the microphone on its own. Pure, so it
 * is unit-tested; dictationHost.ts applies it.
 */
export function allowDictationMicrophone(
    permission: string,
    details: { readonly requestingUrl: string; readonly mediaTypes?: readonly string[] | undefined },
    armedAt: number | null,
    now: number,
    appOrigins: ReadonlySet<string>,
): boolean {
    const mediaTypes = details.mediaTypes ?? [];
    if (permission !== 'media' || mediaTypes.length === 0 || mediaTypes.some((type) => type !== 'audio')) {
        return false;
    }
    if (armedAt === null || now < armedAt || now - armedAt > DICTATION_ARM_MS) {
        return false;
    }
    const origin = originOf(details.requestingUrl);
    return origin !== null && appOrigins.has(origin);
}
