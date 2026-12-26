// == codexrCommonRuntime.js | healthStrip (assembled per manifest.json; see COMPONENTS.md) ==
  // ── Health strip (#654) ─────────────────────────────────────────────────
  // The forecast's health timeline (dataset.health, src/core/forecast/
  // forecastHealth.ts) as bar sparklines: one row per series, one bar per
  // window, the current window full colour and the rest dimmed. Drawn by the
  // project-evolution HUD (synced to the playhead) and the forecast panel's
  // Health card; the numbers come from the host, nothing is computed here.
  const HEALTH_SERIES = Object.freeze([
    Object.freeze({ id: 'truckFactor', label: 'Truck factor', color: '#38bdf8' }),
    Object.freeze({ id: 'orphaned', label: 'Orphaned', color: '#a78bfa' }),
    Object.freeze({ id: 'storms', label: 'Storms', color: '#f87171' })
  ]);
  const HEALTH_MAX_BARS = 24;

  function healthWindowsOf(health) {
    return Array.isArray(health && health.windows) ? health.windows.slice(-HEALTH_MAX_BARS) : [];
  }

  /**
   * The strip's numbers (pure; tests read it): per series, one bar per window
   * with its 0..1 height (null for an unknown value), the current window's
   * value and its value one window earlier.
   */
  function healthStripModel(health, currentWindow) {
    const windows = healthWindowsOf(health);
    const currentIndex = windows.findIndex(function (point) { return point.window === currentWindow; });
    return HEALTH_SERIES.map(function (series) {
      const values = windows.map(function (point) { return typeof point[series.id] === 'number' ? point[series.id] : null; });
      const max = Math.max(1, ...values.filter(function (value) { return value !== null; }));
      const now = currentIndex >= 0 ? values[currentIndex] : null;
      const before = currentIndex > 0 ? values[currentIndex - 1] : null;
      return {
        id: series.id,
        label: series.label,
        color: series.color,
        current: currentIndex,
        bars: values.map(function (value) { return value === null ? null : value / max; }),
        value: now === null ? '-' : String(now) + (before !== null && before !== now ? (now > before ? ' (+' : ' (') + (now - before) + ')' : '')
      };
    });
  }

  /**
   * The health window a moment (ms) falls in: the first whose end is not
   * before it, the last for anything later, -1 before the first or without a
   * timeline. Mirrors healthWindowAt in src/core/forecast/forecastHealth.ts.
   */
  function healthWindowAt(health, timeMs) {
    const windows = Array.isArray(health && health.windows) ? health.windows : [];
    if (!Number.isFinite(timeMs) || !windows.length || (Number.isFinite(windows[0].startAt) && timeMs < windows[0].startAt)) {
      return -1;
    }
    const found = windows.find(function (point) { return Number.isFinite(point.endAt) && timeMs <= point.endAt; });
    return found ? found.window : windows[windows.length - 1].window;
  }

  /**
   * createHealthStrip({ width, rowHeight, labelWidth, valueWidth }) -> { el, render(health, currentWindow) }.
   * `el` is centred on its origin; render() rewrites bars and labels only.
   */
  /**
   * The bars and tracks of a health strip as ONE mesh (#668): quads with
   * RGBA vertex colours in a fixed buffer, redrawn on render. As 72 a-planes
   * the strip cost up to 33 draw calls whenever a panel holding it was on
   * screen; now it is one, and looks the same (flat, unlit, same alphas).
   */
  function createHealthBarsMesh(THREE) {
    const quads = HEALTH_SERIES.length * (HEALTH_MAX_BARS + 1);
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(quads * 4 * 3);
    const colors = new Float32Array(quads * 4 * 4);
    const index = [];
    for (let q = 0; q < quads; q += 1) { index.push(q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3); }
    geometry.setIndex(index);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4).setUsage(THREE.DynamicDrawUsage));
    geometry.setDrawRange(0, 0);
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    const color = new THREE.Color();
    let count = 0;
    return {
      mesh: mesh,
      begin: function () { count = 0; },
      quad: function (cx, cy, z, w, h, hex, alpha) {
        const p = count * 12;
        const c = count * 16;
        const xs = [cx - w / 2, cx + w / 2, cx + w / 2, cx - w / 2];
        const ys = [cy - h / 2, cy - h / 2, cy + h / 2, cy + h / 2];
        color.set(hex);
        for (let v = 0; v < 4; v += 1) {
          positions[p + v * 3] = xs[v]; positions[p + v * 3 + 1] = ys[v]; positions[p + v * 3 + 2] = z;
          colors[c + v * 4] = color.r; colors[c + v * 4 + 1] = color.g; colors[c + v * 4 + 2] = color.b; colors[c + v * 4 + 3] = alpha;
        }
        count += 1;
      },
      end: function () {
        geometry.setDrawRange(0, count * 6);
        geometry.attributes.position.needsUpdate = true;
        geometry.attributes.color.needsUpdate = true;
        geometry.computeBoundingSphere();
      }
    };
  }

  function createHealthStrip(options) {
    const o = options || {};
    const width = o.width || 5.8;
    const rowHeight = o.rowHeight || 0.16;
    const labelWidth = o.labelWidth || 1.35;
    const valueWidth = o.valueWidth || 0.9;
    const barsLeft = -width / 2 + labelWidth;
    const barsWidth = width - labelWidth - valueWidth;
    const el = createEntity('a-entity', { 'data-codexr-role': 'health-strip' });
    if (!el) { return null; }
    const rows = HEALTH_SERIES.map(function (series, index) {
      const y = ((HEALTH_SERIES.length - 1) / 2 - index) * rowHeight * 1.25;
      const label = createEntity('a-text', { value: series.label, position: (-width / 2) + ' ' + y + ' 0.01', width: 2.4, color: '#cbd5e1', align: 'left', baseline: 'center', 'wrap-count': 30 });
      const value = createEntity('a-text', { value: '', position: (width / 2) + ' ' + y + ' 0.01', width: 2.2, color: '#f8fafc', align: 'right', baseline: 'center', 'wrap-count': 24, 'data-codexr-health-value': series.id });
      el.appendChild(label);
      el.appendChild(value);
      return { y: y, value: value };
    });
    const bars = root.THREE ? createHealthBarsMesh(root.THREE) : null;
    if (bars) {
      const attach = function () { el.setObject3D?.('health-bars', bars.mesh); };
      if (el.hasLoaded) { attach(); } else { el.addEventListener?.('loaded', attach); }
    }

    function render(health, currentWindow) {
      const model = healthStripModel(health, currentWindow);
      const shownBars = [];
      bars?.begin();
      model.forEach(function (series, index) {
        const row = rows[index];
        const count = Math.min(series.bars.length, HEALTH_MAX_BARS);
        const slotWidth = count ? barsWidth / count : barsWidth;
        row.value.setAttribute('value', series.value);
        // The track under the row (it was an a-plane at z 0.005).
        bars?.quad(barsLeft + barsWidth / 2, row.y - rowHeight / 2, 0.005, barsWidth, 0.008, '#475569', 1);
        for (let slot = 0; slot < count; slot += 1) {
          const height = series.bars[slot];
          const h = height === null ? 0.012 : Math.max(0.012, height * rowHeight);
          const current = slot === series.current;
          bars?.quad(barsLeft + slotWidth * (slot + 0.5), row.y - rowHeight / 2 + h / 2, 0.01, Math.max(0.01, slotWidth * 0.72), h,
            height === null ? '#475569' : series.color, current ? 1 : 0.42);
          shownBars.push(series.id + (current ? '*' : ''));
        }
      });
      bars?.end();
      // What the strip draws, for the harnesses: "id" per bar, "id*" for the current one.
      el.setAttribute('data-codexr-health-bars', shownBars.join(' '));
      return model;
    }

    return { el: el, render: render };
  }
