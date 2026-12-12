// == forecastRuntime.js | teamLayer (assembled per manifest.json; see COMPONENTS.md) ==
  // Team ghosts (#1008, TG2 #1010; docs/team-ghosts/README.md): the third
  // layer of the city. The Git history replays on a timeline: every author is
  // a translucent ghost in their colour (the Knowledge layer's palette, same
  // index, so a person keeps their colour across layers) that glides to the
  // buildings each of their commits touched; a touched roof flashes in that
  // colour and keeps a tint of whoever touched it last; buildings rise when
  // their file is born. Seven ghosts of their own, one grey ghost for
  // everybody else; idle ghosts fade and sink. The data is the team history
  // the server writes next to the forecast (src/core/forecast/forecastTeam.ts,
  // entity `teamUrl`). Desktop HUD for the timeline; in a headset the replay
  // runs the same and the panel's Play button / voice drive it.
  //
  // Draw calls: one mesh per ghost body (8) and their eyes (8), one line
  // buffer for every beam and trail, eight a-text labels. Nothing per event.

  var TEAM = {
    ghosts: 7,
    hover: 0.13,
    glideMs: 650,
    arc: 0.07,
    flashMs: 1500,
    beamMs: 1100,
    riseMs: 700,
    replaySeconds: 90,
    speeds: [0.25, 0.5, 1, 2, 4],
    idleShare: 0.08,
    minIdleDays: 45,
    trail: 10,
    base: '#26334a',
    territoryMix: 0.42,
    flashMix: 0.85,
    dimMix: 0.8,
    sleepOpacity: 0.12,
    awakeOpacity: 0.78,
    sink: 0.07,
    hudEveryMs: 120,
    paintEveryMs: 60,
    beams: 96,
    cluster: 0.8,
    // Ghost labels closer than this (scene units, on the table) stack one step apart.
    labelGap: 0.34,
    labelStep: 0.08
  };
  var DAY_MS = 86400000;
  var GHOST_SIZE = { height: 0.15, radius: 0.058 };

  var TEAM_TEXT_UI = {
    en: {
      tag: 'TEAM HISTORY', play: 'Play', pause: 'Pause', restart: 'Replay', speed: 'Speed', everyone: 'Everyone', others: 'Others',
      follow: 'Follow', tour: 'Newcomer tour', stopTour: 'Stop tour', region: 'Team history replay',
      slider: 'History timeline', anonymous: 'Anonymous', empty: 'No team history yet: press Recompute.',
      panelSubtitle: 'People by commits replayed (select one to follow their ghost)',
      caption: 'CODE FORECAST  -  Who touched what, and when',
      captionSub: function (from, to) { return 'Each ghost is a person replaying their commits from ' + from + ' to ' + to + '. Roof tint: who touched the file last. Grey ghost: everyone else.'; },
      metrics: { people: 'People', active: 'Active now', commits: 'Commits replayed', span: 'Span', born: 'Files born', fixes: 'Fix commits' },
      replayLine: function (date, playing) { return (playing ? 'Replaying: ' : 'Paused at ') + date; },
      method: 'Ghost colour = the Knowledge layer\'s colour for the same person.',
      privacy: { initials: 'Authors as initials (names on request).', names: 'Authors by name.', anonymous: 'Anonymous: pseudonyms only, no commit messages.' },
      tooltip: { born: 'Born', creator: 'Created by', last: 'Last touch', touches: 'Commits so far', unborn: 'Not born yet at this point of the history' }
    },
    es: {
      tag: 'HISTORIAL DEL EQUIPO', play: 'Reproducir', pause: 'Pausa', restart: 'Repetir', speed: 'Velocidad', everyone: 'Todos', others: 'Otros',
      follow: 'Seguir', tour: 'Visita guiada', stopTour: 'Parar visita', region: 'Repetición del historial del equipo',
      slider: 'Línea temporal del historial', anonymous: 'Anónimo', empty: 'Aún no hay historial del equipo: pulsa Recompute.',
      panelSubtitle: 'Personas por commits (elige una para seguir a su fantasma)',
      caption: 'CODE FORECAST  -  Quién tocó qué, y cuándo',
      captionSub: function (from, to) { return 'Cada fantasma es una persona repitiendo sus commits de ' + from + ' a ' + to + '. Tejado: quién tocó el archivo por última vez. Fantasma gris: el resto.'; },
      metrics: { people: 'Personas', active: 'Activas', commits: 'Commits', span: 'Periodo', born: 'Archivos nacidos', fixes: 'Arreglos' },
      replayLine: function (date, playing) { return (playing ? 'Reproduciendo: ' : 'En pausa: ') + date; },
      method: 'Color del fantasma = el color de esa persona en la capa Knowledge.',
      privacy: { initials: 'Autores con iniciales (nombres a petición).', names: 'Autores con nombre.', anonymous: 'Anónimo: solo seudónimos, sin mensajes de commit.' },
      tooltip: { born: 'Nació', creator: 'Lo creó', last: 'Último cambio', touches: 'Commits hasta ahora', unborn: 'Aún no existe en este punto del historial' }
    }
  };
  var MONTHS = {
    en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
  };

  var team = {
    data: null,
    key: '',
    generation: 0,
    clock: 0,
    playing: false,
    speed: 2,
    cursor: 0,
    birthCursor: 0,
    follow: null,
    applied: 0,
    lastTick: 0,
    lastHud: 0,
    lastPaint: 0,
    dirty: false,
    hud: null,
    pendingLayer: false,
    pendingReplay: false
  };

  // ---- Data --------------------------------------------------------------------

  function teamLocale() {
    return team.data?.locale || pageLanguage();
  }

  function teamWords() {
    return TEAM_TEXT_UI[teamLocale()] || TEAM_TEXT_UI.en;
  }

  /** A TeamHistory (src/core/forecast/forecastTeamModels.ts) made safe to replay over `files`, or null (pure). */
  function normalizeTeam(raw, files) {
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 1 || !Array.isArray(raw.files) || !Array.isArray(raw.events) || !Array.isArray(raw.authors)) { return null; }
    var cityIndex = {};
    (files || []).forEach(function (file, index) { cityIndex[file.path] = index; });
    var cityOf = raw.files.map(function (path) { return typeof path === 'string' && cityIndex[path] !== undefined ? cityIndex[path] : -1; });
    var authors = raw.authors.map(function (author, index) {
      var name = typeof author?.name === 'string' && author.name ? author.name : 'Author ' + (index + 1);
      return {
        name: name,
        initials: typeof author?.initials === 'string' && author.initials ? author.initials : name.slice(0, 2),
        active: author?.active === true,
        events: Math.max(0, finiteOr(author?.events, 0)),
        commits: Math.max(0, finiteOr(author?.commits, 0)),
        firstAt: Number.isFinite(Number(author?.firstAt)) && author.firstAt !== null ? Number(author.firstAt) : null,
        lastAt: Number.isFinite(Number(author?.lastAt)) && author.lastAt !== null ? Number(author.lastAt) : null,
        areas: Array.isArray(author?.areas) ? author.areas.filter(function (area) { return typeof area === 'string'; }) : []
      };
    });
    var events = raw.events.filter(function (event) {
      return event && Number.isFinite(Number(event.t)) && finiteIndex(event.a, authors.length) >= 0 && Array.isArray(event.f);
    }).map(function (event) {
      var touched = [];
      event.f.forEach(function (index) {
        var city = Number.isInteger(index) && index >= 0 && index < cityOf.length ? cityOf[index] : -1;
        if (city >= 0 && touched.indexOf(city) < 0) { touched.push(city); }
      });
      return { t: Number(event.t), a: Number(event.a), f: touched, fix: event.fix === 1, bulk: event.bulk === 1, s: typeof event.s === 'string' ? event.s : '' };
    }).filter(function (event) { return event.f.length; }).sort(function (a, b) { return a.t - b.t; });
    var bornAt = new Array((files || []).length).fill(Infinity);
    var creator = new Array((files || []).length).fill(-1);
    cityOf.forEach(function (city, index) {
      if (city < 0) { return; }
      var born = Number(raw.born?.[index]);
      if (Number.isFinite(born) && raw.born[index] !== null) { bornAt[city] = born; }
      var made = Number(raw.creator?.[index]);
      if (Number.isInteger(made) && made >= 0 && made < authors.length) { creator[city] = made; }
    });
    // A file with no birth in the history read was there before it: present from the start.
    var start = events.length ? events[0].t : 0;
    bornAt = bornAt.map(function (born) { return born === Infinity ? -Infinity : born; });
    var tour = raw.tour && Array.isArray(raw.tour.stops) ? raw.tour : null;
    return {
      locale: tour && (tour.locale === 'es' || tour.locale === 'en') ? tour.locale : null,
      authorNames: ['initials', 'names', 'anonymous'].indexOf(raw.authorNames) >= 0 ? raw.authorNames : 'initials',
      rootName: String(raw.rootName || ''),
      authors: authors,
      events: events,
      bornAt: bornAt,
      creator: creator,
      start: Math.min(start, bornAt.reduce(function (low, born) { return Number.isFinite(born) ? Math.min(low, born) : low; }, start)),
      end: events.length ? events[events.length - 1].t : 0,
      cityCommits: Math.max(events.length, finiteOr(raw.cityCommits, events.length)),
      tour: tour ? normalizeTeamTour(tour, authors.length) : null
    };
  }

  function normalizeTeamTour(raw, authorCount) {
    var kinds = ['intro', 'origins', 'area', 'hotspot', 'orphans', 'start', 'people'];
    var stops = raw.stops.filter(function (stop) { return stop && typeof stop.id === 'string' && kinds.indexOf(stop.kind) >= 0; }).map(function (stop) {
      return {
        id: stop.id,
        kind: stop.kind,
        framing: ['wide', 'group', 'building'].indexOf(stop.framing) >= 0 ? stop.framing : 'wide',
        title: String(stop.title || ''),
        subtitle: String(stop.subtitle || ''),
        rows: (Array.isArray(stop.rows) ? stop.rows : []).filter(function (row) { return row && typeof row.text === 'string'; }).map(function (row) {
          return { label: String(row.label || ''), text: row.text, tone: row.tone || 'accent', author: finiteIndex(row.author, authorCount) };
        }),
        paths: (Array.isArray(stop.paths) ? stop.paths : []).filter(function (path) { return typeof path === 'string' && path; }),
        guide: finiteIndex(stop.guide, authorCount),
        narration: String(stop.narration || '')
      };
    });
    return { locale: raw.locale === 'es' ? 'es' : 'en', narrator: raw.narrator === 'ai' ? 'ai' : 'script', model: typeof raw.model === 'string' ? raw.model : '', stops: stops };
  }

  function ghostOf(author) {
    return author >= 0 && author < TEAM.ghosts ? author : TEAM.ghosts;
  }

  function ghostColor(ghost) {
    return ghost < TEAM.ghosts ? OWNER_PALETTE[ghost] : OWNER_OTHER;
  }

  /** How a person appears: the name when names are shown, else initials (pseudonyms when the host anonymised). */
  function personLabel(author) {
    var person = team.data?.authors?.[author];
    if (!person) { return '?'; }
    return state.showNames ? person.name : person.initials;
  }

  /** Fills the `{@n}` tokens of a core text with people's labels (pure over the current data). */
  function fillPeople(value) {
    return String(value || '').replace(/\{@(\d+)\}/g, function (_match, index) { return personLabel(Number(index)); });
  }

  function teamDateLabel(ms, lang) {
    if (!Number.isFinite(ms)) { return '-'; }
    var date = new Date(ms);
    var months = MONTHS[lang] || MONTHS.en;
    return months[date.getUTCMonth()] + ' ' + date.getUTCFullYear();
  }

  function idleSpan(data) {
    return Math.max(TEAM.minIdleDays * DAY_MS, (data.end - data.start) * TEAM.idleShare);
  }

  // ---- Scene objects --------------------------------------------------------------------

  /** A ghost's body: a bell with a wavy hem, as one lathe (shared by the eight ghosts). */
  function ghostGeometry(T) {
    var points = [];
    var h = GHOST_SIZE.height;
    var r = GHOST_SIZE.radius;
    for (var i = 0; i <= 12; i += 1) {
      var a = (i / 12) * Math.PI / 2;
      points.push(new T.Vector2(Math.sin(a) * r * 0.92, h - r + Math.cos(a) * r));
    }
    points.push(new T.Vector2(r * 1.0, h * 0.35));
    points.push(new T.Vector2(r * 1.12, 0.004));
    points.push(new T.Vector2(r * 1.02, 0));
    var geometry = new T.LatheGeometry(points, 24);
    // The hem waves: lower the vertices at the bottom by a sine of their angle.
    var position = geometry.attributes.position;
    for (var v = 0; v < position.count; v += 1) {
      var y = position.getY(v);
      if (y < h * 0.12) {
        var angle = Math.atan2(position.getZ(v), position.getX(v));
        position.setY(v, y - (0.5 + 0.5 * Math.sin(angle * 6)) * 0.016);
      }
    }
    geometry.computeVertexNormals();
    return geometry;
  }

  function buildTeam(v) {
    var T = three();
    if (!T || v.team) { return v.team; }
    var body = trackResource(v, ghostGeometry(T));
    var eye = trackResource(v, new T.SphereGeometry(0.0075, 8, 6));
    var eyeMaterial = trackResource(v, new T.MeshBasicMaterial({ color: '#0b1220', transparent: true, opacity: 0.9 }));
    var group = new T.Group();
    group.name = 'forecastTeam';
    group.visible = false;
    var ghosts = [];
    for (var g = 0; g <= TEAM.ghosts; g += 1) {
      var color = ghostColor(g);
      var material = trackResource(v, new T.MeshStandardMaterial({
        color: color, emissive: color, emissiveIntensity: 0.38, roughness: 0.5, metalness: 0,
        transparent: true, opacity: TEAM.awakeOpacity, depthWrite: false
      }));
      var mesh = new T.Mesh(body, material);
      mesh.name = 'forecastGhost' + g;
      var eyes = new T.Group();
      [-1, 1].forEach(function (side) {
        var e = new T.Mesh(eye, eyeMaterial);
        e.position.set(side * 0.014, GHOST_SIZE.height - GHOST_SIZE.radius * 0.95, GHOST_SIZE.radius * 0.82);
        eyes.add(e);
      });
      mesh.add(eyes);
      mesh.visible = false;
      group.add(mesh);
      var label = text('', '0 0 0', 1.1, color, 'center', 18);
      label.setAttribute('visible', 'false');
      label.setAttribute('data-codexr-team', 'ghost-label');
      refs.root.appendChild(label);
      v.overlayEls.push(label);
      ghosts.push({
        index: g, mesh: mesh, material: material, label: label, color: color,
        from: null, to: null, pos: null, t0: 0, glide: 0, lastActive: -Infinity, author: g < TEAM.ghosts ? g : -1,
        opacity: 0, commits: 0, trail: [], labelText: ''
      });
    }
    // Beams (ghost -> touched roofs) and trails share one line buffer.
    var segments = TEAM.beams + (TEAM.ghosts + 1) * TEAM.trail;
    var positions = new Float32Array(segments * 6);
    var colors = new Float32Array(segments * 6);
    var lineGeometry = trackResource(v, new T.BufferGeometry());
    lineGeometry.setAttribute('position', new T.BufferAttribute(positions, 3));
    lineGeometry.setAttribute('color', new T.BufferAttribute(colors, 3));
    lineGeometry.setDrawRange(0, 0);
    var lines = new T.LineSegments(lineGeometry, trackResource(v, new T.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false })));
    lines.name = 'forecastTeamLines';
    lines.frustumCulled = false;
    group.add(lines);
    v.group.add(group);
    var count = v.files.length;
    v.team = {
      group: group,
      ghosts: ghosts,
      lines: lines,
      positions: positions,
      colors: colors,
      beams: [],
      lastAuthor: new Int16Array(count).fill(-1),
      mask: new Uint16Array(count),
      touches: new Uint32Array(count),
      flash: new Float32Array(count),
      flashGhost: new Int8Array(count),
      rise: new Float32Array(count).fill(1),
      riseFrom: new Float32Array(count),
      riseStart: new Float64Array(count),
      birthOrder: null,
      color: new T.Color(),
      raised: true
    };
    return v.team;
  }

  /** The point a ghost hovers at for an event: the roofs near the first touched one (city-group coordinates). */
  function eventTarget(v, indices) {
    if (!indices.length) { return null; }
    var first = v.lots[indices[0]];
    var sx = 0;
    var sz = 0;
    var top = 0;
    var n = 0;
    indices.forEach(function (index) {
      var lot = v.lots[index];
      if (!lot || Math.hypot(lot.x - first.x, lot.z - first.z) > TEAM.cluster) { return; }
      sx += lot.x;
      sz += lot.z;
      top = Math.max(top, v.tops[index]);
      n += 1;
    });
    return { x: sx / n, y: top + TEAM.hover, z: sz / n };
  }

  // ---- The replay ---------------------------------------------------------------------

  function resetReplay(v) {
    var t = v.team;
    t.lastAuthor.fill(-1);
    t.mask.fill(0);
    t.touches.fill(0);
    t.flash.fill(0);
    t.beams = [];
    t.ghosts.forEach(function (ghost) {
      ghost.from = null;
      ghost.to = null;
      ghost.pos = null;
      ghost.lastActive = -Infinity;
      ghost.commits = 0;
      ghost.trail = [];
      ghost.author = ghost.index < TEAM.ghosts ? ghost.index : -1;
    });
    team.cursor = 0;
    team.applied = 0;
  }

  function applyEvent(v, event, instant, now) {
    var t = v.team;
    var g = ghostOf(event.a);
    var ghost = t.ghosts[g];
    var bit = 1 << g;
    event.f.forEach(function (index) {
      t.lastAuthor[index] = event.a;
      t.mask[index] |= bit;
      t.touches[index] += 1;
      if (!instant) {
        t.flash[index] = 1;
        t.flashGhost[index] = g;
      }
    });
    var target = eventTarget(v, event.f);
    if (target) {
      if (instant || !ghost.pos) {
        ghost.pos = { x: target.x, y: target.y, z: target.z };
        ghost.from = null;
        ghost.to = null;
      } else {
        ghost.from = { x: ghost.pos.x, y: ghost.pos.y, z: ghost.pos.z };
        ghost.to = target;
        ghost.t0 = now;
        ghost.glide = state.motion ? TEAM.glideMs : 0;
      }
      if (!instant) {
        // Beams only to the buildings around the ghost: a commit spread over the city would string lines across it.
        event.f.filter(function (index) {
          var lot = v.lots[index];
          return lot && Math.hypot(lot.x - target.x, lot.z - target.z) <= TEAM.cluster;
        }).slice(0, 6).forEach(function (index) { t.beams.push({ ghost: g, index: index, from: target, until: now + TEAM.beamMs }); });
        if (t.beams.length > TEAM.beams) { t.beams.splice(0, t.beams.length - TEAM.beams); }
      }
    }
    ghost.lastActive = event.t;
    ghost.author = event.a;
    ghost.commits += 1;
    team.applied += 1;
    team.dirty = true;
  }

  function birthOrder(v) {
    if (!v.team.birthOrder) {
      v.team.birthOrder = v.files.map(function (_, index) { return index; }).sort(function (a, b) {
        return (team.data.bornAt[a] - team.data.bornAt[b]) || (a - b);
      });
    }
    return v.team.birthOrder;
  }

  /** Buildings born up to `clock` are up; later ones are flat. Animated only for births during play. */
  function applyBirths(v, clock, animate, now) {
    var order = birthOrder(v);
    var t = v.team;
    var data = team.data;
    if (!animate) {
      team.birthCursor = 0;
      order.forEach(function (index) {
        var up = data.bornAt[index] <= clock;
        t.rise[index] = up ? 1 : 0;
        t.riseStart[index] = 0;
        if (up) { team.birthCursor += 1; }
      });
      return;
    }
    while (team.birthCursor < order.length && data.bornAt[order[team.birthCursor]] <= clock) {
      var index = order[team.birthCursor];
      t.riseFrom[index] = t.rise[index];
      t.riseStart[index] = state.motion ? now : 0;
      if (!state.motion) { t.rise[index] = 1; }
      team.birthCursor += 1;
    }
  }

  /** Puts the replay at history time `clock` at once (scrub, open, stop): no flashes, ghosts where their last commit put them. */
  function seekReplay(v, clock) {
    if (!v?.team || !team.data) { return; }
    var data = team.data;
    team.clock = Math.max(data.start, Math.min(data.end, clock));
    resetReplay(v);
    var now = Date.now();
    while (team.cursor < data.events.length && data.events[team.cursor].t <= team.clock) {
      applyEvent(v, data.events[team.cursor], true, now);
      team.cursor += 1;
    }
    applyBirths(v, team.clock, false, now);
    applyBuildingHeights(v, true);
    paintCity(v);
    updateGhosts(v, now, 0);
    renderTeamHud();
  }

  function rate(data) {
    var span = Math.max(DAY_MS, data.end - data.start);
    return span / (TEAM.replaySeconds * 1000) * TEAM.speeds[team.speed];
  }

  // ---- Per frame ----------------------------------------------------------------------

  function tickTeam(v, timeMs) {
    if (!v?.team || state.layer !== 'team' || !team.data) { return; }
    var now = Date.now();
    var clock = Number.isFinite(timeMs) ? timeMs : now;
    var dt = team.lastTick ? Math.max(0, Math.min(100, clock - team.lastTick)) : 0;
    team.lastTick = clock;
    var data = team.data;
    if (team.playing && !state.touring) {
      team.clock = Math.min(data.end, team.clock + dt * rate(data));
      while (team.cursor < data.events.length && data.events[team.cursor].t <= team.clock) {
        applyEvent(v, data.events[team.cursor], false, now);
        team.cursor += 1;
      }
      applyBirths(v, team.clock, true, now);
      if (team.clock >= data.end) {
        team.playing = false;
        renderPanel();
      }
    }
    var t = v.team;
    // Flashes fade; rising buildings grow.
    var fading = false;
    for (var i = 0; i < t.flash.length; i += 1) {
      if (t.flash[i] > 0) {
        t.flash[i] = Math.max(0, t.flash[i] - dt / TEAM.flashMs);
        fading = true;
      }
    }
    if (applyBuildingHeights(v, false, now)) { fading = true; }
    if ((fading || team.dirty) && clock - team.lastPaint >= TEAM.paintEveryMs) {
      team.lastPaint = clock;
      team.dirty = false;
      paintCity(v);
    }
    updateGhosts(v, now, clock);
    if (clock - team.lastHud >= TEAM.hudEveryMs) {
      team.lastHud = clock;
      renderTeamHud();
    }
  }

  /** Building heights for the replay; returns whether any building is still rising. */
  function applyBuildingHeights(v, force, now) {
    var t = v.team;
    var changed = false;
    var rising = false;
    for (var i = 0; i < v.files.length; i += 1) {
      var rise = t.rise[i];
      var moved = false;
      if (t.riseStart[i] > 0) {
        var p = Math.min(1, (now - t.riseStart[i]) / TEAM.riseMs);
        rise = t.riseFrom[i] + (1 - t.riseFrom[i]) * (1 - Math.pow(1 - p, 3));
        if (p >= 1) { t.riseStart[i] = 0; rise = 1; } else { rising = true; }
        t.rise[i] = rise;
        moved = true;
        changed = true;
      }
      // Only the buildings that moved get a new matrix (not every one after the first).
      if (force || moved) { setBuildingHeight(v, i, rise); }
    }
    if (force || changed) { v.buildings.instanceMatrix.needsUpdate = true; }
    t.raised = false;
    return rising;
  }

  function setBuildingHeight(v, index, factor) {
    var lot = v.lots[index];
    v.matrix.makeScale(lot.w * (factor > 0 ? 1 : 0.0001), Math.max(0.0001, v.heights[index] * factor), lot.d * (factor > 0 ? 1 : 0.0001));
    v.matrix.setPosition(lot.x, v.baseY[index], lot.z);
    v.buildings.setMatrixAt(index, v.matrix);
  }

  /** Every building back at its full height (leaving the layer). */
  function raiseAllBuildings(v) {
    if (!v?.team || v.team.raised) { return; }
    for (var i = 0; i < v.files.length; i += 1) { setBuildingHeight(v, i, 1); }
    v.buildings.instanceMatrix.needsUpdate = true;
    v.team.raised = true;
  }

  function ease(p) { return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; }

  /**
   * How far each ghost label rises above its default height (pure): a label
   * whose ghost stands within `TEAM.labelGap` of an earlier one goes one step
   * above the highest of them, so nearby names read as a stack, not a smudge.
   */
  function stackGhostLabels(entries) {
    var lifts = [];
    entries.forEach(function (entry, n) {
      var lift = 0;
      for (var m = 0; m < n; m += 1) {
        var other = entries[m];
        var near = Math.hypot(entry.x - other.x, entry.z - other.z) < TEAM.labelGap && Math.abs(entry.y - (other.y + lifts[m])) < TEAM.labelStep * 3;
        if (near) { lift = Math.max(lift, other.y + lifts[m] - entry.y + TEAM.labelStep); }
      }
      lifts.push(Math.max(0, lift));
    });
    return lifts;
  }

  function updateGhosts(v, now, clock) {
    var t = v.team;
    var data = team.data;
    var idle = idleSpan(data);
    var segment = 0;
    var P = t.positions;
    var C = t.colors;
    var color = t.color;
    var labels = [];
    var pushLine = function (a, b, hex, strength) {
      if (segment >= TEAM.beams + (TEAM.ghosts + 1) * TEAM.trail) { return; }
      color.set(hex);
      var k = segment * 6;
      P[k] = a.x; P[k + 1] = a.y; P[k + 2] = a.z;
      P[k + 3] = b.x; P[k + 4] = b.y; P[k + 5] = b.z;
      C[k] = color.r * strength; C[k + 1] = color.g * strength; C[k + 2] = color.b * strength;
      C[k + 3] = color.r * strength * 0.6; C[k + 4] = color.g * strength * 0.6; C[k + 5] = color.b * strength * 0.6;
      segment += 1;
    };
    t.ghosts.forEach(function (ghost) {
      if (!ghost.pos) {
        ghost.mesh.visible = false;
        setNodeVisible(ghost.label, false);
        ghost.opacity = 0;
        return;
      }
      if (ghost.to) {
        var p = ghost.glide > 0 ? Math.min(1, (now - ghost.t0) / ghost.glide) : 1;
        var e = ease(p);
        ghost.pos = {
          x: ghost.from.x + (ghost.to.x - ghost.from.x) * e,
          y: ghost.from.y + (ghost.to.y - ghost.from.y) * e + Math.sin(Math.PI * p) * TEAM.arc,
          z: ghost.from.z + (ghost.to.z - ghost.from.z) * e
        };
        if (p >= 1) { ghost.pos = { x: ghost.to.x, y: ghost.to.y, z: ghost.to.z }; ghost.to = null; }
      }
      var asleep = team.clock - ghost.lastActive > idle;
      var followed = team.follow === null || team.follow === ghost.index;
      var target = asleep ? TEAM.sleepOpacity : TEAM.awakeOpacity;
      if (!followed) { target *= 0.25; }
      ghost.opacity += (target - ghost.opacity) * (state.motion ? 0.12 : 1);
      ghost.material.opacity = ghost.opacity;
      var bob = state.motion ? Math.sin(clock * 0.0021 + ghost.index * 1.7) * 0.008 : 0;
      var y = ghost.pos.y - (asleep ? TEAM.sink : 0) + bob;
      ghost.mesh.position.set(ghost.pos.x, y, ghost.pos.z);
      ghost.mesh.visible = true;
      // Trail: where the ghost was, a short fading line (only while it glides).
      if (ghost.to && state.motion) {
        ghost.trail.push({ x: ghost.pos.x, y: y + GHOST_SIZE.height * 0.4, z: ghost.pos.z });
        if (ghost.trail.length > TEAM.trail) { ghost.trail.shift(); }
      } else if (ghost.trail.length) {
        ghost.trail.shift();
      }
      for (var n = 1; n < ghost.trail.length; n += 1) {
        pushLine(ghost.trail[n - 1], ghost.trail[n], ghost.color, (n / ghost.trail.length) * (followed ? 0.9 : 0.25));
      }
      var label = ghost.index < TEAM.ghosts ? personLabel(ghost.index) : (ghost.author >= 0 ? '+ ' + personLabel(ghost.author) : teamWords().others);
      if (label !== ghost.labelText) {
        ghost.labelText = label;
        setText(ghost.label, sceneText(label));
      }
      var labelled = followed && !asleep;
      setNodeVisible(ghost.label, labelled);
      if (labelled) { labels.push({ ghost: ghost, x: ghost.pos.x, z: ghost.pos.z, y: y + GHOST_SIZE.height + 0.05 }); }
    });
    // Labels of ghosts standing close together stack instead of overlapping.
    var lifts = stackGhostLabels(labels);
    labels.forEach(function (entry, n) {
      entry.ghost.label.setAttribute('position', entry.x + ' ' + (entry.y + lifts[n]) + ' ' + (entry.z + CITY.z));
      root.CodeXRCommonRuntime?.faceCameraYaw?.(entry.ghost.label, sceneEl());
    });
    t.beams = t.beams.filter(function (beam) { return beam.until > now; });
    t.beams.forEach(function (beam) {
      var ghost = t.ghosts[beam.ghost];
      if (!ghost.pos || (team.follow !== null && team.follow !== beam.ghost)) { return; }
      var top = buildingTop(v, beam.index);
      // From where the commit landed: the ghost may already be gliding to its next one.
      pushLine(beam.from, top, ghost.color, Math.max(0, (beam.until - now) / TEAM.beamMs));
    });
    t.lines.geometry.setDrawRange(0, segment * 2);
    t.lines.geometry.attributes.position.needsUpdate = true;
    t.lines.geometry.attributes.color.needsUpdate = true;
  }

  // ---- Colour --------------------------------------------------------------------------

  /** A building's colour in the Team layer: tinted by who touched it last, flashing when touched now. */
  function teamColor(v, index) {
    var t = v.team;
    if (!t) { return TEAM.base; }
    var hex = TEAM.base;
    var last = t.lastAuthor[index];
    if (last >= 0) { hex = mixHex(hex, ghostColor(ghostOf(last)), TEAM.territoryMix); }
    if (team.follow !== null && !(t.mask[index] & (1 << team.follow))) { hex = mixHex(hex, DIM.color, TEAM.dimMix); }
    if (t.flash[index] > 0) { hex = mixHex(hex, ghostColor(t.flashGhost[index]), t.flash[index] * TEAM.flashMix); }
    return hex;
  }

  // ---- The layer -------------------------------------------------------------------------

  /** Shows or hides the Team layer's objects; entering it puts the replay at its end (today's city). */
  function applyTeamLayer(v) {
    if (!v) { return; }
    var on = state.layer === 'team' && !!team.data;
    if (on) {
      buildTeam(v);
      v.team.group.visible = true;
      if (!team.positioned) {
        team.positioned = true;
        seekReplay(v, team.data.end);
      } else {
        applyBuildingHeights(v, true, Date.now());
      }
    } else if (v.team) {
      v.team.group.visible = false;
      v.team.ghosts.forEach(function (ghost) { setNodeVisible(ghost.label, false); });
      raiseAllBuildings(v);
      team.playing = false;
    }
    renderTeamHud();
  }

  function renderTeamOverlays(v) {
    v.labels.forEach(function (label) { setNodeVisible(label.el, false); });
    var words = teamWords();
    var lang = teamLocale();
    setText(v.captionTitle, sceneText(words.caption));
    setText(v.captionSub, team.data ? sceneText(words.captionSub(teamDateLabel(team.data.start, lang), teamDateLabel(team.data.end, lang))) : sceneText(words.empty));
  }

  /** The hover card of a file in the Team layer (pure over the replay state). */
  function teamTooltipModel(v, index) {
    var file = v.files[index];
    var words = teamWords().tooltip;
    var lang = teamLocale();
    var data = team.data;
    var rows = [];
    if (data) {
      var born = data.bornAt[index];
      if (born > team.clock) {
        rows.push({ label: '', value: words.unborn });
      } else {
        rows.push({ label: words.born, value: Number.isFinite(born) ? teamDateLabel(born, lang) : '-' });
        if (data.creator[index] >= 0) { rows.push({ label: words.creator, value: personLabel(data.creator[index]) }); }
        var last = v.team ? v.team.lastAuthor[index] : -1;
        if (last >= 0) { rows.push({ label: words.last, value: personLabel(last) }); }
        rows.push({ label: words.touches, value: String(v.team ? v.team.touches[index] : 0) });
      }
    }
    var lastAuthor = v.team ? v.team.lastAuthor[index] : -1;
    return {
      title: String(file.path).split('/').pop(),
      subtitle: file.path,
      rows: rows,
      accentColor: lastAuthor >= 0 ? ghostColor(ghostOf(lastAuthor)) : ACCENT
    };
  }

  /** The panel in the Team layer: ghosts by commits replayed, the replay's numbers (pure). */
  function teamPanelModel() {
    var words = teamWords();
    var data = team.data;
    if (!data) { return { rows: [], metrics: [], backtestTitle: '', modelLine: '', trained: '', subtitle: words.empty }; }
    var lang = teamLocale();
    var counts = new Array(TEAM.ghosts + 1).fill(0);
    data.events.forEach(function (event) { counts[ghostOf(event.a)] += 1; });
    var total = Math.max(1, data.events.length);
    var rows = [];
    for (var g = 0; g <= TEAM.ghosts; g += 1) {
      if (!counts[g]) { continue; }
      var person = g < TEAM.ghosts ? data.authors[g] : null;
      rows.push({
        path: 'ghost:' + g,
        ghost: g,
        name: compact(person ? personLabel(g) + (person.active ? '' : '  (inactive)') : words.others, 38),
        p: counts[g] / total,
        value: String(counts[g]),
        color: ghostColor(g),
        focused: team.follow === g
      });
    }
    var bornInReplay = data.bornAt.filter(function (born) { return born >= data.start && born <= data.end; }).length;
    return {
      rows: rows.slice(0, TOP_LIST),
      metrics: [
        { label: words.metrics.people, value: String(data.authors.filter(function (author) { return author.events > 0; }).length) },
        { label: words.metrics.active, value: String(data.authors.filter(function (author) { return author.active && author.events > 0; }).length) },
        { label: words.metrics.commits, value: data.events.length + (data.cityCommits > data.events.length ? ' / ' + data.cityCommits : '') },
        { label: words.metrics.span, value: teamDateLabel(data.start, lang) + ' - ' + teamDateLabel(data.end, lang) },
        { label: words.metrics.born, value: String(bornInReplay) },
        { label: words.metrics.fixes, value: String(data.events.filter(function (event) { return event.fix; }).length) }
      ],
      backtestTitle: words.replayLine(teamDateLabel(team.clock, lang), team.playing),
      modelLine: words.method,
      trained: words.privacy[data.authorNames] || '',
      subtitle: words.panelSubtitle
    };
  }

  // ---- Controls ------------------------------------------------------------------------

  function playTeam() {
    if (!view || !team.data) { return false; }
    if (state.layer !== 'team') { setLayer('team'); }
    // At the end, Play starts over from the first commit.
    if (team.clock >= team.data.end) { seekReplay(view, team.data.start); }
    team.playing = true;
    team.lastTick = 0;
    renderPanel();
    renderTeamHud();
    return true;
  }

  function pauseTeam() {
    if (!team.playing) { return false; }
    team.playing = false;
    renderPanel();
    renderTeamHud();
    return true;
  }

  /** Puts the replay at a point of the history: a time (ms) or, with `fraction`, a share of the span. */
  function seekTeam(value, fraction) {
    if (!view || !team.data) { return false; }
    if (state.layer !== 'team') { setLayer('team'); }
    var data = team.data;
    var clock = fraction ? data.start + (data.end - data.start) * Math.max(0, Math.min(1, Number(value) || 0)) : Number(value);
    if (!Number.isFinite(clock)) { return false; }
    seekReplay(view, clock);
    renderPanel();
    return true;
  }

  function setTeamSpeed(multiplier) {
    var index = TEAM.speeds.indexOf(Number(multiplier));
    if (index < 0) { return false; }
    team.speed = index;
    renderTeamHud();
    return true;
  }

  /**
   * Follows one ghost (dims the others and the buildings they did not touch):
   * an index 0..7, initials/name of one of the first seven people, or null.
   */
  function followGhost(who) {
    var ghost = null;
    if (Number.isInteger(who) && who >= 0 && who <= TEAM.ghosts) { ghost = who; }
    if (typeof who === 'string' && team.data) {
      var wanted = who.trim().toLowerCase().replace(/[.\s]/g, '');
      team.data.authors.slice(0, TEAM.ghosts).forEach(function (author, index) {
        if (ghost === null && wanted && (author.initials.toLowerCase().replace(/[.\s]/g, '') === wanted || author.name.toLowerCase().replace(/\s/g, '') === wanted)) { ghost = index; }
      });
      if (ghost === null) { return false; }
    }
    team.follow = ghost === team.follow && typeof who !== 'string' ? null : ghost;
    team.dirty = true;
    if (view) { paintCity(view); }
    renderPanel();
    renderTeamHud();
    return true;
  }

  function focusGhostRow(index) {
    var entry = refs.pageRows?.[index];
    if (!entry || entry.ghost === undefined) { return; }
    followGhost(entry.ghost);
  }

  function buildTeamControls(panel) {
    refs.layerTeam = panelButton('Team', 1.42, PANEL.layerY, 0.95, function () { setLayer('team'); });
    refs.teamPlay = panelButton('Play', -1.45, PANEL.headerY, 0.8, function () { if (team.playing) { pauseTeam(); } else { playTeam(); } });
    refs.layerTeam.el.setAttribute('data-codexr-forecast-layer', 'team');
    refs.teamPlay.el.setAttribute('data-codexr-team', 'play');
    [refs.layerTeam, refs.teamPlay].forEach(function (button) { panel.appendChild(button.el); });
  }

  function renderTeamControls() {
    if (!refs.layerTeam) { return; }
    var on = state.layer === 'team';
    refs.layerTeam.el.setAttribute('material', 'color', on ? BUTTON_ACTIVE : BUTTON_IDLE);
    setButtonShown(refs.layerTeam, !!team.data || on);
    setButtonShown(refs.teamPlay, on && !!team.data);
    setText(refs.teamPlay.label, team.playing ? 'Pause' : 'Play');
  }

  // ---- The desktop HUD (timeline) --------------------------------------------------------

  var TEAM_HUD_STYLE = [
    '.cxg-hud{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:8990;display:none;width:min(760px,calc(100vw - 300px));',
    'background:rgba(8,15,28,.92);border:1px solid rgba(148,163,184,.28);border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.45);',
    'font-family:"Segoe UI",system-ui,-apple-system,sans-serif;color:#e2e8f0;pointer-events:auto}',
    '.cxg-hud[data-shown="true"]{display:block}',
    '@media (max-width:960px){.cxg-hud{bottom:84px;width:calc(100vw - 32px)}}',
    'body:has([data-codexr-voice="command-box"][data-shown="true"]) .cxg-hud{bottom:108px}',
    '.cxg-row{display:flex;align-items:center;gap:10px;padding:9px 12px 9px 14px;flex-wrap:wrap}',
    '.cxg-tag{font:600 11px/1 ui-monospace,monospace;letter-spacing:.14em;color:#94a3b8;white-space:nowrap}',
    '.cxg-date{font:600 14px/1 "Segoe UI",system-ui,sans-serif;color:#f8fafc;min-width:74px}',
    '.cxg-range{flex:1;min-width:140px;accent-color:' + ACCENT + '}',
    '.cxg-hud button,.cxg-hud select{font:600 12px/1 "Segoe UI",system-ui,sans-serif;color:#e2e8f0;background:#1e293b;border:1px solid rgba(148,163,184,.35);border-radius:8px;padding:7px 10px;cursor:pointer}',
    '.cxg-hud button:hover{background:#334155}',
    '.cxg-hud button[aria-pressed="true"]{background:#0369a1;border-color:#38bdf8}',
    '.cxg-people{display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 10px 14px}',
    '.cxg-chip{display:inline-flex;align-items:center;gap:6px;font:600 11px/1 "Segoe UI",system-ui,sans-serif}',
    '.cxg-chip i{width:9px;height:9px;border-radius:50%;display:inline-block}',
    '.cxg-chip[aria-pressed="true"]{outline:1px solid #f8fafc}'
  ].join('');

  function ensureTeamHud() {
    if (team.hud || !doc()?.body) { return team.hud; }
    var d = doc();
    if (!d.getElementById('codexr-team-style')) {
      var style = d.createElement('style');
      style.id = 'codexr-team-style';
      style.textContent = TEAM_HUD_STYLE;
      d.head?.appendChild(style);
    }
    var lang = teamLocale();
    var words = TEAM_TEXT_UI[lang] || TEAM_TEXT_UI.en;
    var hud = d.createElement('div');
    hud.className = 'cxg-hud';
    hud.setAttribute('data-codexr-team', 'hud');
    hud.setAttribute('role', 'region');
    hud.setAttribute('aria-label', words.region);
    hud.setAttribute('lang', lang);
    // Constants only through innerHTML; people's labels go in as textContent (renderTeamHud).
    hud.innerHTML = '<div class="cxg-row"><span class="cxg-tag">' + words.tag + '</span><span class="cxg-date"></span>'
      + '<button type="button" data-team-action="play"></button>'
      + '<input class="cxg-range" type="range" min="0" max="1000" step="1" aria-label="' + words.slider + '">'
      + '<button type="button" data-team-action="speed" title="' + words.speed + '"></button>'
      + '<button type="button" data-team-action="tour"></button></div>'
      + '<div class="cxg-people"></div>';
    hud.addEventListener('click', function (event) {
      var target = event.target?.closest?.('[data-team-action]') || event.target;
      var action = target?.getAttribute?.('data-team-action');
      if (action === 'play') { if (team.playing) { pauseTeam(); } else { playTeam(); } }
      if (action === 'speed') { team.speed = (team.speed + 1) % TEAM.speeds.length; renderTeamHud(); }
      if (action === 'tour') { toggleNewcomerTour(); }
      if (action === 'follow') { followGhost(Number(target.getAttribute('data-ghost'))); }
    });
    var range = hud.querySelector('.cxg-range');
    range.addEventListener('input', function () {
      team.playing = false;
      seekTeam(Number(range.value) / 1000, true);
    });
    d.body.appendChild(hud);
    team.hud = {
      el: hud, lang: lang, date: hud.querySelector('.cxg-date'), play: hud.querySelector('[data-team-action="play"]'), range: range,
      speed: hud.querySelector('[data-team-action="speed"]'), tour: hud.querySelector('[data-team-action="tour"]'), people: hud.querySelector('.cxg-people'), peopleKey: ''
    };
    return team.hud;
  }

  function teamHudWanted() {
    return state.active && state.layer === 'team' && !!team.data && !!view && !state.touring
      && !root.CodeXRCommonRuntime?.isImmersiveScene?.(sceneEl());
  }

  function renderTeamHud() {
    var wanted = teamHudWanted();
    var hud = wanted ? ensureTeamHud() : team.hud;
    if (!hud) { return; }
    hud.el.setAttribute('data-shown', wanted ? 'true' : 'false');
    if (!wanted) { return; }
    var data = team.data;
    var words = TEAM_TEXT_UI[hud.lang] || TEAM_TEXT_UI.en;
    hud.date.textContent = teamDateLabel(team.clock, hud.lang);
    hud.play.textContent = team.playing ? words.pause : (team.clock >= data.end ? words.restart : words.play);
    hud.play.setAttribute('aria-pressed', team.playing ? 'true' : 'false');
    if (doc()?.activeElement !== hud.range) {
      hud.range.value = String(Math.round(((team.clock - data.start) / Math.max(1, data.end - data.start)) * 1000));
    }
    hud.speed.textContent = TEAM.speeds[team.speed] + 'x';
    hud.tour.textContent = words.tour;
    hud.tour.style.display = data.tour && data.tour.stops.length > 1 ? '' : 'none';
    var key = [state.showNames, team.follow].concat(data.authors.slice(0, TEAM.ghosts).map(function (author) { return author.initials; })).join('|');
    if (key !== hud.peopleKey) {
      hud.peopleKey = key;
      hud.people.textContent = '';
      var counts = new Array(TEAM.ghosts + 1).fill(0);
      data.events.forEach(function (event) { counts[ghostOf(event.a)] += 1; });
      for (var g = 0; g <= TEAM.ghosts; g += 1) {
        if (!counts[g]) { continue; }
        var chip = doc().createElement('button');
        chip.type = 'button';
        chip.className = 'cxg-chip';
        chip.setAttribute('data-team-action', 'follow');
        chip.setAttribute('data-ghost', String(g));
        chip.setAttribute('aria-pressed', team.follow === g ? 'true' : 'false');
        chip.title = words.follow;
        var dot = doc().createElement('i');
        dot.style.background = ghostColor(g);
        chip.appendChild(dot);
        chip.appendChild(doc().createTextNode(g < TEAM.ghosts ? personLabel(g) : words.others));
        hud.people.appendChild(chip);
      }
    }
  }

  function removeTeamHud() {
    team.hud?.el?.parentNode?.removeChild?.(team.hud.el);
    team.hud = null;
  }

  // ---- Loading ---------------------------------------------------------------------------

  /** Follows the entity's `teamUrl` (Spanish twin on a Spanish page): fetched once per revision. */
  function syncTeam(shared) {
    var url = shared && shared.status === 'ready' ? shared.teamUrl : null;
    var key = url ? url + '#' + shared.revision : '';
    if (key === team.key) { return; }
    team.key = key;
    var generation = ++team.generation;
    team.raw = null;
    if (!url || typeof root.fetch !== 'function') {
      setTeamData(null);
      return;
    }
    var fetchJson = function (address) {
      return root.fetch(address + (address.indexOf('?') >= 0 ? '&' : '?') + 'revision=' + shared.revision, { cache: 'no-store' })
        .then(function (response) { return response.ok ? response.json() : null; });
    };
    var localized = localizedBriefingUrl(url, pageLanguage());
    var load = localized === url ? fetchJson(url) : fetchJson(localized).catch(function () { return null; }).then(function (raw) { return raw || fetchJson(url); });
    load.then(function (raw) {
      if (generation !== team.generation) { return; }
      team.raw = raw;
      setTeamData(raw);
    }).catch(function () {
      if (generation !== team.generation) { return; }
      setTeamData(null);
    });
  }

  /** Whether two normalised team histories are the same commits (only their tours may differ). */
  function sameHistory(a, b) {
    return !!(a && b && a.events.length === b.events.length && a.start === b.start && a.end === b.end && a.authors.length === b.authors.length);
  }

  /** (Re)binds the team history to the city on show: the files must be the view's. */
  function setTeamData(raw) {
    var files = view ? view.files : (state.dataset ? state.dataset.files : []);
    var previous = team.data;
    var next = raw ? normalizeTeam(raw, files) : null;
    team.raw = raw || null;
    if (sameHistory(previous, next)) {
      // TG4 (#1012): the AI-narrated twin of the same history only brings a
      // new tour; the replay, the follow and the ghosts stay where they are.
      previous.tour = next.tour;
      renderPanel();
      return;
    }
    team.data = next;
    team.positioned = false;
    team.playing = false;
    team.follow = null;
    if (view?.team) { view.team.birthOrder = null; }
    if (previous && !team.data && tour.active && tour.source === 'team') { stopTour('team'); }
    if (!team.data && state.layer === 'team') { state.layer = 'weather'; }
    if (view) { applyLayer(view); }
    renderPanel();
    maybeShowPendingTeam();
    maybeStartPendingTour();
  }

  /** The Team layer asked for before the city or its history was here (a host command, a voice command). */
  function maybeShowPendingTeam() {
    if (!team.pendingLayer || !team.data || !view) { return; }
    team.pendingLayer = false;
    state.layer = 'team';
    state.focusAuthor = null;
    applyLayer(view);
    if (team.pendingReplay) {
      team.pendingReplay = false;
      seekReplay(view, team.data.start);
      playTeam();
    }
    renderPanel();
  }

  /**
   * Shows the Team layer, opening the Code forecast first when another
   * analysis is on show; `replay` also plays the history from its first
   * commit. What is not here yet (the city, the team history) is waited for.
   */
  function showTeam(options) {
    var replay = options?.replay === true;
    if (!state.active) {
      if (state.availability !== 'enabled') { return { shown: false, reason: 'unavailable' }; }
      team.pendingLayer = true;
      team.pendingReplay = replay;
      selectMode();
      return { shown: false, pending: true, reason: 'opening' };
    }
    if (!team.data || !view) {
      team.pendingLayer = true;
      team.pendingReplay = replay;
      return { shown: false, pending: true, reason: team.data ? 'loading' : 'no-team' };
    }
    setLayer('team');
    if (replay) {
      seekReplay(view, team.data.start);
      playTeam();
    }
    return { shown: true, replaying: replay };
  }

  /** A new view (new dataset) gets the team history re-bound to its files. */
  function rebindTeam(v) {
    if (team.raw && v) {
      team.data = normalizeTeam(team.raw, v.files);
      team.positioned = false;
    }
  }

  function teamSnapshot(v) {
    var t = v?.team;
    return {
      available: !!team.data,
      layer: state.layer === 'team',
      // The Team layer was asked for before the city or its history was here (#1013).
      pending: team.pendingLayer,
      clock: team.clock,
      start: team.data ? team.data.start : null,
      end: team.data ? team.data.end : null,
      playing: team.playing,
      speed: TEAM.speeds[team.speed],
      cursor: team.cursor,
      events: team.data ? team.data.events.length : 0,
      applied: team.applied,
      follow: team.follow,
      authorNames: team.data ? team.data.authorNames : null,
      locale: team.data ? teamLocale() : null,
      tourStops: team.data?.tour ? team.data.tour.stops.length : 0,
      narrator: team.data?.tour ? team.data.tour.narrator : null,
      hud: !!(team.hud && team.hud.el.getAttribute('data-shown') === 'true'),
      unborn: t ? Array.prototype.filter.call(t.rise, function (rise) { return rise < 1; }).length : 0,
      flashing: t ? Array.prototype.filter.call(t.flash, function (flash) { return flash > 0; }).length : 0,
      beams: t ? t.beams.length : 0,
      ghosts: t ? t.ghosts.map(function (ghost) {
        return {
          index: ghost.index, color: ghost.color, visible: !!ghost.mesh.visible, author: ghost.author,
          label: ghost.labelText, opacity: Number(ghost.opacity.toFixed(3)), commits: ghost.commits,
          asleep: team.data ? team.clock - ghost.lastActive > idleSpan(team.data) : false,
          gliding: !!ghost.to,
          position: ghost.pos ? { x: Number(ghost.mesh.position.x.toFixed(3)), y: Number(ghost.mesh.position.y.toFixed(3)), z: Number(ghost.mesh.position.z.toFixed(3)) } : null
        };
      }) : []
    };
  }
