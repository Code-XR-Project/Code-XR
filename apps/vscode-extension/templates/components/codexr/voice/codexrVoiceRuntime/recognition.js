// == codexrVoiceRuntime.js | recognition (assembled per manifest.json; see COMPONENTS.md) ==
// Voice in the XR scene (#619; #1159: it talks to the person's open AI chat).
// What the person says (or types after "/") goes to the AI chat they have
// open on this computer for this folder, a Claude Code session with the
// Code-XR plugin or a chat of the Code-XR IDE, as if they had typed it there,
// and the chat's answer comes back to the scene. Code-XR runs no model of its
// own on the words: the only local models are speech-to-text (localSpeech.js)
// and Code-XR's voice that reads the answers (agentSpeech.js). With no chat
// open the microphone is not offered at all.
(function registerCodeXRVoiceRuntime(root) {
  'use strict';

  // #1175: speech-to-text is the same in every browser: the scene records and
  // the host transcribes with one local model (localSpeech.js). The browser's
  // own recognizer (Web Speech) is no longer used anywhere: it sent the audio
  // to an online service in Chrome, did nothing in Brave and was missing in
  // Firefox and the IDE. This part holds what the person is told when a press
  // fails.

  var ERROR_MESSAGES = {
    'not-allowed': { en: 'Microphone permission was denied', es: 'Se ha denegado el permiso del micrófono' },
    'no-speech': { en: 'Did not hear anything', es: 'No se ha oído nada' },
    'audio-capture': { en: 'No microphone found', es: 'No se encuentra ningún micrófono' },
    'local-unavailable': { en: 'This Code-XR install has no speech engine. Update Code-XR (make update), restart Claude Code or the editor and reload this page; meanwhile press / to type', es: 'Esta instalación de Code-XR no tiene el motor de voz. Actualiza Code-XR (make update), reinicia Claude Code o el editor y recarga esta página; mientras tanto, pulsa / para escribir' },
    'local-refused': { en: 'Local speech recognition only works on the computer that runs Code-XR', es: 'El reconocimiento de voz local solo funciona en el ordenador que ejecuta Code-XR' },
    'local-no-connection': { en: 'Not connected to the editor, so your voice cannot be transcribed', es: 'No hay conexión con el editor, así que no se puede transcribir tu voz' },
    'local-busy': { en: 'Still transcribing what you said before', es: 'Todavía se está transcribiendo lo que dijiste antes' },
    'local-disconnected': { en: 'The connection to Code-XR dropped while your words were being transcribed ({detail}), so the text was lost. Try again', es: 'La conexión con Code-XR se cortó mientras se transcribía ({detail}) y el texto se perdió. Inténtalo de nuevo' },
    'local-timeout': { en: 'The transcription did not come back. Try again', es: 'La transcripción no ha llegado. Inténtalo de nuevo' },
    'local-too-long': { en: 'That was longer than two minutes. Try shorter pieces', es: 'Ha durado más de dos minutos. Prueba con partes más cortas' },
    'local-failed': { en: 'The local transcription failed', es: 'La transcripción local ha fallado' },
    'local-capture': { en: 'The microphone could not be opened', es: 'No se ha podido abrir el micrófono' },
    'local-lost': { en: 'The microphone was disconnected', es: 'El micrófono se ha desconectado' },
    'local-insecure': { en: 'The browser only gives the microphone to secure pages (https). Open the link that starts with https', es: 'El navegador solo deja usar el micrófono en páginas seguras (https). Abre el enlace que empieza por https' },
    'local-unsupported': { en: 'This browser cannot use the microphone here', es: 'Este navegador no puede usar el micrófono aquí' },
    'local-no-audio': { en: 'The browser did not let this page record audio. Allow sound for this site in the browser\'s site settings (autoplay), reload and try again', es: 'El navegador no ha dejado grabar audio a esta página. Permite el sonido para este sitio en los ajustes del sitio (reproducción automática), recarga e inténtalo de nuevo' },
    'local-no-audio-brave': { en: 'Brave did not let this page record audio. Click the lion (Brave Shields) and turn Shields off for this site, or allow autoplay for it in brave://settings/content/autoplay, then reload', es: 'Brave no ha dejado grabar audio a esta página. Pulsa el león (Brave Shields) y desactiva los escudos para este sitio, o permite la reproducción automática en brave://settings/content/autoplay, y recarga' },
    'local-silent': { en: 'The microphone only gave silence. Check it is not muted and that the right microphone is chosen for this site', es: 'El micrófono solo ha dado silencio. Comprueba que no está silenciado y que este sitio usa el micrófono correcto' },
    'local-silent-brave': { en: 'Brave only gave silence from the microphone. Click the lion (Brave Shields) and turn Shields off for this site (its fingerprinting protection alters audio), and check the microphone chosen in brave://settings/content/microphone', es: 'Brave solo ha dado silencio del micrófono. Pulsa el león (Brave Shields) y desactiva los escudos para este sitio (su protección contra huellas altera el audio), y comprueba el micrófono elegido en brave://settings/content/microphone' },
    'local-model-missing': { en: 'The speech model is not downloaded yet', es: 'El modelo de voz todavía no está descargado' }
  };

  function describeRecognitionError(code, lang, detail) {
    var entry = ERROR_MESSAGES[code];
    var suffix = /^local-(failed|capture)$/.test(code) && typeof detail === 'string' && detail ? ': ' + detail.slice(0, 120) : '';
    if (entry) { return (entry[lang] || entry.en).replace('{detail}', typeof detail === 'string' && detail ? detail.slice(0, 40) : '?') + suffix; }
    return lang === 'es' ? 'Error de reconocimiento de voz: ' + code : 'Speech recognition error: ' + code;
  }
