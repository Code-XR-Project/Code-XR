// The panel of people (#1228), attached to the left edge of the main virtual
// screen: who is in the room, changing one's own name and, when the voices are
// there (CodeXRRoomVoice), one's microphone and how each person is heard.
// An administrator also sees who wants to join and their code, and can expel
// people and let them back in. The server sends that part to administrators
// only (peopleAdmin.ts) and checks every order: this page only draws it.
// Folding it and how others are heard are each person's own.
(function registerCodeXRPeoplePanelRuntime(root) {
  'use strict';

  const POLL_MS = 250;
  const ROW = 0.48;
  const LINE = 0.4;
  const GAP = 0.06;
  const CONFIRM_MS = 4000;
  const NOTICE_MS = 6000;
  const MAX_NAME = 32;
  const VOLUME_STEP = 0.25;
  const VOLUME_MOST = 2;
  // Where the page a visitor sees first (pairingPage.ts) looks for their name.
  const NAME_KEY = 'codexr:visitor-name';
  // The keyboard of a headset, where the page cannot be typed in.
  const KEYS = ['1234567890', 'qwertyuiop', 'asdfghjklñ', 'zxcvbnmç-\'', 'áéíóúüàèòö'];

  const TEXT = {
    en: {
      title: 'People', waitingCount: '{count} waiting', show: 'Show', hide: 'Hide', you: '{name} (you)',
      host: 'Administrator', guest: 'Guest', local: 'This computer', network: 'Local network', remote: 'Another network',
      rename: 'Change name', manage: 'Manage', close: 'Close', expel: 'Expel', sure: 'Sure? Expel', promote: 'Make administrator', takeBack: 'Be administrator again',
      wants: 'Wants to join', giveCode: 'Wants to join: give them this code', newCode: 'New code', expelled: 'Expelled', letBack: 'Let back in',
      mute: 'Mute me', unmute: 'Unmute me', allowMic: 'Allow microphone', silence: 'Silence', hear: 'Hear', sameRoom: 'In the same room as you',
      nameTitle: 'Your name in this scene', nameDetail: 'The others see it over your avatar. Leave it empty to go without a name.',
      save: 'Save', cancel: 'Cancel', erase: 'Delete', space: 'Space', shift: 'Capitals',
      badName: 'A name has between 2 and 32 characters.', failed: 'The name could not be changed. Try again.'
    },
    es: {
      title: 'Personas', waitingCount: '{count} esperando', show: 'Mostrar', hide: 'Ocultar', you: '{name} (tú)',
      host: 'Administrador', guest: 'Invitado', local: 'Este equipo', network: 'Red local', remote: 'Otra red',
      rename: 'Cambiar nombre', manage: 'Gestionar', close: 'Cerrar', expel: 'Expulsar', sure: '¿Seguro? Expulsar', promote: 'Hacer administrador', takeBack: 'Volver a administrar',
      wants: 'Quiere entrar', giveCode: 'Quiere entrar: dale este código', newCode: 'Nuevo código', expelled: 'Expulsado', letBack: 'Dejar volver',
      mute: 'Silenciarme', unmute: 'Activar micro', allowMic: 'Permitir micro', silence: 'Silenciar', hear: 'Oír', sameRoom: 'En tu misma habitación',
      nameTitle: 'Tu nombre en esta escena', nameDetail: 'Los demás lo ven sobre tu avatar. Déjalo vacío para ir sin nombre.',
      save: 'Guardar', cancel: 'Cancelar', erase: 'Borrar', space: 'Espacio', shift: 'Mayúsculas',
      badName: 'Un nombre tiene entre 2 y 32 caracteres.', failed: 'No se ha podido cambiar el nombre. Prueba otra vez.'
    }
  };

  const state = {
    timer: null, client: null, release: [], asked: '', lang: 'en',
    // What only an administrator gets: { waiting, expelled, origins }, or null.
    admin: null,
    active: false, folded: true, others: 0, waitingIds: [], first: 0,
    // The person whose buttons are open, the one whose expulsion waits for a second press, and the name being typed in a headset.
    managed: '', confirm: null, typing: null, notice: null,
    design: null, panel: null, view: null, drawnKey: ''
  };

  function common() { return root.CodeXRCommonRuntime; }
  function kit() { return common().canvasPanel; }
  function screen() { return root.CodeXRVirtualScreenRuntime; }
  /** The voices of the room, or null while this scene has none. */
  function roomVoice() {
    const voice = root.CodeXRRoomVoice;
    return voice?.isAvailable?.() ? voice : null;
  }

  function say(key, fill) {
    return TEXT[state.lang][key].replace(/\{(\w+)\}/g, function (_match, name) { return String(fill?.[name] ?? ''); });
  }

  // ---- What there is to show (pure) ------------------------------------------------
  // A row: { title, detail, big, accent, speaking, buttons, more }: its buttons, from left to right, stand at its
  // right end, and `more` are the ones of the line that opens under it. A button: { id, label, width, tone, on }.

  function button(id, label, width, more) { return Object.assign({ id: id, label: label, width: width, on: true }, more); }

  function ownButtons(person, model) {
    const list = [];
    const mic = model.microphone;
    // 'opening' waits for the browser's permission; 'prompt' is an open microphone whose words go to the AI.
    if (mic?.state === 'opening') { list.push(button('mic', say('allowMic'), 1.4, { tone: 'accent' })); }
    else if (mic) { list.push(button('mic', say(mic.muted ? 'unmute' : 'mute'), 1.15, { tone: mic.muted ? null : mic.state === 'prompt' ? 'live' : 'accent' })); }
    list.push(button('rename', say('rename'), 1.25));
    return list;
  }

  function otherButtons(person, model) {
    const list = [];
    const heard = person.voice;
    // In the same real room neither device plays the other (#1248): there is nothing to turn down.
    if (heard && !heard.sameRoom) {
      list.push(button('silence:' + person.peerId, say(heard.silenced ? 'hear' : 'silence'), 0.8, { tone: heard.silenced ? 'accent' : null }));
      list.push(button('quieter:' + person.peerId, '-', 0.3, { on: !heard.silenced && heard.volume > 0 }));
      list.push(button('volume', Math.round(heard.volume * 100) + '%', 0.46, { on: !heard.silenced, plain: true }));
      list.push(button('louder:' + person.peerId, '+', 0.3, { on: !heard.silenced && heard.volume < VOLUME_MOST }));
    }
    if (model.admin) { list.push(button('manage:' + person.peerId, say(model.managed === person.peerId ? 'close' : 'manage'), 0.85)); }
    return list;
  }

  /** Another person of the room is the administrator: whoever may, takes it back. */
  function takingBack(person, model) {
    return model.admin && person.role !== 'host' ? [button('promote:' + person.peerId, say('takeBack'), 2.1)] : null;
  }

  function managing(person, model) {
    if (!model.admin || model.managed !== person.peerId) { return null; }
    const list = person.role === 'host' ? [] : [button('promote:' + person.peerId, say('promote'), 1.75)];
    // The person of this computer is never expelled (the server refuses it).
    if (model.admin.origins[person.peerId] !== 'local') {
      list.push(button('expel:' + person.peerId, say(model.confirm === person.peerId ? 'sure' : 'expel'), 1.5, { tone: 'danger' }));
    }
    return list.length ? list : null;
  }

  function personRow(person, model) {
    const own = person.peerId === model.peerId;
    const origin = model.admin?.origins[person.peerId];
    return {
      title: own ? say('you', { name: person.displayName }) : person.displayName,
      // Why one's own microphone does not open goes first.
      detail: [own && model.microphone?.reason, person.voice?.sameRoom && say('sameRoom'), say(person.role === 'host' ? 'host' : 'guest'), origin && say(origin)].filter(Boolean).join(' · '),
      speaking: !!person.speaking,
      prompting: !!person.prompting,
      buttons: own ? ownButtons(person, model) : otherButtons(person, model),
      more: own ? takingBack(person, model) : managing(person, model)
    };
  }

  /** Who wants to join first, then the person of this page, the others, and who was expelled. */
  function rowsOf(model) {
    const own = function (person) { return person.peerId === model.peerId ? 0 : 1; };
    const people = model.participants.slice().sort(function (a, b) { return own(a) - own(b); });
    return [].concat(
      model.notice ? [{ title: model.notice, detail: '', accent: true, buttons: [] }] : [],
      (model.admin?.waiting || []).map(function (guest) {
        return {
          title: guest.name, detail: say(guest.code ? 'giveCode' : 'wants'), accent: true, big: guest.code || '',
          buttons: guest.code ? [] : [button('code:' + guest.id, say('newCode'), 1.2, { tone: 'accent' })]
        };
      }),
      people.map(function (person) { return personRow(person, model); }),
      (model.admin?.expelled || []).map(function (person) {
        return { title: person.name, detail: say('expelled'), buttons: [button('back:' + person.id, say('letBack'), 1.25)] };
      })
    );
  }

  function heightOf(row) { return ROW + (row.more ? LINE : 0); }

  /** The rows that fit in `room` metres from the `first` one, which goes no further than the last ones need: { from, to, height }. */
  function pageOf(rows, first, room) {
    let last = rows.length;
    let left = room;
    while (last > 0 && heightOf(rows[last - 1]) <= left + 1e-6) { left -= heightOf(rows[last - 1]); last -= 1; }
    const from = Math.max(0, Math.min(first, last));
    let to = from;
    let height = 0;
    while (to < rows.length && height + heightOf(rows[to]) <= room + 1e-6) { height += heightOf(rows[to]); to += 1; }
    return { from: from, to: to, height: height };
  }

  /** `buttons` one after the other up to `right`, in the middle of a line. */
  function placed(buttons, right, y, line) {
    let x = right;
    return buttons.slice().reverse().map(function (item) {
      x -= item.width;
      const at = Object.assign({}, item, { x: x, y: y + ((line - kit().BUTTON) / 2), height: kit().BUTTON });
      x -= GAP;
      return at;
    }).reverse();
  }

  /** The keyboard of a headset: its buttons, from under the header down. */
  function keyboardOf(typing, design) {
    const step = (design.width - (2 * kit().MARGIN) + GAP) / 10;
    const y = function (line) { return kit().HEADER + 0.05 + (line * (kit().BUTTON + GAP)); };
    const keys = KEYS.flatMap(function (line, index) {
      return Array.from(line).map(function (letter, at) {
        const label = typing.capitals ? letter.toLocaleUpperCase() : letter;
        return button('key:' + label, label, step - GAP, { x: kit().MARGIN + (at * step), y: y(index), height: kit().BUTTON });
      });
    });
    return keys.concat(placed([
      button('capitals', say('shift'), 1, { tone: typing.capitals ? 'accent' : null }), button('key: ', say('space'), 0.8),
      button('erase', say('erase'), 0.64), button('cancel', say('cancel'), 0.72), button('save', say('save'), 0.72, { tone: 'accent' })
    ], design.width - kit().MARGIN, y(KEYS.length), kit().BUTTON));
  }

  /** All that is drawn: { title, height, rows (each with its y), buttons }. */
  function viewOf(model, design) {
    if (model.typing) {
      return { title: say('nameTitle') + ': ' + model.typing.text + '|', height: design.height, rows: [], buttons: keyboardOf(model.typing, design) };
    }
    const waiting = model.admin?.waiting.length || 0;
    const title = [say('title'), model.participants.length, waiting ? say('waitingCount', { count: waiting }) : ''].filter(Boolean).join(' · ');
    const buttons = placed([button('fold', say(model.folded ? 'show' : 'hide'), 0.8, { tone: model.folded && waiting ? 'accent' : null })], design.width - 0.08, 0, kit().HEADER);
    if (model.folded) { return { title: title, height: kit().HEADER, rows: [], buttons: buttons, from: 0 }; }
    const rows = rowsOf(model);
    const page = pageOf(rows, model.first, design.height - kit().HEADER);
    if (page.from > 0 || page.to < rows.length) {
      buttons.push.apply(buttons, kit().scrollButtons(buttons[0].x, { up: page.from > 0, down: page.to < rows.length }));
    }
    let y = kit().HEADER;
    const shown = rows.slice(page.from, page.to).map(function (row) {
      const right = design.width - kit().MARGIN;
      const at = Object.assign({}, row, { y: y, height: heightOf(row), buttons: placed(row.buttons, right, y, ROW) });
      at.more = row.more ? placed(row.more, right, y + ROW - 0.04, LINE) : [];
      y += at.height;
      return at;
    });
    shown.forEach(function (row) { buttons.push.apply(buttons, row.buttons.filter(function (item) { return !item.plain; }).concat(row.more)); });
    return { title: title, height: kit().HEADER + page.height, rows: shown, buttons: buttons, from: page.from };
  }

  // ---- Drawing ---------------------------------------------------------------------

  function drawRow(ctx, row, design) {
    const colors = kit().COLORS;
    const left = kit().MARGIN + 0.14;
    const end = row.buttons.length ? row.buttons[0].x : design.width - kit().MARGIN;
    if (row.accent) {
      ctx.fillStyle = colors.bar;
      ctx.fillRect(0, row.y, design.width, row.height);
    }
    ctx.fillStyle = row.prompting ? colors.live : row.accent || row.speaking ? colors.accent : colors.edge;
    kit().roundedBox(ctx, kit().MARGIN - 0.04, row.y + 0.1, 0.07, ROW - 0.2, 0.03);
    ctx.fill();
    let room = end - left - 0.08;
    if (row.big) {
      kit().setFont(ctx, 0.27, 700);
      ctx.fillStyle = colors.accent;
      kit().write(ctx, row.big, end, row.y + (ROW / 2), 'right');
      room -= kit().widthOf(ctx, row.big) + 0.1;
    }
    const middle = row.y + (ROW / 2);
    kit().setFont(ctx, 0.16, 600);
    ctx.fillStyle = colors.text;
    kit().write(ctx, kit().fit(ctx, row.title, room), left, row.detail ? middle - 0.09 : middle);
    if (row.detail) {
      kit().setFont(ctx, 0.12);
      ctx.fillStyle = colors.muted;
      kit().write(ctx, kit().fit(ctx, row.detail, room), left, middle + 0.11);
    }
    row.buttons.filter(function (item) { return item.plain; }).forEach(function (item) {
      kit().setFont(ctx, 0.13, 600);
      ctx.fillStyle = item.on ? colors.text : colors.muted;
      kit().write(ctx, item.label, item.x + (item.width / 2), middle, 'center');
    });
    ctx.fillStyle = colors.edge;
    ctx.fillRect(0, row.y + row.height - 0.01, design.width, 0.01);
  }

  function render() {
    if (!state.panel) { return; }
    const view = viewOf(modelNow(), state.design);
    state.view = view;
    state.first = view.from ?? state.first;
    const key = JSON.stringify(view);
    if (key === state.drawnKey) { return; }
    state.drawnKey = key;
    state.panel.setHeight(view.height);
    state.panel.paint(view.buttons, function (ctx) {
      const header = view.buttons.filter(function (item) { return item.y < kit().HEADER; });
      kit().drawHeader(ctx, state.design.width, view.title, header);
      view.rows.forEach(function (row) { drawRow(ctx, row, state.design); });
      view.buttons.forEach(function (item) { kit().drawButton(ctx, item); });
    });
  }

  // ---- What a press does --------------------------------------------------------------

  function notify(text) { state.notice = { text: text, until: Date.now() + NOTICE_MS }; }

  /** Resolves to whether the name was taken; an empty one is to go without a name. */
  function rename(value) {
    const name = String(value || '').trim();
    if (name && (Array.from(name).length < 2 || Array.from(name).length > MAX_NAME)) {
      notify(say('badName'));
      return Promise.resolve(false);
    }
    return root.fetch('/api/collaboration/name', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name }) }).then(function (response) {
      if (!response.ok) { throw new Error(String(response.status)); }
      if (!common().isHostComputerPage()) {
        try { root.localStorage.setItem(NAME_KEY, name); } catch (_error) { /* a browser that keeps nothing */ }
      }
      return true;
    }).catch(function () {
      notify(say('failed'));
      return false;
    });
  }

  function startRename() {
    const profile = state.client.getState().localParticipant;
    if (common().isImmersiveScene()) {
      state.typing = { text: '', capitals: true };
      return;
    }
    common().openTextBox({
      id: 'codexr-people-name', title: say('nameTitle'), detail: say('nameDetail'), value: profile?.displayName || '',
      maxLength: MAX_NAME, submit: say('save'), cancel: say('cancel'), onSubmit: function (value) { rename(value).then(refresh); }
    });
  }

  function type(letter) {
    if (Array.from(state.typing.text).length < MAX_NAME) { state.typing.text += letter; }
    // The first letter of each word is a capital, as in a name.
    state.typing.capitals = letter === ' ' || letter === '-';
  }

  function changeVolume(peerId, step) {
    const voice = roomVoice();
    const now = voice?.person(peerId)?.volume ?? 1;
    voice?.setVolume(peerId, Math.max(0, Math.min(VOLUME_MOST, now + step)));
  }

  function expel(peerId) {
    if (state.confirm?.peerId !== peerId) {
      state.confirm = { peerId: peerId, until: Date.now() + CONFIRM_MS };
      return;
    }
    state.confirm = null;
    state.managed = '';
    state.client.kickParticipant(peerId);
  }

  const ACTIONS = {
    fold: function () { state.folded = !state.folded; },
    up: function () { state.first -= 1; },
    down: function () { state.first += 1; },
    rename: startRename,
    key: type,
    erase: function () { state.typing.text = Array.from(state.typing.text).slice(0, -1).join(''); },
    capitals: function () { state.typing.capitals = !state.typing.capitals; },
    cancel: function () { state.typing = null; },
    save: function () { const text = state.typing.text; rename(text).then(function (done) { if (done) { state.typing = null; } refresh(); }); },
    // Straight from the press: the browser asks for the microphone only then.
    mic: function () { const voice = roomVoice(); const mic = voice?.microphone(); voice?.setMuted(!mic?.muted); },
    silence: function (peerId) { const voice = roomVoice(); voice?.setSilenced(peerId, !voice.person(peerId)?.silenced); },
    quieter: function (peerId) { changeVolume(peerId, -VOLUME_STEP); },
    louder: function (peerId) { changeVolume(peerId, VOLUME_STEP); },
    manage: function (peerId) { state.managed = state.managed === peerId ? '' : peerId; state.confirm = null; },
    promote: function (peerId) { state.managed = ''; state.client.transferHost(peerId); },
    expel: expel,
    code: function (id) { state.client.sendMessage('people-new-code', { id: id }); },
    back: function (id) { state.client.sendMessage('people-let-back', { id: id }); }
  };

  function press(id) {
    const colon = id.indexOf(':');
    ACTIONS[colon < 0 ? id : id.slice(0, colon)]?.(id.slice(colon + 1));
    refresh();
  }

  // ---- Following the room ----------------------------------------------------------------

  /** What the panel is drawn from. */
  function modelNow() {
    const room = state.client?.getState() || { participants: [], peerId: '' };
    const voice = roomVoice();
    const mic = voice?.microphone() || null;
    return {
      peerId: room.peerId, admin: state.admin, folded: state.folded, first: state.first, managed: state.managed, typing: state.typing,
      confirm: state.confirm?.peerId || '', notice: state.notice?.text || '',
      microphone: mic && { muted: !!mic.muted, state: mic.state, reason: mic.state === 'unavailable' ? mic.reason : '' },
      participants: room.participants.map(function (person) {
        const own = person.peerId === room.peerId;
        const heard = own ? null : voice?.person(person.peerId) || null;
        return {
          peerId: person.peerId, displayName: person.displayName, role: person.role,
          speaking: own ? !!mic && !mic.muted && mic.level > 0.05 : !!heard?.speaking,
          prompting: own ? mic?.state === 'prompt' : !!heard?.prompting,
          voice: heard && { silenced: !!heard.silenced, volume: heard.volume ?? 1, sameRoom: !!heard.sameRoom }
        };
      })
    };
  }

  function applyAdmin(message) {
    const { waiting, expelled, origins } = message?.payload || {};
    state.admin = { waiting: waiting || [], expelled: expelled || [], origins: origins || {} };
    refresh();
  }

  function connect() {
    const client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (!client || client === state.client || typeof client.onMessage !== 'function') { return; }
    state.client = client;
    state.release = [
      client.onMessage('people-admin', applyAdmin),
      client.onRefused(['participant-kick', 'host-transfer', 'people-new-code', 'people-let-back'], notify)
    ];
  }

  /** The administrators' part is asked for again when this page connects or its person becomes one, and forgotten when they stop being it. */
  function followRole(room) {
    const role = room.localParticipant?.role || '';
    const now = room.localParticipant ? room.peerId + ' ' + role : '';
    if (now !== state.asked) {
      state.asked = now;
      if (role !== 'host' && state.admin?.origins[room.peerId] !== 'local') { state.admin = null; }
      if (now) { state.client.sendMessage('people-request'); }
    }
  }

  /** It opens by itself when somebody else comes in, or wants to, and folds when the person is alone again, with nobody left out. */
  function followPeople(room) {
    const others = Math.max(0, room.participants.length - 1);
    const waitingIds = (state.admin?.waiting || []).map(function (guest) { return guest.id; });
    if ((others && !state.others) || waitingIds.some(function (id) { return !state.waitingIds.includes(id); })) {
      state.folded = false;
      state.first = 0;
    } else if (!others && state.others && !waitingIds.length && !state.admin?.expelled.length) {
      state.folded = true;
    }
    state.others = others;
    state.waitingIds = waitingIds;
  }

  function refresh() {
    if (!state.timer) { return; }
    connect();
    const room = state.client?.getState();
    state.active = !!room?.localParticipant && !state.client.isOfflineExport?.();
    if (state.active) {
      state.lang = root.CodeXRVoiceRuntime?.getState?.().lang === 'es' ? 'es' : 'en';
      followRole(room);
      followPeople(room);
      if (state.confirm?.until < Date.now()) { state.confirm = null; }
      if (state.notice?.until < Date.now()) { state.notice = null; }
      if (state.typing && !common().isImmersiveScene()) { state.typing = null; }
      render();
    }
    screen()?.setSidePanelActive?.(state.active, 'left', state.folded && !state.typing);
  }

  function buildPanel(container, design) {
    state.design = { width: design.width, height: design.height };
    const rows = kit().wholeTurns();
    state.panel = common().createCanvasPanel(container, {
      id: 'codexrPeoplePanel', className: 'codexr-people-panel', width: design.width, height: design.height, onPress: press,
      onWheel: function (turns) { state.first += rows(turns); render(); }
    });
    state.drawnKey = '';
    render();
    return { setShown: function (shown) { design.setInteractive(state.panel.plane, shown); } };
  }

  function mount() {
    if (state.timer || !root.document || !root.AFRAME || !screen()?.setSidePanel) { return false; }
    screen().setSidePanel(buildPanel, 'left');
    state.timer = root.setInterval(refresh, POLL_MS);
    refresh();
    return true;
  }

  function destroy() {
    root.clearInterval?.(state.timer);
    state.release.forEach(function (release) { release(); });
    screen()?.setSidePanelActive?.(false, 'left');
    screen()?.setSidePanel?.(null, 'left');
    state.panel?.dispose();
    Object.assign(state, { timer: null, client: null, release: [], asked: '', admin: null, active: false, panel: null, view: null, drawnKey: '' });
  }

  root.CodeXRPeoplePanelRuntime = {
    mount: mount,
    destroy: destroy,
    getState: function () {
      return {
        mounted: !!state.timer, active: state.active, folded: state.folded, administrator: !!state.admin, title: state.view?.title || '',
        rows: (state.view?.rows || []).map(function (row) { return { title: row.title, detail: row.detail, code: row.big || '' }; }),
        buttons: (state.view?.buttons || []).filter(function (item) { return item.on; }).map(function (item) { return item.id; })
      };
    },
    __testing: { state: state, rowsOf: rowsOf, pageOf: pageOf, viewOf: viewOf, press: press, refresh: refresh }
  };

  if (root.document) {
    if (root.document.readyState === 'loading') { root.document.addEventListener('DOMContentLoaded', mount, { once: true }); }
    else { mount(); }
  }
})(typeof window !== 'undefined' ? window : this);
