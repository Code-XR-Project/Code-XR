// == codexrVoiceRuntime.js | recognition (assembled per manifest.json; see COMPONENTS.md) ==
  // Push-to-talk over the Web Speech API (SpeechRecognition, or the prefixed
  // webkitSpeechRecognition in Chromium). One utterance per press: interim
  // text streams to the caption, the final result (up to three alternatives)
  // goes to the command handler. Where the browser has no recognizer (the
  // IDE's WebKitGTK view, Firefox) `supported` is false and the HUD offers
  // the typed command box instead. Nothing here records or sends audio: the
  // browser's own engine does the transcription. #687: where that engine is
  // missing or has no service behind it, localSpeech.js takes over.

  var RECOGNITION_LANGS = { en: 'en-US', es: 'es-ES' };

  function speechRecognitionConstructor(scope) {
    return scope.SpeechRecognition || scope.webkitSpeechRecognition || null;
  }

  var ERROR_MESSAGES = {
    'not-allowed': { en: 'Microphone permission was denied', es: 'Se ha denegado el permiso del micrófono' },
    'service-not-allowed': { en: 'This browser does not allow speech recognition here', es: 'Este navegador no permite el reconocimiento de voz aquí' },
    'no-speech': { en: 'Did not hear anything', es: 'No se ha oído nada' },
    'audio-capture': { en: 'No microphone found', es: 'No se encuentra ningún micrófono' },
    'network': { en: 'The browser speech service is unreachable', es: 'El servicio de voz del navegador no responde' },
    'language-not-supported': { en: 'This language is not supported by the browser', es: 'El navegador no admite este idioma' },
    // #687: the local recognizer (localSpeech.js).
    'local-unavailable': { en: 'Local speech recognition is not installed with this editor: type the command instead', es: 'El reconocimiento de voz local no está instalado en este editor: escribe la orden' },
    'local-refused': { en: 'Local speech recognition only works on the computer that runs Code-XR', es: 'El reconocimiento de voz local solo funciona en el ordenador que ejecuta Code-XR' },
    'local-no-connection': { en: 'Not connected to the editor, so your voice cannot be transcribed', es: 'No hay conexión con el editor, así que no se puede transcribir tu voz' },
    'local-busy': { en: 'Still transcribing the previous command', es: 'Todavía se está transcribiendo la orden anterior' },
    'local-timeout': { en: 'The transcription took too long. Try again with a shorter command', es: 'La transcripción ha tardado demasiado. Inténtalo de nuevo con una orden más corta' },
    'local-too-long': { en: 'That was longer than 30 seconds. Try a shorter command', es: 'Ha durado más de 30 segundos. Prueba con una orden más corta' },
    'local-failed': { en: 'The local transcription failed', es: 'La transcripción local ha fallado' },
    'local-capture': { en: 'The microphone could not be opened', es: 'No se ha podido abrir el micrófono' },
    'local-model-missing': { en: 'The speech model is not downloaded yet', es: 'El modelo de voz todavía no está descargado' }
  };

  function describeRecognitionError(code, lang, detail) {
    var entry = ERROR_MESSAGES[code];
    var suffix = /^local-(failed|capture)$/.test(code) && typeof detail === 'string' && detail ? ': ' + detail.slice(0, 120) : '';
    if (entry) { return (entry[lang] || entry.en) + suffix; }
    return lang === 'es' ? 'Error de reconocimiento de voz: ' + code : 'Speech recognition error: ' + code;
  }

  /**
   * handlers: onStart(), onInterim(text), onFinal(alternatives[]), onError(code), onEnd().
   * Returns { supported, start(lang), stop(), abort(), isListening() }.
   */
  function createSpeechListener(scope, handlers) {
    var Ctor = speechRecognitionConstructor(scope);
    var recognition = null;
    var listening = false;
    var deliveredFinal = false;

    function build(lang) {
      var instance = new Ctor();
      instance.lang = RECOGNITION_LANGS[lang] || RECOGNITION_LANGS.en;
      instance.continuous = false;
      instance.interimResults = true;
      instance.maxAlternatives = 3;
      instance.onstart = function () { handlers.onStart?.(); };
      instance.onresult = function (event) {
        var results = event.results || [];
        var interim = '';
        for (var index = event.resultIndex || 0; index < results.length; index++) {
          var result = results[index];
          if (result.isFinal) {
            var alternatives = [];
            for (var alt = 0; alt < result.length; alt++) {
              if (result[alt]?.transcript) { alternatives.push(String(result[alt].transcript)); }
            }
            if (alternatives.length && !deliveredFinal) {
              deliveredFinal = true;
              handlers.onFinal?.(alternatives);
            }
          } else if (result[0]?.transcript) {
            interim += result[0].transcript;
          }
        }
        if (interim) { handlers.onInterim?.(interim); }
      };
      instance.onerror = function (event) {
        var code = String(event?.error || 'unknown');
        if (code === 'aborted') { return; }
        handlers.onError?.(code);
      };
      instance.onend = function () {
        listening = false;
        recognition = null;
        handlers.onEnd?.(deliveredFinal);
      };
      return instance;
    }

    return {
      supported: !!Ctor,
      start: function (lang) {
        if (!Ctor || listening) { return false; }
        deliveredFinal = false;
        try {
          recognition = build(lang);
          recognition.start();
          listening = true;
          return true;
        } catch (error) {
          recognition = null;
          handlers.onError?.(String(error?.name || error?.message || 'start-failed'));
          return false;
        }
      },
      // Push-to-talk release: stop() still delivers the final result.
      stop: function () { if (recognition && listening) { try { recognition.stop(); } catch (error) { /* already stopped */ } } },
      abort: function () { if (recognition) { try { recognition.abort(); } catch (error) { /* already gone */ } } },
      isListening: function () { return listening; }
    };
  }
