// == forecastRuntime.js | sceneOverlays (assembled per manifest.json; see COMPONENTS.md) ==
  // Text in the scene (root coordinates: the city group sits CITY.z deeper):
  // name plates over the top of the forecast, the
  // caption lectern on the table's front edge, the hover card, the hint.
  // A handful of a-text entities in all (no per-building text).

  var CARD = { width: 1.75, rowStep: 0.062, maxRows: 10, pad: 0.07 };
  var CAPTION = { z: CITY.depth / 2 + 0.3, y: 0.09, tilt: -55, width: 4.6 };

  function describeReason(reason) {
    var value = Number(reason.value) || 0;
    var shown = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
    return shown + ' ' + reason.label;
  }

  function weatherName(kind) {
    return { storm: 'Storm', rain: 'Rain', cloud: 'Overcast', clear: 'Clear' }[kind] || 'Clear';
  }

  /** The hover card of a file (pure). */
  function tooltipModel(file, total, target) {
    if (!file) { return null; }
    var reasons = (file.reasons && file.reasons[target]) || [];
    var size = file.loc + ' lines' + (Number.isFinite(file.complexity) && file.complexity !== null ? ', complexity ' + fixed(file.complexity, 1) : '');
    var rows = [
      { label: 'Bug-fix risk', value: percent(file.pFix) + '   #' + file.rankFix + ' of ' + total },
      { label: 'Change risk', value: percent(file.pChange) + '   #' + file.rankChange + ' of ' + total },
      ...(file.learned ? [{ label: 'Fine-tuned', value: percent(target === 'change' ? file.learned.pChange : file.learned.pFix) + '   #' + (target === 'change' ? file.learned.rankChange : file.learned.rankFix) + ' (language model)' }] : []),
      { label: 'Sky', value: weatherName(file.weather) },
      { label: 'Size', value: size },
      { label: 'Last 3 windows', value: (file.recent?.changes || 0) + ' commits, ' + (file.recent?.fixes || 0) + ' fixes, ' + (file.recent?.authors || 0) + ((file.recent?.authors || 0) === 1 ? ' author' : ' authors') }
    ];
    if (!reasons.length) {
      rows.push({ label: 'Why', value: 'nothing stands out: a calm file' });
    }
    reasons.forEach(function (reason, i) {
      rows.push({ label: i === 0 ? 'Why (' + (target === 'fix' ? 'fix' : 'change') + ')' : '', value: '+' + fixed(reason.contribution, 2) + '  ' + describeReason(reason) });
    });
    return {
      title: String(file.path).split('/').pop(),
      subtitle: file.path,
      rows: rows,
      accentColor: WEATHER_COLOR[file.weather] || ACCENT
    };
  }

  function buildOverlays(v) {
    var rootEl = refs.root;
    v.overlayEls = [];
    // Name plates over the top of the list.
    v.labels = [];
    for (var i = 0; i < LABELS; i += 1) {
      var plate = entity('a-entity', { visible: 'false' });
      var back = entity('a-plane', { width: 0.6, height: 0.09, material: 'color: #0b1220; opacity: 0.85; transparent: true; shader: flat' });
      var label = text('', '0 0 0.002', 2.2, '#f8fafc', 'center', 60);
      plate.appendChild(back);
      plate.appendChild(label);
      rootEl.appendChild(plate);
      v.labels.push({ el: plate, back: back, text: label });
      v.overlayEls.push(plate);
    }
    // The caption lectern on the front edge.
    var caption = entity('a-entity', { position: '0 ' + CAPTION.y + ' ' + CAPTION.z, rotation: CAPTION.tilt + ' 0 0' });
    caption.appendChild(entity('a-plane', { width: CAPTION.width, height: 0.36, material: 'color: #0b1220; opacity: 0.9; transparent: true; shader: flat' }));
    caption.appendChild(entity('a-plane', { position: '0 0.178 0.001', width: CAPTION.width, height: 0.006, material: 'color: ' + ACCENT + '; shader: flat' }));
    v.captionTitle = text('', (-CAPTION.width / 2 + 0.12) + ' 0.1 0.002', 1.7, '#f8fafc', 'left', 44);
    v.captionSub = text('', (-CAPTION.width / 2 + 0.12) + ' 0.025 0.002', 2.5, '#94a3b8', 'left', 120);
    caption.appendChild(v.captionTitle);
    caption.appendChild(v.captionSub);
    var weatherLegend = entity('a-entity', {});
    ['storm', 'rain', 'cloud', 'clear'].forEach(function (kind, order) {
      var x = -CAPTION.width / 2 + 0.16 + order * 1.12;
      weatherLegend.appendChild(entity('a-circle', { position: x + ' -0.085 0.002', radius: 0.03, material: 'color: ' + WEATHER_COLOR[kind] + '; shader: flat' }));
      weatherLegend.appendChild(text(WEATHER_LABEL[kind], (x + 0.06) + ' -0.085 0.002', 1.0, '#cbd5e1', 'left', 30));
    });
    caption.appendChild(weatherLegend);
    v.weatherLegend = weatherLegend;
    rootEl.appendChild(caption);
    v.overlayEls.push(caption);
    v.caption = caption;
    // The hover card (our own: its rows carry sentences, not short metrics).
    v.card = buildCard(rootEl);
    v.overlayEls.push(v.card.el);
    renderOverlays(v);
  }

  function labelAnchor(v, index) {
    var cell = v.weather?.cells.find(function (candidate) { return candidate.index === index; });
    var top = buildingTop(v, index);
    if (cell && cell.kind !== 'cloud') {
      return { x: cell.x, y: cell.y + cell.radius * 0.95 + 0.08, z: cell.z };
    }
    return { x: top.x, y: top.y + 0.12, z: top.z };
  }

  /** Name plates and caption for the selected target. */
  function renderOverlays(v) {
    if (!v?.labels) { return; }
    if (state.layer === 'knowledge') { releaseClimatePlates(v); renderKnowledgeOverlays(v); return; }
    if (state.layer === 'climate') { renderClimateOverlays(v); return; }
    releaseClimatePlates(v);
    if (state.layer === 'team') { renderTeamOverlays(v); return; }
    var key = state.target === 'change' ? 'rankChange' : 'rankFix';
    var ranked = v.files.map(function (file, index) { return { file: file, index: index }; })
      .sort(function (a, b) { return a.file[key] - b.file[key]; })
      .slice(0, LABELS);
    v.labels.forEach(function (label, i) {
      var entry = ranked[i];
      setNodeVisible(label.el, !!entry);
      if (!entry) { return; }
      var p = state.target === 'change' ? entry.file.pChange : entry.file.pFix;
      var value = '#' + (i + 1) + '  ' + shortPath(entry.file.path, 26) + '  ' + percent(p);
      var anchor = labelAnchor(v, entry.index);
      label.el.setAttribute('position', anchor.x + ' ' + (anchor.y + (i % 2) * 0.07) + ' ' + (anchor.z + CITY.z));
      label.back.setAttribute('width', Math.max(0.3, value.length * 0.0335 + 0.07));
      setText(label.text, value, i < 3 ? '#fde68a' : '#f8fafc');
    });
    var history = v.dataset.history || {};
    var question = state.target === 'change' ? 'Which files change next' : 'Which files need a bug fix next';
    setText(v.captionTitle, 'CODE FORECAST  -  ' + question);
    setText(v.captionSub, 'Next ~' + (history.windowSize || 0) + ' commits. Learned from ' + (history.commits || 0) + ' commits of ' + (v.dataset.rootName || 'this project')
      + ' in ' + (history.windows || 0) + ' windows; the model never saw the window it was checked on.');
  }

  function buildCard(rootEl) {
    var el = entity('a-entity', { visible: 'false' });
    var left = -CARD.width / 2 + CARD.pad;
    var card = {
      el: el,
      border: entity('a-plane', { position: '0 0 -0.002', width: CARD.width + 0.02, height: 1, material: 'color: ' + ACCENT + '; opacity: 0.6; transparent: true; shader: flat' }),
      back: entity('a-plane', { width: CARD.width, height: 1, material: 'color: #0b1322; opacity: 0.97; transparent: true; shader: flat' }),
      bar: entity('a-plane', { width: 0.018, height: 1, material: 'color: ' + ACCENT + '; shader: flat' }),
      title: text('', left + ' 0 0.003', 1.62, '#f8fafc', 'left', 36),
      subtitle: text('', left + ' 0 0.003', 1.62, '#93a7c4', 'left', 72),
      rows: []
    };
    [card.border, card.back, card.bar, card.title, card.subtitle].forEach(function (node) { el.appendChild(node); });
    for (var i = 0; i < CARD.maxRows; i += 1) {
      var label = text('', left + ' 0 0.003', 1.0, '#7c8aa5', 'left', 38);
      var value = text('', (left + 0.4) + ' 0 0.003', 2.4, '#e2e8f0', 'left', 92);
      el.appendChild(label);
      el.appendChild(value);
      card.rows.push({ label: label, value: value });
    }
    rootEl.appendChild(el);
    return card;
  }

  function fillCard(card, model) {
    var rows = model.rows.slice(0, CARD.maxRows);
    var height = 0.2 + rows.length * CARD.rowStep + 0.05;
    var top = height / 2;
    card.border.setAttribute('height', height + 0.02);
    card.border.setAttribute('material', 'color', model.accentColor);
    card.back.setAttribute('height', height);
    card.bar.setAttribute('height', height);
    card.bar.setAttribute('position', (-CARD.width / 2 + 0.009) + ' 0 0.002');
    card.bar.setAttribute('material', 'color', model.accentColor);
    var left = -CARD.width / 2 + CARD.pad;
    card.title.setAttribute('position', left + ' ' + (top - 0.06) + ' 0.003');
    card.subtitle.setAttribute('position', left + ' ' + (top - 0.12) + ' 0.003');
    setText(card.title, compact(model.title, 34));
    setText(card.subtitle, compact(model.subtitle, 70));
    card.rows.forEach(function (row, i) {
      var entry = rows[i];
      setNodeVisible(row.label, !!entry);
      setNodeVisible(row.value, !!entry);
      if (!entry) { return; }
      var y = top - 0.2 - i * CARD.rowStep;
      row.label.setAttribute('position', left + ' ' + y + ' 0.003');
      row.value.setAttribute('position', (left + 0.4) + ' ' + y + ' 0.003');
      setText(row.label, entry.label);
      setText(row.value, compact(entry.value, 52));
    });
    card.height = height;
  }

  function showTooltip(v, index) {
    var card = v?.card;
    if (!card) { return; }
    var file = index >= 0 ? v.files[index] : null;
    v.cardIndex = file ? index : -1;
    setNodeVisible(card.el, !!file);
    yieldClimateLabels(v);
    if (!file) { return; }
    fillCard(card, state.layer === 'knowledge'
      ? knowledgeTooltipModel(file, v.dataset.knowledge, state.showNames)
      : (state.layer === 'climate'
        ? climateTooltipModel(file, cellOfPath(v.climateCells, file.path), v.dataset.climate)
        : (state.layer === 'team' ? teamTooltipModel(v, index) : tooltipModel(file, v.files.length, state.target))));
    var anchor = labelAnchor(v, index);
    var top = buildingTop(v, index);
    // Above the building's sky, clamped inside the table so it never hangs off an edge.
    var x = Math.max(-CITY.width / 2 + CARD.width / 2, Math.min(CITY.width / 2 - CARD.width / 2, top.x));
    v.cardPosition = { x: x, y: Math.max(anchor.y, top.y + 0.1) + card.height / 2 + 0.12, z: CITY.z + top.z + 0.1 };
    // The card is a plane facing the front of the table, not the viewer ('fixed').
    placeOverlay(v, 'card', card.el, { width: CARD.width + 0.02, height: card.height + 0.02, priority: OVERLAY_PRIORITY.card, facing: 'fixed' }, v.cardPosition);
  }

  // #651: the file card (hovered or pinned from "Show in XR") and the
  // Knowledge layer's truck-factor banner are placed independently, so from
  // some angles the card covered the banner. Both now go through the shared
  // label placer (CodeXRCommonRuntime.createLabelPlacer, #611): the banner
  // keeps its spot, and the card steps to the nearest spot round its home
  // where the two do not overlap as the viewer sees them. No occluders: only
  // the overlays are kept apart (the card already floats over the skyline).
  // The Briefing tour's caption card (#646) sits between them: it yields to
  // the banner, and a hovered or pinned file card yields to it.
  var OVERLAY_PRIORITY = { banner: 0, tour: 5, card: 10, plate: 20 };

  /** The view's overlay placer (null without the common runtime: overlays stay at home). */
  function overlayPlacer(v) {
    if (!v) { return null; }
    if (v.placer !== undefined) { return v.placer; }
    var common = root.CodeXRCommonRuntime;
    v.placer = common?.createLabelPlacer ? common.createLabelPlacer({
      camera: function () { return refs.root?.sceneEl?.camera; },
      occluders: []
    }) : null;
    return v.placer;
  }

  /** Puts an overlay at `home` (root coordinates) through the placer; without one, at home. */
  function placeOverlay(v, id, el, spec, home) {
    if (!el || !home) { return; }
    var placer = overlayPlacer(v);
    if (!placer || !el.object3D) {
      el.setAttribute('position', home.x + ' ' + home.y + ' ' + home.z);
      return;
    }
    if (!placer.has(id)) {
      placer.add(id, Object.assign({ el: el }, spec));
    } else {
      placer.setSize(id, spec.width, spec.height);
    }
    placer.setHome(id, home);
    placer.refresh();
  }

  /** Eases the overlays towards their spots; a check runs every interval or after a change. */
  function tickOverlays(v, timeMs) {
    if (!v?.placer) { return; }
    var dt = v.lastOverlayTick !== undefined ? Math.max(0, timeMs - v.lastOverlayTick) : 16;
    v.lastOverlayTick = timeMs;
    v.placer.tick(timeMs, dt);
    yieldBanner(v);
  }

  /**
   * Close up (#651) the card can have no clear spot left in sight: then the
   * banner's text steps back while the card covers it, instead of the card
   * leaving the view. The banner entity stays shown for the placer (it keeps
   * reserving its spot), so the text returns as soon as the card is clear.
   */
  function yieldBanner(v) {
    if (!v?.banner || !v.placer) { return; }
    var card = v.cardIndex >= 0 ? v.placer.snapshot().find(function (entry) { return entry.id === 'card'; }) : null;
    var yielded = !!(card && card.overlaps > 0);
    if (yielded === !!v.bannerYielded) { return; }
    v.bannerYielded = yielded;
    Array.prototype.forEach.call(v.banner.children || [], function (child) {
      if (child.object3D) { child.object3D.visible = !yielded; }
    });
  }

  /** Where the card and the banner are now and whether the placer found them a clear spot (harness). */
  function overlaySnapshot(v) {
    if (!v?.placer) { return []; }
    yieldBanner(v);
    return v.placer.snapshot().map(function (entry) {
      return entry.id === 'banner' ? Object.assign({ yielded: !!v.bannerYielded }, entry) : entry;
    });
  }

  /** Polls the active pointer: instanced buildings emit no per-instance mouseenter. */
  function pollHover(v, timeMs) {
    if (!v?.buildingsEl || v.hoverLocked || timeMs - (v.lastHoverPoll || 0) < 90) { return; }
    v.lastHoverPoll = timeMs;
    var hovered = -1;
    doc().querySelectorAll?.('[raycaster]').forEach(function (el) {
      var raycaster = el.components?.raycaster;
      if (hovered >= 0 || !raycaster || raycaster.data?.enabled === false) { return; }
      hovered = fileFromIntersection(raycaster.getIntersection?.(v.buildingsEl));
    });
    setHover(v, hovered);
  }

  function setHover(v, index) {
    if (index === v.hoverIndex) { return; }
    v.hoverIndex = index;
    paintCity(v);
    var focus = state.focusPath ? v.files.findIndex(function (file) { return file.path === state.focusPath; }) : -1;
    showTooltip(v, index >= 0 ? index : focus);
  }

  function buildHint(rootEl) {
    var hint = entity('a-entity', { position: '0 0.45 0' });
    var back = entity('a-plane', { width: 3.4, height: 0.42, material: 'color: #0b1220; opacity: 0.88; transparent: true; shader: flat' });
    var title = text('', '0 0.07 0.002', 3.1, '#e0f2fe', 'center', 44);
    var detail = text('', '0 -0.08 0.002', 3.1, '#94a3b8', 'center', 60);
    hint.appendChild(back);
    hint.appendChild(title);
    hint.appendChild(detail);
    rootEl.appendChild(hint);
    return { el: hint, title: title, detail: detail };
  }

  function showHint(title, detail) {
    if (!refs.hint) { return; }
    setText(refs.hint.title, title || '');
    setText(refs.hint.detail, detail || '');
    setNodeVisible(refs.hint.el, !!title);
  }
