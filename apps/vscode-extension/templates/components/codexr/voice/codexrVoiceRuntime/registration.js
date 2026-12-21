// == codexrVoiceRuntime.js | registration (assembled per manifest.json; see COMPONENTS.md) ==
  // Wiring: push-to-talk (hold V, the microphone button, or Y/B on a
  // controller in a headset), the typed command box ("/"), the one-time
  // consent before the browser's speech service is used, the choice between
  // that service and the local engine (#687), and the public API.
  // Without a document (unit tests) nothing mounts: the grammar and the
  // executor factory are still on the API.

  var CONSENT_KEY = 'codexr:voice:consent';
  var LANG_KEY = 'codexr:voice:lang';
  var HOLD_TO_TALK_MS = 400;
  var VR_CONSENT_WINDOW_MS = 10000;
  var VR_HELP_MS = 12000;
  var VR_AI_CONSENT_MS = 6000;
  var HISTORY_LIMIT = 20;
  // #682: AI interpretation. Consent: 'granted' | 'revoked' (absent: ask on first use).
  var AI_CONSENT_KEY = 'codexr:voice:ai-consent';
  var AI_TIMEOUT_MS = 15000;
  var AI_MAX_FILES = 200;
  var AI_MAX_UTTERANCE = 300;
  var MODE_SETTLE_MS = 10000;
  // #687: which recognizer: 'auto' (default), 'browser' or 'local' (localStorage);
  // a browser engine that failed with no service behind it is remembered for the session.
  var ENGINE_KEY = 'codexr:voice:engine';
  var BROWSER_FAILED_KEY = 'codexr:voice:browser-failed';
  var NO_SERVICE_ERRORS = { network: true, 'service-not-allowed': true };
  var CONTROLLER_BUTTONS = [['leftController', 'ybutton'], ['rightController', 'bbutton']];
  // #714: the host's defaults (codeXR.voice.* in VS Code, Settings > Voice in
  // the Code-XR IDE), written into the scene by the core as JSON. Missing or
  // malformed values are the defaults, so a page without it behaves as before.
  var SCENE_PREFERENCES_ID = 'codexr-scene-preferences';

  var voice = {
    mounted: false,
    disabledByHost: false,
    // #714: the recognizer picked in this page (setEngine), over the host's default.
    engineChoice: null,
    lang: 'en',
    consented: false,
    pendingStart: false,
    vrConsentArmedAt: 0,
    vrNoticeToken: 0,
    vrNoticeKey: '',
    keyHeld: false,
    hud: null,
    listener: null,
    browserListener: null,
    localListener: null,
    speechDeclined: false,
    executor: null,
    aiPending: null,
    aiSequence: 0,
    history: []
  };

  function readStorage(key) {
    try { return root.localStorage?.getItem(key) || null; } catch (error) { return null; }
  }
  function readSession(key) {
    try { return root.sessionStorage?.getItem(key) || null; } catch (error) { return null; }
  }
  function writeSession(key, value) {
    try { root.sessionStorage?.setItem(key, value); } catch (error) { /* private mode: this page only */ }
  }
  function writeStorage(key, value) {
    try { root.localStorage?.setItem(key, value); } catch (error) { /* private mode: keep it in memory */ }
  }

  /** #714: { enabled, language, engine, aiInterpretation } from the scene's preferences element. */
  function hostPreferences() {
    var parsed = null;
    try {
      var node = root.document?.getElementById?.(SCENE_PREFERENCES_ID);
      var text = node ? String(node.textContent || '').trim() : '';
      parsed = text ? JSON.parse(text) : null;
    } catch (error) { parsed = null; }
    var prefs = parsed && typeof parsed.voice === 'object' && parsed.voice ? parsed.voice : {};
    return {
      enabled: prefs.enabled !== false,
      language: prefs.language === 'en' || prefs.language === 'es' ? prefs.language : 'auto',
      engine: prefs.engine === 'browser' || prefs.engine === 'local' ? prefs.engine : 'auto',
      aiInterpretation: prefs.aiInterpretation === 'off' ? 'off' : 'ask'
    };
  }

  function initialLanguage() {
    // #714: a language the host chose wins; 'auto' keeps the scene's last choice.
    var chosen = hostPreferences().language;
    if (chosen !== 'auto') { return chosen; }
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

  /**
   * #697: what is being understood while the person speaks (Web Speech
   * interim results and the local engine's partial transcripts): the words,
   * and the command the grammar or the local scorer already makes of them.
   * Nothing runs until the key is released; the AI is never asked here.
   */
  function showLive(text) {
    var words = String(text || '').trim();
    if (!words) { return; }
    var understood = '';
    try {
      var plan = interpreter.interpretLocal(grammar.parseCommand(words, { lang: voice.lang }), [words], { lang: voice.lang, files: viewFiles(currentExecutor()) });
      if (plan?.actions?.length) { understood = interpreter.describeActions(plan.actions, plan.lang || voice.lang, true); }
    } catch (error) { understood = ''; }
    voice.hud.setInterim(words, understood);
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

  function aiConsent() {
    // #714: the host turned AI interpretation off: never asked, never sent.
    if (hostPreferences().aiInterpretation === 'off') { return 'revoked'; }
    return readStorage(AI_CONSENT_KEY);
  }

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
    if (!voice.hud || isImmersive()) { return showUnknown('declined', command, typed); }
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
    if (enabled && hostPreferences().aiInterpretation === 'off') { return 'revoked'; }
    if (!enabled) {
      writeStorage(AI_CONSENT_KEY, 'revoked');
      return 'revoked';
    }
    if (aiConsent() === 'granted') { return 'granted'; }
    if (!voice.hud) { return 'asking'; }
    // The consent card is DOM, invisible in a headset (#707 N10): say where to accept it, as for the speech model.
    if (isImmersive()) {
      showVrNotice('vrAiConsent', VR_AI_CONSENT_MS);
      return 'asking';
    }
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
    var typed = options?.typed === true;
    if (!command) {
      // Typed text with no words in it ("???"): the box answers it like any
      // other sentence with no command, instead of swallowing it. A silent
      // spoken transcript stays silent.
      var heard = String(list[0] || '').trim();
      return typed && heard ? showUnknown('declined', { heard: heard, lang: voice.lang, intent: 'unknown' }, true) : null;
    }
    // A new command answers a still-open AI card for an earlier sentence: "not now".
    // Left up, it sat over the scene and its "Use the AI" later sent the stale sentence.
    if (voice.hud?.consentKind?.() === 'ai') { voice.hud.hideConsent(); }
    var executor = currentExecutor();
    var plan = interpreter.interpretLocal(command, list, { lang: voice.lang, files: viewFiles(executor) });
    if (plan.source === 'none') {
      // #1002: a building waiting for a question (Ask pressed) takes any sentence that is not a command.
      if (root.CodeXRDrillDownRuntime?.talk?.isArmed?.()) {
        return runPlan({ source: 'grammar', lang: command.lang || voice.lang, actions: [{ intent: 'ask', lang: command.lang || voice.lang, heard: command.heard, text: command.text, query: null, question: command.heard }] }, command.heard, typed);
      }
      return interpretWithAi(command, typed);
    }
    return runPlan(plan, command.heard, typed);
  }

  // ---- Listening ------------------------------------------------------------

  function startListening() {
    if (!voice.listener?.supported) { return false; }
    if (voice.listener.isListening()) { return true; }
    if (voice.listener.isBusy?.()) {
      voice.hud?.showResult({ ok: false, intent: 'error', message: describeRecognitionError('local-busy', voice.lang) });
      return false;
    }
    // The browser's own service needs the voice consent; the local engine asks before its one download instead.
    if (!voice.listener.local && !voice.consented) {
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

  // Shared with every page shortcut (codexrCommonRuntime.js loads before this runtime).
  function isEditable(target) { return root.CodeXRCommonRuntime.isEditableTarget(target); }

  function onKeyDown(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) { return; }
    if (event.key === '/') {
      event.preventDefault();
      voice.hud.openCommandBox();
      return;
    }
    if (event.key === 'Escape') {
      if (voice.hud.isHelpOpen()) { voice.hud.hideHelp(); }
      // The box stays open after a command; once a click took the focus out of it, Esc still closes it.
      voice.hud.closeCommandBox();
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

  function isImmersive() {
    var scene = root.document?.querySelector?.('a-scene');
    return !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
  }

  /**
   * "help": the DOM help card, or in a headset, where that card is invisible
   * (and would still be open on exit), a few example phrases on the VR notice (#707 N10).
   */
  function openHelp(lang) {
    if (!voice.hud) { return; }
    var shown = lang === 'es' || lang === 'en' ? lang : voice.lang;
    if (isImmersive()) {
      voice.hud.hideHelp();
      showVrNotice('vrHelp', VR_HELP_MS, null, buildVrHelp(shown, grammar.HELP_SECTIONS, root.CodeXRTextFont || null));
      return;
    }
    voice.hud.showHelp(shown);
  }

  function closeHelp() {
    if (!voice.hud) { return; }
    voice.hud.hideHelp();
    if (voice.vrNoticeKey === 'vrHelp') { showVrNotice(''); }
  }

  /**
   * Shows a VR notice (or clears it with ''), cleared after `ms` when given. Each
   * call takes a new token, so a timer only ever clears its own notice, never a
   * newer one that replaced it (#747). `onExpire` runs when its own timer clears it;
   * `text`, when given, is shown instead of the key's copy.
   */
  function showVrNotice(key, ms, onExpire, text) {
    var token = voice.vrNoticeToken = voice.vrNoticeToken + 1;
    voice.vrNoticeKey = key || '';
    voice.hud.setVrNotice(key, text);
    if (key && ms) {
      root.setTimeout(function () {
        if (voice.vrNoticeToken !== token) { return; }
        voice.vrNoticeToken += 1;
        voice.vrNoticeKey = '';
        voice.hud.setVrNotice('');
        if (onExpire) { onExpire(); }
      }, ms);
    }
  }

  function onControllerDown() {
    if (!voice.listener?.supported) {
      showVrNotice('vrUnsupported', 4000);
      return;
    }
    if (!voice.listener.local && !voice.consented) {
      // The consent card is DOM and invisible in a headset: a second press within the window is the consent.
      if (voice.vrConsentArmedAt && Date.now() - voice.vrConsentArmedAt < VR_CONSENT_WINDOW_MS) {
        voice.vrConsentArmedAt = 0;
        showVrNotice('');
        grantConsent();
      } else {
        voice.vrConsentArmedAt = Date.now();
        // The window closes with the notice on it: no "press again" left once a press no longer consents.
        showVrNotice('vrConsent', VR_CONSENT_WINDOW_MS, function () { voice.vrConsentArmedAt = 0; });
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
    scene.addEventListener('enter-vr', function () {
      // An open help card would sit invisible behind the headset and still be there on exit (#707 N10).
      voice.hud.hideHelp();
      voice.hud.setImmersive(true);
    });
    scene.addEventListener('exit-vr', function () { voice.hud.setImmersive(false); });
  }

  // ---- Recognizer choice and the local engine (#687) ---------------------------

  function wantsLocal() {
    // #714: this page's choice, else the host's default, else the last choice stored by a scene.
    var hostEngine = hostPreferences().engine;
    var preference = voice.engineChoice || (hostEngine !== 'auto' ? hostEngine : null) || readStorage(ENGINE_KEY);
    if (preference === 'local') { return true; }
    if (preference === 'browser') { return false; }
    // The Code-XR IDE's webviews have no working recognizer (WebView2 has no service behind it).
    return !voice.browserListener?.supported || readSession(BROWSER_FAILED_KEY) === 'true' || !!root.CodeXRHostBridge;
  }

  function useEngine() {
    var local = voice.localListener?.supported && wantsLocal();
    voice.listener = local ? voice.localListener : voice.browserListener;
    voice.hud?.setSupported(!!voice.listener?.supported);
    return local ? 'local' : 'browser';
  }

  function speechNotice(message, ok) {
    voice.hud?.showResult({ ok: !!ok, intent: 'speech', message: message });
  }

  function downloadModel() {
    var transport = speechTransport(root);
    if (!transport) { speechNotice(describeRecognitionError('local-no-connection', voice.lang)); return; }
    voice.hud.setDownload({ received: 0, total: 0 });
    transport.download(function (status) { voice.hud.setDownload(status); }).then(function (status) {
      if (status?.state === 'ready') {
        voice.localListener.setModelReady(true);
        voice.hud.clearCaption();
        speechNotice(voice.hud.text('localReady'), true);
        return;
      }
      voice.hud.clearCaption();
      speechNotice((voice.lang === 'es' ? 'No se ha podido descargar el modelo de voz' : 'The speech model could not be downloaded') + (status?.detail ? ': ' + String(status.detail).slice(0, 160) : ''));
    }, function (error) {
      voice.hud.clearCaption();
      speechNotice(describeRecognitionError('local-failed', voice.lang, String(error?.message || error)));
    });
  }

  /** The local engine's model is not ready: offer the download (once a session), or show its progress. */
  function onModelStatus(status) {
    if (status?.state === 'downloading') { voice.hud.setDownload(status); return; }
    if (isImmersive()) {
      showVrNotice('vrModel', 5000);
      return;
    }
    if (voice.speechDeclined) {
      voice.hud.setHint(voice.hud.text('localDeclined'));
      voice.hud.openCommandBox();
      return;
    }
    if (status?.state === 'failed' && status.detail) { speechNotice(String(status.detail).slice(0, 200)); }
    voice.hud.showSpeechConsent(status?.model, function (accepted) {
      if (!accepted) {
        voice.speechDeclined = true;
        voice.hud.setHint(voice.hud.text('localDeclined'));
        return;
      }
      downloadModel();
    });
  }

  /** The browser said its service is not there: remember it, use the local engine from now on. */
  function fallBackToLocal(code) {
    if (!NO_SERVICE_ERRORS[code] || !voice.localListener?.supported || voice.listener !== voice.browserListener) { return false; }
    writeSession(BROWSER_FAILED_KEY, 'true');
    useEngine();
    voice.hud.setHint(voice.hud.text('localSwitch'));
    // Still holding V: carry on with the local engine; a click starts it on the next press.
    if (voice.keyHeld) { root.setTimeout(startListening, 0); }
    return true;
  }

  /** 'auto' | 'browser' | 'local': which recognizer to use; returns the one now in use. */
  function setEngine(name) {
    if (name === 'auto' || name === 'browser' || name === 'local') {
      writeStorage(ENGINE_KEY, name);
      voice.engineChoice = name;
    }
    return useEngine();
  }

  // ---- Mount ------------------------------------------------------------------

  function mount() {
    var doc = root.document;
    if (voice.mounted || !doc?.body) { return false; }
    // #714: voice commands turned off by the host: no microphone button, no command box, no keys.
    if (!hostPreferences().enabled) { voice.disabledByHost = true; return false; }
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
      showHelp: openHelp,
      hideHelp: closeHelp,
      setAiInterpretation: setAiInterpretation
    });
    voice.browserListener = createSpeechListener(root, {
      onStart: function () { voice.hud.setListening(true); },
      onInterim: showLive,
      onFinal: function (alternatives) { handleTranscript(alternatives, { typed: false }); },
      onError: function (code) {
        if (fallBackToLocal(code)) { return; }
        voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError(code, voice.lang) });
      },
      onEnd: function () { voice.hud.setListening(false); }
    });
    voice.localListener = createLocalSpeechListener(root, {
      onStart: function () { voice.hud.setListening(true); },
      onPartial: showLive,
      onTranscribing: function () { voice.hud.setListening(false); voice.hud.setTranscribing(); },
      onFinal: function (alternatives) { handleTranscript(alternatives, { typed: false }); },
      onError: function (code, detail) {
        voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError(code, voice.lang, detail) });
      },
      onModel: onModelStatus,
      onEnd: function () { voice.hud.setListening(false); }
    }, function () { return speechTransport(root); });
    voice.hud.setLang(voice.lang);
    useEngine();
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
    /** #687: 'auto' | 'browser' | 'local'; returns the recognizer now in use. */
    setEngine: setEngine,
    parse: function (text, options) { return grammar.parseCommand(text, Object.assign({ lang: voice.lang }, options || {})); },
    /** Runs a command as if typed in the command box. */
    run: function (text) { return handleTranscript([text], { typed: true }); },
    /** Runs recognizer output (one or more alternatives) as if spoken. */
    handleTranscript: function (alternatives) { return handleTranscript(alternatives, { typed: false }); },
    startListening: startListening,
    stopListening: stopListening,
    openCommandBox: function () { voice.hud?.openCommandBox(); },
    showHelp: openHelp,
    hideHelp: closeHelp,
    setLang: setLang,
    mount: mount,
    /** #714: the host's voice defaults as this page reads them. */
    hostPreferences: hostPreferences,
    getState: function () {
      return {
        mounted: voice.mounted,
        disabledByHost: voice.disabledByHost,
        supported: !!voice.listener?.supported,
        engine: voice.listener && voice.listener === voice.localListener ? 'local' : 'browser',
        transcribing: !!voice.listener?.isBusy?.(),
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
      createLocalSpeechListener: createLocalSpeechListener,
      downsampleTo16k: downsampleTo16k,
      encodePcm16: encodePcm16,
      chunkPcm: chunkPcm,
      describeRecognitionError: describeRecognitionError,
      stepSpeed: stepSpeed,
      say: say,
      MESSAGES: MESSAGES,
      pickCommand: pickCommand,
      aiFailure: aiFailure,
      showLive: showLive,
      /** Tests: a stand-in HUD for showLive without a document. */
      setHudForTests: function (hud) { voice.hud = hud; },
      /** Tests: a stand-in recognizer for the controller path (#707). */
      setListenerForTests: function (listener) { voice.listener = listener; },
      onControllerDown: onControllerDown,
      showVrNotice: showVrNotice,
      buildVrCaption: buildVrCaption,
      buildVrHelp: buildVrHelp,
      openHelp: openHelp,
      onModelStatus: onModelStatus,
      closeHelp: closeHelp,
      VR_HELP_MS: VR_HELP_MS,
      VR_CONSENT_WINDOW_MS: VR_CONSENT_WINDOW_MS
    }
  };

  autoInit();
})(typeof window !== 'undefined' ? window : this);
