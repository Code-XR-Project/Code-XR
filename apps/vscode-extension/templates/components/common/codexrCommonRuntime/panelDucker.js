// == codexrCommonRuntime.js | panelDucker (assembled per manifest.json; see COMPONENTS.md) ==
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
