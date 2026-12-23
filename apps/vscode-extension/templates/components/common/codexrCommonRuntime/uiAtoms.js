// == codexrCommonRuntime.js | uiAtoms (assembled per manifest.json; see COMPONENTS.md) ==
  // The texts, buttons, cards and hints the analysis runtimes draw with. Each
  // runtime keeps its own look (sizes, colours, alignment, folding) as options.

  /**
   * One line (or block) of 3D text. `look` holds the runtime's own defaults:
   * { position, width, color, align, wrapCount, fold }. `fold: true` folds the
   * value to what the scene font prints (sceneText); without it the value goes
   * in as written.
   */
  function createText(look, value, position, width, color, align, wrapCount) {
    return createEntity('a-text', {
      value: look.fold ? sceneText(value || '') : value || '',
      position: position || look.position, width: width || look.width,
      color: color || look.color, align: align || look.align, baseline: 'center',
      'wrap-count': wrapCount || look.wrapCount
    });
  }

  /**
   * A flat button of a controller panel with its label; returns { el, label }.
   * `spec`: { label, x, y, width, height, color, className, text, textWidth, wrapCount, onPress },
   * where `text` is the runtime's own text function.
   */
  function panelButton(spec) {
    const el = createEntity('a-plane', {
      position: spec.x + ' ' + spec.y + ' 0.02', width: spec.width, height: spec.height,
      material: 'color: ' + spec.color + '; opacity: 0.97; shader: flat'
    });
    const label = spec.text(spec.label, '0 0 0.02', spec.textWidth, '#ffffff', 'center', spec.wrapCount);
    el.appendChild(label);
    pressable(el, spec.onPress, spec.className);
    return { el: el, label: label };
  }

  /**
   * A hover card: border, background, optional accent bar, title, subtitle and
   * up to `maxRows` label/value rows. Built once; fillInfoCard() writes a model
   * { title, subtitle, accentColor, rows: [{ label, value }] } into it.
   * `look`: { width, pad, rowStep, maxRows, accent, back, bar, marker, text, setText,
   * title/subtitle/label/value: { width, color, wrapCount, chars }, valueX }.
   */
  function buildInfoCard(parent, look) {
    const el = createEntity('a-entity', Object.assign({ visible: 'false' }, look.marker));
    const left = -look.width / 2 + look.pad;
    const line = function (x, part) { return look.text('', x + ' 0 0.003', part.width, part.color, 'left', part.wrapCount); };
    const card = {
      el: el,
      look: look,
      border: createEntity('a-plane', { position: '0 0 -0.002', width: look.width + 0.02, height: 1, material: 'color: ' + look.accent + '; opacity: 0.6; transparent: true; shader: flat' }),
      back: createEntity('a-plane', { width: look.width, height: 1, material: 'color: ' + look.back + '; opacity: 0.97; transparent: true; shader: flat' }),
      bar: look.bar ? createEntity('a-plane', { width: 0.018, height: 1, material: 'color: ' + look.accent + '; shader: flat' }) : null,
      title: line(left, look.title),
      subtitle: line(left, look.subtitle),
      rows: []
    };
    [card.border, card.back, card.bar, card.title, card.subtitle].forEach(function (node) { if (node) { el.appendChild(node); } });
    for (let i = 0; i < look.maxRows; i += 1) {
      const row = { label: line(left, look.label), value: line(left + look.valueX, look.value) };
      el.appendChild(row.label);
      el.appendChild(row.value);
      card.rows.push(row);
    }
    parent.appendChild(el);
    return card;
  }

  /** Writes a model into a card of buildInfoCard and sizes it to its rows (card.height). */
  function fillInfoCard(card, model) {
    const look = card.look;
    const rows = model.rows.slice(0, look.maxRows);
    const height = 0.2 + rows.length * look.rowStep + 0.05;
    const top = height / 2;
    const left = -look.width / 2 + look.pad;
    card.border.setAttribute('height', height + 0.02);
    card.border.setAttribute('material', 'color', model.accentColor);
    card.back.setAttribute('height', height);
    if (card.bar) {
      card.bar.setAttribute('height', height);
      card.bar.setAttribute('position', (-look.width / 2 + 0.009) + ' 0 0.002');
      card.bar.setAttribute('material', 'color', model.accentColor);
    }
    card.title.setAttribute('position', left + ' ' + (top - 0.06) + ' 0.003');
    card.subtitle.setAttribute('position', left + ' ' + (top - 0.12) + ' 0.003');
    look.setText(card.title, truncateText(model.title, look.title.chars));
    look.setText(card.subtitle, truncateText(model.subtitle, look.subtitle.chars));
    card.rows.forEach(function (row, i) {
      const entry = rows[i];
      setNodeVisible(row.label, !!entry);
      setNodeVisible(row.value, !!entry);
      if (!entry) { return; }
      const y = top - 0.2 - i * look.rowStep;
      row.label.setAttribute('position', left + ' ' + y + ' 0.003');
      row.value.setAttribute('position', (left + look.valueX) + ' ' + y + ' 0.003');
      look.setText(row.label, entry.label);
      look.setText(row.value, truncateText(entry.value, look.value.chars));
    });
    card.height = height;
  }

  /** The two-line message over an idle table: an optional back plane, a title and a detail under one entity. */
  function buildTableHint(parent, attributes, back, title, detail) {
    const el = createEntity('a-entity', attributes);
    [back, title, detail].forEach(function (node) { if (node) { el.appendChild(node); } });
    parent.appendChild(el);
    return { el: el, title: title, detail: detail };
  }

  /**
   * What the first enabled pointer is over, or null: instanced buildings emit
   * no per-instance mouseenter, so the runtimes poll.
   * `pick(raycaster)` answers the thing under that pointer, or null.
   */
  function firstUnderPointer(pick) {
    let found = null;
    root.document.querySelectorAll?.('[raycaster]').forEach(function (el) {
      const raycaster = el.components?.raycaster;
      if (found !== null || !raycaster || raycaster.data?.enabled === false) { return; }
      found = pick(raycaster);
    });
    return found;
  }

  /**
   * Thin lines that read from any side (lightning): every segment of each
   * `strokes[i].path` ([x, y, z] points) as two crossed flat ribbons.
   */
  function crossedRibbons(THREE, strokes) {
    const positions = [];
    strokes.forEach(function (stroke) {
      for (let i = 0; i < stroke.path.length - 1; i += 1) {
        const a = stroke.path[i];
        const b = stroke.path[i + 1];
        [[stroke.width, 0], [0, stroke.width]].forEach(function (offset) {
          const ox = offset[0] / 2;
          const oz = offset[1] / 2;
          positions.push(
            a[0] - ox, a[1], a[2] - oz, a[0] + ox, a[1], a[2] + oz, b[0] + ox, b[1], b[2] + oz,
            a[0] - ox, a[1], a[2] - oz, b[0] + ox, b[1], b[2] + oz, b[0] - ox, b[1], b[2] - oz
          );
        });
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return geometry;
  }
