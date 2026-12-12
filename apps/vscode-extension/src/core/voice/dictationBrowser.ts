/**
 * #951: the browser bundle of dictation for the VS Code extension's
 * "Dictate Prompt" webview (`dist/webview/dictation.js`, a webpack entry of
 * its own with a web target, exposed as `window.CodeXRDictation`). Nothing
 * imports this file: it only gathers the shared, DOM-free modules the page
 * script (templates/dictation/dictationPage.js) drives. The Code-XR IDE
 * imports the same modules straight from its renderer.
 */
export { createDictationSession } from './dictationSession';
export { dictationLanguage } from './dictationText';
export { canRecordAudio, createMicrophoneAudio, createRecordedAudio, decodeWav } from './dictationCapture';
export { downsampleTo16k } from './speechProtocol';
