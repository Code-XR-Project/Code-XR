// == codexrVoiceRuntime.js | registration (assembled per manifest.json; see COMPONENTS.md) ==
  // Wiring. The microphone button (or M or, in a headset, a short press of the
  // upper face button of a controller or of the button above the shared screen)
  // mutes and unmutes: open, the others in the room hear the person (#367,
  // roomVoice.js) and "Code XR" gives the AI a prompt (#1227,
  // spokenPrompt.js). Held (or V held), the words go to the AI alone:
  // push-to-talk. Beside them the typed box ("/"), the local speech-to-text
  // (#687, #1175: one model, the same in every browser, its download offered
  // once), the link to the open AI chat (#1159, agentLink.js) and the public API.
  // What talks to the AI exists only while a chat is open for this folder.
  // Without a document (unit tests) nothing mounts.

  var LANG_KEY = 'codexr:voice:lang';
  var HOLD_TO_TALK_MS = 300;
  // A pinch of the fingers takes longer than a click.
  var HOLD_IN_HEADSET_MS = 500;
  var HISTORY_LIMIT = 20;
  var CONTROLLERS = ['leftController', 'rightController'];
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
    // The AI is on another computer: this person only hears it.
    guest: false,
    // #1168: the host's preferences as they changed since the page loaded.
    hostPayload: null,
    lang: 'en',
    vrNoticeToken: 0,
    vrNoticeKey: '',
    // V, the microphone button or a controller's button is kept pressed to talk to the AI.
    holding: false,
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
    microphone: null,
    listener: null,
    room: null,
    spoken: null,
    sign: null,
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
      voice.speaker.settingChanged();
      refreshScreenSound();
    }
    if (next.enabled !== before.enabled) { setVoiceEnabled(next.enabled); }
  }

  function setVoiceEnabled(enabled) {
    voice.disabledByHost = !enabled;
    if (!voice.mounted) { return; }
    if (enabled) {
      voice.link.start();
      onAgents(voice.link.agents(), voice.link.current());
      return;
    }
    voice.link.stop();
    stopReading();
    // The others in the scene still hear this person: the setting is about the AI chat (#1445).
    if (voice.room.alone()) { voice.room.api.setMuted(true); }
    voice.hud.closeCommandBox();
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
    return voice.link.send(text, lang).then(function (result) {
      voice.sending = false;
      if (result.ok) {
        entry.agent = result.agent?.label || entry.agent;
        entry.result = { ok: true, agent: entry.agent };
        voice.hud?.announce('sent', text, entry.agent);
        tellOwnWindows({ asked: result.agent?.id || '' });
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
   * first"): read after whatever is still being read, so the
   * person hears what it is doing. Prose only, like the answer.
   */
  function onProgress(message) {
    var text = String(message?.text || '');
    if (!text || !voice.hud) { return Promise.resolve(null); }
    var prose = speakableText(text);
    if (!prose.text) { return Promise.resolve(null); }
    var last = voice.history[voice.history.length - 1];
    if (last && last.result?.ok) { last.progress = (last.progress || []).concat([text]); }
    voice.hud.announce('working', prose.text, message.agent?.label, false);
    // #1168: in the chat, never read: the person wants to hear the final answer alone (the queue holds only what is read).
    if (message.quiet || hostPreferences().readAloud === 'answer') { return Promise.resolve(null); }
    voice.lastSpoken = prose.text;
    return queueReading({ text: prose.text, last: last, at: message.at });
  }

  /** The chat answered: unless turned off, its prose is read aloud with a local voice (#1159). */
  function onReply(reply) {
    var text = String(reply?.text || '');
    if (!text || !voice.hud) { return; }
    var prose = speakableText(text);
    var last = voice.history[voice.history.length - 1];
    if (last && last.result?.ok) { last.reply = text; last.spoken = false; }
    // Already read while the chat worked (its last message was also its answer): not read twice.
    var heardAlready = prose.text && prose.text === voice.lastSpoken;
    voice.lastSpoken = null;
    if (heardAlready) { markAnswer(prose.text, reply.at); return Promise.resolve(null); }
    voice.hud.announce('answer', prose.text, reply.agent?.label, prose.cut);
    if (!prose.text || !voice.speaker || reply.quiet) { return Promise.resolve(null); }
    return queueReading({ text: prose.text, last: last, at: reply.at });
  }

  /**
   * #1175 follow-up (Adrián, 22 Dec): the chat's messages are read one after another, none lost. A message that
   * arrives while another is read waits its turn; the chat marks the one being read and offers the next one (or N).
   * Read aloud off: nothing waits.
   */
  function queueReading(item) {
    if (!voice.speaker || !voice.speaker.reads()) {
      return readAloud(item.text, item.last);
    }
    var started = new Promise(function (resolve) { item.started = resolve; });
    voice.readQueue.push(item);
    if (!voice.reading) { readNext(); }
    return started;
  }

  /** The answer was a message already read or waiting: not read again, and the chat marks it by the answer's time. */
  function markAnswer(text, at) {
    [voice.reading].concat(voice.readQueue).forEach(function (item) { if (item?.text === text) { item.at = at; } });
  }

  var READ_ON_AFTER = { failed: true, timeout: true, 'no-audio': true, empty: true };

  function readNext() {
    var item = voice.readQueue.shift() || null;
    voice.reading = item;
    if (!item) { return; }
    readAloud(item.text, item.last, function () {
      if (voice.reading === item) { readNext(); }
    }).then(function (outcome) {
      item.started?.(outcome);
      // No voice (or no connection): the rest cannot be read either; the notice says why.
      // A failure of this message alone (a synthesis that failed or timed out) moves on to the next instead (#1178).
      if (outcome && !outcome.spoken && !READ_ON_AFTER[outcome.reason] && voice.reading === item) {
        var waiting = voice.readQueue.splice(0);
        voice.reading = null;
        waiting.forEach(function (next) { next.started?.(null); });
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
  }

  /** The same, here and in the person's other windows of the scene: any of them may be the one that reads (#1477). */
  function silenceReading() {
    stopReading();
    tellOwnWindows({});
  }

  /** `agent-reading`: { asked } the chat this window reads from now on, { left } the one it stops reading as it closes, or nothing to cut the reading. The server passes it to this person's windows alone. */
  function tellOwnWindows(payload) {
    var client = roomClient();
    if (typeof client?.sendMessage === 'function') { client.sendMessage('agent-reading', payload); }
  }

  function onReadingElsewhere(payload) {
    if (payload.asked) {
      voice.link?.askedElsewhere(String(payload.asked));
    } else if (payload.left) {
      voice.link?.readHereAgain(String(payload.left));
    } else {
      stopReading();
    }
  }

  /** The page closes or reloads: another window that waits for the same chat reads its answer (#1486). */
  function onPageHide() {
    var chat = voice.link?.reads();
    if (!chat) { return; }
    tellOwnWindows({ left: chat });
    // A page brought back by the Back button leaves it to them.
    voice.link.askedElsewhere(chat);
  }

  /** Muted, or heard again, in another window of this browser: the choice is one, so this one follows at once (#1486). */
  function onStorage(event) {
    if (event?.key !== READ_ALOUD_KEY) { return; }
    voice.speaker?.refresh();
    refreshScreenSound();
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
    if (talkingToAgent()) {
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

  function othersInRoom() { return !!voice.room && !voice.room.alone(); }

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
   * #1196: the buttons of the voice are above the shared screen (virtualScreenRuntime, setSoundSource), in reach of a
   * headset too; the page keeps only the microphone. Language and chat are of whoever can talk to it, so a guest has the sound alone.
   */
  var SCREEN_CONTROLS = {
    present: voicePresent,
    // Bare hands, a pinch and some controllers have no button for it. On the page it is the microphone button's.
    microphone: function () {
      if (!isImmersive() || !voice.room || (!voice.agent && voice.room.alone())) { return ''; }
      return microphoneOpen() ? 'open' : 'muted';
    },
    pressMicrophone: function (down) { if (down) { onControllerDown(); } else { onControllerUp(); } },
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

  /** Only a page that is not on the AI's computer is told whether it hears (agentLink.js). */
  function onHearAsGuest(hears) {
    if (!voice.guest) {
      voice.guest = true;
      voice.speaker.refresh();
      refreshScreenSound();
    }
    onHear(hears);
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
    voice.room.connect(client, root.CodeXRCollaborationRuntime.STATE_CHANGED_EVENT);
    client.onMessage('agent-voice-heard', function (message) {
      if (!voice.disabledByHost) { voice.speaker?.hear(voicePayload(message)); }
    });
    client.onMessage('agent-reading', function (message) { onReadingElsewhere(voicePayload(message)); });
    client.onMessage('agent-voice-hushed', function (message) { voice.speaker?.hushed(String(voicePayload(message).stream || '')); });
  }

  /** Any click or key on a page that hears the chat or the others lets them sound. */
  function unlockSound() {
    if (voice.hears || voice.speaker.waiting()) { voice.speaker.prime(); }
    if (!voice.room.alone()) { voice.room.wake(); }
    voice.microphone.wake();
  }

  function wireSoundUnlock(doc) {
    ['pointerup', 'click', 'keydown', 'touchend'].forEach(function (type) { doc.addEventListener(type, unlockSound, true); });
    // #1300: back from a call or another app. Some browsers give the sound back here, the rest with the next touch.
    doc.addEventListener('visibilitychange', function () { if (!doc.hidden) { voice.room.back(); voice.speaker.back(); } });
  }

  function onRoomBlocked(blocked) {
    if (blocked) { voice.hud.setHint(voice.hud.text('roomBlocked')); } else { voice.hud.clearCaption(); }
  }

  /** #1248: somebody's device is in this real room: said once, or their silence would look like a fault. */
  function onSameRoom(name) {
    var text = voice.hud.text('sameRoom').replace('{name}', name);
    if (isImmersive()) { showVrNotice('sameRoom', 6000, null, text); } else { speechNotice(text, true); }
  }

  /** What this page is playing now, the others' voices and the AI's: what the microphone may be hearing back. */
  function playedLevel() { return (voice.room?.playedLevel() || 0) + (voice.speaker?.level() || 0) / 4; }

  function onAgents(agents, current) {
    // Turned off while a check was on its way: nothing is offered.
    if (voice.disabledByHost) { agents = []; current = null; }
    voice.agents = agents;
    voice.agent = current || null;
    if (!voice.agent) {
      // The chat closed: stop listening, nothing would take the words.
      if (voice.listener?.isListening?.()) { voice.listener.abort(); }
      voice.spoken?.cancel();
      if (voice.hud?.isConsentOpen()) { voice.hud.hideConsent(); }
    }
    voice.hud?.setAgent(voice.agent, agents.length);
    refreshMicrophone();
    refreshScreenSound();
    // #1164: a chat is there, so answers will come: learn whether Code-XR's voice is on this computer (and warm it up).
    if (voice.agent && voice.speaker && !voice.speaker.voice()) { voice.speaker.status().then(refreshScreenSound, function () { /* asked again later */ }); }
    // #1173: the same for the speech model, so the first press neither asks nor waits for it to load.
    if (voice.agent && !voice.speechWarmed && voice.listener) {
      var transport = speechTransport(root);
      if (transport) {
        voice.speechWarmed = true;
        transport.status().then(function (status) {
          if (status?.state === 'ready') { onModelReady(); }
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
      offerVoiceFirst(function () { if (voice.holding) { startListening(); } });
      return false;
    }
    return voice.listener.start(voice.lang);
  }

  function stopListening() {
    voice.holding = false;
    if (voice.listener?.isListening()) { voice.listener.stop(); }
  }

  /** The AI is being told something: V (or the button) held, or "Code XR" said. */
  function talkingToAgent() { return !!voice.listener?.isListening() || !!voice.spoken?.prompting(); }

  /** Push-to-talk begins: V, or the microphone button kept pressed. */
  function onTalk() {
    voice.holding = true;
    if (!voice.agent) { voice.hud.setHint(voice.hud.text('agentChooseHint')); return; }
    // Talking again: the previous answer stops reading. The click also lets the page play the next one.
    silenceReading();
    voice.speaker?.prime();
    if (!voice.listener?.supported) {
      voice.hud.setHint(voice.hud.text('micUnsupported'));
      voice.hud.openCommandBox();
      return;
    }
    startListening();
  }

  function onHold(down) {
    // A guest has no AI to talk to: however long the press, it is a click.
    if (!voice.agents.length) { if (!down) { toggleMicrophone(); } return; }
    if (down) { onTalk(); } else { stopListening(); }
  }

  // ---- The microphone: the room (#367) and "Code XR" (#1227) --------------------

  /** Muted or not, from the button, M, the controllers or the people panel; always a click or a key. */
  function toggleMicrophone() { voice.room.api.setMuted(!voice.room.api.microphone().muted); }

  function onMicrophone(state, reason) {
    if (state === 'on') {
      if (voice.agent) { prepareSpokenPrompt(); }
      voice.spoken.start();
    } else {
      voice.spoken.stop();
    }
    if (state === 'unavailable') { voice.hud.showResult({ ok: false, intent: 'error', message: reason }); }
    if (isImmersive() && state !== 'opening') { showVrNotice(state === 'on' ? 'vrOpen' : 'vrMuted', 2500, null, reason); }
    refreshMicrophone();
  }

  function microphoneOpen() { return !!voice.room && !voice.room.api.microphone().muted; }

  /** #1227: the AI would hear "Code XR": there is a chat, an open microphone and the model that writes what it hears. */
  function callable() { return !!voice.agent && microphoneOpen() && voice.listener.modelReady(); }

  function refreshMicrophone() {
    if (voice.room) { voice.hud?.setMicrophone(microphoneOpen() ? 'open' : 'muted', !voice.room.alone(), callable()); }
    refreshScreenSound();
  }

  function onModelReady() {
    voice.listener.setModelReady(true);
    refreshMicrophone();
  }

  /** With the microphone open the AI can be called by name, for which its speech model has to be here: offered as push-to-talk does. */
  function prepareSpokenPrompt() {
    if (voice.listener.modelReady() || voice.speechDeclined || isImmersive()) { return; }
    voice.voiceChecked = true;
    offerVoiceFirst(function () {
      speechTransport(root)?.status().then(function (status) {
        if (status?.state === 'ready') { onModelReady(); } else if (status?.model) { onModelStatus(status); }
      });
    });
  }

  /** The sign, the volume of the others and what the room is told follow whoever talks to the AI. */
  function onTalkingToAgent() {
    var talking = talkingToAgent();
    voice.hud.setListening(talking);
    voice.sign.set(talking);
    voice.room.promptChanged();
    if (isImmersive()) { showVrNotice(talking ? 'vrPromptOn' : ''); }
  }

  var SPOKEN = {
    transport: function () { return speechTransport(root); },
    lang: function () { return voice.lang; },
    ready: function () { return !!voice.agent && voice.listener.modelReady() && !voice.listener.isListening() && !voice.listener.isBusy(); },
    onPrompt: function () {
      silenceReading();
      voice.draft = '';
      onTalkingToAgent();
      if (!isImmersive()) { voice.hud.setHint(voice.hud.text('promptOn')); }
    },
    onText: function (text) { voice.draft = text; },
    onDone: function (text) {
      endSpokenPrompt();
      if (text) { sendToAgent([text], { typed: false }); return; }
      voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError('no-speech', voice.lang) });
    },
    onCancel: function () { voice.draft = ''; endSpokenPrompt(); }
  };

  function endSpokenPrompt() {
    voice.hud.clearCaption();
    onTalkingToAgent();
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
      silenceReading();
      if (voice.hud.isConsentOpen()) { voice.hud.hideConsent(); }
      voice.listener?.abort();
      voice.spoken.cancel();
      return;
    }
    if ((event.key === 'm' || event.key === 'M') && !event.repeat && (voice.agent || !voice.room.alone())) {
      event.preventDefault();
      toggleMicrophone();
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
      onTalk();
    }
  }

  function onKeyUp(event) {
    if (event.key === 'v' || event.key === 'V') { stopListening(); }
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

  var controllerHold = null;

  /**
   * The upper face button of either hand (Y and B on a Touch), by its place in
   * the WebXR gamepad and not by its name: A-Frame names it on some controllers
   * only. A controller with a single face button (Index) uses that one.
   */
  function isTalkButton(controller, event) {
    var buttons = controller.components?.['tracked-controls']?.controller?.gamepad?.buttons || [];
    return event.detail?.id === (buttons.length > 5 ? 5 : 4);
  }

  /** That button, or the one above the shared screen: a short press mutes and unmutes; kept pressed, it talks to the AI. */
  function onControllerDown() {
    if (controllerHold || voice.holding) { return; }
    voice.room?.wake();
    controllerHold = root.setTimeout(function () {
      // A guest has no AI to talk to: however long the press, it is a click.
      if (!voice.agents.length) { return; }
      controllerHold = null;
      if (!voice.listener?.supported) { showVrNotice('vrUnsupported', 4000); return; }
      if (!voice.agent) { showVrNotice('vrOpen', 4000, null, voice.hud.text('agentChooseHint')); return; }
      voice.holding = true;
      // As on the page: the answer being read stops, and is not heard as part of the question.
      silenceReading();
      voice.speaker?.prime();
      startListening();
    }, HOLD_IN_HEADSET_MS);
  }

  function onControllerUp() {
    if (controllerHold) {
      root.clearTimeout(controllerHold);
      controllerHold = null;
      toggleMicrophone();
      return;
    }
    stopListening();
  }

  function wireScene(attempt) {
    var doc = root.document;
    var scene = doc.querySelector('a-scene');
    if (!scene) {
      if (attempt < 50) { root.setTimeout(function () { wireScene(attempt + 1); }, 200); }
      return;
    }
    var ready = function () {
      CONTROLLERS.forEach(function (id) {
        var controller = doc.getElementById(id);
        controller?.addEventListener('buttondown', function (event) {
          // With a piece of the city in the hand, the button lets go of it (handsRefactor.js) and opens no microphone.
          if (isTalkButton(controller, event) && !root.CodeXRAgentFlowRuntime?.refactoring?.()) { onControllerDown(); }
        });
        controller?.addEventListener('buttonup', function (event) { if (isTalkButton(controller, event)) { onControllerUp(); } });
      });
    };
    if (scene.hasLoaded) { ready(); } else { scene.addEventListener('loaded', ready, { once: true }); }
    scene.addEventListener('enter-vr', function () {
      voice.hud.setImmersive(true);
      voice.sign.immersiveChanged();
      unlockSound();
      refreshScreenSound();
    });
    scene.addEventListener('exit-vr', function () { voice.hud.setImmersive(false); refreshScreenSound(); });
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
        onModelReady();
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
    // #714: voice turned off by the host: nothing of the AI chat. The people of the room talk all the same (#1445).
    voice.disabledByHost = !hostPreferences().enabled;
    voice.mounted = true;
    voice.lang = initialLanguage();
    voice.hud = createVoiceHud(root, {
      onMic: toggleMicrophone,
      onHold: onHold,
      onSubmit: function (text) { voice.speaker?.prime(); sendToAgent([text], { typed: true }); }
    });
    var heard = '';
    voice.microphone = createMicrophone(root, playedLevel);
    voice.room = createRoomVoice(root, { microphone: voice.microphone, prompting: talkingToAgent, lang: function () { return voice.lang; }, onMicrophone: onMicrophone, onBlocked: onRoomBlocked, onSameRoom: onSameRoom });
    voice.spoken = createSpokenPrompt(root, Object.assign({ microphone: voice.microphone }, SPOKEN));
    voice.sign = createPromptSign(root, { level: function () { return voice.room.api.microphone().level; } });
    voice.room.api.onChange(refreshMicrophone);
    root.CodeXRRoomVoice = voice.room.api;
    voice.listener = createLocalSpeechListener(root, voice.microphone, {
      onStart: function () { heard = ''; voice.draft = ''; onTalkingToAgent(); },
      onPartial: function (text) { if (String(text || '').trim()) { heard = String(text).trim(); voice.draft = heard; } },
      onTranscribing: onTalkingToAgent,
      onFinal: function (alternatives) { sendToAgent(alternatives, { typed: false }); },
      onError: function (code, detail) {
        voice.hud.showResult({ ok: false, intent: 'error', message: describeRecognitionError(code, voice.lang, detail) });
      },
      onModel: onModelStatus,
      onEnd: onTalkingToAgent
    }, function () { return speechTransport(root); });
    voice.hud.setLang(voice.lang);
    voice.hud.setAgent(null, 0);
    voice.speaker = createAgentSpeaker(root, { onError: onSpeechError, setting: function () { return hostPreferences().readAloud; }, others: othersInRoom, guest: function () { return voice.guest; }, onBlocked: onBlocked,
      listening: talkingToAgent });
    voice.hud.setSupported(!!voice.listener.supported);
    voice.link = createAgentLink(root, { onAgents: onAgents, onProgress: onProgress, onReply: onReply, onHear: onHearAsGuest });
    if (!voice.disabledByHost) { voice.link.start(); }
    listenToRoom();
    wireSoundUnlock(doc);
    screenRuntime()?.setSoundSource?.(SCREEN_CONTROLS);
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keyup', onKeyUp);
    root.addEventListener?.('pagehide', onPageHide);
    root.addEventListener?.('storage', onStorage);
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
    openCommandBox: function () { return voice.hud ? voice.hud.openCommandBox() !== false : false; },
    setLang: setLang,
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
        listening: talkingToAgent(),
        // #1227: saying "Code XR" now would be heard.
        callable: callable(),
        sending: voice.sending,
        waitingForReply: !!voice.link?.waiting(),
        followingChat: !!voice.link?.following?.(),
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
      createMicrophone: createMicrophone,
      createVoiceDetector: createVoiceDetector,
      createEchoGuard: createEchoGuard,
      createReturnFinder: createReturnFinder,
      createSameRoom: createSameRoom,
      createVoiceEncoder: createVoiceEncoder,
      decodeRoomFrame: decodeRoomFrame,
      createRoomVoice: createRoomVoice,
      findWakePhrase: findWakePhrase,
      textAfterWords: textAfterWords,
      createSpokenPrompt: createSpokenPrompt,
      nextSignLight: nextSignLight,
      createAgentLink: createAgentLink,
      createAgentSpeaker: createAgentSpeaker,
      speakableText: speakableText,
      answerLanguage: answerLanguage,
      speechChunks: speechChunks,
      onReply: onReply,
      onProgress: onProgress,
      onHear: onHear,
      onHostPreferences: onHostPreferences,
      skipReading: skipReading,
      stopReading: stopReading,
      onReadingElsewhere: onReadingElsewhere,
      onStorage: onStorage,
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
