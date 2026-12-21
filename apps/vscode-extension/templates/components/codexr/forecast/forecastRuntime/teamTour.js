// == forecastRuntime.js | teamTour (assembled per manifest.json; see COMPONENTS.md) ==
  // The newcomer tour (#1008, TG3 #1011): a guided, narrated walk through the
  // city for someone new to the project. Its script comes from the core
  // (src/core/forecast/forecastTeam.ts: how it started, the main areas and who
  // to ask, the hot spot, what nobody active knows, good first files, the
  // people) in the team history's language; it runs on the Briefing tour's
  // engine (briefingTour.js: flights, caption card, HUD, local-voice
  // narration, hand-back), as its second source. Each stop is presented by a
  // person's ghost, which flies to the stop's buildings and waits there.

  var TEAM_TOUR_TEXT = {
    en: {
      kinds: { intro: 'Welcome', origins: 'Origins', area: 'Area', hotspot: 'Hot spot', orphans: 'Knowledge risk', start: 'First reads', people: 'The team' },
      framing: { building: 'its building', group: 'its files in the city', wide: 'the whole city' },
      stop: function (n, total) { return 'Stop ' + n + ' of ' + total; },
      guide: function (label) { return 'Guide: ' + label; },
      ai: 'AI narrator',
      hud: {
        region: 'Newcomer tour', tag: 'NEWCOMER TOUR',
        back: 'Back', backTitle: 'Previous stop', next: 'Next', nextTitle: 'Next stop',
        stop: 'Stop', stopTitle: 'End the tour and keep the camera here',
        pause: 'Pause', resume: 'Resume',
        narrate: 'Narrate', narrating: 'Narrating', narrateTitle: 'Read each stop aloud with a voice of this computer'
      }
    },
    es: {
      kinds: { intro: 'Bienvenida', origins: 'Origen', area: 'Zona', hotspot: 'Lo más activo', orphans: 'Riesgo de conocimiento', start: 'Primeras lecturas', people: 'El equipo' },
      framing: { building: 'su edificio', group: 'sus archivos en la ciudad', wide: 'toda la ciudad' },
      stop: function (n, total) { return 'Parada ' + n + ' de ' + total; },
      guide: function (label) { return 'Guía: ' + label; },
      ai: 'Narrador IA',
      hud: {
        region: 'Visita guiada', tag: 'VISITA GUIADA',
        back: 'Atrás', backTitle: 'Parada anterior', next: 'Siguiente', nextTitle: 'Parada siguiente',
        stop: 'Parar', stopTitle: 'Termina el recorrido y deja la cámara aquí',
        pause: 'Pausa', resume: 'Seguir',
        narrate: 'Narrar', narrating: 'Narrando', narrateTitle: 'Lee cada parada en voz alta con una voz de este ordenador'
      }
    }
  };
  var TEAM_TOUR_ACCENT = { intro: ACCENT, orphans: '#f59e0b', hotspot: '#f97316', start: '#34d399', people: ACCENT };
  var TEAM_TONE = { accent: ACCENT, warn: '#f59e0b', good: '#34d399' };

  function teamTourLang() {
    var locale = team.data?.tour?.locale;
    return TEAM_TOUR_TEXT[locale] ? locale : pageLanguage();
  }

  /** The tour's stops over the city (pure): paths to buildings, a stop whose buildings are not drawn falls back to a wide shot. */
  function teamTourStops(data, files) {
    if (!data?.tour || !files) { return []; }
    var stops = [];
    data.tour.stops.forEach(function (stop) {
      var indices = [];
      stop.paths.forEach(function (path) {
        var index = cityIndexOf(files, path);
        if (index >= 0 && indices.indexOf(index) < 0) { indices.push(index); }
      });
      var framing = stop.framing;
      if (framing !== 'wide' && !indices.length) {
        // A file the city does not draw (a stale history): skip a building stop, widen a group one.
        if (framing === 'building') { return; }
        framing = 'wide';
      }
      stops.push({ kind: stop.kind, framing: framing, indices: framing === 'wide' ? [] : indices, highlight: indices, item: { id: 'team:' + stop.id }, team: stop });
    });
    return stops.length >= 2 ? stops : [];
  }

  function stopAccent(stop) {
    var data = stop.team;
    if (TEAM_TOUR_ACCENT[data.kind]) { return TEAM_TOUR_ACCENT[data.kind]; }
    return data.guide >= 0 ? ghostColor(ghostOf(data.guide)) : ACCENT;
  }

  /** The caption card of a newcomer-tour stop (pure over the current names): the Briefing tour's card model. */
  function teamTourCardModel(stop, position, total) {
    var words = TEAM_TOUR_TEXT[teamTourLang()];
    var data = stop.team;
    var accent = stopAccent(stop);
    var chips = [{ text: words.kinds[data.kind] || data.kind, color: accent }];
    if (data.guide >= 0) { chips.push({ text: words.guide(personLabel(data.guide)), color: ghostColor(ghostOf(data.guide)) }); }
    if (team.data?.tour?.narrator === 'ai') { chips.push({ text: words.ai, color: '#a78bfa' }); }
    var rows = data.rows.slice(0, TOUR_CARD.maxLabels).map(function (row) {
      var color = row.tone === 'person' && row.author >= 0 ? ghostColor(ghostOf(row.author)) : (TEAM_TONE[row.tone] || ACCENT);
      return { label: fillPeople(row.label), color: color, lines: wrapText(fillPeople(row.text), TOUR_CARD.valueChars, 3) };
    });
    var title = fillPeople(data.title);
    return {
      accent: accent,
      badge: String(position + 1),
      title: compact(title, TOUR_CARD.titleChars),
      subtitle: compact(fillPeople(data.subtitle), TOUR_CARD.subtitleChars),
      chips: chips,
      rows: rows,
      footer: words.stop(position + 1, total) + '  -  ' + words.framing[stop.framing],
      hudTitle: title
    };
  }

  /** What a stop says aloud (pure over the current names). */
  function teamNarrationText(stop, position, total) {
    var words = TEAM_TOUR_TEXT[teamTourLang()];
    return words.stop(position + 1, total) + '. ' + fillPeople(stop.team.narration);
  }

  /** On landing: the stop's guide ghost flies to its buildings (the guide presents the stop). */
  function teamTourLanded(stop) {
    var v = view;
    if (!v?.team || !stop?.team) { return; }
    var guide = stop.team.guide;
    team.follow = guide >= 0 && guide < TEAM.ghosts ? guide : null;
    team.dirty = true;
    var ghost = guide >= 0 ? v.team.ghosts[ghostOf(guide)] : null;
    var target = stop.highlight.length ? eventTarget(v, stop.highlight) : null;
    if (ghost && target) {
      var now = Date.now();
      ghost.author = guide;
      ghost.lastActive = team.clock;
      if (!ghost.pos || !state.motion) {
        ghost.pos = { x: target.x, y: target.y + 0.05, z: target.z };
        ghost.to = null;
      } else {
        ghost.from = { x: ghost.pos.x, y: ghost.pos.y, z: ghost.pos.z };
        ghost.to = { x: target.x, y: target.y + 0.05, z: target.z };
        ghost.t0 = now;
        ghost.glide = TEAM.glideMs * 1.4;
      }
    }
    paintCity(v);
  }

  /** The tour started: the Team layer, the replay paused at today's city. */
  function teamTourStarted() {
    team.playing = false;
    if (state.layer !== 'team') {
      state.layer = 'team';
      state.focusAuthor = null;
    }
    if (view) {
      applyLayer(view);
      seekReplay(view, team.data.end);
    }
  }

  function teamTourEnded() {
    team.follow = null;
    team.dirty = true;
    if (view) { paintCity(view); }
    renderTeamHud();
  }

  /** Starts the newcomer tour (opening the Code forecast first when another mode is on show). */
  function startNewcomerTour() {
    if (!state.active && state.availability === 'enabled') { team.pendingLayer = true; }
    return startTour({ source: 'team' });
  }

  function toggleNewcomerTour() {
    if (tour.active && tour.source === 'team') { return stopTour('stopped'); }
    var result = startNewcomerTour();
    if (result.reason === 'immersive') { setStatus(TOUR_IMMERSIVE_STATUS, false); }
    return result;
  }
