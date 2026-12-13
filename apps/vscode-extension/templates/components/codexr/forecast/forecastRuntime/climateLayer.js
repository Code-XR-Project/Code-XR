// == forecastRuntime.js | climateLayer (assembled per manifest.json; see COMPONENTS.md) ==
  // The Climate layer (#988, docs/forecast/climate.md): one sky per district,
  // fused from three signals the server computed (src/core/forecast/cityClimate.ts):
  //   storm   a dark cloud deck, rain and lightning: failures predicted here
  //   fog     a low bank hugging the roofs: one active person (or nobody) knows it
  //   sun     a warm shaft of light on the roofs: the code is well tested
  // The districts are a cut through the folder tree into cells of comparable
  // size (climateCells), at most CLIMATE.maxCells of them.
  // Draw calls: one deck InstancedMesh, one rain LineSegments, one fog
  // InstancedMesh, one shaft InstancedMesh, at most CLIMATE.maxBolts bolts and
  // one PointLight; nothing allocated per frame. Lightning is rate-limited
  // for the whole sky (one soft flash at most every CLIMATE.flashGapMs, far
  // under the three flashes a second of WCAG 2.3.1); reduced motion stills
  // everything and keeps a dim, steady bolt. The fog never rises above the
  // city's skyline, so in a headset it is never round the viewer's head.

  var CLIMATE = {
    maxCells: 64,
    // Characters of a value row of the hover card that still fit its width (proportional font).
    cardChars: 44,
    cellShare: 0.03,
    threshold: 0.45,
    maxBolts: 4,
    flashGapMs: 1400,
    flashMs: 260,
    deckY: 0.62,
    deckClearance: 0.17,
    maxFogPuffs: 360,
    maxDeckPuffs: 280,
    shaftTop: 0.92,
    labels: 6
  };
  var CLIMATE_COLOR = { 'storm-fog': '#a855f7', storm: '#8b5cf6', fog: '#94a3b8', sun: '#f59e0b', fair: '#475569' };
  var CLIMATE_LABEL = { 'storm-fog': 'Storm in fog', storm: 'Storm', fog: 'Fog', sun: 'Sun', fair: 'Fair' };
  var CLIMATE_LEGEND = [
    { kind: 'storm', text: 'Storm: failures predicted' },
    { kind: 'fog', text: 'Fog: one person knows it' },
    { kind: 'sun', text: 'Sun: well tested' },
    { kind: 'fair', text: 'Fair: nothing stands out' }
  ];
  // Severity order for the panel: what needs attention first.
  var CLIMATE_ORDER = { 'storm-fog': 0, storm: 1, fog: 2, fair: 3, sun: 4 };
  var CLIMATE_PAINT = { base: '#2f3d52', storm: '#7c3aed', fog: '#a3aebb', sun: '#fbbf24', deck: '#2b303b', deckFog: '#4b4660', fogPuff: '#e2e8f0', shaft: '#fde68a' };

  function clamp01(value) {
    var number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
  }

  function climateConditionOf(value) {
    return Object.prototype.hasOwnProperty.call(CLIMATE_LABEL, value) ? value : 'fair';
  }

  function normalizeClimateEntry(raw) {
    if (!raw || typeof raw !== 'object') { return null; }
    return {
      storm: clamp01(raw.storm),
      fog: clamp01(raw.fog),
      sun: clamp01(raw.sun),
      condition: climateConditionOf(raw.condition),
      reasons: (Array.isArray(raw.reasons) ? raw.reasons : []).filter(function (reason) { return typeof reason === 'string'; }).slice(0, 4)
    };
  }

  /** The dataset's climate block made safe to draw (and each file's), or null (older datasets have none). */
  function normalizeClimate(raw, rawFiles, files) {
    var byPath = {};
    (rawFiles || []).forEach(function (file) { if (file && typeof file.path === 'string') { byPath[file.path] = file.climate; } });
    files.forEach(function (file) {
      var entry = normalizeClimateEntry(byPath[file.path]);
      var source = byPath[file.path];
      file.climate = entry ? Object.assign(entry, {
        risk: clamp01(source.risk),
        riskRank: Math.max(1, finiteOr(source.riskRank, files.length)),
        tests: source.tests && typeof source.tests === 'object' && Number.isFinite(Number(source.tests.score)) ? {
          score: clamp01(source.tests.score),
          source: source.tests.source === 'coverage' ? 'coverage' : 'history',
          coverage: Number.isFinite(Number(source.tests.coverage)) ? clamp01(source.tests.coverage) : null,
          pairedTest: source.tests.pairedTest === true,
          referencedByTest: source.tests.referencedByTest === true,
          testCoChange: Number.isFinite(Number(source.tests.testCoChange)) ? clamp01(source.tests.testCoChange) : null
        } : null,
        activeOwners: Number.isFinite(Number(source.activeOwners)) && source.activeOwners !== null ? Number(source.activeOwners) : null,
        orphaned: source.orphaned === true,
        isTest: source.isTest === true
      }) : null;
    });
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.folders)) { return null; }
    var folders = {};
    raw.folders.forEach(function (folder) {
      var entry = normalizeClimateEntry(folder);
      if (entry && typeof folder.path === 'string') {
        folders[folder.path] = Object.assign(entry, { path: folder.path, files: Math.max(0, finiteOr(folder.files, 0)), loc: Math.max(0, finiteOr(folder.loc, 0)) });
      }
    });
    var risk = raw.risk && typeof raw.risk === 'object' ? raw.risk : {};
    var tests = raw.tests && typeof raw.tests === 'object' ? raw.tests : {};
    return {
      folders: folders,
      project: normalizeClimateEntry(raw.project) || { storm: 0, fog: 0, sun: 0, condition: 'fair', reasons: [] },
      risk: {
        id: ['external', 'lm-lora'].indexOf(risk.id) >= 0 ? risk.id : 'forecast-fix',
        label: typeof risk.label === 'string' && risk.label ? risk.label : 'Code Forecast bug-fix risk',
        path: typeof risk.path === 'string' ? risk.path : '',
        rejected: typeof risk.rejected === 'string' ? risk.rejected : ''
      },
      tests: {
        source: ['coverage', 'history'].indexOf(tests.source) >= 0 ? tests.source : 'none',
        label: typeof tests.label === 'string' && tests.label ? tests.label : 'no test evidence found',
        report: typeof tests.report === 'string' ? tests.report : '',
        stale: tests.stale === true,
        files: Math.max(0, finiteOr(tests.files, 0))
      },
      solo: raw.knowledge?.solo === true
    };
  }

  // ---- The districts the sky is drawn over (pure) --------------------------------

  /**
   * A cut through the folder tree into districts of comparable size: start
   * from the top folders and split the largest district into its
   * sub-folders while it covers more than `cellShare` of the city and the
   * split keeps the cut within maxCells (a district whose split would not
   * fit stays whole). Most cells are fair and draw nothing, so the budget
   * is about reading the sky, not about draw calls (all instanced).
   * Districts the climate does not know are kept (they hold the place) but
   * draw nothing; files sitting directly in a split folder are under no
   * cell, their own buildings still carry their colour.
   */
  function climateCells(districts, climate, options) {
    var o = Object.assign({ maxCells: CLIMATE.maxCells, cellShare: CLIMATE.cellShare }, options || {});
    var list = (districts || []).map(function (district, index) { return Object.assign({ index: index, area: district.w * district.d }, district); });
    var children = {};
    list.forEach(function (district) {
      var parent = list.find(function (candidate) {
        return candidate.depth === district.depth - 1 && district.path.indexOf(candidate.path + '/') === 0;
      });
      var key = parent ? parent.index : -1;
      (children[key] = children[key] || []).push(district);
    });
    var total = (children[-1] || []).reduce(function (sum, district) { return sum + district.area; }, 0) || 1;
    var cut = (children[-1] || []).slice();
    var whole = {};
    for (var guard = 0; guard < 400; guard += 1) {
      var next = cut.filter(function (district) { return children[district.index]?.length && !whole[district.index] && district.area > total * o.cellShare; })
        .sort(function (a, b) { return b.area - a.area || a.index - b.index; })[0];
      if (!next) { break; }
      if (cut.length - 1 + children[next.index].length > o.maxCells) { whole[next.index] = true; continue; }
      cut.splice.apply(cut, [cut.indexOf(next), 1].concat(children[next.index]));
    }
    return cut.map(function (district) {
      var entry = climate?.folders?.[district.path] || null;
      return { district: district, climate: entry, condition: entry ? entry.condition : 'fair', index: district.index };
    }).sort(function (a, b) { return a.index - b.index; });
  }

  /** The cell a file is in (by path), or null. */
  function cellOfPath(cells, path) {
    var best = null;
    (cells || []).forEach(function (cell) {
      var prefix = cell.district.path + '/';
      if (String(path).indexOf(prefix) === 0 && (!best || cell.district.path.length > best.district.path.length)) { best = cell; }
    });
    return best;
  }

  /** A building's colour in the Climate layer: slate, warmed by sunshine, violet with storm, greyed by fog. */
  function climateColor(file, dimmed) {
    var c = file?.climate;
    if (!c) { return dimmed ? mixHex(CLIMATE_PAINT.base, DIM.color, DIM.mix) : CLIMATE_PAINT.base; }
    var hex = CLIMATE_PAINT.base;
    if (c.isTest) { hex = mixHex(hex, '#1e293b', 0.35); }
    hex = mixHex(hex, CLIMATE_PAINT.sun, 0.4 * c.sun * c.sun);
    hex = mixHex(hex, CLIMATE_PAINT.storm, 0.72 * c.storm);
    hex = mixHex(hex, CLIMATE_PAINT.fog, 0.5 * c.fog);
    return dimmed ? mixHex(hex, DIM.color, DIM.mix) : hex;
  }

  function climateName(condition) { return CLIMATE_LABEL[climateConditionOf(condition)]; }

  /** What a file's tests say, in a short phrase. */
  function testsPhrase(tests) {
    if (!tests) { return 'no evidence found'; }
    if (tests.source === 'coverage') { return percent(tests.coverage ?? tests.score) + ' line coverage'; }
    var parts = [];
    if (tests.pairedTest) { parts.push('has a test file'); } else if (tests.referencedByTest) { parts.push('a test names it'); } else { parts.push('no test names it'); }
    if (tests.testCoChange !== null && tests.testCoChange !== undefined) { parts.push(percent(tests.testCoChange) + ' co-changed with tests'); }
    return parts.join(', ');
  }

  function ownersPhrase(c) {
    if (!c || c.activeOwners === null) { return 'not known'; }
    if (c.orphaned) { return 'orphaned: no owner active'; }
    return c.activeOwners === 1 ? 'one active person knows it' : c.activeOwners + ' active owners';
  }

  /** The hover card of a file in the Climate layer: its district's sky and why, then the file's own signals (pure). */
  /** A reason as card lines: whole when it fits, else broken after its last comma that fits. */
  function cardLines(reason) {
    var text = String(reason || '');
    if (text.length <= CLIMATE.cardChars) { return [text]; }
    var cut = text.lastIndexOf(', ', CLIMATE.cardChars - 1);
    if (cut < 12) { return [compact(text, CLIMATE.cardChars)]; }
    return [text.slice(0, cut + 1), '   ' + compact(text.slice(cut + 2), CLIMATE.cardChars - 3)];
  }

  function climateTooltipModel(file, cell, climate) {
    if (!file) { return null; }
    var c = file.climate;
    if (!climate || !c) {
      return { title: String(file.path).split('/').pop(), subtitle: file.path, rows: [{ label: 'Climate', value: 'not known: recompute the forecast' }], accentColor: ACCENT };
    }
    var rows = [];
    if (cell?.climate) {
      rows.push({ label: 'District', value: compact(cell.district.path.split('/').slice(-3).join('/'), 34) + '   ' + climateName(cell.climate.condition) });
      // A long reason breaks at its comma rather than running off the card; the
      // file's four rows always fit under the reasons (CARD.maxRows is 10).
      var lines = [];
      cell.climate.reasons.slice(0, 3).forEach(function (reason) { lines = lines.concat(cardLines(reason)); });
      lines.slice(0, 5).forEach(function (line, i) { rows.push({ label: i === 0 ? 'Why' : '', value: line }); });
    }
    rows.push({ label: 'This file', value: climateName(c.condition) + (c.isTest ? '  (a test file)' : '') });
    rows.push({ label: 'Failure risk', value: compact(percent(c.risk) + '   #' + c.riskRank + ', ' + climate.risk.label, CLIMATE.cardChars) });
    rows.push({ label: 'Knowledge', value: ownersPhrase(c) });
    rows.push({ label: 'Tests', value: c.isTest ? '-' : testsPhrase(c.tests) });
    return {
      title: String(file.path).split('/').pop(),
      subtitle: file.path,
      rows: rows,
      accentColor: CLIMATE_COLOR[cell?.climate?.condition || c.condition] || ACCENT
    };
  }

  /** The panel in the Climate layer: districts by severity, the sources, the project's sky (pure). */
  function climatePanelModel(dataset, cells, focusDistrict) {
    var climate = dataset?.climate;
    if (!climate) {
      return {
        rows: [], metrics: [], backtestTitle: '', modelLine: '', trained: '',
        subtitle: dataset ? 'This forecast predates the city climate: press Recompute.' : ''
      };
    }
    var known = (cells || []).filter(function (cell) { return cell.climate; });
    var counts = { 'storm-fog': 0, storm: 0, fog: 0, sun: 0, fair: 0 };
    known.forEach(function (cell) { counts[cell.condition] += 1; });
    var rows = known.slice().sort(function (a, b) {
      return (CLIMATE_ORDER[a.condition] - CLIMATE_ORDER[b.condition])
        || (Math.max(b.climate.storm, b.climate.fog, b.climate.sun) - Math.max(a.climate.storm, a.climate.fog, a.climate.sun))
        || (a.district.path < b.district.path ? -1 : 1);
    }).slice(0, TOP_LIST).map(function (cell) {
      var strength = cell.condition === 'sun' ? cell.climate.sun : (cell.condition === 'fog' ? cell.climate.fog : (cell.condition === 'fair' ? 0.08 : cell.climate.storm));
      return {
        path: 'district:' + cell.district.path,
        district: cell.district.path,
        name: compact(cell.district.path, 38),
        p: strength,
        value: climateName(cell.condition),
        color: CLIMATE_COLOR[cell.condition],
        focused: focusDistrict === cell.district.path
      };
    });
    var project = climate.project;
    return {
      rows: rows,
      metrics: [
        { label: 'Storm districts', value: String(counts.storm + counts['storm-fog']) + (counts['storm-fog'] ? '  (' + counts['storm-fog'] + ' in fog)' : '') },
        { label: 'Fog districts', value: String(counts.fog + counts['storm-fog']) },
        { label: 'Sunny districts', value: String(counts.sun) },
        { label: 'Fair districts', value: String(counts.fair) },
        { label: 'Tested files', value: String(climate.tests.files) + (climate.tests.source === 'coverage' ? ' (coverage)' : (climate.tests.source === 'history' ? ' (history)' : '')) },
        { label: 'Districts drawn', value: String(known.length) }
      ],
      backtestTitle: 'Project: ' + climateName(project.condition) + (project.reasons[0] ? '. ' + project.reasons[0].replace(/^(Storm|Fog|Sun|Little sun|Fair): /, '') : ''),
      modelLine: 'Storms: ' + climate.risk.label + (climate.risk.id === 'external' && climate.risk.path ? ' (' + climate.risk.path + ')' : '') + (climate.risk.id === 'lm-lora' ? ' (fine-tuned on this project)' : '')
        + (climate.risk.rejected ? '. Ignored: ' + climate.risk.rejected : ''),
      trained: 'Sun: ' + climate.tests.label + (climate.tests.report ? ' (' + climate.tests.report + (climate.tests.stale ? ', older than the last commit' : '') + ')' : '')
        + (climate.solo ? '. Solo project: only orphaned code is foggy.' : '. Fog: one active person or nobody knows the code.'),
      subtitle: 'Districts by climate, most urgent first (select one to highlight it)'
    };
  }

  // ---- Scene ----------------------------------------------------------------

  function districtTop(v, district) {
    var top = plateBaseY(district.depth) + PLATE_HEIGHT;
    var prefix = district.path + '/';
    var sum = 0;
    var count = 0;
    v.files.forEach(function (file, index) {
      if (String(file.path).indexOf(prefix) === 0) {
        top = Math.max(top, v.tops[index]);
        sum += v.tops[index];
        count += 1;
      }
    });
    return { max: top, mean: count ? sum / count : top };
  }

  function buildClimate(v) {
    var T = three();
    var climate = v.dataset.climate;
    var cells = climateCells(v.layout.districts, climate);
    v.climateCells = cells;
    var random = seededRandom(hashString((v.dataset.history?.head || v.dataset.rootName || 'climate') + ':climate'));
    var deckPuffs = [];
    var fogPuffs = [];
    var shafts = [];
    var drops = [];
    var storms = [];
    cells.forEach(function (cell) {
      var c = cell.climate;
      if (!c) { return; }
      var d = cell.district;
      var tops = districtTop(v, d);
      cell.tops = tops;
      var stormy = c.storm >= CLIMATE.threshold;
      var foggy = c.fog >= CLIMATE.threshold;
      if (stormy) {
        var deckY = Math.max(CLIMATE.deckY, tops.max + CLIMATE.deckClearance);
        var count = Math.max(5, Math.min(14, Math.round(d.w * d.d / 0.022)));
        var puffScale = Math.max(0.07, Math.min(0.2, Math.sqrt(d.w * d.d / count) * 0.75));
        cell.deck = { y: deckY, scale: puffScale, start: deckPuffs.length, count: count, seed: random() * Math.PI * 2, flashing: false };
        for (var p = 0; p < count; p += 1) {
          deckPuffs.push({
            cell: cell,
            x: d.x + (random() - 0.5) * d.w * 0.8,
            z: d.z + (random() - 0.5) * d.d * 0.8,
            dy: random() * puffScale * 0.5,
            scale: puffScale * (0.75 + random() * 0.5)
          });
        }
        var dropCount = Math.round(24 + 40 * c.storm);
        for (var r = 0; r < dropCount; r += 1) {
          drops.push({ cell: cell, x: d.x + (random() - 0.5) * d.w * 0.75, z: d.z + (random() - 0.5) * d.d * 0.75, phase: random() });
        }
        storms.push(cell);
      }
      if (foggy) {
        // A bank hugging the roofs: from just over the plate to the district's mean roof line, never above its skyline.
        var fogCount = Math.max(4, Math.min(24, Math.round(d.w * d.d / 0.025 * (0.5 + 0.5 * c.fog))));
        var fogScale = Math.max(0.06, Math.min(0.24, Math.sqrt(d.w * d.d / fogCount) * 1.05));
        var low = plateBaseY(d.depth) + PLATE_HEIGHT + 0.02;
        var high = Math.max(low + 0.02, Math.min(tops.max, tops.mean + 0.05));
        cell.fog = { start: fogPuffs.length, count: fogCount, low: low, high: high };
        for (var f = 0; f < fogCount; f += 1) {
          fogPuffs.push({
            cell: cell,
            x: d.x + (random() - 0.5) * d.w * 0.85,
            z: d.z + (random() - 0.5) * d.d * 0.85,
            y: low + random() * (high - low),
            scale: fogScale * (0.8 + random() * 0.45),
            phase: random() * Math.PI * 2
          });
        }
      }
      if (cell.condition === 'sun') {
        shafts.push(cell);
      }
    });
    deckPuffs = deckPuffs.slice(0, CLIMATE.maxDeckPuffs);
    fogPuffs = fogPuffs.slice(0, CLIMATE.maxFogPuffs);
    v.climate = { cells: cells, deckPuffs: deckPuffs, fogPuffs: fogPuffs, shafts: shafts, drops: drops, storms: storms, flashes: 0, nextFlash: 900, flashCell: null, flashStart: 0 };

    // Storm decks.
    var puffGeometry = trackResource(v, new T.IcosahedronGeometry(1, 1));
    var deckMaterial = trackResource(v, new T.MeshStandardMaterial({ roughness: 1, metalness: 0, transparent: true, opacity: 0.94 }));
    var deck = new T.InstancedMesh(puffGeometry, deckMaterial, Math.max(1, deckPuffs.length));
    deck.count = deckPuffs.length;
    deck.name = 'forecastClimateDecks';
    v.climateDeck = deck;
    v.group.add(deck);
    paintDecks(v, 0);
    placeDecks(v, 0);

    // Rain under the decks.
    var rainPositions = new Float32Array(Math.max(1, drops.length) * 6);
    var rainGeometry = trackResource(v, new T.BufferGeometry());
    var rainAttribute = new T.BufferAttribute(rainPositions, 3);
    rainAttribute.setUsage?.(T.DynamicDrawUsage);
    rainGeometry.setAttribute('position', rainAttribute);
    var rain = new T.LineSegments(rainGeometry, trackResource(v, new T.LineBasicMaterial({ color: COLORS.rain, transparent: true, opacity: 0.75, depthWrite: false })));
    rain.frustumCulled = false;
    rain.name = 'forecastClimateRain';
    v.climateRain = rain;
    v.climateRainPositions = rainPositions;
    v.group.add(rain);
    placeClimateRain(v, 370);

    // One bolt per storm, the strongest first, at most maxBolts.
    storms.slice().sort(function (a, b) { return b.climate.storm - a.climate.storm; }).slice(0, CLIMATE.maxBolts).forEach(function (cell) {
      var d = cell.district;
      var from = { x: d.x, y: cell.deck.y - cell.deck.scale * 0.3, z: d.z };
      var to = { x: d.x + (random() - 0.5) * 0.03, y: cell.tops.max + 0.004, z: d.z };
      var mesh = new T.Mesh(trackResource(v, boltGeometry(T, from, to, random)), trackResource(v, new T.MeshBasicMaterial({ color: COLORS.bolt, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })));
      mesh.visible = false;
      mesh.name = 'forecastClimateBolt';
      cell.bolt = mesh;
      v.group.add(mesh);
    });
    // Built once: the lightning tick allocates nothing per frame.
    v.climate.boltCells = storms.filter(function (cell) { return cell.bolt; });
    v.climate.boltWeight = v.climate.boltCells.reduce(function (sum, cell) { return sum + cell.climate.storm; }, 0);
    v.climateLight = new T.PointLight('#c7d2fe', 0, 2.4, 2);
    v.group.add(v.climateLight);

    // Fog banks.
    var fogMaterial = trackResource(v, new T.MeshBasicMaterial({ color: CLIMATE_PAINT.fogPuff, transparent: true, opacity: 0.34, depthWrite: false }));
    var fog = new T.InstancedMesh(puffGeometry, fogMaterial, Math.max(1, fogPuffs.length));
    fog.count = fogPuffs.length;
    fog.name = 'forecastClimateFog';
    fog.renderOrder = 2;
    v.climateFog = fog;
    v.group.add(fog);
    placeFog(v, 0);

    // Sun shafts: an open cone of light from above onto each sunny district, brighter the sunnier.
    var shaftGeometry = trackResource(v, new T.CylinderGeometry(0.18, 1, 1, 20, 1, true));
    shaftGeometry.translate(0, 0.5, 0);
    var shaftMaterial = trackResource(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.075, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }));
    var shaftMesh = new T.InstancedMesh(shaftGeometry, shaftMaterial, Math.max(1, shafts.length));
    shaftMesh.count = shafts.length;
    shaftMesh.name = 'forecastClimateShafts';
    shafts.forEach(function (cell, i) {
      var d = cell.district;
      // A beam, not a wall: never wider than a few lots, whatever the district's size.
      var radius = Math.min(0.22, Math.min(d.w, d.d) * 0.42);
      var base = cell.tops.mean;
      v.matrix.makeScale(radius, Math.max(0.1, CLIMATE.shaftTop - base), radius);
      v.matrix.setPosition(d.x, base, d.z);
      shaftMesh.setMatrixAt(i, v.matrix);
      shaftMesh.setColorAt(i, v.color.set(mixHex('#000000', CLIMATE_PAINT.shaft, 0.35 + 0.65 * cell.climate.sun)));
    });
    shaftMesh.instanceMatrix.needsUpdate = true;
    if (shaftMesh.instanceColor) { shaftMesh.instanceColor.needsUpdate = true; }
    v.climateShafts = shaftMesh;
    v.group.add(shaftMesh);

    buildClimateLegend(v);
    setClimateVisible(v, false);
  }

  function paintDecks(v, flash) {
    var deck = v.climateDeck;
    if (!deck) { return; }
    v.climate.deckPuffs.forEach(function (puff, i) {
      var cell = puff.cell;
      var base = cell.climate.fog >= CLIMATE.threshold ? CLIMATE_PAINT.deckFog : CLIMATE_PAINT.deck;
      var hex = cell === v.climate.flashCell && flash > 0 ? mixHex(base, COLORS.stormFlash, flash * 0.6) : base;
      deck.setColorAt(i, v.color.set(mixHex(hex, '#ffffff', 0.1 * (puff.dy / Math.max(1e-6, cell.deck.scale * 0.5)))));
    });
    if (deck.instanceColor) { deck.instanceColor.needsUpdate = true; }
  }

  function placeDecks(v, timeMs) {
    var t = timeMs / 1000;
    v.climate.deckPuffs.forEach(function (puff, i) {
      var cell = puff.cell;
      var bob = state.motion ? Math.sin(t * 0.5 + cell.deck.seed + i) * 0.006 : 0;
      v.matrix.makeScale(puff.scale, puff.scale * 0.55, puff.scale * 0.85);
      v.matrix.setPosition(puff.x, cell.deck.y + puff.dy + bob, puff.z);
      v.climateDeck.setMatrixAt(i, v.matrix);
    });
    v.climateDeck.instanceMatrix.needsUpdate = true;
  }

  function placeClimateRain(v, timeMs) {
    var positions = v.climateRainPositions;
    var list = v.climate.drops;
    var t = timeMs / 1000;
    for (var i = 0; i < list.length; i += 1) {
      var drop = list[i];
      var cell = drop.cell;
      var top = cell.deck.y - cell.deck.scale * 0.3;
      var bottom = cell.tops.mean + 0.004;
      var span = Math.max(0.05, top - bottom);
      var y = top - ((drop.phase + t * RAIN.speed / span) % 1) * span;
      var o = i * 6;
      positions[o] = drop.x;
      positions[o + 1] = y;
      positions[o + 2] = drop.z;
      positions[o + 3] = drop.x - 0.006;
      positions[o + 4] = Math.max(bottom, y - RAIN.length);
      positions[o + 5] = drop.z;
    }
    v.climateRain.geometry.attributes.position.needsUpdate = true;
  }

  function placeFog(v, timeMs) {
    var t = timeMs / 1000;
    v.climate.fogPuffs.forEach(function (puff, i) {
      // A slow sideways drift inside the district (a few centimetres), no vertical motion.
      var drift = state.motion ? Math.sin(t * 0.12 + puff.phase) * 0.018 : 0;
      v.matrix.makeScale(puff.scale * 1.4, puff.scale * 0.32, puff.scale);
      v.matrix.setPosition(puff.x + drift, puff.y, puff.z + drift * 0.4);
      v.climateFog.setMatrixAt(i, v.matrix);
    });
    v.climateFog.instanceMatrix.needsUpdate = true;
  }

  /**
   * Lightning for the whole sky: one storm at a time, one stroke that fades
   * (no second stroke, no strobe), and a gap of at least CLIMATE.flashGapMs
   * before the next anywhere. Reduced motion: every bolt steady and dim.
   */
  function tickClimateLightning(v, timeMs) {
    var c = v.climate;
    var withBolts = c.boltCells;
    if (!withBolts.length) { return; }
    var b;
    if (!state.motion) {
      for (b = 0; b < withBolts.length; b += 1) { withBolts[b].bolt.visible = true; withBolts[b].bolt.material.opacity = 0.5; }
      if (c.flashCell) { c.flashCell = null; paintDecks(v, 0); }
      v.climateLight.intensity = 0;
      return;
    }
    if (!c.flashCell && timeMs >= c.nextFlash) {
      // Stormier districts flash more often: pick by weight, deterministically from the time.
      var pick = ((Math.sin(timeMs * 12.9898) + 1) / 2) * c.boltWeight;
      c.flashCell = withBolts[0];
      for (b = 0; b < withBolts.length; b += 1) {
        pick -= withBolts[b].climate.storm;
        if (pick <= 0) { c.flashCell = withBolts[b]; break; }
      }
      c.flashStart = timeMs;
      c.flashes += 1;
      c.nextFlash = timeMs + climateFlashGap(c.flashes, withBolts.length);
    }
    var intensity = 0;
    if (c.flashCell) {
      var k = (timeMs - c.flashStart) / CLIMATE.flashMs;
      // The stroke lights at once and fades: its first frame is always drawn
      // at full strength, so a slow frame rate shortens a flash, never skips it.
      c.flashFrames = (c.flashFrames || 0) + 1;
      if (k >= 1 && c.flashFrames > 1) {
        c.flashCell.bolt.visible = false;
        c.flashCell = null;
        c.flashFrames = 0;
        paintDecks(v, 0);
      } else {
        intensity = c.flashFrames === 1 ? 1 : Math.max(0, 1 - k);
        c.flashCell.bolt.visible = true;
        c.flashCell.bolt.material.opacity = intensity;
        v.climateLight.position.set(c.flashCell.district.x, c.flashCell.deck.y - 0.05, c.flashCell.district.z);
        paintDecks(v, intensity);
      }
    }
    v.climateLight.intensity = intensity * 1.8;
  }

  /** The gap before the next flash anywhere (ms): never under CLIMATE.flashGapMs, longer with fewer storms. */
  function climateFlashGap(flashCount, storms) {
    var jitter = ((Math.sin(flashCount * 78.233) + 1) / 2) * 1800;
    return CLIMATE.flashGapMs + jitter + Math.max(0, 4 - storms) * 500;
  }

  function tickClimate(v, timeMs) {
    if (!v?.climate) { return; }
    if (state.motion) {
      placeDecks(v, timeMs);
      placeClimateRain(v, timeMs);
      placeFog(v, timeMs);
    }
    tickClimateLightning(v, timeMs);
  }

  /** The script cost of the layer per frame, measured over `frames` frames 16 ms apart; the layer's state is restored after. */
  function profileClimate(v, frames) {
    if (!v?.climate) { return null; }
    var n = Math.max(1, Number(frames) || 600);
    var saved = { flashes: v.climate.flashes, nextFlash: v.climate.nextFlash, flashCell: v.climate.flashCell, flashStart: v.climate.flashStart };
    var start = performance.now();
    for (var i = 0; i < n; i += 1) { tickClimate(v, 100000 + i * 16); }
    var perFrame = (performance.now() - start) / n;
    var flashes = v.climate.flashes - saved.flashes;
    if (v.climate.flashCell) { v.climate.flashCell.bolt.visible = false; }
    Object.assign(v.climate, saved, { flashFrames: 0 });
    paintDecks(v, 0);
    settleClimate(v);
    return { frames: n, msPerFrame: perFrame, flashes: flashes };
  }

  function settleClimate(v) {
    if (!v?.climate) { return; }
    placeDecks(v, 0);
    placeClimateRain(v, 370);
    placeFog(v, 0);
    tickClimateLightning(v, 0);
  }

  function setClimateVisible(v, visible) {
    [v.climateDeck, v.climateRain, v.climateFog, v.climateShafts, v.climateLight].forEach(function (object) { if (object) { object.visible = visible; } });
    (v.climate?.storms || []).forEach(function (cell) { if (cell.bolt && !visible) { cell.bolt.visible = false; } });
    if (v.climateLight && !visible) { v.climateLight.intensity = 0; }
    if (v.climate && !visible) { v.climate.flashCell = null; }
  }

  function buildClimateLegend(v) {
    var legend = entity('a-entity', { visible: 'false' });
    CLIMATE_LEGEND.forEach(function (item, order) {
      var x = -CAPTION.width / 2 + 0.16 + order * 1.12;
      legend.appendChild(entity('a-circle', { position: x + ' -0.085 0.002', radius: 0.03, material: 'color: ' + CLIMATE_COLOR[item.kind] + '; shader: flat' }));
      legend.appendChild(text(item.text, (x + 0.06) + ' -0.085 0.002', 1.0, '#cbd5e1', 'left', 30));
    });
    v.caption.appendChild(legend);
    v.climateLegend = legend;
  }

  /** Where a district's plate sits above its sky. */
  function climateLabelAnchor(cell) {
    var d = cell.district;
    var y = cell.deck ? cell.deck.y + cell.deck.scale + 0.08 : (cell.tops ? cell.tops.max + 0.12 : 0.3);
    return { x: d.x, y: y, z: d.z };
  }

  /** The districts worth a plate: the strongest storms, fog and sunshine, by intensity. */
  function notableCells(cells) {
    return (cells || []).filter(function (cell) { return cell.climate && cell.condition !== 'fair'; })
      .sort(function (a, b) {
        var sa = Math.max(a.climate.storm, a.climate.fog, a.climate.sun);
        var sb = Math.max(b.climate.storm, b.climate.fog, b.climate.sun);
        return (CLIMATE_ORDER[a.condition] - CLIMATE_ORDER[b.condition]) || (sb - sa) || (a.index - b.index);
      })
      .slice(0, CLIMATE.labels);
  }

  /**
   * Lifts a plate until it clears the plates already placed (seen from the
   * front of the table: overlapping in x and height, near in depth).
   */
  function stackLabel(placed, anchor, width) {
    var spot = { x: anchor.x, y: anchor.y, z: anchor.z, width: width };
    for (var guard = 0; guard < 12; guard += 1) {
      var hit = placed.find(function (other) {
        return Math.abs(other.x - spot.x) < (other.width + spot.width) / 2 + 0.02 && Math.abs(other.y - spot.y) < 0.1 && Math.abs(other.z - spot.z) < 0.9;
      });
      if (!hit) { break; }
      spot.y = hit.y + 0.1;
    }
    placed.push(spot);
    return spot;
  }

  /** The placer id of the i-th district plate. */
  function climatePlateId(i) { return 'climate-plate-' + i; }

  /**
   * A district plate through the overlay placer: it yields to the banner,
   * the tour card and the file card, and a weaker district's plate to a
   * stronger one's. Without a placer it simply sits at home.
   */
  function placeClimatePlate(v, i, label, width, home) {
    placeOverlay(v, climatePlateId(i), label.el, {
      width: width + 0.02, height: 0.11, priority: OVERLAY_PRIORITY.plate + i, facing: 'fixed'
    }, home);
  }

  /** Hands a plate back to the layers that place it themselves. */
  function releaseClimatePlate(v, i) {
    var placer = v?.placer;
    if (placer?.has(climatePlateId(i))) { placer.remove(climatePlateId(i)); }
  }

  /** Called by every other layer before it positions the plates. */
  function releaseClimatePlates(v) {
    (v?.labels || []).forEach(function (label, i) { releaseClimatePlate(v, i); });
  }

  /** Plates and caption of the Climate layer. */
  function renderClimateOverlays(v) {
    var climate = v.dataset.climate;
    var notable = climate ? notableCells(v.climateCells) : [];
    var placed = [];
    v.labels.forEach(function (label, i) {
      var cell = notable[i];
      label.climateShown = !!cell;
      setNodeVisible(label.el, !!cell && !(v.cardIndex >= 0));
      if (!cell) { releaseClimatePlate(v, i); return; }
      var value = sceneText(compact(cell.district.path.split('/').slice(-2).join('/'), 30) + '  -  ' + climateName(cell.condition));
      var width = Math.max(0.3, value.length * 0.0335 + 0.07);
      var anchor = stackLabel(placed, climateLabelAnchor(cell), width);
      label.back.setAttribute('width', width);
      // The stack keeps plates of neighbouring districts apart on the table;
      // the shared placer (#611) then parts what still meets as the viewer
      // sees it (plates of districts far apart in depth, from a low angle).
      placeClimatePlate(v, i, label, width, { x: anchor.x, y: anchor.y, z: anchor.z + CITY.z });
      setText(label.text, value, cell.condition === 'sun' ? '#fde68a' : (cell.condition === 'fog' ? '#e2e8f0' : '#ddd6fe'));
    });
    setText(v.captionTitle, 'CODE FORECAST  -  City climate');
    setText(v.captionSub, climate
      ? 'Storms: ' + climate.risk.label + '. Fog: code only one active person (or nobody) knows. Sun: ' + climate.tests.label + '.'
      : 'This forecast predates the city climate: recompute it to see storms, fog and sunshine per district.');
  }

  /**
   * The district plates step back while a file card is up: the card names the
   * district itself, and close up a plate in front of it hid its rows.
   */
  function yieldClimateLabels(v) {
    if (!v?.labels || state.layer !== 'climate') { return; }
    var carded = v.cardIndex >= 0;
    v.labels.forEach(function (label) { setNodeVisible(label.el, !!label.climateShown && !carded); });
  }

  function climateSnapshot(v) {
    if (!v?.climate) { return null; }
    var counts = { 'storm-fog': 0, storm: 0, fog: 0, sun: 0, fair: 0 };
    v.climateCells.forEach(function (cell) { if (cell.climate) { counts[cell.condition] += 1; } });
    return {
      available: !!v.dataset.climate,
      cells: v.climateCells.length,
      conditions: counts,
      deckPuffs: v.climate.deckPuffs.length,
      fogPuffs: v.climate.fogPuffs.length,
      shafts: v.climate.shafts.length,
      drops: v.climate.drops.length,
      bolts: v.climate.storms.filter(function (cell) { return !!cell.bolt; }).length,
      flashes: v.climate.flashes,
      visible: !!v.climateDeck?.visible,
      risk: v.dataset.climate?.risk?.label || '',
      tests: v.dataset.climate?.tests?.source || 'none',
      focusDistrict: state.focusDistrict,
      labelsShown: (v.labels || []).filter(function (label) { return label.el?.object3D?.visible; }).length
    };
  }

  // ---- Controls ---------------------------------------------------------------

  /** Highlights a district (dims the rest) and flies the desktop camera over it; null clears it. */
  function focusDistrict(path) {
    state.focusDistrict = path || null;
    if (!view) { renderPanel(); return null; }
    paintCity(view);
    renderPanel();
    if (!state.focusDistrict) { return null; }
    var cell = (view.climateCells || []).find(function (candidate) { return candidate.district.path === state.focusDistrict; });
    var flyTo = root.CodeXRCommonRuntime?.flyCameraTo;
    if (!cell || typeof flyTo !== 'function') { return null; }
    var T = three();
    var d = cell.district;
    view.group.updateMatrixWorld?.(true);
    var box = new T.Box3();
    var corner = new T.Vector3();
    var top = cell.deck ? cell.deck.y + cell.deck.scale : (cell.tops ? cell.tops.max : 0.3);
    for (var i = 0; i < 8; i += 1) {
      corner.set(d.x + (i & 1 ? 0.5 : -0.5) * d.w, i & 2 ? top : 0, d.z + (i & 4 ? 0.5 : -0.5) * d.d);
      box.expandByPoint(view.group.localToWorld(corner));
    }
    return flyTo({ minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z },
      { label: d.path, elevation: 0.85, margin: 1.6, minDistance: 2.0, reduced: !state.motion ? true : undefined });
  }

  function focusDistrictRow(index) {
    var entry = refs.pageRows?.[index];
    if (!entry || entry.district === undefined) { return; }
    focusDistrict(state.focusDistrict === entry.district ? null : entry.district);
  }

  /** Is a file outside the focused district (the Climate layer dims it)? */
  function outsideFocusDistrict(file) {
    return !!state.focusDistrict && String(file.path).indexOf(state.focusDistrict + '/') !== 0;
  }
