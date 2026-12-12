// == forecastRuntime.js | briefingTour (assembled per manifest.json; see COMPONENTS.md) ==
  // The Briefing tour (#646, docs/briefing/tour.md): the camera walks the
  // city through the Project briefing's top items in order, one caption card
  // per stop. The briefing reaches the scene like the forecast itself: the
  // server writes it next to the dataset (core/server/analysis/
  // forecastBriefing.ts) and names it in the entity (`briefingUrl`). Every
  // move goes through the shared "fly to" (CodeXRCommonRuntime.flyCameraTo,
  // docs/xr/fly-to.md): desktop only, a cut under reduced motion, and any
  // input of the viewer's own ends the tour and leaves them the camera.

  var TOUR = { dwellMs: 6000, maxItems: 8, cardScale: 0.75, wideCardScale: 1.25, progressEveryMs: 60, fadeMs: 380, cloudClearance: 0.07, narrationMaxMs: 20000 };
  var NARRATE_KEY = 'codexr:tour-narrate';
  var TOUR_CARD = { width: 2.4, pad: 0.1, lineStep: 0.078, rowGap: 0.04, maxLines: 10, maxLabels: 5, maxChips: 5, valueChars: 60, titleChars: 30, subtitleChars: 60 };
  var TOUR_FRAMING = {
    building: { elevation: 0.62, margin: 1.45, minDistance: 1.8 },
    group: { elevation: 0.68, margin: 1.35, minDistance: 2.0 },
    // The bounding sphere of a flat city overstates it: under 1 still keeps the table in the picture.
    wide: { elevation: 0.7, margin: 0.8, minDistance: 2.4 }
  };
  var LEVEL_COLOR = { HIGH: '#f97316', MEDIUM: '#f59e0b', LOW: '#38bdf8' };
  var HEALTH_COLOR = { act: '#f97316', watch: '#f59e0b', calm: '#34d399' };
  var SOURCE_COLOR = { forecast: '#60a5fa', knowledge: '#c084fc', smells: '#f472b6', history: '#fbbf24', metrics: '#94a3b8' };
  var TREND_COLOR = { worse: '#f97316', better: '#34d399', same: '#94a3b8' };
  // The tour's own words, English and Spanish (N29). The briefing's texts
  // arrive already in the scene's language (`briefing-<rev>.es.json`, written
  // by forecastBriefing.ts); these are the card's and the HUD's frame around
  // them. Same keys and arities in both (forecastBriefingTour.test.cjs).
  var TOUR_TEXT = {
    en: {
      sources: { forecast: 'forecast', knowledge: 'knowledge', smells: 'smells', history: 'history', metrics: 'metrics' },
      kinds: { file: 'File', cycle: 'Dependency cycle', author: 'Knowledge risk', event: 'History event' },
      levels: { HIGH: 'HIGH', MEDIUM: 'MEDIUM', LOW: 'LOW' },
      framing: { building: 'its building', group: 'its files in the city', wide: 'the whole city' },
      health: { act: 'ACT TODAY', watch: 'KEEP AN EYE', calm: 'CALM' },
      stop: function (n, total) { return 'Stop ' + n + ' of ' + total; },
      planWord: function (kind, count) { return count + ' ' + { file: 'file', cycle: 'cycle', author: 'knowledge risk', event: 'history event' }[kind] + (count === 1 ? '' : 's'); },
      plan: function (stops, plan) { return stops + ' stops: this overview, then ' + plan + '. Say "next" or "stop tour".'; },
      lit: function (count) { return count + (count === 1 ? ' file' : ' files') + ' lit in the city'; },
      briefing: 'Project briefing',
      subtitle: function (name) { return 'Project briefing' + (name ? ' of ' + name : ''); },
      today: 'Today',
      trend: 'Trend',
      tour: 'Tour',
      number: function (rank) { return 'Number ' + rank; },
      hud: {
        region: 'Briefing tour', tag: 'BRIEFING TOUR',
        back: 'Back', backTitle: 'Previous stop', next: 'Next', nextTitle: 'Next stop',
        stop: 'Stop', stopTitle: 'End the tour and keep the camera here',
        pause: 'Pause', resume: 'Resume',
        narrate: 'Narrate', narrating: 'Narrating', narrateTitle: 'Read each stop aloud with a voice of this computer'
      }
    },
    es: {
      sources: { forecast: 'pronóstico', knowledge: 'conocimiento', smells: 'arquitectura', history: 'historial', metrics: 'métricas' },
      kinds: { file: 'Archivo', cycle: 'Ciclo de dependencias', author: 'Riesgo de conocimiento', event: 'Evento del historial' },
      levels: { HIGH: 'ALTO', MEDIUM: 'MEDIO', LOW: 'BAJO' },
      framing: { building: 'su edificio', group: 'sus archivos en la ciudad', wide: 'toda la ciudad' },
      health: { act: 'ACTÚA HOY', watch: 'VIGILAR', calm: 'EN CALMA' },
      stop: function (n, total) { return 'Parada ' + n + ' de ' + total; },
      planWord: function (kind, count) {
        var one = count === 1;
        return count + ' ' + {
          file: one ? 'archivo' : 'archivos',
          cycle: one ? 'ciclo' : 'ciclos',
          author: one ? 'riesgo de conocimiento' : 'riesgos de conocimiento',
          event: one ? 'evento del historial' : 'eventos del historial'
        }[kind];
      },
      plan: function (stops, plan) { return stops + ' paradas: esta vista general y luego ' + plan + '. Di "siguiente" o "termina el recorrido".'; },
      lit: function (count) { return count + (count === 1 ? ' archivo iluminado' : ' archivos iluminados') + ' en la ciudad'; },
      briefing: 'Informe del proyecto',
      subtitle: function (name) { return 'Informe del proyecto' + (name ? ' ' + name : ''); },
      today: 'Hoy',
      trend: 'Tendencia',
      tour: 'Recorrido',
      number: function (rank) { return 'Número ' + rank; },
      hud: {
        region: 'Recorrido del informe', tag: 'RECORRIDO DEL INFORME',
        back: 'Atrás', backTitle: 'Parada anterior', next: 'Siguiente', nextTitle: 'Parada siguiente',
        stop: 'Parar', stopTitle: 'Termina el recorrido y deja la cámara aquí',
        pause: 'Pausa', resume: 'Seguir',
        narrate: 'Narrar', narrating: 'Narrando', narrateTitle: 'Lee cada parada en voz alta con una voz de este equipo'
      }
    }
  };

  /** 'es' for a Spanish locale tag, else 'en' (the briefing core's briefingLocaleOf). */
  function tourLocaleOf(value) {
    return /^es(?:[-_]|$)/i.test(String(value || '')) ? 'es' : 'en';
  }

  /** The tour's language: the briefing's own, else the page's. */
  function tourLang(briefing) {
    return briefing && TOUR_TEXT[briefing.locale] ? briefing.locale : pageLanguage();
  }

  /** The running (or next) tour's language, whichever source it reads. */
  function activeTourLang() {
    return tour.source === 'team' ? teamTourLang() : tourLang(state.briefing);
  }

  /** The HUD's words for the running source. */
  function tourHudWords(lang) {
    return (tour.source === 'team' ? TEAM_TOUR_TEXT : TOUR_TEXT)[lang].hud;
  }

  /** Whether a source has what its tour needs (the briefing, or the team history's script). */
  function tourSourceReady(source) {
    return source === 'team' ? !!(team.data && team.data.tour && team.data.tour.stops.length) : !!state.briefing;
  }

  var tour = {
    active: false,
    // Which tour runs on this engine: the Project briefing, or the newcomer tour of the team history (#1011, teamTour.js).
    source: 'briefing',
    paused: false,
    stops: [],
    index: -1,
    phase: 'idle',
    dwell: 0,
    lastTime: 0,
    lastProgress: 0,
    flightId: 0,
    flights: 0,
    fade: 1,
    speaking: false,
    speakingSince: 0,
    utterance: null,
    spoken: 0,
    narrate: null,
    voices: null,
    endReason: '',
    pose: null,
    // The rig's pose when the tour started: entering a headset session mid-tour puts the viewer back there (#707).
    home: null,
    hud: null,
    listening: false,
    watcher: null,
    // The HUD's top edge last published for the voice answers (syncTourHudTop).
    hudTop: 0
  };

  // ---- The briefing --------------------------------------------------------------

  /** A ProjectBriefing (src/core/briefing/briefingModels.ts) made safe to show, or null. */
  function normalizeBriefing(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) { return null; }
    var kinds = ['file', 'cycle', 'author', 'event'];
    var items = raw.items.filter(function (item) {
      return item && typeof item.id === 'string' && kinds.indexOf(item.kind) >= 0 && typeof item.title === 'string';
    }).map(function (item, index) {
      return {
        id: item.id,
        kind: item.kind,
        rank: Math.max(1, finiteOr(item.rank, index + 1)),
        title: item.title,
        score: finiteOr(item.score, 0),
        level: LEVEL_COLOR[item.level] ? item.level : 'LOW',
        sources: (Array.isArray(item.sources) ? item.sources : []).filter(function (source) { return typeof source === 'string'; }),
        reasons: (Array.isArray(item.reasons) ? item.reasons : []).filter(function (reason) { return reason && typeof reason.text === 'string'; })
          .map(function (reason) { return { source: String(reason.source || ''), label: String(reason.label || ''), text: reason.text }; }),
        advice: typeof item.advice === 'string' ? item.advice : '',
        path: typeof item.path === 'string' && item.path ? item.path : null,
        related: (Array.isArray(item.related) ? item.related : []).filter(function (path) { return typeof path === 'string' && path; })
      };
    });
    var headline = raw.headline && typeof raw.headline === 'object' ? raw.headline : {};
    return {
      locale: TOUR_TEXT[raw.locale] ? raw.locale : null,
      projectName: String(raw.projectName || ''),
      head: typeof raw.head === 'string' && raw.head ? raw.head : null,
      headline: {
        health: HEALTH_COLOR[headline.health] ? headline.health : 'watch',
        title: String(headline.title || ''),
        summary: String(headline.summary || ''),
        // #654's Health-timeline trend, already a sentence in the briefing's language.
        trend: typeof headline.trend === 'string' && headline.trend ? headline.trend : null,
        trendDirection: TREND_COLOR[headline.trendDirection] ? headline.trendDirection : null
      },
      items: items
    };
  }

  function tourPath(value) {
    return String(value || '').replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
  }

  /** The city's index of a briefing path (exact, else one is a folder-suffix of the other), or -1. */
  function cityIndexOf(files, path) {
    var wanted = tourPath(path);
    if (!wanted || !files) { return -1; }
    var suffix = -1;
    for (var i = 0; i < files.length; i += 1) {
      var candidate = tourPath(files[i].path);
      if (candidate === wanted) { return i; }
      if (suffix < 0 && (candidate.slice(-wanted.length - 1) === '/' + wanted || wanted.slice(-candidate.length - 1) === '/' + candidate)) { suffix = i; }
    }
    return suffix;
  }

  /**
   * The stops of a tour (pure): an opening wide shot with the headline, then
   * the briefing's items in rank order. A file is its building (skipped when
   * the city does not draw it); a cycle frames its files in the city, or the
   * whole city when none is drawn; the truck factor and history events are
   * wide shots with their files lit.
   */
  function tourStops(briefing, files) {
    if (!briefing || !briefing.items.length) { return []; }
    var stops = [{ kind: 'intro', item: null, framing: 'wide', indices: [], highlight: [] }];
    briefing.items.slice(0, TOUR.maxItems).forEach(function (item) {
      if (item.kind === 'file') {
        var index = cityIndexOf(files, item.path || item.title);
        if (index >= 0) { stops.push({ kind: 'file', item: item, framing: 'building', indices: [index], highlight: [index] }); }
        return;
      }
      var related = [];
      item.related.concat(item.path ? [item.path] : []).forEach(function (path) {
        var found = cityIndexOf(files, path);
        if (found >= 0 && related.indexOf(found) < 0) { related.push(found); }
      });
      if (item.kind === 'cycle' && related.length) {
        stops.push({ kind: 'cycle', item: item, framing: 'group', indices: related, highlight: related });
        return;
      }
      stops.push({ kind: item.kind, item: item, framing: 'wide', indices: [], highlight: related });
    });
    if (stops.length < 2) { return []; }
    // What the opening card announces: the stops the tour will make (a file
    // the city does not draw has none), not every item of the briefing.
    stops[0].plan = {};
    stops.slice(1).forEach(function (stop) {
      var kind = stop.item.kind;
      stops[0].plan[kind] = (stops[0].plan[kind] || 0) + 1;
    });
    return stops;
  }

  /** "apps/x/src/core/riskReports.ts (storm)" -> "riskReports.ts (storm)": names a card can carry. */
  function shortenPaths(value) {
    return String(value || '').replace(/(?:[\w@.+-]+\/)+([\w@.+-]+)/g, '$1');
  }

  /** Word-wraps to lines of at most `max` characters, `maxLines` at most (the last one ellipsed). */
  function wrapText(value, max, maxLines) {
    var words = String(value || '').split(/\s+/).filter(Boolean);
    var lines = [];
    var line = '';
    for (var i = 0; i < words.length; i += 1) {
      var word = words[i].length > max ? words[i].slice(0, max - 3) + '...' : words[i];
      if (!line) { line = word; continue; }
      if (line.length + 1 + word.length <= max) { line += ' ' + word; continue; }
      lines.push(line);
      line = word;
      if (lines.length === maxLines) { break; }
    }
    if (line && lines.length < maxLines) { lines.push(line); line = ''; }
    if (line || i < words.length) {
      var last = lines[lines.length - 1] || '';
      lines[lines.length - 1] = (last.length > max - 3 ? last.slice(0, max - 3).replace(/\s+\S*$/, '') : last) + '...';
    }
    return lines;
  }

  /** The caption card of a stop (pure): what the card and the HUD print. */
  function tourCardModel(stop, position, total, briefing) {
    var chars = TOUR_CARD.valueChars;
    var words = TOUR_TEXT[tourLang(briefing)];
    var footer = words.stop(position + 1, total) + '  -  ' + words.framing[stop.framing];
    if (stop.kind === 'intro') { return introCardModel(briefing, total, words, footer, stop.plan); }
    var item = stop.item;
    var accent = LEVEL_COLOR[item.level];
    var rows = item.reasons.slice(0, 3).map(function (reason) {
      return { label: reason.label, color: SOURCE_COLOR[reason.source] || ACCENT, lines: wrapText(shortenPaths(reason.text), chars, 2) };
    });
    if (item.advice) { rows.push({ label: words.today, color: accent, lines: wrapText(shortenPaths(item.advice), chars, 2) }); }
    var title = item.kind === 'file' ? shortPath(item.title, TOUR_CARD.titleChars) : compact(item.title, TOUR_CARD.titleChars);
    var subtitle = item.kind === 'file'
      ? (item.title.length > TOUR_CARD.subtitleChars ? '...' + item.title.slice(-(TOUR_CARD.subtitleChars - 3)) : item.title)
      : words.kinds[item.kind] + (stop.highlight.length ? '  -  ' + words.lit(stop.highlight.length) : '');
    return {
      accent: accent,
      badge: '#' + item.rank,
      title: title,
      subtitle: subtitle,
      chips: [{ text: words.levels[item.level] + '  ' + fixed(item.score, 1), color: accent }].concat(item.sources.slice(0, TOUR_CARD.maxChips - 1).map(function (source) {
        return { text: words.sources[source] || source, color: SOURCE_COLOR[source] || ACCENT };
      })),
      rows: rows,
      footer: footer,
      hudTitle: '#' + item.rank + '  ' + (item.kind === 'file' ? shortPath(item.title, 48) : item.title)
    };
  }

  /**
   * The opening card (pure): the headline, #654's health trend when there is
   * one, and the plan. Its stop count is the HUD's and the footer's (the
   * opening included), and `plan` counts the stops that follow it (#911).
   */
  function introCardModel(briefing, total, words, footer, plan) {
    var chars = TOUR_CARD.valueChars;
    var headline = briefing.headline;
    var counts = plan || {};
    if (!plan) { briefing.items.forEach(function (item) { counts[item.kind] = (counts[item.kind] || 0) + 1; }); }
    var planText = ['file', 'cycle', 'author', 'event'].filter(function (kind) { return counts[kind]; }).map(function (kind) {
      return words.planWord(kind, counts[kind]);
    }).join(', ');
    var rows = [{ label: words.today, color: HEALTH_COLOR[headline.health], lines: wrapText(shortenPaths(headline.summary), chars, 3) }];
    if (headline.trend) {
      rows.push({ label: words.trend, color: TREND_COLOR[headline.trendDirection] || TREND_COLOR.same, lines: wrapText(headline.trend, chars, 2) });
    }
    rows.push({ label: words.tour, color: ACCENT, lines: wrapText(words.plan(total, planText), chars, 3) });
    return {
      accent: HEALTH_COLOR[headline.health],
      badge: String(total),
      title: compact(headline.title || words.briefing, TOUR_CARD.titleChars),
      subtitle: compact(words.subtitle(briefing.projectName) + (briefing.head ? '  @ ' + briefing.head : ''), TOUR_CARD.subtitleChars),
      chips: [{ text: words.health[headline.health], color: HEALTH_COLOR[headline.health] }],
      rows: rows,
      footer: footer,
      hudTitle: headline.title || words.briefing
    };
  }

  // ---- The caption card ------------------------------------------------------------

  function flatPlane(width, height, color, opacity, position) {
    return entity('a-plane', {
      position: position || '0 0 0', width: width, height: height,
      material: 'color: ' + color + '; shader: flat' + (opacity < 1 ? '; opacity: ' + opacity + '; transparent: true' : '')
    });
  }

  function buildTourCard(rootEl) {
    var W = TOUR_CARD.width;
    var el = entity('a-entity', { visible: 'false', scale: TOUR.cardScale + ' ' + TOUR.cardScale + ' ' + TOUR.cardScale, 'data-codexr-tour': 'card' });
    var card = {
      el: el,
      border: flatPlane(W + 0.03, 1, ACCENT, 0.75, '0 0 -0.003'),
      back: flatPlane(W, 1, '#0a1322', 0.97),
      topBar: flatPlane(W, 0.028, ACCENT, 1),
      badge: entity('a-circle', { radius: 0.15, material: 'color: ' + ACCENT + '; shader: flat' }),
      badgeText: text('', '0 0 0.004', 1.2, '#0b1220', 'center', 10),
      title: text('', '0 0 0.004', 2.0, '#f8fafc', 'left', TOUR_CARD.titleChars),
      subtitle: text('', '0 0 0.004', 2.0, '#93a7c4', 'left', TOUR_CARD.subtitleChars + 4),
      divider: flatPlane(W - 2 * TOUR_CARD.pad, 0.006, '#1e3a5f', 1),
      track: flatPlane(W - 2 * TOUR_CARD.pad, 0.022, '#1e293b', 1),
      fill: flatPlane(0.001, 0.022, ACCENT, 1),
      footer: text('', '0 0 0.004', W - 2 * TOUR_CARD.pad, '#7c8aa5', 'left', 72),
      chips: [],
      labels: [],
      lines: [],
      height: 1,
      model: null
    };
    [card.border, card.back, card.topBar, card.badge, card.badgeText, card.title, card.subtitle, card.divider, card.track, card.fill, card.footer]
      .forEach(function (node) { el.appendChild(node); });
    for (var c = 0; c < TOUR_CARD.maxChips; c += 1) {
      var chip = { back: flatPlane(0.3, 0.1, ACCENT, 0.22), text: text('', '0 0 0.004', 1.0, '#f8fafc', 'center', 30) };
      el.appendChild(chip.back);
      el.appendChild(chip.text);
      card.chips.push(chip);
    }
    for (var l = 0; l < TOUR_CARD.maxLabels; l += 1) {
      var label = { dot: entity('a-circle', { radius: 0.022, material: 'color: ' + ACCENT + '; shader: flat' }), text: text('', '0 0 0.004', 0.62, '#cbd5e1', 'left', 16) };
      el.appendChild(label.dot);
      el.appendChild(label.text);
      card.labels.push(label);
    }
    var valueWidth = W - 2 * TOUR_CARD.pad - 0.56;
    for (var n = 0; n < TOUR_CARD.maxLines; n += 1) {
      var line = text('', '0 0 0.004', valueWidth, '#e2e8f0', 'left', TOUR_CARD.valueChars);
      el.appendChild(line);
      card.lines.push(line);
    }
    rootEl.appendChild(el);
    // The stem from a building's roof up to the card: which building the card is about.
    card.stem = entity('a-entity', { visible: 'false', 'data-codexr-tour': 'stem' });
    card.stemLine = entity('a-cylinder', { radius: 0.006, height: 1, 'segments-radial': 6, material: 'color: ' + ACCENT + '; shader: flat; opacity: 0.85; transparent: true' });
    card.stemCap = entity('a-sphere', { radius: 0.022, 'segments-width': 10, 'segments-height': 8, material: 'color: ' + ACCENT + '; shader: flat' });
    card.stem.appendChild(card.stemLine);
    card.stem.appendChild(card.stemCap);
    rootEl.appendChild(card.stem);
    return card;
  }

  function fillTourCard(card, model) {
    var W = TOUR_CARD.width;
    var left = -W / 2 + TOUR_CARD.pad;
    var rows = [];
    var budget = TOUR_CARD.maxLines;
    model.rows.slice(0, TOUR_CARD.maxLabels).forEach(function (row) {
      if (budget <= 0) { return; }
      var lines = row.lines.slice(0, budget);
      budget -= lines.length;
      rows.push({ label: row.label, color: row.color, lines: lines });
    });
    var lineCount = rows.reduce(function (sum, row) { return sum + row.lines.length; }, 0);
    var height = 0.74 + lineCount * TOUR_CARD.lineStep + rows.length * TOUR_CARD.rowGap + 0.24;
    var top = height / 2;
    card.height = height;
    card.model = model;
    card.border.setAttribute('height', height + 0.03);
    card.border.setAttribute('material', 'color', model.accent);
    card.back.setAttribute('height', height);
    card.topBar.setAttribute('position', '0 ' + (top - 0.014) + ' 0.002');
    card.topBar.setAttribute('material', 'color', model.accent);
    card.badge.setAttribute('position', (left + 0.15) + ' ' + (top - 0.24) + ' 0.003');
    card.badge.setAttribute('material', 'color', model.accent);
    card.badgeText.setAttribute('position', (left + 0.15) + ' ' + (top - 0.24) + ' 0.005');
    setText(card.badgeText, sceneText(model.badge));
    card.title.setAttribute('position', (left + 0.38) + ' ' + (top - 0.19) + ' 0.004');
    card.subtitle.setAttribute('position', (left + 0.38) + ' ' + (top - 0.32) + ' 0.004');
    setText(card.title, sceneText(model.title));
    setText(card.subtitle, sceneText(model.subtitle));
    var x = left;
    card.chips.forEach(function (chip, i) {
      var entry = model.chips[i];
      setNodeVisible(chip.back, !!entry);
      setNodeVisible(chip.text, !!entry);
      if (!entry) { return; }
      var chipText = sceneText(entry.text);
      var width = chipText.length * 0.034 + 0.12;
      var y = top - 0.5;
      chip.back.setAttribute('width', width);
      chip.back.setAttribute('position', (x + width / 2) + ' ' + y + ' 0.002');
      chip.back.setAttribute('material', 'color', entry.color);
      chip.text.setAttribute('position', (x + width / 2) + ' ' + y + ' 0.004');
      setText(chip.text, chipText, i === 0 ? '#ffffff' : '#e2e8f0');
      x += width + 0.05;
    });
    card.divider.setAttribute('position', '0 ' + (top - 0.6) + ' 0.002');
    var y = top - 0.7;
    var lineIndex = 0;
    card.labels.forEach(function (label, i) {
      var row = rows[i];
      setNodeVisible(label.dot, !!row);
      setNodeVisible(label.text, !!row);
      if (!row) { return; }
      label.dot.setAttribute('position', (left + 0.022) + ' ' + y + ' 0.004');
      label.dot.setAttribute('material', 'color', row.color);
      label.text.setAttribute('position', (left + 0.07) + ' ' + y + ' 0.004');
      setText(label.text, sceneText(compact(row.label, 14)), row.color);
      row.lines.forEach(function (value, n) {
        var line = card.lines[lineIndex++];
        line.setAttribute('position', (left + 0.56) + ' ' + (y - n * TOUR_CARD.lineStep) + ' 0.004');
        setText(line, sceneText(value));
        setNodeVisible(line, true);
      });
      y -= row.lines.length * TOUR_CARD.lineStep + TOUR_CARD.rowGap;
    });
    for (; lineIndex < card.lines.length; lineIndex += 1) { setNodeVisible(card.lines[lineIndex], false); }
    var bottom = -top;
    card.footer.setAttribute('position', left + ' ' + (bottom + 0.15) + ' 0.004');
    setText(card.footer, sceneText(model.footer));
    card.track.setAttribute('position', '0 ' + (bottom + 0.06) + ' 0.003');
    card.fill.setAttribute('material', 'color', model.accent);
    setTourProgress(card, 0);
  }

  function setTourProgress(card, progress) {
    if (!card) { return; }
    var full = TOUR_CARD.width - 2 * TOUR_CARD.pad;
    var width = Math.max(0.001, full * Math.max(0, Math.min(1, progress)));
    card.fill.setAttribute('width', width);
    card.fill.setAttribute('position', (-full / 2 + width / 2) + ' ' + (-card.height / 2 + 0.06) + ' 0.004');
  }

  function tourCard(v) {
    if (!v.tourCard) {
      v.tourCard = buildTourCard(refs.root);
      v.overlayEls.push(v.tourCard.el, v.tourCard.stem);
    }
    return v.tourCard;
  }

  // ---- Where each stop looks ---------------------------------------------------------

  function unionBounds(a, b) {
    if (!a) { return b; }
    if (!b) { return a; }
    return {
      minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ),
      maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ)
    };
  }

  function cityWorldBounds(v) {
    var bounds = null;
    // The whole table top: the corners of the city box, at street and roof level.
    var T = three();
    if (!T || !v.group) { return null; }
    v.group.updateMatrixWorld?.(true);
    var point = new T.Vector3();
    for (var i = 0; i < 8; i += 1) {
      point.set((i & 1 ? 0.5 : -0.5) * CITY.width, i & 2 ? CITY.maxHeight : 0, (i & 4 ? 0.5 : -0.5) * CITY.depth);
      v.group.localToWorld(point);
      bounds = unionBounds(bounds, { minX: point.x, minY: point.y, minZ: point.z, maxX: point.x, maxY: point.y, maxZ: point.z });
    }
    return bounds;
  }

  function stopTargetBounds(v, stop) {
    if (stop.framing === 'wide') { return cityWorldBounds(v); }
    var bounds = null;
    stop.indices.forEach(function (index) { bounds = unionBounds(bounds, buildingWorldBounds(v, index)); });
    // A building among its neighbours: a little of the street around it.
    if (bounds && stop.framing === 'building') {
      bounds = { minX: bounds.minX - 0.18, minY: bounds.minY, minZ: bounds.minZ - 0.18, maxX: bounds.maxX + 0.18, maxY: bounds.maxY, maxZ: bounds.maxZ + 0.18 };
    }
    return bounds;
  }

  /** Puts the card over the stop (root coordinates) and returns its world bounds. */
  function placeTourCard(v, stop, card) {
    var scale = stop.framing === 'wide' ? TOUR.wideCardScale : TOUR.cardScale;
    card.el.setAttribute('scale', scale + ' ' + scale + ' ' + scale);
    card.el.object3D?.scale?.set?.(scale, scale, scale);
    var x = 0;
    var z = CITY.z - CITY.depth * 0.12;
    var roof = CITY.maxHeight + 0.35;
    if (stop.indices.length) {
      var sx = 0;
      var sz = 0;
      roof = 0;
      stop.indices.forEach(function (index) {
        var top = buildingTop(v, index);
        sx += top.x;
        sz += top.z;
        roof = Math.max(roof, top.y);
      });
      x = sx / stop.indices.length;
      z = CITY.z + sz / stop.indices.length;
      roof += 0.42;
    }
    // Above every cloud: a puff between the camera (higher up, looking down) and the card would
    // otherwise cover its footer. The stem grows to match. (The Knowledge layer shows no weather.)
    if (state.layer === 'weather') { roof = Math.max(roof, cloudTop(v) + TOUR.cloudClearance); }
    var half = (TOUR_CARD.width * scale) / 2;
    x = Math.max(-CITY.width / 2 + half, Math.min(CITY.width / 2 - half, x));
    var y = roof + (card.height * scale) / 2;
    card.el.setAttribute('position', x + ' ' + y + ' ' + z);
    // Through the shared overlay placer too (#651), so a hovered or pinned
    // file card steps aside from it. The banner is down during a tour, so the
    // caption card keeps the spot the camera framed. Re-added per stop, so an
    // offset found for the last stop does not carry over to this one.
    var placer = overlayPlacer(v);
    if (placer?.has?.('tour')) { placer.remove('tour'); }
    placeOverlay(v, 'tour', card.el, { width: TOUR_CARD.width * scale + 0.02, height: card.height * scale + 0.02, priority: OVERLAY_PRIORITY.tour }, { x: x, y: y, z: z });
    var single = stop.indices.length === 1 ? buildingTop(v, stop.indices[0]) : null;
    card.stemWanted = !!single;
    setNodeVisible(card.stem, false);
    if (single) {
      var length = Math.max(0.01, roof - single.y);
      card.stem.setAttribute('position', single.x + ' ' + single.y + ' ' + (CITY.z + single.z));
      card.stemLine.setAttribute('height', length);
      card.stemLine.setAttribute('position', '0 ' + (length / 2) + ' 0');
      card.stemLine.setAttribute('material', 'color', card.model ? card.model.accent : ACCENT);
      card.stemCap.setAttribute('material', 'color', card.model ? card.model.accent : ACCENT);
    }
    card.el.object3D?.position?.set?.(x, y, z);
    var T = three();
    if (!T || !refs.root?.object3D) { return null; }
    refs.root.object3D.updateMatrixWorld?.(true);
    var center = refs.root.object3D.localToWorld(new T.Vector3(x, y, z));
    var halfH = (card.height * scale) / 2;
    // Its yaw turns to the camera: wide enough on both x and z for any heading.
    return { minX: center.x - half, minY: center.y - halfH, minZ: center.z - half * 0.6, maxX: center.x + half, maxY: center.y + halfH, maxZ: center.z + half * 0.6 };
  }

  /** The highest cloud top of the city (root coordinates; the city group only shifts z), with the bob. */
  function cloudTop(v) {
    if (v.cloudTopY === undefined) {
      var top = 0;
      (v.weather?.puffs || []).forEach(function (puff) {
        top = Math.max(top, puff.cell.y + puff.dy + puff.scale * 0.62 + 0.01);
      });
      v.cloudTopY = top;
    }
    return v.cloudTopY;
  }

  /**
   * The card's opacity, 0..1, on every material under it (planes and MSDF
   * text alike), against each material's own opacity: it fades in when the
   * camera lands, never before.
   */
  function setCardAlpha(card, alpha) {
    if (!card) { return; }
    [card.el, card.stem].forEach(function (node) {
      node?.object3D?.traverse?.(function (object) {
        var materials = Array.isArray(object.material) ? object.material : (object.material ? [object.material] : []);
        materials.forEach(function (material) {
          var uniform = material.uniforms?.opacity;
          if (material.userData.codexrTourBase === undefined) {
            material.userData.codexrTourBase = uniform ? uniform.value : material.opacity;
          }
          if (!material.transparent) {
            material.transparent = true;
            material.needsUpdate = true;
          }
          if (uniform) { uniform.value = material.userData.codexrTourBase * alpha; } else { material.opacity = material.userData.codexrTourBase * alpha; }
        });
      });
    });
    card.alpha = alpha;
  }

  function faceTourCard(v) {
    var card = v?.tourCard;
    if (card) { root.CodeXRCommonRuntime?.faceCameraYaw?.(card.el, sceneEl()); }
  }

  // ---- The tour ------------------------------------------------------------------------

  function tourRig() {
    return root.CodeXRCommonRuntime?.cameraRig?.(sceneEl()) || null;
  }

  /** The rig's pose as numbers, to tell the viewer's own moves during a stop. */
  function readTourPose() {
    var rig = tourRig();
    if (!rig?.body?.object3D) { return null; }
    var body = rig.body.object3D;
    var pose = [body.position.x, body.position.y, body.position.z, body.rotation.x, body.rotation.y];
    if (rig.look) { pose.push(rig.look.pitchObject.rotation.x, rig.look.yawObject.rotation.y); }
    return pose;
  }

  function poseMoved(a, b) {
    if (!a || !b || a.length !== b.length) { return false; }
    for (var i = 0; i < a.length; i += 1) {
      if (Math.abs(a[i] - b[i]) > 1e-3) { return true; }
    }
    return false;
  }

  /** The viewer's own input (a movement key, the wheel, a drag, enter-vr) ends the tour: the shared detector. */
  function bindTourInput() {
    var scene = sceneEl();
    if (tour.listening) { return; }
    tour.watcher = common()?.watchViewerTakeover?.(scene, {
      active: function () { return tour.active; },
      onTakeover: function (reason) { stopTour(reason); }
    }) || null;
    tour.listening = !!tour.watcher;
  }

  function unbindTourInput() {
    if (!tour.listening) { return; }
    tour.listening = false;
    tour.watcher?.unbind();
    tour.watcher = null;
  }

  function setTourHighlight(v, indices) {
    if (!v) { return; }
    var map = null;
    (indices || []).forEach(function (index) { map = map || {}; map[index] = true; });
    v.tourHighlight = map;
    paintCity(v);
  }

  /**
   * Starts the tour; switches to the Code forecast first when another mode is
   * on the table. `options.source` 'team' runs the newcomer tour (#1011)
   * instead of the Project briefing.
   */
  function startTour(options) {
    var source = options?.source === 'team' ? 'team' : 'briefing';
    var common = root.CodeXRCommonRuntime;
    if (common?.isImmersiveScene?.(sceneEl())) {
      // Refused, never deferred: a tour asked for in a headset must not start by itself after exit.
      state.tourPending = false;
      return { started: false, reason: 'immersive' };
    }
    if (!state.active) {
      if (state.availability !== 'enabled') { return { started: false, reason: 'unavailable' }; }
      state.tourPending = source;
      selectMode();
      return { started: false, reason: 'opening', pending: true };
    }
    if (!view || !tourSourceReady(source)) {
      // The city or its briefing is still on its way: the tour starts when both are here.
      state.tourPending = source;
      var missing = source === 'team' ? 'no-team' : 'no-briefing';
      return { started: false, reason: tourSourceReady(source) ? 'loading' : missing, pending: true };
    }
    if (typeof common?.flyCameraTo !== 'function') { return { started: false, reason: 'no-camera' }; }
    var stops = source === 'team' ? teamTourStops(team.data, view.files) : tourStops(state.briefing, view.files);
    if (!stops.length) { return { started: false, reason: 'empty' }; }
    state.tourPending = false;
    // A restart keeps the pose from before the first tour, not a stop's shot.
    var home = tour.active ? tour.home : (common.readRigPose?.() || null);
    if (tour.active) { stopTour('restarted'); }
    tour.home = home;
    tour.source = source;
    tour.active = true;
    tour.paused = false;
    tour.stops = stops;
    tour.endReason = '';
    state.touring = true;
    if (source === 'team') { teamTourStarted(); }
    applyLayer(view);
    tourCard(view);
    bindTourInput();
    goToStop(0);
    return { started: tour.active, stops: stops.length };
  }

  function maybeStartPendingTour() {
    var source = state.tourPending === 'team' ? 'team' : 'briefing';
    if (state.tourPending && state.active && view && tourSourceReady(source)) { startTour({ source: source }); }
  }

  function goToStop(index) {
    if (!tour.active || !view) { return; }
    if (index >= tour.stops.length) { stopTour('finished'); return; }
    tour.index = Math.max(0, index);
    tour.dwell = 0;
    tour.pose = null;
    tour.phase = 'flying';
    var stop = tour.stops[tour.index];
    var card = tourCard(view);
    setTourHighlight(view, stop.highlight);
    fillTourCard(card, tour.source === 'team'
      ? teamTourCardModel(stop, tour.index, tour.stops.length)
      : tourCardModel(stop, tour.index, tour.stops.length, state.briefing));
    var cardBounds = placeTourCard(view, stop, card);
    // The card waits for the camera: hidden in flight, faded in on landing.
    stopNarration();
    setNodeVisible(card.el, false);
    tour.fade = 0;
    var bounds = unionBounds(stopTargetBounds(view, stop), cardBounds);
    var id = ++tour.flightId;
    tour.flights += 1;
    renderTourHud();
    renderPanel();
    var result = root.CodeXRCommonRuntime.flyCameraTo(bounds, Object.assign({
      label: 'briefing:' + (stop.item ? stop.item.id : 'intro'),
      reduced: !state.motion ? true : undefined,
      onEnd: function (reason) { onTourFlightEnd(id, reason); }
    }, TOUR_FRAMING[stop.framing]));
    if (!result || !result.flown) {
      if (result?.reason === 'immersive') { stopTour('immersive'); return; }
      // Nothing to move (no camera): the stop still shows its card for its time.
      landTourStop();
    }
    // The card turns to where the camera is going (a cut is there already).
    if (tour.active && tour.phase === 'flying') {
      var goal = root.CodeXRCommonRuntime.getCameraFlightState?.()?.goal;
      var T = three();
      if (goal && T && card.el.object3D && refs.root?.object3D) {
        var eye = refs.root.object3D.worldToLocal(new T.Vector3(goal.px, goal.py, goal.pz));
        var p = card.el.object3D.position;
        card.el.object3D.rotation.set(0, Math.atan2(eye.x - p.x, eye.z - p.z), 0);
      }
    }
  }

  function landTourStop() {
    if (!tour.active) { return; }
    var stop = tour.stops[tour.index];
    tour.phase = 'dwell';
    tour.dwell = 0;
    tour.lastTime = 0;
    var card = view?.tourCard;
    if (card) {
      setNodeVisible(card.el, true);
      setNodeVisible(card.stem, !!card.stemWanted);
      // Reduced motion: no fade, the card is simply there.
      tour.fade = state.motion ? 0 : 1;
      setCardAlpha(card, tour.fade);
    }
    faceTourCard(view);
    tour.pose = readTourPose();
    narrateStop();
    if (tour.source === 'team') { teamTourLanded(stop); }
    renderTourHud();
  }

  function onTourFlightEnd(id, reason) {
    if (!tour.active) { return; }
    if (reason === 'replaced') {
      // Our own next flight replaces this one with a newer id; anyone else's ends the tour.
      if (id === tour.flightId) { stopTour('replaced'); }
      return;
    }
    if (id !== tour.flightId) { return; }
    if (reason === 'landed' || reason === 'cut') { landTourStop(); return; }
    stopTour(reason || 'cancelled');
  }

  /**
   * Ends the tour: the camera stays where it is (the viewer has it), the card
   * and the light go. Ended by a headset session, the rig goes back to where
   * the tour found it: a stop's shot can hang over the city, and the
   * immersive rig keeps the pose a session starts from as the one to restore
   * on exit (#707).
   */
  function stopTour(reason) {
    if (!tour.active) {
      state.tourPending = false;
      return false;
    }
    tour.active = false;
    state.touring = false;
    tour.paused = false;
    tour.phase = 'idle';
    tour.endReason = reason || 'stopped';
    tour.pose = null;
    tour.flightId += 1;
    state.tourPending = false;
    var home = tour.home;
    tour.home = null;
    var common = root.CodeXRCommonRuntime;
    var flight = common?.getCameraFlightState?.();
    if (flight?.active && String(flight.label || '').indexOf('briefing:') === 0) { common.cancelCameraFlight?.(); }
    if (reason === 'immersive' && home) { common?.restoreRigPose?.(home); }
    unbindTourInput();
    stopNarration();
    if (view) {
      setTourHighlight(view, null);
      if (view.tourCard) {
        setNodeVisible(view.tourCard.el, false);
        setNodeVisible(view.tourCard.stem, false);
      }
      if (view.placer?.has?.('tour')) { view.placer.remove('tour'); }
      applyLayer(view);
    }
    if (tour.source === 'team') { teamTourEnded(); }
    renderTourHud();
    renderPanel();
    return true;
  }

  function pauseTour() {
    if (!tour.active) { return false; }
    tour.paused = true;
    if (tour.speaking) { try { speech()?.pause(); } catch { /* not pausable */ } }
    renderTourHud();
    return true;
  }

  function resumeTour() {
    if (!tour.active) { return false; }
    tour.paused = false;
    tour.lastTime = 0;
    if (tour.speaking) { try { speech()?.resume(); } catch { /* not resumable */ } }
    renderTourHud();
    return true;
  }

  function nextStop() {
    if (!tour.active) { return false; }
    goToStop(tour.index + 1);
    return true;
  }

  function previousStop() {
    if (!tour.active) { return false; }
    goToStop(Math.max(0, tour.index - 1));
    return true;
  }

  /** One frame (from the city's tick): the dwell clock, the progress bar and the hand-back. */
  function tickTour(timeMs) {
    if (!tour.active || !view) { return; }
    syncTourHudTop();
    if (root.CodeXRCommonRuntime?.isImmersiveScene?.(sceneEl())) { stopTour('immersive'); return; }
    if (tour.phase !== 'dwell') { return; }
    if (poseMoved(tour.pose, readTourPose())) { stopTour('manual'); return; }
    var clock = Number.isFinite(timeMs) ? timeMs : 0;
    var dt = tour.lastTime ? Math.max(0, Math.min(100, clock - tour.lastTime)) : 0;
    tour.lastTime = clock;
    if (tour.fade < 1) {
      tour.fade = Math.min(1, tour.fade + dt / TOUR.fadeMs);
      setCardAlpha(view.tourCard, tour.fade);
    }
    if (tour.paused) { return; }
    tour.dwell += dt;
    // A stop being read aloud waits for its sentence (never past narrationMaxMs).
    var narrating = tour.speaking && Date.now() - tour.speakingSince < TOUR.narrationMaxMs;
    if (tour.dwell >= TOUR.dwellMs && !narrating) { nextStop(); return; }
    if (clock - tour.lastProgress >= TOUR.progressEveryMs) {
      tour.lastProgress = clock;
      var progress = tour.dwell / TOUR.dwellMs;
      setTourProgress(view.tourCard, progress);
      if (tour.hud) { tour.hud.bar.style.width = (progress * 100).toFixed(1) + '%'; }
    }
  }

  function getTourState() {
    var stop = tour.active ? tour.stops[tour.index] : null;
    return {
      active: tour.active,
      paused: tour.paused,
      phase: tour.phase,
      index: tour.active ? tour.index : -1,
      total: tour.active ? tour.stops.length : 0,
      kind: stop ? stop.kind : null,
      framing: stop ? stop.framing : null,
      itemId: stop?.item ? stop.item.id : null,
      source: tour.source,
      title: stop && view?.tourCard?.model ? view.tourCard.model.hudTitle : '',
      highlighted: stop ? stop.highlight.length : 0,
      indices: stop ? stop.indices.slice() : [],
      card: !!(tour.active && view?.tourCard?.el?.object3D?.visible),
      cardAlpha: tour.active && view?.tourCard ? Number((view.tourCard.alpha ?? 0).toFixed(3)) : 0,
      narrate: narrationEnabled(),
      narrationAvailable: localVoices().length > 0,
      speaking: tour.speaking,
      spoken: tour.spoken,
      dwell: Math.round(tour.dwell),
      flights: tour.flights,
      endReason: tour.endReason,
      pending: !!state.tourPending,
      briefingItems: state.briefing ? state.briefing.items.length : 0,
      locale: tour.source === 'team' ? (team.data ? teamTourLang() : null) : (state.briefing ? tourLang(state.briefing) : null),
      guide: stop?.team ? stop.team.guide : null
    };
  }

  // ---- Narration (optional; local voices only) ---------------------------------------
  // Off by default, remembered per browser. The browser's own speechSynthesis
  // with voices that run on this machine (localService), never a network
  // voice: with no local voice the toggle is not offered at all.

  function speech() {
    var synth = root.speechSynthesis;
    return synth && typeof synth.speak === 'function' && typeof root.SpeechSynthesisUtterance === 'function' ? synth : null;
  }

  function allVoices() {
    try { return Array.prototype.slice.call(speech()?.getVoices?.() || []); } catch { return []; }
  }

  function localVoices() {
    return allVoices().filter(function (voice) { return voice && voice.localService === true; });
  }

  function pageLanguage() {
    return tourLocaleOf(doc()?.documentElement?.lang || root.navigator?.language || 'en');
  }

  /** The local voice for `lang` (else a local English one, else any local one); null when none is local (pure). */
  function pickNarrationVoice(voices, lang) {
    var local = (voices || []).filter(function (voice) { return voice && voice.localService === true; });
    var match = function (prefix) { return local.find(function (voice) { return String(voice.lang || '').toLowerCase().indexOf(prefix) === 0; }) || null; };
    return match(lang) || match('en') || local[0] || null;
  }

  /** What a stop says (pure): its place in the tour, its title and its first reason. */
  function narrationText(stop, position, total, briefing, lang) {
    var words = TOUR_TEXT[lang] || TOUR_TEXT.en;
    var sentence = function (text) { var clean = String(text || '').trim().replace(/[.\s]+$/, ''); return clean ? clean + '.' : ''; };
    var head = words.stop(position + 1, total) + '.';
    if (stop.kind === 'intro') {
      return [head, sentence(briefing.headline.title), sentence(shortenPaths(briefing.headline.summary))].filter(Boolean).join(' ');
    }
    var item = stop.item;
    var title = item.kind === 'file' ? String(item.title).split('/').pop() : item.title;
    var reason = item.reasons[0] ? sentence(shortenPaths(item.reasons[0].text)) : '';
    return [head, sentence(words.number(item.rank) + ': ' + title), reason].filter(Boolean).join(' ');
  }

  function narrationEnabled() {
    if (tour.narrate === null) {
      try { tour.narrate = root.localStorage?.getItem?.(NARRATE_KEY) === '1'; } catch { tour.narrate = false; }
    }
    return !!tour.narrate && localVoices().length > 0;
  }

  function setNarration(on) {
    tour.narrate = !!on;
    try { root.localStorage?.setItem?.(NARRATE_KEY, on ? '1' : '0'); } catch { /* private mode: for this visit only */ }
    if (!on) { stopNarration(); } else if (tour.active && tour.phase === 'dwell') { narrateStop(); }
    renderTourHud();
    return narrationEnabled();
  }

  function narrateStop() {
    var synth = speech();
    var stop = tour.stops[tour.index];
    if (!synth || !stop || !narrationEnabled()) { return; }
    // The language the briefing was written in: a Spanish voice for the Spanish file.
    var lang = activeTourLang();
    var voice = pickNarrationVoice(localVoices(), lang);
    if (!voice) { return; }
    stopNarration();
    var spoken = tour.source === 'team' ? teamNarrationText(stop, tour.index, tour.stops.length) : narrationText(stop, tour.index, tour.stops.length, state.briefing, lang);
    var utterance = new root.SpeechSynthesisUtterance(spoken);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    var done = function () {
      if (tour.utterance !== utterance) { return; }
      tour.utterance = null;
      tour.speaking = false;
    };
    utterance.onend = done;
    utterance.onerror = done;
    tour.utterance = utterance;
    tour.speaking = true;
    tour.speakingSince = Date.now();
    tour.spoken = (tour.spoken || 0) + 1;
    synth.speak(utterance);
  }

  function stopNarration() {
    if (!tour.utterance) { return; }
    tour.utterance = null;
    tour.speaking = false;
    try { speech()?.cancel(); } catch { /* nothing to cancel */ }
  }

  // ---- The desktop HUD -------------------------------------------------------------------

  var TOUR_HUD_STYLE = [
    // Clear of the bottom corners: the voice microphone and language chip on the
    // left, the enter-VR button on the right (the title ellipsises first).
    '.cxt-hud{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:9000;display:none;min-width:min(620px,calc(100vw - 300px));max-width:calc(100vw - 300px);',
    'background:rgba(8,15,28,.92);border:1px solid rgba(148,163,184,.28);border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.45);',
    'font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#e2e8f0;overflow:hidden;pointer-events:auto}',
    '.cxt-hud[data-shown="true"]{display:block}',
    // The voice command box ("/", codexr/voice hud.js) opens at the same bottom-centre
    // spot and stays open after a command such as "start the briefing": the HUD
    // steps up over it instead of hiding Back / Pause / Next / Stop underneath.
    // A narrow scene (the IDE's pane beside the editor) has no room between the
    // corners: the HUD takes the width and sits above the corner buttons.
    '@media (max-width:960px){.cxt-hud{bottom:84px;min-width:0;max-width:calc(100vw - 32px)}}',
    // Too narrow for one line (the IDE's pane is 275-560 px): the buttons wrap
    // and the stop's title takes a line of its own, last, instead of being
    // squeezed beside the tag down to "#." (night audit r2). `.cxt-row .cxt-title`
    // outranks the base `.cxt-title{flex:1}` declared after this query.
    '@media (max-width:720px){.cxt-hud{width:calc(100vw - 32px)}.cxt-row{flex-wrap:wrap;row-gap:8px}.cxt-row .cxt-title{order:1;flex-basis:100%}}',
    'body:has([data-codexr-voice="command-box"][data-shown="true"]) .cxt-hud{bottom:108px}',
    // Narrow, the open box sits above the microphone row (hud.js): the HUD goes above it.
    '@media (max-width:600px){body:has([data-codexr-voice="command-box"][data-shown="true"]) .cxt-hud{bottom:162px}}',
    // At the IDE's 320-400 px minimum the box's text wraps and it grows ~16 px taller.
    '@media (max-width:400px){body:has([data-codexr-voice="command-box"][data-shown="true"]) .cxt-hud{bottom:178px}}',
    // The voice answers (toasts, captions, the AI card) stack up from the
    // microphone row, 68 px from the bottom: while the HUD is up they start
    // above it (--codexr-tour-hud-top, its top edge from the bottom, kept by
    // syncTourHudTop) instead of covering its buttons (#924). A window too short for
    // both keeps the answers on screen (room for about two of them).
    'body:has(.cxt-hud[data-shown="true"]) [data-codexr-voice="hud"] .cxv-row{margin-top:max(0px,min(calc(var(--codexr-tour-hud-top,0px) - 68px),calc(100vh - 216px)))}',
    '.cxt-row{display:flex;align-items:center;gap:12px;padding:10px 12px 10px 16px}',
    '.cxt-tag{font:600 11px/1 ui-monospace,monospace;letter-spacing:.14em;color:#94a3b8;white-space:nowrap}',
    '.cxt-tag b{color:#f8fafc;margin-left:6px;letter-spacing:.04em}',
    '.cxt-dot{width:10px;height:10px;border-radius:50%;flex:none}',
    '.cxt-title{flex:1;min-width:0;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.cxt-hud button{font:600 12px/1 "Segoe UI",system-ui,sans-serif;color:#e2e8f0;background:#1e293b;border:1px solid rgba(148,163,184,.35);border-radius:8px;padding:8px 11px;cursor:pointer}',
    '.cxt-hud button:hover{background:#334155}',
    '.cxt-hud button[aria-pressed="true"]{background:#0369a1;border-color:#38bdf8}',
    '.cxt-track{height:3px;background:rgba(51,65,85,.7)}',
    '.cxt-bar{height:3px;width:0;background:' + ACCENT + '}'
  ].join('');

  function ensureTourHud() {
    // One HUD per source: the newcomer tour's has its own title and language.
    if (tour.hud && tour.hud.source !== tour.source) { removeTourHud(); }
    if (tour.hud || !doc()?.body) { return tour.hud; }
    var d = doc();
    if (!d.getElementById('codexr-tour-style')) {
      var style = d.createElement('style');
      style.id = 'codexr-tour-style';
      style.textContent = TOUR_HUD_STYLE;
      d.head?.appendChild(style);
    }
    var hud = d.createElement('div');
    hud.className = 'cxt-hud';
    hud.setAttribute('data-codexr-tour', 'hud');
    hud.setAttribute('role', 'region');
    var hudLang = activeTourLang();
    var words = tourHudWords(hudLang);
    hud.setAttribute('aria-label', words.region);
    hud.setAttribute('lang', hudLang);
    hud.setAttribute('data-tour-source', tour.source);
    // Every string is a TOUR_TEXT constant: nothing from the briefing goes through innerHTML.
    hud.innerHTML = '<div class="cxt-row"><span class="cxt-dot"></span><span class="cxt-tag">' + words.tag + '<b></b></span>'
      + '<span class="cxt-title"></span>'
      + '<button type="button" data-tour-action="previous" title="' + words.backTitle + '">' + words.back + '</button>'
      + '<button type="button" data-tour-action="pause"></button>'
      + '<button type="button" data-tour-action="next" title="' + words.nextTitle + '">' + words.next + '</button>'
      + '<button type="button" data-tour-action="stop" title="' + words.stopTitle + '">' + words.stop + '</button>'
      + '<button type="button" data-tour-action="narrate" aria-pressed="false" title="' + words.narrateTitle + '">' + words.narrate + '</button></div>'
      + '<div class="cxt-track"><div class="cxt-bar"></div></div>';
    hud.addEventListener('click', function (event) {
      var action = event.target?.getAttribute?.('data-tour-action');
      if (action === 'previous') { previousStop(); }
      if (action === 'next') { nextStop(); }
      if (action === 'stop') { stopTour('stopped'); }
      if (action === 'pause') { if (tour.paused) { resumeTour(); } else { pauseTour(); } }
      if (action === 'narrate') { setNarration(!narrationEnabled()); }
    });
    // Voices often arrive after the page: offer the toggle once a local one shows up.
    var synth = speech();
    if (synth?.addEventListener) { synth.addEventListener('voiceschanged', renderTourHud); }
    d.body.appendChild(hud);
    tour.hud = {
      el: hud,
      dot: hud.querySelector('.cxt-dot'),
      count: hud.querySelector('.cxt-tag b'),
      title: hud.querySelector('.cxt-title'),
      pause: hud.querySelector('[data-tour-action="pause"]'),
      narrate: hud.querySelector('[data-tour-action="narrate"]'),
      bar: hud.querySelector('.cxt-bar'),
      lang: hudLang,
      source: tour.source
    };
    return tour.hud;
  }

  /**
   * Publishes the HUD's top edge (px from the bottom of the window) as
   * --codexr-tour-hud-top, for the voice answers to stack above it. The HUD
   * moves on its own when the command box opens or the window narrows (CSS),
   * so it is re-read on every tour tick, not only on a render.
   */
  function syncTourHudTop() {
    var style = doc()?.documentElement?.style;
    if (!style) { return; }
    var el = tour.active ? tour.hud?.el : null;
    var top = el && root.innerHeight ? Math.round(root.innerHeight - el.getBoundingClientRect().top) : 0;
    if (top === tour.hudTop) { return; }
    tour.hudTop = top;
    if (top > 0) { style.setProperty('--codexr-tour-hud-top', top + 'px'); } else { style.removeProperty('--codexr-tour-hud-top'); }
  }

  function renderTourHud() {
    var hud = tour.active ? ensureTourHud() : tour.hud;
    if (!hud) { syncTourHudTop(); return; }
    hud.el.setAttribute('data-shown', tour.active ? 'true' : 'false');
    syncTourHudTop();
    if (!tour.active) { return; }
    var model = view?.tourCard?.model;
    hud.dot.style.background = model ? model.accent : ACCENT;
    hud.bar.style.background = model ? model.accent : ACCENT;
    hud.count.textContent = (tour.index + 1) + ' / ' + tour.stops.length;
    hud.title.textContent = model ? model.hudTitle : '';
    var words = tourHudWords(hud.lang);
    hud.pause.textContent = tour.paused ? words.resume : words.pause;
    var narrate = narrationEnabled();
    hud.narrate.style.display = localVoices().length ? '' : 'none';
    hud.narrate.setAttribute('aria-pressed', narrate ? 'true' : 'false');
    hud.narrate.textContent = narrate ? words.narrating : words.narrate;
    if (tour.phase !== 'dwell') { hud.bar.style.width = '0%'; }
  }

  function removeTourHud() {
    tour.hud?.el?.parentNode?.removeChild?.(tour.hud.el);
    tour.hud = null;
    syncTourHudTop();
  }

  // ---- The panel button --------------------------------------------------------------------

  var TOUR_IMMERSIVE_STATUS = 'The briefing tour is a desktop view: leave the headset first.';

  function buildTourControls(panel) {
    refs.tourButton = panelButton('Briefing tour', 2.42, PANEL.layerY, 1.05, function () {
      if (tour.active) { stopTour('stopped'); return; }
      // In the Team layer the same slot starts the newcomer tour (#1011).
      if (state.layer === 'team') { toggleNewcomerTour(); return; }
      // Refused in a headset: say so on the panel (the voice command's own words), never silently.
      if (startTour().reason === 'immersive') { setStatus(TOUR_IMMERSIVE_STATUS, false); }
    });
    refs.tourButton.el.setAttribute('data-codexr-tour', 'button');
    panel.appendChild(refs.tourButton.el);
  }

  function renderTourControls() {
    if (!refs.tourButton) { return; }
    var teamSlot = state.layer === 'team';
    setButtonShown(refs.tourButton, teamSlot ? tourSourceReady('team') : !!state.briefing);
    refs.tourButton.el.setAttribute('material', 'color', tour.active ? BUTTON_ACTIVE : (teamSlot ? '#3730a3' : '#7c2d12'));
    setText(refs.tourButton.label, tour.active ? 'Stop tour' : (teamSlot ? 'Newcomer tour' : 'Briefing tour'));
  }

  // ---- Loading the briefing ------------------------------------------------------------------

  /** `/forecast/briefing-3.json` -> `/forecast/briefing-3.es.json` for 'es' (forecastBriefingName); English is the URL itself. */
  function localizedBriefingUrl(url, lang) {
    return lang === 'en' || !/\.json(?=$|[?#])/.test(url) ? url : url.replace(/\.json(?=$|[?#])/, '.' + lang + '.json');
  }

  /** Follows the entity's `briefingUrl`: fetched once per revision, dropped when the forecast has none. */
  function syncBriefing(shared) {
    var url = shared && shared.status === 'ready' ? shared.briefingUrl : null;
    var key = url ? url + '#' + shared.revision : '';
    if (key === state.briefingKey) { return; }
    state.briefingKey = key;
    var generation = ++state.briefingGeneration;
    if (!url || typeof root.fetch !== 'function') {
      state.briefing = null;
      if (tour.active) { stopTour('briefing'); }
      renderPanel();
      return;
    }
    var fetchJson = function (address) {
      return root.fetch(address + (address.indexOf('?') >= 0 ? '&' : '?') + 'revision=' + shared.revision, { cache: 'no-store' })
        .then(function (response) { return response.ok ? response.json() : null; });
    };
    // A Spanish page reads the Spanish twin; an older server without one falls back to English.
    var localized = localizedBriefingUrl(url, pageLanguage());
    var load = localized === url ? fetchJson(url) : fetchJson(localized).catch(function () { return null; }).then(function (raw) { return raw || fetchJson(url); });
    load
      .then(function (raw) {
        if (generation !== state.briefingGeneration) { return; }
        state.briefing = normalizeBriefing(raw);
        renderPanel();
        maybeStartPendingTour();
      })
      .catch(function () {
        if (generation !== state.briefingGeneration) { return; }
        state.briefing = null;
        renderPanel();
      });
  }
