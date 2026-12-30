// == agentFlowRuntime.js | legendLayout (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Readable labels (#611) ---------------------------------------------------
  // Every floating text of the mode (step label, legends, UFO name tags,
  // planet plates) goes through one shared placer (CodeXRCommonRuntime):
  // its own layout gives the home spot, and the placer moves it to a nearby
  // spot whenever a building, a UFO, a planet or another label covers it from
  // where the viewer stands. Lower priority keeps its spot first.

  // A UFO's name tag goes before the planet plates: it is nearer and stays
  // beside its saucer (near candidates only); a far plate steps out instead.
  var LABEL_PRIORITY = { risk: 9, pinned: 10, hover: 11, step: 12, summary: 13, ufoTag: 20, planetPlate: 30 };

  /** The view's placer (null without the common runtime: labels stay at home). */
  function labelPlacer(v) {
    if (!v) { return null; }
    if (v.placer !== undefined) { return v.placer; }
    var common = root.CodeXRCommonRuntime;
    v.placer = common?.createLabelPlacer ? common.createLabelPlacer({
      camera: function () { return v.rootEl?.sceneEl?.camera; },
      // The whole mode: city, UFOs, planets, airfield (labels are skipped by the placer).
      occluders: function () { return v.rootEl?.object3D ? [v.rootEl.object3D] : []; }
    }) : null;
    return v.placer;
  }

  /**
   * Puts a label at `home` (its parent's coordinates) through the placer,
   * registering it on first use. spec: { width, height, pivot, priority,
   * allowBelow, onPlace }. Without a placer it sits at home, as before.
   */
  function placeLabel(v, id, el, spec, home) {
    if (!el || !home) { return; }
    var placer = labelPlacer(v);
    if (!placer || !el.object3D) {
      el.setAttribute('position', home.x + ' ' + home.y + ' ' + home.z);
      spec.onPlace?.(home);
      return;
    }
    // A label whose candidates change (a card moving from a planet to a building) registers again; add keeps its spot.
    var candidates = spec.candidates || null;
    if (!placer.has(id) || (placer.candidatesOf ? placer.candidatesOf(id) : candidates) !== candidates) {
      placer.add(id, Object.assign({ el: el }, spec));
    } else {
      placer.setSize(id, spec.width, spec.height);
    }
    placer.setHome(id, home);
    // What hangs off the label (a leader to a roof that grew) follows even when it did not move.
    spec.onPlace?.(placer.positionOf(id) || home);
  }

  function forgetLabel(v, id) { v?.placer?.remove(id); }

  // -- Object legends (#1140): the shared rules of CodeXRCommonRuntime --------
  // A building's card used to float in the legend band over the whole
  // skyline: far from a short building, and the pointer moving up to it
  // crossed the city behind, so the card jumped back or closed as the viewer
  // reached for it. It now sits over its own roof, steps aside only by about
  // its size, and holds while the pointer is on it (pointerOnLegend).

  function objectLegendHome(top) {
    var common = root.CodeXRCommonRuntime;
    return common?.objectLegendHome ? common.objectLegendHome(top) : (top ? { x: top.x, y: top.y + 0.05, z: top.z } : null);
  }

  function objectLegendCandidates() { return root.CodeXRCommonRuntime?.OBJECT_LEGEND?.candidates || 'near'; }

  /** The top a legend stands on: the roof as it stands now (the opened accordion's top), or the station's anchor. */
  function legendRoof(v, legend, target) {
    if (isDistrictStation(legend.station)) { return districtRoof(v, legend.station) || target; }
    if (legend.station || !target) { return target; }
    return { x: target.x, y: leaderEndY(v, legend.file, -1), z: target.z };
  }

  var LEGEND_LABEL_IDS = ['legend:hover', 'legend:pinned'];

  /**
   * The raycaster component of an enabled pointer (mouse, gaze, controller)
   * whose ray crosses a shown building card, or null. The card is drawn over
   * the city, so it takes the pointer before any building, even one standing
   * in front of it: what the viewer sees on top is what the pointer is on.
   */
  function legendPointer(v) {
    var placer = v?.placer;
    if (!placer?.labelOnRay) { return null; }
    var els = raycasterEls(v);
    for (var i = 0; i < els.length; i += 1) {
      var caster = els[i].components?.raycaster;
      var ray = caster && caster.data?.enabled !== false ? caster.raycaster?.ray : null;
      if (ray && placer.labelOnRay(ray.origin, ray.direction, LEGEND_LABEL_IDS)) { return caster; }
    }
    return null;
  }

  function pointerOnLegend(v) { return !!legendPointer(v); }

  /** The "Open in editor" buttons of the shown building cards that have one. */
  function legendEditorButtons(v) {
    var buttons = [];
    ['pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      if (!legendShown(legend)) { return; }
      [legend.building, legend.floor].forEach(function (card) {
        if (card?.editorButton?.target) { buttons.push(card.editorButton); }
      });
    });
    return buttons;
  }

  /**
   * A click the cursor delivered to the city while its ray was on a card: a
   * building in front of the card is nearer, so the cursor hands it the
   * click, but the card is drawn over it. The button under the ray (if any)
   * takes it; anywhere else on the card the click does nothing.
   */
  function clickOnLegend(v, caster) {
    var common = root.CodeXRCommonRuntime;
    var buttons = legendEditorButtons(v);
    var el = common?.buttonOnRay && buttons.length
      ? common.buttonOnRay(caster.raycaster, buttons.map(function (button) { return button.el; }))
      : null;
    var button = el ? buttons.find(function (candidate) { return candidate.el === el; }) : null;
    if (button?.target) { common.openInEditor(button.target); }
    return button || null;
  }

  /**
   * Places the step label in the band above the skyline and anchors each
   * building legend right over its own roof (#1140; the risky-edit card
   * keeps the band). In the band, one item that would overlap an earlier one
   * slides sideways (across the viewer's line of sight) rather than climbing
   * on top of it; it only stacks when no side is free. Building legends do
   * not slide: two that meet are parted by the shared placer.
   */
  function layoutLegends(v) {
    if (!v?.rootEl) { return; }
    // The wake (turnWake.js) fills the band: with it on, what floats there goes
    // over the turn being played, and stays under the planets (#1547).
    var base = wakeShown(v) ? wakeNowTop(v) + 0.08 : legendAltitude(v);
    var right = viewerRight(v);
    v.legendRight = right;
    var placed = [];
    // Apart means apart as the viewer sees them: across the line of sight. Two
    // cards at different depths (a planet's at the back of the sky, a
    // building's at the front) still cover each other when they line up (#604).
    function clashes(x, z, y, halfWidth, height) {
      return placed.some(function (other) {
        var across = Math.abs((x - other.x) * right.x + (z - other.z) * right.z);
        var apart = across >= halfWidth + other.halfWidth + 0.04;
        var overlapY = y < other.y + other.height + LEGEND.gap && other.y < y + height + LEGEND.gap;
        return !apart && overlapY;
      });
    }
    function place(x, z, halfWidth, height) {
      var widest = placed.reduce(function (max, other) { return Math.max(max, other.halfWidth); }, 0);
      var step = halfWidth + widest + 0.06;
      var slots = [0, 1, -1, 2, -2];
      for (var k = 0; k < slots.length; k += 1) {
        var sx = x + right.x * step * slots[k];
        var sz = z + right.z * step * slots[k];
        if (!clashes(sx, sz, base, halfWidth, height)) {
          placed.push({ x: sx, z: sz, halfWidth: halfWidth, y: base, height: height });
          return { x: sx, y: base, z: sz };
        }
      }
      var y = base;
      while (clashes(x, z, y, halfWidth, height)) {
        y = Math.max.apply(null, placed.map(function (other) { return other.y + other.height; })) + LEGEND.gap;
      }
      placed.push({ x: x, z: z, halfWidth: halfWidth, y: y, height: height });
      return { x: x, y: y, z: z };
    }
    var label = v.label;
    // The step's building may be opening or folding (the accordion): its roof moves.
    if (label && label.target && label.file >= 0 && label.target.y !== null && v.files?.[label.file]) {
      label.target.y = leaderEndY(v, label.file, -1);
    }
    if (label && label.target) {
      var spot = place(label.target.x, label.target.z, LABEL.width / 2, LABEL.height);
      label.anchor = { x: spot.x, y: spot.y + LABEL.height / 2, z: spot.z };
      placeLabel(v, 'step-label', label.el, {
        width: LABEL.width, height: LABEL.height, priority: LABEL_PRIORITY.step,
        // The leader leaves the label's bottom edge wherever the placer put it.
        onPlace: function (at) {
          var target = v.label?.target;
          setLeader(v.label?.leader, !target || target.y === null ? null : { x: at.x, y: at.y - LABEL.height / 2, z: at.z }, target, v.label?.color);
        }
      }, label.anchor);
    } else if (label) {
      setLeader(label.leader, null);
    }
    ['risk', 'pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      if (!legendShown(legend)) { return; }
      // A planet's card stands right over its name plate, out of the legend band:
      // down in the band it sat in front of the other planets (#604).
      var over = isPlanetStation(legend.station) ? planetCardSpot(v, legend.station) : null;
      var target = over ? null : (legend.station ? stationAnchor(v, legend.station) : legendTarget(v, legend.file, legend.floorIndex));
      // A building's (or station's) card is anchored right over its own roof,
      // as every object legend is (#1140): nothing in its home depends on
      // where the viewer stands, so moving the camera never moves it; the
      // shared placer alone steps it aside when something covers it. The
      // risky-edit card keeps its slot in the band.
      var home = over || role === 'risk' ? null : objectLegendHome(legendRoof(v, legend, target));
      var at = over || home || place(target.x, target.z, (legend.width || LEGEND.width * LEGEND.scale) / 2, legend.height);
      legend.leaderTarget = target;
      placeLabel(v, 'legend:' + role, legend.wrap, {
        width: legend.width || LEGEND.width * LEGEND.scale, height: legend.height || 0.2,
        pivot: { x: 0.5, y: 0 }, priority: LABEL_PRIORITY[role],
        candidates: home ? objectLegendCandidates() : null,
        // Drawn over the city: no building covers it, only another label moves it (#1140).
        overScene: !!home && root.CodeXRCommonRuntime?.OBJECT_LEGEND?.overScene !== false,
        onPlace: function (spot) {
          var shown = v.legends?.[role];
          if (!shown) { return; }
          setLeader(shown.leader, shown.leaderTarget ? leaderStart(spot, shown.height, shown.leaderTarget) : null, shown.leaderTarget, shown.color);
        }
      }, at);
    });
  }

  /**
   * Where a card's leader leaves it: its bottom edge, or its top edge when
   * the target is above the card (a planet in the sky), so the line never
   * crosses the card's text (#604).
   */
  function leaderStart(at, height, target) {
    var top = at.y + (height || 0);
    return target && target.y > top ? { x: at.x, y: top, z: at.z } : at;
  }

  /** Relayout when the viewer walks round the table far enough to change "sideways". */
  function followViewer(v) {
    if (!v?.legendRight || !(v.label?.target || legendShown(v.legends?.risk) || legendShown(v.legends?.pinned) || legendShown(v.legends?.hover))) { return; }
    var now = viewerRight(v);
    if (now.x * v.legendRight.x + now.z * v.legendRight.z < 0.985) { layoutLegends(v); }
  }

  function samePick(pin, fileIndex, station) {
    return !!pin && (station ? pin.station === station : (!pin.station && pin.file === fileIndex));
  }

  /**
   * Hover (showTooltip keeps its name: the harness drives it). `station`
   * points something else than a building: 'hangar', 'tower', a planet, a district.
   */
  function showTooltip(v, fileIndex, floorIndex, station) {
    var floor = Number.isInteger(floorIndex) ? floorIndex : -1;
    var pointed = station || null;
    if (v.hoverFile === fileIndex && v.hoverFloor === floor && (v.hoverStation || null) === pointed) { return; }
    v.hoverFile = pointed ? -1 : fileIndex;
    v.hoverFloor = pointed ? -1 : floor;
    v.hoverStation = pointed;
    // The pinned building (or station) already has its card: no second one over it.
    if (samePick(v.pin, fileIndex, pointed)) {
      showLegend(v, 'hover', -1, -1);
    } else {
      showLegend(v, 'hover', v.hoverFile, floor, pointed);
    }
    layoutLegends(v);
  }

  /** Click: pin a building's (or station's) legend, or unpin it when it is the pinned one. */
  function togglePin(v, fileIndex, floorIndex, station) {
    if (!v) { return null; }
    var pointed = station || null;
    if (!pointed && (!Number.isInteger(fileIndex) || fileIndex < 0 || !v.files[fileIndex])) { return null; }
    var floor = Number.isInteger(floorIndex) && !pointed ? floorIndex : -1;
    if (samePick(v.pin, fileIndex, pointed)) { return setPin(v, null); }
    return setPin(v, pointed ? { file: -1, floor: -1, station: pointed } : { file: fileIndex, floor: floor });
  }

  /** The one legend kept open: { file, floor, station }, or null for none. */
  function setPin(v, pin) {
    // A folder the room pinned that this page's city does not have.
    if (isDistrictStation(pin?.station) && !districtPlate(v, pin.station)) { pin = null; }
    if (!pin && !v.pin) { return null; }
    v.pin = pin;
    if (pin) {
      showLegend(v, 'pinned', pin.file, pin.floor, pin.station);
    } else {
      showLegend(v, 'pinned', -1, -1);
    }
    // The pointer may be on it: a pinned building has no second card, an unpinned one gets its hover card back.
    if (samePick(pin, v.hoverFile, v.hoverStation || null)) {
      showLegend(v, 'hover', -1, -1);
    } else {
      showLegend(v, 'hover', v.hoverFile, v.hoverFloor, v.hoverStation);
    }
    layoutLegends(v);
    return v.pin;
  }

  /** Fresher data of the same session: the pinned card stays on its function, or on its building when the function is gone. */
  function keepPinOnFloor(v, filesBefore) {
    var pin = v.pin;
    if (!pin || pin.station || pin.floor < 0) { return; }
    var floor = sameFloorIn(filesBefore[pin.file], v.files[pin.file], pin.floor);
    if (floor !== pin.floor) { setPin(v, { file: pin.file, floor: floor }); }
  }

  /** A planet's card goes with its planet when the playhead is before its first call, and comes back with it. */
  function syncPlanetCard(v, legend) {
    var away = planetAway(v, legend?.station);
    if (!legend || !!legend.away === away) { return; }
    legend.away = away;
    setNodeVisible(legend.wrap, !away);
    if (away) { setLeader(legend.leader, null); }
  }

  /** The values at the new playhead, the cards where they were. */
  function refreshLegends(v) {
    ['pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      syncPlanetCard(v, legend);
      if (legendShown(legend)) { fillLegend(legend, legendCards(v, legend, role === 'pinned')); }
    });
    layoutLegends(v);
  }

  function faceLegends(v, camera) {
    ['risk', 'pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      if (legendShown(legend)) {
        faceYaw(legend.wrap, camera);
        drawLegendOverScene(legend);
      }
    });
  }

  function legendLeaders(v) {
    return [v.label?.leader].concat(['risk', 'pinned', 'hover'].map(function (role) { return v.legends?.[role]?.leader; }))
      .filter(Boolean);
  }

  /** Tracks every leader line the view drew, so disposeTracked frees them (see trackLeaderLine). */
  function trackLeaderLines(v) { legendLeaders(v).forEach(trackLeaderLine); }

  function legendNodes(v) {
    var nodes = [];
    ['risk', 'pinned', 'hover'].forEach(function (role) {
      var wrap = v.legends?.[role]?.wrap;
      if (wrap) { nodes.push(wrap); }
    });
    legendLeaders(v).forEach(function (leader) { nodes.push(leader.line, leader.marker); });
    return nodes;
  }

  /** The building (and floor), or the station (airfield, planet, district), under a pointer intersection: { file, floor, station }. */
  function pickFromIntersection(intersection) {
    var station = intersection?.object?.userData?.station || null;
    // A turn ring: no building, the turn it stands for (#1127).
    if (intersection?.object?.name === 'agentFlowTurnRings') {
      var ringTurn = intersection.object.userData?.turns?.[intersection.instanceId];
      return { file: -1, floor: -1, station: null, turn: Number.isInteger(ringTurn) ? ringTurn : -1 };
    }
    // The ground: the district under the pointer (none on the base or between two of them).
    if (intersection?.object?.name === 'agentFlowPlates') {
      return { file: -1, floor: -1, station: intersection.object.userData?.stations?.[intersection.instanceId] || null };
    }
    if (station) { return { file: -1, floor: -1, station: station }; }
    return { file: fileFromIntersection(intersection), floor: floorFromIntersection(intersection)?.floor ?? -1, station: null };
  }

  /** Clicks on the buildings entity pin; one listener per view, removed with it. */
  function bindLegendClicks(v) {
    if (!v.buildingsEl?.addEventListener) { return; }
    var handler = function (event) {
      // A floor just picked up or dropped (handsRefactor.js): the cursor's click is part of that gesture.
      if (refactorSwallowsClick(v)) { event?.stopPropagation?.(); return; }
      // A click on a card is not a click on the building behind (or in front of) it (#1140);
      // on its button, it is the button's.
      var onCard = legendPointer(v);
      if (onCard) { event?.stopPropagation?.(); clickOnLegend(v, onCard); return; }
      var pick = event?.detail?.intersection ? pickFromIntersection(event.detail.intersection) : { file: v.hoverFile, floor: v.hoverFloor, station: v.hoverStation };
      if (pick.turn >= 0) {
        event.stopPropagation?.();
        toggleTurnSummaryByPerson(v, pick.turn);
        return;
      }
      if (pick.file < 0 && !pick.station) { return; }
      if (isDistrictStation(pick.station) && v.draggedGround?.()) { return; }
      event.stopPropagation?.();
      togglePinByPerson(v, pick.file, pick.floor, pick.station);
    };
    v.buildingsEl.addEventListener('click', handler);
    bindGroundDrag(v);
    v.unbindLegendClicks = function () { v.unbindGroundDrag(); v.buildingsEl?.removeEventListener?.('click', handler); };
  }

  /**
   * The entities carrying a raycaster, queried again only after the document
   * changed (pollHover runs every 90 ms; a selector walk over the whole scene
   * each time was garbage). Without MutationObserver: queried every poll.
   */
  function raycasterEls(v) {
    var d = doc();
    if (v.raycasterEls) { return v.raycasterEls; }
    var found = d?.querySelectorAll ? d.querySelectorAll('[raycaster]') : [];
    var Observer = root.MutationObserver;
    if (!Observer || !d?.documentElement) { return found; }
    if (!v.raycasterObserver) {
      v.raycasterObserver = new Observer(function () { v.raycasterEls = null; });
      v.raycasterObserver.observe(d.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['raycaster'] });
    }
    v.raycasterEls = found;
    return found;
  }

  /** Polls the active pointer: instanced buildings emit no per-instance mouseenter. */
  function pollHover(v, timeMs) {
    if (!v.buildingsEl || timeMs - (v.lastHoverPoll || 0) < 90) { return; }
    v.lastHoverPoll = timeMs;
    var hovered = -1;
    var hoveredFloor = -1;
    var hoveredStation = null;
    var hoveredTurn = -1;
    raycasterEls(v).forEach(function (el) {
      var caster = el.components?.raycaster;
      // The turn chips under the timeline (#1127): mouse cursor or controller ray.
      if (hoveredTurn < 0 && caster && caster.data?.enabled !== false) { hoveredTurn = turnChipUnder(v, caster); }
    });
    setTurnChipHover(v, hoveredTurn);
    // The pointer went from the building up to its card: the card stays (#1140).
    if (legendShown(v.legends?.hover) || legendShown(v.legends?.pinned)) {
      if (pointerOnLegend(v)) { return; }
    }
    raycasterEls(v).forEach(function (el) {
      var raycaster = el.components?.raycaster;
      if (hovered >= 0 || hoveredStation || !raycaster || raycaster.data?.enabled === false) { return; }
      var pick = pickFromIntersection(raycaster.getIntersection?.(v.buildingsEl));
      hovered = pick.file;
      hoveredFloor = pick.floor;
      hoveredStation = pick.station;
    });
    showTooltip(v, hovered, hoveredFloor, restedStation(v, hoveredStation, timeMs));
  }
