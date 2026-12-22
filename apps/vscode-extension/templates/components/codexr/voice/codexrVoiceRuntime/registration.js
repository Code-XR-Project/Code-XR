// == codexrVoiceRuntime.js | registration (assembled per manifest.json; see COMPONENTS.md) ==
  // Wiring: push-to-talk (hold V, the microphone button, or Y/B on a
  // controller in a headset), the typed box ("/"), the one-time consent before
  // the browser's speech service is used, the choice between that service and
  // the local speech-to-text engine (#687), the link to the open AI chat
  // (#1159, agentLink.js) and the public API. The microphone, the typed box and
  // their keys exist only while a chat is open for this folder.
  // Without a document (unit tests) nothing mounts.

  var CONSENT_KEY = 'codexr:voice:consent';
  var LANG_KEY = 'codexr:voice:lang';
  var HOLD_TO_TALK_MS = 400;
  var VR_CONSENT_WINDOW_MS = 10000;
  var VR_SENT_MS = 4000;
  var HISTORY_LIMIT = 20;
  // #687: which recognizer: 'auto' (default), 'browser' or 'local' (localStorage);
  // a browser engine that failed with no service behind it is remembered for the session.
  var ENGINE_KEY = 'codexr:voice:engine';
  var BROWSER_FAILED_KEY = 'codexr:voice:browser-failed';
  // #1164: which Whisper transcribes where the scene does it itself: 'accurate' (large-v3-turbo) or 'fast' (small).
  var SPEECH_MODEL_KEY = 'codexr:voice:speech-model';
  var NO_SERVICE_ERRORS = { network: true, 'service-not-allowed': true, silent: true };
  // A browser recognizer that ends this many presses in a row with no text and no error has no service behind it (Brave).
  var SILENT_ENDS_TO_SWITCH = 2;
  var SILENT_MIN_MS = 2000;
  var CONTROLLER_BUTTONS = [['leftController', 'ybutton'], ['rightController', 'bbutton']];
  // #714: the host's defaults (codeXR.voice.* in VS Code, Settings > Voice in
  // the Code-XR IDE), written into the scene by the core as JSON. Missing or
  // malformed values are the defaults, so a page without it behaves as before.
  var SCENE_PREFERENCES_ID = 'codexr-scene-preferences';

  var SEND_FAILURES = {
    en: {
      'no-agent': 'No AI chat is open for this project any more.',
      'no-connection': 'Not connected to Code-XR, so nothing was sent.',
      'not-local': 'Only the computer that runs Code-XR can talk to its chat.',
      timeout: 'Code-XR did not answer in time: nothing was sent.',
      failed: 'It could not be sent to the chat.'
    },
    es: {
      'no-agent': 'Ya no hay ningún chat de IA abierto para este proyecto.',
      'no-connection': 'No hay conexión con Code-XR, así que no se ha enviado nada.',
      'not-local': 'Solo el ordenador que ejecuta Code-XR puede hablar con su chat.',
      timeout: 'Code-XR no ha respondido a tiempo: no se ha enviado nada.',
      failed: 'No se ha podido enviar al chat.'
    }
  };

  var voice = {
    mounted: false,
    disabledByHost: false,
    // #714: the recognizer picked in this page (setEngine), over the host's default.
    engineChoice: null,
    // #1168: the host's preferences as they changed since the page loaded.
    hostPayload: null,
    speechModelChoice: null,
    lang: 'en',
    consented: false,
    pendingStart: false,
    vrConsentArmedAt: 0,
    vrNoticeToken: 0,
    vrNoticeKey: '',
    keyHeld: false,
    hud: null,
    link: null,
    speaker: null,
    agents: [],
    agent: null,
    listener: null,
    browserListener: null,
    localListener: null,
    speechDeclined: false,
    sending: false,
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

  /** #714: { enabled, language, engine, readAloud, speechModel } from the scene's preferences element, or from the last change of them (#1168). */
  function hostPreferences() {
    var parsed = voice.hostPayload;
    try {
      var node = root.document?.getElementById?.(SCENE_PREFERENCES_ID);
      var text = node ? String(node.textContent || '').trim() : '';
      parsed = parsed || (text ? JSON.parse(text) : null);
    } catch (error) { parsed = null; }
    var prefs = parsed && typeof parsed.voice === 'object' && parsed.voice ? parsed.voice : {};
    return {
      enabled: prefs.enabled !== false,
      language: prefs.language === 'en' || prefs.language === 'es' ? prefs.language : 'auto',
      engine: prefs.engine === 'browser' || prefs.engine === 'local' ? prefs.engine : 'auto',
      readAloud: prefs.readAloud === 'answer' || prefs.readAloud === 'off' ? prefs.readAloud : 'all',
      // #1164: the transcribing model the person picked in the settings, or null: the scene asks.
      speechModel: prefs.speechModel === 'accurate' || prefs.speechModel === 'fast' ? prefs.speechModel : null
    };
  }

  /** #1168: the person changed the settings with the scene open. Only what changed is applied: the rest stays as they left it here. */
  function onHostPreferences(payload) {
    var before = hostPreferences();
    voice.hostPayload = payload && typeof payload === 'object' ? payload : null;
    var next = hostPreferences();
    if (next.language !== before.language && next.language !== 'auto') { setLang(next.language); }
    if (next.engine !== before.engine) {
      voice.engineChoice = null;
      if (voice.mounted) { voice.listener?.abort?.(); useEngine(); }
    }
    if (next.speechModel !== before.speechModel) {
      voice.speechModelChoice = null;
      // Whether that one is on this computer is asked at the next press.
      voice.localListener?.setModelReady(false);
      if (voice.mounted) { useEngine(); }
    }
    if (next.readAloud !== before.readAloud && voice.speaker) {
      voice.speaker.setEnabled(next.readAloud !== 'off');
      voice.hud?.setReadAloud(voice.speaker.enabled());
    }
    if (next.enabled !== before.enabled) { setVoiceEnabled(next.enabled); }
  }

  function setVoiceEnabled(enabled) {
    voice.disabledByHost = !enabled;
    if (!voice.mounted) { if (enabled) { mount(); } return; }
    if (enabled) {
      voice.link.start();
      onAgents(voice.link.agents(), voice.link.current());
      return;
    }
    voice.link.stop();
    voice.speaker.stop();
    voice.hud.closeCommandBox();
    voice.hud.hideReply();
    onAgents([], null);
  }

  /** #1164: the model the person chose (this page, then the host's setting, then the last scene's), or null. */
  function speechModelChoice() {
    var stored = readStorage(SPEECH_MODEL_KEY);
    return voice.speechModelChoice || hostPreferences().speechModel || (stored === 'accurate' || stored === 'fast' ? stored : null);
  }

  /** Accurate unless the person chose Fast: Spanish needs it (Adrián, 22-dic). */
  function speechModel() { return speechModelChoice() || 'accurate'; }

  function initialLanguage() {
    // #714: a language the host chose wins; 'auto' keeps the scene's last choice.
    var chosen = hostPreferences().language;
    if (chosen !== 'auto') { return chosen; }
    var stored = readStorage(LANG_KEY);
    if (stored === 'en' || stored === 'es') { return stored; }
    return /^es\b/i.test(String(root.navigator?.language || '')) ? 'es' : 'en';
  }

  function sendFailure(reason, lang) {
    var table = SEND_FAILURES[lang] || SEND_FAILURES.en;
    return table[reason] || table.failed;
  }

  function record(entry) {
    voice.history.push(entry);
    if (voice.history.length > HISTORY_LIMIT) { voice.history.shift(); }
    try {
      root.document?.dispatchEvent?.(new root.CustomEvent('codexr-voice-message', { detail: { text: entry.text, typed: entry.typed, agent: entry.agent, result: entry.result } }));
    } catch (error) { /* no CustomEvent: nothing listens anyway */ }
  }

  function isImmersive() {
    var scene = root.document?.querySelector?.('a-scene');
    return !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
  }

  // ---- To the chat and back (#1159) -------------------------------------------

  /** The engine picked the best of up to three alternatives first: that one is what was said. */
  function firstText(alternatives) {
    var list = Array.isArray(alternatives) ? alternatives : [alternatives];
    for (var index = 0; index < list.length; index++) {
      var text = String(list[index] || '').trim();
      if (text) { return text; }
    }
    return '';
  }

  /** Sends one sentence to the open chat; resolves { ok, agent? , reason? }. */
  function sendToAgent(alternatives, options) {
    var text = firstText(alternatives);
    var typed = options?.typed === true;
    var lang = voice.lang;
    if (!text) { return Promise.resolve({ ok: false, reason: 'empty' }); }
    var entry = { at: Date.now(), text: text, typed: typed, agent: voice.agent ? voice.agent.label : null, result: null };
    if (!voice.link || !voice.agent) {
      entry.result = { ok: false, reason: 'no-agent', message: sendFailure('no-agent', lang) };
      voice.hud?.showResult(entry.result, text);
      record(entry);
      return Promise.resolve(entry.result);
    }
    voice.sending = true;
    voice.hud?.hideReply();
    voice.hud?.setSending(text);
    return voice.link.send(text, lang).then(function (result) {
      voice.sending = false;
      if (result.ok) {
        entry.agent = result.agent?.label || entry.agent;
        entry.result = { ok: true, agent: entry.agent, message: voice.hud ? voice.hud.text('sent', { agent: entry.agent }) : 'sent' };
        voice.hud?.setHeard(text, typed);
        voice.hud?.showResult(entry.result);
        if (voice.hud && isImmersive()) { showVrNotice('sent', VR_SENT_MS, null, entry.result.message + ': \u201C' + text + '\u201D'); }
      } else {
        entry.result = { ok: false, reason: result.reason, message: sendFailure(result.reason, lang) };
        voice.hud?.showResult(entry.result, text);
      }
      record(entry);
      return entry.result;
    });
  }

  /**
   * #1164: something the chat wrote while it works ("I'll read the parser
   * first"): shown, and read after whatever is still being read, so the
   * person hears what it is doing. Prose only, like the answer.
   */
  function onProgress(message) {
    var text = String(message?.text || '');
    if (!text || !voice.hud) { return Promise.resolve(null); }
    var prose = speakableText(text);
    if (!prose.text) { return Promise.resolve(null); }
    voice.hud.showReply(prose.text, message.agent?.label, false, true);
    var last = voice.history[voice.history.length - 1];
    if (last && last.result?.ok) { last.progress = (last.progress || []).concat([text]); }
    // #1168: shown, but the person wants to hear the final answer alone.
    if (hostPreferences().readAloud === 'answer') { return Promise.resolve(null); }
    voice.lastSpoken = prose.text;
    return readAloud(prose.text, last);
  }

  /** The chat answered: its prose is shown and, unless turned off, read aloud with a local voice (#1159). */
  function onReply(reply) {
    var text = String(reply?.text || '');
    if (!text || !voice.hud) { return; }
    var prose = speakableText(text);
    voice.hud.showReply(prose.text, reply.agent?.label, prose.cut);
    var last = voice.history[voice.history.length - 1];
    if (last && last.result?.ok) { last.reply = text; last.spoken = false; }
    // Already read while the chat worked (its last message was also its answer): not read twice.
    var heardAlready = prose.text && prose.text === voice.lastSpoken;
    voice.lastSpoken = null;
    if (!prose.text || !voice.speaker || heardAlready) { return Promise.resolve(null); }
    return readAloud(prose.text, last);
  }

  /** Reads one piece of the chat's words after the ones before it; says why when it cannot. */
  function readAloud(text, last) {
    if (!voice.speaker) { return Promise.resolve(null); }
    return voice.speaker.speak(text, voice.lang, { queue: true }).then(function (outcome) {
      if (last && last.result?.ok) { last.spoken = !!outcome.spoken; last.speech = outcome; }
      voice.lastSpeech = outcome;
      // Silence is never left unexplained: say why the answer is only shown (the chip turned off is the person's own choice).
      if (!outcome.spoken && outcome.reason !== 'off' && outcome.reason !== 'empty') {
        speechNotice(speechFailureText(outcome));
      }
      return outcome;
    });
  }

  /** Why the answer is only shown, and what to do about it (#1164: never a bare code). */
  var SPEECH_FAILURE_KEYS = { 'no-voice': 'noVoice', 'unavailable': 'speakUnavailable', 'no-connection': 'speakNoConnection', 'timeout': 'speakTimeout' };
  function speechFailureText(outcome) {
    var key = SPEECH_FAILURE_KEYS[outcome.reason];
    if (key) { return voice.hud.text(key); }
    if (outcome.detail) { return voice.hud.text('speakFailedDetail', { detail: outcome.detail }); }
    return voice.hud.text('speakFailed', { code: outcome.reason || 'failed' });
  }

  /** A later sentence of the answer could not be said. */
  function onSpeechError(code) {
    voice.lastSpeech = { spoken: false, reason: 'error', code: code };
    speechNotice(voice.hud ? speechFailureText({ reason: code }) : code);
  }

  // ---- Presence, for an avatar of the chat (the Agent Flow video call) ----

  // One object, reused: getPresence runs every frame, so it allocates nothing (agent is rebuilt only when the chat changes).
  var presence = { agent: null, phase: 'idle', level: 0 };
  var presenceAgentOf = null;

  /**
   * { agent: null | { id, kind, label }, phase: 'listening' | 'speaking' | 'thinking' | 'idle', level: 0..1 }.
   * speaking = Code-XR's voice is really sounding (not merely requested); listening = the microphone is open;
   * thinking = transcribing, sending or waiting for the chat. Listening wins over speaking, speaking over thinking.
   * The same object is returned each call: copy it to keep it.
   */
  function getPresence() {
    var agent = voice.agent || null;
    if (agent !== presenceAgentOf) {
      presenceAgentOf = agent;
      presence.agent = agent ? { id: agent.id, kind: agent.kind, label: agent.label } : null;
    }
    var speaking = !!voice.speaker && typeof voice.speaker.sounding === 'function' && voice.speaker.sounding();
    if (voice.listener && voice.listener.isListening()) {
      presence.phase = 'listening';
    } else if (speaking) {
      presence.phase = 'speaking';
    } else if ((voice.listener && voice.listener.isBusy && voice.listener.isBusy()) || voice.sending || (voice.link && voice.link.waiting())) {
      presence.phase = 'thinking';
    } else {
      presence.phase = 'idle';
    }
    presence.level = presence.phase === 'speaking' ? voice.speaker.level() : 0;
    return presence;
  }

  // ---- Code-XR's own voice (#1164) ----------------------------------------------

  var VOICE_DECLINED_KEY = 'codexr:voice:tts-declined';

  /** Downloads Code-XR's voice with its progress in the caption; says when it is ready or why not. */
  function downloadVoice() {
    voice.hud.setDownload({ received: 0, total: 0 }, 'ttsDownloading');
    return voice.speaker.download(function (status) { voice.hud.setDownload(status, 'ttsDownloading'); }).then(function (status) {
      voice.hud.clearCaption();
      if (status?.state === 'ready') { speechNotice(voice.hud.text('ttsReady'), true); return true; }
      speechNotice(voice.hud.text('ttsFailed') + (status?.detail ? ': ' + String(status.detail).slice(0, 160) : ''));
      return false;
    });
  }

  /**
   * Before the microphone starts: answers are read aloud with Code-XR's voice,
   * so when it is not on this computer yet it is offered now (once a
   * session if declined), not discovered when the first answer stays silent.
   * `then()` runs when there is nothing to offer, or once the person declined.
   */
  function offerVoiceFirst(then) {
    // In a headset there is no card to click: the voice is offered on the desktop.
    if (!voice.speaker || !voice.speaker.enabled() || readSession(VOICE_DECLINED_KEY) === 'true' || voice.voiceOffered || isImmersive()) { return then(); }
    var known = voice.speaker.voice();
    var check = known && known.state !== 'no-connection' ? Promise.resolve(known) : voice.speaker.status();
    voice.voiceOffered = true;
    return check.then(function (status) {
      if (status?.state !== 'absent' && status?.state !== 'failed') { voice.voiceOffered = false; return then(); }
      voice.hud.showVoiceConsent(status.model, function (accepted) {
        if (!accepted) { writeSession(VOICE_DECLINED_KEY, 'true'); then(); return; }
        // Downloading: the next press listens (the caption shows the progress meanwhile).
        downloadVoice().then(function () { voice.voiceOffered = false; });
      });
      return false;
    });
  }

  function toggleReadAloud() {
    if (!voice.speaker) { return; }
    // Turned on, or clicked while the voice is missing: the voice is offered (again).
    if (voice.speaker.enabled() && !voice.speaker.ready() && voice.speaker.voice()) {
      try { root.sessionStorage?.removeItem(VOICE_DECLINED_KEY); } catch (error) { /* private mode */ }
      voice.voiceOffered = false;
      offerVoiceFirst(function () {});
      return;
    }
    voice.speaker.setEnabled(!voice.speaker.enabled());
    voice.hud?.setReadAloud(voice.speaker.enabled());
    if (voice.speaker.enabled()) { offerVoiceFirst(function () {}); }
  }

  function onAgents(agents, current) {
    // Turned off while a check was on its way: nothing is offered.
    if (voice.disabledByHost) { agents = []; current = null; }
    voice.agents = agents;
    voice.agent = current || null;
    if (!voice.agent) {
      // The chat closed: stop listening, nothing would take the words.
      if (voice.listener?.isListening?.()) { voice.listener.abort(); }
      if (voice.hud?.isConsentOpen()) { voice.hud.hideConsent(); voice.pendingStart = false; }
    }
    voice.hud?.setAgent(voice.agent, agents.length);
    // #1164: a chat is there, so answers will come: learn whether Code-XR's voice is on this computer (and warm it up).
    if (voice.agent && voice.speaker && !voice.speaker.voice()) { voice.speaker.status(); }
    // #1173: the same for the chosen speech model, so the first press does not wait for it to load (~3-15 s).
    if (voice.agent && !voice.speechWarmed && voice.listener && voice.listener === voice.localListener && speechModelChoice()) {
      var transport = speechTransport(root);
      if (transport) {
        voice.speechWarmed = true;
        transport.status(speechModel()).then(function (status) {
          if (status?.state === 'ready') { voice.localListener.setModelReady(true); }
        }, function () { voice.speechWarmed = false; });
      }
    }
  }

  // ---- Listening ------------------------------------------------------------

  function startListening() {
    if (!voice.agent || !voice.listener?.supported) { return false; }
    if (voice.listener.isListening()) { return true; }
    if (voice.listener.isBusy?.()) {
      voice.hud?.showResult({ ok: false, intent: 'error', message: describeRecognitionError('local-busy', voice.lang) });
      return false;
    }
    // #1164: what the answers need comes first, before the microphone opens.
    if (!voice.voiceChecked) {
      voice.voiceChecked = true;
      var held = voice.keyHeld;
      offerVoiceFirst(function () { if (!held || voice.keyHeld) { startListening(); } });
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
    if (!voice.agent) { return; }
    // Talking again: the previous answer stops reading. The click also lets the page play the next one.
    voice.speaker?.stop();
    voice.speaker?.prime();
    if (!voice.listener?.supported) {
      voice.hud.setHint(voice.hud.text('micUnsupported'));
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
    if (event.key === 'Escape') {
      // The box stays open after a sentence; once a click took the focus out of it, Esc still closes it.
      voice.hud.closeCommandBox();
      if (voice.hud.isReplyShown()) { voice.hud.hideReply(); }
      voice.speaker?.stop();
      if (voice.hud.isConsentOpen()) { voice.hud.hideConsent(); voice.pendingStart = false; }
      voice.listener?.abort();
      return;
    }
    // #1159: with no chat open, V and / are the scene's own keys again (nothing here takes them).
    if (!voice.agent) { return; }
    if (event.key === '/') {
      event.preventDefault();
      voice.hud.openCommandBox();
      return;
    }
    if ((event.key === 'v' || event.key === 'V') && !event.repeat) {
      // Or the "v" lands in the box that an unsupported browser opens.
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
    if (!voice.agent) { return; }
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

  // ---- Recognizer choice and the local engine (#687) ---------------------------

  function wantsLocal() {
    // #714: this page's choice, else the host's default, else the last choice stored by a scene.
    var hostEngine = hostPreferences().engine;
    var preference = voice.engineChoice || (hostEngine !== 'auto' ? hostEngine : null) || readStorage(ENGINE_KEY);
    if (preference === 'local') { return true; }
    if (preference === 'browser') { return false; }
    // The Code-XR IDE's webviews have no working recognizer (WebView2 has no service behind it).
    // Brave ships the recognizer but blocks the service behind it: it never hears anything.
    return !voice.browserListener?.supported || readSession(BROWSER_FAILED_KEY) === 'true' || !!root.CodeXRHostBridge || isBrave();
  }

  function isBrave() {
    var brave = root.navigator?.brave;
    return !!brave && typeof brave.isBrave === 'function';
  }

  function useEngine() {
    var local = voice.localListener?.supported && wantsLocal();
    voice.listener = local ? voice.localListener : voice.browserListener;
    voice.hud?.setSupported(!!voice.listener?.supported);
    voice.hud?.setSpeechModel?.(local ? speechModel() : null);
    return local ? 'local' : 'browser';
  }

  function speechNotice(message, ok) {
    voice.hud?.showResult({ ok: !!ok, intent: 'speech', message: message });
  }

  function downloadModel(key) {
    var transport = speechTransport(root);
    if (!transport) { speechNotice(describeRecognitionError('local-no-connection', voice.lang)); return; }
    voice.hud.setDownload({ received: 0, total: 0 });
    transport.download(function (status) { voice.hud.setDownload(status); }, key).then(function (status) {
      if (speechModel() !== key) { voice.hud.clearCaption(); return; }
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
    offerSpeechModels(status?.choices, speechModel());
  }

  /** #1164: both models on one card, `preferred` first; a host that sends no choices is asked as if none were there. */
  function offerSpeechModels(choices, preferred) {
    var known = choices || { accurate: { state: 'absent', megabytes: 760 }, fast: { state: 'absent', megabytes: 250 } };
    voice.hud.showSpeechChoice(known, preferred, function (key) {
      if (!key) {
        voice.speechDeclined = true;
        voice.hud.setHint(voice.hud.text('localDeclined'));
        return;
      }
      useSpeechModel(key, known[key]?.state === 'ready');
    });
  }

  /** #1164: remembers the choice and gets the model ready (downloading it when it is not there yet). */
  function useSpeechModel(key, ready) {
    voice.speechModelChoice = key;
    writeStorage(SPEECH_MODEL_KEY, key);
    voice.hud.setSpeechModel(key);
    voice.localListener.setModelReady(!!ready);
    if (ready) {
      speechNotice(voice.hud.text('modelSwitched', { name: voice.hud.text(key === 'accurate' ? 'modelAccurate' : 'modelFast') }) + ' ' + voice.hud.text('localReady'), true);
      return;
    }
    downloadModel(key);
  }

  /** #1164: the model chip: switch to the other model at once when it is there, else offer it. */
  function toggleSpeechModel() {
    var other = speechModel() === 'accurate' ? 'fast' : 'accurate';
    var transport = speechTransport(root);
    if (!transport) { speechNotice(describeRecognitionError('local-no-connection', voice.lang)); return; }
    voice.speechDeclined = false;
    transport.status(other).then(function (status) {
      if (status?.state === 'ready') { useSpeechModel(other, true); return; }
      if (status?.state === 'downloading') { voice.hud.setDownload(status); return; }
      offerSpeechModels(status?.choices, other);
    }, function (error) { speechNotice(describeRecognitionError('local-failed', voice.lang, String(error?.message || error))); });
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
    // #714: voice turned off by the host: no microphone button, no typed box, no keys.
    if (!hostPreferences().enabled) { voice.disabledByHost = true; return false; }
    voice.mounted = true;
    voice.lang = initialLanguage();
    voice.consented = readStorage(CONSENT_KEY) === 'granted';
    voice.hud = createVoiceHud(root, {
      onMicDown: onMicDown,
      onMicUp: onMicUp,
      onLangToggle: function () { setLang(voice.lang === 'en' ? 'es' : 'en'); },
      onSpeechModelToggle: toggleSpeechModel,
      onAgentNext: function () { voice.link?.next(); },
      onReadAloudToggle: toggleReadAloud,
      onSubmit: function (text) { voice.speaker?.prime(); sendToAgent([text], { typed: true }); },
      onConsent: function (accepted) {
        var wanted = voice.pendingStart;
        voice.pendingStart = false;
        if (!accepted) { return; }
        grantConsent();
        if (wanted) { startListening(); }
      }
    });
    var press = { heard: false, failed: false, startedAt: 0 };
    voice.silentEnds = 0;
    voice.browserListener = createSpeechListener(root, {
      onStart: function () { press = { heard: false, failed: false, startedAt: Date.now() }; voice.hud.setListening(true); },
      onInterim: function (text) { press.heard = true; voice.hud.setInterim(String(text || '').trim()); },
      onFinal: function (alternatives) { press.heard = true; sendToAgent(alternatives, { typed: false }); },
      onError: function (code) {
        press.failed = true;
        if (fallBackToLocal(code)) { return; }
        voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError(code, voice.lang) });
      },
      onEnd: function (delivered) {
        voice.hud.setListening(false);
        // No text and no error after a real press (a quick tap proves nothing): the browser only pretends
        // to listen (Brave). Twice in a row, transcribe locally.
        var silent = !press.heard && !press.failed && !delivered && Date.now() - press.startedAt >= SILENT_MIN_MS;
        voice.silentEnds = silent ? voice.silentEnds + 1 : 0;
        if (voice.silentEnds >= SILENT_ENDS_TO_SWITCH && fallBackToLocal('silent')) { voice.silentEnds = 0; return; }
        if (voice.silentEnds > 0) { voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError('no-speech', voice.lang) }); }
      }
    });
    voice.localListener = createLocalSpeechListener(root, {
      onStart: function () { voice.hud.setListening(true); },
      onPartial: function (text) { if (String(text || '').trim()) { voice.hud.setInterim(String(text).trim()); } },
      onTranscribing: function () { voice.hud.setListening(false); voice.hud.setTranscribing(); },
      onFinal: function (alternatives) { sendToAgent(alternatives, { typed: false }); },
      onError: function (code, detail) {
        voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError(code, voice.lang, detail) });
      },
      onModel: onModelStatus,
      model: speechModel,
      modelChosen: function () { return !!speechModelChoice(); },
      onEnd: function () { voice.hud.setListening(false); }
    }, function () { return speechTransport(root); });
    voice.hud.setLang(voice.lang);
    voice.hud.setAgent(null, 0);
    voice.speaker = createAgentSpeaker(root, { onError: onSpeechError, setting: function () { return hostPreferences().readAloud; } });
    voice.hud.setReadAloud(voice.speaker.enabled());
    useEngine();
    voice.link = createAgentLink(root, { onAgents: onAgents, onProgress: onProgress, onReply: onReply });
    voice.link.start();
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keyup', onKeyUp);
    wireScene(0);
    return true;
  }

  function autoInit() {
    var doc = root.document;
    if (!doc) { return; }
    root.CodeXRCommonRuntime?.onScenePreferencesChange?.(onHostPreferences);
    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', mount, { once: true });
    } else {
      mount();
    }
  }

  root.CodeXRVoiceRuntime = {
    /** #687: 'auto' | 'browser' | 'local'; returns the recognizer now in use. */
    setEngine: setEngine,
    /** #1159: sends a sentence to the open chat, as if typed in the box; resolves { ok, agent | reason }. */
    send: function (text) { return sendToAgent([text], { typed: true }); },
    /** Recognizer output (one or more alternatives), as if spoken. */
    handleTranscript: function (alternatives) { return sendToAgent(alternatives, { typed: false }); },
    /** #1159: asks the server again which chats are open; resolves the list. */
    refreshAgents: function () { return voice.link ? voice.link.refresh() : Promise.resolve([]); },
    /** #1159: whether answers are read aloud (stored in this browser). */
    setReadAloud: function (on) { voice.speaker?.setEnabled(!!on); voice.hud?.setReadAloud(!!on); return !!on; },
    /** #1159: picks the chat the words go to, by its id. */
    selectAgent: function (id) { return voice.link ? voice.link.select(id) : null; },
    startListening: startListening,
    stopListening: stopListening,
    openCommandBox: function () { return voice.hud ? voice.hud.openCommandBox() !== false : false; },
    setLang: setLang,
    mount: mount,
    /** #714: the host's voice defaults as this page reads them. */
    hostPreferences: hostPreferences,
    getPresence: getPresence,
    getState: function () {
      return {
        mounted: voice.mounted,
        disabledByHost: voice.disabledByHost,
        // #1159: the microphone is offered only while a chat is open.
        available: !!voice.agent,
        agent: voice.agent ? { id: voice.agent.id, kind: voice.agent.kind, label: voice.agent.label } : null,
        agents: voice.agents.map(function (agent) { return { id: agent.id, kind: agent.kind, label: agent.label }; }),
        supported: !!voice.listener?.supported,
        engine: voice.listener && voice.listener === voice.localListener ? 'local' : 'browser',
        // #1164: the Whisper the scene transcribes with, and whether the person chose it.
        speechModel: speechModel(),
        speechModelChosen: !!speechModelChoice(),
        transcribing: !!voice.listener?.isBusy?.(),
        listening: !!voice.listener?.isListening(),
        sending: voice.sending,
        waitingForReply: !!voice.link?.waiting(),
        replyShown: !!voice.hud?.isReplyShown(),
        readAloud: voice.speaker ? voice.speaker.enabled() : true,
        speech: voice.lastSpeech || null,
        // #1164: what the last local press received (blocks 0 = the browser ran no audio; peak ~0 = silence).
        capture: typeof voice.localListener?.lastCapture === 'function' ? voice.localListener.lastCapture() : null,
        lang: voice.lang,
        consented: voice.consented,
        commandBoxOpen: !!voice.hud?.isCommandBoxOpen(),
        last: voice.history.length ? voice.history[voice.history.length - 1] : null,
        history: voice.history.slice()
      };
    },
    __testing: {
      createSpeechListener: createSpeechListener,
      createLocalSpeechListener: createLocalSpeechListener,
      createAgentLink: createAgentLink,
      createAgentSpeaker: createAgentSpeaker,
      speakableText: speakableText,
      answerLanguage: answerLanguage,
      speechChunks: speechChunks,
      onReply: onReply,
      onProgress: onProgress,
      onHostPreferences: onHostPreferences,
      /** Tests: a stand-in speaker (the real one exists only once mounted). */
      setSpeakerForTests: function (speaker) { voice.speaker = speaker; },
      downsampleTo16k: downsampleTo16k,
      encodePcm16: encodePcm16,
      chunkPcm: chunkPcm,
      describeRecognitionError: describeRecognitionError,
      sendFailure: sendFailure,
      firstText: firstText,
      /** Tests: a stand-in HUD without a document. */
      setHudForTests: function (hud) { voice.hud = hud; },
      /** Tests: a stand-in recognizer for the controller path (#707). */
      setListenerForTests: function (listener) { voice.listener = listener; },
      /** Tests: as if the server reported these chats. */
      setAgentsForTests: function (agents) { onAgents(agents, agents[0] || null); },
      onControllerDown: onControllerDown,
      showVrNotice: showVrNotice,
      buildVrCaption: buildVrCaption,
      onModelStatus: onModelStatus,
      VR_CONSENT_WINDOW_MS: VR_CONSENT_WINDOW_MS
    }
  };

  autoInit();
})(typeof window !== 'undefined' ? window : this);
