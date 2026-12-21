import { localSceneOrigin } from './sceneUrl.ts';

/**
 * #687: what the scene view may ask for to record a voice command. The IDE's
 * webviews have no working speech recognizer (WebView2 exposes one with no
 * service behind it), so the scene records the push-to-talk audio itself and
 * sends it to the analysis server on this machine, which transcribes it
 * locally (core/voice/localSpeech.ts). Pure, so it is unit-tested;
 * `sceneView.ts` applies it.
 *
 * Granted: the microphone alone (never the camera), to a page on the scene's
 * own loopback server, the one the view was opened on. The system still asks
 * the person (Windows privacy settings, macOS's prompt with the app's
 * NSMicrophoneUsageDescription), and the scene records only while V or the
 * microphone button is held.
 */
export function allowMicrophonePermission(
    permission: string,
    details: { readonly requestingUrl: string; readonly mediaTypes?: readonly string[] | undefined },
    sceneUrl: string | null,
): boolean {
    const mediaTypes = details.mediaTypes ?? [];
    if (permission !== 'media' || mediaTypes.length === 0 || mediaTypes.some((type) => type !== 'audio')) {
        return false;
    }
    const sceneOrigin = sceneUrl ? localSceneOrigin(sceneUrl) : null;
    return sceneOrigin !== null && localSceneOrigin(details.requestingUrl) === sceneOrigin;
}
