// == agentFlowRuntime.js | viewController (assembled per manifest.json; see COMPONENTS.md) ==
  // Builds and tears down the scene for one dataset, draws the state at a
  // playhead (renderAt) and drives the per-frame animation from one A-Frame
  // component on the mounted root.

  var view = null;
  var OVERLAY_FOLLOW_MS = 90;

  function registerComponent() {
    registerCityComponent();
    registerTextBatchComponent();
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent || aframe.components?.[COMPONENT]) { return; }
    aframe.registerComponent(COMPONENT, {
      tick: function (time, delta) { tickView(time, delta); }
    });
  }

  function hopDuration(index) {
    return state.playback?.hopMs ? state.playback.hopMs(index) : BASE_HOP_MS;
  }

  function createView(rootEl, dataset) {
    var T = three();
    var group = new T.Group();
    group.name = 'agentFlowCity';
    rootEl.setObject3D('agentFlowCity', group);
    var v = {
      rootEl: rootEl, group: group, dataset: dataset, timeline: buildTimeline(dataset),
      files: dataset.files, disposables: [], effects: [], hoverFile: -1, workers: [],
      outside: dataset.files.map(function (file) { return isOutsideFile(file, dataset.districts); })
    };
    mountCity(v);
    buildTurnRings(v);
    buildDeltaCaps(v);
    buildGhosts(v);
    buildTestTower(v);
    buildAirfield(v);
    buildMcpSky(v);
    buildForecastWeather(v);
    buildTrail(v);
    buildFloatingLabel(v);
    bindLegendClicks(v);
    bindRefactorInput(v);
    renderRefactorMarkers(v);
    buildTimelineLectern(v);
    buildLecternControls(v);
    buildTableAlert(v);
    buildTimelineGraphics(v);
    // Compiled after the first renderAt, once the workers of the opened step exist (#474).
    v.needsShaderWarmup = true;
    // Again on entering VR: with multiviewStereo every program a headset draws
    // has its own multiview key, so the desktop warm-up does not cover it. The
    // next tick compiles them, inside an XR frame (multiview target bound).
    v.onEnterVrWarmup = function () { v.needsShaderWarmup = true; };
    rootEl.sceneEl?.addEventListener?.('enter-vr', v.onEnterVrWarmup);
    syncSceneView(v, false);
    return v;
  }

  function removeNode(node) { node?.parentNode?.removeChild?.(node); }

  function destroyView(v) {
    if (!v) { return; }
    v.rootEl.sceneEl?.removeEventListener?.('enter-vr', v.onEnterVrWarmup);
    destroySceneView(v);
    clearTableAlert(v);
    v.cityChange = null;
    dropWake(v);
    destroyForecastWeather(v);
    closeAccordionNow(v);
    clearEffects(v);
    destroyWorkers(v);
    destroyAirfield(v);
    destroyMcpSky(v);
    removeBeacon(v);
    replaceArcTubes(v, 'blastLines', [], 0);
    replaceArcLines(v, 'pathLines', []);
    updateUnreadHalos(v, []);
    clearTimelineGraphics(v);
    v.unbindLegendClicks?.();
    destroyRefactor(v);
    v.raycasterObserver?.disconnect?.();
    v.raycasterObserver = null;
    v.placer?.dispose();
    v.placer = null;
    v.pin = null;
    trackLeaderLines(v);
    var legendParts = legendNodes(v);
    v.city?.dispose();
    [v.cityEl, v.label?.el, v.lectern?.el, v.pillarLabel].concat(legendParts, summaryNodes(v)).forEach(removeNode);
    v.rootEl.removeObject3D?.('agentFlowCity');
    disposeTracked(v);
  }

  function disposeCurrentView() {
    destroyView(view);
    view = null;
  }

  /** The bays of a hangar, and who has which: a second sub-agent out at once needs another. */
  function sameHangar(a, b) {
    return a?.bays === b?.bays && Object.keys(a?.slots || {}).every(function (actor) {
      return a.slots[actor].bay === b.slots[actor]?.bay && a.slots[actor].row === b.slots[actor]?.row;
    });
  }

  /** True when two timelines have the same crew (same lanes, same looks): their workers carry over. */
  function sameCrew(before, after) {
    var a = before?.actors || [];
    var b = after?.actors || [];
    if (a.length !== b.length || !sameHangar(before.hangar, after.hangar)) { return false; }
    return a.every(function (lane, i) {
      return lane.kind === b[i].kind && lane.color === b[i].color && lane.label === b[i].label && lane.parentActor === b[i].parentActor;
    });
  }

  /**
   * Same dataset, more steps or fresher data (a live append, a re-analysis,
   * new functions) on an unchanged layout. Returns true when the workers
   * carried over; false when they were rebuilt and the caller must place
   * them again (renderAt) before anything can see them (#465).
   */
  function refreshViewDataset(dataset) {
    var previousTimeline = view.timeline;
    var filesBefore = view.files;
    view.dataset = dataset;
    view.files = dataset.files;
    view.timeline = buildTimeline(dataset);
    view.outside = dataset.files.map(function (file) { return isOutsideFile(file, dataset.districts); });
    // Same layout, maybe new functions: the floors are swapped in, what stood keeps standing.
    view.city.rebuildFloors(dataset.files);
    refreshFileMarks(view);
    refreshTurnRings(view);
    renderRefactorMarkers(view);
    var kept = sameCrew(previousTimeline, view.timeline);
    if (kept) {
      // The UFOs keep flying (a hop in flight still lands and releases the transport).
      (view.workers || []).forEach(function (worker, actor) { if (worker) { worker.lane = view.timeline.actors[actor]; } });
    } else {
      // New actors joined: their workers are created on demand, and the hangar is rebuilt for its bays.
      destroyWorkers(view);
      destroyAirfield(view);
      buildAirfield(view);
    }
    // New MCP servers loaded (a live session): their planets join the sky.
    refreshMcpSky(view);
    // The forecast landed (or changed): its weather is rebuilt, the same one kept.
    refreshForecastWeather(view);
    replaceArcLines(view, 'pathLines', []);
    buildTimelineGraphics(view);
    // The swapped-in floors start in one neutral tone: paint them now, not at the
    // next step, from the playhead's state in the NEW data (its floor order may differ).
    if (view.cityState) {
      var index = Math.min(view.cityState.stepIndex, view.timeline.count - 1);
      view.cityState = stateAt(dataset, index, view.timeline);
      view.workerInfo = workersAt(view.timeline, view.cityState.stepIndex);
      applyColors(view, view.cityState);
      updateForecastWeather(view, view.cityState);
      // #1127: a card showing takes the fresher numbers; a turn that just closed under the playhead opens its own.
      refreshTurnSummary(view);
      syncTurnSummaryClosed(view, previousTimeline);
      keepPinOnFloor(view, filesBefore);
    }
    keepCarriedFloor(view, filesBefore);
    refreshSceneView(view);
    syncWake(view);
    return kept;
  }

  function updateOverlays(v, cityState) {
    updateTurnRings(v, cityState);
    updateDeltaCaps(v, cityState);
    updateGhosts(v, cityState);
    updateBlastRadius(v, cityState);
    updateAgentPath(v, cityState);
    syncTrailVisibility(v);
    syncWake(v);
    updateForecastWeather(v, cityState);
  }

  function updatePillarIdle(v, index) {
    var lastRun = null;
    for (var i = Math.min(index, v.timeline.count - 1); i >= 0 && !lastRun; i -= 1) {
      if (v.timeline.steps[i].kind === 'execute') { lastRun = v.timeline.steps[i]; }
    }
    v.pillar.lastColor = lastRun ? (lastRun.failed ? COLORS.executeFailed : COLORS.executeOk) : null;
    if (!v.pillar.flash) {
      v.pillar.material.emissive.set(v.pillar.lastColor || '#0f766e');
      v.pillar.material.emissiveIntensity = lastRun ? 0.35 : 0.22;
      v.pillar.cap.material.color.set(v.pillar.lastColor || v.pillar.idleCap);
    }
  }

  /** Re-applies everything that does not move (a toggle changed). */
  function refreshStatic() {
    if (!view?.cityState) { return; }
    finishCityChange(view);
    applyColors(view, view.cityState);
    updateOverlays(view, view.cityState);
    syncSite(view, view.cityState, workersAt(view.timeline, view.cityState.stepIndex));
    refreshTrail(view);
    refreshLegends(view);
  }

  /** Draws the city at the playhead; a forward single step animates. */
  function renderAt(index, options) {
    if (!view) { return; }
    var v = view;
    finishCityChange(v, true);
    var cityState = stateAt(v.dataset, index, v.timeline);
    v.cityState = cityState;
    var step = cityState.current;
    var animate = !!options?.animate && state.motion && !!step;
    var workers = workersAt(v.timeline, cityState.stepIndex);
    v.workerInfo = workers;
    syncAccordion(v, cityState, animate);
    // A seek opens or folds a building at once: the proposals' frames go with its floors.
    if (refactorState.markers.length) { renderRefactorMarkers(v); }
    if (animate) {
      var hopMs = hopDuration(cityState.stepIndex);
      state.playback?.hopStarted();
      animateWorkers(v, cityState.stepIndex, workers, step, hopMs, function () {
        try {
          // Same playhead: a refresh that landed mid-hop swapped in a state for the newer data; draw that one.
          var landed = view === v ? v.cityState : null;
          if (landed && landed.stepIndex === cityState.stepIndex) {
            finishCityChange(v, true);
            var crew = landed === cityState ? workers : workersAt(v.timeline, landed.stepIndex);
            applyHeights(v, landed, true, hopMs * 2.4);
            applyColors(v, landed, true);
            syncAccordion(v, landed, true);
            updateOverlays(v, landed);
            syncSite(v, landed, crew);
            updateFloatingLabel(v, landed);
          }
        } finally {
          // Never leave the transport waiting on a hop that will not finish.
          state.playback?.hopFinished();
        }
      });
      updateFloatingLabel(v, cityState);
      forecastHopStarted(v, cityState);
    } else {
      applyHeights(v, cityState, false);
      placeWorkersAt(v, cityState.stepIndex, workers);
      applyColors(v, cityState);
      updateOverlays(v, cityState);
      syncSite(v, cityState, workers);
      updateFloatingLabel(v, cityState);
    }
    refreshLegends(v);
    // #1127: the turn that ended at this step shows its summary (a card from another step goes).
    syncTurnSummary(v, cityState.stepIndex, options?.reason);
    updatePillarIdle(v, cityState.stepIndex);
    updateTimelineLectern(v, cityState);
    renderSceneView(v, cityState, animate, options);
    moveWake(v, cityState.stepIndex, animate ? hopDuration(cityState.stepIndex) : 0);
    renderPanel();
    // In an immersive session the tick compiles instead: only an XR frame has
    // the headset's (multiview) render target bound.
    if (v.needsShaderWarmup && !xrPresenting(v)) {
      v.needsShaderWarmup = false;
      prewarmShaders(v);
    }
    // Last: releasing the transport can advance it (renderAt of the next step),
    // which must not be overwritten by the rest of this one (#465).
    if (!animate) { state.playback?.hopFinished(); }
  }

  /**
   * Test hook: runs frames (64 ms each) until nothing moves, so a played step
   * can be compared with a seek to the same step without waiting on the GPU.
   */
  function settleView(maxFrames) {
    var v = view;
    if (!v) { return 0; }
    var frames = 0;
    var moving = function () {
      return (v.workers || []).some(function (worker) { return !!worker?.hop; }) || v.city.isAnimating() || v.city.isFloorAnimating() || wakeMoving(v)
        || Object.keys(v.city.state.fadeTargets).length > 0 || v.city.rubbleIndexes().length > 0 || !!v.cityChange;
    };
    // A few frames at least: the see-through pass runs on its own interval.
    // Frames on the view's own clock, ahead of the scene's: viewClock keeps
    // it from running backwards once the real frames resume.
    while (frames < (maxFrames || 2000) && (frames < 12 || moving())) {
      tickView((v.clockAt || 0) - (v.clockOffset || 0) + 64, 64);
      frames += 1;
    }
    return frames;
  }

  function round4(value) { return Math.round(Number(value) * 1e4) / 1e4; }

  /**
   * Test hook: everything the city shows that depends on the playhead, as
   * plain data. Any position reached by seeking, playing or stepping back must
   * give the same snapshot (the timeline invariant, see
   * docs/agent-flow/timeline.md). Transient effects (dust, ripples) and the
   * worker trail, which keeps the last hops walked, are left out.
   */
  function sceneSnapshot() {
    var v = view;
    if (!v) { return null; }
    var c = v.city.state;
    var floors = {};
    v.files.forEach(function (file, index) {
      if (!v.city.hasFloors(index)) { return; }
      floors[index] = v.city.floorInstances(index).map(function (slot) {
        // A floor not standing shows no colour.
        return [round4(c.floorWeights[slot]), c.floorTargets[slot], c.floorWeights[slot] > 0 ? c.floorColorKeys[slot] : '', c.floorWeights[slot] > 0 ? round4(c.floorLights[slot]) : 0];
      });
    });
    return {
      step: v.cityState?.stepIndex,
      heights: Array.prototype.map.call(c.heights, round4),
      colors: c.colorKeys.slice(),
      lights: c.looks.map(function (look, index) { return round4(c.facades.array[index * 4 + 3]); }),
      demolished: Object.keys(c.demolitions).sort(),
      fade: Array.prototype.map.call(c.fade, round4),
      floors: floors,
      foundations: Object.keys(c.foundations).filter(function (key) { return !!c.foundations[key]; }).sort(),
      hazards: Object.keys(c.hazards).filter(function (key) { return !!c.hazards[key]; }).sort(),
      scaffolds: Object.keys(c.scaffolds).filter(function (key) { return !!c.scaffolds[key]; }).sort(),
      ghosts: Object.keys(v.ghosts || {}).filter(function (key) { return v.ghosts[key].visible; }).sort(),
      workers: (v.workers || []).map(function (worker) {
        // Where an absent worker last stood is not drawn.
        if (!worker) { return null; }
        var placed = (worker.present || worker.docked) && worker.rest;
        return { present: !!worker.present, docked: !!worker.docked, shown: !!worker.group.visible, skin: worker.skin.kind || 'idle', monitoring: !!(worker.monitoring && worker.group.visible), rest: placed ? [round4(worker.rest.x), round4(worker.rest.z)] : null };
      }),
      airfield: airfieldSnapshot(v),
      mcpSky: mcpSkySnapshot(v),
      wake: wakeSnapshot(v)
    };
  }

  /** Runs one part of the frame; an exception is reported once per part, not every frame. */
  /** Runs one part of the frame; a part that throws is logged once and the others still run. */
  function guardTick(v, part, run, a, b, c) {
    // Arguments passed through, not captured: a closure per part per frame was garbage (#475).
    try {
      run(v, a, b, c);
    } catch (error) {
      v.tickErrors = v.tickErrors || {};
      if (!v.tickErrors[part]) {
        v.tickErrors[part] = true;
        root.console?.error?.('[CodeXR][AgentFlow] ' + part + ' tick failed', error);
      }
    }
  }

  // The accordion reports whether it moved; kept as a named function so the
  // frame loop allocates no closure for it (#475).
  function tickAccordionInto(v, dt, camera) {
    v.accordionMoving = tickAccordion(v, dt, camera) === true;
  }

  /**
   * The view's clock: the scene time, never running backwards. Every
   * time-gated pass (hover poll, see-through, forecast band, strikes) stamps
   * this clock; a stamp ahead of the scene time (settleView's frames) would
   * otherwise hold its gate shut until the scene caught up.
   */
  function viewClock(v, time) {
    var t = (Number(time) || 0) + (v.clockOffset || 0);
    if (t < (v.clockAt || 0)) {
      v.clockOffset = (v.clockOffset || 0) + (v.clockAt - t);
      t = v.clockAt;
    }
    v.clockAt = t;
    return t;
  }

  function tickView(time, delta) {
    var v = view;
    if (!v || !state.active) { return; }
    time = viewClock(v, time);
    // Clamped: a tab that slept must not fast-forward every animation at once.
    var dt = Math.min(64, Math.max(0, Number(delta) || 16));
    // The flights are the exception (#1132): the transport waits for each
    // hop before the next step, so a hop on clamped time stretches the replay
    // whenever frames are slower than 64 ms (a software-rendered runner, a
    // busy laptop) and Real time stops being real. They follow the wall
    // clock; after a long sleep a flight just lands.
    var flightDt = Math.min(1000, Math.max(0, Number(delta) || 16));
    var camera = v.rootEl.sceneEl?.camera;
    guardTick(v, 'cityChange', tickCityChange, dt);
    var heightsMoving = v.city.tick(dt, time || 0);
    // What rides on the roofs (turn rings, delta caps, legend leaders, the
    // step label) follows a growing city at OVERLAY_FOLLOW_MS, plus one last
    // pass when it stops: every frame was enough work to drop the frame rate.
    // The floor accordion opening or folding moves them too (#1137): its
    // floors carry the legends' leader ends and its stack lifts the band.
    // accordionMoving is the previous frame's, so the last pass still runs.
    var overlaysMoving = heightsMoving || !!v.cityChange || !!v.accordionMoving;
    if (overlaysMoving) { v.overlaysDirty = true; }
    var followRoofs = !!v.overlaysDirty && !!v.cityState
      && (!overlaysMoving || Math.abs((time || 0) - (v.overlaysAt || 0)) >= OVERLAY_FOLLOW_MS);
    if (followRoofs) {
      v.overlaysDirty = overlaysMoving;
      v.overlaysAt = time || 0;
      updateTurnRings(v, v.cityState);
      updateDeltaCaps(v, v.cityState);
      // Leaders follow a roof that grows; the band itself only rises with the skyline.
      layoutLegends(v);
    }
    // One part that throws must not stop the others: a UFO that is never
    // ticked never lands, and the transport waits on it forever (#465).
    var now = time || 0;
    v.accordionMoving = false;
    guardTick(v, 'accordion', tickAccordionInto, dt, camera);
    guardTick(v, 'seeThrough', tickSeeThrough, now, camera);
    guardTick(v, 'refactor', tickRefactor);
    guardTick(v, 'workers', tickWorkers, flightDt, now, camera);
    guardTick(v, 'wake', tickWake, flightDt, camera);
    guardTick(v, 'airfield', tickAirfield, dt, now);
    guardTick(v, 'mcpSky', tickMcpSky, dt, now, camera);
    guardTick(v, 'forecast', tickForecastWeather, dt, now);
    guardTick(v, 'effects', tickEffects, dt);
    guardTick(v, 'sceneView', tickSceneView, dt, now, camera);
    guardTick(v, 'pillar', tickPillar, dt);
    guardTick(v, 'tower', tickTower, dt);
    if (v.label?.el?.object3D?.visible) {
      faceYaw(v.label.el, camera);
      if ((followRoofs || v.accordionMoving) && v.cityState) { updateFloatingLabel(v, v.cityState); }
    }
    // Before the camera-facing passes: they turn to where the director put the camera this frame.
    guardTick(v, 'director', tickDirector, dt, now);
    guardTick(v, 'turnSummary', tickTurnSummary, now, camera);
    guardTick(v, 'pointer', tickPointer, now);
    faceLegends(v, camera);
    faceRefactorCard(v, camera);
    followViewer(v);
    guardTick(v, 'cityPanel', tickCityPanel, now);
    // Last: every label has its home for this frame; the placer keeps them readable (#611).
    guardTick(v, 'labels', tickLabels, now, dt);
    pollHover(v, time || 0);
    // Re-armed by enter-vr: compiled here, inside the frame, never from a timer.
    if (v.needsShaderWarmup && v.cityState) {
      v.needsShaderWarmup = false;
      prewarmShaders(v);
    }
  }

  /** True while an immersive session is presenting. */
  function xrPresenting(v) {
    return !!v?.rootEl?.sceneEl?.renderer?.xr?.isPresenting;
  }

  function tickLabels(v, now, dt) { v.placer?.tick(now, dt); }
