// == codexrVoiceRuntime.js | hud (assembled per manifest.json; see COMPONENTS.md) ==
  // The voice HUD (#1159: talking to the person's AI chat; #367: and to the room): a
  // microphone button (bottom left) that mutes and unmutes, and held talks to the
  // AI, with a listening ring; the typed box ("/") and the notices: what
  // to do, a download, a failure. What is said and answered is not here but in the
  // chat beside the shared screen (codexr/agent-chat, #1202); a screen reader, which
  // cannot read that panel, gets it from a hidden log. In an immersive session the
  // DOM overlay is invisible, so the notices are mirrored onto a small panel
  // hanging under the camera.
  // Motion: only the listening ring pulses, and not at all with
  // prefers-reduced-motion (it is drawn as a steady ring instead).

  var HUD_ID = 'codexr-voice-hud';
  var STYLE_ID = 'codexr-voice-style';
  var TOAST_MS = 4200;
  var LOG_ENTRIES = 20;
  var ACCENT = '#2fb0ff';

  var HUD_CSS = [
    '#' + HUD_ID + '{position:fixed;left:16px;bottom:16px;z-index:9998;display:flex;flex-direction:column;align-items:flex-start;gap:8px;',
    'font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#e2e8f0;pointer-events:none;max-width:min(560px,calc(100vw - 32px))}',
    // The typed box is the body's child, not the HUD's: it sizes by its border
    // box too, or its padding and border pushed it past a narrow scene's edge
    // (the IDE's pane, a side panel).
    '#' + HUD_ID + ' *,.cxv-box,.cxv-box *{box-sizing:border-box}',
    '.cxv-row{display:flex;align-items:center;gap:10px;pointer-events:none}',
    '.cxv-panel{background:rgba(11,18,32,.86);border:1px solid rgba(148,163,184,.28);border-radius:14px;box-shadow:0 8px 28px rgba(2,6,23,.45);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}',
    '.cxv-mic{pointer-events:auto;position:relative;width:52px;height:52px;border-radius:50%;border:1px solid rgba(148,163,184,.4);background:rgba(11,18,32,.88);color:#e2e8f0;display:grid;place-items:center;cursor:pointer;padding:0;transition:background .15s,border-color .15s}',
    '.cxv-mic:hover{border-color:' + ACCENT + '}',
    '.cxv-mic:focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:3px}',
    // The press belongs to the button: its icon is drawn again whenever its state changes.
    '.cxv-mic>*{pointer-events:none}',
    '.cxv-mic svg{width:24px;height:24px}',
    '.cxv-mic[data-state="muted"]{color:#94a3b8}',
    '.cxv-mic[data-state="open"]{border-color:' + ACCENT + ';color:' + ACCENT + '}',
    '.cxv-mic[data-state="listening"]{background:' + SIGN_COLOR + ';border-color:' + SIGN_COLOR + ';color:#04121f}',
    '.cxv-mic[data-state="unsupported"]{color:#94a3b8;border-style:dashed}',
    '.cxv-ring{position:absolute;inset:-6px;border-radius:50%;border:2px solid ' + SIGN_COLOR + ';opacity:0;pointer-events:none}',
    '.cxv-mic[data-state="listening"] .cxv-ring{animation:cxv-pulse 1.4s ease-out infinite}',
    '.cxv-mic[data-state="listening"] .cxv-ring.cxv-ring2{animation-delay:.7s}',
    '@keyframes cxv-pulse{0%{transform:scale(.92);opacity:.85}100%{transform:scale(1.55);opacity:0}}',
    '@media (prefers-reduced-motion:reduce){.cxv-mic[data-state="listening"] .cxv-ring{animation:none;opacity:.9;transform:none}.cxv-mic[data-state="listening"] .cxv-ring2{display:none}}',
    // #934: the same when the host asks for reduced motion (the common runtime marks <html>).
    'html[data-codexr-reduce-motion] .cxv-mic[data-state="listening"] .cxv-ring{animation:none;opacity:.9;transform:none}html[data-codexr-reduce-motion] .cxv-mic[data-state="listening"] .cxv-ring2{display:none}',
    '.cxv-caption{padding:9px 14px;font-size:15px;line-height:1.35;max-width:440px;display:none}',
    '.cxv-caption[data-kind]{display:block}',
    '.cxv-caption[data-kind="hint"]{color:#cbd5e1;font-size:13px}',
    '.cxv-caption[data-kind="progress"]{color:#cbd5e1;font-style:italic}',
    '.cxv-caption .cxv-label{display:block;font-size:10px;font-style:normal;letter-spacing:.12em;text-transform:uppercase;color:' + ACCENT + ';margin-bottom:3px}',
    '.cxv-toast{display:none;align-items:flex-start;gap:9px;padding:10px 14px;font-size:14px;line-height:1.35;max-width:460px}',
    '.cxv-toast[data-shown="true"]{display:flex}',
    '.cxv-toast .cxv-icon{flex:none;width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:700;margin-top:1px}',
    '.cxv-toast[data-ok="true"] .cxv-icon{background:rgba(52,211,153,.18);color:#6ee7b7;border:1px solid rgba(110,231,183,.5)}',
    '.cxv-toast[data-ok="false"] .cxv-icon{background:rgba(251,191,36,.16);color:#fcd34d;border:1px solid rgba(252,211,77,.5)}',
    '.cxv-toast .cxv-heard{display:block;color:#94a3b8;font-size:12px;margin-top:2px}',
    '.cxv-consent{pointer-events:auto;display:none;padding:14px 16px;font-size:13px;line-height:1.45;max-width:420px}',
    '.cxv-consent[data-shown="true"]{display:block}',
    '.cxv-consent strong{display:block;font-size:14px;color:#f8fafc;margin-bottom:4px}',
    '.cxv-actions{display:flex;gap:8px;margin-top:10px}',
    '.cxv-btn{font:600 13px/1 inherit;border-radius:8px;padding:9px 12px;cursor:pointer;border:1px solid rgba(148,163,184,.35);background:transparent;color:#e2e8f0;min-height:36px}',
    '.cxv-btn.cxv-primary{background:' + ACCENT + ';border-color:' + ACCENT + ';color:#04121f}',
    '.cxv-btn:focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:2px}',
    // Centred between the bottom corners (the microphone row on the left, about
    // 120 px, and the enter-VR button on the right). Too narrow for that, it sits above the microphone row instead (#924).
    '.cxv-box{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:9999;width:min(560px,calc(100vw - 300px));padding:10px 12px;display:none;pointer-events:auto;font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#e2e8f0}',
    '@media (max-width:600px){.cxv-box{bottom:84px;width:calc(100vw - 58px)}}',
    '.cxv-box[data-shown="true"]{display:block}',
    '.cxv-box form{display:flex;align-items:center;gap:10px;margin:0}',
    '.cxv-box .cxv-slash{font:700 15px/1 ui-monospace,monospace;color:' + ACCENT + '}',
    '.cxv-box input{flex:1;min-width:0;background:transparent;border:0;outline:0;color:#f8fafc;font:16px/1.4 inherit;padding:6px 0}',
    '.cxv-box input::placeholder{color:#64748b}',
    '.cxv-box .cxv-note{font-size:12px;color:#94a3b8;margin-top:4px}',
    '.cxv-row[data-shown="false"]{display:none}',
    // promptSign.js: the light at the edge of the page while the AI listens.
    '.cxv-edge{position:fixed;inset:0;z-index:9990;pointer-events:none;opacity:0;box-shadow:inset 0 0 0 3px ' + SIGN_COLOR + ',inset 0 0 26px 2px rgba(34,197,94,.55),inset 0 0 90px 6px rgba(34,197,94,.22)}',
    '.cxv-log{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}'
  ].join('\n');

  var MIC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/></svg>';
  var MIC_OFF_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/><path d="M4 4l16 16"/></svg>';


  var HUD_TEXT = {
    en: {
      micMuted: 'Unmute the microphone (M)',
      micOpen: 'Mute the microphone (M)',
      micHold: 'Hold V to talk only to {agent} (/ to type)',
      micCall: 'Say "Code XR" to talk to {agent}',
      promptOn: '{agent} is listening: stop talking to send it, Esc cancels',
      vrPromptOn: '{agent} is listening: stop talking to send it',
      vrMuted: 'Microphone muted',
      vrOpen: 'Microphone on: the room hears you',
      roomBlocked: 'Somebody is talking: click anywhere to hear them',
      sameRoom: '{name} is in the same room as you: to avoid an echo, your devices do not play each other.',
      micUnsupported: 'Voice is not available in this browser: press / to type to {agent}',
      boxPlaceholder: 'Write to {agent}',
      boxNote: 'Enter sends it to {agent}, Esc closes.',
      boxNoteUnsupported: 'Voice is not available in this browser: what you type here goes to {agent}.',
      agentChoose: 'Choose a chat ({count})',
      agentChooseHint: 'Choose the chat to talk to under the shared screen',
      sent: 'Sent to {agent}',
      answer: 'Answer from {agent}',
      working: '{agent} is working',
      answerMore: 'The whole answer is in the chat.',
      answerCodeOnly: 'The answer is code or commands: see it in the chat.',
      hearBlocked: 'The AI agent is talking: click anywhere to hear it',
      noVoice: 'The answer is only shown: Code-XR\'s voice is not downloaded. Press "Get voice" under the shared screen to download it.',
      noSynth: 'The answer is only shown: this browser cannot play sound.',
      speakFailed: 'Code-XR\'s voice could not read the answer ({code}).',
      speakFailedDetail: 'Code-XR\'s voice could not read the answer: {detail}',
      speakUnavailable: 'The answer is only shown: this Code-XR install has no voice engine. Update Code-XR (make update), restart Claude Code or the editor, and reload this page.',
      speakNoConnection: 'The answer is only shown: the page lost its connection to Code-XR. Reload the page.',
      speakTimeout: 'The answer is only shown: Code-XR\'s voice took too long. The next answer will try again.',
      ttsConsentTitle: 'Download Code-XR\'s voice?',
      ttsConsentBody: 'Answers from {agent} are read aloud with Code-XR\'s own voice, the same in every browser: {label}, about {mb} MB, downloaded once from {source} (licence {licence}) and kept on this computer. It speaks on this computer: the text never leaves it. Without it, answers are only shown.',
      ttsConsentYes: 'Download', ttsConsentNo: 'Not now',
      ttsDownloading: 'Downloading Code-XR\'s voice',
      ttsReady: 'Code-XR\'s voice is ready: answers will be read aloud.',
      ttsFailed: 'Code-XR\'s voice could not be downloaded',
      downloading: 'Downloading the speech model',
      speechConsentTitle: 'Download the speech model?',
      speechConsentBody: 'Code-XR turns what you say into text on this computer, the same in every browser, and shows it while you speak: {label}, about {mb} MB, downloaded once from {source} (licence {licence}) and kept on this computer. It only transcribes: what you say then goes to your open chat. Your audio never leaves this computer and is never stored.',
      speechConsentYes: 'Download', speechConsentNo: 'Not now',
      localReady: 'The speech model is ready: hold V and speak, or open the microphone and say "Code XR".',
      localDeclined: 'Voice needs the speech model. Press / to type instead.',
      vrModel: 'Download the speech model outside the headset first',
      vrUnsupported: 'Voice is not available in this browser'
    },
    es: {
      micMuted: 'Activar el micrófono (M)',
      micOpen: 'Silenciar el micrófono (M)',
      micHold: 'Mantén V para hablar solo con {agent} (/ para escribir)',
      micCall: 'Di "Code XR" para hablar con {agent}',
      promptOn: '{agent} te escucha: calla para enviarlo, Esc lo cancela',
      vrPromptOn: '{agent} te escucha: calla para enviarlo',
      vrMuted: 'Micrófono silenciado',
      vrOpen: 'Micrófono activado: la sala te oye',
      roomBlocked: 'Alguien está hablando: haz clic en cualquier sitio para oírlo',
      sameRoom: '{name} está en la misma habitación que tú: para que no haya eco, vuestros dispositivos no se oyen entre sí.',
      micUnsupported: 'La voz no está disponible en este navegador: pulsa / para escribir a {agent}',
      boxPlaceholder: 'Escribe a {agent}',
      boxNote: 'Intro lo envía a {agent}, Esc cierra.',
      boxNoteUnsupported: 'La voz no está disponible en este navegador: lo que escribas aquí va a {agent}.',
      agentChoose: 'Elige un chat ({count})',
      agentChooseHint: 'Elige con qué chat hablar debajo de la pantalla compartida',
      sent: 'Enviado a {agent}',
      answer: 'Respuesta de {agent}',
      working: '{agent} está trabajando',
      answerMore: 'La respuesta completa está en el chat.',
      answerCodeOnly: 'La respuesta es código u órdenes: mírala en el chat.',
      hearBlocked: 'El agente de IA está hablando: haz clic en cualquier sitio para oírlo',
      noVoice: 'La respuesta solo se muestra: la voz de Code-XR no está descargada. Pulsa "Get voice" debajo de la pantalla compartida para descargarla.',
      noSynth: 'La respuesta solo se muestra: este navegador no puede reproducir sonido.',
      speakFailed: 'La voz de Code-XR no ha podido leer la respuesta ({code}).',
      speakFailedDetail: 'La voz de Code-XR no ha podido leer la respuesta: {detail}',
      speakUnavailable: 'La respuesta solo se muestra: esta instalación de Code-XR no tiene el motor de voz. Actualiza Code-XR (make update), reinicia Claude Code o el editor y recarga esta página.',
      speakNoConnection: 'La respuesta solo se muestra: la página ha perdido la conexión con Code-XR. Recarga la página.',
      speakTimeout: 'La respuesta solo se muestra: la voz de Code-XR ha tardado demasiado. La próxima respuesta lo intentará de nuevo.',
      ttsConsentTitle: '¿Descargar la voz de Code-XR?',
      ttsConsentBody: 'Las respuestas de {agent} se leen en voz alta con la voz propia de Code-XR, la misma en todos los navegadores: {label}, unos {mb} MB, descargados una sola vez desde {source} (licencia {licence}) y guardados en este ordenador. Habla en este ordenador: el texto nunca sale de él. Sin ella, las respuestas solo se muestran.',
      ttsConsentYes: 'Descargar', ttsConsentNo: 'Ahora no',
      ttsDownloading: 'Descargando la voz de Code-XR',
      ttsReady: 'La voz de Code-XR está lista: las respuestas se leerán en voz alta.',
      ttsFailed: 'No se ha podido descargar la voz de Code-XR',
      downloading: 'Descargando el modelo de voz',
      speechConsentTitle: '¿Descargar el modelo de voz?',
      speechConsentBody: 'Code-XR convierte lo que dices en texto en este ordenador, igual en todos los navegadores, y lo muestra mientras hablas: {label}, unos {mb} MB, descargados una sola vez desde {source} (licencia {licence}) y guardados en este ordenador. Solo transcribe: lo que digas va después a tu chat abierto. Tu audio nunca sale de este ordenador ni se guarda.',
      speechConsentYes: 'Descargar', speechConsentNo: 'Ahora no',
      localReady: 'El modelo de voz está listo: mantén V y habla, o activa el micrófono y di "Code XR".',
      localDeclined: 'La voz necesita el modelo de voz. Pulsa / para escribir.',
      vrModel: 'Descarga primero el modelo de voz fuera del casco',
      vrUnsupported: 'La voz no está disponible en este navegador'
    }
  };

  function hudText(lang, key, fill) {
    var text = (HUD_TEXT[lang] || HUD_TEXT.en)[key] || HUD_TEXT.en[key] || '';
    Object.keys(fill || {}).forEach(function (name) { text = text.split('{' + name + '}').join(String(fill[name])); });
    return text;
  }

  function el(doc, tag, className, attributes) {
    var node = doc.createElement(tag);
    if (className) { node.className = className; }
    Object.keys(attributes || {}).forEach(function (key) { node.setAttribute(key, attributes[key]); });
    return node;
  }

  // ---- The in-headset caption (pure) ---------------------------------------
  // The panel's a-text: width 0.8 m at wrap-count 40, in the Code-XR MSDF font
  // (CodeXRTextFont). three-bmfont-text drops any character the atlas lacks
  // without a trace, so everything goes through CodeXRTextFont.displayText and
  // a mark is a glyph the atlas has (no check mark).
  var VR_CAPTION_WRAP = 40;
  var VR_CAPTION_PART_LINES = 2;
  // A notice (the consent prompt) is what the user must read: it is always kept, with room for more lines.
  var VR_NOTICE_LINES = 4;
  // Line pitch of that a-text: 0.8 m / ((0.5 + 40) * the font's digit advance, 24 px) * line height 44 px.
  var VR_CAPTION_LINE_M = 0.8 / (40.5 * 24) * 44;
  var VR_CAPTION_PAD_M = 0.06;
  var VR_CAPTION_MIN_HEIGHT = 0.2;

  /** Lines `text` takes when word-wrapped at `wrap` characters (an estimate of three-bmfont-text's wrap). */
  function vrWrappedLines(text, wrap) {
    var count = 0;
    String(text).split('\n').forEach(function (paragraph) {
      var line = 0;
      var lines = 1;
      paragraph.split(' ').forEach(function (word) {
        var length = word.length;
        if (line && line + 1 + length > wrap) { lines += 1; line = 0; }
        while (length > wrap) { lines += 1; length -= wrap; }
        line += (line ? 1 : 0) + length;
      });
      count += lines;
    });
    return count;
  }

  /** `text` cut to at most `lines` wrapped lines, ending in an ellipsis when cut. */
  function clampVrLine(text, wrap, lines) {
    var value = String(text);
    if (vrWrappedLines(value, wrap) <= lines) { return value; }
    while (value.length > 1 && vrWrappedLines(value + '\u2026', wrap) > lines) { value = value.slice(0, -1); }
    return value.replace(/\s+$/, '') + '\u2026';
  }

  /**
   * The text and plane height of the in-headset caption (pure, #707). `state`:
   * { override, label, text, toast: { ok, message, heard } | null };
   * `font`: window.CodeXRTextFont (or null outside a scene). The label stays
   * ("Downloading: ..."), the toast's parts get separators, at most two parts are
   * shown, each cut to two wrapped lines, and the plane grows with them. A notice
   * (`override`) is always one of the two, last, cut to four lines (#707 N10).
   */
  function buildVrCaption(state, font) {
    var parts = [];
    if (state.label || state.text) {
      var label = state.label ? String(state.label) + (state.text ? ': ' : '') : '';
      parts.push(label + String(state.text || ''));
    }
    var toast = state.toast;
    if (toast && toast.message) {
      parts.push((toast.ok ? '' : '! ') + String(toast.message) + (toast.heard ? ' \u2014 \u201C' + String(toast.heard) + '\u201D' : ''));
    }
    var display = function (part) { return font && typeof font.displayText === 'function' ? font.displayText(part) : part; };
    var shown = parts.filter(Boolean).slice(state.override ? -1 : -2).map(function (part) {
      return clampVrLine(display(part), VR_CAPTION_WRAP, VR_CAPTION_PART_LINES);
    });
    if (state.override) { shown.push(clampVrLine(display(String(state.override)), VR_CAPTION_WRAP, VR_NOTICE_LINES)); }
    var value = shown.join('\n');
    var lines = value ? vrWrappedLines(value, VR_CAPTION_WRAP) : 0;
    return {
      value: value,
      lines: lines,
      height: Math.max(VR_CAPTION_MIN_HEIGHT, Math.round((lines * VR_CAPTION_LINE_M + VR_CAPTION_PAD_M) * 1000) / 1000)
    };
  }

  /**
   * callbacks: onMic() (a click), onHold(down) (kept pressed, and released),
   * onSubmit(text), onConsent(accepted), onBoxClosed().
   */
  function createVoiceHud(scope, callbacks) {
    var doc = scope.document;
    var lang = 'en';
    var supported = true;
    var listening = false;
    // #367: 'muted' or 'open', and whether somebody else is here to talk to.
    var microphone = 'muted';
    var company = false;
    var canCall = false;
    var toastTimer = null;
    var holdTimer = null;
    var pressedAt = 0;
    var holding = false;
    var held = false;
    var vrPanel = null;
    var captionState = { label: '', text: '' };
    var toastState = null;
    var agent = null;
    var agentCount = 0;

    if (!doc.getElementById(STYLE_ID)) {
      var style = el(doc, 'style', '', { id: STYLE_ID });
      style.textContent = HUD_CSS;
      (doc.head || doc.documentElement).appendChild(style);
    }

    var hud = el(doc, 'div', '', { id: HUD_ID, 'data-codexr-voice': 'hud' });
    var toast = el(doc, 'div', 'cxv-toast cxv-panel', { role: 'status', 'aria-live': 'polite', 'data-codexr-voice': 'toast' });
    var consent = el(doc, 'div', 'cxv-consent cxv-panel', { 'data-codexr-voice': 'consent' });
    var caption = el(doc, 'div', 'cxv-caption cxv-panel', { 'data-codexr-voice': 'caption' });
    var row = el(doc, 'div', 'cxv-row');
    var mic = el(doc, 'button', 'cxv-mic', { type: 'button', 'data-codexr-voice': 'mic', 'data-state': 'muted' });
    var log = el(doc, 'div', 'cxv-log', { role: 'log', 'data-codexr-voice': 'log' });
    row.appendChild(mic);
    hud.appendChild(log);
    hud.appendChild(toast);
    hud.appendChild(consent);
    hud.appendChild(caption);
    hud.appendChild(row);

    var box = el(doc, 'div', 'cxv-box cxv-panel', { 'data-codexr-voice': 'command-box' });
    var form = el(doc, 'form', '');
    var slash = el(doc, 'span', 'cxv-slash', { 'aria-hidden': 'true' });
    slash.textContent = '/';
    var input = el(doc, 'input', '', { type: 'text', autocomplete: 'off', spellcheck: 'true', 'aria-label': 'Message to your AI chat' });
    var note = el(doc, 'div', 'cxv-note');
    form.appendChild(slash);
    form.appendChild(input);
    box.appendChild(form);
    box.appendChild(note);

    doc.body.appendChild(hud);
    doc.body.appendChild(box);

    // Keystrokes typed into the box must not walk the rig (WASD) or trigger shortcuts.
    // Releases do go through: a movement key held while "/" opened the box is
    // released in here, and a swallowed keyup left the scene walking (or, E,
    // rising) on its own until the key was pressed again.
    ['keydown', 'keypress'].forEach(function (type) {
      input.addEventListener(type, function (event) {
        event.stopPropagation();
        if (type === 'keydown' && event.key === 'Escape') { event.preventDefault(); api.closeCommandBox(); }
      });
    });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var text = input.value.trim();
      if (!text) { return; }
      input.value = '';
      callbacks.onSubmit?.(text);
    });
    mic.addEventListener('pointerdown', function (event) {
      if (event.button !== undefined && event.button !== 0) { return; }
      held = false;
      pressedAt = event.timeStamp;
      holdTimer = scope.setTimeout(hold, HOLD_TO_TALK_MS);
    });
    function hold() { holdTimer = null; held = holding = true; callbacks.onHold?.(true); }
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (type) {
      mic.addEventListener(type, function (event) {
        if (holdTimer) {
          scope.clearTimeout(holdTimer);
          holdTimer = null;
          // A busy page can be late to count the time: a long press never opens the microphone to the room by mistake.
          if (event.timeStamp - pressedAt >= HOLD_TO_TALK_MS) { hold(); }
        }
        if (holding) { holding = false; callbacks.onHold?.(false); }
        if (type !== 'pointerup') { held = false; }
      });
    });
    // The click that ends a hold is not one.
    mic.addEventListener('click', function () { if (held) { held = false; return; } callbacks.onMic?.(); });

    function agentName() { return agent ? agent.label : 'Claude Code'; }

    function renderMic() {
      var fill = { agent: agentName(), count: agentCount };
      // #1159: no open chat and nobody else in the room, no microphone.
      var choosing = !agent && agentCount > 0;
      row.setAttribute('data-shown', agent || choosing || company ? 'true' : 'false');
      mic.innerHTML = (supported && (listening || microphone === 'open') ? MIC_ICON : MIC_OFF_ICON) + '<span class="cxv-ring"></span><span class="cxv-ring cxv-ring2"></span>';
      mic.setAttribute('data-state', !supported ? 'unsupported' : listening ? 'listening' : microphone);
      var label = hudText(lang, !supported ? (agent ? 'micUnsupported' : 'vrUnsupported') : microphone === 'open' ? 'micOpen' : 'micMuted', fill);
      if (supported && agent) { label += '. ' + (microphone === 'open' && canCall ? hudText(lang, 'micCall', fill) + '. ' : '') + hudText(lang, 'micHold', fill); }
      mic.setAttribute('aria-label', label);
      mic.setAttribute('title', label);
      input.setAttribute('placeholder', hudText(lang, 'boxPlaceholder', fill));
      note.textContent = hudText(lang, supported ? 'boxNote' : 'boxNoteUnsupported', fill);
    }

    function setCaptionContent(label, text, kind) {
      caption.innerHTML = '';
      captionState = { label: kind ? label || '' : '', text: kind ? text || '' : '' };
      if (!kind) { caption.removeAttribute('data-kind'); updateVr(); return; }
      if (label) {
        var tag = el(doc, 'span', 'cxv-label');
        tag.textContent = label;
        caption.appendChild(tag);
      }
      caption.appendChild(doc.createTextNode(text));
      caption.setAttribute('data-kind', kind);
      updateVr();
    }

    // ---- In-headset mirror ----------------------------------------------------
    function ensureVrPanel() {
      if (vrPanel) { return vrPanel; }
      var head = doc.getElementById('head') || doc.querySelector('[camera]');
      if (!head) { return null; }
      var panel = el(doc, 'a-entity', '', { position: '0 -0.34 -1.15', visible: 'false', 'data-codexr-voice': 'vr-caption' });
      var plane = el(doc, 'a-plane', '', { width: '0.86', height: '0.2', material: 'color: #0b1220; opacity: 0.86; shader: flat; transparent: true' });
      var text = el(doc, 'a-text', '', { value: '', align: 'center', width: '0.8', color: '#e2e8f0', 'wrap-count': '40', position: '0 0 0.002', baseline: 'center' });
      panel.appendChild(plane);
      panel.appendChild(text);
      head.appendChild(panel);
      vrPanel = { panel: panel, plane: plane, text: text, immersive: false, override: '' };
      return vrPanel;
    }

    function updateVr() {
      if (!vrPanel || !vrPanel.immersive) { return; }
      var built = buildVrCaption({
        override: vrPanel.override,
        label: captionState.label,
        text: captionState.text,
        toast: toast.getAttribute('data-shown') === 'true' ? toastState : null
      }, scope.CodeXRTextFont || null);
      vrPanel.text.setAttribute('value', built.value);
      vrPanel.plane.setAttribute('height', String(built.height));
      vrPanel.panel.setAttribute('visible', built.value ? 'true' : 'false');
    }

    // The consent card: `kind` 'speech' is the speech model's download (#687), 'tts' Code-XR's voice (#1164).
    var pendingCardAnswer = null;
    function showCard(kind, prefix, answer, bodyText) {
      if (pendingCardAnswer) { var previous = pendingCardAnswer; pendingCardAnswer = null; previous(false); }
      consent.innerHTML = '';
      var dataPrefix = kind ? kind + '-' : '';
      var title = el(doc, 'strong', '');
      title.textContent = hudText(lang, prefix + 'Title');
      var text = el(doc, 'span', '');
      text.textContent = bodyText || hudText(lang, prefix + 'Body');
      var actions = el(doc, 'div', 'cxv-actions');
      function reply(accepted) {
        if (pendingCardAnswer !== answer) { return; }
        pendingCardAnswer = null;
        consent.setAttribute('data-shown', 'false');
        answer(accepted);
      }
      var first = el(doc, 'button', 'cxv-btn cxv-primary', { type: 'button', 'data-codexr-voice': dataPrefix + 'consent-yes' });
      first.textContent = hudText(lang, prefix + 'Yes');
      first.addEventListener('click', function () { reply(true); });
      actions.appendChild(first);
      var no = el(doc, 'button', 'cxv-btn', { type: 'button', 'data-codexr-voice': dataPrefix + 'consent-no' });
      no.textContent = hudText(lang, prefix + 'No');
      no.addEventListener('click', function () { reply(false); });
      actions.appendChild(no);
      consent.appendChild(title);
      consent.appendChild(text);
      consent.appendChild(actions);
      consent.setAttribute('data-kind', kind || 'voice');
      consent.setAttribute('data-shown', 'true');
      pendingCardAnswer = answer;
      first?.focus?.();
    }

    var api = {
      element: hud,
      setLang: function (next) { lang = next === 'es' ? 'es' : 'en'; renderMic(); },
      setSupported: function (value) { supported = !!value; renderMic(); },
      /** #1159: the chat the words go to (null: none open, the HUD hides) and how many are open. */
      setAgent: function (next, count) {
        agent = next && next.label ? next : null;
        // #1164: chats there but none chosen: the microphone asks the person to pick one (under the shared screen).
        agentCount = agent ? Math.max(1, Number(count) || 1) : Math.max(0, Number(count) || 0);
        if (!agent) { api.closeCommandBox(); }
        renderMic();
      },
      hasAgent: function () { return !!agent; },
      /** #367: the microphone 'muted' or 'open', whether somebody else is in the room, and whether "Code XR" would be heard. */
      setMicrophone: function (next, others, call) {
        if (microphone === next && company === others && canCall === call) { return; }
        microphone = next;
        company = others;
        canCall = call;
        renderMic();
      },
      setListening: function (value) {
        listening = !!value;
        renderMic();
        // The words show in the chat: what was here before (a hint) is over.
        if (listening) { api.clearCaption(); }
      },
      setHint: function (text) { setCaptionContent('', text, text ? 'hint' : null); },
      /** The conversation for a screen reader (#1202): `kind` 'sent', 'answer' or 'working'; `more` when something was left out. */
      announce: function (kind, text, from, more) {
        var entry = el(doc, 'p', '');
        entry.textContent = hudText(lang, kind, { agent: from || agentName() }) + ': ' + (text || hudText(lang, 'answerCodeOnly')) + (text && more ? ' ' + hudText(lang, 'answerMore') : '');
        log.appendChild(entry);
        while (log.childNodes.length > LOG_ENTRIES) { log.removeChild(log.firstChild); }
      },
      clearCaption: function () { setCaptionContent('', '', null); },
      showResult: function (result, heard) {
        if (!result) { return; }
        toast.innerHTML = '';
        var icon = el(doc, 'span', 'cxv-icon', { 'aria-hidden': 'true' });
        icon.textContent = result.ok ? '\u2713' : '!';
        var body = el(doc, 'span', '');
        body.appendChild(doc.createTextNode(result.message));
        if (heard) {
          var small = el(doc, 'span', 'cxv-heard');
          small.textContent = '\u201C' + heard + '\u201D';
          body.appendChild(small);
        }
        toast.appendChild(icon);
        toast.appendChild(body);
        toastState = { ok: !!result.ok, message: String(result.message || ''), heard: heard ? String(heard) : '' };
        toast.setAttribute('data-ok', result.ok ? 'true' : 'false');
        toast.setAttribute('data-intent', result.intent || '');
        toast.setAttribute('data-shown', 'true');
        if (toastTimer) { scope.clearTimeout(toastTimer); }
        toastTimer = scope.setTimeout(function () {
          toast.setAttribute('data-shown', 'false');
          // A download goes on: its progress stays.
          if (caption.getAttribute('data-kind') !== 'progress') { api.clearCaption(); }
          updateVr();
        // #1164: advice on what to change needs time to read: longer notices stay longer (about 15 characters a second).
        }, Math.max(TOAST_MS, Math.min(15000, toastState.message.length * 65)));
        updateVr();
      },
      /** #687, #1175: the one-time download of the speech model, with its size, source and licence; `answer(accepted)`. */
      showSpeechConsent: function (model, answer) {
        var body = hudText(lang, 'speechConsentBody')
          .replace('{label}', String(model?.label || 'Parakeet TDT 0.6B v3'))
          .replace('{mb}', String(model?.megabytes || '?'))
          .replace('{source}', String(model?.source || 'huggingface.co'))
          .replace('{licence}', String(model?.licence || 'CC-BY-4.0'));
        showCard('speech', 'speechConsent', answer, body);
      },
      /** #1164: offer Code-XR's own voice (its size, source and licence) before the microphone starts. */
      showVoiceConsent: function (model, answer) {
        var body = hudText(lang, 'ttsConsentBody', { agent: agentName() })
          .replace('{label}', String(model?.label || 'Supertonic 2'))
          .replace('{mb}', String(model?.megabytes || '?'))
          .replace('{source}', String(model?.source || 'huggingface.co'))
          .replace('{licence}', String(model?.licence || 'OpenRAIL-M'));
        showCard('tts', 'ttsConsent', answer, body);
      },
      /** #687: model download progress (`received`/`total` in bytes). */
      setDownload: function (status, labelKey) {
        var total = Number(status?.total) || 0;
        var received = Number(status?.received) || 0;
        var percent = total ? Math.min(99, Math.floor(received / total * 100)) : 0;
        var text = percent + ' % (' + Math.round(received / 1e6) + ' / ' + Math.round(total / 1e6) + ' MB)';
        setCaptionContent(hudText(lang, labelKey || 'downloading'), text, 'progress');
      },
      text: function (key, fill) { return hudText(lang, key, Object.assign({ agent: agentName(), count: agentCount }, fill || {})); },
      hideConsent: function () { consent.setAttribute('data-shown', 'false'); if (pendingCardAnswer) { var answer = pendingCardAnswer; pendingCardAnswer = null; answer(false); } },
      isConsentOpen: function () { return consent.getAttribute('data-shown') === 'true'; },
      consentKind: function () { return consent.getAttribute('data-shown') === 'true' ? consent.getAttribute('data-kind') || 'voice' : null; },
      openCommandBox: function () {
        if (!agent) { return false; }
        box.setAttribute('data-shown', 'true');
        input.focus();
      },
      closeCommandBox: function () {
        if (box.getAttribute('data-shown') !== 'true') { return; }
        box.setAttribute('data-shown', 'false');
        input.blur();
        callbacks.onBoxClosed?.();
      },
      isCommandBoxOpen: function () { return box.getAttribute('data-shown') === 'true'; },
      setImmersive: function (value) {
        var panel = ensureVrPanel();
        if (!panel) { return; }
        panel.immersive = !!value;
        if (!panel.immersive) { panel.override = ''; panel.panel.setAttribute('visible', 'false'); } else { updateVr(); }
      },
      /** A VR notice by its HUD_TEXT `key` ('' clears it); `text`, when given, is shown instead of that key's copy. */
      setVrNotice: function (key, text) {
        var panel = ensureVrPanel();
        if (!panel) { return; }
        panel.override = key ? (text || hudText(lang, key, { agent: agentName() })) : '';
        updateVr();
      }
    };
    renderMic();
    return api;
  }
