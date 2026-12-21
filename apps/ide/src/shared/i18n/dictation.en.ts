/**
 * #951: dictation in the chat composer, in English. Its own module, spread
 * into messages.en.ts (like mcp.en.ts) so these keys do not edit the lines of
 * other views.
 */
export const dictationEn = {
    'dictation.start': 'Dictate',
    'dictation.stop': 'Stop dictating and insert',
    'dictation.title': 'Dictate ({key}). Speech is transcribed on this computer.',
    'dictation.titleStop': 'Stop and insert ({key}). Esc discards.',
    'dictation.command': 'Start or Stop Dictation',
    'dictation.checking': 'Preparing the speech model...',
    'dictation.listening': 'Listening... speak now',
    'dictation.listeningHint': '{key} or the button inserts · Esc discards',
    'dictation.transcribing': 'Transcribing...',
    'dictation.inserted': 'Dictated text inserted',
    'dictation.discarded': 'Dictation discarded',
    'dictation.started': 'Dictation started. Speak now.',
    'dictation.modelTitle': 'Download the speech model?',
    'dictation.modelBody': 'Dictation runs on this computer with {model}, the model the voice commands use. It is about {size} MB, downloaded once from {source}. After that, nothing you say leaves this computer.',
    'dictation.modelDownload': 'Download',
    'dictation.modelNotNow': 'Not now',
    'dictation.downloading': 'Downloading the speech model... {percent} %',
    'dictation.modelReady': 'The speech model is ready. Press the microphone again to dictate.',
    'dictation.error.unavailable': 'This build has no speech engine, so dictation is not available.',
    'dictation.error.no-connection': 'The speech service did not answer. Try again.',
    'dictation.error.not-allowed': 'The microphone was not allowed. Check the operating system\'s microphone privacy settings for Code-XR IDE.',
    'dictation.error.no-microphone': 'No microphone was found.',
    'dictation.error.no-capture': 'This window cannot record audio on this system.',
    'dictation.error.no-speech': 'No speech was heard.',
    'dictation.error.too-long': 'The dictation was longer than 30 seconds.',
    'dictation.error.busy': 'The speech model is busy. Try again in a moment.',
    'dictation.error.timeout': 'The transcription took too long.',
    'dictation.error.download-failed': 'The download failed: {detail}',
    'dictation.error.failed': 'Dictation failed: {detail}',
    'dictation.noChat': 'Open a chat to dictate into it.',
} as const;
