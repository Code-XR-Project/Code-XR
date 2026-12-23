// The conversation with the AI beside the shared screen (#1202): a panel
// attached to the right edge of the main virtual screen, next to the video
// call, where what the person said or typed and what the chat answered stay as
// in any chat: theirs on the right, the chat's on the left, the newest below.
//
// The conversation itself is the server's (the room's `agent-chat` entity,
// core/server/analysis/agentChatLog.ts), so a reload or another page reads the
// same one. What only this page knows comes from CodeXRVoiceRuntime.getState():
// the words being said now, before they are sent, and the message being read.
//
// It takes the place of the voice's pop-ups (live words, "Sent", the answer):
// while the panel can be read from where the person is, they stay away
// (CodeXRVoiceRuntime.setChatInView); otherwise they show as before, so nothing
// is missed. Where the panel goes and when it folds away with the screen belong
// to the virtual screen (setSidePanel).
//
// Everything is drawn in one canvas: any character, wrapped, at the cost of one
// plane. Scrolling is of whoever reads (docs/collaboration/interaction-audit.md).
(function registerCodeXRAgentChatRuntime(root) {
  'use strict';

  let KIND = 'agent-chat';
  let POLL_MS = 250;
  let PIXELS_PER_METRE = 320;
  // Metres on the panel at the screen's default size.
  let EM = 0.16;
  let LINE = 0.215;
  let SMALL_EM = 0.115;
  let HEADER = 0.42;
  let FOOTER = 0.34;
  let MARGIN = 0.14;
  let PADDING = 0.12;
  let BUBBLE_GAP = 0.13;
  // How much of the width a message may take: the rest says whose it is.
  let BUBBLE_SHARE = 0.88;
  let BUTTON = 0.32;
  let WHEEL_LINES = 3;
  // An unanswered sentence stops saying "is working" after this long.
  let WORKING_MS = 10 * 60 * 1000;
  // Readable: a letter's height in pixels on a page, or as an angle (radians) in a headset.
  let READABLE_PIXELS = 7;
  let READABLE_ANGLE = 0.0061;
  let FONT = '"Segoe UI", system-ui, -apple-system, "Noto Sans", sans-serif';
  let COLORS = {
    back: '#0b1220', bar: '#111c30', edge: '#22304a', text: '#f1f5f9', muted: '#9fb0c6',
    person: '#1d4f86', agent: '#1e293b', draft: '#16324f', accent: '#38bdf8', button: '#22304a'
  };
  let TEXT = {
    en: {
      title: 'Chat', you: 'You', someone: 'Somebody', ai: 'AI',
      empty: 'What you say or type to {agent}, and its answers, stay here.',
      emptyGuest: 'What is said to the AI, and its answers, will show here.',
      talk: 'Hold V to talk, / to type', talkVr: 'Hold Y or B to talk',
      listening: 'Listening', transcribing: 'Finishing', sending: 'Sending',
      working: '{agent} is working\u2026', code: 'Code: see it in the chat', next: 'Next ({count})'
    },
    es: {
      title: 'Chat', you: 'T\u00fa', someone: 'Alguien', ai: 'IA',
      empty: 'Aqu\u00ed queda lo que le dices o escribes a {agent} y lo que te responde.',
      emptyGuest: 'Aqu\u00ed se ver\u00e1 lo que se le diga a la IA y lo que responda.',
      talk: 'Mant\u00e9n V para hablar, / para escribir', talkVr: 'Mant\u00e9n Y o B para hablar',
      listening: 'Escuchando', transcribing: 'Terminando', sending: 'Enviando',
      working: '{agent} est\u00e1 trabajando\u2026', code: 'C\u00f3digo: m\u00edralo en el chat', next: 'Siguiente ({count})'
    }
  };

  let state = {
    timer: null, client: null, entries: [], receivedAt: 0, active: false, shown: false, inView: false,
    lang: 'en', agent: null, draft: null, readingAt: 0, pending: 0, immersive: false,
    // Metres scrolled from the top; `follow`: the panel keeps up with the newest by itself.
    scroll: 0, follow: true, unseen: false, hovered: false,
    design: null, plane: null, canvas: null, texture: null, view: null, drawnKey: '', draws: 0
  };

  function screen() { return root.CodeXRVirtualScreenRuntime || null; }
  function voice() { return root.CodeXRVoiceRuntime || null; }
  function common() { return root.CodeXRCommonRuntime; }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }

  function say(key, fill) {
    return TEXT[state.lang][key].replace(/\{(\w+)\}/g, function (_match, name) { return String(fill?.[name] ?? ''); });
  }

  // ---- What a message says (pure) ------------------------------------------------

  /** A Markdown message as plain lines: its marks go, its paragraphs and lists stay, a code block is only named. */
  function plainText(markdown, codeLabel) {
    let source = String(markdown || '').replace(/\r\n?/g, '\n')
      .replace(/(^|\n)[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, '$1[' + codeLabel + ']');
    return source.split('\n').map(function (line) {
      return line.replace(/^\s*#{1,6}\s+/, '').replace(/^\s*>\s?/, '').replace(/^(\s*)[-*+]\s+/, '$1\u2022 ');
    }).join('\n')
      .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])[*_]([^*_\s](?:[^*_\n]*[^*_\s])?)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** `text` in lines no wider than `width`; a word longer than a line is broken. */
  function wrapText(text, width, measure) {
    let lines = [];
    String(text).split('\n').forEach(function (paragraph) {
      let line = '';
      paragraph.split(' ').forEach(function (word) {
        let next = line ? line + ' ' + word : word;
        if (measure(next) <= width) { line = next; return; }
        if (line) { lines.push(line); }
        let letters = Array.from(word);
        while (letters.length > 1 && measure(letters.join('')) > width) {
          let fits = 1;
          while (fits < letters.length && measure(letters.slice(0, fits + 1).join('')) <= width) { fits += 1; }
          lines.push(letters.splice(0, fits).join(''));
        }
        line = letters.join('');
      });
      lines.push(line);
    });
    return lines;
  }

  /** The bubbles from top to bottom: [{ message, lines, x, y, width, height, label }], and how tall they are together. */
  function layoutMessages(messages, width, measure) {
    let most = (width - (2 * MARGIN)) * BUBBLE_SHARE;
    let y = 0;
    let before = null;
    let bubbles = messages.map(function (message) {
      let lines = wrapText(message.text, most - (2 * PADDING), measure);
      let label = before && before.who === message.who && before.name === message.name && !message.note ? '' : message.name + (message.note ? ' \u00b7 ' + message.note : '');
      let inner = lines.reduce(function (widest, line) { return Math.max(widest, measure(line)); }, 0);
      let wide = Math.min(most, inner + (2 * PADDING));
      let top = y + (label ? 0.18 : 0);
      let bubble = {
        message: message, lines: lines, label: label, top: y, y: top, width: wide,
        height: (lines.length * LINE) + (2 * PADDING) - 0.04, x: message.who === 'person' ? width - MARGIN - wide : MARGIN
      };
      y = bubble.y + bubble.height + BUBBLE_GAP;
      before = message;
      return bubble;
    });
    return { bubbles: bubbles, height: bubbles.length ? y : 0 };
  }

  /**
   * Where the panel stands while it follows: at the end, but never past the
   * start of the message to read (the one being read aloud, else the newest):
   * a long answer is read from its beginning.
   */
  function followScroll(layout, room, readingAt) {
    let end = Math.max(0, layout.height - room);
    let target = layout.bubbles.find(function (bubble) { return readingAt && bubble.message.at === readingAt; }) || layout.bubbles[layout.bubbles.length - 1];
    return target ? Math.min(end, target.top) : 0;
  }

  /** The buttons of the panel, in metres from its top left corner; only the ones that do something now. */
  function controlsOf(design, now) {
    let y = (HEADER - BUTTON) / 2;
    let right = design.width - 0.08;
    let list = [
      { id: 'down', x: right - BUTTON, y: y, width: BUTTON, height: BUTTON, on: now.canDown },
      { id: 'up', x: right - (2 * BUTTON) - 0.06, y: y, width: BUTTON, height: BUTTON, on: now.canUp }
    ];
    if (now.pending > 0) { list.push({ id: 'next', x: right - (2 * BUTTON) - 1.24, y: y, width: 1.1, height: BUTTON, on: true }); }
    if (now.canType) { list.push({ id: 'type', x: 0, y: design.height - FOOTER, width: design.width, height: FOOTER, on: true }); }
    return list;
  }

  /** Which button a press lands on, by the plane's uv (0,0 bottom left). */
  function controlAt(controls, design, uv) {
    let x = uv.x * design.width;
    let y = (1 - uv.y) * design.height;
    let hit = controls.find(function (control) {
      return control.on && x >= control.x && x <= control.x + control.width && y >= control.y && y <= control.y + control.height;
    });
    return hit ? hit.id : null;
  }

  // ---- What there is to show -------------------------------------------------------

  /** The name this person has in the room: their own sentences say "You". */
  function ownName() {
    let id = state.client?.getState?.().peerId;
    return id ? String(state.client.getParticipant?.(id)?.displayName || '') : '';
  }

  function agentName() {
    let label = state.agent?.label || state.entries.filter(function (entry) { return entry.who === 'agent'; }).pop()?.name || say('ai');
    return label.split(' \u00b7 ')[0];
  }

  /** The last thing said is the person's, or the chat's before its answer. */
  function isWorking() {
    let last = state.entries[state.entries.length - 1];
    return !!last && (last.who === 'person' || !last.final) && Date.now() - state.receivedAt < WORKING_MS;
  }

  function messagesNow() {
    let me = ownName();
    let messages = state.entries.map(function (entry) {
      let person = entry.who === 'person';
      return {
        who: entry.who, at: entry.at, text: person ? entry.text : plainText(entry.text, say('code')),
        name: person ? (!entry.name ? say('someone') : entry.name === me ? say('you') : entry.name) : String(entry.name || say('ai')).split(' \u00b7 ')[0],
        note: ''
      };
    });
    if (state.draft) {
      messages.push({ who: 'person', at: 0, text: (state.draft.text || '') + '\u2026', name: say('you'), note: say(state.draft.stage), draft: true });
    } else if (isWorking()) {
      messages.push({ who: 'agent', at: 0, text: say('working', { agent: agentName() }), name: agentName(), note: '', status: true });
    }
    return messages;
  }

  // ---- Drawing ----------------------------------------------------------------------

  function roundedBox(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
  }

  // Letters are set at a hundred times their size and drawn back: a font a fraction of a pixel tall is not measured right.
  function setFont(ctx, em, weight, style) { ctx.font = (style ? style + ' ' : '') + (weight || 400) + ' ' + (em * 100) + 'px ' + FONT; }

  function widthOf(ctx, text) { return ctx.measureText(text).width / 100; }

  function write(ctx, text, x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(0.01, 0.01);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  function measurer(ctx) {
    setFont(ctx, EM);
    return function (text) { return widthOf(ctx, text); };
  }

  function drawBubble(ctx, bubble) {
    let message = bubble.message;
    let person = message.who === 'person';
    if (bubble.label) {
      setFont(ctx, SMALL_EM, 600);
      ctx.fillStyle = message.draft ? COLORS.accent : COLORS.muted;
      ctx.textAlign = person ? 'right' : 'left';
      write(ctx, bubble.label, person ? bubble.x + bubble.width : bubble.x, bubble.top + 0.08);
      ctx.textAlign = 'left';
    }
    if (!message.status) {
      ctx.fillStyle = message.draft ? COLORS.draft : person ? COLORS.person : COLORS.agent;
      roundedBox(ctx, bubble.x, bubble.y, bubble.width, bubble.height, 0.1);
      ctx.fill();
      let reading = state.readingAt && message.at === state.readingAt;
      if (reading || message.draft) {
        ctx.strokeStyle = COLORS.accent;
        ctx.lineWidth = 0.018;
        ctx.stroke();
      }
    }
    setFont(ctx, EM, 400, message.draft || message.status ? 'italic' : '');
    ctx.fillStyle = message.status ? COLORS.muted : COLORS.text;
    bubble.lines.forEach(function (line, index) {
      write(ctx, line, bubble.x + PADDING, bubble.y + PADDING + (LINE * (index + 0.5)) - 0.02);
    });
  }

  function drawButton(ctx, control) {
    ctx.globalAlpha = control.on ? 1 : 0.35;
    ctx.fillStyle = control.id === 'next' || (control.id === 'down' && state.unseen) ? COLORS.accent : COLORS.button;
    roundedBox(ctx, control.x, control.y, control.width, control.height, 0.07);
    ctx.fill();
    ctx.fillStyle = ctx.fillStyle === COLORS.accent ? COLORS.back : COLORS.text;
    let x = control.x + (control.width / 2);
    let y = control.y + (control.height / 2);
    if (control.id === 'next') {
      setFont(ctx, 0.14, 600);
      ctx.textAlign = 'center';
      write(ctx, say('next', { count: state.pending }), x, y);
      ctx.textAlign = 'left';
    } else {
      let way = control.id === 'up' ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x - 0.08, y - (0.05 * way));
      ctx.lineTo(x + 0.08, y - (0.05 * way));
      ctx.lineTo(x, y + (0.06 * way));
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** `text` cut with an ellipsis to `width`, in the font set. */
  function fit(ctx, text, width) {
    let letters = Array.from(text);
    if (widthOf(ctx, text) <= width) { return text; }
    while (letters.length > 1 && widthOf(ctx, letters.join('') + '\u2026') > width) { letters.pop(); }
    return letters.join('') + '\u2026';
  }

  function drawPanel(ctx, design, view) {
    ctx.setTransform(PIXELS_PER_METRE, 0, 0, PIXELS_PER_METRE, 0, 0);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COLORS.back;
    ctx.fillRect(0, 0, design.width, design.height);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, HEADER, design.width, view.room);
    ctx.clip();
    ctx.translate(0, HEADER + 0.08 - state.scroll);
    view.layout.bubbles.forEach(function (bubble) {
      if (bubble.y + bubble.height > state.scroll - 0.2 && bubble.top < state.scroll + view.room) { drawBubble(ctx, bubble); }
    });
    ctx.restore();
    if (!view.layout.bubbles.length) {
      setFont(ctx, EM);
      ctx.fillStyle = COLORS.muted;
      wrapText(state.agent ? say('empty', { agent: agentName() }) : say('emptyGuest'), design.width - 0.6, measurer(ctx)).forEach(function (line, index) {
        write(ctx, line, 0.3, HEADER + 0.4 + (index * LINE));
      });
    }

    ctx.fillStyle = COLORS.bar;
    ctx.fillRect(0, 0, design.width, HEADER);
    if (view.footer) { ctx.fillRect(0, design.height - FOOTER, design.width, FOOTER); }
    ctx.fillStyle = COLORS.edge;
    ctx.fillRect(0, HEADER - 0.01, design.width, 0.01);
    setFont(ctx, 0.16, 600);
    ctx.fillStyle = COLORS.text;
    let buttons = view.controls.filter(function (control) { return control.id !== 'type'; });
    let free = Math.min.apply(null, buttons.map(function (control) { return control.x; })) - MARGIN - 0.1;
    write(ctx, fit(ctx, say('title') + (view.title ? ' \u00b7 ' + view.title : ''), free), MARGIN, HEADER / 2);
    buttons.forEach(function (control) { drawButton(ctx, control); });
    if (view.footer) {
      setFont(ctx, 0.135);
      ctx.fillStyle = COLORS.muted;
      write(ctx, view.footer, MARGIN, design.height - (FOOTER / 2));
    }
    ctx.strokeStyle = COLORS.edge;
    ctx.lineWidth = 0.03;
    ctx.strokeRect(0, 0, design.width, design.height);
  }

  function canScroll(view) {
    let end = Math.max(0, view.layout.height - view.room);
    return { end: end, up: state.scroll > 0.01, down: state.scroll < end - 0.01 };
  }

  /** Draws the panel again if anything on it changed. */
  function render() {
    if (!state.canvas || !state.design) { return; }
    let design = state.design;
    let ctx = state.canvas.getContext('2d');
    let messages = messagesNow();
    let footer = state.agent ? say(state.immersive ? 'talkVr' : 'talk') : '';
    let contentKey = JSON.stringify([state.lang, messages, footer]);
    if (!state.view || state.view.contentKey !== contentKey) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      state.view = { contentKey: contentKey, footer: footer, room: design.height - HEADER - (footer ? FOOTER : 0), layout: layoutMessages(messages, design.width, measurer(ctx)) };
    }
    let view = state.view;
    let limits = canScroll(view);
    state.scroll = state.follow ? followScroll(view.layout, view.room, state.readingAt) : clamp(state.scroll, 0, limits.end);
    limits = canScroll(view);
    if (!limits.down) { state.unseen = false; }
    view.title = agentName();
    view.controls = controlsOf(design, { canUp: limits.up, canDown: limits.down, pending: state.pending, canType: !!footer && !state.immersive });
    let key = [contentKey, state.scroll.toFixed(3), state.readingAt, state.pending, state.unseen, limits.up, limits.down, view.title].join('|');
    if (key === state.drawnKey) { return; }
    state.drawnKey = key;
    state.draws += 1;
    drawPanel(ctx, design, view);
    if (state.texture) { state.texture.needsUpdate = true; }
  }

  // ---- Reading back ------------------------------------------------------------------

  function scrollBy(metres) {
    if (!state.view) { return; }
    let end = canScroll(state.view).end;
    state.scroll = clamp(state.scroll + metres, 0, end);
    // Back at the end, the panel keeps up again.
    state.follow = metres > 0 && state.scroll >= end - 0.01;
    render();
  }

  function press(event) {
    let uv = event?.detail?.intersection?.uv;
    let id = uv && state.view ? controlAt(state.view.controls, state.design, uv) : null;
    if (id === 'up' || id === 'down') { scrollBy((id === 'up' ? -0.7 : 0.7) * state.view.room); }
    if (id === 'next') { voice()?.skipReading?.(); refresh(); }
    if (id === 'type') { voice()?.openCommandBox?.(); }
  }

  /** The wheel over the panel moves the conversation, unless a screen is being dragged with it. */
  function onWheel(event) {
    if (!state.hovered || !state.shown || screen()?.getState?.().dragActive) { return; }
    event.preventDefault();
    scrollBy(Math.sign(event.deltaY || 0) * WHEEL_LINES * LINE);
  }

  // ---- The panel in the scene -----------------------------------------------------------

  function buildPanel(container, design) {
    let T = root.AFRAME.THREE;
    let plane = common().createEntity('a-entity', { id: 'codexrAgentChatPanel' });
    state.canvas = root.document.createElement('canvas');
    state.canvas.width = Math.round(design.width * PIXELS_PER_METRE);
    state.canvas.height = Math.round(design.height * PIXELS_PER_METRE);
    state.texture = new T.CanvasTexture(state.canvas);
    state.texture.colorSpace = T.SRGBColorSpace;
    state.texture.anisotropy = 8;
    // Not tone mapped or lit: the letters keep their contrast.
    let mesh = new T.Mesh(new T.PlaneGeometry(design.width, design.height), new T.MeshBasicMaterial({ map: state.texture, toneMapped: false, fog: false }));
    let mount = function () { plane.setObject3D('mesh', mesh); };
    if (plane.object3D) { mount(); } else { plane.addEventListener('loaded', mount, { once: true }); }
    common().pressable(plane, press, 'codexr-agent-chat');
    plane.addEventListener('mouseenter', function () { state.hovered = true; });
    plane.addEventListener('mouseleave', function () { state.hovered = false; });
    container.appendChild(plane);
    state.plane = plane;
    state.design = { width: design.width, height: design.height };
    state.view = null;
    state.drawnKey = '';
    render();
    return { setShown: function (shown) { design.setInteractive(plane, shown); } };
  }

  /** Whether the person can read the panel from where they are. */
  function readable() {
    let T = root.AFRAME?.THREE;
    let camera = root.document.querySelector('a-scene')?.camera;
    if (!state.shown || !T || !camera || !state.plane?.object3D) { return false; }
    let object = state.plane.object3D;
    let at = object.getWorldPosition(new T.Vector3());
    let size = object.getWorldScale(new T.Vector3());
    let eye = camera.getWorldPosition(new T.Vector3());
    // From behind there is nothing to read.
    let normal = new T.Vector3(0, 0, 1).applyQuaternion(object.getWorldQuaternion(new T.Quaternion()));
    if (eye.clone().sub(at).normalize().dot(normal) < 0.25) { return false; }
    let letter = (EM * size.y) / Math.max(0.01, eye.distanceTo(at));
    if (state.immersive) {
      return letter >= READABLE_ANGLE && at.sub(eye).normalize().dot(camera.getWorldDirection(new T.Vector3())) > 0.75;
    }
    let half = state.design.width * size.x * 0.35;
    let side = new T.Vector3(1, 0, 0).applyQuaternion(object.getWorldQuaternion(new T.Quaternion())).multiplyScalar(half);
    let height = root.document.querySelector('canvas.a-canvas')?.clientHeight || root.innerHeight || 0;
    let pixels = letter * height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    return pixels >= READABLE_PIXELS && [at.clone().sub(side), at.clone().add(side)].every(function (point) {
      let seen = point.project(camera);
      return seen.z < 1 && Math.abs(seen.x) <= 1 && Math.abs(seen.y) <= 1;
    });
  }

  // ---- Following the room and the voice ----------------------------------------------------

  function cleanEntries(list) {
    return (Array.isArray(list) ? list : []).filter(function (entry) { return entry && typeof entry.text === 'string' && entry.text; }).map(function (entry) {
      return { id: String(entry.id || ''), who: entry.who === 'person' ? 'person' : 'agent', name: String(entry.name || ''), text: entry.text, at: Number(entry.at) || 0, final: entry.final !== false };
    });
  }

  function applyEntity(entity) {
    let entries = cleanEntries(entity?.entries);
    let last = entries[entries.length - 1];
    let before = state.entries[state.entries.length - 1];
    if (last && last.id !== before?.id) {
      state.receivedAt = Date.now();
      // Their own sentence takes the person back to the end; somebody who is reading back stays where they are.
      if (last.who === 'person' && last.name === ownName()) { state.follow = true; }
      if (!state.follow) { state.unseen = true; }
    }
    state.entries = entries;
    refresh();
  }

  function connect() {
    let client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (!client || client === state.client || typeof client.registerEntityRuntime !== 'function') { return; }
    state.client = client;
    client.registerEntityRuntime({ entityKind: KIND, entityId: 'main', applySharedState: applyEntity });
  }

  /** The person's words that are not in the conversation yet: { stage, text } or null. */
  function draftOf(seen) {
    let stage = seen?.listening ? 'listening' : seen?.transcribing ? 'transcribing' : seen?.sending ? 'sending' : null;
    return stage ? { stage: stage, text: String(seen.draft || '') } : null;
  }

  function refresh() {
    if (!state.timer) { return; }
    connect();
    let seen = voice()?.getState?.() || null;
    let scene = root.document.querySelector('a-scene');
    state.immersive = !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
    state.lang = seen?.lang === 'es' ? 'es' : 'en';
    state.agent = seen?.agent || null;
    state.draft = draftOf(seen);
    state.readingAt = seen?.readingAt || 0;
    state.pending = seen?.pendingReplies || 0;
    if (state.draft && !state.drafting) { state.follow = true; }
    state.drafting = !!state.draft;
    // Beside the video call as soon as there is somebody to talk to; anywhere once something was said.
    let active = !seen?.disabledByHost && (state.entries.length > 0 || !!state.draft || (!!state.agent && !!root.CodeXRAgentFlowRuntime?.representedChat?.()));
    if (active !== state.active) {
      state.active = active;
      screen()?.setSidePanelActive?.(active);
    }
    state.shown = active && !!screen()?.isSidePanelShown?.();
    if (state.shown) { render(); }
    let inView = readable();
    if (inView !== state.inView) {
      state.inView = inView;
      voice()?.setChatInView?.(inView);
    }
  }

  function mount() {
    if (state.timer || !root.document || !root.AFRAME || !screen()?.setSidePanel) { return false; }
    screen().setSidePanel(buildPanel);
    root.addEventListener?.('wheel', onWheel, { passive: false });
    state.timer = root.setInterval(refresh, POLL_MS);
    refresh();
    return true;
  }

  function destroy() {
    root.clearInterval?.(state.timer);
    state.timer = null;
    root.removeEventListener?.('wheel', onWheel);
    state.client?.unregisterEntityRuntime?.(KIND, 'main');
    state.client = null;
    screen()?.setSidePanelActive?.(false);
    screen()?.setSidePanel?.(null);
    voice()?.setChatInView?.(false);
    let mesh = state.plane?.getObject3D?.('mesh');
    mesh?.geometry.dispose();
    mesh?.material.dispose();
    state.texture?.dispose();
    Object.assign(state, { active: false, shown: false, inView: false, plane: null, canvas: null, texture: null, view: null, entries: [], drawnKey: '' });
  }

  root.CodeXRAgentChatRuntime = {
    mount: mount,
    destroy: destroy,
    getState: function () {
      let messages = state.timer ? messagesNow() : [];
      let limits = state.view ? canScroll(state.view) : { up: false, down: false };
      return {
        mounted: !!state.timer, active: state.active, shown: state.shown, inView: state.inView,
        messages: messages.map(function (message) { return { who: message.who, name: message.name, text: message.text, note: message.note, reading: !!state.readingAt && message.at === state.readingAt }; }),
        scroll: state.scroll, follow: state.follow, unseen: state.unseen, canUp: limits.up, canDown: limits.down,
        controls: (state.view?.controls || []).filter(function (control) { return control.on; }).map(function (control) { return control.id; }),
        draws: state.draws
      };
    },
    __testing: {
      state: state, plainText: plainText, wrapText: wrapText, layoutMessages: layoutMessages, followScroll: followScroll,
      controlsOf: controlsOf, controlAt: controlAt, cleanEntries: cleanEntries, draftOf: draftOf, press: press
    }
  };

  if (root.document) {
    if (root.document.readyState === 'loading') { root.document.addEventListener('DOMContentLoaded', mount, { once: true }); }
    else { mount(); }
  }
})(typeof window !== 'undefined' ? window : this);
