// == drillDownRuntime.js | buildingTalk (assembled per manifest.json; see COMPONENTS.md) ==
  // Talk to the buildings (#1000, epic #994): the pinned card of a building
  // (a file) offers "Ask"; the person asks it a question by text or voice
  // and the building answers in a speech bubble over itself, in the first
  // person, with the facts the answer rests on and follow-up chips. The host
  // answers (room message `building-ask` -> `building-answer`,
  // core/server/analysis/buildingTalkBridge.ts): first from the building's
  // dossier alone, offline, then, when the person allowed it, with their own
  // AI checked against the same facts (core/building-talk/).
  //
  // Desktop: "Ask" opens a small box (question, suggested questions, Use my
  // AI). Headset: "Ask" opens the bubble with the suggested questions as
  // buttons and arms the building: the next voice question (hold Y or B)
  // goes to it. The voice runtime routes "parser, why are you so complex?"
  // and questions addressed to "you" here (askBuilding / talk.claim).
  //
  // Answers are read aloud with the browser's speech synthesis, only with a
  // voice installed on this device (`localService`): always for a question
  // asked by voice, otherwise when the bubble's Read aloud is on
  // (localStorage `codexr:talk:speak`). Only a scene on this computer talks:
  // answers carry author names and commit subjects.
  var TALK_ASK_MESSAGE = 'building-ask';
  var TALK_ANSWER_MESSAGE = 'building-answer';
  var TALK_AI_KEY = 'codexr:talk:ai';
  var TALK_SPEAK_KEY = 'codexr:talk:speak';
  var TALK_BOX_ID = 'codexr-building-talk-box';
  var TALK_TIMEOUT_MS = 40000;
  var TALK_MAX_BUBBLES = 3;
  var TALK_MAX_TURNS = 3;
  var TALK = { width: 2.9, padding: 0.12, answerChars: 58, factChars: 74, line: 0.13, factLine: 0.115, title: 0.2, chipRow: 0.3, gap: 0.08 };
  var TALK_COLORS = { accent: '#38bdf8', answer: '#f8fafc', fact: '#94a3b8', source: '#7dd3fc', warn: '#fcd34d', chip: '#1e3a5f', toggleOn: '#0369a1', toggleOff: '#334155', consent: '#0f766e', accentButton: '#075985' };
  var TALK_TEXT = {
    en: {
      ask: 'Ask', askTitle: 'Ask {name}', thinking: 'Thinking...', refining: 'Refining the answer with your AI...', basedOn: 'Based on:',
      local: 'Local answer from the facts (no network)', ai: 'AI answer ({provider}), checked against the facts', unsupported: 'Dropped citations with no fact: {ids}',
      speakOn: 'Read aloud: on', speakOff: 'Read aloud: off', aiOn: 'My AI: on', aiOff: 'My AI: off', askMore: 'Ask...', hintVr: 'Hold Y, B or the mic to ask, or pick a question.',
      placeholder: 'Why are you so complex?', send: 'Ask', cancel: 'Close', useAi: 'Answer with my AI (Claude Code, else VS Code\'s model)',
      consent: 'Your AI gets the question and this file\'s facts (metrics, dates, author names, commit subjects), never its code. The AI provider is an online service.',
      allow: 'Allow', notNow: 'Not now', noLocalVoice: 'No voice for this language is installed on this device, so the answer is not read aloud.',
      failed: 'The building could not answer: {detail}', timeout: 'No answer within 40 seconds.', refused: 'Only a scene on this computer can talk to the buildings.',
      notConnected: 'Not connected to the Code-XR server yet. Try again in a moment.', noTarget: 'Pin a building first (click it), then ask it.', notFound: 'No building here is called "{name}".',
      asking: 'Asking {name}...', you: 'You', paused: 'Ask This File is paused for now: Code-XR is focusing on Agent Flow.'
    },
    es: {
      ask: 'Preguntar', askTitle: 'Pregunta a {name}', thinking: 'Pensando...', refining: 'Mejorando la respuesta con tu IA...', basedOn: 'Se basa en:',
      local: 'Respuesta local a partir de los datos (sin red)', ai: 'Respuesta de la IA ({provider}), comprobada con los datos', unsupported: 'Citas sin dato, descartadas: {ids}',
      speakOn: 'Leer en voz alta: sí', speakOff: 'Leer en voz alta: no', aiOn: 'Mi IA: sí', aiOff: 'Mi IA: no', askMore: 'Preguntar...', hintVr: 'Mantén Y, B o el micro, o elige una pregunta.',
      placeholder: '¿Por qué eres tan complejo?', send: 'Preguntar', cancel: 'Cerrar', useAi: 'Responder con mi IA (Claude Code, o el modelo de VS Code)',
      consent: 'Tu IA recibe la pregunta y los datos de este fichero (métricas, fechas, nombres de autores, asuntos de commits), nunca su código. El proveedor de IA es un servicio en línea.',
      allow: 'Permitir', notNow: 'Ahora no', noLocalVoice: 'Este equipo no tiene instalada una voz para este idioma, así que la respuesta no se lee en voz alta.',
      failed: 'El edificio no ha podido responder: {detail}', timeout: 'Sin respuesta en 40 segundos.', refused: 'Solo una escena de este equipo puede hablar con los edificios.',
      notConnected: 'Aún no hay conexión con el servidor de Code-XR. Inténtalo en un momento.', noTarget: 'Fija primero un edificio (haz clic en él) y luego pregúntale.', notFound: 'Aquí no hay ningún edificio que se llame "{name}".',
      asking: 'Preguntando a {name}...', you: 'Tú', paused: 'Preguntar a un fichero está en pausa: Code-XR se centra en Agent Flow.'
    }
  };
  var TALK_SUGGESTIONS = {
    en: ['Why are you so complex?', 'Who knows you?', 'How have you changed?', 'Do you have many bugs?', 'Is it risky to change you?', 'How should I refactor you?'],
    es: ['¿Por qué eres tan complejo?', '¿Quién te conoce?', '¿Cómo has cambiado?', '¿Tienes muchos fallos?', '¿Es arriesgado cambiarte?', '¿Cómo te refactorizo?']
  };
  var talkState = { registered: false, seq: 0, pending: {}, bubbles: [], armed: null, last: null, spoken: null, voiceWarned: {} };

  function talkSay(lang, key, vars) {
    var template = (TALK_TEXT[lang] || TALK_TEXT.en)[key] || TALK_TEXT.en[key] || key;
    return template.replace(/\{(\w+)\}/g, function (all, name) { return vars && vars[name] !== undefined ? String(vars[name]) : all; });
  }

  function talkLang() {
    var lang = root.CodeXRVoiceRuntime?.getState?.()?.lang;
    if (lang === 'es' || lang === 'en') { return lang; }
    return /^es\b/i.test(String(root.navigator?.language || '')) ? 'es' : 'en';
  }

  function talkStorage(key, value) {
    try {
      if (value === undefined) { return root.localStorage?.getItem?.(key) || null; }
      root.localStorage?.setItem?.(key, value);
    } catch (error) { /* storage blocked: the choice lasts for this page */ }
    return value || null;
  }

  function aiAllowed() { return talkStorage(TALK_AI_KEY) === 'granted'; }
  function speakOn() { return talkStorage(TALK_SPEAK_KEY) === 'on'; }

  /** #1119: talking to the buildings is paused (the analysis-mode runtime mirrors the core switch). */
  function talkPaused() {
    return root.CodeXRAnalysisModeRuntime?.isModePaused?.('buildingTalk') === true;
  }

  /** Only files of the analysed folder, from a scene on this computer with a live connection, while not paused. */
  function canTalk(target) {
    var connection = client();
    return !talkPaused() && !!target && target.type === 'file' && !!target.filePath && !!common()?.isHostComputerPage?.()
      && typeof connection?.sendMessage === 'function' && !connection.isOfflineExport?.();
  }

  /** Breaks `value` into lines of at most `max` characters, at spaces. */
  function wrapLines(value, max) {
    var words = String(value == null ? '' : value).split(/\s+/).filter(Boolean);
    var lines = [];
    var line = '';
    words.forEach(function (word) {
      while (word.length > max) {
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, max - 1) + '-');
        word = word.slice(max - 1);
      }
      if (!line) { line = word; } else if ((line + ' ' + word).length <= max) { line += ' ' + word; } else { lines.push(line); line = word; }
    });
    if (line) { lines.push(line); }
    return lines;
  }

  // ── Finding a building ─────────────────────────────────────────────

  /** The buildings (files) of the charts on show: { target, element }. */
  function talkBuildings() {
    var found = [];
    if (!isNavigableMode()) { return found; }
    tableCharts().forEach(function (tableChart) {
      var context = viewContext(tableChart.side);
      var chart = doc()?.getElementById?.(tableChart.id);
      if (!chart?.querySelectorAll || chart.object3D?.visible === false) { return; }
      var elements = chart.querySelectorAll('*');
      for (var index = 0; index < elements.length; index++) {
        var raw = elements[index].babiaRawData;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw.children) || raw.functionName !== undefined) { continue; }
        var target = targetFromRaw(raw, context);
        if (target && target.type === 'file') { found.push({ target: target, element: elements[index] }); }
      }
    });
    return found;
  }

  /** The building of a path (relative to the analysed folder, or absolute), or null. */
  function buildingOf(pathValue) {
    var wanted = String(pathValue || '').replace(/\\/g, '/').replace(/^\.?\/+/, '').toLowerCase();
    if (!wanted) { return null; }
    return talkBuildings().find(function (building) {
      var candidates = [building.target.relativePath, building.target.filePath];
      return candidates.some(function (candidate) {
        var value = String(candidate == null ? '' : candidate).replace(/^\/+/, '').toLowerCase();
        return value === wanted || value.slice(-(wanted.length + 1)) === '/' + wanted;
      });
    }) || null;
  }

  /** Who "you" is: the armed building, else the last one asked, else the newest pinned card of a file. */
  function currentTalkTarget() {
    if (talkState.armed) { return talkState.armed; }
    if (talkState.last && talkBubbleOf(talkState.last.key)) { return talkState.last; }
    var pinned = (refs.pinned || []).slice().reverse().find(function (record) { return record.target.type === 'file'; });
    return pinned ? { key: pinned.key, target: pinned.target } : null;
  }

  // ── The bubble ────────────────────────────────────────────────────

  function talkBubbleOf(key) {
    return talkState.bubbles.find(function (bubble) { return bubble.key === key; }) || null;
  }

  function removeBubbleEntities(bubble) {
    bubble?.el?.parentNode?.removeChild?.(bubble.el);
    bubble?.leader?.parentNode?.removeChild?.(bubble.leader);
    if (bubble) { bubble.el = null; bubble.leader = null; }
  }

  function closeBubble(bubble) {
    if (!bubble) { return; }
    removeBubbleEntities(bubble);
    talkState.bubbles = talkState.bubbles.filter(function (other) { return other !== bubble; });
    if (talkState.armed?.key === bubble.key) { talkState.armed = null; }
    if (talkState.spoken === bubble.key) { stopSpeaking(); }
  }

  function closeAllBubbles() {
    talkState.bubbles.slice().forEach(closeBubble);
    talkState.armed = null;
    closeTalkBox();
  }

  function ensureBubble(target, element) {
    var key = cardKeyOf(target);
    var bubble = talkBubbleOf(key);
    if (!bubble) {
      bubble = { key: key, target: target, element: element, turns: [], view: null, el: null, leader: null, consent: false };
      talkState.bubbles.push(bubble);
      while (talkState.bubbles.length > TALK_MAX_BUBBLES) { closeBubble(talkState.bubbles[0]); }
    } else if (element) {
      bubble.element = element;
    }
    return bubble;
  }

  /** Text rows of a bubble from its view: { kind, text, color, height }. */
  function bubbleRows(bubble) {
    var view = bubble.view || {};
    var lang = view.lang || talkLang();
    var rows = [];
    if (view.question) {
      wrapLines(talkSay(lang, 'you') + ': ' + view.question, TALK.factChars).slice(0, 2).forEach(function (line) {
        rows.push({ text: line, color: TALK_COLORS.fact, height: TALK.factLine });
      });
    }
    if (bubble.consent) {
      wrapLines(talkSay(lang, 'consent'), TALK.answerChars).forEach(function (line) { rows.push({ text: line, color: TALK_COLORS.answer, height: TALK.line }); });
      return rows;
    }
    var answer = view.error || view.answer || (view.question ? talkSay(lang, 'thinking') : talkSay(lang, 'hintVr'));
    wrapLines(answer, TALK.answerChars).slice(0, 9).forEach(function (line) {
      rows.push({ text: line, color: view.error ? COLORS.error : TALK_COLORS.answer, height: TALK.line, role: 'building-talk answer' });
    });
    var cited = (view.facts || []).filter(function (fact) { return (view.cites || []).indexOf(fact.id) !== -1; }).slice(0, 4);
    if (cited.length) {
      rows.push({ text: talkSay(lang, 'basedOn'), color: TALK_COLORS.fact, height: TALK.factLine });
      cited.forEach(function (fact) {
        rows.push({ text: compact(fact.id + '  ' + fact.text, TALK.factChars), color: TALK_COLORS.fact, height: TALK.factLine, role: 'building-talk fact' });
      });
    }
    if (view.answer && !view.error) {
      var source = view.pendingAi ? talkSay(lang, 'refining')
        : view.source === 'ai' ? talkSay(lang, 'ai', { provider: view.provider || 'AI' }) : talkSay(lang, 'local');
      rows.push({ text: compact(source, TALK.factChars), color: TALK_COLORS.source, height: TALK.factLine, role: 'building-talk source' });
      if (view.fallbackReason) { rows.push({ text: compact(view.fallbackReason, TALK.factChars), color: TALK_COLORS.warn, height: TALK.factLine }); }
      if (view.unsupported && view.unsupported.length) {
        rows.push({ text: compact(talkSay(lang, 'unsupported', { ids: view.unsupported.join(', ') }), TALK.factChars), color: TALK_COLORS.warn, height: TALK.factLine });
      }
    }
    return rows;
  }

  /** The chips under the text: follow-ups (or the suggestions), then the toggles. */
  function bubbleButtons(bubble) {
    var view = bubble.view || {};
    var lang = view.lang || talkLang();
    if (bubble.consent) {
      return [[
        { label: talkSay(lang, 'allow'), color: TALK_COLORS.consent, run: function () { talkStorage(TALK_AI_KEY, 'granted'); bubble.consent = false; drawBubble(bubble); } },
        { label: talkSay(lang, 'notNow'), color: COLORS.close, run: function () { bubble.consent = false; drawBubble(bubble); } }
      ]];
    }
    var questions = (view.suggestions && view.suggestions.length ? view.suggestions : TALK_SUGGESTIONS[lang]).slice(0, 3);
    var chips = questions.map(function (question) {
      return { label: compact(question, 30), color: TALK_COLORS.chip, run: function () { askTarget(bubble.target, question, { lang: lang, source: 'chip' }); } };
    });
    var toggles = [
      { label: talkSay(lang, aiAllowed() ? 'aiOn' : 'aiOff'), color: aiAllowed() ? TALK_COLORS.toggleOn : TALK_COLORS.toggleOff, run: function () { toggleAi(bubble); } },
      { label: talkSay(lang, speakOn() ? 'speakOn' : 'speakOff'), color: speakOn() ? TALK_COLORS.toggleOn : TALK_COLORS.toggleOff, run: function () { talkStorage(TALK_SPEAK_KEY, speakOn() ? 'off' : 'on'); if (!speakOn()) { stopSpeaking(); } drawBubble(bubble); } }
    ];
    if (!isImmersive()) {
      toggles.unshift({ label: talkSay(lang, 'askMore'), color: COLORS.note, run: function () { openTalkBox(bubble.target); } });
    }
    return chips.length ? [chips, toggles] : [toggles];
  }

  function toggleAi(bubble) {
    if (aiAllowed()) { talkStorage(TALK_AI_KEY, 'revoked'); } else { bubble.consent = true; }
    drawBubble(bubble);
  }

  /** Where the bubble goes: above the building's pinned card, else above the building. */
  function bubblePosition(bubble, height) {
    var card = pinnedRecord(bubble.key);
    if (card?.at) {
      return { x: card.at.x, y: card.at.y + card.height / 2 + height / 2 + 0.1, z: card.at.z };
    }
    var anchor = bubble.element ? anchorOf(bubble.element) : null;
    if (!anchor) { return null; }
    var chart = pickableChartOf(bubble.element);
    var top = chart ? chartTopOf(chart) : null;
    var y = Math.max(anchor.y + CARD.lift + height / 2, top == null ? -Infinity : top + height / 2 + 0.12);
    var spot = freeSpot({ x: anchor.x, y: y, z: anchor.z }, height, viewDirection(sceneEl(), anchor));
    return spot;
  }

  function drawBubble(bubble) {
    var scene = sceneEl();
    if (!scene || !bubble) { return null; }
    removeBubbleEntities(bubble);
    var rows = bubbleRows(bubble);
    var buttonRows = bubbleButtons(bubble);
    var textHeight = rows.reduce(function (sum, row) { return sum + row.height; }, 0);
    var height = TALK.padding * 2 + TALK.title + textHeight + TALK.gap + buttonRows.length * TALK.chipRow;
    var position = bubblePosition(bubble, height);
    var el = entity('a-entity', {
      'data-codexr-role': 'building-talk bubble',
      'data-codexr-talk-path': bubble.target.relativePath || bubble.target.filePath,
      position: position ? position.x.toFixed(3) + ' ' + position.y.toFixed(3) + ' ' + position.z.toFixed(3) : '0 2.6 -17'
    });
    el.appendChild(entity('a-plane', { width: TALK.width, height: height, material: 'color: ' + COLORS.panel + '; shader: flat' }));
    el.appendChild(entity('a-plane', { position: '0 ' + (height / 2 - 0.012) + ' 0.004', width: TALK.width, height: 0.024, material: 'color: ' + TALK_COLORS.accent + '; shader: flat' }));
    var left = -TALK.width / 2 + TALK.padding;
    var y = height / 2 - TALK.padding - TALK.title / 2;
    var title = text(compactMiddle(bubble.target.label || baseName(bubble.target.filePath), 40), left + ' ' + y.toFixed(3) + ' 0.01', 2.3, COLORS.current, 'left', 38);
    title.setAttribute('data-codexr-role', 'building-talk title');
    el.appendChild(title);
    var close = button('X', (TALK.width / 2 - 0.13) + ' ' + (height / 2 - 0.13) + ' 0.012', 0.18, function () { closeBubble(bubble); }, COLORS.close, { height: 0.18 });
    close.el.setAttribute('data-codexr-role', 'building-talk close');
    el.appendChild(close.el);
    y -= TALK.title / 2;
    rows.forEach(function (row) {
      y -= row.height / 2;
      var line = text(row.text, left + ' ' + y.toFixed(3) + ' 0.01', row.height === TALK.line ? 2.6 : 2.3, row.color, 'left', row.height === TALK.line ? TALK.answerChars + 4 : TALK.factChars + 6);
      if (row.role) { line.setAttribute('data-codexr-role', row.role); }
      el.appendChild(line);
      y -= row.height / 2;
    });
    y -= TALK.gap;
    buttonRows.forEach(function (actions) {
      y -= TALK.chipRow / 2;
      var gap = 0.05;
      var widthEach = (TALK.width - TALK.padding * 2 - gap * (actions.length - 1)) / actions.length;
      var startX = -TALK.width / 2 + TALK.padding + widthEach / 2;
      actions.forEach(function (action, index) {
        var handle = button(action.label, (startX + index * (widthEach + gap)).toFixed(3) + ' ' + y.toFixed(3) + ' 0.012', widthEach, action.run, action.color, { height: 0.24, glyph: 0.052 });
        handle.el.setAttribute('data-codexr-role', 'building-talk chip');
        handle.el.setAttribute('data-codexr-talk-label', action.label);
        el.appendChild(handle.el);
      });
      y -= TALK.chipRow / 2;
    });
    el.setAttribute('rotation', '0 ' + yawToward(scene, position).toFixed(1) + ' 0');
    if (ensureFaceViewerComponent()) { el.setAttribute(FACE_VIEWER, ''); }
    scene.appendChild(el);
    var anchor = bubble.element && position && !pinnedRecord(bubble.key) ? anchorOf(bubble.element) : null;
    if (anchor) {
      bubble.leader = leaderLine(anchor, { x: position.x, y: position.y - height / 2, z: position.z });
      scene.appendChild(bubble.leader);
    }
    bubble.el = el;
    bubble.height = height;
    return el;
  }

  // ── Asking ────────────────────────────────────────────────────────

  function nextRequestId() {
    talkState.seq += 1;
    return 'talk-' + now().toString(36) + '-' + talkState.seq;
  }

  /**
   * Sends one question to one building and shows it thinking. `options`:
   * { lang, source: 'voice'|'typed'|'chip', element }. Returns { ok, message, requestId? }.
   */
  function askTarget(target, question, options) {
    var settings = options || {};
    var lang = settings.lang === 'es' || settings.lang === 'en' ? settings.lang : talkLang();
    var asked = String(question || '').trim().slice(0, 300);
    if (talkPaused()) {
      return { ok: false, message: talkSay(lang, 'paused') };
    }
    if (!canTalk(target) || !asked) {
      return { ok: false, message: talkSay(lang, canTalk(target) ? 'noTarget' : 'notConnected') };
    }
    var element = settings.element || buildingOf(target.relativePath || target.filePath)?.element || null;
    var bubble = ensureBubble(target, element);
    var requestId = nextRequestId();
    bubble.requestId = requestId;
    bubble.consent = false;
    bubble.view = { lang: lang, question: asked, answer: '', facts: [], cites: [], suggestions: [] };
    talkState.last = { key: bubble.key, target: target };
    talkState.pending[requestId] = { key: bubble.key, question: asked, lang: lang, speak: settings.source === 'voice' || speakOn(), at: now() };
    drawBubble(bubble);
    var sent = client().sendMessage(TALK_ASK_MESSAGE, {
      requestId: requestId,
      path: target.filePath,
      question: asked,
      lang: lang,
      ai: aiAllowed(),
      turns: bubble.turns.slice(-TALK_MAX_TURNS)
    });
    if (sent === false) {
      delete talkState.pending[requestId];
      bubble.view.error = talkSay(lang, 'notConnected');
      drawBubble(bubble);
      return { ok: false, message: bubble.view.error };
    }
    root.setTimeout?.(function () {
      if (talkState.pending[requestId]) {
        delete talkState.pending[requestId];
        if (bubble.requestId === requestId) { bubble.view.error = talkSay(lang, 'timeout'); drawBubble(bubble); }
      }
    }, TALK_TIMEOUT_MS);
    return { ok: true, requestId: requestId, message: talkSay(lang, 'asking', { name: target.label || baseName(target.filePath) }), path: target.relativePath || target.filePath };
  }

  function handleTalkAnswer(message) {
    var payload = message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
    var pending = talkState.pending[payload.requestId];
    if (!pending) { return; }
    var bubble = talkBubbleOf(pending.key);
    var final = payload.ok === false || payload.stage !== 'local';
    if (final) { delete talkState.pending[payload.requestId]; }
    if (!bubble || bubble.requestId !== payload.requestId) { return; }
    var lang = pending.lang;
    if (payload.ok === false) {
      bubble.view.error = payload.reason === 'refused' || payload.reason === 'paused' ? talkSay(lang, payload.reason) : talkSay(lang, 'failed', { detail: payload.detail || payload.reason || 'unknown' });
      drawBubble(bubble);
      return;
    }
    var answer = payload.answer || {};
    bubble.view = {
      lang: answer.lang || lang,
      question: pending.question,
      answer: String(answer.text || ''),
      cites: Array.isArray(answer.cites) ? answer.cites : [],
      facts: Array.isArray(payload.facts) ? payload.facts : [],
      suggestions: Array.isArray(answer.suggestions) ? answer.suggestions : [],
      source: answer.source,
      provider: answer.provider,
      fallbackReason: answer.fallbackReason,
      unsupported: answer.unsupported,
      pendingAi: payload.pendingAi === true
    };
    drawBubble(bubble);
    if (final) {
      bubble.turns.push({ question: pending.question, answer: bubble.view.answer });
      while (bubble.turns.length > TALK_MAX_TURNS) { bubble.turns.shift(); }
      if (pending.speak) { speak(bubble, bubble.view.answer, bubble.view.lang); }
      try {
        root.document?.dispatchEvent?.(new root.CustomEvent('codexr-building-answer', { detail: { path: payload.path, question: pending.question, answer: answer } }));
      } catch (error) { /* no CustomEvent: nothing listens */ }
    }
  }

  // ── Speech ────────────────────────────────────────────────────────

  function stopSpeaking() {
    try { root.speechSynthesis?.cancel?.(); } catch (error) { /* nothing to stop */ }
    talkState.spoken = null;
  }

  /** A voice installed on this device for `lang`, or null: online voices are never used. */
  function localVoice(lang) {
    var voices = root.speechSynthesis?.getVoices?.() || [];
    var prefix = lang === 'es' ? 'es' : 'en';
    return voices.find(function (voice) { return voice.localService === true && String(voice.lang || '').toLowerCase().indexOf(prefix) === 0; }) || null;
  }

  function speak(bubble, value, lang) {
    var synth = root.speechSynthesis;
    if (!synth || typeof root.SpeechSynthesisUtterance !== 'function' || !value) { return false; }
    var voice = localVoice(lang);
    if (!voice) {
      if (!talkState.voiceWarned[lang]) {
        talkState.voiceWarned[lang] = true;
        showNotice(talkSay(lang, 'noLocalVoice'));
      }
      return false;
    }
    stopSpeaking();
    var utterance = new root.SpeechSynthesisUtterance(value);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = 1.02;
    talkState.spoken = bubble.key;
    utterance.onend = function () { if (talkState.spoken === bubble.key) { talkState.spoken = null; } };
    synth.speak(utterance);
    return true;
  }

  // ── The desktop box ───────────────────────────────────────────────

  function closeTalkBox() {
    var box = doc()?.getElementById?.(TALK_BOX_ID);
    box?.parentNode?.removeChild?.(box);
  }

  function openTalkBox(target) {
    var page = doc();
    if (!page?.body) { return null; }
    closeTalkBox();
    closeNoteEditor();
    var lang = talkLang();
    var box = page.createElement('div');
    box.id = TALK_BOX_ID;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', talkSay(lang, 'askTitle', { name: target.label }));
    box.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:24px', 'transform:translateX(-50%)', 'z-index:2147483646',
      'width:min(460px,calc(100vw - 32px))', 'box-sizing:border-box', 'display:flex', 'flex-direction:column', 'gap:8px',
      'padding:12px', 'border-radius:8px', 'border:1px solid #334155', 'background:rgba(15,23,42,0.96)', 'color:#e2e8f0',
      'font:13px system-ui,sans-serif', 'box-shadow:0 4px 16px rgba(0,0,0,0.35)'
    ].join(';');
    var title = page.createElement('div');
    title.style.cssText = 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    title.textContent = talkSay(lang, 'askTitle', { name: target.relativePath || target.label });
    var input = page.createElement('input');
    input.type = 'text';
    input.setAttribute('aria-label', talkSay(lang, 'askTitle', { name: target.label }));
    input.setAttribute('maxlength', '300');
    input.placeholder = talkSay(lang, 'placeholder');
    input.style.cssText = 'font:14px system-ui,sans-serif;padding:7px 9px;border-radius:6px;border:1px solid #475569;background:#0b1220;color:#e2e8f0';
    var chips = page.createElement('div');
    chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px';
    TALK_SUGGESTIONS[lang].forEach(function (question) {
      var chip = page.createElement('button');
      chip.type = 'button';
      chip.textContent = question;
      chip.style.cssText = 'font:12px system-ui,sans-serif;padding:4px 9px;border:1px solid #334155;border-radius:999px;background:#1e293b;color:#cbd5e1;cursor:pointer';
      chip.addEventListener('click', function () { submit(question); });
      chips.appendChild(chip);
    });
    var aiRow = page.createElement('label');
    aiRow.style.cssText = 'display:flex;gap:6px;align-items:flex-start;color:#cbd5e1;font-size:12px;cursor:pointer';
    var aiBox = page.createElement('input');
    aiBox.type = 'checkbox';
    aiBox.checked = aiAllowed();
    var aiText = page.createElement('span');
    aiText.textContent = talkSay(lang, 'useAi');
    aiRow.append(aiBox, aiText);
    var consent = page.createElement('div');
    consent.style.cssText = 'color:#94a3b8;font-size:12px;display:' + (aiBox.checked ? 'none' : 'block');
    consent.textContent = talkSay(lang, 'consent');
    aiBox.addEventListener('change', function () {
      // Ticking the box after reading the line under it is the consent; unticking revokes it.
      talkStorage(TALK_AI_KEY, aiBox.checked ? 'granted' : 'revoked');
      talkState.bubbles.forEach(drawBubble);
    });
    var row = page.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;align-items:center';
    var cancel = page.createElement('button');
    cancel.type = 'button';
    cancel.textContent = talkSay(lang, 'cancel');
    cancel.style.cssText = 'font:13px system-ui,sans-serif;padding:6px 12px;border:1px solid #475569;border-radius:6px;background:transparent;color:#e2e8f0;cursor:pointer';
    var ask = page.createElement('button');
    ask.type = 'button';
    ask.textContent = talkSay(lang, 'send');
    ask.style.cssText = 'font:600 13px system-ui,sans-serif;padding:6px 12px;border:0;border-radius:6px;background:#0369a1;color:#fff;cursor:pointer';
    function submit(question) {
      var value = String(question || input.value || '').trim();
      if (!value) { input.focus?.(); return; }
      closeTalkBox();
      askTarget(target, value, { lang: lang, source: 'typed' });
    }
    ask.addEventListener('click', function () { submit(); });
    cancel.addEventListener('click', closeTalkBox);
    box.addEventListener('keydown', function (event) {
      // Typing a question must not walk the camera (WASD) or trigger voice keys.
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); closeTalkBox(); }
      if (event.key === 'Enter') { event.preventDefault(); submit(); }
    });
    box.addEventListener('keyup', function (event) { event.stopPropagation(); });
    row.append(cancel, ask);
    box.append(title, input, chips, aiRow, consent, row);
    page.body.appendChild(box);
    talkState.armed = { key: cardKeyOf(target), target: target };
    input.focus?.();
    return box;
  }

  /** "Ask" on a pinned card: the box on a desktop; the bubble with questions, armed for voice, in a headset. */
  function beginTalk(target, element) {
    if (!canTalk(target)) { return false; }
    if (isImmersive()) {
      var bubble = ensureBubble(target, element);
      bubble.view = { lang: talkLang() };
      talkState.armed = { key: bubble.key, target: target };
      drawBubble(bubble);
      return true;
    }
    return !!openTalkBox(target);
  }

  // ── Voice and the public entry points ─────────────────────────────

  /**
   * Asks a building by path (relative or absolute) or, without one, the
   * current one (armed, last asked, newest pinned). Used by the voice
   * runtime and by embedders: { path?, question, lang?, source? }.
   */
  function askBuilding(options) {
    var settings = options || {};
    var lang = settings.lang === 'es' || settings.lang === 'en' ? settings.lang : talkLang();
    var chosen;
    if (settings.path) {
      var building = buildingOf(settings.path);
      if (!building) { return { ok: false, message: talkSay(lang, 'notFound', { name: settings.path }) }; }
      chosen = { target: building.target, element: building.element };
    } else {
      var current = currentTalkTarget();
      if (!current) { return { ok: false, message: talkSay(lang, 'noTarget') }; }
      chosen = { target: current.target, element: buildingOf(current.target.relativePath || current.target.filePath)?.element || null };
    }
    return askTarget(chosen.target, settings.question, { lang: lang, source: settings.source || 'voice', element: chosen.element });
  }

  function registerTalkMessages(connection) {
    if (talkState.registered || !connection?.onMessage) { return; }
    talkState.registered = true;
    state.disposables.push(connection.onMessage(TALK_ANSWER_MESSAGE, handleTalkAnswer));
    state.disposables.push(function () { talkState.registered = false; });
  }

  function talkSnapshot() {
    return {
      armed: talkState.armed ? (talkState.armed.target.relativePath || talkState.armed.target.filePath) : null,
      aiAllowed: aiAllowed(),
      speak: speakOn(),
      pending: Object.keys(talkState.pending).length,
      bubbles: talkState.bubbles.map(function (bubble) {
        var view = bubble.view || {};
        return {
          path: bubble.target.relativePath || bubble.target.filePath,
          question: view.question || '',
          answer: view.answer || '',
          error: view.error || '',
          source: view.source || null,
          cites: (view.cites || []).slice(),
          pendingAi: !!view.pendingAi,
          turns: bubble.turns.length,
          consent: !!bubble.consent,
          drawn: !!bubble.el
        };
      })
    };
  }

  var talkApi = {
    ask: askBuilding,
    begin: function (pathValue) {
      var building = buildingOf(pathValue);
      return building ? beginTalk(building.target, building.element) : false;
    },
    /** True when a building is waiting for a question (Ask pressed): the voice runtime sends it any sentence that is not a command. */
    isArmed: function () { return !!talkState.armed; },
    /** The buildings on show, as paths relative to the analysed folder (the voice runtime matches names against them). */
    files: function () { return talkBuildings().map(function (building) { return building.target.relativePath || building.target.filePath; }); },
    currentTarget: function () {
      var current = currentTalkTarget();
      return current ? (current.target.relativePath || current.target.filePath) : null;
    },
    closeAll: closeAllBubbles,
    setAiAllowed: function (allowed) { talkStorage(TALK_AI_KEY, allowed ? 'granted' : 'revoked'); talkState.bubbles.forEach(drawBubble); },
    setSpeak: function (on) { talkStorage(TALK_SPEAK_KEY, on ? 'on' : 'off'); talkState.bubbles.forEach(drawBubble); },
    getState: talkSnapshot
  };
