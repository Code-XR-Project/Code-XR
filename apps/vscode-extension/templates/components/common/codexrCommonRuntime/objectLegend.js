// == codexrCommonRuntime.js | objectLegend (assembled per manifest.json; see COMPONENTS.md) ==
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
