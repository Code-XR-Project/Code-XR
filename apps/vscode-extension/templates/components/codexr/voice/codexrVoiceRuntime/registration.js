// == codexrVoiceRuntime.js | registration (assembled per manifest.json; see COMPONENTS.md) ==
  // Wiring: push-to-talk (hold V, the microphone button, or Y/B on a
  // controller in a headset), the typed box ("/"), the local speech-to-text
  // (#687, #1175: one model, the same in every browser, its download offered
  // once), the link to the open AI chat (#1159, agentLink.js) and the public API. The microphone, the typed box and
  // their keys exist only while a chat is open for this folder.
  // Without a document (unit tests) nothing mounts.

  var LANG_KEY = 'codexr:voice:lang';
  var HOLD_TO_TALK_MS = 400;
  var VR_SENT_MS = 4000;
  var HISTORY_LIMIT = 20;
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
    // #1168: the host's preferences as they changed since the page loaded.
    hostPayload: null,
    lang: 'en',
    vrNoticeToken: 0,
    vrNoticeKey: '',
    keyHeld: false,
    hud: null,
    link: null,
    speaker: null,
    // #1191: this is a guest's page and a chat is open there: its voice may sound here.
    hears: false,
    heardClient: null,
    // #1175 follow-up: what the chat said that is still to be read, in order, and the one being read now.
    readQueue: [],
    reading: null,
    agents: [],
    agent: null,
    listener: null,
    speechDeclined: false,
    sending: false,
    // #1202: what is being said, before it is in the conversation.
    draft: '',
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

  /** #714: { enabled, language, readAloud } from the scene's preferences element, or from the last change of them (#1168). */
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
      readAloud: prefs.readAloud === 'answer' || prefs.readAloud === 'off' ? prefs.readAloud : 'all'
    };
  }

  /** #1168: the person changed the settings with the scene open. Only what changed is applied: the rest stays as they left it here. */
  function onHostPreferences(payload) {
    var before = hostPreferences();
    voice.hostPayload = payload && typeof payload === 'object' ? payload : null;
    var next = hostPreferences();
    if (next.language !== before.language && next.language !== 'auto') { setLang(next.language); }
    if (next.readAloud !== before.readAloud && voice.speaker) {
      setReadAloud(next.readAloud !== 'off');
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
    stopReading();
    voice.hud.closeCommandBox();
    voice.hud.hideReply();
    onHear(false);
    onAgents([], null);
  }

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
    voice.draft = text;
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
    var last = voice.history[voice.history.length - 1];
    if (last && last.result?.ok) { last.progress = (last.progress || []).concat([text]); }
    var item = { text: prose.text, from: message.agent?.label, more: false, working: true, last: last, at: message.at };
    // #1168: shown, never read: the person wants to hear the final answer alone (the queue holds only what is read).
    if (hostPreferences().readAloud === 'answer') {
      if (!voice.reading) { showReading(item); }
      return Promise.resolve(null);
    }
    voice.lastSpoken = prose.text;
    return queueReading(item);
  }

  /** The chat answered: its prose is shown and, unless turned off, read aloud with a local voice (#1159). */
  function onReply(reply) {
    var text = String(reply?.text || '');
    if (!text || !voice.hud) { return; }
    var prose = speakableText(text);
    var last = voice.history[voice.history.length - 1];
    if (last && last.result?.ok) { last.reply = text; last.spoken = false; }
    // Already read while the chat worked (its last message was also its answer): not read twice.
    var heardAlready = prose.text && prose.text === voice.lastSpoken;
    voice.lastSpoken = null;
    var item = { text: prose.text, from: reply.agent?.label, more: prose.cut, working: false, last: last, at: reply.at };
    if (!prose.text || !voice.speaker || heardAlready) {
      // Nothing to read: shown at once, unless messages are still waiting to be read (it then shows when they are done).
      if (heardAlready) { markAnswer(item); } else if (!voice.reading) { showReading(item); } else { voice.readQueue.push(item); renderPending(); }
      return Promise.resolve(null);
    }
    return queueReading(item);
  }

  /**
   * #1175 follow-up (Adrián, 22 Dec): the chat's messages are read one after another, none lost. A message that
   * arrives while another is read waits its turn; the panel shows the one being read with "+N" for those waiting
   * and a button (or N) that skips to the next. Read aloud off: each message is just shown, the newest on top.
   */
  function queueReading(item) {
    if (!voice.speaker || !voice.speaker.reads()) {
      showReading(item);
      return readAloud(item.text, item.last);
    }
    var started = new Promise(function (resolve) { item.started = resolve; });
    voice.readQueue.push(item);
    if (voice.reading) { renderPending(); } else { readNext(); }
    return started;
  }

  function showReading(item) {
    voice.hud?.showReply(item.text, item.from, item.more, item.working);
    renderPending();
  }

  /** The answer was the message being read: its panel loses the "working" label without reading it again. */
  function markAnswer(item) {
    var queued = voice.readQueue.filter(function (waiting) { return waiting.text === item.text; });
    queued.forEach(function (waiting) { waiting.working = false; });
    if (voice.reading && voice.reading.text === item.text) { voice.reading.working = false; voice.reading.at = item.at; showReading(voice.reading); return; }
    // Already read to the end: the panel shows it as the answer.
    if (!voice.reading && !queued.length) { showReading(item); }
  }

  function renderPending() {
    voice.hud?.setPending?.(voice.readQueue.length);
  }

  var READ_ON_AFTER = { failed: true, timeout: true, 'no-audio': true, empty: true };

  function readNext() {
    var item = voice.readQueue.shift() || null;
    voice.reading = item;
    if (!item) { renderPending(); return; }
    showReading(item);
    readAloud(item.text, item.last, function () {
      if (voice.reading === item) { readNext(); }
    }).then(function (outcome) {
      item.started?.(outcome);
      // No voice (or no connection): the rest cannot be read either; they are shown, the newest last, and the notice says why.
      // A failure of this message alone (a synthesis that failed or timed out) moves on to the next instead (#1178).
      if (outcome && !outcome.spoken && !READ_ON_AFTER[outcome.reason] && voice.reading === item) {
        var waiting = voice.readQueue.splice(0);
        voice.reading = null;
        waiting.forEach(function (next) { next.started?.(null); });
        if (waiting.length) { showReading(waiting[waiting.length - 1]); } else { renderPending(); }
      }
    });
  }

  /** The person skips what is being read: the next message, if any, is read at once. */
  function skipReading() {
    if (!voice.reading) { return false; }
    voice.speaker?.stop();
    readNext();
    return true;
  }

  /** The person talks again or presses Esc: reading stops and what was waiting is dropped (it is still in the chat). */
  function stopReading() {
    var waiting = voice.readQueue.splice(0);
    voice.reading = null;
    voice.speaker?.stop();
    waiting.forEach(function (item) { item.started?.(null); });
    renderPending();
  }

  /** Reads one piece of the chat's words; `onDone` once it has been heard to the end. Says why when it cannot. */
  function readAloud(text, last, onDone) {
    if (!voice.speaker) { return Promise.resolve(null); }
    return voice.speaker.speak(text, voice.lang, { onDone: onDone }).then(function (outcome) {
      if (last && last.result?.ok) { last.spoken = !!outcome.spoken; last.speech = outcome; }
      voice.lastSpeech = outcome;
      // Silence is never left unexplained: say why the answer is only shown (muted is the person's own choice).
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
    if (!voice.speaker || !voice.speaker.reads() || readSession(VOICE_DECLINED_KEY) === 'true' || voice.voiceOffered || isImmersive()) { return then(); }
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

  // ---- Heard by everybody in the room, muted by each (#1191) ---------------------

  /** This person's ear: the volume of the chat's voice on this page, remembered in this browser. */
  function setReadAloud(on) {
    voice.speaker?.setEnabled(!!on);
    refreshScreenSound();
  }

  function roomClient() { return root.CodeXRCollaborationRuntime?.getClient?.(root) || null; }

  function othersInRoom() { return (roomClient()?.getParticipants?.() || []).length > 1; }

  /** Whether the chat's voice may sound here, so whether there is something to mute (or to hear again). */
  function voicePresent() { return !voice.disabledByHost && !!voice.speaker && (!!voice.agent || (voice.hears && hostPreferences().readAloud !== 'off')); }

  /** Code-XR's voice is not on this computer, so nothing would be heard: the sound button offers it. */
  function voiceMissing() {
    var status = voice.agent && voice.speaker?.enabled() ? voice.speaker.voice() : null;
    return status?.state === 'absent' || status?.state === 'failed';
  }

  function offerVoiceAgain() {
    try { root.sessionStorage?.removeItem(VOICE_DECLINED_KEY); } catch (error) { /* private mode */ }
    voice.voiceOffered = false;
    offerVoiceFirst(function () {});
  }

  /**
   * #1196: the buttons of the voice are under the shared screen (virtualScreenRuntime, setSoundSource), in reach of a
   * headset too; the page keeps only the microphone. Language and chat are of whoever can talk to it, so a guest has the sound alone.
   */
  var SCREEN_CONTROLS = {
    present: voicePresent,
    muted: function () { return !voice.speaker.enabled(); },
    setMuted: function (muted) {
      setReadAloud(!muted);
      if (!muted && voiceMissing()) { offerVoiceAgain(); }
    },
    missing: voiceMissing,
    offer: offerVoiceAgain,
    language: function () { return voice.agent ? voice.lang.toUpperCase() : ''; },
    nextLanguage: function () { setLang(voice.lang === 'en' ? 'es' : 'en'); },
    chat: function () {
      if (voice.agent) { return voice.agent.label; }
      return voice.agents.length ? voice.hud.text('agentChoose', { count: voice.agents.length }) : '';
    },
    nextChat: function () { voice.link?.next(); }
  };

  function screenRuntime() { return root.CodeXRVirtualScreenRuntime || null; }
  function refreshScreenSound() { screenRuntime()?.refreshSound?.(); }

  function onHear(hears) {
    var next = hears && !voice.disabledByHost;
    if (next === voice.hears) { return; }
    voice.hears = next;
    refreshScreenSound();
  }

  /** The browser gives this page no sound before a click: said once there is something to hear. */
  function onBlocked(blocked) {
    if (!voice.hud) { return; }
    if (blocked && voice.speaker.enabled()) { voice.hud.setHint(voice.hud.text('hearBlocked')); } else { voice.hud.clearCaption(); }
  }

  function listenToRoom() {
    var client = roomClient();
    if (typeof client?.onMessage !== 'function' || voice.heardClient === client) { return; }
    voice.heardClient = client;
    client.onMessage('agent-voice-heard', function (message) {
      if (!voice.disabledByHost) { voice.speaker?.hear(voicePayload(message)); }
    });
    client.onMessage('agent-voice-hushed', function (message) { voice.speaker?.hushed(String(voicePayload(message).stream || '')); });
  }

  /** Any click or key on a page that hears the chat lets it sound. */
  function wireSoundUnlock(doc) {
    ['pointerup', 'click', 'keydown', 'touchend'].forEach(function (type) {
      doc.addEventListener(type, function () { if (voice.hears || voice.speaker?.waiting()) { voice.speaker.prime(); } }, true);
    });
  }

  function onAgents(agents, current) {
    // Turned off while a check was on its way: nothing is offered.
    if (voice.disabledByHost) { agents = []; current = null; }
    voice.agents = agents;
    voice.agent = current || null;
    if (!voice.agent) {
      // The chat closed: stop listening, nothing would take the words.
      if (voice.listener?.isListening?.()) { voice.listener.abort(); }
      if (voice.hud?.isConsentOpen()) { voice.hud.hideConsent(); }
    }
    voice.hud?.setAgent(voice.agent, agents.length);
    refreshScreenSound();
    // #1164: a chat is there, so answers will come: learn whether Code-XR's voice is on this computer (and warm it up).
    if (voice.agent && voice.speaker && !voice.speaker.voice()) { voice.speaker.status().then(refreshScreenSound, function () { /* asked again later */ }); }
    // #1173: the same for the speech model, so the first press neither asks nor waits for it to load.
    if (voice.agent && !voice.speechWarmed && voice.listener) {
      var transport = speechTransport(root);
      if (transport) {
        voice.speechWarmed = true;
        transport.status().then(function (status) {
          if (status?.state === 'ready') { voice.listener.setModelReady(true); }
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
    return voice.listener.start(voice.lang);
  }

  function stopListening() { voice.listener?.stop(); }

  function onMicDown() {
    if (!voice.agent) { voice.hud.setHint(voice.hud.text('agentChooseHint')); return; }
    // Talking again: the previous answer stops reading. The click also lets the page play the next one.
    stopReading();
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
    refreshScreenSound();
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
      stopReading();
      if (voice.hud.isConsentOpen()) { voice.hud.hideConsent(); }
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
    // #1175 follow-up: N skips to the next message waiting to be read.
    if ((event.key === 'n' || event.key === 'N') && !event.repeat && voice.readQueue.length) {
      event.preventDefault();
      skipReading();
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
    scene.addEventListener('enter-vr', function () {
      voice.hud.setImmersive(true);
      if (voice.hears || voice.speaker?.waiting()) { voice.speaker.prime(); }
    });
    scene.addEventListener('exit-vr', function () { voice.hud.setImmersive(false); });
  }

  // ---- The speech model (#687, #1175) ------------------------------------------

  function speechNotice(message, ok) {
    voice.hud?.showResult({ ok: !!ok, intent: 'speech', message: message });
  }

  function downloadModel() {
    var transport = speechTransport(root);
    if (!transport) { speechNotice(describeRecognitionError('local-no-connection', voice.lang)); return; }
    voice.hud.setDownload({ received: 0, total: 0 });
    transport.download(function (status) { voice.hud.setDownload(status); }).then(function (status) {
      voice.hud.clearCaption();
      if (status?.state === 'ready') {
        voice.listener.setModelReady(true);
        speechNotice(voice.hud.text('localReady'), true);
        return;
      }
      speechNotice((voice.lang === 'es' ? 'No se ha podido descargar el modelo de voz' : 'The speech model could not be downloaded') + (status?.detail ? ': ' + String(status.detail).slice(0, 160) : ''));
    }, function (error) {
      voice.hud.clearCaption();
      speechNotice(describeRecognitionError('local-failed', voice.lang, String(error?.message || error)));
    });
  }

  /** The speech model is not ready: offer its download (declined: typing for the rest of the page), or show its progress. */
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

  // ---- Mount ------------------------------------------------------------------

  function mount() {
    var doc = root.document;
    if (voice.mounted || !doc?.body) { return false; }
    // #714: voice turned off by the host: no microphone button, no typed box, no keys.
    if (!hostPreferences().enabled) { voice.disabledByHost = true; return false; }
    voice.mounted = true;
    voice.lang = initialLanguage();
    voice.hud = createVoiceHud(root, {
      onMicDown: onMicDown,
      onMicUp: onMicUp,
      onReplyNext: skipReading,
      onSubmit: function (text) { voice.speaker?.prime(); sendToAgent([text], { typed: true }); }
    });
    var heard = '';
    voice.listener = createLocalSpeechListener(root, {
      onStart: function () { heard = ''; voice.draft = ''; voice.hud.setListening(true); },
      onPartial: function (text) { if (String(text || '').trim()) { heard = String(text).trim(); voice.draft = heard; voice.hud.setInterim(heard); } },
      onTranscribing: function () { voice.hud.setListening(false); voice.hud.setTranscribing(heard); },
      onFinal: function (alternatives) { sendToAgent(alternatives, { typed: false }); },
      onError: function (code, detail) {
        voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError(code, voice.lang, detail) });
      },
      onModel: onModelStatus,
      onEnd: function () { voice.hud.setListening(false); }
    }, function () { return speechTransport(root); });
    voice.hud.setLang(voice.lang);
    voice.hud.setAgent(null, 0);
    voice.speaker = createAgentSpeaker(root, { onError: onSpeechError, setting: function () { return hostPreferences().readAloud; }, others: othersInRoom, onBlocked: onBlocked,
      listening: function () { return !!voice.listener.isListening(); } });
    voice.hud.setSupported(!!voice.listener.supported);
    voice.link = createAgentLink(root, { onAgents: onAgents, onProgress: onProgress, onReply: onReply, onHear: onHear });
    voice.link.start();
    listenToRoom();
    wireSoundUnlock(doc);
    screenRuntime()?.setSoundSource?.(SCREEN_CONTROLS);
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
    /** #1159: sends a sentence to the open chat, as if typed in the box; resolves { ok, agent | reason }. */
    send: function (text) { return sendToAgent([text], { typed: true }); },
    /** Recognizer output (one or more alternatives), as if spoken. */
    handleTranscript: function (alternatives) { return sendToAgent(alternatives, { typed: false }); },
    /** #1159: asks the server again which chats are open; resolves the list. */
    refreshAgents: function () { return voice.link ? voice.link.refresh() : Promise.resolve([]); },
    /** #1175 follow-up: skip to the next message of the chat waiting to be read (false when none is being read). */
    skipReading: skipReading,
    /** #1159, #1191: whether this person hears the chat (stored in this browser). */
    setReadAloud: function (on) { setReadAloud(on); return !!on; },
    /** #1159: picks the chat the words go to, by its id. */
    selectAgent: function (id) { return voice.link ? voice.link.select(id) : null; },
    startListening: startListening,
    stopListening: stopListening,
    openCommandBox: function () { return voice.hud ? voice.hud.openCommandBox() !== false : false; },
    setLang: setLang,
    /** #1202: the conversation beside the shared screen can be read (codexr/agent-chat), so the pop-ups that repeat it stay away. */
    setChatInView: function (inView) { voice.hud?.setChatInView(inView); },
    mount: mount,
    /** #714: the host's voice defaults as this page reads them. */
    hostPreferences: hostPreferences,
    getPresence: getPresence,
    /** #1200: whether a greeting said now would be heard here, or would stay silent anyway (muted, turned off). */
    canSound: function () { return voice.disabledByHost || !voice.speaker || voice.speaker.canSound(); },
    getState: function () {
      return {
        mounted: voice.mounted,
        disabledByHost: voice.disabledByHost,
        // #1159: the microphone is offered only while a chat is open.
        available: !!voice.agent,
        agent: voice.agent ? { id: voice.agent.id, kind: voice.agent.kind, label: voice.agent.label } : null,
        // #1191: a guest's page where the chat is heard, and whether the browser still wants a click to sound.
        hears: voice.hears,
        soundBlocked: !!voice.speaker?.blocked?.(),
        agents: voice.agents.map(function (agent) { return { id: agent.id, kind: agent.kind, label: agent.label }; }),
        supported: !!voice.listener?.supported,
        transcribing: !!voice.listener?.isBusy?.(),
        listening: !!voice.listener?.isListening(),
        sending: voice.sending,
        waitingForReply: !!voice.link?.waiting(),
        followingChat: !!voice.link?.following?.(),
        replyShown: !!voice.hud?.isReplyShown(),
        readAloud: voice.speaker ? voice.speaker.enabled() : true,
        // #1175 follow-up: the message being read (its text) and how many wait after it.
        reading: voice.reading ? voice.reading.text : null,
        readingAt: voice.reading ? voice.reading.at || 0 : 0,
        // #1202: the person's words while they are said, transcribed or sent.
        draft: voice.draft,
        pendingReplies: voice.readQueue.length,
        speech: voice.lastSpeech || null,
        // #1164: what the last press received (blocks 0 = the browser ran no audio; peak ~0 = silence) and, #1175,
        // how many pieces went out and live texts came back, and how long the final text took after the release.
        capture: typeof voice.listener?.lastCapture === 'function' ? voice.listener.lastCapture() : null,
        lang: voice.lang,
        commandBoxOpen: !!voice.hud?.isCommandBoxOpen(),
        last: voice.history.length ? voice.history[voice.history.length - 1] : null,
        history: voice.history.slice()
      };
    },
    __testing: {
      createLocalSpeechListener: createLocalSpeechListener,
      createResampler: createResampler,
      createAgentLink: createAgentLink,
      createAgentSpeaker: createAgentSpeaker,
      speakableText: speakableText,
      answerLanguage: answerLanguage,
      speechChunks: speechChunks,
      onReply: onReply,
      onProgress: onProgress,
      onHear: onHear,
      screenControls: SCREEN_CONTROLS,
      onHostPreferences: onHostPreferences,
      skipReading: skipReading,
      stopReading: stopReading,
      /** Tests: a stand-in speaker (the real one exists only once mounted). */
      setSpeakerForTests: function (speaker) { voice.speaker = speaker; },
      downsampleTo16k: downsampleTo16k,
      encodePcm16: encodePcm16,
      pcmPieces: pcmPieces,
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
      onModelStatus: onModelStatus
    }
  };

  autoInit();
})(typeof window !== 'undefined' ? window : this);
