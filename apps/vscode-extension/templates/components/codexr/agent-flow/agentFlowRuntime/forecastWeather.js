// == agentFlowRuntime.js | forecastWeather (assembled per manifest.json; see COMPONENTS.md) ==
  // Agent Flow meets Code Forecast (#633, docs/agent-flow/forecast-weather.md).
  // The server joins the folder's forecast to the dataset (`dataset.forecast`,
  // src/core/agent-flow/agentFlowForecast.ts); this part only draws it, the
  // model never runs here:
  //   clouds   one InstancedMesh of flat puffs in the cloud band (skyLayers.js),
  //            dark over storm buildings, grey over rain, pale over clouds
  //   rain     one LineSegments, positions rewritten in place, under storm and rain
  //   bolts    a pool of two ribbon meshes sharing one unit geometry, scaled
  //            down to the roof: an ambient flicker now and then, and a strike
  //            when a write lands on a storm building (a risky edit)
  //   card     a "Risky edit" legend (the legends system and the label placer)
  // Plus the turn summary on the controller ("this turn touched N storm files").
  // Everything that depends on the playhead (which cells stand, the card, the
  // charged storm) is recomputed from it, so seeking is exact. No allocation
  // per frame: matrices, colours and vectors are reused; reduced motion draws
  // still clouds, no rain motion and a steady bolt over a risky edit.

  var FORECAST_SKY = {
    minRadius: 0.05, maxRadius: 0.12, stormBoost: 1.15,
    maxStorms: 14, maxRain: 10, maxClouds: 6,
    stormPuffs: 6, rainPuffs: 5, cloudPuffs: 3,
    stormDrops: 16, rainDrops: 9, dropSpeed: 0.6, dropLength: 0.035,
    strikeMs: 900, ambientMinMs: 3800, ambientMaxMs: 9000, ambientMs: 420,
    bobMetres: 0.004
  };
  var FORECAST_COLORS = {
    storm: '#566078', rain: '#8d99ae', cloud: '#cdd5e1', flash: '#e0e7ff',
    bolt: '#eef2ff', glow: '#fef08a', drop: '#93c5fd', risk: '#facc15', strikeRing: '#fde047'
  };
  // Short names for the model's features (forecastModels.ts FORECAST_FEATURES):
  // a card cell prints 12 characters; "3w" is the last three forecast windows.
  // Plain ASCII only: the scene's MSDF font has no middle dot or arrows.
  var FORECAST_FEATURE_NAMES = {
    changesRecent: 'Commits 1w', changes3w: 'Commits 3w', churn3w: 'Churn 3w',
    authors3w: 'Authors 3w', fixes3w: 'Fixes 3w', fixesAll: 'Fixes ever',
    changesAll: 'Commits ever', age: 'Age', idle: 'Idle',
    size: 'Lines', coupling: 'Co-changed',
    // The v2 features (#626).
    recency: 'Recency', fixDensity: 'Fix share', ownership: 'Top author', authorsAll: 'Authors ever',
    churnTrend: 'Churn trend', coChangeMax: 'Co-change', coChangePartners: 'Co-partners',
    dirActivity: 'Sibling edits', isTest: 'Test file'
  };
  // Features whose value is a share (0..1): printed as a percentage.
  var FORECAST_SHARE_FEATURES = { fixDensity: true, ownership: true, coChangeMax: true };

  /** A reason's raw value as the card prints it: counts whole, shares in %, the rest to one decimal. */
  function reasonValue(reason) {
    var value = Number(reason.value) || 0;
    if (FORECAST_SHARE_FEATURES[reason.feature]) { return Math.round(value * 100) + '%'; }
    if (reason.feature === 'isTest') { return value ? 'yes' : 'no'; }
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }

  // -- Pure model (the tests and the harness read these) ------------------------

  /** The dataset's forecast block, checked against the city; null without one. */
  function normalizeForecast(raw, fileCount) {
    if (!raw || typeof raw !== 'object') { return null; }
    var status = raw.status === 'ready' || raw.status === 'loading' ? raw.status : 'unavailable';
    var valid = function (index) { return Number.isInteger(index) && index >= 0 && index < fileCount; };
    var byFile = {};
    var files = (Array.isArray(raw.files) ? raw.files : []).filter(function (entry) {
      return entry && valid(Number(entry.file)) && (entry.weather === 'storm' || entry.weather === 'rain' || entry.weather === 'cloud');
    }).map(function (entry) {
      var clean = {
        file: Number(entry.file), weather: entry.weather,
        pFix: toNumber(entry.pFix, 0), pChange: toNumber(entry.pChange, 0),
        rankFix: toNumber(entry.rankFix, 0), rankChange: toNumber(entry.rankChange, 0),
        recentChanges: toNumber(entry.recentChanges, 0), recentFixes: toNumber(entry.recentFixes, 0),
        reasons: (Array.isArray(entry.reasons) ? entry.reasons : []).slice(0, 3).map(function (reason) {
          return { feature: String(reason?.feature || ''), label: String(reason?.label || ''), value: toNumber(reason?.value, 0) };
        }),
        forecastPath: entry.forecastPath ? String(entry.forecastPath) : ''
      };
      byFile[clean.file] = clean;
      return clean;
    });
    return {
      status: status,
      message: raw.message ? String(raw.message) : '',
      revision: toNumber(raw.revision, 0),
      files: files,
      byFile: byFile,
      storms: files.filter(function (entry) { return entry.weather === 'storm'; }).length
    };
  }

  /** Which buildings get which sky: every storm (by fix rank), then the top rain and cloud cells, capped. */
  function forecastCells(forecast) {
    if (!forecast || forecast.status !== 'ready') { return []; }
    var pick = function (weather, rankKey, cap) {
      return forecast.files.filter(function (entry) { return entry.weather === weather; })
        .sort(function (a, b) { return (a[rankKey] - b[rankKey]) || (a.file - b.file); })
        .slice(0, cap)
        .map(function (entry) { return { index: entry.file, kind: weather }; });
    };
    return pick('storm', 'rankFix', FORECAST_SKY.maxStorms)
      .concat(pick('rain', 'rankChange', FORECAST_SKY.maxRain))
      .concat(pick('cloud', 'rankChange', FORECAST_SKY.maxClouds));
  }

  /** The storm entries by file, or null when the forecast is off or has none (the director reads it). */
  function forecastStorms(forecast) {
    if (!state.toggles.forecast || !forecast || forecast.status !== 'ready' || !forecast.storms) { return null; }
    var storms = {};
    forecast.files.forEach(function (entry) { if (entry.weather === 'storm') { storms[entry.file] = entry; } });
    return storms;
  }

  /** The risky edit at `index`: a write step on a storm building, { step, file, entry }, else null. */
  function riskyEditAt(timeline, index, forecast) {
    var step = timeline?.steps?.[index];
    if (!step || step.kind !== 'write' || !forecast || forecast.status !== 'ready') { return null; }
    for (var i = 0; i < step.files.length; i += 1) {
      var entry = forecast.byFile[step.files[i]];
      if (entry && entry.weather === 'storm') { return { step: step, file: step.files[i], entry: entry }; }
    }
    return null;
  }

  /**
   * The playhead's turn so far: the storm buildings its steps touched and
   * wrote into, up to and including `index`. { turn, touched, written, text }.
   */
  function turnStormSummary(timeline, index, forecast) {
    var step = timeline?.steps?.[index];
    if (!step || !forecast || forecast.status !== 'ready') { return null; }
    var touched = {};
    var written = {};
    var counts = { touched: 0, written: 0 };
    for (var i = index; i >= 0 && timeline.steps[i].turn === step.turn; i -= 1) {
      var s = timeline.steps[i];
      for (var f = 0; f < s.files.length; f += 1) {
        var file = s.files[f];
        if (forecast.byFile[file]?.weather !== 'storm') { continue; }
        if (!touched[file]) { touched[file] = true; counts.touched += 1; }
        if (s.kind === 'write' && !written[file]) { written[file] = true; counts.written += 1; }
      }
    }
    var text = 'This turn touched ' + counts.touched + ' storm file' + (counts.touched === 1 ? '' : 's')
      + (counts.written ? ' (' + counts.written + ' written)' : '');
    return { turn: step.turn, touched: counts.touched, written: counts.written, text: text };
  }

  function percent(value) { return Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100) + '%'; }

  /** The "Risky edit" card: the file, its fix risk, the history behind it and the turn so far. */
  function riskCardModel(files, risk, summary) {
    var file = files[risk.file] || { name: '?' };
    var entry = risk.entry;
    var rows = [
      { label: 'Bug-fix risk', value: percent(entry.pFix) },
      { label: 'Change risk', value: percent(entry.pChange) },
      { label: 'Fix rank', value: entry.rankFix > 0 ? '#' + entry.rankFix : '-' },
      { label: 'This turn', value: summary ? summary.touched + ' storm' + (summary.touched === 1 ? '' : 's') : '-' }
    ];
    entry.reasons.forEach(function (reason) {
      rows.push({ label: FORECAST_FEATURE_NAMES[reason.feature] || compact(reason.label, 12), value: reasonValue(reason) });
    });
    return {
      title: file.name,
      subtitle: 'Risky edit: ' + percent(entry.pFix) + ' bug-fix risk, ' + entry.recentFixes + ' recent fixes',
      accentColor: FORECAST_COLORS.risk,
      rows: rows
    };
  }

  /** The controller line under the step: the forecast's state and the turn so far. */
  function forecastPanelLine(forecast, summary) {
    if (!forecast) { return ''; }
    if (!state.toggles.forecast) { return 'Forecast hidden'; }
    if (forecast.status === 'loading') { return 'Forecast: ' + (forecast.message || 'computing from the Git history...'); }
    if (forecast.status !== 'ready') { return 'Forecast unavailable: ' + (forecast.message || 'no forecast for this folder'); }
    var head = 'Forecast: ' + forecast.storms + ' storm' + (forecast.storms === 1 ? '' : 's');
    return summary ? head + '  -  ' + summary.text : head;
  }

  // -- Scene --------------------------------------------------------------------

  function cloudRadius(file, kind) {
    var base = Math.sqrt(Math.max(1e-6, file.w * file.d)) * 0.9;
    var radius = Math.max(FORECAST_SKY.minRadius, Math.min(FORECAST_SKY.maxRadius, base));
    return kind === 'storm' ? radius * FORECAST_SKY.stormBoost : (kind === 'cloud' ? radius * 0.8 : radius);
  }

  /** A jagged bolt from (0, 1, 0) down to (0, 0, 0) with one branch: two crossed ribbons, unit height. */
  function unitBoltGeometry(T, random) {
    var points = [];
    var segments = 8;
    for (var s = 0; s <= segments; s += 1) {
      var t = s / segments;
      var jitter = s === 0 || s === segments ? 0 : (random() - 0.5) * 0.045;
      points.push([jitter, 1 - t, (random() - 0.5) * 0.015]);
    }
    var at = points[3];
    var branch = [at, [at[0] + 0.035, at[1] - 0.12, at[2]], [at[0] + 0.05, at[1] - 0.22, at[2]]];
    var positions = [];
    function ribbon(path, width) {
      for (var i = 0; i < path.length - 1; i += 1) {
        var a = path[i];
        var b = path[i + 1];
        [[width, 0], [0, width]].forEach(function (offset) {
          var ox = offset[0] / 2;
          var oz = offset[1] / 2;
          positions.push(
            a[0] - ox, a[1], a[2] - oz, a[0] + ox, a[1], a[2] + oz, b[0] + ox, b[1], b[2] + oz,
            a[0] - ox, a[1], a[2] - oz, b[0] + ox, b[1], b[2] + oz, b[0] - ox, b[1], b[2] - oz
          );
        });
      }
    }
    ribbon(points, 0.026);
    ribbon(branch, 0.011);
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    return geometry;
  }

  function forecastRandom(seed) {
    var value = seed >>> 0;
    return function () {
      value = (value * 1664525 + 1013904223) >>> 0;
      return value / 4294967296;
    };
  }

  /** Builds the weather for the view's dataset (nothing without a ready forecast). */
  function buildForecastWeather(v) {
    var forecast = normalizeForecast(v.dataset?.forecast, v.files.length);
    var w = { forecast: forecast, key: forecastKey(v.dataset?.forecast), cells: [], puffs: [], drops: [], bolts: [], resources: [], group: null, charged: -1, chargedSeq: -1, strike: null, nextAmbient: 0, strikes: 0, ambient: 0, summary: null, hidden: {} };
    v.forecastWeather = w;
    var cells = forecastCells(forecast);
    if (!cells.length) { return w; }
    var T = three();
    var keep = function (resource) { w.resources.push(resource); return resource; };
    var random = forecastRandom(7919 * (forecast.revision + 1) + v.files.length);
    var group = new T.Group();
    group.name = 'agentFlowForecastWeather';
    w.group = group;
    w.matrix = new T.Matrix4();
    w.color = new T.Color();
    w.flashColor = new T.Color(FORECAST_COLORS.flash);
    w.white = new T.Color('#ffffff');
    w.y = cloudAltitude(v);
    cells.forEach(function (cell) {
      var file = v.files[cell.index];
      cell.radius = cloudRadius(file, cell.kind);
      cell.x = file.x;
      cell.z = file.z;
      cell.seed = random() * Math.PI * 2;
      cell.puffStart = w.puffs.length;
      cell.puffCount = cell.kind === 'storm' ? FORECAST_SKY.stormPuffs : (cell.kind === 'rain' ? FORECAST_SKY.rainPuffs : FORECAST_SKY.cloudPuffs);
      cell.shown = true;
      cell.flash = 0;
      for (var p = 0; p < cell.puffCount; p += 1) {
        var angle = (p / cell.puffCount) * Math.PI * 2 + random();
        var spread = p === 0 ? 0 : cell.radius * (0.45 + random() * 0.3);
        w.puffs.push({
          cell: cell, dx: Math.cos(angle) * spread, dz: Math.sin(angle) * spread * 0.75,
          dy: p === 0 ? 0.008 : random() * 0.01, scale: cell.radius * (p === 0 ? 0.85 : 0.55 + random() * 0.25)
        });
      }
      w.cells.push(cell);
    });

    var puffGeometry = keep(new T.IcosahedronGeometry(1, 2));
    var cloudMaterial = keep(new T.MeshStandardMaterial({ roughness: 1, metalness: 0, emissive: '#2a3140', emissiveIntensity: 0.6, transparent: true, opacity: 0.94, depthWrite: true }));
    var clouds = new T.InstancedMesh(puffGeometry, cloudMaterial, Math.max(1, w.puffs.length));
    clouds.count = w.puffs.length;
    clouds.name = 'agentFlowForecastClouds';
    // Clouds never catch the pointer meant for the buildings below.
    clouds.raycast = function () {};
    w.clouds = clouds;
    group.add(clouds);

    w.cells.forEach(function (cell) {
      if (cell.kind === 'cloud') { return; }
      var count = cell.kind === 'storm' ? FORECAST_SKY.stormDrops : FORECAST_SKY.rainDrops;
      for (var d = 0; d < count; d += 1) {
        var r = Math.sqrt(random()) * cell.radius * 0.8;
        var a = random() * Math.PI * 2;
        w.drops.push({ cell: cell, dx: Math.cos(a) * r, dz: Math.sin(a) * r * 0.75, phase: random() });
      }
    });
    w.rainPositions = new Float32Array(Math.max(1, w.drops.length) * 6);
    var rainGeometry = keep(new T.BufferGeometry());
    var rainAttribute = new T.BufferAttribute(w.rainPositions, 3);
    rainAttribute.setUsage?.(T.DynamicDrawUsage);
    rainGeometry.setAttribute('position', rainAttribute);
    var rain = new T.LineSegments(rainGeometry, keep(new T.LineBasicMaterial({ color: FORECAST_COLORS.drop, transparent: true, opacity: 0.75, depthWrite: false })));
    rain.frustumCulled = false;
    rain.name = 'agentFlowForecastRain';
    rain.raycast = function () {};
    w.rain = rain;
    group.add(rain);

    var boltGeometry = keep(unitBoltGeometry(T, random));
    for (var b = 0; b < 2; b += 1) {
      var bolt = new T.Mesh(boltGeometry, keep(new T.MeshBasicMaterial({ color: FORECAST_COLORS.bolt, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })));
      bolt.visible = false;
      bolt.name = 'agentFlowForecastBolt';
      bolt.raycast = function () {};
      group.add(bolt);
      w.bolts.push({ mesh: bolt, cell: null, until: 0, start: 0, strong: false, length: 1 });
    }
    // The impact: a glow on the roof the strong bolt hits.
    var glow = new T.Sprite(keep(new T.SpriteMaterial({ map: glowTexture(v), color: FORECAST_COLORS.glow, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending })));
    glow.visible = false;
    glow.name = 'agentFlowForecastImpact';
    glow.raycast = function () {};
    w.glow = glow;
    group.add(glow);
    w.nextAmbient = 1200 + random() * 2000;
    w.random = random;
    v.group.add(group);
    paintForecastClouds(v);
    placeForecastClouds(v, 0);
    placeForecastRain(v, 370);
    syncForecastVisibility(v);
    return w;
  }

  /** What identifies the drawn weather: a new forecast (status or revision) rebuilds it. */
  function forecastKey(raw) {
    return raw ? String(raw.status) + ':' + toNumber(raw.revision, 0) + ':' + (Array.isArray(raw.files) ? raw.files.length : 0) : '';
  }

  function destroyForecastWeather(v) {
    var w = v?.forecastWeather;
    if (!w) { return; }
    if (w.group) { v.group.remove(w.group); }
    w.resources.forEach(function (resource) { try { resource.dispose?.(); } catch { /* already gone */ } });
    w.resources = [];
    showRiskLegend(v, null);
    v.forecastWeather = null;
  }

  /** A fresher dataset (live append, the forecast landing): the weather is rebuilt only when the forecast changed. */
  function refreshForecastWeather(v) {
    if (!v) { return; }
    if (v.forecastWeather && v.forecastWeather.key === forecastKey(v.dataset?.forecast)) {
      v.forecastWeather.forecast = normalizeForecast(v.dataset?.forecast, v.files.length);
      return;
    }
    destroyForecastWeather(v);
    buildForecastWeather(v);
  }

  function paintForecastClouds(v) {
    var w = v.forecastWeather;
    if (!w?.clouds) { return; }
    // Colours go through the reused THREE.Color (lerp, no hex strings): this runs every frame a bolt flickers.
    for (var c = 0; c < w.cells.length; c += 1) {
      var cell = w.cells[c];
      for (var p = 0; p < cell.puffCount; p += 1) {
        // Puffs higher in the cloud are lighter: it reads as volume.
        var shade = w.puffs[cell.puffStart + p].dy / 0.01;
        w.color.set(FORECAST_COLORS[cell.kind]);
        if (cell.flash > 0) { w.color.lerp(w.flashColor, Math.min(1, cell.flash)); }
        w.color.lerp(w.white, 0.1 * shade);
        w.clouds.setColorAt(cell.puffStart + p, w.color);
      }
    }
    if (w.clouds.instanceColor) { w.clouds.instanceColor.needsUpdate = true; }
  }

  function placeForecastClouds(v, timeMs) {
    var w = v.forecastWeather;
    var t = timeMs / 1000;
    for (var i = 0; i < w.puffs.length; i += 1) {
      var puff = w.puffs[i];
      var cell = puff.cell;
      var bob = state.motion ? Math.sin(t * 0.55 + cell.seed) * FORECAST_SKY.bobMetres : 0;
      var drift = state.motion ? Math.sin(t * 0.2 + cell.seed * 2) * 0.006 : 0;
      var s = cell.shown ? puff.scale : 0;
      w.matrix.makeScale(s, s * 0.36, s * 0.8);
      w.matrix.setPosition(cell.x + puff.dx + drift, w.y + puff.dy + bob, cell.z + puff.dz);
      w.clouds.setMatrixAt(i, w.matrix);
    }
    w.clouds.instanceMatrix.needsUpdate = true;
  }

  /** The roof under a cell now (city state arrays, no allocation). */
  function forecastRoof(v, index) {
    var c = v.city?.state;
    if (!c) { return 0; }
    return (c.baseY[index] || 0) + Math.max(0, c.heights[index] || 0);
  }

  function placeForecastRain(v, timeMs) {
    var w = v.forecastWeather;
    var positions = w.rainPositions;
    var t = timeMs / 1000;
    for (var i = 0; i < w.drops.length; i += 1) {
      var drop = w.drops[i];
      var cell = drop.cell;
      var o = i * 6;
      var x = cell.x + drop.dx;
      var z = cell.z + drop.dz;
      if (!cell.shown) {
        positions[o] = positions[o + 3] = x;
        positions[o + 1] = positions[o + 4] = w.y;
        positions[o + 2] = positions[o + 5] = z;
        continue;
      }
      var top = w.y - 0.02;
      var bottom = forecastRoof(v, cell.index) + 0.004;
      var span = Math.max(0.05, top - bottom);
      var fall = ((drop.phase + t * FORECAST_SKY.dropSpeed / span) % 1) * span;
      var y = top - fall;
      positions[o] = x;
      positions[o + 1] = y;
      positions[o + 2] = z;
      positions[o + 3] = x - 0.004;
      positions[o + 4] = Math.max(bottom, y - FORECAST_SKY.dropLength);
      positions[o + 5] = z;
    }
    w.rain.geometry.attributes.position.needsUpdate = true;
  }

  /** Shows the whole layer per the toggle, and hides a cell whose building is not standing at the playhead. */
  function syncForecastVisibility(v) {
    var w = v.forecastWeather;
    if (!w?.group) { return; }
    w.group.visible = !!state.toggles.forecast;
    var files = v.cityState?.files;
    var changed = false;
    w.cells.forEach(function (cell) {
      var fileState = files?.[cell.index];
      var shown = !fileState || (fileState.visible !== false && !fileState.deleted);
      if (shown !== cell.shown) { cell.shown = shown; changed = true; }
    });
    if (changed || !state.motion) {
      placeForecastClouds(v, 0);
      placeForecastRain(v, 370);
    }
  }

  /** Points one bolt of the pool from the cloud down to a cell's roof. */
  function aimBolt(v, bolt, cell) {
    var w = v.forecastWeather;
    // On the top of the stack when the floor accordion has this building open.
    var open = v.accordion && v.accordion.file === cell.index && v.accordion.layout ? v.accordion.layout.top : 0;
    var roof = Math.max(forecastRoof(v, cell.index), Number(open) || 0) + 0.003;
    var top = w.y - 0.012;
    bolt.cell = cell;
    bolt.mesh.position.set(cell.x, roof, cell.z);
    bolt.mesh.scale.set(1, Math.max(0.04, top - roof), 1);
  }

  /** A strike on a cell: strong (a risky edit) or ambient flicker. */
  function strikeCell(v, cell, timeMs, strong) {
    var w = v.forecastWeather;
    var bolt = strong ? w.bolts[0] : w.bolts[1];
    aimBolt(v, bolt, cell);
    bolt.start = timeMs;
    bolt.until = timeMs + (strong ? FORECAST_SKY.strikeMs : FORECAST_SKY.ambientMs);
    bolt.strong = !!strong;
    bolt.mesh.visible = true;
    // Bright from its first frame (the tick shapes the strokes after it).
    bolt.mesh.material.opacity = strong ? 1 : 0.6;
    cell.flash = strong ? 0.85 : 0.5;
    paintForecastClouds(v);
    if (strong) {
      w.strikes += 1;
      w.glow.position.set(cell.x, bolt.mesh.position.y, cell.z);
      w.glow.scale.set(0.16, 0.16, 1);
      w.glow.material.opacity = 1;
      w.glow.visible = true;
      var roof = { x: cell.x, y: forecastRoof(v, cell.index), z: cell.z };
      pulseRing(v, roof, FORECAST_COLORS.strikeRing, 0.02, Math.max(0.12, cell.radius * 1.4), 900, 0.1);
    } else {
      w.ambient += 1;
    }
  }

  function cellOf(w, fileIndex) {
    for (var i = 0; i < w.cells.length; i += 1) { if (w.cells[i].index === fileIndex) { return w.cells[i]; } }
    return null;
  }

  /**
   * At the playhead (renderAt, a toggle, a fresher dataset): which cells
   * stand, the risky edit's card and its storm charged, the turn summary.
   * A new risky edit strikes (with motion); the same one is not struck again.
   */
  function updateForecastWeather(v, cityState) {
    var w = v?.forecastWeather;
    if (!w) { return; }
    var forecast = w.forecast;
    var index = cityState ? cityState.stepIndex : -1;
    w.summary = state.toggles.forecast ? turnStormSummary(v.timeline, index, forecast) : null;
    // The band follows the skyline (the floor accordion lifts it).
    if (w.group) { w.y = cloudAltitude(v); }
    syncForecastVisibility(v);
    var risk = state.toggles.forecast && w.group ? riskyEditAt(v.timeline, index, forecast) : null;
    var cell = risk ? cellOf(w, risk.file) : null;
    var seq = risk ? risk.step.seq : -1;
    w.charged = risk ? risk.file : -1;
    showRiskLegend(v, risk ? riskCardModel(v.files, risk, w.summary) : null, risk ? risk.file : -1);
    if (seq !== w.chargedSeq) {
      w.chargedSeq = seq;
      if (cell && state.motion) { strikeCell(v, cell, w.clock || 0, true); }
    }
    if (!state.motion && w.group) { settleForecastBolts(v, cell); }
    // The playhead can move without a panel render (a hop landing): the line follows here.
    renderForecastLine();
  }

  /**
   * A hop toward the next step began (the step label already names it): the
   * previous risky edit's card goes now, not when the worker lands; the new
   * one (and its strike) comes with the landing (updateForecastWeather).
   */
  function forecastHopStarted(v, cityState) {
    var w = v?.forecastWeather;
    if (!w || w.chargedSeq < 0) { return; }
    var next = cityState ? riskyEditAt(v.timeline, cityState.stepIndex, w.forecast) : null;
    if (next && next.step.seq === w.chargedSeq) { return; }
    showRiskLegend(v, null);
  }

  /** Reduced motion: a steady, dim bolt over the risky edit's storm, nothing else. */
  function settleForecastBolts(v, cell) {
    var w = v.forecastWeather;
    w.bolts.forEach(function (bolt, i) {
      var on = i === 0 && !!cell;
      if (on) { aimBolt(v, bolt, cell); }
      bolt.mesh.visible = on;
      bolt.mesh.material.opacity = on ? 0.6 : 0;
      bolt.until = 0;
    });
    w.glow.visible = !!cell;
    if (cell) {
      w.glow.position.copy(w.bolts[0].mesh.position);
      w.glow.scale.set(0.12, 0.12, 1);
      w.glow.material.opacity = 0.5;
    }
    w.cells.forEach(function (c) { c.flash = 0; });
    paintForecastClouds(v);
  }

  function tickForecastWeather(v, dt, timeMs) {
    var w = v?.forecastWeather;
    if (!w?.group) { return; }
    w.clock = timeMs;
    if (!w.group.visible) { return; }
    // The band follows the skyline as the accordion opens (a loop over the
    // buildings, no allocation), a few times a second.
    if (timeMs - (w.bandAt || 0) >= 250) {
      w.bandAt = timeMs;
      var y = cloudAltitude(v);
      if (Math.abs(y - w.y) > 1e-4) {
        w.y = y;
        if (!state.motion) { placeForecastClouds(v, 0); placeForecastRain(v, 370); }
      }
    }
    if (!state.motion) { return; }
    placeForecastClouds(v, timeMs);
    placeForecastRain(v, timeMs);
    if (timeMs >= w.nextAmbient) {
      w.nextAmbient = timeMs + FORECAST_SKY.ambientMinMs + w.random() * (FORECAST_SKY.ambientMaxMs - FORECAST_SKY.ambientMinMs);
      var storms = 0;
      for (var s = 0; s < w.cells.length; s += 1) { if (w.cells[s].kind === 'storm' && w.cells[s].shown) { storms += 1; } }
      if (storms && w.bolts[1].until <= timeMs) {
        var pick = Math.floor(w.random() * storms);
        for (var k = 0; k < w.cells.length; k += 1) {
          var candidate = w.cells[k];
          if (candidate.kind !== 'storm' || !candidate.shown) { continue; }
          if (pick === 0) { strikeCell(v, candidate, timeMs, false); break; }
          pick -= 1;
        }
      }
    }
    var repaint = false;
    for (var b = 0; b < w.bolts.length; b += 1) {
      var bolt = w.bolts[b];
      if (!bolt.mesh.visible) { continue; }
      var cell = bolt.cell;
      if (timeMs >= bolt.until) {
        bolt.mesh.visible = false;
        if (bolt.strong) { w.glow.visible = false; }
        if (cell && cell.flash) { cell.flash = 0; repaint = true; }
        continue;
      }
      // Two strokes: a bright one, a dip, a second one fading out.
      var k2 = (timeMs - bolt.start) / Math.max(1, bolt.until - bolt.start);
      var intensity = k2 < 0.3 ? 1 : (k2 < 0.45 ? 0.2 : 0.9 * (1 - k2) / 0.55);
      intensity *= bolt.strong ? 1 : 0.6;
      bolt.mesh.material.opacity = intensity;
      if (bolt.strong) { w.glow.material.opacity = intensity; }
      if (cell) { cell.flash = intensity * (bolt.strong ? 0.85 : 0.5); repaint = true; }
    }
    if (repaint) { paintForecastClouds(v); }
  }

  /** Test hook: the weather as plain data. */
  function forecastSnapshot(v) {
    var w = v?.forecastWeather;
    if (!w) { return null; }
    var counts = { storm: 0, rain: 0, cloud: 0 };
    w.cells.forEach(function (cell) { counts[cell.kind] += 1; });
    var risk = v.legends?.risk;
    return {
      status: w.forecast ? w.forecast.status : 'none',
      storms: w.forecast ? w.forecast.storms : 0,
      cells: counts,
      shownCells: w.cells.filter(function (cell) { return cell.shown; }).length,
      puffs: w.puffs.length,
      drops: w.drops.length,
      visible: !!w.group?.visible,
      altitude: w.group ? w.y : null,
      charged: w.charged,
      strikes: w.strikes,
      ambient: w.ambient,
      boltVisible: w.bolts.some(function (bolt) { return bolt.mesh.visible; }),
      card: risk && risk.custom && risk.wrap?.object3D?.visible ? { file: risk.file, title: risk.custom.title, subtitle: risk.custom.subtitle, rows: risk.custom.rows.slice() } : null,
      summary: w.summary ? Object.assign({}, w.summary) : null,
      panelLine: forecastPanelLine(w.forecast, w.summary)
    };
  }

  // -- The "Risky edit" card (a legend role of its own) -------------------------

  /** Shows the risky edit's card over `fileIndex` (model null: hides it). */
  function showRiskLegend(v, model, fileIndex) {
    if (!model) {
      var shown = v.legends?.risk;
      if (!shown || !shown.custom) { return; }
      shown.custom = null;
      shown.file = -1;
      setNodeVisible(shown.wrap, false);
      setLeader(shown.leader, null);
      forgetLabel(v, 'legend:risk');
      layoutLegends(v);
      return;
    }
    var legend = ensureLegend(v, 'risk');
    if (!legend) { return; }
    legend.custom = model;
    legend.file = fileIndex;
    legend.floorIndex = -1;
    legend.station = null;
    fillLegend(legend, { building: model, floor: null });
    setNodeVisible(legend.wrap, true);
    layoutLegends(v);
  }
