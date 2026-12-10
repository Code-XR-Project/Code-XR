// == codexrVoiceRuntime.js | recognition (assembled per manifest.json; see COMPONENTS.md) ==
  // Push-to-talk over the Web Speech API (SpeechRecognition, or the prefixed
  // webkitSpeechRecognition in Chromium). One utterance per press: interim
  // text streams to the caption, the final result (up to three alternatives)
  // goes to the command handler. Where the browser has no recognizer (the
  // IDE's WebKitGTK view, Firefox) `supported` is false and the HUD offers
  // the typed command box instead. Nothing here records or sends audio: the
  // browser's own engine does the transcription.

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
    'language-not-supported': { en: 'This language is not supported by the browser', es: 'El navegador no admite este idioma' }
  };

  function describeRecognitionError(code, lang) {
    var entry = ERROR_MESSAGES[code];
    if (entry) { return entry[lang] || entry.en; }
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
