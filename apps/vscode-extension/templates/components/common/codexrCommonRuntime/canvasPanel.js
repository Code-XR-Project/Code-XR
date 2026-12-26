// == codexrCommonRuntime.js | canvasPanel (assembled per manifest.json; see COMPONENTS.md) ==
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
   * How far a wheel event turns, down positive: 1 for a notch of a mouse wheel, whatever
   * pixels the browser gives it, and its part of one for the many small steps of a trackpad.
   */
  function wheelTurns(event) {
    // Asked first: Firefox answers in lines only to a page that reads the mode before the number.
    const inLines = event.deltaMode > 0;
    const delta = event.deltaY || 0;
    return inLines || Math.abs(delta) >= 50 ? Math.sign(delta) : delta / 100;
  }

  /** For what moves row by row: a function that takes turns and answers the whole ones they add up to. */
  function wholeTurns() {
    let rest = 0;
    return function (turns) {
      if (Math.abs(turns) >= 1) { rest = 0; }
      rest += turns;
      const whole = Math.trunc(rest);
      rest -= whole;
      return whole || 0;
    };
  }

  /**
   * Mounts one in `container`. `onPress(id)`: a button was pressed. `onWheel(turns)`: the wheel turned over it (wheelTurns).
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
      options.onWheel?.(wheelTurns(event));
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
    drawHeader: drawCanvasHeader, drawButton: drawCanvasButton, scrollButtons: canvasScrollButtons, scrollLimits: canvasScrollLimits, buttonAt: canvasButtonAt,
    wheelTurns: wheelTurns, wholeTurns: wholeTurns
  };
