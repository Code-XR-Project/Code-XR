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
  // #682: AI interpretation. Consent: 'granted' | 'revoked' (absent: ask on first use).
  var AI_CONSENT_KEY = 'codexr:voice:ai-consent';
  var AI_TIMEOUT_MS = 15000;
  var AI_MAX_FILES = 200;
  var AI_MAX_UTTERANCE = 300;
  var MODE_SETTLE_MS = 10000;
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
    aiPending: null,
    aiSequence: 0,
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

  function recordAndAnnounce(entry) {
    voice.history.push(entry);
    if (voice.history.length > HISTORY_LIMIT) { voice.history.shift(); }
    try {
      root.document?.dispatchEvent?.(new root.CustomEvent('codexr-voice-command', { detail: { command: entry.command, result: entry.result, source: entry.source, actions: entry.actions } }));
    } catch (error) { /* no CustomEvent: nothing listens anyway */ }
  }

  function currentExecutor() {
    // Without a document nothing mounts (unit tests); the executor still gets the AI switch.
    if (!voice.executor) { voice.executor = createVoiceExecutor(root, { setAiInterpretation: setAiInterpretation }); }
    return voice.executor;
  }

  function activeModeId() {
    try { return root.CodeXRAnalysisModeRuntime?.getState?.()?.mode || 'single'; } catch (error) { return 'single'; }
  }

  function viewFiles(executor) {
    try { return executor.currentFileNames(activeModeId()) || []; } catch (error) { return []; }
  }

  // ---- Running a plan (#682) ------------------------------------------------
  // One grammar command runs exactly as before. Several actions (the local
  // scorer or the AI) run in order; after a mode switch the next action waits
  // until the new analysis is on the table, or "open the evolution and play"
  // would play the old view.

  function waitForMode(mode, done) {
    var started = Date.now();
    (function poll() {
      var state = {};
      try { state = root.CodeXRAnalysisModeRuntime?.getState?.() || {}; } catch (error) { state = {}; }
      if ((state.mode === mode && !state.transitioning) || Date.now() - started > MODE_SETTLE_MS) { root.setTimeout(done, 150); return; }
      root.setTimeout(poll, 100);
    })();
  }

  function combine(results, understood) {
    var ok = results.length > 0 && results.every(function (result) { return result.ok; });
    return {
      ok: ok,
      intent: results.length === 1 ? results[0].intent : 'sequence',
      message: results.map(function (result) { return result.message; }).join(' \u00B7 '),
      results: results.slice(),
      understood: understood
    };
  }

  function runPlan(plan, heard, typed, extra) {
    var executor = currentExecutor();
    var actions = plan.actions;
    var understood = plan.source === 'grammar' ? '' : interpreter.describeActions(actions, plan.lang);
    if (understood) { voice.hud?.setUnderstood(interpreter.describeActions(actions, plan.lang, true)); } else { voice.hud?.setHeard(heard, typed); }
    var results = [];
    var entry = { at: Date.now(), heard: heard, typed: typed, source: plan.source, command: actions[0], actions: actions, result: null };
    if (extra?.reply) { entry.reply = extra.reply; }
    function finish() {
      entry.result = actions.length === 1 && plan.source === 'grammar' ? results[0] : combine(results, understood);
      entry.done = true;
      voice.hud?.showResult(entry.result, heard);
      recordAndAnnounce(entry);
      return entry.result;
    }
    function step(index) {
      for (var at = index; at < actions.length; at++) {
        var result = executor.execute(actions[at]);
        if (result) { results.push(result); }
        if (actions[at].intent === 'mode' && result?.ok && at < actions.length - 1) {
          voice.hud?.showResult(combine(results, understood), heard);
          waitForMode(actions[at].mode, function () { step(at + 1); });
          return null;
        }
      }
      return finish();
    }
    var immediate = step(0);
    if (immediate) { return immediate; }
    // Still running: what ran so far, flagged pending.
    return Object.assign(combine(results, understood), { pending: true });
  }

  // ---- AI interpretation (#682) ---------------------------------------------

  function aiConsent() { return readStorage(AI_CONSENT_KEY); }

  /** The host transport: a test or embedder hook first, else the collaboration room to the analysis server. */
  function aiTransport() {
    var hook = root.CodeXRVoiceAiHost;
    if (typeof hook?.interpret === 'function') { return function (request) { return Promise.resolve(hook.interpret(request)); }; }
    var client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (typeof client?.sendMessage !== 'function' || typeof client?.onMessage !== 'function') { return null; }
    return function (request) {
      return new Promise(function (resolve) {
        var off = client.onMessage('voice-interpret-result', function (message) {
          var payload = message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
          if (payload.requestId !== request.requestId) { return; }
          off();
          resolve(payload);
        });
        if (client.sendMessage('voice-interpret', request) === false) { off(); resolve({ ok: false, reason: 'no-connection' }); }
      });
    };
  }

  var AI_FAILURES = {
    en: {
      unavailable: 'No AI is available in this editor{detail}. Only the built-in phrases and keywords work.',
      'no-connection': 'Not connected to the editor, so the AI cannot be asked.',
      refused: 'AI interpretation only works on the computer that runs Code-XR.',
      busy: 'The AI is still answering the previous command.',
      timeout: 'The AI did not answer within 15 seconds. Try again or use a shorter command.',
      failed: 'The AI could not interpret it{detail}.',
      empty: 'The AI did not find an action for "{heard}".',
      off: 'No command in "{heard}". AI interpretation is off (say "turn on AI interpretation").',
      declined: 'No command in "{heard}". Say "help" for examples'
    },
    es: {
      unavailable: 'No hay ninguna IA disponible en este editor{detail}. Solo funcionan las frases y palabras clave integradas.',
      'no-connection': 'No hay conexión con el editor, así que no se puede preguntar a la IA.',
      refused: 'La interpretación con IA solo funciona en el ordenador que ejecuta Code-XR.',
      busy: 'La IA todavía está respondiendo a la orden anterior.',
      timeout: 'La IA no ha respondido en 15 segundos. Inténtalo de nuevo o usa una orden más corta.',
      failed: 'La IA no ha podido interpretarlo{detail}.',
      empty: 'La IA no ha encontrado ninguna acción para "{heard}".',
      off: 'No hay ninguna orden en "{heard}". La interpretación con IA está desactivada (di "activa la IA").',
      declined: 'No hay ninguna orden en "{heard}". Di "ayuda" para ver ejemplos'
    }
  };

  function aiFailure(reason, lang, heard, detail) {
    var table = AI_FAILURES[lang] || AI_FAILURES.en;
    var template = table[reason] || table.failed;
    var cleanDetail = typeof detail === 'string' && detail ? ': ' + detail.slice(0, 160) : '';
    return template.replace('{heard}', heard).replace('{detail}', cleanDetail);
  }

  function showUnknown(reason, command, typed) {
    var result = { ok: false, intent: 'unknown', message: aiFailure(reason, command.lang, command.heard) };
    voice.hud?.setHeard(command.heard, typed);
    voice.hud?.showResult(result, command.heard);
    recordAndAnnounce({ at: Date.now(), heard: command.heard, typed: typed, source: 'none', command: command, actions: [], result: result, done: true });
    return result;
  }

  function askAi(command, typed) {
    var transport = aiTransport();
    var heard = command.heard;
    var lang = command.lang;
    var executor = currentExecutor();
    var requestId = 'vi-' + (++voice.aiSequence) + '-' + Date.now().toString(36);
    var files = viewFiles(executor).slice(0, AI_MAX_FILES);
    var entry = { at: Date.now(), heard: heard, typed: typed, source: 'ai', command: command, actions: [], result: null };
    function fail(reason, detail) {
      var result = { ok: false, intent: 'interpret', message: aiFailure(reason, lang, heard, detail), reason: reason };
      entry.result = result;
      entry.done = true;
      voice.hud?.showResult(result, heard);
      recordAndAnnounce(entry);
      return result;
    }
    if (!transport) { return fail('no-connection'); }
    if (voice.aiPending) { return fail('busy'); }
    voice.aiPending = requestId;
    voice.hud?.setThinking(heard);
    var timer = root.setTimeout(function () { finish({ ok: false, reason: 'timeout' }); }, AI_TIMEOUT_MS);
    function finish(answer) {
      if (voice.aiPending !== requestId) { return; }
      voice.aiPending = null;
      root.clearTimeout(timer);
      if (!answer || answer.ok !== true) { fail(answer?.reason || 'failed', answer?.detail); return; }
      var checked = interpreter.validateActions(answer.actions, lang, heard);
      if (!checked.actions.length) { fail('empty'); return; }
      var reply = typeof answer.reply === 'string' ? answer.reply.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) : '';
      runPlan({ source: 'ai', actions: checked.actions, lang: lang }, heard, typed, { reply: reply, dropped: checked.dropped });
    }
    try {
      transport({ requestId: requestId, utterance: heard.slice(0, AI_MAX_UTTERANCE), lang: lang, mode: activeModeId(), files: files })
        .then(finish, function (error) { finish({ ok: false, reason: 'failed', detail: String(error?.message || error) }); });
    } catch (error) {
      finish({ ok: false, reason: 'failed', detail: String(error?.message || error) });
    }
    return { ok: true, intent: 'interpret', pending: true, message: voice.hud ? '' : 'pending' };
  }

  /** Layer (c): only after (a) and (b) found nothing, and only with consent. */
  function interpretWithAi(command, typed) {
    var consent = aiConsent();
    if (consent === 'granted') { return askAi(command, typed); }
    if (consent === 'revoked') { return showUnknown('off', command, typed); }
    var immersive = !!root.document?.querySelector?.('a-scene')?.is?.('vr-mode');
    if (!voice.hud || immersive) { return showUnknown('declined', command, typed); }
    voice.hud.setHeard(command.heard, typed);
    voice.hud.showAiConsent(function (accepted) {
      if (!accepted) { showUnknown('declined', command, typed); return; }
      writeStorage(AI_CONSENT_KEY, 'granted');
      askAi(command, typed);
    });
    return { ok: false, intent: 'interpret', pending: true, consent: 'asking', message: '' };
  }

  /** "turn on / off AI interpretation": 'granted', 'revoked' or 'asking' (the card is shown). */
  function setAiInterpretation(enabled) {
    if (!enabled) {
      writeStorage(AI_CONSENT_KEY, 'revoked');
      return 'revoked';
    }
    if (aiConsent() === 'granted') { return 'granted'; }
    if (!voice.hud) { return 'asking'; }
    root.setTimeout(function () {
      voice.hud.showAiConsent(function (accepted) {
        if (accepted) {
          writeStorage(AI_CONSENT_KEY, 'granted');
          voice.hud.showResult({ ok: true, intent: 'ai', message: say(voice.lang, 'aiOn') });
        }
      });
    }, 0);
    return 'asking';
  }

  function handleTranscript(alternatives, options) {
    var list = Array.isArray(alternatives) ? alternatives : [alternatives];
    var command = pickCommand(list);
    if (!command) { return null; }
    var typed = options?.typed === true;
    var executor = currentExecutor();
    var plan = interpreter.interpretLocal(command, list, { lang: voice.lang, files: viewFiles(executor) });
    if (plan.source === 'none') { return interpretWithAi(command, typed); }
    return runPlan(plan, command.heard, typed);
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
      hideHelp: function () { voice.hud.hideHelp(); },
      setAiInterpretation: setAiInterpretation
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
    interpreter: interpreter,
    /** Layers (a) and (b) on a text without running anything: { source, actions, lang }. */
    interpret: function (text, options) {
      var command = grammar.parseCommand(text, { lang: voice.lang });
      return interpreter.interpretLocal(command, [text], Object.assign({ lang: voice.lang }, options || {}));
    },
    setAiInterpretation: setAiInterpretation,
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
        aiConsent: aiConsent() || 'unset',
        aiPending: !!voice.aiPending,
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
      pickCommand: pickCommand,
      aiFailure: aiFailure
    }
  };

  autoInit();
})(typeof window !== 'undefined' ? window : this);
