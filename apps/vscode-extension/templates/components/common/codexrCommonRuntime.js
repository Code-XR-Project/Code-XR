(function registerCodeXRCommonRuntime(root) {
  'use strict';

  function doc() {
    return root.document || null;
  }

  function createEntity(tag, attributes) {
    const document = doc();
    if (!document || !document.createElement) {
      return null;
    }
    const el = document.createElement(tag);
    Object.keys(attributes || {}).forEach(function (key) {
      el.setAttribute(key, attributes[key]);
    });
    return el;
  }

  function truncateText(value, maxLength) {
    const text = String(value == null ? '' : value);
    const limit = Math.max(1, Number(maxLength) || 80);
    return text.length > limit ? text.slice(0, Math.max(0, limit - 3)) + '...' : text;
  }

  /**
   * Text for the 3D labels (#664): the scene's text font (CodeXRTextFont,
   * codexr/text-font) prints Latin-1 and Latin Extended-A, so accented names
   * stay as written and only characters outside it are folded or replaced
   * instead of silently dropped. Without that runtime (an older scene, a bare
   * harness) the A-Frame default is ASCII only: fold accents and typographic
   * marks. Used by Agent Flow and the forecast.
   */
  function sceneText(value) {
    const font = root.CodeXRTextFont;
    if (font && typeof font.displayText === 'function' && (!font.isInstalled || font.isInstalled())) { return font.displayText(value); }
    let plain = String(value == null ? '' : value);
    if (plain.normalize) { plain = plain.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
    return plain.replace(/[\u00bf\u00a1]/g, '').replace(/[\u00ab\u00bb\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x09\x0a\x20-\x7e]/g, '?');
  }

  /**
   * Shows or hides an entity at once: the object3D flag (what the renderer
   * reads this frame) and the `visible` attribute (what A-Frame and the
   * harnesses read). Unlike setVisible, it does not wait for the attribute
   * update to reach the object.
   */
  function setNodeVisible(node, visible) {
    if (!node) { return; }
    if (node.object3D) { node.object3D.visible = !!visible; }
    node.setAttribute?.('visible', visible ? 'true' : 'false');
  }

  /**
   * Makes a plane something a person presses: any pointer (mouse, touch,
   * laser, hand) reaches it, and the press stays in it. `className` is the
   * marker class its runtime looks for (docs/collaboration/interaction-audit.md).
   */
  function pressable(el, onPress, className) {
    el.setAttribute('class', 'babiaxraycasterclass' + (className ? ' ' + className : ''));
    el.setAttribute('data-codexr-interactive', 'true');
    el.addEventListener('click', function (event) {
      event?.stopPropagation?.();
      onPress(event);
    });
    return el;
  }

  // -- A panel drawn in one canvas (#1202, #1228) ------------------------------
  // The conversation with the AI and the panel of people: any character, at the
  // cost of one plane, whose buttons are found by where a press lands on it.

  const CANVAS_PIXELS_PER_METRE = 320;
  const CANVAS_FONT = '"Segoe UI", system-ui, -apple-system, "Noto Sans", sans-serif';
  const CANVAS_COLORS = {
    back: '#0b1220', bar: '#111c30', edge: '#22304a', text: '#f1f5f9', muted: '#9fb0c6',
    accent: '#38bdf8', button: '#22304a', danger: '#b4232f', live: '#22c55e'
  };
  // Metres of the header, which every one of these panels has, and of a button in it.
  const CANVAS_HEADER = 0.42;
  const CANVAS_BUTTON = 0.32;
  const CANVAS_MARGIN = 0.14;

  // Letters are set at a hundred times their size and drawn back: a font a fraction of a pixel tall is not measured right.
  function setCanvasFont(ctx, em, weight, style, family) { ctx.font = (style ? style + ' ' : '') + (weight || 400) + ' ' + (em * 100) + 'px ' + (family || CANVAS_FONT); }

  function canvasWidthOf(ctx, text) { return ctx.measureText(text).width / 100; }

  function writeOnCanvas(ctx, text, x, y, align) {
    ctx.save();
    ctx.textAlign = align || 'left';
    ctx.translate(x, y);
    ctx.scale(0.01, 0.01);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  /** `text` cut with an ellipsis to `width`, in the font set. */
  function fitOnCanvas(ctx, text, width) {
    const letters = Array.from(text);
    if (canvasWidthOf(ctx, text) <= width) { return text; }
    while (letters.length > 1 && canvasWidthOf(ctx, letters.join('') + '\u2026') > width) { letters.pop(); }
    return letters.join('') + '\u2026';
  }

  function roundedBoxOnCanvas(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
  }

  /** The bar with the panel's title, cut where its first button starts. */
  function drawCanvasHeader(ctx, width, title, buttons) {
    ctx.fillStyle = CANVAS_COLORS.bar;
    ctx.fillRect(0, 0, width, CANVAS_HEADER);
    ctx.fillStyle = CANVAS_COLORS.edge;
    ctx.fillRect(0, CANVAS_HEADER - 0.01, width, 0.01);
    setCanvasFont(ctx, 0.16, 600);
    ctx.fillStyle = CANVAS_COLORS.text;
    const end = Math.min.apply(null, buttons.map(function (button) { return button.x; }).concat(width));
    writeOnCanvas(ctx, fitOnCanvas(ctx, title, end - CANVAS_MARGIN - 0.1), CANVAS_MARGIN, CANVAS_HEADER / 2);
  }

  /**
   * A button: { x, y, width, height, on } in metres from the panel's top left corner, with a `label` or an `arrow`
   * ('up', 'down'). `tone`: 'accent', 'live', 'danger' or none. One that is not `on` is faint, and takes no press.
   */
  function drawCanvasButton(ctx, button) {
    const tone = button.tone;
    const color = tone === 'accent' || tone === 'live' ? CANVAS_COLORS.back : CANVAS_COLORS.text;
    const x = button.x + (button.width / 2);
    const y = button.y + (button.height / 2);
    ctx.save();
    ctx.globalAlpha = button.on ? 1 : 0.35;
    ctx.fillStyle = CANVAS_COLORS[tone || 'button'];
    roundedBoxOnCanvas(ctx, button.x, button.y, button.width, button.height, 0.07);
    ctx.fill();
    ctx.fillStyle = color;
    if (button.arrow) {
      const way = button.arrow === 'up' ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x - 0.08, y - (0.05 * way));
      ctx.lineTo(x + 0.08, y - (0.05 * way));
      ctx.lineTo(x, y + (0.06 * way));
      ctx.closePath();
      ctx.fill();
    } else if (button.label) {
      setCanvasFont(ctx, button.em || 0.14, 600);
      writeOnCanvas(ctx, fitOnCanvas(ctx, button.label, button.width - 0.06), x, y, 'center');
    }
    ctx.restore();
  }

  /** The up and down buttons at the end of a header, for what does not fit. */
  function canvasScrollButtons(width, limits) {
    const y = (CANVAS_HEADER - CANVAS_BUTTON) / 2;
    const right = width - 0.08;
    return [
      { id: 'down', arrow: 'down', x: right - CANVAS_BUTTON, y: y, width: CANVAS_BUTTON, height: CANVAS_BUTTON, on: limits.down },
      { id: 'up', arrow: 'up', x: right - (2 * CANVAS_BUTTON) - 0.06, y: y, width: CANVAS_BUTTON, height: CANVAS_BUTTON, on: limits.up }
    ];
  }

  /** How far `height` metres of content scroll in `room`, and whether there is more each way. */
  function canvasScrollLimits(height, room, scroll) {
    const end = Math.max(0, height - room);
    return { end: end, up: scroll > 0.01, down: scroll < end - 0.01 };
  }

  /** The button that `uv` (0,0 bottom left) lands on, or null. */
  function canvasButtonAt(buttons, width, height, uv) {
    const x = uv.x * width;
    const y = (1 - uv.y) * height;
    const hit = buttons.find(function (button) {
      return button.on && x >= button.x && x <= button.x + button.width && y >= button.y && y <= button.y + button.height;
    });
    return hit ? hit.id : null;
  }

  /**
   * Mounts one in `container`. `onPress(id)`: a button was pressed. `onWheel(direction)`: the wheel turned over it.
   * Returns { plane, ctx, paint(buttons, draw), setHeight(metres), dispose() }.
   */
  function createCanvasPanel(container, options) {
    const T = root.AFRAME.THREE;
    const width = options.width;
    const full = options.height;
    let height = full;
    let buttons = [];
    let hovered = false;
    const canvas = doc().createElement('canvas');
    canvas.width = Math.round(width * CANVAS_PIXELS_PER_METRE);
    canvas.height = Math.round(full * CANVAS_PIXELS_PER_METRE);
    const ctx = canvas.getContext('2d');
    const texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    texture.anisotropy = 8;
    // Not tone mapped or lit: the letters keep their contrast.
    const mesh = new T.Mesh(new T.PlaneGeometry(width, full), new T.MeshBasicMaterial({ map: texture, toneMapped: false, fog: false }));
    const plane = pressable(createEntity('a-entity', { id: options.id }), function (event) {
      const uv = event?.detail?.intersection?.uv;
      const id = uv ? canvasButtonAt(buttons, width, height, uv) : null;
      if (id) { options.onPress(id); }
    }, options.className);
    const mount = function () { plane.setObject3D('mesh', mesh); };
    if (plane.object3D) { mount(); } else { plane.addEventListener('loaded', mount, { once: true }); }
    plane.addEventListener('mouseenter', function () { hovered = true; });
    plane.addEventListener('mouseleave', function () { hovered = false; });
    // Not while a screen is being dragged: the wheel is its depth then.
    const onWheel = function (event) {
      if (!hovered || plane.object3D?.parent?.parent?.visible === false || root.CodeXRVirtualScreenRuntime?.getState?.().dragActive) { return; }
      event.preventDefault();
      options.onWheel?.(Math.sign(event.deltaY || 0));
    };
    root.addEventListener?.('wheel', onWheel, { passive: false });
    container.appendChild(plane);
    return {
      plane: plane,
      ctx: ctx,
      paint: function (nextButtons, draw) {
        buttons = nextButtons;
        ctx.setTransform(CANVAS_PIXELS_PER_METRE, 0, 0, CANVAS_PIXELS_PER_METRE, 0, 0);
        ctx.textBaseline = 'middle';
        ctx.fillStyle = CANVAS_COLORS.back;
        ctx.fillRect(0, 0, width, height);
        draw(ctx);
        ctx.strokeStyle = CANVAS_COLORS.edge;
        ctx.lineWidth = 0.03;
        ctx.strokeRect(0, 0, width, height);
        texture.needsUpdate = true;
      },
      /** Shows only the top of it, which stays where it is. */
      setHeight: function (metres) {
        height = Math.min(full, metres);
        mesh.scale.y = height / full;
        mesh.position.y = (full - height) / 2;
        texture.repeat.y = height / full;
        texture.offset.y = 1 - (height / full);
      },
      dispose: function () {
        root.removeEventListener?.('wheel', onWheel);
        mesh.geometry.dispose();
        mesh.material.dispose();
        texture.dispose();
      }
    };
  }

  const canvasPanel = {
    COLORS: CANVAS_COLORS, HEADER: CANVAS_HEADER, BUTTON: CANVAS_BUTTON, MARGIN: CANVAS_MARGIN,
    setFont: setCanvasFont, widthOf: canvasWidthOf, write: writeOnCanvas, fit: fitOnCanvas, roundedBox: roundedBoxOnCanvas,
    drawHeader: drawCanvasHeader, drawButton: drawCanvasButton, scrollButtons: canvasScrollButtons, scrollLimits: canvasScrollLimits, buttonAt: canvasButtonAt
  };

  // -- A box of the page to write in (#1228) -------------------------------------
  // For a mouse, a phone or a tablet: inside a headset the page is not seen.

  const TEXT_BOX_FIELD = 'font:14px system-ui,sans-serif;padding:7px 9px;border-radius:6px;border:1px solid #475569;background:#0b1220;color:#e2e8f0';
  const TEXT_BOX_BUTTON = 'font:13px system-ui,sans-serif;padding:6px 12px;border-radius:6px;cursor:pointer;';

  function closeTextBox(id) {
    const box = doc()?.getElementById?.(id);
    box?.parentNode?.removeChild(box);
  }

  function textBoxPart(tag, style, text) {
    const el = doc().createElement(tag);
    el.style.cssText = style;
    if (text) { el.textContent = text; }
    return el;
  }

  /**
   * Opens one at the bottom of the page, or null without a page. `options`: { id, title, detail, name, submit, cancel (its
   * words), value, placeholder, maxLength, lines (more than one: Ctrl or Cmd+Enter ends it, with a `hint`), onSubmit }.
   * `onSubmit(text)` returns false to keep it open. Escape closes it.
   */
  function openTextBox(options) {
    if (!doc()?.body) { return null; }
    closeTextBox(options.id);
    const box = textBoxPart('div', 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483646;width:min(420px,calc(100vw - 32px));'
      + 'box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:8px;border:1px solid #334155;'
      + 'background:rgba(15,23,42,0.96);color:#e2e8f0;font:13px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,0.35)');
    box.id = options.id;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', options.name || options.title);
    const field = textBoxPart(options.lines ? 'textarea' : 'input', TEXT_BOX_FIELD + (options.lines ? ';resize:vertical;min-height:56px' : ''));
    if (options.lines) { field.rows = options.lines; }
    field.setAttribute('aria-label', options.label || options.title);
    field.setAttribute('maxlength', String(options.maxLength));
    field.placeholder = options.placeholder || '';
    field.value = options.value || '';
    const close = function () { closeTextBox(options.id); };
    const submit = function () { if (options.onSubmit(field.value) !== false) { close(); } };
    const row = textBoxPart('div', 'display:flex;gap:8px;justify-content:flex-end;align-items:center');
    const cancel = textBoxPart('button', TEXT_BOX_BUTTON + 'border:1px solid #475569;background:transparent;color:#e2e8f0', options.cancel);
    const send = textBoxPart('button', TEXT_BOX_BUTTON + 'border:0;font-weight:600;background:#3b5b7a;color:#fff', options.submit);
    cancel.type = send.type = 'button';
    cancel.addEventListener('click', close);
    send.addEventListener('click', submit);
    box.addEventListener('keydown', function (event) {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Enter' && (!options.lines || event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
    });
    row.append(textBoxPart('span', 'color:#94a3b8;font-size:12px;margin-right:auto', options.hint), cancel, send);
    box.append(textBoxPart('div', 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', options.title),
      textBoxPart('div', 'color:#94a3b8;font-size:12px', options.detail), field, row);
    doc().body.appendChild(box);
    field.focus?.();
    return box;
  }

  // -- What only the computer that runs Code-XR may do (#16, #178) -------------
  // Its editor, its notes, its AI chat. The IDE embeds the scene and exposes
  // CodeXRHostBridge; anywhere else, a page of this machine (loopback) asks the
  // analysis server over the room. A guest through a tunnel or the LAN and an
  // offline export get nothing, and the server would refuse them anyway.

  /** The page is open on the computer that runs Code-XR, not on a guest's. */
  function isHostComputerPage() {
    const host = String(root.location?.hostname || '');
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  }

  /** How this page reaches the host for one of those: 'bridge', 'room' or null (its button is not drawn). */
  function hostRoute(bridgeMethod) {
    if (typeof root.CodeXRHostBridge?.[bridgeMethod] === 'function') { return 'bridge'; }
    const connection = root.CodeXRCollaborationRuntime?.getClient?.(root);
    return isHostComputerPage() && typeof connection?.sendMessage === 'function' && !connection.isOfflineExport?.() ? 'room' : null;
  }

  /** Asks the host: false when nobody could be asked (the room is down, or this page may not). */
  function askHost(bridgeMethod, messageType, payload) {
    const route = hostRoute(bridgeMethod);
    if (route === 'bridge') {
      root.CodeXRHostBridge[bridgeMethod](payload);
      return true;
    }
    return route === 'room' && root.CodeXRCollaborationRuntime.getClient(root).sendMessage(messageType, payload) !== false;
  }

  function canOpenInEditor() { return hostRoute('openInEditor') !== null; }

  /** { path, line? }, the path relative to the analysed root. */
  function openInEditor(target) { return askHost('openInEditor', 'open-in-editor', target); }

  /**
   * The url of a babia-queryjson value in either form: the parsed object, or
   * the raw declaration string ("url: ./data.json; ...") getAttribute returns
   * before A-Frame initialised the component. Any "url:" prefix that leaked
   * into the url itself is stripped, which also heals a value already corrupted
   * to "url: url: ./data.json".
   */
  function readQueryJsonUrl(value) {
    let raw = '';
    if (typeof value === 'string') {
      const match = /(?:^|;)\s*url\s*:\s*([^;]*)/.exec(value);
      raw = match ? match[1] : '';
    } else if (value && typeof value.url === 'string') {
      raw = value.url;
    }
    raw = raw.trim();
    while (/^url\s*:/i.test(raw)) {
      raw = raw.replace(/^url\s*:\s*/i, '');
    }
    return raw.trim();
  }

  /** Records a three.js resource (geometry, material, texture) on its owner's `disposables`; returns it. */
  function trackResource(owner, resource) {
    if (resource) { owner.disposables.push(resource); }
    return resource;
  }

  /** Disposes every resource tracked on `owner.disposables` and empties the list. */
  function disposeTracked(owner) {
    (owner?.disposables || []).forEach(function (resource) {
      try { resource.dispose?.(); } catch { /* already gone */ }
    });
    if (owner) { owner.disposables = []; }
  }

  function tooltipText(value, position, width, color, align) {
    const el = createEntity('a-text', {
      value: value || '',
      position: position || '0 0 0.02',
      width: width || 3,
      color: color || '#ffffff',
      align: align || 'left',
      baseline: 'center',
      'wrap-count': 56
    });
    return el;
  }

  function formatPosition(value) {
    return value.x + ' ' + value.y + ' ' + value.z;
  }

  function normalizeTooltipRows(model) {
    if (Array.isArray(model.rows) && model.rows.length) {
      return model.rows.map(function (row) {
        if (typeof row === 'string') {
          return { label: '', value: row };
        }
        return {
          label: String(row && row.label != null ? row.label : ''),
          value: String(row && row.value != null ? row.value : '')
        };
      });
    }
    return [
      model.primary ? { label: '', value: String(model.primary) } : null,
      model.secondary ? { label: '', value: String(model.secondary) } : null
    ].filter(Boolean);
  }

  function setVisible(entity, visible) {
    if (entity && entity.setAttribute) {
      entity.setAttribute('visible', !!visible);
    }
  }

  function ensureTooltipRows(tooltip, count) {
    tooltip.rows = tooltip.rows || [];
    while (tooltip.rows.length < count) {
      // A metric cell = a muted mini-label + a bright value, laid out in a
      // compact grid by updateTooltip (positions/widths set there).
      const label = tooltipText('', '0 0 .019', .7, '#7c8aa5', 'left');
      const value = tooltipText('', '0 0 .019', .7, '#f1f5f9', 'left');
      label.setAttribute('wrap-count', 16);
      value.setAttribute('wrap-count', 14);
      tooltip.root.appendChild(label);
      tooltip.root.appendChild(value);
      tooltip.rows.push({ label: label, value: value });
    }
    tooltip.rows.forEach(function (row, index) {
      setVisible(row.label, index < count);
      setVisible(row.value, index < count);
    });
    return tooltip.rows;
  }

  function createTooltip(options) {
    const opts = options || {};
    const rootEl = createEntity('a-entity', { visible: false });
    if (!rootEl) {
      return null;
    }
    const width = Number(opts.width) || 2.8;
    const height = Number(opts.height) || .9;
    const accentColor = opts.accentColor || '#38bdf8';
    // Accent-tinted frame just behind the panel for a crisp, non-bland edge.
    const border = createEntity('a-plane', {
      position: '0 0 -0.012',
      width: width + .06,
      height: height + .06,
      material: 'color: ' + accentColor + '; opacity: .5; shader: flat; side: double; transparent: true'
    });
    // The backing is opaque and depth-tested, and it absorbs the pointer ray.
    // depthTest:false here once let every screen behind the card paint over it
    // (A-Frame 1.7.1 draws transparent objects in DOM order, not by distance),
    // and a card without the raycaster class let clicks fall through to
    // whatever was behind it.
    const background = createEntity('a-plane', {
      width: width,
      height: height,
      class: opts.raycastClass === undefined ? 'babiaxraycasterclass' : opts.raycastClass,
      'data-codexr-role': 'tooltip background',
      material: 'color: #0e1626; shader: flat; side: double'
    });
    // Left vertical accent bar carries the selected element's type colour.
    const accent = createEntity('a-plane', {
      position: (-(width / 2) + .035) + ' 0 .008',
      width: .07,
      height: height,
      material: 'color: ' + accentColor + '; shader: flat'
    });
    // Thin accent divider under the header.
    const divider = createEntity('a-plane', {
      position: '0 0 .01',
      width: width - .3,
      height: .006,
      material: 'color: ' + accentColor + '; opacity: .4; shader: flat'
    });
    const textX = -(width / 2) + .2;
    const title = tooltipText('', (textX + .02) + ' .26 .018', width - .4, '#f8fafc', 'left');
    const subtitle = tooltipText('', textX + ' .06 .018', width - .4, '#93a7c4', 'left');
    const primary = tooltipText('', textX + ' -.14 .018', width - .4, '#e2e8f0', 'left');
    const secondary = tooltipText('', textX + ' -.33 .018', width - .4, '#93a7c4', 'left');
    title.setAttribute('wrap-count', 26);
    subtitle.setAttribute('wrap-count', 40);
    primary.setAttribute('wrap-count', 40);
    secondary.setAttribute('wrap-count', 40);
    rootEl.appendChild(border);
    rootEl.appendChild(background);
    rootEl.appendChild(accent);
    rootEl.appendChild(divider);
    rootEl.appendChild(title);
    rootEl.appendChild(subtitle);
    rootEl.appendChild(primary);
    rootEl.appendChild(secondary);
    return {
      root: rootEl,
      border: border,
      background: background,
      accent: accent,
      divider: divider,
      title: title,
      subtitle: subtitle,
      primary: primary,
      secondary: secondary,
      action: null,
      rows: [],
      width: width,
      height: height,
      accentColor: accentColor
    };
  }

  function ensureTooltipConnector(tooltip) {
    if (!tooltip || !tooltip.root || !tooltip.root.parentNode) {
      return null;
    }
    if (tooltip.connectorRoot && tooltip.connectorRoot.parentNode === tooltip.root.parentNode) {
      return tooltip.connectorRoot;
    }
    const connectorRoot = tooltip.connectorRoot || createEntity('a-entity', {
      visible: false,
      class: 'codexr-tooltip-connector codexr-tooltip-auxiliary',
      'data-codexr-role': 'tooltip connector'
    });
    if (!connectorRoot) {
      return null;
    }
    if (!tooltip.connectorLine) {
      tooltip.connectorLine = createEntity('a-entity', {
        class: 'codexr-tooltip-connector-line codexr-tooltip-auxiliary',
        'data-codexr-role': 'tooltip connector line'
      });
      connectorRoot.appendChild(tooltip.connectorLine);
    }
    if (!tooltip.connectorMarker) {
      tooltip.connectorMarker = createEntity('a-sphere', {
        radius: .035,
        segmentsWidth: 10,
        segmentsHeight: 6,
        class: 'codexr-tooltip-connector-marker codexr-tooltip-auxiliary',
        'data-codexr-role': 'tooltip connector marker',
        material: 'color: #f59e0b; shader: flat; opacity: .92; transparent: true'
      });
      connectorRoot.appendChild(tooltip.connectorMarker);
    }
    tooltip.connectorRoot = connectorRoot;
    tooltip.root.parentNode.appendChild(connectorRoot);
    return connectorRoot;
  }

  function updateTooltipConnector(tooltip, tooltipPosition, targetPosition, options) {
    if (!tooltip || !targetPosition || !Number.isFinite(targetPosition.x) || !Number.isFinite(targetPosition.y) || !Number.isFinite(targetPosition.z)) {
      if (tooltip && tooltip.connectorRoot) {
        tooltip.connectorRoot.setAttribute('visible', false);
      }
      return false;
    }
    const connectorRoot = ensureTooltipConnector(tooltip);
    if (!connectorRoot) {
      return false;
    }
    const opts = options || {};
    const position = tooltipPosition && Number.isFinite(tooltipPosition.x)
      ? tooltipPosition
      : { x: 0, y: 0, z: 0 };
    const height = Number(tooltip.height) || .92;
    const color = opts.connectorColor || opts.color || '#f59e0b';
    const start = opts.connectorStart || {
      x: position.x,
      y: position.y - (height * .5),
      z: position.z
    };
    const end = {
      x: targetPosition.x,
      y: targetPosition.y + (Number(opts.targetLift) || .045),
      z: targetPosition.z
    };
    tooltip.connectorLine.setAttribute('line', {
      start: formatPosition(start),
      end: formatPosition(end),
      color: color,
      opacity: Number(opts.opacity) || .88
    });
    tooltip.connectorMarker.setAttribute('position', formatPosition(end));
    tooltip.connectorMarker.setAttribute('material', 'color: ' + color + '; shader: flat; opacity: .92; transparent: true');
    connectorRoot.setAttribute('visible', true);
    return true;
  }

  function updateTooltip(tooltip, detail, position, options) {
    if (!tooltip || !tooltip.root) {
      return false;
    }
    const opts = options || {};
    const model = detail || {};
    const rows = normalizeTooltipRows(model);
    // A structured metric grid (model.rows) is the compact/rich path; otherwise
    // fall back to the legacy stacked primary/secondary lines.
    const useGrid = Array.isArray(model.rows) && model.rows.length > 0;
    const columns = Math.max(1, Math.round(Number(opts.columns) || 2));
    const width = Number(opts.width) || tooltip.width || 2.8;
    const accentColor = model.accentColor || opts.accentColor || tooltip.accentColor || '#38bdf8';
    const hasSubtitle = !!model.subtitle;
    const headerH = hasSubtitle ? .5 : .34;
    const rowStep = Number(opts.rowStep) || .19;
    const footerReserve = Math.max(0, Number(opts.footerReserve) || 0);
    const gridRows = useGrid ? Math.ceil(rows.length / columns) : 0;
    const height = useGrid
      ? Math.max(Number(opts.minHeight) || .68, headerH + gridRows * rowStep + .16 + footerReserve)
      : (Number(opts.height) || tooltip.height || .9);
    const half = height / 2;
    const textX = -(width / 2) + .2;
    const textWidth = Math.max(.9, width - .4);
    const contentW = Math.max(.9, width - .42);

    let resolvedPosition = null;
    if (position && Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z)) {
      tooltip.root.setAttribute('position', position.x + ' ' + position.y + ' ' + position.z);
      resolvedPosition = position;
    } else if (typeof position === 'string') {
      tooltip.root.setAttribute('position', position);
    }
    tooltip.width = width;
    tooltip.height = height;
    tooltip.accentColor = accentColor;

    // Chrome (panel, accent-tinted frame, left accent bar, header swatch/divider).
    tooltip.background.setAttribute('width', width);
    tooltip.background.setAttribute('height', height);
    if (tooltip.border) {
      tooltip.border.setAttribute('width', width + .06);
      tooltip.border.setAttribute('height', height + .06);
      tooltip.border.setAttribute('material', 'color', accentColor);
    }
    tooltip.accent.setAttribute('width', .07);
    tooltip.accent.setAttribute('height', height);
    tooltip.accent.setAttribute('position', (-(width / 2) + .035) + ' 0 .008');
    tooltip.accent.setAttribute('material', 'color', accentColor);
    if (tooltip.divider) {
      tooltip.divider.setAttribute('width', width - .3);
      tooltip.divider.setAttribute('material', 'color', accentColor);
      tooltip.divider.setAttribute('position', '0 ' + (half - headerH + .05) + ' .01');
      setVisible(tooltip.divider, useGrid);
    }

    // Header.
    tooltip.title.setAttribute('position', (textX + .02) + ' ' + (half - .2) + ' .018');
    tooltip.subtitle.setAttribute('position', textX + ' ' + (half - .4) + ' .018');
    tooltip.title.setAttribute('width', textWidth);
    tooltip.subtitle.setAttribute('width', textWidth);
    tooltip.title.setAttribute('value', truncateText(model.title, opts.titleLength || 30));
    tooltip.subtitle.setAttribute('value', truncateText(model.subtitle, opts.subtitleLength || 46));
    setVisible(tooltip.subtitle, hasSubtitle);

    if (useGrid) {
      setVisible(tooltip.primary, false);
      setVisible(tooltip.secondary, false);
      const gridTop = half - headerH - .02;
      const cellW = contentW / columns;
      ensureTooltipRows(tooltip, rows.length).forEach(function (row, index) {
        const rowModel = rows[index] || {};
        const r = Math.floor(index / columns);
        const c = index % columns;
        const cellX = textX + c * cellW;
        const cellY = gridTop - r * rowStep;
        row.label.setAttribute('position', cellX + ' ' + cellY + ' .019');
        row.value.setAttribute('position', (cellX + cellW * .52) + ' ' + cellY + ' .019');
        row.label.setAttribute('width', cellW * .66);
        row.value.setAttribute('width', cellW * .52);
        row.label.setAttribute('value', truncateText(rowModel.label, opts.rowLabelLength || 12));
        row.value.setAttribute('value', truncateText(rowModel.value, opts.rowValueLength || 12));
      });
    } else {
      ensureTooltipRows(tooltip, 0);
      const secondaryY = -half + .18 + footerReserve;
      const primaryY = footerReserve > 0 ? secondaryY + .21 : -0.04;
      tooltip.primary.setAttribute('position', textX + ' ' + primaryY + ' .018');
      tooltip.secondary.setAttribute('position', textX + ' ' + secondaryY + ' .018');
      tooltip.primary.setAttribute('width', textWidth);
      tooltip.secondary.setAttribute('width', textWidth);
      tooltip.primary.setAttribute('value', truncateText(model.primary, opts.primaryLength || 62));
      tooltip.secondary.setAttribute('value', truncateText(model.secondary, opts.secondaryLength || 62));
      setVisible(tooltip.primary, !!model.primary);
      setVisible(tooltip.secondary, !!model.secondary);
    }

    tooltip.root.setAttribute('scale', '.96 .96 .96');
    tooltip.root.setAttribute('animation__codexr_tooltip_in', {
      property: 'scale',
      from: '.96 .96 .96',
      to: '1 1 1',
      dur: Number(opts.animationDuration) || 200,
      easing: 'easeOutCubic'
    });
    tooltip.root.setAttribute('visible', true);
    updateTooltipConnector(tooltip, resolvedPosition, opts.connectorTarget || model.connectorTarget || null, opts);
    return true;
  }

  function hideTooltip(tooltip) {
    if (tooltip && tooltip.root) {
      tooltip.root.setAttribute('visible', false);
    }
    if (tooltip && tooltip.connectorRoot) {
      tooltip.connectorRoot.setAttribute('visible', false);
    }
  }

  // Non-overlapping grid slot for the Nth of `count` legend cards — a shared
  // primitive so any Code-XR legend surface can lay multiple cards out without
  // them overlapping (centered rows, wrapping upward into a grid). With
  // `maxRows` the grid grows sideways instead of past that many rows, so a
  // full stack never climbs through the ceiling (PANELS-7).
  function legendSlotPosition(index, count, options) {
    const opts = options || {};
    const total = Math.max(1, Number(count) || 1);
    const basePerRow = Math.max(1, Math.round(Number(opts.perRow) || 3));
    const maxRows = Math.round(Number(opts.maxRows) || 0);
    const perRow = maxRows > 0 ? Math.max(basePerRow, Math.ceil(total / maxRows)) : basePerRow;
    const cardWidth = Number(opts.cardWidth) || 2.8;
    const cardHeight = Number(opts.cardHeight) || 1.1;
    const gapX = opts.gapX != null ? Number(opts.gapX) : .3;
    const gapY = opts.gapY != null ? Number(opts.gapY) : .3;
    const originX = Number(opts.originX) || 0;
    const originY = Number(opts.originY) || 0;
    const z = opts.z != null ? Number(opts.z) : 0;
    const i = Math.max(0, Number(index) || 0);
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    const itemsInRow = Math.min(perRow, total - row * perRow);
    return {
      x: originX + (col - (itemsInRow - 1) / 2) * (cardWidth + gapX),
      y: originY + row * (cardHeight + gapY),
      z: z
    };
  }

  function faceCamera(entity, scene) {
    if (!entity || !entity.object3D || !root.THREE) {
      return false;
    }
    const camera = scene?.camera || entity.sceneEl?.camera;
    if (!camera || !camera.getWorldPosition) {
      return false;
    }
    const cameraPosition = new root.THREE.Vector3();
    camera.getWorldPosition(cameraPosition);
    entity.object3D.lookAt(cameraPosition);
    return true;
  }

  // Yaw-only billboard: rotates the entity around Y (in its parent's space) so
  // it faces the camera while staying upright. Rotating a GROUP of legend cards
  // this way keeps their relative layout rigid — they follow the user without
  // ever rotating into each other.
  let faceCameraYawScratch = null;

  function faceCameraYaw(entity, scene) {
    if (!entity || !entity.object3D || !root.THREE) {
      return false;
    }
    const camera = scene?.camera || entity.sceneEl?.camera;
    if (!camera || !camera.getWorldPosition) {
      return false;
    }
    // Scratch: dependency-graph legends call this every tick.
    const cameraPosition = faceCameraYawScratch || (faceCameraYawScratch = new root.THREE.Vector3());
    camera.getWorldPosition(cameraPosition);
    const parent = entity.object3D.parent;
    if (parent) {
      parent.updateWorldMatrix(true, false);
      parent.worldToLocal(cameraPosition);
    }
    const dx = cameraPosition.x - entity.object3D.position.x;
    const dz = cameraPosition.z - entity.object3D.position.z;
    entity.object3D.rotation.set(0, Math.atan2(dx, dz), 0);
    return true;
  }

  function attachPickHitbox(entity, options) {
    if (!entity || !root.THREE || typeof entity.setObject3D !== 'function') {
      return null;
    }
    const opts = options || {};
    const radius = Math.max(.001, Number(opts.radius) || .12);
    const height = Math.max(.001, Number(opts.height) || radius * 2);
    const geometry = opts.shape === 'box'
      ? new root.THREE.BoxGeometry(radius * 2, height, radius * 2)
      : new root.THREE.SphereGeometry(radius, 10, 8);
    const material = new root.THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
      visible: false
    });
    const mesh = new root.THREE.Mesh(geometry, material);
    if (opts.position && mesh.position) {
      mesh.position.set(Number(opts.position.x) || 0, Number(opts.position.y) || 0, Number(opts.position.z) || 0);
    }
    entity.setObject3D(opts.name || 'codexr-hitbox', mesh);
    if (entity.classList && opts.raycastClass) {
      entity.classList.add(opts.raycastClass);
    }
    entity.setAttribute?.('data-codexr-interactive', 'true');
    return mesh;
  }

  // ── Shared panel placement (PANELS-3/9) ────────────────────────────────────
  // The same placement registry the virtual screens use (placementRegistry.js
  // in the screen runtime), for the panels that are not screens: the project
  // evolution playback overlay and the controller (field mapping) panel. The
  // obstacles are the same set, found the same way: every shown screen root,
  // every shown entity tagged data-codexr-panel-obstacle, and the analysis
  // table extended upward by the chart headroom. A panel asks for a world
  // position; it gets the nearest free one (right, left, up, then further
  // out), always kept inside the room shell, or the target clamped into the
  // room when nothing is free. With a viewer position it also refuses a spot
  // whose silhouette, seen from the viewer, covers a screen or a tagged panel:
  // two panels 0.2 m apart in depth never intersect, yet the front one hides
  // the other completely. Positions are world coordinates, so the panel must
  // be a child of the scene (both callers are).
  const PANEL_PLACEMENT_GAP = 0.25;
  const PANEL_PLACEMENT_RINGS = 3;
  const PANEL_TABLE_CHART_HEADROOM = 2.2;
  const PANEL_ROOM_MARGIN = 0.05;
  const PANEL_OBSTACLE_CACHE_MS = 250;
  // Silhouettes closer than this (tangent units, ~1 degree) count as touching.
  const PANEL_OCCLUSION_MARGIN = 0.02;
  const PANEL_SILHOUETTE_NEAR = 0.05;
  let panelObstacleCache = null;

  function isShownInScene(object3D) {
    for (let node = object3D; node; node = node.parent) {
      if (node.visible === false) {
        return false;
      }
    }
    return true;
  }

  function panelRoomBounds() {
    const document = doc();
    // In AR the room is hidden: nothing to stay inside (same rule as screens).
    if (document?.querySelector?.('a-scene')?.is?.('ar-mode')) {
      return null;
    }
    const roomEl = document?.querySelector?.('[codexr-room]');
    const room = roomEl?.components?.['codexr-room']?.data;
    if (!roomEl?.object3D || !room) {
      return null;
    }
    const center = roomEl.object3D.position;
    const wall = Math.max(0.05, Number(room.wallThickness) || 0.25);
    return {
      min: { x: center.x - (room.width / 2) + wall + PANEL_ROOM_MARGIN, y: center.y + (Number(room.floorThickness) || 0.22) + PANEL_ROOM_MARGIN, z: center.z - (room.depth / 2) + wall + PANEL_ROOM_MARGIN },
      max: { x: center.x + (room.width / 2) - wall - PANEL_ROOM_MARGIN, y: center.y + room.height - (Number(room.ceilingThickness) || 0.18) - PANEL_ROOM_MARGIN, z: center.z + (room.depth / 2) - wall - PANEL_ROOM_MARGIN },
    };
  }

  // World box of what is actually drawn: Box3.setFromObject also counts
  // hidden children (a screen's closed menus, idle video plane), which made
  // a screen look several times its size.
  function visibleWorldBox(object3D) {
    const box = new root.THREE.Box3();
    const part = new root.THREE.Box3();
    object3D.updateMatrixWorld?.(true);
    object3D.traverseVisible?.(function (node) {
      const geometry = node.geometry;
      if (!geometry) {
        return;
      }
      if (!geometry.boundingBox) {
        geometry.computeBoundingBox?.();
      }
      if (geometry.boundingBox && !geometry.boundingBox.isEmpty()) {
        box.union(part.copy(geometry.boundingBox).applyMatrix4(node.matrixWorld));
      }
    });
    return box;
  }

  function collectPlacementObstacles(panelEl, avoidTable) {
    const now = Date.now();
    if (panelObstacleCache && panelObstacleCache.panelEl === panelEl
      && panelObstacleCache.avoidTable === avoidTable
      && (now - panelObstacleCache.time) < PANEL_OBSTACLE_CACHE_MS) {
      return panelObstacleCache.list;
    }
    const document = doc();
    const list = [];
    function add(node, extraHeight, occluder) {
      if (!node?.object3D || node === panelEl || panelEl?.contains?.(node) || node.contains?.(panelEl)
        || !isShownInScene(node.object3D)) {
        return;
      }
      const box = visibleWorldBox(node.object3D);
      if (box.isEmpty()) {
        return;
      }
      box.max.y += extraHeight;
      list.push({ box: box, occluder: occluder });
    }
    document?.querySelectorAll?.('[id^="codexrVirtualScreenRoot"]').forEach(function (node) { add(node, 0, true); });
    document?.querySelectorAll?.('[data-codexr-panel-obstacle]').forEach(function (node) { add(node, 0, true); });
    if (avoidTable) {
      add(document?.querySelector?.('#codexr-analysis-table-geometry'), PANEL_TABLE_CHART_HEADROOM, false);
    }
    panelObstacleCache = { panelEl: panelEl, avoidTable: avoidTable, time: now, list: list };
    return list;
  }

  function boxCorners(box) {
    const corners = [];
    [box.min.x, box.max.x].forEach(function (x) {
      [box.min.y, box.max.y].forEach(function (y) {
        [box.min.z, box.max.z].forEach(function (z) {
          corners.push(new root.THREE.Vector3(x, y, z));
        });
      });
    });
    return corners;
  }

  // Angular extent of a set of points seen from `viewer` along `frame`; null
  // when none is in front of the viewer. Points beside or behind the viewer
  // are pulled onto a near plane, which only widens the extent.
  function silhouette(corners, viewer, frame) {
    const out = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    let inFront = false;
    for (const corner of corners) {
      const v = corner.clone().sub(viewer);
      let depth = v.dot(frame.forward);
      if (depth > PANEL_SILHOUETTE_NEAR) {
        inFront = true;
      } else {
        depth = PANEL_SILHOUETTE_NEAR;
      }
      const sx = v.dot(frame.right) / depth;
      const sy = v.dot(frame.up) / depth;
      out.minX = Math.min(out.minX, sx); out.maxX = Math.max(out.maxX, sx);
      out.minY = Math.min(out.minY, sy); out.maxY = Math.max(out.maxY, sy);
    }
    return inFront ? out : null;
  }

  function viewFrame(viewer, target) {
    const forward = target.clone().sub(viewer);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) {
      return null;
    }
    forward.normalize();
    const up = new root.THREE.Vector3(0, 1, 0);
    const right = new root.THREE.Vector3().crossVectors(forward, up).normalize();
    return { forward: forward, right: right, up: up };
  }

  function silhouettesOverlap(a, b) {
    return a.minX < b.maxX + PANEL_OCCLUSION_MARGIN && b.minX < a.maxX + PANEL_OCCLUSION_MARGIN
      && a.minY < b.maxY + PANEL_OCCLUSION_MARGIN && b.minY < a.maxY + PANEL_OCCLUSION_MARGIN;
  }

  function clampBoxIntoRoom(position, half, bounds) {
    if (!bounds) {
      return position.clone();
    }
    const clamped = position.clone();
    ['x', 'y', 'z'].forEach(function (axis) {
      const low = bounds.min[axis] + half[axis];
      const high = bounds.max[axis] - half[axis];
      clamped[axis] = low > high ? (bounds.min[axis] + bounds.max[axis]) / 2 : Math.min(high, Math.max(low, clamped[axis]));
    });
    return clamped;
  }

  /**
   * resolvePanelPlacement(panelEl, target, options) -> { x, y, z, free }
   * options.size: full extents {x, y, z} (defaults to the panel's current
   *   world box), options.viewer: viewer world position (enables the
   *   "does not hide another panel" rule), options.avoidTable (default
   *   true), options.preferUp: try above before the sides.
   */
  function resolvePanelPlacement(panelEl, target, options) {
    const opts = options || {};
    if (!root.THREE?.Box3 || !root.THREE?.Vector3 || !target) {
      return target ? { x: target.x, y: target.y, z: target.z, free: false } : null;
    }
    const T = root.THREE;
    let half;
    if (opts.size) {
      half = new T.Vector3(Number(opts.size.x) / 2 || 0, Number(opts.size.y) / 2 || 0, Number(opts.size.z) / 2 || 0);
    } else if (panelEl?.object3D) {
      const own = visibleWorldBox(panelEl.object3D);
      half = own.isEmpty() ? new T.Vector3() : own.getSize(new T.Vector3()).multiplyScalar(0.5);
    } else {
      half = new T.Vector3();
    }
    const viewer = opts.viewer ? new T.Vector3(opts.viewer.x, opts.viewer.y, opts.viewer.z) : null;
    const bounds = panelRoomBounds();
    const obstacles = collectPlacementObstacles(panelEl || null, opts.avoidTable !== false);
    const start = clampBoxIntoRoom(new T.Vector3(Number(target.x) || 0, Number(target.y) || 0, Number(target.z) || 0), half, bounds);
    const frame = viewer ? viewFrame(viewer, start) : null;

    function isFree(center) {
      const box = new T.Box3(center.clone().sub(half), center.clone().add(half));
      for (const obstacle of obstacles) {
        if (box.intersectsBox(obstacle.box)) {
          return false;
        }
      }
      if (!frame) {
        return true;
      }
      const own = silhouette(boxCorners(box), viewer, frame);
      if (!own) {
        return true;
      }
      for (const obstacle of obstacles) {
        if (!obstacle.occluder) {
          continue;
        }
        const other = silhouette(boxCorners(obstacle.box), viewer, frame);
        if (other && silhouettesOverlap(own, other)) {
          return false;
        }
      }
      return true;
    }

    function result(position, free) {
      return { x: position.x, y: position.y, z: position.z, free: free };
    }

    if (isFree(start)) {
      return result(start, true);
    }
    const right = frame ? frame.right.clone() : new T.Vector3(1, 0, 0);
    const up = new T.Vector3(0, 1, 0);
    const stepX = (half.x * 2) + PANEL_PLACEMENT_GAP;
    const stepY = (half.y * 2) + PANEL_PLACEMENT_GAP;
    for (let ring = 1; ring <= PANEL_PLACEMENT_RINGS; ring += 1) {
      const offsets = opts.preferUp
        ? [[0, ring], [ring, 0], [-ring, 0], [ring, ring], [-ring, ring]]
        : [[ring, 0], [-ring, 0], [0, ring], [ring, ring], [-ring, ring], [0, -ring]];
      for (const offset of offsets) {
        const candidate = clampBoxIntoRoom(
          start.clone().addScaledVector(right, offset[0] * stepX).addScaledVector(up, offset[1] * stepY),
          half,
          bounds,
        );
        if (isFree(candidate)) {
          return result(candidate, true);
        }
      }
    }
    // Nothing free: the target, but never outside the room.
    return result(start, false);
  }

  // -- Label placement (#611) ---------------------------------------------------
  // One engine for every floating text of a scene (legends, tooltips, name
  // tags, cards): each label states where its own layout wants it (its home),
  // and the engine checks it the way the viewer sees it. A label covered by
  // scene geometry (a ray from the eye to one of its sample points hits
  // something first) or overlapping a label already placed moves to the
  // nearest candidate spot round its home that is fully visible, and back
  // home once home is clear. Checks are throttled; moves are eased.
  //
  // The geometry below is plain {x, y, z} maths (testable without three.js);
  // createLabelPlacer is the three.js adapter scenes use.

  const LABEL_PLACEMENT = {
    intervalMs: 150,
    // Angular padding between two labels, in tan units (~0.6 degrees).
    margin: 0.01,
    near: 0.05,
    // Samples are inset from the corners so a grazing ray does not count.
    inset: 0.12,
    easeMs: 180,
    // Covers below this opacity do not hide text (see-through neighbours, pick shells).
    minOccluderOpacity: 0.35,
    // A moved label shows at least this share of the viewport area its home showed.
    minViewShare: 0.5,
    // Time slicing (#675): a check spends at most this much of one frame,
    // then resumes on the next tick where it stopped.
    budgetMs: 2,
    // A pass dropped this many times in a row by labels coming and going
    // runs to its end instead (it would otherwise never finish).
    maxRestarts: 3,
  };

  // Offsets in label sizes (dx: widths along the viewer's right, dy: heights up),
  // nearest first. Below the home comes last: under a label is usually what it describes.
  const LABEL_CANDIDATES = [
    [0, 0], [0, 0.6], [0.6, 0], [-0.6, 0], [0, 1.2], [0.6, 0.6], [-0.6, 0.6],
    [1.15, 0], [-1.15, 0], [1.15, 0.6], [-1.15, 0.6], [0, 1.9], [0.6, 1.4], [-0.6, 1.4],
    [1.15, 1.4], [-1.15, 1.4], [0, 2.7],
    // A wide cover (a big card in front of a small plate) needs a longer step out.
    [1.7, 0], [-1.7, 0], [1.7, 1.2], [-1.7, 1.2], [0, 3.6], [0, 4.8],
  ];
  const LABEL_CANDIDATES_BELOW = [[0, -0.6], [0.6, -0.6], [-0.6, -0.6], [0, -1.2]];
  // When no spot of the default ring is clear: the same ring again, at these multiples.
  const LABEL_WIDER_STEPS = [2, 3.2];

  function vsub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
  function vdot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function vlen(a) { return Math.sqrt(vdot(a, a)); }

  /** The viewer's frame from where it stands and where it looks (forward need not be normalised). */
  function labelViewFrame(forward) {
    const length = vlen(forward) || 1;
    const f = { x: forward.x / length, y: forward.y / length, z: forward.z / length };
    // right = f x worldUp; a viewer looking straight down keeps +x.
    let right = { x: -f.z, y: 0, z: f.x };
    const rightLength = Math.hypot(right.x, right.z);
    right = rightLength < 1e-6 ? { x: 1, y: 0, z: 0 } : { x: right.x / rightLength, y: 0, z: right.z / rightLength };
    const up = { x: right.y * f.z - right.z * f.y, y: right.z * f.x - right.x * f.z, z: right.x * f.y - right.y * f.x };
    return { forward: f, right: right, up: up };
  }

  /** A yaw-facing label's own right axis (flat), seen from `eye`. */
  function labelFacingRight(eye, center) {
    const nx = eye.x - center.x;
    const nz = eye.z - center.z;
    const length = Math.hypot(nx, nz);
    return length < 1e-6 ? { x: 1, y: 0, z: 0 } : { x: nz / length, y: 0, z: -nx / length };
  }

  /**
   * The label's rectangle in world space: centre and corners, for a label
   * whose origin sits at `origin` with `pivot` ({x, y} in 0..1 of its size,
   * 0.5/0.5 = centre, 0.5/0 = bottom middle), facing the eye by yaw.
   */
  function labelWorldRect(eye, origin, width, height, pivot, fixedRight) {
    const right = fixedRight || labelFacingRight(eye, origin);
    const px = pivot && Number.isFinite(pivot.x) ? pivot.x : 0.5;
    const py = pivot && Number.isFinite(pivot.y) ? pivot.y : 0.5;
    const cx = (0.5 - px) * width;
    const cy = (0.5 - py) * height;
    const center = { x: origin.x + right.x * cx, y: origin.y + cy, z: origin.z + right.z * cx };
    function at(u, v) {
      return { x: center.x + right.x * u * width / 2, y: center.y + v * height / 2, z: center.z + right.z * u * width / 2 };
    }
    return { center: center, right: right, at: at };
  }

  /**
   * Projected bounds (tan units, depth-divided) of a world rect, or null when
   * it is wholly behind the viewer. A rect that crosses the viewer's near
   * plane (a card beside the camera after a close fly-to) is clipped there
   * first and keeps the bounds of its part in front, which is what shows.
   */
  function labelScreenRect(eye, frame, rect) {
    const near = LABEL_PLACEMENT.near;
    const corners = [rect.at(-1, -1), rect.at(1, -1), rect.at(1, 1), rect.at(-1, 1)].map(function (corner) {
      const d = vsub(corner, eye);
      return { x: vdot(d, frame.right), y: vdot(d, frame.up), z: vdot(d, frame.forward) };
    });
    const front = [];
    for (let i = 0; i < corners.length; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % corners.length];
      if (a.z >= near) {
        front.push(a);
      }
      if ((a.z >= near) !== (b.z >= near)) {
        const t = (near - a.z) / (b.z - a.z);
        front.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: near });
      }
    }
    if (!front.length) {
      return null;
    }
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    const poly = front.map(function (p) {
      const x = p.x / p.z;
      const y = p.y / p.z;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      return { x: x, y: y };
    });
    return {
      minX: minX, maxX: maxX, minY: minY, maxY: maxY, poly: poly,
      depth: vdot(vsub(rect.center, eye), frame.forward), clipped: corners.some(function (p) { return p.z < near; }),
    };
  }

  /**
   * The viewport edges in tan units. A view is {x, y} half-extents (a centred
   * desktop frustum) and may carry explicit minX/maxX/minY/maxY for an
   * off-centre one (a headset's projection, see labelViewFromProjection).
   */
  function viewEdges(view) {
    return {
      minX: Number.isFinite(view.minX) ? view.minX : -view.x,
      maxX: Number.isFinite(view.maxX) ? view.maxX : view.x,
      minY: Number.isFinite(view.minY) ? view.minY : -view.y,
      maxY: Number.isFinite(view.maxY) ? view.maxY : view.y,
    };
  }

  /**
   * The view (tan units) a perspective projection matrix shows, from its
   * column-major elements: tan(right) = (1 + e8) / e0, tan(left) = (e8 - 1) / e0,
   * and likewise e9/e5 vertically. In a WebXR session three.js copies the
   * headset's projection into the user camera and rewrites its fov, but not
   * its aspect, and the eyes' frustum is off-centre — so there the matrix is
   * the only faithful source. Null for anything that is not a usable
   * perspective matrix.
   */
  function labelViewFromProjection(elements) {
    const e = elements;
    if (!e || e.length < 16 || !(e[0] > 0) || !(e[5] > 0) || e[11] !== -1) {
      return null;
    }
    const minX = (e[8] - 1) / e[0];
    const maxX = (e[8] + 1) / e[0];
    const minY = (e[9] - 1) / e[5];
    const maxY = (e[9] + 1) / e[5];
    if (![minX, maxX, minY, maxY].every(Number.isFinite) || minX >= maxX || minY >= maxY) {
      return null;
    }
    return { x: Math.max(-minX, maxX), y: Math.max(-minY, maxY), minX: minX, maxX: maxX, minY: minY, maxY: maxY };
  }

  /** How much of the viewport (tan units squared) a screen rect shows; Infinity without a viewport. */
  function viewShare(rect, view) {
    if (!view || !rect) {
      return rect ? Infinity : 0;
    }
    const edge = viewEdges(view);
    const inX = Math.min(rect.maxX, edge.maxX) - Math.max(rect.minX, edge.minX);
    const inY = Math.min(rect.maxY, edge.maxY) - Math.max(rect.minY, edge.minY);
    return inX > 0 && inY > 0 ? inX * inY : 0;
  }

  /**
   * True when two screen rects overlap. With `view` ({x, y}: the half-extents
   * of the viewport in tan units) only the part of each rect inside the
   * viewport counts: two labels that meet off screen do not cover each other.
   */
  function screenRectsOverlap(a, b, margin, view) {
    const pad = Number.isFinite(margin) ? margin : LABEL_PLACEMENT.margin;
    const edge = view ? viewEdges(view) : null;
    if (edge) {
      const cut = function (r) {
        return { minX: Math.max(r.minX, edge.minX), maxX: Math.min(r.maxX, edge.maxX), minY: Math.max(r.minY, edge.minY), maxY: Math.min(r.maxY, edge.maxY), poly: r.poly };
      };
      a = cut(a);
      b = cut(b);
      if (a.minX >= a.maxX || a.minY >= a.maxY || b.minX >= b.maxX || b.minY >= b.maxY) {
        return false;
      }
    }
    if (!(a.minX < b.maxX + pad && b.minX < a.maxX + pad && a.minY < b.maxY + pad && b.minY < a.maxY + pad)) {
      return false;
    }
    // The bounds meet. A plane seen at an angle is a slanted quadrilateral
    // whose bounds are much larger than itself: when both shapes are known,
    // they clash only if the shapes (one grown by the margin, both cut to the
    // viewport) really intersect.
    if (a.poly && b.poly && a.poly.length >= 3 && b.poly.length >= 3) {
      let first = a.poly;
      let second = growPolygon(b.poly, pad);
      if (edge) {
        const box = [{ x: edge.minX, y: edge.minY }, { x: edge.maxX, y: edge.minY }, { x: edge.maxX, y: edge.maxY }, { x: edge.minX, y: edge.maxY }];
        first = clipConvexPolygon(first, box);
        second = clipConvexPolygon(second, box);
      }
      return first.length >= 3 && second.length >= 3 && clipConvexPolygon(first, second).length >= 3;
    }
    return true;
  }

  /** Signed area of a polygon (counter-clockwise positive). */
  function polygonSignedArea(poly) {
    let sum = 0;
    for (let i = 0; i < poly.length; i += 1) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      sum += p.x * q.y - q.x * p.y;
    }
    return sum / 2;
  }

  /** A convex polygon moved out from its centroid by `pad` on each axis. */
  function growPolygon(poly, pad) {
    let cx = 0; let cy = 0;
    poly.forEach(function (p) { cx += p.x; cy += p.y; });
    cx /= poly.length; cy /= poly.length;
    return poly.map(function (p) {
      return { x: p.x + Math.sign(p.x - cx) * pad, y: p.y + Math.sign(p.y - cy) * pad };
    });
  }

  /** `subject` clipped to the convex polygon `clip` (Sutherland-Hodgman); degenerate results are short. */
  function clipConvexPolygon(subject, clip) {
    const sign = polygonSignedArea(clip) < 0 ? -1 : 1;
    let out = subject;
    for (let i = 0; i < clip.length && out.length; i += 1) {
      const a = clip[i];
      const b = clip[(i + 1) % clip.length];
      const side = function (p) { return sign * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)); };
      const input = out;
      out = [];
      for (let j = 0; j < input.length; j += 1) {
        const p = input[j];
        const q = input[(j + 1) % input.length];
        const sp = side(p);
        const sq = side(q);
        if (sq > 0) {
          if (sp <= 0) { out.push({ x: p.x + (q.x - p.x) * sp / (sp - sq), y: p.y + (q.y - p.y) * sp / (sp - sq) }); }
          out.push(q);
        } else if (sp > 0) {
          out.push({ x: p.x + (q.x - p.x) * sp / (sp - sq), y: p.y + (q.y - p.y) * sp / (sp - sq) });
        }
      }
    }
    // Strictly inside only: two shapes that merely touch do not clash.
    return out.length >= 3 && Math.abs(polygonSignedArea(out)) > 1e-9 ? out : [];
  }

  /** Where the rays go: the centre, the four (inset) corners and the two side middles. */
  function labelSamplePoints(rect) {
    const k = 1 - 2 * LABEL_PLACEMENT.inset;
    return [rect.at(0, 0), rect.at(-k, -k), rect.at(k, -k), rect.at(k, k), rect.at(-k, k), rect.at(-k, 0), rect.at(k, 0)];
  }

  /** The near ring only: for a label that must stay next to what it names (a name tag). */
  const LABEL_CANDIDATES_NEAR = [[0, 0.6], [0.6, 0], [-0.6, 0], [0, 1.2], [0.6, 0.6], [-0.6, 0.6]];

  function labelCandidateList(item) {
    if (item.candidates === 'near') {
      return item.allowBelow ? LABEL_CANDIDATES_NEAR.concat(LABEL_CANDIDATES_BELOW.slice(0, 3)) : LABEL_CANDIDATES_NEAR;
    }
    if (Array.isArray(item.candidates) && item.candidates.length) {
      return item.candidates;
    }
    return item.allowBelow ? LABEL_CANDIDATES.concat(LABEL_CANDIDATES_BELOW) : LABEL_CANDIDATES;
  }

  /**
   * solveLabelPlacements(items, context) -> [{ id, dx, dy, x, y, z, clear, blocked, overlaps }]
   * items: { id, home {x,y,z} (world, at the label's pivot), width, height
   *   (world), pivot, priority (lower places first and keeps its home),
   *   current {dx, dy} (the spot it holds now), candidates, allowBelow, gap,
   *   overScene (drawn over the scene: never covered by it, only other labels move it) }
   * context: { eye, forward, isBlocked(eye, point) -> bool, maxRays, view ({x, y}
   *   half-extents of the viewport in tan units; overlaps off screen do not count) }
   * An item may give `right` (a flat world unit vector) when it does not turn
   * to the viewer. With the default candidates, a label no ring spot clears
   * tries the ring again at LABEL_WIDER_STEPS (close range, #651).
   * Items are solved in priority order; each placed one reserves its screen
   * rectangle. An item keeps home when home is clear, else keeps its current
   * spot when that is clear (no jitter), else takes the first clear candidate,
   * else stays where it is. `blocked` counts covered samples up to the first
   * (a covered spot is settled by one); `unknown` means the ray budget ran out.
   */
  function solveLabelPlacements(items, context) {
    const solve = createLabelSolve(items, context);
    solve.step(null);
    return solve.results;
  }

  /**
   * createLabelSolve(items, context) -> { step(shouldStop) -> done, done, results }
   * The same solve as solveLabelPlacements, cut into small units of work so a
   * scene can spread it over several frames (#675): one unit is one ray, or
   * the start of a spot (its screen rect against the labels placed), since a
   * single ray against an instanced city can cost a millisecond.
   * step() runs units until `shouldStop()` returns true (asked after every
   * unit, so each call makes progress) or the solve ends; the next step()
   * resumes where the last one stopped. Units run in exactly the order the
   * one-shot solve runs them, so with the same inputs the final placement is
   * identical, however the work is sliced. `results` is complete once `done`.
   */
  function createLabelSolve(items, context) {
    const eye = context.eye;
    const frame = labelViewFrame(context.forward);
    const isBlocked = typeof context.isBlocked === 'function' ? context.isBlocked : function () { return false; };
    let raysLeft = Number.isFinite(context.maxRays) ? context.maxRays : Infinity;
    const placed = [];
    const results = [];
    const order = items.slice().sort(function (a, b) { return (a.priority || 0) - (b.priority || 0); });
    let index = 0;
    let work = null;

    /** The work of one item: next() runs one unit and returns true once the item is placed. */
    function begin(item) {
      const gap = Number.isFinite(item.gap) ? item.gap : 0.02;
      const stepX = item.width + gap;
      const stepY = item.height + gap;
      // A label that does not turn to the viewer (a wall-fixed banner) states its own right axis.
      const fixedRight = item.right && Number.isFinite(item.right.x) ? item.right : null;
      const right = fixedRight || labelFacingRight(eye, item.home);
      function originFor(dx, dy) {
        return { x: item.home.x + right.x * dx * stepX, y: item.home.y + dy * stepY, z: item.home.z + right.z * dx * stepX };
      }
      /**
       * Starts measuring a spot: its screen rect and the labels it overlaps
       * now; its rays then go one per unit (sampleRay). A spot that already
       * overlaps a label is rejected: no rays spent on it.
       */
      function evaluate(dx, dy) {
        const origin = originFor(dx, dy);
        const rect = labelWorldRect(eye, origin, item.width, item.height, item.pivot, fixedRight);
        const screen = labelScreenRect(eye, frame, rect);
        if (!screen) {
          return { dx: dx, dy: dy, origin: origin, screen: null, blocked: 0, overlaps: 0, offscreen: true, samples: null };
        }
        let overlaps = 0;
        for (let i = 0; i < placed.length; i += 1) {
          if (screenRectsOverlap(screen, placed[i], undefined, context.view)) {
            overlaps += 1;
          }
        }
        return {
          dx: dx, dy: dy, origin: origin, screen: screen, blocked: 0, overlaps: overlaps, offscreen: false, unknown: false,
          // A label drawn over the scene (overScene) is never covered by it: no rays.
          seen: viewShare(screen, context.view), samples: overlaps || item.overScene ? null : labelSamplePoints(rect), sample: 0,
        };
      }
      /**
       * One ray of a spot (one unit of work); true once the spot is settled.
       * The centre goes first and the first covered sample settles it, so a
       * blocked candidate costs one or two rays.
       */
      function sampleRay(entry) {
        if (!entry.samples || entry.blocked || entry.unknown || entry.sample >= entry.samples.length) {
          return true;
        }
        if (raysLeft <= 0) {
          entry.unknown = true;
          return true;
        }
        raysLeft -= 1;
        if (isBlocked(eye, entry.samples[entry.sample])) {
          entry.blocked += 1;
        }
        entry.sample += 1;
        return !!entry.blocked || entry.sample >= entry.samples.length;
      }
      function clear(entry) { return !entry.offscreen && !entry.unknown && !entry.blocked && !entry.overlaps; }
      let home = null;
      let held = null;
      let found = null;
      let list = null;
      // The spot being measured, and what it is: 'home', 'held' or 'candidate'.
      let pending = null;
      let kind = 'home';
      // Close up the ring is too tight: a label a metre from the eye fills
      // much of the view, and one or two of its own sizes do not take it
      // clear of a label further away. The default ring is then walked
      // again at wider steps (#651). 'near' and custom lists stay as asked.
      // Pass 0 walks the list as is, pass w > 0 at LABEL_WIDER_STEPS[w - 1].
      let pass = 0;
      let cursor = 0;
      let passes = 1;
      // With the viewport known, a spot that pushes the label out of sight is
      // no answer: it must show at least half as much of it as home did (minViewShare).
      const keepsSight = function (entry) { return !context.view || entry === home || entry.seen >= home.seen * LABEL_PLACEMENT.minViewShare; };
      const usable = function (entry) { return clear(entry) && keepsSight(entry); };

      function finish(chosen) {
        if (chosen.screen) {
          placed.push(chosen.screen);
        }
        results.push({
          id: item.id, dx: chosen.dx, dy: chosen.dy,
          x: chosen.origin.x, y: chosen.origin.y, z: chosen.origin.z,
          clear: clear(chosen), blocked: chosen.blocked, overlaps: chosen.overlaps, unknown: !!chosen.unknown,
        });
        return true;
      }

      function walkCandidates() {
        list = labelCandidateList(item);
        passes = item.candidates ? 1 : 1 + LABEL_WIDER_STEPS.length;
        return settleIfDone();
      }

      /** Found a spot, walked every one, or out of rays: the item is placed. */
      function settleIfDone() {
        if (found || pass >= passes || raysLeft <= 0) {
          // Nowhere better (or no rays left to know): stay where it is, unless
          // that spot has gone out of sight (the viewer moved), then home.
          return finish(found || (held && keepsSight(held) ? held : home));
        }
        return false;
      }

      /** A spot is measured: what it means depends on which spot it was. */
      function measured(entry) {
        if (kind === 'home') {
          home = entry;
          if (clear(home) || home.offscreen) {
            return finish(home);
          }
          const current = item.current;
          if (current && (current.dx || current.dy)) {
            kind = 'held';
            pending = evaluate(current.dx, current.dy);
            return false;
          }
          return walkCandidates();
        }
        if (kind === 'held') {
          held = entry;
          found = usable(held) ? held : null;
          return walkCandidates();
        }
        if (usable(entry)) {
          found = entry;
        }
        return settleIfDone();
      }

      return {
        next: function () {
          if (!pending && !home) {
            pending = evaluate(0, 0);
          }
          if (pending) {
            if (!sampleRay(pending)) {
              return false;
            }
            const entry = pending;
            pending = null;
            return measured(entry);
          }
          // The next candidate spot; the home spot of a list is skipped for free.
          while (cursor < list.length && !list[cursor][0] && !list[cursor][1]) {
            cursor += 1;
          }
          if (cursor < list.length) {
            const scale = pass ? LABEL_WIDER_STEPS[pass - 1] : 1;
            kind = 'candidate';
            pending = evaluate(list[cursor][0] * scale, list[cursor][1] * scale);
          }
          cursor += 1;
          if (cursor >= list.length) {
            pass += 1;
            cursor = 0;
          }
          return pending ? false : settleIfDone();
        },
      };
    }

    const solve = {
      results: results,
      done: !order.length,
      step: function (shouldStop) {
        while (index < order.length) {
          work = work || begin(order[index]);
          if (work.next()) {
            work = null;
            index += 1;
          }
          if (index < order.length && typeof shouldStop === 'function' && shouldStop()) {
            return false;
          }
        }
        solve.done = true;
        return true;
      },
    };
    return solve;
  }

  /** True when a hit on `object` should not count as covering a label. */
  function ignoredOccluder(object, labelRoots) {
    if (!object || object.isLine || object.isLineSegments || object.isPoints || object.isSprite) {
      return true;
    }
    for (let node = object; node; node = node.parent) {
      if (node.visible === false || labelRoots.has(node) || node.userData?.codexrLabelIgnore) {
        return true;
      }
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    return materials.every(function (material) {
      // Additive glows, beams and halos are light, not matter: text reads through them.
      return !material || material.visible === false || material.colorWrite === false || material.blending === 2
        || (material.transparent && Number(material.opacity) < LABEL_PLACEMENT.minOccluderOpacity);
    });
  }

  // -- Object legends (#1140) ---------------------------------------------------
  // The card a picked object (a building, a district, a station) shows on
  // hover or click is placed by the same rules in every analysis:
  //  - home just above the object's own top (objectLegendHome), not over the
  //    whole skyline or chart: it sits beside what it describes, and the
  //    viewer walking up to the object walks up to the card;
  //  - the placer's near ring only (OBJECT_LEGEND.candidates): covered, it
  //    steps aside by about its own size and never walks away to a far spot;
  //  - the pointer on the card holds it (placer.labelOnRay): a card does not
  //    catch the pointer, so a mouse, gaze or controller ray moving from the
  //    object up to its card would land on whatever stands behind and swap
  //    the card for one further back, or close it, as the viewer reached for it.
  //  - it is drawn over the scene (drawOverScene, #1140 follow-up): on its own
  //    roof, the neighbours between the viewer and it cut through the card
  //    and its buttons. Like a HUD, it paints after the city with no depth
  //    test, so no building ever covers it, and the placer does not move it
  //    for buildings (overScene) but only to part it from another label: it
  //    stays anchored. A pointer on the card takes it before any building
  //    (buttonOnRay), so what is seen on top is what is clicked.
  const OBJECT_LEGEND = Object.freeze({ gap: 0.05, candidates: 'near', rayMargin: 0.02, overScene: true, renderOrder: 1000 });

  /**
   * Home of an object's legend: over `top` (the object's top centre, in the
   * label's parent coordinates) by OBJECT_LEGEND.gap. options.lift adds to it
   * (half the card's height for a card whose origin is its centre); null
   * without a usable top.
   */
  function objectLegendHome(top, options) {
    if (!top || !Number.isFinite(top.x) || !Number.isFinite(top.y) || !Number.isFinite(top.z)) {
      return null;
    }
    const gap = options && Number.isFinite(options.gap) ? options.gap : OBJECT_LEGEND.gap;
    const lift = options && Number.isFinite(options.lift) ? options.lift : 0;
    return { x: top.x, y: top.y + gap + lift, z: top.z };
  }

  /** Puts a material in the overlay state, writing only what differs (a flip of `transparent` recompiles once). */
  function overlayMaterial(material) {
    if (!material) {
      return;
    }
    if (material.transparent !== true) {
      material.transparent = true;
      material.needsUpdate = true;
    }
    if (material.depthTest !== false) {
      material.depthTest = false;
    }
    if (material.depthWrite !== false) {
      material.depthWrite = false;
    }
  }

  function isEntityRoot(node) {
    return !!node?.el && node.el.object3D === node;
  }

  function drawNodeOverScene(node, order) {
    let next = order;
    if (node.isMesh || node.isLine || node.isPoints || node.isSprite) {
      node.renderOrder = next;
      next += 1;
      if (Array.isArray(node.material)) {
        node.material.forEach(overlayMaterial);
      } else {
        overlayMaterial(node.material);
      }
    }
    const children = node.children || [];
    // An entity's own meshes (its plane, its text) come before its child
    // entities: A-Frame adds them once the children have loaded, so the
    // order in `children` would draw a button's plane over its own label.
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < children.length; i += 1) {
        if (isEntityRoot(children[i]) === (pass === 1)) {
          next = drawNodeOverScene(children[i], next);
        }
      }
    }
    return next;
  }

  /**
   * Draws a card (an Object3D tree) over the scene: every mesh paints after
   * the scene (transparent queue, renderOrder from `base`, default
   * OBJECT_LEGEND.renderOrder) with no depth test, in the card's own order
   * (an entity's meshes, then its child entities in document order: back
   * to front), so no building between the viewer and the card cuts it. A
   * material component resets depthTest and transparent on each update, so
   * call it again after a card changes (cheap: it writes only what differs).
   * Returns the next free renderOrder.
   */
  function drawOverScene(object3D, base) {
    const order = Number.isFinite(base) ? base : OBJECT_LEGEND.renderOrder;
    return object3D ? drawNodeOverScene(object3D, order) : order;
  }

  /**
   * The first of `elements` (button entities) whose mesh a three.js
   * Raycaster's ray crosses, among those shown in the scene, or null. A card
   * drawn over the scene takes the pointer before any building: the click a
   * cursor delivers to the building in front of a button is the button's.
   */
  function buttonOnRay(raycaster, elements) {
    if (!raycaster?.intersectObject || !elements) {
      return null;
    }
    for (let i = 0; i < elements.length; i += 1) {
      const el = elements[i];
      const mesh = el?.getObject3D?.('mesh');
      if (!mesh || !isShownInScene(mesh)) {
        continue;
      }
      mesh.updateWorldMatrix?.(true, false);
      if (raycaster.intersectObject(mesh, false).length) {
        return el;
      }
    }
    return null;
  }

  /**
   * Where a ray (origin, direction) crosses a label's rectangle (labelWorldRect
   * of `width` x `height`), as a distance along the ray, or null when it
   * misses (grown by `margin` on each side). The rectangle stands upright
   * across its own right axis.
   */
  function labelRayHit(origin, direction, rect, width, height, margin) {
    const length = vlen(direction);
    if (!rect || !(length > 1e-9)) {
      return null;
    }
    const d = { x: direction.x / length, y: direction.y / length, z: direction.z / length };
    const normal = { x: -rect.right.z, y: 0, z: rect.right.x };
    const denom = vdot(d, normal);
    if (Math.abs(denom) < 1e-6) {
      return null;
    }
    const t = vdot(vsub(rect.center, origin), normal) / denom;
    if (!(t > 0)) {
      return null;
    }
    const offset = vsub({ x: origin.x + d.x * t, y: origin.y + d.y * t, z: origin.z + d.z * t }, rect.center);
    const pad = Number.isFinite(margin) ? margin : OBJECT_LEGEND.rayMargin;
    const across = Math.abs(offset.x * rect.right.x + offset.z * rect.right.z);
    return across <= width / 2 + pad && Math.abs(offset.y) <= height / 2 + pad ? t : null;
  }

  /**
   * createLabelPlacer(options) -> placer
   * options.camera(): the camera (default: the scene's), options.occluders():
   *   the Object3D roots whose meshes can cover a label, options.intervalMs,
   *   options.maxRays (per check, default 320), options.easeMs, options.budgetMs
   *   (per frame, default 2; Infinity checks in one go), options.now (the clock, ms).
   * A check is time-sliced (#675): it runs at most budgetMs per tick and
   *   resumes on the next one; its result is applied when it ends, the same
   *   placement a one-go check gives. Labels added or removed mid-check
   *   restart it; a home, size or refresh() change starts the next one.
   * placer.add(id, { el (an a-entity) or object3D, width, height (in the parent's units), pivot,
   *   priority, allowBelow, candidates ([[dx, dy]...] in label sizes, or 'near'
   *   to stay beside what it names), gap, facing ('viewer', the default, for a
   *   label that turns to the eye; 'fixed' for a plane that keeps its own
   *   orientation, measured from its world matrix), overScene (a card drawn over
   *   the scene, drawOverScene: no rays, it moves only off another label), onPlace(localPosition) })
   * Each check passes the camera's viewport to the solver, so labels that only
   *   meet off screen do not move.
   * placer.setHome(id, {x, y, z}) in the label's parent coordinates: the label
   *   is drawn at home plus the offset the engine chose (call it instead of
   *   setting the position yourself); placer.positionOf(id) -> where it is drawn;
   * placer.setSize(id, width, height);
   * placer.remove(id); placer.tick(timeMs, dtMs) every frame (cheap: eases;
   *   a check every intervalMs); placer.refresh() checks on the next tick;
   * placer.settle() runs a whole check now (harnesses); placer.stats();
   * placer.snapshot() -> [{ id, dx, dy, clear, blocked, overlaps }];
   * placer.labelOnRay(origin, direction, ids) -> { id, distance } of the
   *   nearest shown label (among `ids` when given) whose drawn rectangle a
   *   world-space ray crosses, or null: a pointer on a card (#1140).
   */
  function createLabelPlacer(options) {
    const opts = options || {};
    const T = root.THREE || root.AFRAME?.THREE;
    const entries = new Map();
    const labelRoots = new Set();
    const interval = Number.isFinite(opts.intervalMs) ? opts.intervalMs : LABEL_PLACEMENT.intervalMs;
    const easeMs = Number.isFinite(opts.easeMs) ? opts.easeMs : LABEL_PLACEMENT.easeMs;
    let lastCheck = -Infinity;
    let dirty = true;
    let raycaster = null;
    let hits = [];
    let scratch = null;
    // Time slicing (#675): the pass in flight, if any, and how many passes in a row were dropped.
    const budgetMs = Number.isFinite(opts.budgetMs) || opts.budgetMs === Infinity ? opts.budgetMs : LABEL_PLACEMENT.budgetMs;
    const clock = typeof opts.now === 'function' ? opts.now
      : (root.performance && typeof root.performance.now === 'function' ? function () { return root.performance.now(); } : Date.now);
    let pass = null;
    let restarts = 0;
    const stats = { passes: 0, restarts: 0, lastSlices: 0 };

    function camera() {
      return typeof opts.camera === 'function' ? opts.camera() : doc()?.querySelector?.('a-scene')?.camera;
    }

    function occluderRoots() {
      const list = typeof opts.occluders === 'function' ? opts.occluders() : opts.occluders;
      return (Array.isArray(list) ? list : [list]).filter(Boolean);
    }

    /**
     * The meshes that can cover a label, gathered once per check: what
     * ignoredOccluder would discard for every hit (hidden subtrees, the labels
     * themselves, lines, glows, see-through materials) is never ray-tested.
     * Visibility and materials do not change while a check runs, so a ray
     * finds the same blocker it found when every object was tested (#621).
     */
    function collectOccluders(roots) {
      const list = [];
      function hiddenAbove(node) {
        for (let up = node.parent; up; up = up.parent) {
          if (up.visible === false || labelRoots.has(up) || up.userData?.codexrLabelIgnore) {
            return true;
          }
        }
        return false;
      }
      function visit(node) {
        if (node.visible === false || labelRoots.has(node) || node.userData?.codexrLabelIgnore) {
          return;
        }
        if (typeof node.raycast === 'function' && !ignoredOccluder(node, labelRoots)) {
          list.push(node);
        }
        const children = node.children || [];
        for (let i = 0; i < children.length; i += 1) {
          visit(children[i]);
        }
      }
      roots.forEach(function (rootObject) {
        if (rootObject && !hiddenAbove(rootObject)) {
          visit(rootObject);
        }
      });
      return list;
    }

    /**
     * World bounding sphere of a plain mesh, as Mesh.raycast computes it, or
     * null when three's own test should run (instanced, skinned, batched or
     * custom raycast objects).
     */
    function meshWorldSphere(object, reuse) {
      if (!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh || object.isBatchedMesh
        || object.raycast !== T.Mesh?.prototype?.raycast || !object.geometry || !T.Sphere) {
        return null;
      }
      // A sphere three has not computed yet is left to three: computing it
      // here would touch geometries the renderer never bounds (and log
      // three's NaN warning for scratch buffers).
      const geometry = object.geometry;
      if (!geometry.boundingSphere || !Number.isFinite(geometry.boundingSphere.radius)) {
        return null;
      }
      return (reuse || new T.Sphere()).copy(geometry.boundingSphere).applyMatrix4(object.matrixWorld);
    }

    /**
     * True when the segment from `origin` along the unit `direction` up to
     * `far` cannot touch the sphere: Mesh.raycast would return at its own
     * sphere test (it uses the same sphere and a shorter ray).
     */
    function sphereOffRay(origin, direction, far, sphere) {
      const c = sphere.center;
      const vx = c.x - origin.x;
      const vy = c.y - origin.y;
      const vz = c.z - origin.z;
      const reach = sphere.radius * 1.0001 + 1e-6;
      const toCentreSq = vx * vx + vy * vy + vz * vz;
      if (toCentreSq <= reach * reach) {
        return false;
      }
      if (Math.sqrt(toCentreSq) - reach > far) {
        return true;
      }
      const along = vx * direction.x + vy * direction.y + vz * direction.z;
      return along <= 0 || toCentreSq - along * along > reach * reach;
    }

    /**
     * The ray test of one pass. The meshes that can cover a label are
     * gathered once per pass; their world spheres are refreshed once per
     * slice (`newSlice()`), so a mesh that moved between two slices of the
     * same pass is culled where it is now, as Mesh.raycast itself sees it.
     */
    function blockedBy(roots) {
      let occluders = null;
      // One sphere per mesh, refreshed in place the first time a slice tests
      // that mesh (lazily, so a slice that stops early on its budget, or a ray
      // blocked by the first mesh, never pays for the rest), and allocated
      // once per pass instead of once per mesh per slice.
      const spheres = [];
      const pool = [];
      const freshIn = [];
      let slice = 0;
      const test = function (eye, point) {
        const dx = point.x - eye.x; const dy = point.y - eye.y; const dz = point.z - eye.z;
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (distance < 1e-4) {
          return false;
        }
        raycaster.ray.origin.set(eye.x, eye.y, eye.z);
        raycaster.ray.direction.set(dx / distance, dy / distance, dz / distance);
        raycaster.near = 0;
        raycaster.far = distance - 0.005;
        if (!occluders) {
          occluders = collectOccluders(roots);
        }
        const origin = raycaster.ray.origin;
        const direction = raycaster.ray.direction;
        for (let r = 0; r < occluders.length; r += 1) {
          const object = occluders[r];
          // Raycaster.intersectObject's own layer test, kept.
          if (object.layers && !object.layers.test(raycaster.layers)) {
            continue;
          }
          if (freshIn[r] !== slice) {
            // Same sphere as before for the whole slice: matrices do not move within one tick.
            freshIn[r] = slice;
            spheres[r] = meshWorldSphere(object, pool[r]);
            if (spheres[r]) { pool[r] = spheres[r]; }
          }
          if (spheres[r] && sphereOffRay(origin, direction, raycaster.far, spheres[r])) {
            continue;
          }
          hits.length = 0;
          object.raycast(raycaster, hits);
          for (let i = 0; i < hits.length; i += 1) {
            if (!ignoredOccluder(hits[i].object, labelRoots)) {
              return true;
            }
          }
        }
        return false;
      };
      test.newSlice = function () { slice += 1; };
      return test;
    }

    function parentOf(entry) {
      return entry.object3D?.parent || null;
    }

    function worldScale(entry) {
      const parent = parentOf(entry);
      if (!parent?.getWorldScale) {
        return 1;
      }
      const s = parent.getWorldScale(scratch.scale);
      return (Math.abs(s.x) + Math.abs(s.y)) / 2 || 1;
    }

    /** A 'fixed' label's own right axis, flat, from its world matrix; null for a label that faces the viewer. */
    function fixedRightOf(entry) {
      if (entry.facing !== 'fixed' || !entry.object3D?.matrixWorld) {
        return null;
      }
      entry.object3D.updateWorldMatrix?.(true, false);
      const axis = new T.Vector3().setFromMatrixColumn(entry.object3D.matrixWorld, 0);
      const flat = Math.hypot(axis.x, axis.z);
      return flat > 1e-6 ? { x: axis.x / flat, y: 0, z: axis.z / flat } : null;
    }

    function apply(entry) {
      if (!entry.home || !entry.object3D) {
        return;
      }
      const x = entry.home.x + entry.offset.x;
      const y = entry.home.y + entry.offset.y;
      const z = entry.home.z + entry.offset.z;
      const last = entry.applied;
      if (last && Math.abs(last.x - x) + Math.abs(last.y - y) + Math.abs(last.z - z) < 1e-6) {
        return;
      }
      entry.applied = { x: x, y: y, z: z };
      // Through the entity when there is one, so its position component agrees.
      if (entry.el?.setAttribute) {
        entry.el.setAttribute('position', { x: x, y: y, z: z });
      } else {
        entry.object3D.position.set(x, y, z);
      }
      if (typeof entry.onPlace === 'function') {
        entry.onPlace({ x: x, y: y, z: z });
      }
    }

    /**
     * Starts a pass (#675): the camera, the viewport and every label's home
     * and size are read now, once; the solve then runs in slices over the
     * next ticks against that snapshot. Null when no label is shown.
     */
    function beginPass(cam) {
      const parentItems = [];
      cam.updateMatrixWorld?.();
      const eye = cam.getWorldPosition(new T.Vector3());
      const forward = cam.getWorldDirection(new T.Vector3());
      entries.forEach(function (entry, id) {
        const parent = parentOf(entry);
        if (!entry.home || !parent || !isShownInScene(entry.object3D)) {
          return;
        }
        parent.updateWorldMatrix?.(true, false);
        const home = parent.localToWorld(new T.Vector3(entry.home.x, entry.home.y, entry.home.z));
        const scale = worldScale(entry);
        const current = entry.placed || { dx: 0, dy: 0 };
        const right = fixedRightOf(entry);
        parentItems.push({
          id: id, home: home, width: entry.width * scale, height: entry.height * scale, pivot: entry.pivot, right: right,
          priority: entry.priority, allowBelow: entry.allowBelow, candidates: entry.candidates, overScene: entry.overScene,
          gap: (Number.isFinite(entry.gap) ? entry.gap : 0.02) * scale, current: current,
        });
      });
      if (!parentItems.length) {
        return null;
      }
      const roots = occluderRoots();
      // The viewport in tan units: labels that only meet off screen do not clash.
      // In a headset the camera's fov/aspect describe the desktop canvas, not
      // the eyes: read the projection three.js copied from the XR camera.
      const presenting = sceneElement()?.renderer?.xr?.isPresenting === true;
      const xrView = presenting ? labelViewFromProjection(cam.projectionMatrix?.elements) : null;
      const tanY = Number.isFinite(cam.fov) ? Math.tan(cam.fov * Math.PI / 360) / (cam.zoom || 1) : null;
      const view = xrView || (tanY && Number.isFinite(cam.aspect) ? { x: tanY * cam.aspect, y: tanY } : null);
      const isBlocked = roots.length ? blockedBy(roots) : null;
      const homes = new Map();
      parentItems.forEach(function (item) { homes.set(item.id, item.home); });
      return {
        homes: homes, isBlocked: isBlocked, slices: 0,
        solve: createLabelSolve(parentItems, {
          eye: eye, forward: forward, view: view, maxRays: Number.isFinite(opts.maxRays) ? opts.maxRays : 320, isBlocked: isBlocked,
        }),
      };
    }

    /**
     * Applies a finished pass. The offset is taken between the spot and the
     * home as both were in world space when the pass began, then turned into
     * the parent's frame as it is now: a label whose parent travelled while
     * the pass ran (a UFO's name tag) keeps the offset, not the old place.
     */
    function finishPass(done) {
      done.solve.results.forEach(function (result) {
        const entry = entries.get(result.id);
        const parent = entry && parentOf(entry);
        if (!parent || !entry.home) {
          return;
        }
        const home = done.homes.get(result.id);
        const local = parent.worldToLocal(new T.Vector3(result.x, result.y, result.z));
        const localHome = parent.worldToLocal(new T.Vector3(home.x, home.y, home.z));
        entry.placed = { dx: result.dx, dy: result.dy };
        entry.status = result;
        entry.target = { x: local.x - localHome.x, y: local.y - localHome.y, z: local.z - localHome.z };
      });
      stats.passes += 1;
      stats.lastSlices = done.slices;
    }

    /** Runs the pass for at most `budget` ms (Infinity: to its end); true once it is finished and applied. */
    function runPass(budget) {
      const started = clock();
      pass.slices += 1;
      pass.isBlocked?.newSlice?.();
      const finished = pass.solve.step(Number.isFinite(budget) ? function () { return clock() - started >= budget; } : null);
      if (finished) {
        const done = pass;
        pass = null;
        restarts = 0;
        finishPass(done);
      }
      return finished;
    }

    /** Labels came or went: the pass in flight is dropped and the next tick starts a fresh one. */
    function invalidate() {
      dirty = true;
      if (pass && restarts < LABEL_PLACEMENT.maxRestarts) {
        pass = null;
        restarts += 1;
        stats.restarts += 1;
      }
    }

    /** Begins a pass from the scene's camera; false when there is no camera yet. */
    function startPass() {
      const cam = camera();
      if (!cam?.getWorldPosition) {
        return false;
      }
      raycaster = raycaster || new T.Raycaster();
      raycaster.camera = cam;
      scratch = scratch || { scale: new T.Vector3() };
      dirty = false;
      pass = beginPass(cam);
      return true;
    }

    function ease(entry, dt) {
      const target = entry.target || { x: 0, y: 0, z: 0 };
      const o = entry.offset;
      const dx = target.x - o.x; const dy = target.y - o.y; const dz = target.z - o.z;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-5) {
        return false;
      }
      const k = easeMs > 0 && Number.isFinite(dt) ? Math.min(1, dt / easeMs * 2.2) : 1;
      if (k >= 1 || Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-3) {
        o.x = target.x; o.y = target.y; o.z = target.z;
      } else {
        o.x += dx * k; o.y += dy * k; o.z += dz * k;
      }
      return true;
    }

    const placer = {
      add(id, spec) {
        const s = spec || {};
        const object3D = s.object3D || s.el?.object3D || null;
        const el = s.el || null;
        const previous = entries.get(id);
        if (previous?.object3D) {
          labelRoots.delete(previous.object3D);
        }
        const entry = {
          object3D: object3D, el: el, width: Number(s.width) || 0.1, height: Number(s.height) || 0.05,
          pivot: s.pivot || { x: 0.5, y: 0.5 }, priority: Number(s.priority) || 0, allowBelow: !!s.allowBelow,
          candidates: s.candidates || null, gap: s.gap, onPlace: s.onPlace || null, facing: s.facing === 'fixed' ? 'fixed' : 'viewer',
          overScene: !!s.overScene,
          home: previous?.home || null, offset: previous?.offset || { x: 0, y: 0, z: 0 },
          target: previous?.target || null, placed: previous?.placed || null, status: previous?.status || null,
        };
        entries.set(id, entry);
        if (object3D) {
          labelRoots.add(object3D);
        }
        invalidate();
        return placer;
      },
      has(id) { return entries.has(id); },
      /** The candidates a label was added with (null: the default ring). */
      candidatesOf(id) { return entries.get(id)?.candidates || null; },
      remove(id) {
        const entry = entries.get(id);
        if (entry?.object3D) {
          labelRoots.delete(entry.object3D);
        }
        if (entries.delete(id)) {
          invalidate();
        }
      },
      setHome(id, home) {
        const entry = entries.get(id);
        if (!entry || !home) {
          return;
        }
        const moved = !entry.home || Math.abs(entry.home.x - home.x) + Math.abs(entry.home.y - home.y) + Math.abs(entry.home.z - home.z) > 0.05;
        entry.home = { x: Number(home.x) || 0, y: Number(home.y) || 0, z: Number(home.z) || 0 };
        // A jump (a legend moving to another building) is checked on the next
        // tick; a label that drifts with what it follows waits for the interval.
        if (moved) {
          dirty = true;
        }
        apply(entry);
      },
      setSize(id, width, height) {
        const entry = entries.get(id);
        if (!entry) {
          return;
        }
        if (Math.abs(entry.width - width) > 1e-4 || Math.abs(entry.height - height) > 1e-4) {
          dirty = true;
        }
        entry.width = Number(width) || entry.width;
        entry.height = Number(height) || entry.height;
      },
      refresh() { dirty = true; },
      /**
       * Runs a whole check now, in one go, from the current state (a pass in
       * flight is dropped): for harnesses and one-off jumps that must read
       * the result at once. tick() then eases toward it as usual.
       */
      settle() {
        pass = null;
        if (T?.Vector3 && entries.size && startPass()) {
          runPass(Infinity);
        }
      },
      /** Slicing counters: passes finished, passes dropped, slices of the last pass, and whether one is in flight. */
      stats() { return { passes: stats.passes, restarts: stats.restarts, lastSlices: stats.lastSlices, running: !!pass }; },
      positionOf(id) {
        const applied = entries.get(id)?.applied;
        return applied ? { x: applied.x, y: applied.y, z: applied.z } : null;
      },
      tick(timeMs, dtMs) {
        if (!T?.Vector3 || !entries.size) {
          pass = null;
          return;
        }
        const now = Number(timeMs) || 0;
        // A change (dirty) while a pass runs waits for that pass: it starts
        // the next one as soon as this one ends. Only labels coming or going
        // drop the pass in flight (invalidate).
        if (!pass && (dirty || now - lastCheck >= interval || now < lastCheck)) {
          if (startPass()) {
            lastCheck = now;
          }
        }
        if (pass) {
          runPass(budgetMs);
        }
        const dt = Number.isFinite(dtMs) ? dtMs : 16;
        entries.forEach(function (entry) {
          ease(entry, dt);
          apply(entry);
        });
      },
      labelOnRay(origin, direction, ids) {
        if (!T?.Vector3 || !origin || !direction) {
          return null;
        }
        scratch = scratch || { scale: new T.Vector3() };
        // Labels turn to the camera: their rectangles are measured from it (the ray may leave a hand).
        const cam = camera();
        const eye = cam?.getWorldPosition ? cam.getWorldPosition(new T.Vector3()) : origin;
        let best = null;
        entries.forEach(function (entry, id) {
          const parent = parentOf(entry);
          if ((ids && ids.indexOf(id) === -1) || !entry.applied || !parent || !isShownInScene(entry.object3D)) {
            return;
          }
          parent.updateWorldMatrix?.(true, false);
          const at = parent.localToWorld(new T.Vector3(entry.applied.x, entry.applied.y, entry.applied.z));
          const scale = worldScale(entry);
          const rect = labelWorldRect(eye, at, entry.width * scale, entry.height * scale, entry.pivot, fixedRightOf(entry));
          const t = labelRayHit(origin, direction, rect, entry.width * scale, entry.height * scale);
          if (t !== null && (!best || t < best.distance)) {
            best = { id: id, distance: t };
          }
        });
        return best;
      },
      snapshot() {
        const out = [];
        entries.forEach(function (entry, id) {
          const status = entry.status || {};
          out.push({ id: id, dx: entry.placed?.dx || 0, dy: entry.placed?.dy || 0, clear: status.clear !== false, blocked: status.blocked || 0, overlaps: status.overlaps || 0 });
        });
        return out;
      },
      dispose() {
        pass = null;
        entries.clear();
        labelRoots.clear();
        hits = [];
      },
    };
    return placer;
  }

  // ---- Camera flight (#635, docs/xr/fly-to.md) ----------------------------
  // One desktop camera mover shared by every "take me there" in Code-XR: the
  // Agent Flow Director (#620) drives it every frame, and flyCameraTo() uses
  // it for the one-shot "fly to" of voice "focus on", the architecture-smells
  // list, the forecast top 10 and the evolution anomaly list. The flight is
  // an eased arc; the orientation is written into look-controls' pitch/yaw
  // objects so the viewer's next drag continues from the new view without a
  // jump. Any input of the viewer's own (a movement key, the wheel, a drag,
  // or anything else that moved the rig) hands the camera back at once. Never
  // in an immersive session (the headset owns the head pose there), and a cut
  // instead of a flight under reduced motion. Nothing allocates per frame.

  const FLIGHT_EPSILON = 1e-4;
  const FLIGHT_FOLLOW_MS = 420;
  // What counts as the viewer taking the camera (watchViewerTakeover).
  const VIEWER_DRAG_PX = 4;
  const VIEWER_MOVE_KEYS = { w: 1, a: 1, s: 1, d: 1, q: 1, e: 1, arrowup: 1, arrowdown: 1, arrowleft: 1, arrowright: 1, pageup: 1, pagedown: 1 };

  function flightThree() { return root.AFRAME?.THREE || root.THREE || null; }
  function flightNow() { return root.performance?.now ? root.performance.now() : Date.now(); }

  /** Smooth start and stop, 0..1 -> 0..1 (cubic in-out). */
  function cameraFlightEase(t) {
    const x = Math.max(0, Math.min(1, Number(t) || 0));
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  /** How long a flight of `distance` metres takes (ms): longer for farther, 900..2400. */
  function cameraFlightMs(distance) {
    return Math.max(900, Math.min(2400, 700 + Math.max(0, Number(distance) || 0) * 450));
  }

  function newPose() { return { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 }; }

  function copyFlightPose(to, from) {
    to.px = from.px; to.py = from.py; to.pz = from.pz;
    to.tx = from.tx; to.ty = from.ty; to.tz = from.tz;
    return to;
  }

  /**
   * Pure framing maths: where a camera should stand to frame an axis-aligned
   * box, written into `out` ({ px, py, pz, tx, ty, tz }, the same space as
   * the box). It aims at the box's centre from `elevation` radians above the
   * horizon, keeping the viewer's current heading (it comes in from the side
   * the viewer is already on instead of swinging round the target), at the
   * distance where the box's bounding sphere fills `1 / margin` of the
   * narrower field of view, clamped to [minDistance, maxDistance].
   * Options: fov (vertical degrees, 80), aspect (16/9), margin (2),
   * elevation (0.6), minDistance (1.2), maxDistance (14), minRadius (0.12),
   * minY (none: lowest camera height).
   */
  function frameBoundsPose(bounds, eye, options, out) {
    const o = options || {};
    const target = out || newPose();
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const sx = Math.max(0, bounds.maxX - bounds.minX);
    const sy = Math.max(0, bounds.maxY - bounds.minY);
    const sz = Math.max(0, bounds.maxZ - bounds.minZ);
    const radius = Math.max(Number.isFinite(o.minRadius) ? o.minRadius : 0.12, 0.5 * Math.sqrt(sx * sx + sy * sy + sz * sz));
    const halfV = ((Number(o.fov) > 0 ? Number(o.fov) : 80) * Math.PI) / 360;
    const aspect = Number(o.aspect) > 0 ? Number(o.aspect) : 16 / 9;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    const half = Math.min(halfV, halfH);
    const margin = Number(o.margin) > 0 ? Number(o.margin) : 2;
    const minDistance = Number.isFinite(o.minDistance) ? o.minDistance : 1.2;
    const maxDistance = Number.isFinite(o.maxDistance) ? o.maxDistance : 14;
    const distance = Math.max(minDistance, Math.min(maxDistance, (radius * margin) / Math.sin(half)));
    const elevation = Math.max(0, Math.min(1.4, Number.isFinite(o.elevation) ? o.elevation : 0.6));
    let hx = eye ? eye.x - cx : 0;
    let hz = eye ? eye.z - cz : 1;
    let length = Math.sqrt(hx * hx + hz * hz);
    if (length < 1e-6) { hx = 0; hz = 1; length = 1; }
    const flat = Math.cos(elevation) * distance;
    target.tx = cx; target.ty = cy; target.tz = cz;
    target.px = cx + (hx / length) * flat;
    target.py = cy + Math.sin(elevation) * distance;
    target.pz = cz + (hz / length) * flat;
    if (Number.isFinite(o.minY) && target.py < o.minY) { target.py = o.minY; }
    return target;
  }

  /** A THREE.Box3 (or any { min, max }) as plain bounds, or null when empty. */
  function boundsFromBox(box) {
    if (!box?.min || !box?.max || box.isEmpty?.() || !(box.max.x >= box.min.x)) { return null; }
    return { minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z };
  }

  /** World bounds of several Object3Ds (or entities) together, or null. */
  function worldBoundsOf(objects) {
    const T = flightThree();
    if (!T?.Box3) { return null; }
    const box = new T.Box3();
    (objects || []).forEach(function (item) {
      const object = item?.object3D || item;
      if (object?.isObject3D) {
        object.updateMatrixWorld?.(true);
        box.expandByObject(object);
      }
    });
    return boundsFromBox(box);
  }

  function sceneElement() { return doc()?.querySelector?.('a-scene') || null; }

  function isImmersiveScene(scene) {
    const el = scene || sceneElement();
    return el?.is?.('vr-mode') === true || el?.is?.('ar-mode') === true || el?.renderer?.xr?.isPresenting === true;
  }

  /**
   * The WebXR session presenting `scene`, when it can schedule frames.
   * A-Frame assigns sceneEl.xrSession before emitting enter-vr; three.js
   * keeps its own copy on renderer.xr.
   */
  function presentingXrSession(scene) {
    const el = scene || sceneElement();
    let session = el?.xrSession || null;
    if (!session && el?.renderer?.xr?.isPresenting === true) {
      try { session = el.renderer.xr.getSession?.() || null; } catch { session = null; }
    }
    return session && typeof session.requestAnimationFrame === 'function' ? session : null;
  }

  const SCENE_FRAME_TIMEOUT_MS = 50;

  /**
   * Runs `callback(time)` once, on the next frame the scene actually draws.
   * A standalone headset (Quest Browser) does not fire
   * window.requestAnimationFrame while an immersive session is presenting:
   * only the session's own frame loop runs. So the session's rAF is used when
   * one is presenting, the window's always, and a short timer (default 50 ms)
   * races both so the callback can never hang (hidden tab, a session that
   * ended with the request pending). Whichever comes first wins; the others
   * are cancelled. Returns a cancel function. Every runtime that waits for a
   * frame goes through this (or, in the self-contained DOM-scene runtimes, a
   * local copy); test/analysis/sceneFrame.test.cjs fails on a bare
   * requestAnimationFrame elsewhere.
   */
  function requestSceneFrame(scene, callback, options) {
    if (typeof callback !== 'function') { return function () {}; }
    const timeoutMs = Number.isFinite(options?.timeoutMs) ? Math.max(0, options.timeoutMs) : SCENE_FRAME_TIMEOUT_MS;
    const session = presentingXrSession(scene);
    let done = false;
    let sessionHandle = null;
    let windowHandle = null;
    let timer = null;
    function cancelPending() {
      if (sessionHandle !== null) { try { session.cancelAnimationFrame?.(sessionHandle); } catch { /* session ended */ } }
      if (windowHandle !== null) { root.cancelAnimationFrame?.(windowHandle); }
      if (timer !== null) { root.clearTimeout?.(timer); }
      sessionHandle = windowHandle = timer = null;
    }
    function fire(time) {
      if (done) { return; }
      done = true;
      cancelPending();
      callback(Number.isFinite(time) ? time : flightNow());
    }
    if (session) {
      try { sessionHandle = session.requestAnimationFrame(function (time) { fire(time); }); } catch { sessionHandle = null; }
    }
    if (typeof root.requestAnimationFrame === 'function') {
      windowHandle = root.requestAnimationFrame(function (time) { fire(time); });
    }
    if (typeof root.setTimeout === 'function') {
      timer = root.setTimeout(function () { fire(flightNow()); }, timeoutMs);
    }
    return function cancelSceneFrame() {
      if (done) { return; }
      done = true;
      cancelPending();
    };
  }

  /** Promise form of requestSceneFrame: resolves with the frame time. */
  function nextSceneFrame(scene, options) {
    return new Promise(function (resolve) { requestSceneFrame(scene, resolve, options); });
  }

  // #934: the host's "Reduce motion" (the Code-XR IDE's Settings > Appearance;
  // VS Code offers none, so its scenes follow the OS alone). The core writes it
  // into the scene's preferences as `motion.reduce` (fresh on every load) and
  // the IDE sends `scene-preferences` to the room when it changes. On, the
  // scene behaves as if the OS asked for reduced motion; off or missing, the
  // OS query decides, as before.
  const SCENE_PREFERENCES_ID = 'codexr-scene-preferences';
  const SCENE_PREFERENCES_MESSAGE = 'scene-preferences';
  const REDUCE_MOTION_ATTRIBUTE = 'data-codexr-reduce-motion';
  const motionState = { host: null, query: undefined, listeners: new Set(), last: null, registered: false };

  function hostReducedMotionOf(payload) {
    return !!(payload && typeof payload === 'object' && payload.motion && payload.motion.reduce === true);
  }

  /** The host's preferences as the page was served with them; null without them. */
  function embeddedScenePreferences() {
    try {
      const node = doc()?.getElementById?.(SCENE_PREFERENCES_ID);
      const text = node ? String(node.textContent || '').trim() : '';
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  const preferenceListeners = new Set();

  /** #1168: calls `listener(payload)` whenever the host's preferences change in this open scene; returns the unsubscribe. */
  function onScenePreferencesChange(listener) {
    preferenceListeners.add(listener);
    registerScenePreferencesMessage(0);
    return function () { preferenceListeners.delete(listener); };
  }

  // #1215: what the person clicks (a building, a function's floor, a record)
  // goes to the server of this computer, which keeps the last one for the
  // person's AI chat (get_scene_selection). Only from a page of this computer
  // (askHost), never a guest's, and never while the host's settings turn
  // `agentData.sceneSelection` off. The same selection twice in a row is sent once.
  const SCENE_SELECTION_MESSAGE = 'scene-selection';
  const selectionState = { preferences: null, last: null };

  function sceneSelectionAllowed() {
    const preferences = selectionState.preferences || embeddedScenePreferences();
    return !(preferences && preferences.agentData && preferences.agentData.sceneSelection === false);
  }

  /** `target` is { path, line?, function?, view? }, the path as the scene's editor targets carry it. */
  function reportSceneSelection(target) {
    if (!target || typeof target.path !== 'string' || !target.path || hostRoute('reportSceneSelection') === null) { return false; }
    // From now on a change of the host's settings reaches this page too.
    registerScenePreferencesMessage(0);
    if (!sceneSelectionAllowed()) { return false; }
    const payload = { path: target.path, view: typeof target.view === 'string' ? target.view : 'city' };
    if (Number.isInteger(target.line) && target.line > 0) { payload.line = target.line; }
    if (typeof target.function === 'string' && target.function) { payload.function = target.function; }
    const key = JSON.stringify(payload);
    if (key === selectionState.last) { return true; }
    const sent = askHost('reportSceneSelection', SCENE_SELECTION_MESSAGE, payload);
    if (sent) { selectionState.last = key; }
    return sent;
  }

  function osReducedMotion() {
    try {
      if (motionState.query === undefined) {
        motionState.query = root.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
        motionState.query?.addEventListener?.('change', notifyReducedMotion);
      }
      return !!motionState.query?.matches;
    } catch {
      return false;
    }
  }

  function hostReducedMotion() {
    if (motionState.host === null) {
      motionState.host = hostReducedMotionOf(embeddedScenePreferences());
      mirrorReducedMotionAttribute();
    }
    return motionState.host;
  }

  /** Reduced motion is in force: the host asked for it (#934), or the viewer's OS did. */
  function prefersReducedMotion() {
    return hostReducedMotion() || osReducedMotion();
  }

  /** `html[data-codexr-reduce-motion]` while the host asks for it, for the scene's CSS (the OS has its media query). */
  function mirrorReducedMotionAttribute() {
    const element = doc()?.documentElement;
    if (!element?.setAttribute) { return; }
    if (motionState.host) { element.setAttribute(REDUCE_MOTION_ATTRIBUTE, ''); } else { element.removeAttribute?.(REDUCE_MOTION_ATTRIBUTE); }
  }

  function notifyReducedMotion() {
    const reduced = prefersReducedMotion();
    if (reduced === motionState.last) { return; }
    motionState.last = reduced;
    motionState.listeners.forEach(function (listener) {
      try { listener(reduced); } catch (error) { root.console?.error?.('[CodeXR] A reduced-motion listener failed:', error); }
    });
  }

  /** The host's preference changed (the room's `scene-preferences`, or a test). */
  function setHostReducedMotion(reduce) {
    hostReducedMotion();
    motionState.host = reduce === true;
    mirrorReducedMotionAttribute();
    notifyReducedMotion();
  }

  /** Calls `listener(reduced)` whenever reduced motion turns on or off; returns the unsubscribe. */
  function onReducedMotionChange(listener) {
    if (typeof listener !== 'function') { return function () {}; }
    if (motionState.last === null) { motionState.last = prefersReducedMotion(); }
    motionState.listeners.add(listener);
    registerScenePreferencesMessage(0);
    return function () { motionState.listeners.delete(listener); };
  }

  // The collaboration client can load after this runtime, and an offline export never has one.
  function registerScenePreferencesMessage(attempt) {
    if (motionState.registered) { return; }
    const client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (typeof client?.onMessage !== 'function') {
      if (attempt < 60) { root.setTimeout?.(function () { registerScenePreferencesMessage(attempt + 1); }, attempt < 30 ? 100 : 1000)?.unref?.(); }
      return;
    }
    motionState.registered = true;
    client.onMessage(SCENE_PREFERENCES_MESSAGE, function (message) {
      if (message?.payload && typeof message.payload === 'object') { selectionState.preferences = message.payload; }
      setHostReducedMotion(hostReducedMotionOf(message?.payload));
      preferenceListeners.forEach(function (listener) {
        try { listener(message?.payload || null); } catch (error) { root.console?.error?.('[CodeXR] A scene preferences listener failed:', error); }
      });
    });
  }

  /** The camera entity, the entity a mover moves (its rig, or itself) and its look-controls when they drive it. */
  function cameraRig(scene) {
    const el = scene || sceneElement();
    const head = el?.camera?.el || doc()?.querySelector?.('[camera]') || null;
    if (!head?.object3D) { return null; }
    const parent = head.parentEl && head.parentEl !== el && head.parentEl.object3D ? head.parentEl : null;
    const look = head.components?.['look-controls'];
    const lookOn = !!(look?.pitchObject && look?.yawObject && look.data?.enabled !== false);
    return { head: head, body: parent || head, look: lookOn ? look : null };
  }

  /**
   * A camera mover: current / departure / goal poses (in the space of an
   * optional Object3D, world space without one), an eased arc flight between
   * them, a soft follow of a goal that keeps moving, and the bookkeeping that
   * tells its own writes from the viewer's. Options: ease(t), flightMs(d),
   * followMs. Allocates its two scratch vectors once.
   */
  function createCameraMover(options) {
    const o = options || {};
    const ease = typeof o.ease === 'function' ? o.ease : cameraFlightEase;
    const flightMs = typeof o.flightMs === 'function' ? o.flightMs : cameraFlightMs;
    const followMs = Number(o.followMs) > 0 ? Number(o.followMs) : FLIGHT_FOLLOW_MS;
    let vecA = null;
    let vecB = null;
    const mover = {
      cur: newPose(),
      from: newPose(),
      goal: newPose(),
      flight: { t: 1, ms: 0, lift: 0, arc: 0 },
      // What the mover last wrote, to tell its own moves from the viewer's.
      written: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, valid: false },
      moves: 0
    };

    function vectors() {
      const T = flightThree();
      if (!vecA && T?.Vector3) {
        vecA = new T.Vector3();
        vecB = new T.Vector3();
      }
      return !!vecA;
    }

    /** Reads the camera's current world pose into cur (in `space`), so a flight leaves from where the viewer is. */
    mover.read = function (rig, space) {
      if (!rig || !vectors()) { return false; }
      const camera = rig.head.object3D;
      camera.updateMatrixWorld?.(true);
      camera.getWorldPosition(vecA);
      camera.getWorldDirection(vecB);
      // getWorldDirection is the camera's +z; it looks down -z.
      vecB.multiplyScalar(-2).add(vecA);
      if (space) {
        space.updateMatrixWorld?.(true);
        space.worldToLocal(vecA);
        space.worldToLocal(vecB);
      }
      const cur = mover.cur;
      cur.px = vecA.x; cur.py = vecA.y; cur.pz = vecA.z;
      cur.tx = vecB.x; cur.ty = vecB.y; cur.tz = vecB.z;
      return true;
    };

    /** Writes cur onto the rig (position) and the look-controls or the rig (orientation). */
    mover.apply = function (rig, space) {
      if (!rig || !vectors()) { return false; }
      const a = vecA;
      const b = vecB;
      const cur = mover.cur;
      const written = mover.written;
      a.set(cur.px, cur.py + mover.flight.lift, cur.pz);
      b.set(cur.tx, cur.ty, cur.tz);
      if (space) {
        space.updateMatrixWorld?.(true);
        space.localToWorld(a);
        space.localToWorld(b);
      }
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.max(-1.45, Math.min(1.45, Math.atan2(dy, Math.sqrt(dx * dx + dz * dz))));
      const body = rig.body.object3D;
      const head = rig.head.object3D;
      if (rig.look) {
        // The rig keeps its own (yaw-only) turn; look-controls carry the rest,
        // so handing back is seamless: the viewer's next drag starts here.
        // A rig tilted by hand (rotation="-16 8 0") would tilt the whole
        // view: only its yaw stays, look-controls carry the pitch.
        if (rig.body !== rig.head && (body.rotation.x !== 0 || body.rotation.z !== 0)) {
          body.rotation.x = 0;
          body.rotation.z = 0;
        }
        const lookYaw = yaw - (rig.body === rig.head ? 0 : body.rotation.y);
        rig.look.pitchObject.rotation.x = pitch;
        rig.look.yawObject.rotation.y = lookYaw;
        head.rotation.x = pitch;
        head.rotation.y = lookYaw;
        written.pitch = pitch;
        written.yaw = lookYaw;
      } else {
        body.rotation.order = 'YXZ';
        body.rotation.set(pitch, yaw, 0);
        if (rig.body !== rig.head) { head.rotation.set(0, 0, 0); }
        written.pitch = pitch;
        written.yaw = yaw;
      }
      // The camera stands at the eye: the rig sits that far below/behind it.
      if (rig.body !== rig.head) {
        body.updateMatrix?.();
        b.copy(head.position).applyEuler(body.rotation);
        a.sub(b);
      }
      if (body.parent && body.parent !== body.el?.sceneEl?.object3D) { body.parent.worldToLocal(a); }
      body.position.set(a.x, a.y, a.z);
      written.x = a.x; written.y = a.y; written.z = a.z;
      written.valid = true;
      mover.moves += 1;
      return true;
    };

    /** True when something other than this mover moved the camera since its last write. */
    mover.movedByViewer = function (rig) {
      const w = mover.written;
      if (!w.valid || !rig) { return false; }
      const p = rig.body.object3D.position;
      if (Math.abs(p.x - w.x) > FLIGHT_EPSILON || Math.abs(p.y - w.y) > FLIGHT_EPSILON || Math.abs(p.z - w.z) > FLIGHT_EPSILON) { return true; }
      if (rig.look) {
        return Math.abs(rig.look.pitchObject.rotation.x - w.pitch) > FLIGHT_EPSILON || Math.abs(rig.look.yawObject.rotation.y - w.yaw) > FLIGHT_EPSILON;
      }
      const r = rig.body.object3D.rotation;
      return Math.abs(r.x - w.pitch) > FLIGHT_EPSILON || Math.abs(r.y - w.yaw) > FLIGHT_EPSILON;
    };

    /**
     * Starts a flight from cur to goal; `reduced` cuts straight to the goal.
     * Options: ms (the flight's length, else from the distance), arcMax
     * (the highest lift of the arc, 0.6).
     */
    mover.start = function (reduced, startOptions) {
      const cur = mover.cur;
      const goal = mover.goal;
      const flight = mover.flight;
      if (reduced) {
        copyFlightPose(cur, goal);
        flight.t = 1;
        flight.lift = 0;
        return;
      }
      copyFlightPose(mover.from, cur);
      const dx = goal.px - cur.px;
      const dy = goal.py - cur.py;
      const dz = goal.pz - cur.pz;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const arcMax = Number.isFinite(startOptions?.arcMax) ? startOptions.arcMax : 0.6;
      flight.t = 0;
      flight.ms = Number(startOptions?.ms) > 0 ? Number(startOptions.ms) : flightMs(distance);
      flight.arc = Math.min(arcMax, distance * 0.18);
    };

    /** One frame: along the flight (towards the LIVE goal), then a soft follow. */
    mover.advance = function (dt) {
      const flight = mover.flight;
      const cur = mover.cur;
      const goal = mover.goal;
      if (flight.t < 1) {
        flight.t = Math.min(1, flight.t + dt / flight.ms);
        const e = ease(flight.t);
        const from = mover.from;
        // Towards the LIVE goal: a subject that moves on during the flight is still met.
        cur.px = from.px + (goal.px - from.px) * e;
        cur.py = from.py + (goal.py - from.py) * e;
        cur.pz = from.pz + (goal.pz - from.pz) * e;
        cur.tx = from.tx + (goal.tx - from.tx) * e;
        cur.ty = from.ty + (goal.ty - from.ty) * e;
        cur.tz = from.tz + (goal.tz - from.tz) * e;
        flight.lift = Math.sin(Math.PI * flight.t) * (flight.arc || 0);
        return;
      }
      flight.lift = 0;
      const k = 1 - Math.exp(-dt / followMs);
      cur.px += (goal.px - cur.px) * k;
      cur.py += (goal.py - cur.py) * k;
      cur.pz += (goal.pz - cur.pz) * k;
      cur.tx += (goal.tx - cur.tx) * k;
      cur.ty += (goal.ty - cur.ty) * k;
      cur.tz += (goal.tz - cur.tz) * k;
    };

    /** Forgets the last write: the next movedByViewer() is false until apply() runs again. */
    mover.invalidate = function () { mover.written.valid = false; };

    return mover;
  }

  // ---- One-shot "fly to" ---------------------------------------------------

  const fly = {
    mover: null,
    active: false,
    raf: 0,
    last: 0,
    rig: null,
    reason: 'idle',
    label: '',
    flights: 0,
    handBacks: 0,
    target: { x: 0, y: 0, z: 0 },
    listening: false,
    watcher: null,
    onEnd: null
  };

  /**
   * A boats tree re-rooted at the analysed folder. Folder rows split their
   * full `filePath` (`/home/ana/proj/src/a.ts`, the shared tree contract,
   * chartPresentation.ts), so the tree starts at `home` and every folder above
   * the project became an empty terrace around the city. When every row's
   * split field ends with its own `relativePath` and all agree on the prefix
   * (the analysed folder), the single-child chain down to that folder is
   * dropped and the folder is the one top district. Nodes are returned as
   * they are (uid, name, data): only the levels above the folder go. Any row
   * that does not fit (no relativePath, another prefix, a file analysis'
   * `treePath`) leaves the tree unchanged.
   */
  function rerootBoatsTree(tree, rows, field) {
    if (!Array.isArray(tree) || tree.length !== 1 || !Array.isArray(rows) || !rows.length || !field) { return tree; }
    let rootParts = null;
    for (const row of rows) {
      const relative = String(row?.relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
      const parts = String(row?.[field] || '').split('/').filter(Boolean);
      if (!relative.length || parts.length <= relative.length) { return tree; }
      const offset = parts.length - relative.length;
      for (let index = 0; index < relative.length; index++) {
        if (parts[offset + index] !== relative[index]) { return tree; }
      }
      const prefix = parts.slice(0, offset);
      if (!rootParts) { rootParts = prefix; } else if (prefix.join('/') !== rootParts.join('/')) { return tree; }
    }
    if (!rootParts || rootParts.length < 2) { return tree; }
    let node = tree[0];
    for (let depth = 0; depth < rootParts.length; depth++) {
      if (!node || String(node.name) !== rootParts[depth] || !Array.isArray(node.children)) { return tree; }
      if (depth < rootParts.length - 1) {
        if (node.children.length !== 1) { return tree; }
        node = node.children[0];
      }
    }
    return [node];
  }

  /** True when a key event's target is a text field (input, textarea, select, contenteditable): page shortcuts must leave it alone. */
  function isEditableTarget(target) {
    const tag = String(target?.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!target?.isContentEditable;
  }

  /**
   * watchViewerTakeover(scene, { active(), onTakeover(reason), acceptKey(event) }) (#925)
   *   -> { unbind(), resetDrag() }
   * The one "the viewer took the camera" detector of every automatic camera
   * (this flight, the forecast briefing tour, the Agent Flow Director).
   * While active() is true it calls onTakeover('manual') on a movement key
   * (WASD/QE, arrows, Page Up/Down; no Ctrl/Meta/Alt, not typed in a text
   * field, and acceptKey(event) when given), the wheel, a touch move or a
   * drag of more than VIEWER_DRAG_PX, and onTakeover('immersive') on
   * enter-vr. Listens on the scene element (the canvas is its child, so its
   * events bubble there), the document (keys) and the window (pointer moves
   * and releases outside the canvas).
   */
  function watchViewerTakeover(scene, options) {
    const o = options || {};
    if (!doc()?.addEventListener || !scene?.addEventListener) { return null; }
    const active = function () { return typeof o.active === 'function' && !!o.active(); };
    let drag = null;
    const takeover = function (reason) {
      drag = null;
      if (typeof o.onTakeover === 'function') { o.onTakeover(reason); }
    };
    const onKey = function (event) {
      if (!active() || event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) { return; }
      if (typeof o.acceptKey === 'function' && !o.acceptKey(event)) { return; }
      if (VIEWER_MOVE_KEYS[String(event.key || '').toLowerCase()]) { takeover('manual'); }
    };
    const onWheel = function () { if (active()) { takeover('manual'); } };
    const onPointerDown = function (event) {
      drag = active() ? { x: Number(event.clientX) || 0, y: Number(event.clientY) || 0 } : null;
    };
    const onPointerMove = function (event) {
      if (!drag || !active()) { return; }
      if (Math.abs((Number(event.clientX) || 0) - drag.x) + Math.abs((Number(event.clientY) || 0) - drag.y) > VIEWER_DRAG_PX) {
        takeover('manual');
      }
    };
    const onPointerUp = function () { drag = null; };
    const onEnterImmersive = function () { if (active()) { takeover('immersive'); } };
    const target = doc();
    target.addEventListener('keydown', onKey);
    scene.addEventListener('enter-vr', onEnterImmersive);
    scene.addEventListener('wheel', onWheel, { passive: true });
    scene.addEventListener('pointerdown', onPointerDown);
    scene.addEventListener('touchmove', onWheel, { passive: true });
    root.addEventListener?.('pointermove', onPointerMove);
    root.addEventListener?.('pointerup', onPointerUp);
    return {
      unbind: function () {
        drag = null;
        target.removeEventListener?.('keydown', onKey);
        scene.removeEventListener?.('enter-vr', onEnterImmersive);
        scene.removeEventListener?.('wheel', onWheel);
        scene.removeEventListener?.('pointerdown', onPointerDown);
        scene.removeEventListener?.('touchmove', onWheel);
        root.removeEventListener?.('pointermove', onPointerMove);
        root.removeEventListener?.('pointerup', onPointerUp);
      },
      resetDrag: function () { drag = null; },
    };
  }

  // #352: another local view handed this one its camera (collaboration runtime, selfView.js).
  function onFlightFollowed() { if (fly.active) { endCameraFlight('followed'); } }

  function bindFlightInput(scene) {
    if (fly.listening) { return; }
    fly.watcher = watchViewerTakeover(scene, {
      active: function () { return fly.active; },
      onTakeover: function (reason) { endCameraFlight(reason); },
    });
    if (!fly.watcher) { return; }
    fly.listening = true;
    root.addEventListener?.('codexr-self-view-applied', onFlightFollowed);
  }

  /** Stops the current flight; `reason` is 'landed', 'manual', 'immersive', 'replaced', 'cancelled' or 'followed'. */
  function endCameraFlight(reason) {
    if (!fly.active) { return false; }
    fly.active = false;
    if (fly.raf) { root.cancelAnimationFrame?.(fly.raf); }
    fly.raf = 0;
    fly.watcher?.resetDrag();
    fly.reason = reason || 'cancelled';
    if (fly.reason === 'manual') { fly.handBacks += 1; }
    // The camera stays where the flight left it; the viewer has it now.
    fly.mover?.invalidate();
    const onEnd = fly.onEnd;
    fly.onEnd = null;
    if (typeof onEnd === 'function') {
      try { onEnd(fly.reason); } catch { /* a caller's callback never breaks the camera */ }
    }
    return true;
  }

  function flightFrame(time) {
    fly.raf = 0;
    if (!fly.active) { return; }
    const scene = sceneElement();
    if (isImmersiveScene(scene)) { endCameraFlight('immersive'); return; }
    const rig = fly.rig;
    if (fly.mover.movedByViewer(rig)) { endCameraFlight('manual'); return; }
    const clock = Number.isFinite(time) ? time : flightNow();
    const dt = Math.max(0, Math.min(100, clock - (fly.last || clock)));
    fly.last = clock;
    fly.mover.advance(dt);
    fly.mover.apply(rig, null);
    if (fly.mover.flight.t >= 1) { endCameraFlight('landed'); return; }
    fly.raf = root.requestAnimationFrame?.(flightFrame) || 0;
  }

  /**
   * Flies the desktop camera to frame `bounds` (world-space { minX.. maxZ }).
   * Returns { flown, reason }: flown false with 'immersive' in a headset
   * (callers keep their marker there), 'no-camera' / 'no-target' when there
   * is nothing to move or nothing to frame. Options: the framing options of
   * frameBoundsPose, reduced (default: the prefers-reduced-motion query),
   * ms, arcMax, label, onEnd(reason).
   */
  function flyCameraTo(bounds, options) {
    const o = options || {};
    const scene = sceneElement();
    const valid = bounds && ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'].every(function (key) { return Number.isFinite(bounds[key]); });
    if (!valid || !scene) { return { flown: false, reason: 'no-target' }; }
    if (isImmersiveScene(scene)) { return { flown: false, reason: 'immersive' }; }
    const rig = cameraRig(scene);
    fly.mover = fly.mover || createCameraMover();
    if (!rig || !fly.mover.read(rig, null)) { return { flown: false, reason: 'no-camera' }; }
    endCameraFlight('replaced');
    const camera = rig.head.components?.camera;
    const cur = fly.mover.cur;
    frameBoundsPose(bounds, { x: cur.px, y: cur.py, z: cur.pz }, Object.assign({
      fov: camera?.data?.fov,
      aspect: scene.camera?.aspect,
      minY: Math.max(0.3, bounds.minY + 0.15)
    }, o), fly.mover.goal);
    fly.target.x = (bounds.minX + bounds.maxX) / 2;
    fly.target.y = (bounds.minY + bounds.maxY) / 2;
    fly.target.z = (bounds.minZ + bounds.maxZ) / 2;
    return launchCameraFlight(scene, rig, o);
  }

  /** Starts the flight already set up in fly.mover (cur read, goal set): shared tail of flyCameraTo / flyCameraToPose. */
  function launchCameraFlight(scene, rig, o) {
    fly.label = String(o.label || '');
    fly.rig = rig;
    fly.flights += 1;
    const reduced = typeof o.reduced === 'boolean' ? o.reduced : prefersReducedMotion();
    fly.mover.start(reduced, { ms: o.ms, arcMax: Number.isFinite(o.arcMax) ? o.arcMax : 0.8 });
    if (reduced || typeof root.requestAnimationFrame !== 'function') {
      fly.mover.start(true);
      fly.mover.apply(rig, null);
      fly.mover.invalidate();
      fly.reason = 'cut';
      if (typeof o.onEnd === 'function') { o.onEnd('cut'); }
      return { flown: true, reason: 'cut' };
    }
    bindFlightInput(scene);
    fly.active = true;
    fly.reason = 'flying';
    fly.onEnd = typeof o.onEnd === 'function' ? o.onEnd : null;
    fly.last = 0;
    fly.raf = root.requestAnimationFrame(flightFrame) || 0;
    return { flown: true, reason: 'flying' };
  }

  const POSE_KEYS = ['px', 'py', 'pz', 'tx', 'ty', 'tz'];

  /**
   * The desktop camera's current world pose { px, py, pz (the eye), tx, ty,
   * tz (a point two metres ahead) }, or null without a camera. Pair it with
   * flyCameraToPose to come back later (#679: the Director's way home).
   */
  function readCameraPose() {
    const rig = cameraRig(sceneElement());
    const mover = createCameraMover();
    if (!rig || !mover.read(rig, null)) { return null; }
    return copyFlightPose(newPose(), mover.cur);
  }

  /**
   * Flies the desktop camera back to a pose from readCameraPose (world
   * space). Same contract, options and hand-back as flyCameraTo: returns
   * { flown, reason } ('immersive', 'no-camera', 'no-target', 'flying', 'cut').
   */
  function flyCameraToPose(pose, options) {
    const o = options || {};
    const scene = sceneElement();
    const valid = !!pose && POSE_KEYS.every(function (key) { return Number.isFinite(pose[key]); });
    if (!valid || !scene) { return { flown: false, reason: 'no-target' }; }
    if (isImmersiveScene(scene)) { return { flown: false, reason: 'immersive' }; }
    const rig = cameraRig(scene);
    fly.mover = fly.mover || createCameraMover();
    if (!rig || !fly.mover.read(rig, null)) { return { flown: false, reason: 'no-camera' }; }
    endCameraFlight('replaced');
    copyFlightPose(fly.mover.goal, pose);
    fly.target.x = pose.tx;
    fly.target.y = pose.ty;
    fly.target.z = pose.tz;
    return launchCameraFlight(scene, rig, Object.assign({ arcMax: 0.3 }, o));
  }

  /**
   * The rig's own pose (its position and rotation, plus the look-controls
   * pitch / yaw when they drive the view), to put it back exactly with
   * restoreRigPose; null without a camera. Unlike readCameraPose it does not
   * depend on where the head sits inside the rig, so it survives entering a
   * headset session, where the device pose owns the head.
   */
  function readRigPose() {
    const rig = cameraRig(sceneElement());
    const body = rig?.body?.object3D;
    if (!body) { return null; }
    return {
      x: body.position.x, y: body.position.y, z: body.position.z,
      rx: body.rotation.x, ry: body.rotation.y, rz: body.rotation.z,
      pitch: rig.look ? rig.look.pitchObject.rotation.x : null,
      yaw: rig.look ? rig.look.yawObject.rotation.y : null
    };
  }

  /**
   * Puts the rig back at a readRigPose snapshot at once. Used when an
   * immersive session takes the camera from a desktop camera move (the
   * Director, the Briefing tour): the session must start where the viewer
   * was before the move, never at the last shot, which can sit over or inside
   * the table. Inside a session the codexr-immersive-rig re-takes the
   * restored pose as the one to return to on exit (adoptEntryPose), whichever
   * enter-vr handler ran first. Returns false when there was nothing to do.
   */
  function restoreRigPose(pose) {
    const keys = ['x', 'y', 'z', 'rx', 'ry', 'rz'];
    if (!pose || !keys.every(function (key) { return Number.isFinite(pose[key]); })) { return false; }
    const scene = sceneElement();
    const rig = cameraRig(scene);
    const body = rig?.body?.object3D;
    if (!body) { return false; }
    body.position.set(pose.x, pose.y, pose.z);
    body.rotation.set(pose.rx, pose.ry, pose.rz);
    if (rig.look && Number.isFinite(pose.pitch) && Number.isFinite(pose.yaw)) {
      rig.look.pitchObject.rotation.x = pose.pitch;
      rig.look.yawObject.rotation.y = pose.yaw;
    }
    if (isImmersiveScene(scene)) {
      rig.body.components?.['codexr-immersive-rig']?.adoptEntryPose?.();
    }
    return true;
  }

  // ---- Panels out of the shot (#680) ---------------------------------------

  // The scene's floating UI: the controller panel and its toggle, the
  // virtual screens' wall controls, the drill-down bar, and anything a
  // runtime marks with data-codexr-ui-panel.
  const UI_PANEL_SELECTOR = '.codexr-mapping-ui-panel, #codexrMappingUiToggle, #codexrWallControls, #codexrDrillDownBar, [data-codexr-ui-panel]';
  // A layer neither the camera nor any raycaster looks at: a ducked panel is
  // neither drawn nor clickable (A-Frame's raycaster ignores `visible`).
  const DUCKED_LAYER = 31;

  /**
   * Keeps the scene's floating panels out of a camera shot (the Agent Flow
   * Director). update(eye, target, forward) takes world Vector3s: the
   * camera's eye, the shot's subject and where the camera looks; every panel
   * whose world box the eye-to-subject segment or the view's centre line
   * crosses before the subject (or that holds the eye) is ducked and stays
   * ducked until restore(), so a follow shot never makes a panel blink.
   * Allocates its scratch objects once.
   */
  function createPanelDucker(options) {
    const o = options || {};
    const selector = String(o.selector || UI_PANEL_SELECTOR);
    const ducked = [];
    let box = null;
    let ray = null;
    let hit = null;
    let dir = null;

    function scratch() {
      const T = flightThree();
      if (!box && T?.Box3 && T?.Ray && T?.Vector3) {
        box = new T.Box3();
        ray = new T.Ray();
        hit = new T.Vector3();
        dir = new T.Vector3();
      }
      return !!box;
    }

    function isDucked(el) {
      for (let i = 0; i < ducked.length; i += 1) { if (ducked[i].el === el) { return true; } }
      return false;
    }

    function duck(el) {
      const masks = [];
      el.object3D.traverse(function (node) { masks.push([node, node.layers.mask]); node.layers.set(DUCKED_LAYER); });
      ducked.push({ el: el, masks: masks });
      el.object3D.visible = false;
    }

    /** True when the ray from the eye along `direction` meets the box before `limit` metres. */
    function blocks(eye, direction, limit) {
      ray.origin.copy(eye);
      ray.direction.copy(direction);
      return !!ray.intersectBox(box, hit) && hit.distanceTo(eye) < limit;
    }

    return {
      update: function (eye, target, forward) {
        const scene = sceneElement();
        if (!scene || !eye || !target || !scratch()) { return 0; }
        const candidates = doc()?.querySelectorAll?.(selector) || [];
        const distance = eye.distanceTo(target);
        if (!(distance > 0.05)) { return ducked.length; }
        dir.copy(target).sub(eye).normalize();
        for (let i = 0; i < candidates.length; i += 1) {
          const el = candidates[i];
          const object = el?.object3D;
          if (!object || !object.visible || isDucked(el)) { continue; }
          // A panel inside another candidate is handled with its parent.
          if (el.parentEl && el.parentEl.closest?.(selector)) { continue; }
          object.updateMatrixWorld?.(true);
          box.setFromObject(object);
          if (box.isEmpty()) { continue; }
          const inside = box.containsPoint(eye);
          const onLine = blocks(eye, dir, distance);
          const onCentre = forward ? blocks(eye, forward, distance) : false;
          if (inside || onLine || onCentre) { duck(el); }
        }
        return ducked.length;
      },
      restore: function () {
        while (ducked.length) {
          const entry = ducked.pop();
          entry.masks.forEach(function (pair) { pair[0].layers.mask = pair[1]; });
          // Whatever its runtime decided meanwhile (its `visible` attribute) wins.
          if (entry.el.object3D) {
            const declared = typeof entry.el.getDOMAttribute === 'function' ? entry.el.getDOMAttribute('visible') : undefined;
            entry.el.object3D.visible = declared !== false && declared !== 'false';
          }
        }
      },
      count: function () { return ducked.length; },
      ids: function () { return ducked.map(function (entry) { return entry.el.id || entry.el.className || entry.el.tagName; }); }
    };
  }

  /** Flies to the world bounds of these entities / Object3Ds together (see flyCameraTo). */
  function flyCameraToObjects(objects, options) {
    return flyCameraTo(worldBoundsOf(objects), options);
  }

  function getCameraFlightState() {
    const mover = fly.mover;
    return {
      active: fly.active,
      reason: fly.reason,
      label: fly.label,
      flights: fly.flights,
      handBacks: fly.handBacks,
      moves: mover ? mover.moves : 0,
      t: mover ? mover.flight.t : 1,
      target: Object.assign({}, fly.target),
      goal: mover ? Object.assign({}, mover.goal) : null,
      cur: mover ? Object.assign({}, mover.cur) : null
    };
  }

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

  const api = {
    createLabelPlacer: createLabelPlacer,
    solveLabelPlacements: solveLabelPlacements,
    createLabelSolve: createLabelSolve,
    // Object legends (#1140): the hover/click card of a building, district or station.
    OBJECT_LEGEND: OBJECT_LEGEND,
    objectLegendHome: objectLegendHome,
    labelRayHit: labelRayHit,
    drawOverScene: drawOverScene,
    buttonOnRay: buttonOnRay,
    labelViewFromProjection: labelViewFromProjection,
    resolvePanelPlacement: resolvePanelPlacement,
    createTooltip: createTooltip,
    updateTooltip: updateTooltip,
    updateTooltipConnector: updateTooltipConnector,
    hideTooltip: hideTooltip,
    legendSlotPosition: legendSlotPosition,
    faceCamera: faceCamera,
    faceCameraYaw: faceCameraYaw,
    attachPickHitbox: attachPickHitbox,
    truncateText: truncateText,
    createEntity: createEntity,
    sceneText: sceneText,
    setNodeVisible: setNodeVisible,
    pressable: pressable,
    // A panel drawn in one canvas: the conversation with the AI (#1202) and the people (#1228).
    canvasPanel: canvasPanel,
    createCanvasPanel: createCanvasPanel,
    openTextBox: openTextBox,
    closeTextBox: closeTextBox,
    isHostComputerPage: isHostComputerPage,
    hostRoute: hostRoute,
    askHost: askHost,
    canOpenInEditor: canOpenInEditor,
    openInEditor: openInEditor,
    reportSceneSelection: reportSceneSelection,
    readQueryJsonUrl: readQueryJsonUrl,
    trackResource: trackResource,
    disposeTracked: disposeTracked,
    isEditableTarget: isEditableTarget,
    prefersReducedMotion: prefersReducedMotion,
    onReducedMotionChange: onReducedMotionChange,
    embeddedScenePreferences: embeddedScenePreferences,
    onScenePreferencesChange: onScenePreferencesChange,
    setHostReducedMotion: setHostReducedMotion,
    watchViewerTakeover: watchViewerTakeover,
    rerootBoatsTree: rerootBoatsTree,
    // Camera flight (#635): the shared desktop mover and the one-shot "fly to".
    cameraFlightEase: cameraFlightEase,
    cameraFlightMs: cameraFlightMs,
    frameBoundsPose: frameBoundsPose,
    boundsFromBox: boundsFromBox,
    worldBoundsOf: worldBoundsOf,
    isImmersiveScene: isImmersiveScene,
    // Frames that also run in a headset (window rAF stops while presenting).
    presentingXrSession: presentingXrSession,
    requestSceneFrame: requestSceneFrame,
    nextSceneFrame: nextSceneFrame,
    cameraRig: cameraRig,
    createCameraMover: createCameraMover,
    flyCameraTo: flyCameraTo,
    flyCameraToObjects: flyCameraToObjects,
    readCameraPose: readCameraPose,
    createPanelDucker: createPanelDucker,
    flyCameraToPose: flyCameraToPose,
    readRigPose: readRigPose,
    restoreRigPose: restoreRigPose,
    /** Ends a flight: 'cancelled' (voice "reset view"), or 'followed' when another local view (#352) took the camera. */
    cancelCameraFlight: function (reason) { return endCameraFlight(reason === 'followed' ? 'followed' : 'cancelled'); },
    getCameraFlightState: getCameraFlightState,
    // Health timeline (#654).
    healthStripModel: healthStripModel,
    healthWindowAt: healthWindowAt,
    createHealthStrip: createHealthStrip
  };

  root.CodeXRCommonRuntime = root.CodeXRCommonRuntime || api;
  // #934: in a scene page, the host's reduced motion is read (and mirrored on <html>) and followed from the start.
  if (root.CodeXRCommonRuntime === api && doc()?.documentElement && doc()?.getElementById) {
    motionState.last = prefersReducedMotion();
    registerScenePreferencesMessage(0);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
