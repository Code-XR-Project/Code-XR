// == codexrVoiceRuntime.js | registration (assembled per manifest.json; see COMPONENTS.md) ==
  // Wiring: push-to-talk (hold V, the microphone button, or Y/B on a
  // controller in a headset), the typed command box ("/"), the one-time
  // consent before the browser's speech service is used, and the public API.
  // Without a document (unit tests) nothing mounts: the grammar and the
  // executor factory are still on the API.

  var CONSENT_KEY = 'codexr:voice:consent';
  var LANG_KEY = 'codexr:voice:lang';
  var HOLD_TO_TALK_MS = 400;
  var VR_CONSENT_WINDOW_MS = 10000;
  var HISTORY_LIMIT = 20;
  var CONTROLLER_BUTTONS = [['leftController', 'ybutton'], ['rightController', 'bbutton']];

  var voice = {
    mounted: false,
    lang: 'en',
    consented: false,
    pendingStart: false,
    vrConsentArmedAt: 0,
    keyHeld: false,
    hud: null,
    listener: null,
    executor: null,
    history: []
  };

  function readStorage(key) {
    try { return root.localStorage?.getItem(key) || null; } catch (error) { return null; }
  }
  function writeStorage(key, value) {
    try { root.localStorage?.setItem(key, value); } catch (error) { /* private mode: keep it in memory */ }
  }

  function initialLanguage() {
    var stored = readStorage(LANG_KEY);
    if (stored === 'en' || stored === 'es') { return stored; }
    return /^es\b/i.test(String(root.navigator?.language || '')) ? 'es' : 'en';
  }

  /** Picks the first alternative that is a command (the engine's best guess is not always it). */
  function pickCommand(alternatives) {
    // Exact commands beat a focus (which takes any name after "show"), which beats a fuzzy guess.
    var parsed = (alternatives || []).map(function (text) { return grammar.parseCommand(text, { lang: voice.lang }); }).filter(Boolean);
    function rank(command) {
      if (command.intent === 'unknown') { return 0; }
      if (command.match !== 'exact') { return 1; }
      return command.intent === 'focus' ? 2 : 3;
    }
    var best = null;
    parsed.forEach(function (command) { if (!best || rank(command) > rank(best)) { best = command; } });
    return best;
  }

  function handleTranscript(alternatives, options) {
    var list = Array.isArray(alternatives) ? alternatives : [alternatives];
    var command = pickCommand(list);
    if (!command) { return null; }
    var executor = voice.executor || createVoiceExecutor(root, {});
    voice.hud?.setHeard(command.heard, options?.typed === true);
    var result = executor.execute(command);
    voice.hud?.showResult(result, command.heard);
    voice.history.push({ at: Date.now(), heard: command.heard, typed: options?.typed === true, command: command, result: result });
    if (voice.history.length > HISTORY_LIMIT) { voice.history.shift(); }
    try {
      root.document?.dispatchEvent?.(new root.CustomEvent('codexr-voice-command', { detail: { command: command, result: result } }));
    } catch (error) { /* no CustomEvent: nothing listens anyway */ }
    return result;
  }

  // ---- Listening ------------------------------------------------------------

  function startListening() {
    if (!voice.listener?.supported) { return false; }
    if (voice.listener.isListening()) { return true; }
    if (!voice.consented) {
      voice.pendingStart = true;
      voice.hud?.showConsent();
      return false;
    }
    return voice.listener.start(voice.lang);
  }

  function stopListening() { voice.listener?.stop(); }

  function grantConsent() {
    voice.consented = true;
    writeStorage(CONSENT_KEY, 'granted');
  }

  function onMicDown() {
    if (!voice.listener?.supported) {
      voice.hud.setHint(voice.lang === 'es'
        ? 'La voz no está disponible en este navegador: escribe la orden.'
        : 'Voice is not available in this browser: type the command instead.');
      voice.hud.openCommandBox();
      return;
    }
    if (voice.listener.isListening()) { stopListening(); return; }
    startListening();
  }

  function onMicUp(heldMs) {
    if (heldMs >= HOLD_TO_TALK_MS && voice.listener?.isListening()) { stopListening(); }
  }

  function setLang(next) {
    voice.lang = next === 'es' ? 'es' : 'en';
    writeStorage(LANG_KEY, voice.lang);
    voice.hud?.setLang(voice.lang);
  }

  // ---- Keyboard ---------------------------------------------------------------

  function isEditable(target) {
    if (!target) { return false; }
    var tag = String(target.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true;
  }

  function onKeyDown(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) { return; }
    if (event.key === '/') {
      event.preventDefault();
      voice.hud.openCommandBox();
      return;
    }
    if (event.key === 'Escape') {
      if (voice.hud.isHelpOpen()) { voice.hud.hideHelp(); }
      if (voice.hud.isConsentOpen()) { voice.hud.hideConsent(); voice.pendingStart = false; }
      voice.listener?.abort();
      return;
    }
    if ((event.key === 'v' || event.key === 'V') && !event.repeat) {
      // Or the "v" lands in the command box that an unsupported browser opens.
      event.preventDefault();
      voice.keyHeld = true;
      onMicDown();
    }
  }

  function onKeyUp(event) {
    if ((event.key === 'v' || event.key === 'V') && voice.keyHeld) {
      voice.keyHeld = false;
      if (voice.listener?.isListening()) { stopListening(); }
    }
  }

  // ---- Controllers (headset) ---------------------------------------------------

  function onControllerDown() {
    if (!voice.listener?.supported) {
      voice.hud.setVrNotice('vrUnsupported');
      root.setTimeout(function () { voice.hud.setVrNotice(''); }, 4000);
      return;
    }
    if (!voice.consented) {
      // The consent card is DOM and invisible in a headset: a second press within the window is the consent.
      if (voice.vrConsentArmedAt && Date.now() - voice.vrConsentArmedAt < VR_CONSENT_WINDOW_MS) {
        voice.vrConsentArmedAt = 0;
        voice.hud.setVrNotice('');
        grantConsent();
      } else {
        voice.vrConsentArmedAt = Date.now();
        voice.hud.setVrNotice('vrConsent');
        return;
      }
    }
    startListening();
  }

  function onControllerUp() { if (voice.listener?.isListening()) { stopListening(); } }

  function wireScene(attempt) {
    var doc = root.document;
    var scene = doc.querySelector('a-scene');
    if (!scene) {
      if (attempt < 50) { root.setTimeout(function () { wireScene(attempt + 1); }, 200); }
      return;
    }
    var ready = function () {
      voice.executor.captureInitialPose();
      CONTROLLER_BUTTONS.forEach(function (entry) {
        var controller = doc.getElementById(entry[0]);
        controller?.addEventListener(entry[1] + 'down', onControllerDown);
        controller?.addEventListener(entry[1] + 'up', onControllerUp);
      });
    };
    if (scene.hasLoaded) { ready(); } else { scene.addEventListener('loaded', ready, { once: true }); }
    scene.addEventListener('enter-vr', function () { voice.hud.setImmersive(true); });
    scene.addEventListener('exit-vr', function () { voice.hud.setImmersive(false); });
  }

  // ---- Mount ------------------------------------------------------------------

  function mount() {
    var doc = root.document;
    if (voice.mounted || !doc?.body) { return false; }
    voice.mounted = true;
    voice.lang = initialLanguage();
    voice.consented = readStorage(CONSENT_KEY) === 'granted';
    voice.hud = createVoiceHud(root, {
      onMicDown: onMicDown,
      onMicUp: onMicUp,
      onLangToggle: function () { setLang(voice.lang === 'en' ? 'es' : 'en'); },
      onSubmit: function (text) { handleTranscript([text], { typed: true }); },
      onConsent: function (accepted) {
        var wanted = voice.pendingStart;
        voice.pendingStart = false;
        if (!accepted) { return; }
        grantConsent();
        if (wanted) { startListening(); }
      }
    });
    voice.executor = createVoiceExecutor(root, {
      showHelp: function (lang) { voice.hud.showHelp(lang); },
      hideHelp: function () { voice.hud.hideHelp(); }
    });
    voice.listener = createSpeechListener(root, {
      onStart: function () { voice.hud.setListening(true); },
      onInterim: function (text) { voice.hud.setInterim(text); },
      onFinal: function (alternatives) { handleTranscript(alternatives, { typed: false }); },
      onError: function (code) {
        voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError(code, voice.lang) });
      },
      onEnd: function () { voice.hud.setListening(false); }
    });
    voice.hud.setLang(voice.lang);
    voice.hud.setSupported(voice.listener.supported);
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keyup', onKeyUp);
    wireScene(0);
    return true;
  }

  function autoInit() {
    var doc = root.document;
    if (!doc) { return; }
    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', mount, { once: true });
    } else {
      mount();
    }
  }

  root.CodeXRVoiceRuntime = {
    grammar: grammar,
    parse: function (text, options) { return grammar.parseCommand(text, Object.assign({ lang: voice.lang }, options || {})); },
    /** Runs a command as if typed in the command box. */
    run: function (text) { return handleTranscript([text], { typed: true }); },
    /** Runs recognizer output (one or more alternatives) as if spoken. */
    handleTranscript: function (alternatives) { return handleTranscript(alternatives, { typed: false }); },
    startListening: startListening,
    stopListening: stopListening,
    openCommandBox: function () { voice.hud?.openCommandBox(); },
    showHelp: function (lang) { voice.hud?.showHelp(lang); },
    hideHelp: function () { voice.hud?.hideHelp(); },
    setLang: setLang,
    mount: mount,
    getState: function () {
      return {
        mounted: voice.mounted,
        supported: !!voice.listener?.supported,
        listening: !!voice.listener?.isListening(),
        lang: voice.lang,
        consented: voice.consented,
        helpOpen: !!voice.hud?.isHelpOpen(),
        commandBoxOpen: !!voice.hud?.isCommandBoxOpen(),
        last: voice.history.length ? voice.history[voice.history.length - 1] : null,
        history: voice.history.slice()
      };
    },
    __testing: {
      createVoiceExecutor: createVoiceExecutor,
      createSpeechListener: createSpeechListener,
      describeRecognitionError: describeRecognitionError,
      stepSpeed: stepSpeed,
      say: say,
      MESSAGES: MESSAGES,
      pickCommand: pickCommand
    }
  };

  autoInit();
})(typeof window !== 'undefined' ? window : this);
