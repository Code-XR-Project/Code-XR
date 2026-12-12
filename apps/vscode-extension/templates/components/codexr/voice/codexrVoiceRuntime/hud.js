// == codexrVoiceRuntime.js | hud (assembled per manifest.json; see COMPONENTS.md) ==
  // The voice HUD: a microphone button (bottom left) with a listening ring, a
  // live caption of what is being heard, a toast with what was done, the
  // EN/ES language chip, the typed command box ("/") and the help card. In an
  // immersive session the DOM overlay is invisible, so the caption and the
  // toast are mirrored onto a small panel hanging under the camera.
  // Motion: only the listening ring pulses, and not at all with
  // prefers-reduced-motion (it is drawn as a steady ring instead).

  var HUD_ID = 'codexr-voice-hud';
  var STYLE_ID = 'codexr-voice-style';
  var TOAST_MS = 4200;
  var ACCENT = '#2fb0ff';

  var HUD_CSS = [
    '#' + HUD_ID + '{position:fixed;left:16px;bottom:16px;z-index:9998;display:flex;flex-direction:column;align-items:flex-start;gap:8px;',
    'font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#e2e8f0;pointer-events:none;max-width:min(560px,calc(100vw - 32px))}',
    // The command box and the help dialog are the body's children, not the
    // HUD's: they size by their border box too, or their padding and border
    // pushed them past a narrow scene's edge (the IDE's pane, a side panel).
    '#' + HUD_ID + ' *,.cxv-box,.cxv-box *,.cxv-help,.cxv-help *{box-sizing:border-box}',
    '.cxv-row{display:flex;align-items:center;gap:10px;pointer-events:none}',
    '.cxv-panel{background:rgba(11,18,32,.86);border:1px solid rgba(148,163,184,.28);border-radius:14px;box-shadow:0 8px 28px rgba(2,6,23,.45);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}',
    '.cxv-mic{pointer-events:auto;position:relative;width:52px;height:52px;border-radius:50%;border:1px solid rgba(148,163,184,.4);background:rgba(11,18,32,.88);color:#e2e8f0;display:grid;place-items:center;cursor:pointer;padding:0;transition:background .15s,border-color .15s}',
    '.cxv-mic:hover{border-color:' + ACCENT + '}',
    '.cxv-mic:focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:3px}',
    '.cxv-mic svg{width:24px;height:24px}',
    '.cxv-mic[data-state="listening"]{background:' + ACCENT + ';border-color:' + ACCENT + ';color:#04121f}',
    '.cxv-mic[data-state="unsupported"]{color:#94a3b8;border-style:dashed}',
    '.cxv-ring{position:absolute;inset:-6px;border-radius:50%;border:2px solid ' + ACCENT + ';opacity:0;pointer-events:none}',
    '.cxv-mic[data-state="listening"] .cxv-ring{animation:cxv-pulse 1.4s ease-out infinite}',
    '.cxv-mic[data-state="listening"] .cxv-ring.cxv-ring2{animation-delay:.7s}',
    '@keyframes cxv-pulse{0%{transform:scale(.92);opacity:.85}100%{transform:scale(1.55);opacity:0}}',
    '@media (prefers-reduced-motion:reduce){.cxv-mic[data-state="listening"] .cxv-ring{animation:none;opacity:.9;transform:none}.cxv-mic[data-state="listening"] .cxv-ring2{display:none}}',
    // #934: the same when the host asks for reduced motion (the common runtime marks <html>).
    'html[data-codexr-reduce-motion] .cxv-mic[data-state="listening"] .cxv-ring{animation:none;opacity:.9;transform:none}html[data-codexr-reduce-motion] .cxv-mic[data-state="listening"] .cxv-ring2{display:none}',
    '.cxv-lang{pointer-events:auto;font:600 11px/1 inherit;letter-spacing:.06em;color:#cbd5e1;background:rgba(11,18,32,.86);border:1px solid rgba(148,163,184,.3);border-radius:999px;padding:7px 9px;cursor:pointer}',
    '.cxv-lang:focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:2px}',
    '.cxv-caption{padding:9px 14px;font-size:15px;line-height:1.35;max-width:440px;display:none}',
    '.cxv-caption[data-kind]{display:block}',
    '.cxv-caption[data-kind="interim"]{font-style:italic;color:#cbd5e1}',
    '.cxv-caption[data-kind="final"]{color:#f8fafc}',
    '.cxv-caption[data-kind="hint"]{color:#cbd5e1;font-size:13px}',
    '.cxv-caption[data-kind="understood"]{color:#f8fafc}',
    '.cxv-caption[data-kind="thinking"]{color:#cbd5e1;font-style:italic}',
    '.cxv-help .cxv-free{margin:0 0 16px;padding:10px 12px;border:1px solid rgba(148,163,184,.25);border-radius:10px;font-size:13px;line-height:1.45;color:#cbd5e1}',
    '.cxv-help .cxv-free b{color:#f8fafc;font-weight:600}',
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
    // 120 px, and the enter-VR button on the right): never over the language
    // chip. Too narrow for that, it sits above the microphone row instead (#924).
    '.cxv-box{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:9999;width:min(560px,calc(100vw - 300px));padding:10px 12px;display:none;pointer-events:auto;font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#e2e8f0}',
    '@media (max-width:600px){.cxv-box{bottom:84px;width:calc(100vw - 58px)}}',
    '.cxv-box[data-shown="true"]{display:block}',
    '.cxv-box form{display:flex;align-items:center;gap:10px;margin:0}',
    '.cxv-box .cxv-slash{font:700 15px/1 ui-monospace,monospace;color:' + ACCENT + '}',
    '.cxv-box input{flex:1;min-width:0;background:transparent;border:0;outline:0;color:#f8fafc;font:16px/1.4 inherit;padding:6px 0}',
    '.cxv-box input::placeholder{color:#64748b}',
    '.cxv-box .cxv-note{font-size:12px;color:#94a3b8;margin-top:4px}',
    '.cxv-help{position:fixed;inset:0;z-index:10000;display:none;place-items:center;background:rgba(2,6,23,.55);pointer-events:auto;font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#e2e8f0}',
    '.cxv-help[data-shown="true"]{display:grid}',
    '.cxv-help .cxv-card{width:min(760px,calc(100vw - 32px));max-height:calc(100vh - 48px);overflow:auto;padding:22px 24px}',
    '.cxv-help h2{margin:0 0 4px;font-size:19px;font-weight:600;color:#f8fafc}',
    '.cxv-help .cxv-sub{margin:0 0 16px;font-size:13px;color:#94a3b8}',
    '.cxv-help .cxv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px 22px}',
    '.cxv-help h3{margin:0 0 6px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:' + ACCENT + '}',
    '.cxv-help ul{margin:0;padding:0;list-style:none}',
    '.cxv-help li{font-size:14px;line-height:1.3;padding:3px 0;color:#e2e8f0}',
    '.cxv-help li::before{content:"\\201C";color:#64748b}',
    '.cxv-help li::after{content:"\\201D";color:#64748b}',
    '.cxv-help .cxv-foot{margin-top:16px;display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:12px;color:#94a3b8;flex-wrap:wrap}',
    '.cxv-help kbd{font:600 11px/1 ui-monospace,monospace;border:1px solid rgba(148,163,184,.4);border-bottom-width:2px;border-radius:4px;padding:2px 5px;color:#e2e8f0}'
  ].join('\n');

  var MIC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/></svg>';
  var MIC_OFF_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/><path d="M4 4l16 16"/></svg>';

  var HUD_TEXT = {
    en: {
      micIdle: 'Voice commands: hold V or click to talk (/ to type)',
      micUnsupported: 'Voice is not available in this browser: press / to type a command',
      listening: 'Listening', heard: 'Heard', typed: 'Typed',
      boxPlaceholder: 'Type a command, e.g. show dependency graph',
      boxNote: 'Enter runs it, Esc closes. Say or type "help" for examples.',
      boxNoteUnsupported: 'Voice is not available in this browser, but every voice command works typed here.',
      consentTitle: 'Use voice commands?',
      consentBody: 'Your browser turns speech into text with its own speech service (in Chrome that service is online). Code-XR records nothing and sends nothing itself.',
      consentYes: 'Enable voice', consentNo: 'Not now',
      helpTitle: 'Voice commands', helpSub: 'Hold V (or click the microphone) and speak. In a headset, hold Y or B. Everything also works typed: press /.',
      freeTitle: 'Say it your way.', freeBody: 'You do not need these exact phrases: Code-XR also understands free sentences, in English or Spanish, and can do several things at once.',
      freeAi: 'When it still does not understand, it can ask the AI of your editor (Claude Code or the editor\u2019s language model), only if you allow it.',
      understood: 'Understood', thinking: 'Asking the AI',
      aiConsentTitle: 'Ask the AI to interpret this?',
      aiConsentBody: 'No built-in phrase matched. Code-XR can ask the AI connected to your editor (Claude Code, or the editor\u2019s language model), which is an online service. It sends only your sentence, the list of actions, the current analysis and the file names on show, never file contents. Turn it off any time: "turn off AI interpretation".',
      aiConsentYes: 'Use the AI', aiConsentNo: 'Not now',
      transcribing: 'Transcribing', downloading: 'Downloading the speech model',
      speechConsentTitle: 'Download the speech model?',
      speechConsentBody: 'This browser cannot turn speech into text here, so Code-XR can do it on this computer with {label}: about {mb} MB, downloaded once from {source} and kept on this computer. After that recognition works offline, and your audio never leaves this computer and is never stored.',
      speechConsentYes: 'Download', speechConsentNo: 'Not now',
      localReady: 'The speech model is ready: hold V (or click the microphone) and speak.',
      localSwitch: 'The browser speech service does not work here: Code-XR transcribes on this computer instead.',
      localDeclined: 'Voice needs the speech model. Press / to type the command instead.',
      vrModel: 'Download the speech model outside the headset first',
      helpClose: 'Close', helpLangHint: 'Spanish phrases work too: switch the chip to ES.',
      vrConsent: 'Voice uses the browser speech service. Press again to enable.',
      vrUnsupported: 'Voice is not available in this browser',
      vrHelp: 'Try saying:',
      vrAiConsent: 'Turn on AI interpretation outside the headset first'
    },
    es: {
      micIdle: 'Órdenes de voz: mantén V o haz clic para hablar (/ para escribir)',
      micUnsupported: 'La voz no está disponible en este navegador: pulsa / para escribir una orden',
      listening: 'Escuchando', heard: 'Oído', typed: 'Escrito',
      boxPlaceholder: 'Escribe una orden, p. ej. muestra el grafo de dependencias',
      boxNote: 'Intro la ejecuta, Esc cierra. Di o escribe "ayuda" para ver ejemplos.',
      boxNoteUnsupported: 'La voz no está disponible en este navegador, pero todas las órdenes funcionan escritas aquí.',
      consentTitle: '¿Usar órdenes de voz?',
      consentBody: 'Tu navegador convierte la voz en texto con su propio servicio (en Chrome, un servicio en línea). Code-XR no graba ni envía nada por su cuenta.',
      consentYes: 'Activar voz', consentNo: 'Ahora no',
      helpTitle: 'Órdenes de voz', helpSub: 'Mantén V (o haz clic en el micrófono) y habla. Con casco, mantén Y o B. Todo funciona también escrito: pulsa /.',
      freeTitle: 'Dilo a tu manera.', freeBody: 'No hace falta usar estas frases exactas: Code-XR también entiende frases libres, en español o en inglés, y puede hacer varias cosas a la vez.',
      freeAi: 'Si aun así no entiende, puede preguntar a la IA de tu editor (Claude Code o el modelo de lenguaje del editor), solo si tú lo permites.',
      understood: 'Entendido', thinking: 'Preguntando a la IA',
      aiConsentTitle: '¿Pedir a la IA que lo interprete?',
      aiConsentBody: 'Ninguna frase integrada encaja. Code-XR puede preguntar a la IA conectada a tu editor (Claude Code o el modelo de lenguaje del editor), que es un servicio en línea. Solo envía tu frase, la lista de acciones, el análisis actual y los nombres de los archivos que se ven, nunca su contenido. Desactívala cuando quieras: "desactiva la IA".',
      aiConsentYes: 'Usar la IA', aiConsentNo: 'Ahora no',
      transcribing: 'Transcribiendo', downloading: 'Descargando el modelo de voz',
      speechConsentTitle: '¿Descargar el modelo de voz?',
      speechConsentBody: 'Este navegador no puede convertir la voz en texto aquí, así que Code-XR puede hacerlo en este ordenador con {label}: unos {mb} MB, descargados una sola vez desde {source} y guardados en este ordenador. Después el reconocimiento funciona sin conexión, y tu audio nunca sale de este ordenador ni se guarda.',
      speechConsentYes: 'Descargar', speechConsentNo: 'Ahora no',
      localReady: 'El modelo de voz está listo: mantén V (o haz clic en el micrófono) y habla.',
      localSwitch: 'El servicio de voz del navegador no funciona aquí: Code-XR transcribe en este ordenador.',
      localDeclined: 'La voz necesita el modelo de voz. Pulsa / para escribir la orden.',
      vrModel: 'Descarga primero el modelo de voz fuera del casco',
      helpClose: 'Cerrar', helpLangHint: 'Las frases en inglés también funcionan: cambia el chip a EN.',
      vrConsent: 'La voz usa el servicio de voz del navegador. Pulsa otra vez para activarla.',
      vrUnsupported: 'La voz no está disponible en este navegador',
      vrHelp: 'Prueba a decir:',
      vrAiConsent: 'Activa la interpretación con IA primero fuera del casco'
    }
  };

  var FREE_EXAMPLES = {
    en: ['I want to see which files are the most complex', 'show me how the dependencies evolved', 'take me to the parser and turn on the heat map'],
    es: ['quiero ver qué ficheros son más complejos', 'enséñame cómo han ido cambiando las dependencias', 'llévame al parser y pon el mapa de calor']
  };

  function hudText(lang, key) { return (HUD_TEXT[lang] || HUD_TEXT.en)[key] || HUD_TEXT.en[key]; }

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
  // the marks are glyphs the atlas has (U+2022 bullet, no check mark).
  var VR_CAPTION_WRAP = 40;
  var VR_CAPTION_PART_LINES = 2;
  // A notice (the consent prompt, the help examples) is what the user must read: it is always kept, with room for more lines.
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
   * { override, listening, label, text, toast: { ok, message, heard } | null };
   * `font`: window.CodeXRTextFont (or null outside a scene). The label word stays
   * ("Listening: ..."), the toast's parts get separators, at most two parts are
   * shown, each cut to two wrapped lines, and the plane grows with them. A notice
   * (`override`) is always one of the two, last, cut to four lines (#707 N10).
   */
  function buildVrCaption(state, font) {
    var parts = [];
    if (state.label || state.text) {
      var label = state.label ? String(state.label) + (state.text ? ': ' : '') : '';
      parts.push((state.listening ? '\u2022 ' : '') + label + String(state.text || ''));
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
   * The help for the headset (pure, #707 N10): the DOM help card is invisible
   * there, so a few example phrases, one per section of `sections`
   * (grammar.HELP_SECTIONS) but the help one, in `lang`, as many as fit a VR
   * notice once passed through `font.displayText`. Whole phrases only.
   */
  function buildVrHelp(lang, sections, font) {
    var shown = lang === 'es' ? 'es' : 'en';
    var display = function (text) { return font && typeof font.displayText === 'function' ? font.displayText(text) : text; };
    var text = hudText(shown, 'vrHelp');
    var count = 0;
    (sections || []).forEach(function (section) {
      if (section.title.en === 'Help' || !section[shown] || !section[shown].length) { return; }
      var next = text + (count ? ' \u2022 ' : ' ') + '\u201C' + section[shown][0] + '\u201D';
      if (vrWrappedLines(display(next), VR_CAPTION_WRAP) > VR_NOTICE_LINES) { return; }
      text = next;
      count += 1;
    });
    return text;
  }

  /**
   * callbacks: onMicDown(), onMicUp(heldMs), onLangToggle(), onSubmit(text),
   * onConsent(accepted), onBoxClosed().
   */
  function createVoiceHud(scope, callbacks) {
    var doc = scope.document;
    var lang = 'en';
    var supported = true;
    var listening = false;
    var toastTimer = null;
    var micDownAt = 0;
    var vrPanel = null;
    var captionState = { label: '', text: '' };
    var toastState = null;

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
    var mic = el(doc, 'button', 'cxv-mic', { type: 'button', 'data-codexr-voice': 'mic', 'data-state': 'idle' });
    var langChip = el(doc, 'button', 'cxv-lang', { type: 'button', 'data-codexr-voice': 'lang' });
    row.appendChild(mic);
    row.appendChild(langChip);
    hud.appendChild(toast);
    hud.appendChild(consent);
    hud.appendChild(caption);
    hud.appendChild(row);

    var box = el(doc, 'div', 'cxv-box cxv-panel', { 'data-codexr-voice': 'command-box' });
    var form = el(doc, 'form', '');
    var slash = el(doc, 'span', 'cxv-slash', { 'aria-hidden': 'true' });
    slash.textContent = '/';
    var input = el(doc, 'input', '', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Voice command' });
    var note = el(doc, 'div', 'cxv-note');
    form.appendChild(slash);
    form.appendChild(input);
    box.appendChild(form);
    box.appendChild(note);

    var help = el(doc, 'div', 'cxv-help', { 'data-codexr-voice': 'help', role: 'dialog', 'aria-modal': 'true' });

    doc.body.appendChild(hud);
    doc.body.appendChild(box);
    doc.body.appendChild(help);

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
      micDownAt = Date.now();
      callbacks.onMicDown?.();
    });
    mic.addEventListener('pointerup', function () {
      if (!micDownAt) { return; }
      var held = Date.now() - micDownAt;
      micDownAt = 0;
      callbacks.onMicUp?.(held);
    });
    mic.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); callbacks.onMicDown?.(); }
    });
    langChip.addEventListener('click', function () { callbacks.onLangToggle?.(); });
    help.addEventListener('click', function (event) { if (event.target === help) { api.hideHelp(); } });

    function renderMic() {
      mic.innerHTML = (supported ? MIC_ICON : MIC_OFF_ICON) + '<span class="cxv-ring"></span><span class="cxv-ring cxv-ring2"></span>';
      mic.setAttribute('data-state', !supported ? 'unsupported' : listening ? 'listening' : 'idle');
      var label = supported ? hudText(lang, 'micIdle') : hudText(lang, 'micUnsupported');
      mic.setAttribute('aria-label', label);
      mic.setAttribute('title', label);
      mic.setAttribute('aria-pressed', listening ? 'true' : 'false');
      langChip.textContent = lang.toUpperCase();
      langChip.setAttribute('title', lang === 'es' ? 'Idioma de reconocimiento: español' : 'Recognition language: English');
      input.setAttribute('placeholder', hudText(lang, 'boxPlaceholder'));
      note.textContent = hudText(lang, supported ? 'boxNote' : 'boxNoteUnsupported');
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
        listening: listening,
        label: caption.getAttribute('data-kind') ? captionState.label : '',
        text: caption.getAttribute('data-kind') ? captionState.text : '',
        toast: toast.getAttribute('data-shown') === 'true' ? toastState : null
      }, scope.CodeXRTextFont || null);
      vrPanel.text.setAttribute('value', built.value);
      vrPanel.plane.setAttribute('height', String(built.height));
      vrPanel.panel.setAttribute('visible', built.value ? 'true' : 'false');
    }

    // The consent card: `kind` '' is the voice consent (#619), 'ai' the AI one (#682), 'speech' the model download (#687).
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
      var yes = el(doc, 'button', 'cxv-btn cxv-primary', { type: 'button', 'data-codexr-voice': dataPrefix + 'consent-yes' });
      yes.textContent = hudText(lang, prefix + 'Yes');
      var no = el(doc, 'button', 'cxv-btn', { type: 'button', 'data-codexr-voice': dataPrefix + 'consent-no' });
      no.textContent = hudText(lang, prefix + 'No');
      function reply(accepted) {
        if (pendingCardAnswer !== answer) { return; }
        pendingCardAnswer = null;
        consent.setAttribute('data-shown', 'false');
        answer(accepted);
      }
      yes.addEventListener('click', function () { reply(true); });
      no.addEventListener('click', function () { reply(false); });
      actions.appendChild(yes);
      actions.appendChild(no);
      consent.appendChild(title);
      consent.appendChild(text);
      consent.appendChild(actions);
      consent.setAttribute('data-kind', kind || 'voice');
      consent.setAttribute('data-shown', 'true');
      pendingCardAnswer = answer;
      yes.focus?.();
    }

    var api = {
      element: hud,
      setLang: function (next) { lang = next === 'es' ? 'es' : 'en'; renderMic(); },
      setSupported: function (value) { supported = !!value; renderMic(); },
      setListening: function (value) {
        listening = !!value;
        renderMic();
        if (listening) {
          setCaptionContent(hudText(lang, 'listening'), '\u2026', 'interim');
        } else if (caption.getAttribute('data-kind') === 'interim') {
          // Ended without a result: no stale "Listening..." left behind.
          setCaptionContent('', '', null);
        }
      },
      // #697: the words heard so far, and the command they already make when the interpreter understands them.
      setInterim: function (text, understood) {
        setCaptionContent(hudText(lang, 'listening'), text + '\u2026' + (understood ? ' \u2192 ' + understood : ''), 'interim');
      },
      setHeard: function (text, typed) { setCaptionContent(hudText(lang, typed ? 'typed' : 'heard'), '\u201C' + text + '\u201D', 'final'); },
      setHint: function (text) { setCaptionContent('', text, text ? 'hint' : null); },
      /** #682: what the interpreter understood, before and while it runs. */
      setUnderstood: function (text) { setCaptionContent(hudText(lang, 'understood'), text, 'understood'); },
      /** #682: the host's AI is working on it. */
      setThinking: function (text) { setCaptionContent(hudText(lang, 'thinking'), '\u201C' + text + '\u201D\u2026', 'thinking'); },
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
          api.clearCaption();
          updateVr();
        }, TOAST_MS);
        updateVr();
      },
      showConsent: function () { showCard('', 'consent', function (accepted) { callbacks.onConsent?.(accepted); }); },
      /** #682: the AI consent card, same place and pattern as the voice one; `answer(accepted)`. */
      showAiConsent: function (answer) { showCard('ai', 'aiConsent', answer); },
      /** #687: the one-time model download, with its size and source; `answer(accepted)`. */
      showSpeechConsent: function (model, answer) {
        var body = hudText(lang, 'speechConsentBody')
          .replace('{label}', String(model?.label || 'Whisper'))
          .replace('{mb}', String(model?.megabytes || '?'))
          .replace('{source}', String(model?.source || 'huggingface.co'));
        showCard('speech', 'speechConsent', answer, body);
      },
      /** #687: the local recognizer is working on the recording. */
      setTranscribing: function () { setCaptionContent(hudText(lang, 'transcribing'), '\u2026', 'thinking'); },
      /** #687: model download progress (`received`/`total` in bytes). */
      setDownload: function (status) {
        var total = Number(status?.total) || 0;
        var received = Number(status?.received) || 0;
        var percent = total ? Math.min(99, Math.floor(received / total * 100)) : 0;
        var text = percent + ' % (' + Math.round(received / 1e6) + ' / ' + Math.round(total / 1e6) + ' MB)';
        setCaptionContent(hudText(lang, 'downloading'), text, 'thinking');
      },
      text: function (key) { return hudText(lang, key); },
      hideConsent: function () { consent.setAttribute('data-shown', 'false'); if (pendingCardAnswer) { var answer = pendingCardAnswer; pendingCardAnswer = null; answer(false); } },
      isConsentOpen: function () { return consent.getAttribute('data-shown') === 'true'; },
      consentKind: function () { return consent.getAttribute('data-shown') === 'true' ? consent.getAttribute('data-kind') || 'voice' : null; },
      openCommandBox: function () {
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
      showHelp: function (helpLang) {
        var shown = helpLang === 'es' ? 'es' : helpLang === 'en' ? 'en' : lang;
        help.innerHTML = '';
        var card = el(doc, 'div', 'cxv-card cxv-panel');
        var title = el(doc, 'h2', '');
        title.textContent = hudText(shown, 'helpTitle');
        var sub = el(doc, 'p', 'cxv-sub');
        sub.textContent = hudText(shown, 'helpSub');
        var free = el(doc, 'div', 'cxv-free', { 'data-codexr-voice': 'help-free' });
        var freeTitle = el(doc, 'b', '');
        freeTitle.textContent = hudText(shown, 'freeTitle') + ' ';
        free.appendChild(freeTitle);
        free.appendChild(doc.createTextNode(hudText(shown, 'freeBody') + ' ' + FREE_EXAMPLES[shown].map(function (phrase) { return '\u201C' + phrase + '\u201D'; }).join(', ') + '. ' + hudText(shown, 'freeAi')));
        var grid = el(doc, 'div', 'cxv-grid');
        grammar.HELP_SECTIONS.forEach(function (section) {
          var block = el(doc, 'section', '');
          var heading = el(doc, 'h3', '');
          heading.textContent = section.title[shown];
          var list = el(doc, 'ul', '');
          section[shown].forEach(function (phrase) {
            var item = el(doc, 'li', '');
            item.textContent = phrase;
            list.appendChild(item);
          });
          block.appendChild(heading);
          block.appendChild(list);
          grid.appendChild(block);
        });
        var foot = el(doc, 'div', 'cxv-foot');
        var hint = el(doc, 'span', '');
        hint.innerHTML = '<kbd>V</kbd> ' + (shown === 'es' ? 'hablar' : 'talk') + ' \u00B7 <kbd>/</kbd> ' + (shown === 'es' ? 'escribir' : 'type') + ' \u00B7 <kbd>Esc</kbd> ' + (shown === 'es' ? 'cerrar' : 'close') + ' \u00B7 ' + hudText(shown, 'helpLangHint');
        var close = el(doc, 'button', 'cxv-btn', { type: 'button', 'data-codexr-voice': 'help-close' });
        close.textContent = hudText(shown, 'helpClose');
        close.addEventListener('click', function () { api.hideHelp(); });
        foot.appendChild(hint);
        foot.appendChild(close);
        card.appendChild(title);
        card.appendChild(sub);
        card.appendChild(free);
        card.appendChild(grid);
        card.appendChild(foot);
        help.appendChild(card);
        help.setAttribute('aria-label', hudText(shown, 'helpTitle'));
        help.setAttribute('data-shown', 'true');
      },
      hideHelp: function () { help.setAttribute('data-shown', 'false'); },
      isHelpOpen: function () { return help.getAttribute('data-shown') === 'true'; },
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
        panel.override = key ? (text || hudText(lang, key)) : '';
        updateVr();
      }
    };
    renderMic();
    return api;
  }
