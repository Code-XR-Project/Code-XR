// == futuresRuntime.js | sceneOverlays (assembled per manifest.json; see COMPONENTS.md) ==
  // Text in the scene (root coordinates): a plaque behind each city, the
  // caption lectern with the task and the colour legend on the table's front
  // edge, the hover card, the hint. A handful of a-text entities per city
  // (no per-building text).

  var CARD = { width: 1.5, rowStep: 0.07, maxRows: 7, pad: 0.07 };
  var CAPTION = { z: 1.86, y: 0.09, tilt: -55, width: 5.6 };

  function plaqueRowHeight(width) { return width * 0.072; }
  function plaqueHeight(width) { return plaqueRowHeight(width) * (PLAQUE.lines + 2.6); }
  function plaqueBottom(v) { return PLAQUE.bottom + v.layout.maxHeight * 0.55; }
  function plaqueTop(v) { return plaqueBottom(v) + plaqueHeight(v.layout.plaqueWidth) + 0.16; }

  /** The plaque of one city as the scene draws it (pure: tests read it). */
  function plaqueModel(city, dataset) {
    var adopted = dataset.session?.adoptedFutureId === city.id;
    return {
      title: city.plaque.title,
      status: city.plaque.status,
      statusColor: STATUS_COLOR[city.status] || COLORS.muted,
      lines: city.plaque.lines.slice(0, PLAQUE.lines),
      tests: city.plaque.tests,
      badge: adopted ? 'ADOPTED' : (city.suggested ? 'SUGGESTED' : ''),
      badgeColor: adopted ? COLORS.adopted : COLORS.suggested
    };
  }

  function buildPlaque(v, c) {
    var city = v.dataset.cities[c];
    var slot = v.layout.slots[c];
    var width = v.layout.plaqueWidth;
    var height = plaqueHeight(width);
    var row = plaqueRowHeight(width);
    var model = plaqueModel(city, v.dataset);
    var left = -width / 2 + width * 0.05;
    var top = height / 2 - row * 0.8;
    var el = entity('a-entity', {
      position: slot.x + ' ' + (plaqueBottom(v) + height / 2) + ' ' + (slot.z - v.layout.size / 2 - PLAQUE.gap),
      'data-codexr-futures-plaque': city.id
    });
    el.appendChild(entity('a-plane', { width: width, height: height, material: 'color: ' + COLORS.plaque + '; opacity: 0.94; transparent: true; shader: flat' }));
    el.appendChild(entity('a-plane', { position: '0 ' + (height / 2 - 0.006) + ' 0.001', width: width, height: 0.012, material: 'color: ' + (city.kind === 'base' ? '#cbd5e1' : ACCENT) + '; shader: flat' }));
    el.appendChild(text(compact(model.title, 30), left + ' ' + top + ' 0.002', width * 0.92, '#f8fafc', 'left', 26));
    el.appendChild(text(compact(model.status, 40), left + ' ' + (top - row * 1.1) + ' 0.002', width * 0.92, model.statusColor, 'left', 36));
    model.lines.forEach(function (line, i) {
      var y = top - row * (2.3 + i);
      var testsLine = i === model.lines.length - 1 && model.tests !== 'none';
      el.appendChild(text(compact(line, 44), (left + (testsLine ? row * 0.7 : 0)) + ' ' + y + ' 0.002', width * 0.92, COLORS.text, 'left', 38));
      if (testsLine) {
        el.appendChild(entity('a-circle', { position: (left + row * 0.22) + ' ' + y + ' 0.002', radius: row * 0.24, material: 'color: ' + (model.tests === 'pass' ? COLORS.pass : COLORS.fail) + '; shader: flat' }));
      }
    });
    if (model.badge) {
      var badge = entity('a-entity', { position: '0 ' + (height / 2 + row * 0.75) + ' 0.002', 'data-codexr-futures-badge': model.badge });
      badge.appendChild(entity('a-plane', { width: width * 0.5, height: row * 1.15, material: 'color: ' + model.badgeColor + '; shader: flat' }));
      badge.appendChild(text(model.badge, '0 0 0.002', width * 0.5, '#0b1020', 'center', 14));
      el.appendChild(badge);
    }
    refs.root.appendChild(el);
    v.overlayEls.push(el);
    return el;
  }

  function buildCaption(v) {
    var caption = entity('a-entity', { position: '0 ' + CAPTION.y + ' ' + CAPTION.z, rotation: CAPTION.tilt + ' 0 0' });
    caption.appendChild(entity('a-plane', { width: CAPTION.width, height: 0.34, material: 'color: #0b0f1c; opacity: 0.9; transparent: true; shader: flat' }));
    caption.appendChild(entity('a-plane', { position: '0 0.167 0.001', width: CAPTION.width, height: 0.006, material: 'color: ' + ACCENT + '; shader: flat' }));
    var task = v.dataset.session ? String(v.dataset.session.task).split(/\r?\n/)[0] : (v.dataset.message || '');
    caption.appendChild(text('ALTERNATIVE FUTURES  -  ' + compact(task, 90), (-CAPTION.width / 2 + 0.12) + ' 0.085 0.002', 4.6, '#f8fafc', 'left', 110));
    (v.dataset.legend || []).forEach(function (entry, order) {
      var x = -CAPTION.width / 2 + 0.16 + order * 0.9;
      caption.appendChild(entity('a-circle', { position: x + ' -0.07 0.002', radius: 0.028, material: 'color: ' + entry.color + '; shader: flat' }));
      caption.appendChild(text(entry.label, (x + 0.05) + ' -0.07 0.002', 0.85, '#cbd5e1', 'left', 26));
    });
    refs.root.appendChild(caption);
    v.overlayEls.push(caption);
  }

  function buildOverlays(v) {
    v.overlayEls = [];
    v.plaques = v.dataset.cities.map(function (_, c) { return buildPlaque(v, c); });
    buildCaption(v);
    v.card = buildCard(refs.root);
    v.overlayEls.push(v.card.el);
  }

  function metricsText(metrics, key) {
    if (!metrics) { return '-'; }
    var value = metrics[key];
    return value === null || value === undefined ? '-' : String(Math.round(value * 10) / 10);
  }

  function beforeAfter(building, key) {
    var before = metricsText(building.before, key);
    var after = metricsText(building.after, key);
    if (!building.before) { return 'new: ' + after; }
    if (!building.after) { return before + ' -> deleted'; }
    var delta = Number(building.after[key]) - Number(building.before[key]);
    return before + ' -> ' + after + (Number.isFinite(delta) && delta !== 0 ? '  (' + signed(Math.round(delta * 10) / 10) + ')' : '');
  }

  var STATE_TEXT = {
    base: 'In the base', unchanged: 'Not touched', pending: 'Not measured yet', added: 'New file',
    modified: 'Edited', renamed: 'Renamed', deleted: 'Deleted'
  };

  /** The hover card of a building of one city (pure). */
  function tooltipModel(dataset, c, f) {
    var city = dataset?.cities?.[c];
    var building = city?.buildings?.[f];
    var path = dataset?.paths?.[f];
    if (!building || !path) { return null; }
    var rows = [
      { label: 'City', value: city.plaque.title },
      { label: 'Change', value: STATE_TEXT[building.state] + (building.oldPath ? ' from ' + building.oldPath : '') },
      { label: 'Complexity', value: beforeAfter(building, 'complexity') },
      { label: 'LOC', value: beforeAfter(building, 'loc') }
    ];
    if (building.additions || building.deletions) {
      rows.push({ label: 'Lines', value: '+' + building.additions + ' / -' + building.deletions });
    }
    return { title: fileName(path), subtitle: path, rows: rows, accentColor: building.ghost ? COLORS.ghost : building.color };
  }

  function buildCard(rootEl) {
    return common().buildInfoCard(rootEl, Object.assign({
      marker: { 'data-codexr-futures-card': 'true' },
      accent: ACCENT, back: '#0d1020', text: text, setText: setText, valueX: 0.36,
      title: { width: 1.4, color: '#f8fafc', wrapCount: 32, chars: 30 },
      subtitle: { width: 1.4, color: '#a5b4cb', wrapCount: 62, chars: 60 },
      label: { width: 0.9, color: '#8b95ab', wrapCount: 34 },
      value: { width: 1.9, color: '#e2e8f0', wrapCount: 66, chars: 44 }
    }, CARD));
  }

  function fillCard(card, model) { common().fillInfoCard(card, model); }

  function showTooltip(v, ref) {
    var card = v?.card;
    if (!card) { return; }
    var model = ref ? tooltipModel(v.dataset, ref.city, ref.file) : null;
    setNodeVisible(card.el, !!model);
    if (!model) { return; }
    fillCard(card, model);
    var top = v.tops[ref.city + ':' + ref.file];
    var half = 3.2 - CARD.width / 2;
    var x = Math.max(-half, Math.min(half, top.x));
    // A plane facing the front of the table, over the building's roof.
    card.el.setAttribute('position', x + ' ' + (top.y + 0.12 + card.height / 2) + ' ' + (top.z + 0.06));
  }

  /** Polls the active pointers: instanced buildings emit no per-instance mouseenter. */
  function pollHover(v, timeMs) {
    if (!v?.buildingsEl || v.hoverLocked || timeMs - (v.lastHoverPoll || 0) < 90) { return; }
    v.lastHoverPoll = timeMs;
    setHover(v, common().firstUnderPointer(function (raycaster) {
      return refFromIntersection(v, raycaster.getIntersection?.(v.buildingsEl)) || refFromIntersection(v, raycaster.getIntersection?.(v.ghostsEl)) || null;
    }));
  }

  function sameRef(a, b) {
    return (!a && !b) || (!!a && !!b && a.city === b.city && a.file === b.file);
  }

  function setHover(v, ref) {
    if (sameRef(ref, v.hover)) { return; }
    paintHover(v, v.hover, ref);
    v.hover = ref;
    showTooltip(v, ref);
  }

  function buildHint(rootEl) {
    return common().buildTableHint(rootEl, { position: '0 0.95 -0.9' },
      entity('a-plane', { width: 3.8, height: 0.46, material: 'color: #0b0f1c; opacity: 0.9; transparent: true; shader: flat' }),
      text('', '0 0.08 0.002', 3.5, '#f5d0fe', 'center', 44),
      text('', '0 -0.09 0.002', 3.5, '#a5b4cb', 'center', 70));
  }

  function showHint(title, detail) {
    if (!refs.hint) { return; }
    setText(refs.hint.title, title || '');
    setText(refs.hint.detail, detail || '');
    setNodeVisible(refs.hint.el, !!title);
  }
