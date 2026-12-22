// == agentFlowRuntime.js | modeLifecycle (assembled per manifest.json; see COMPONENTS.md) ==
  // Registration with the analysis-mode switcher, the controller and the room;
  // the mounted root; the render budget; the public API.

  var AGENT_FLOW_UNAVAILABLE_REASON = 'Agent flow needs a folder or project analysis.';

  function parkOriginal() {
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    if (surface?.setNormalVisible) {
      surface.setNormalVisible(false);
      return;
    }
    var normal = doc()?.getElementById?.('codexrNormalAnalysisRoot');
    if (normal) {
      state.originalRoots = [normal];
      setNodeVisible(normal, false);
    }
  }

  function restoreOriginal() {
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    var backToSingle = root.CodeXRAnalysisModeRuntime?.getState?.().mode === 'single';
    if (surface?.setNormalVisible) {
      if (backToSingle) { surface.setNormalVisible(true); }
      return;
    }
    if (backToSingle) { state.originalRoots.forEach(function (element) { setNodeVisible(element, true); }); }
    state.originalRoots = [];
  }

  /** The mode's root at the table anchor, mounted on the analysis surface. */
  function ensureRoot() {
    if (!doc()) { return null; }
    if (refs.root && refs.root.isConnected === false) {
      // The selection sweep removed it: the scene inside went with it.
      disposeCurrentView();
      refs.root = null;
      refs.hint = null;
    }
    if (!refs.root) {
      refs.root = entity('a-entity', {
        id: ROOT_ID,
        position: ROOT_POSITION.x + ' ' + ROOT_POSITION.y + ' ' + ROOT_POSITION.z,
        'data-codexr-analysis-root': 'true',
        'data-codexr-analysis-mode': MODE
      });
      refs.root.setAttribute(COMPONENT, '');
      refs.hint = buildHint(refs.root);
      setNodeVisible(refs.hint.el, false);
    }
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    if (surface?.mountRoot) {
      surface.mountRoot(MODE, refs.root);
    } else if (refs.root.parentNode !== sceneEl()) {
      sceneEl()?.appendChild(refs.root);
    }
    setNodeVisible(refs.root, true);
    return refs.root;
  }

  function removeRoot() {
    disposeCurrentView();
    refs.root?.parentNode?.removeChild?.(refs.root);
    refs.root = null;
    refs.hint = null;
  }

  function prefersReducedMotion() { return common().prefersReducedMotion(); }

  function bindRenderBudget() {
    if (state.unsubscribeBudget) { return; }
    var budget = root.CodeXRRenderBudgetRuntime;
    if (!budget?.subscribe) { return; }
    // 'static' is both the low-frame-rate verdict and how prefers-reduced-motion
    // arrives. Only reduced motion stops the hops: a UFO that jumps from file
    // to file because a few frames ran slow loses the story it tells (#420),
    // and a hop costs one transform per frame.
    state.unsubscribeBudget = budget.subscribe(function (snapshot) {
      var motion = !(snapshot && snapshot.quality === 'static' && prefersReducedMotion());
      if (motion === state.motion) { return; }
      state.motion = motion;
      if (!motion && view?.cityState) {
        clearEffects(view);
        renderAt(view.cityState.stepIndex, { animate: false });
      }
    });
  }

  function activate(activation) {
    if (activation?.token?.isCurrent && !activation.token.isCurrent()) { return false; }
    state.active = true;
    state.viewGeneration += 1;
    parkOriginal();
    if (!ensureRoot()) { return false; }
    bindRenderBudget();
    buildPanel();
    startPendingDirector();
    if (!state.sources.length && !client()?.isOfflineExport?.()) { requestSources(); }
    if (state.dataset && (!state.entity || state.entity.status === 'ready')) {
      ensureView();
    }
    if (!state.entity) {
      if (!view) { showIdle(); }
      return true;
    }
    return syncEntity({ signal: activation?.signal, rethrow: true });
  }

  function deactivate() {
    leaveSharedPlayback();
    state.active = false;
    setDirector(false, 'closed');
    clearPointer();
    setBadge('');
    state.viewGeneration += 1;
    state.loadGeneration += 1;
    state.playback?.pause();
    removeRoot();
    restoreOriginal();
    renderPanel();
  }

  function captureState() {
    var playback = state.playback?.getState() || {};
    return {
      revision: state.dataset?.revision || 0,
      index: playback.index,
      speed: playback.speed,
      realTime: playback.realTime,
      followLive: playback.followLive,
      toggles: Object.assign({}, state.toggles)
    };
  }

  function restoreState(activation) {
    var saved = activation?.savedState;
    if (!saved || typeof saved !== 'object') { return; }
    if (saved.toggles) {
      Object.keys(state.toggles).forEach(function (key) {
        // A toggle newer than the saved state keeps its default.
        if (Object.prototype.hasOwnProperty.call(saved.toggles, key)) { state.toggles[key] = !!saved.toggles[key]; }
      });
    }
    state.playback?.setSpeed(saved.speed || 1);
    state.playback?.setRealTime(saved.realTime !== false);
    state.playback?.setFollowLive(saved.followLive !== false);
    if (state.dataset && state.dataset.revision === saved.revision) { state.playback?.reset(saved.index); }
  }

  function selectMode() {
    if (state.availability !== 'enabled') {
      setStatus(state.unavailableReason || AGENT_FLOW_UNAVAILABLE_REASON, true);
      return;
    }
    if (!client()?.isOfflineExport?.()) {
      client()?.sendMessage?.('analysis-mode-activate', { mode: MODE });
    }
    void root.CodeXRAnalysisModeRuntime?.changeAnalysis?.(MODE, {
      reason: 'local-agent-flow-mode-option',
      panelViewId: MODE
    });
  }

  function registerModeOption() {
    state.unregisterMode?.();
    state.unregisterMode = root.CodeXRAnalysisModeRuntime?.registerModeOption?.({
      id: MODE,
      label: 'Agent flow',
      color: ACCENT,
      disabled: state.availability !== 'enabled',
      disabledReason: state.unavailableReason || AGENT_FLOW_UNAVAILABLE_REASON,
      onSelect: selectMode
    }) || null;
  }

  async function configureAvailability() {
    try {
      var info = await client()?.getSessionInfoAsync?.();
      state.availability = info?.capabilities?.agentFlow === true ? 'enabled' : 'disabled';
      state.unavailableReason = info?.capabilities?.agentFlowReason || AGENT_FLOW_UNAVAILABLE_REASON;
    } catch {
      state.availability = 'disabled';
      state.unavailableReason = 'Agent flow availability could not be checked.';
    }
    registerModeOption();
  }

  function registerLifecycle() {
    if (state.unregisterLifecycle || !root.CodeXRAnalysisModeRuntime?.register) { return !!state.unregisterLifecycle; }
    state.unregisterLifecycle = root.CodeXRAnalysisModeRuntime.register(MODE, {
      mappingContextId: null,
      activate: activate,
      deactivate: deactivate,
      captureState: captureState,
      restoreState: restoreState,
      resolveControllerView: function () { return MODE; }
    }) || null;
    return !!state.unregisterLifecycle;
  }

  function registerCollaboration() {
    var connection = client();
    if (!connection || state.collaborationRegistered) { return !!state.collaborationRegistered; }
    state.collaborationRegistered = true;
    state.disposables.push(connection.onMessage?.('agent-flow-sources', handleSources));
    state.disposables.push(connection.onMessage?.('agent-flow-error', handleError));
    state.disposables.push(connection.onMessage?.('agent-flow-deleted', handleDeleted));
    state.disposables.push(connection.onMessage?.(SCENE_PREFERENCES_MESSAGE, function (message) { applyHostPreferences(message?.payload, true); }));
    registerRefactorMessages(connection);
    registerSharedTable(connection);
    connection.registerEntityRuntime?.({
      entityKind: ENTITY_KIND,
      entityId: ENTITY_ID,
      applySharedState: applySharedState,
      publishInitialSharedState: function () {},
      handleCollaborationMessage: function (message) {
        if (message?.type === 'entity-removed') {
          void applySharedState({ status: 'idle', revision: 0, datasetUrl: null, sourceId: null, live: false });
        }
      }
    });
    return true;
  }

  function mount(attempt) {
    var ready = [registerLifecycle(), buildPanel(), registerCollaboration()].every(Boolean);
    if (!state.unregisterMode && root.CodeXRAnalysisModeRuntime?.registerModeOption) { registerModeOption(); }
    if (ready && state.unregisterMode) { return; }
    if (attempt < 30) {
      root.setTimeout?.(function () { mount(attempt + 1); }, 100);
    } else {
      root.console?.warn?.('[CodeXR][AgentFlow] Gave up mounting after 3 s: '
        + [!state.unregisterLifecycle && 'mode lifecycle', !refs.panel && 'controller panel',
          !state.collaborationRegistered && 'collaboration client', !state.unregisterMode && 'mode option']
          .filter(Boolean).join(', ') + ' not available.');
    }
  }

  function createRuntimePlayback() {
    return createPlayback({
      getCount: function () { return view ? view.timeline.count : 0; },
      getTurnStarts: function () { return view ? view.timeline.turnStarts : []; },
      getStepTiming: function (index) { return view ? view.timeline.steps[index] || null : null; },
      onPosition: function (index, info) { renderAt(index, info); },
      onChange: function () { renderPanel(); }
    });
  }

  function autoInit() {
    if (state.initialized || !doc()) { return; }
    state.initialized = true;
    state.playback = createRuntimePlayback();
    readHostPreferences();
    registerComponent();
    bindDirectorInput();
    bindPointerInput();
    mount(0);
    void configureAvailability();
  }

  function debugSnapshot() {
    var playback = state.playback?.getState() || {};
    return {
      active: state.active,
      availability: state.availability,
      entity: state.entity ? Object.assign({}, state.entity) : null,
      revision: state.dataset?.revision || 0,
      sessionId: state.dataset?.session?.id || null,
      live: !!state.dataset?.session?.live,
      files: view ? view.files.length : 0,
      buildings: view ? view.city.state.buildings.count : 0,
      accordion: view?.accordion ? { file: view.accordion.file, t: view.accordion.t, target: view.accordion.target, active: view.accordion.active.slice(), labels: view.accordion.labels.length, lift: view.accordion.layout?.lift || 0, top: view.accordion.layout?.top || 0 } : null,
      visibleBuildings: view ? Array.prototype.filter.call(view.heights, function (h) { return h > 0.0005; }).length : 0,
      districts: state.dataset ? state.dataset.districts.length : 0,
      steps: view ? view.timeline.count : 0,
      turns: view ? view.timeline.turns.length : 0,
      stepIndex: playback.index,
      playing: !!playback.playing,
      speed: playback.speed,
      realTime: playback.realTime,
      followLive: playback.followLive,
      toggles: Object.assign({}, state.toggles),
      motion: state.motion,
      actors: view ? view.timeline.actors.length : 0,
      workers: view ? (view.workers || []).filter(function (worker) { return worker?.group.visible; }).map(function (worker) {
        var info = view.workerInfo?.[worker.actor];
        return { actor: worker.actor, label: worker.lane.label, active: !!info?.active, kind: info?.active ? info.step.kind : null, stepIndex: info ? info.stepIndex : -1 };
      }) : [],
      moving: view ? (view.workers || []).some(function (worker) { return !!worker?.hop; }) || view.city.isAnimating() : false,
      seeThrough: view ? {
        style: view.city.getSeeThroughStyle(),
        focus: (view.seeThrough?.focus || []).slice(),
        faded: view.city.fadedIndexes()
      } : null,
      scaffolds: view ? view.city.scaffoldIndexes().length : 0,
      hazards: view ? { blind: view.city.hazardIndexes('blind').length, unread: view.city.hazardIndexes('unread').length, warning: view.city.hazardIndexes('warning').length } : null,
      tower: view?.tower ? view.tower.mode : 'idle',
      props: view ? (view.workers || []).reduce(function (sum, worker) { return sum + (worker?.props.length || 0); }, 0) : 0,
      trailPoints: view?.trail ? view.trail.points || 0 : 0,
      activeEffects: view ? view.effects.length : 0,
      turnRings: view ? view.rings.mesh.count : 0,
      turnSummary: view ? turnSummarySnapshot(view) : null,
      pin: sharedPinOf(view),
      deltaCaps: view ? view.caps.mesh.count : 0,
      unreadDependents: view ? view.unreadCount || 0 : 0,
      timelineTicks: view?.lectern ? view.lectern.meshes.reduce(function (sum, mesh) { return sum + mesh.count; }, 0) : 0,
      director: directorSnapshot(),
      pointer: pointerSnapshot(),
      forecast: view ? forecastSnapshot(view) : null,
      hint: refs.hint?.el?.object3D?.visible ? refs.hint.title.getAttribute('value') : '',
      sources: state.sources.length,
      status: state.status
    };
  }

  /**
   * The chat on the table, or null (#1165, the AI's video call). Cheap, unlike
   * getState(): it is polled. `working`: a live chat in the middle of a turn;
   * `crew`: its sub-agents out at the playhead (crewAt).
   */
  function representedChat() {
    var session = state.dataset?.session;
    if (!state.active || !session || !view || state.entity?.status === 'idle') { return null; }
    var turns = state.dataset.turns || [];
    var last = turns[turns.length - 1];
    return {
      id: session.id,
      agent: session.agent || '',
      live: !!session.live,
      working: !!session.live && !!last && last.endedAt == null,
      color: actorColor(0),
      crew: crewAt(view, !!session.live)
    };
  }

  /**
   * The sub-agents out at the playhead, for their tiles in the video call:
   * { actor, id, label, color, docked, kind, file }. `kind` is the action in
   * progress ('' between two). In a live chat a sub-agent whose delegate step
   * still runs is out even when its last known step is over: it is thinking.
   */
  function crewAt(v, live) {
    var timeline = v.timeline;
    var at = v.cityState?.stepIndex ?? -1;
    return (v.workerInfo || []).filter(function (info) {
      var lane = timeline.actors[info.actor];
      if (!lane || lane.kind === 'main') { return false; }
      var spawn = timeline.steps[lane.spawnIndex];
      return info.present || info.docked || (live && info.finished && spawn?.status === 'running' && at >= timeline.count - 1);
    }).map(function (info) {
      var lane = timeline.actors[info.actor];
      var step = info.active ? info.step : null;
      var file = step && step.files.length === 1 ? v.files[step.files[0]] : null;
      return {
        actor: info.actor, id: lane.id, label: lane.label, color: lane.color, docked: !!info.docked,
        kind: step ? step.kind : '', file: file ? String(file.path).split('/').pop() : ''
      };
    });
  }

  function playbackCall(name) {
    return function () {
      var playback = state.playback;
      return playback ? playbackByPerson(name, arguments[0]) : undefined;
    };
  }

  root.CodeXRAgentFlowRuntime = {
    autoInit: autoInit,
    applySharedState: applySharedState,
    applyDataset: applyDataset,
    requestSources: requestSources,
    openSource: openSource,
    closeSession: closeSession,
    exportMetrics: requestMetricsExport, // #1129, metricsExport.js
    play: playbackCall('play'),
    pause: playbackCall('pause'),
    togglePlay: playbackCall('toggle'),
    seek: playbackCall('seek'),
    stepForward: playbackCall('stepForward'),
    stepBack: playbackCall('stepBack'),
    nextTurn: playbackCall('nextTurn'),
    previousTurn: playbackCall('previousTurn'),
    setSpeed: playbackCall('setSpeed'),
    setRealTime: playbackCall('setRealTime'),
    setFollowLive: playbackCall('setFollowLive'),
    setToggle: setToggleByPerson,
    setDirector: function (enabled) { return setDirector(enabled, 'user'); },
    toggleDirector: toggleDirector,
    getState: debugSnapshot,
    representedChat: representedChat,
    // #541: read by "Show in scene" (analysis-table sceneHighlight.js).
    highlightEntities: function () { return highlightEntitiesOf(view); },
    highlightBox: function (index, floor) { return highlightBoxOf(view, index, floor); },
    // #1141: the chat's agent or the editor points at a file (sceneReveal.js); clearPointer ends it.
    pointAt: pointAt,
    clearPointer: clearPointer,
    // #1127: a turn's summary card (null when the dataset has none for it), closed with hideTurnSummary.
    showTurnSummary: function (turnIndex) {
      var model = view ? showTurnSummary(view, Number(turnIndex), 'manual') : null;
      if (model) { shareTurnCard(); }
      return model;
    },
    hideTurnSummary: function () { if (view) { hideTurnSummaryByPerson(view); } },
    __testing: {
      turnSummaryModel: turnSummaryModel,
      turnSummaryTrigger: turnSummaryTrigger,
      turnSummaryPanelLines: turnSummaryPanelLines,
      formatDuration: formatDuration,
      SUMMARY: SUMMARY,
      turnSummarySnapshot: function () { return turnSummarySnapshot(view); },
      toggleTurnSummary: function (turnIndex) { return view ? toggleTurnSummary(view, turnIndex) : null; },
      focusSummaryFile: function (fileIndex) { return view ? focusSummaryFile(view, fileIndex) : null; },
      turnAtStep: turnAtStep,
      TURN_CHIP: TURN_CHIP,
      turnChipAt: turnChipAt,
      paintTurnChips: paintTurnChips,
      setTurnChipHover: setTurnChipHover,
      dismissTurnHint: dismissTurnHint,
      handleMetricsExport: handleMetricsExport,
      // #1177: the shared table.
      shared: shared,
      playbackByPerson: playbackByPerson,
      togglePinByPerson: togglePinByPerson,
      setToggleByPerson: setToggleByPerson,
      sharedPinOf: sharedPinOf,
      POINTER: POINTER,
      pointerFileIndex: pointerFileIndex,
      crewAt: crewAt,
      pointerFloorIndex: pointerFloorIndex,
      replayStart: replayStart,
      settleView: settleView,
      sceneSnapshot: sceneSnapshot,
      MODE: MODE,
      COLORS: COLORS,
      ROOT_POSITION: ROOT_POSITION,
      CITY_COMPONENT: CITY_COMPONENT,
      state: state,
      normalizeDataset: normalizeDataset,
      buildTimeline: buildTimeline,
      workersAt: workersAt,
      hangarPlan: hangarPlan,
      airfieldAt: airfieldAt,
      baySpot: baySpot,
      padSpot: padSpot,
      towerDock: towerDock,
      airfieldSnapshot: function () { return airfieldSnapshot(view); },
      stationCardModel: stationCardModel,
      pickFromIntersection: pickFromIntersection,
      REFACTOR: REFACTOR,
      refactorSlotAt: refactorSlotAt,
      buildRefactorProposal: buildRefactorProposal,
      refactorCardModel: refactorCardModel,
      createRefactorGesture: createRefactorGesture,
      refactorSnapshot: function () { return refactorSnapshot(view); },
      refactorGesture: function () { return view?.refactor?.gesture || null; },
      floorNearLocal: function (point, reach) { return view ? floorNearLocal(view, point, reach) : null; },
      applyRefactorMarkers: applyRefactorMarkers,
      handleRefactorPreviewResult: handleRefactorPreviewResult,
      handleRefactorAdded: handleRefactorAdded,
      handleRefactorRefused: handleRefactorRefused,
      refactorSameFamily: refactorSameFamily,
      HANGAR: HANGAR,
      skinFor: skinFor,
      setWorkerSkin: setWorkerSkin,
      SKIN_KINDS: SKIN_KINDS,
      actorColor: actorColor,
      ACTOR_PALETTE: ACTOR_PALETTE,
      plateHeightOf: plateHeightOf,
      ACCORDION: ACCORDION,
      accordionTargetAt: accordionTargetAt,
      accordionLayout: accordionLayout,
      accordionLabelSet: accordionLabelSet,
      accordionTopY: accordionTopY,
      writeAccordionOffsets: writeAccordionOffsets,
      closeAccordionNow: closeAccordionNow,
      leaderEndY: leaderEndY,
      legendTarget: legendTarget,
      cityFloorMidY: floorApi.getFloorMidY,
      focusFilesOf: focusFilesOf,
      legendFocusFiles: legendFocusFiles,
      mergeFocus: mergeFocus,
      occludersOf: occludersOf,
      segmentHitsBox: segmentHitsBox,
      SEE_THROUGH_STYLES: SEE_THROUGH_STYLES,
      stateAt: stateAt,
      heightForLoc: heightForLoc,
      isOutsideFile: isOutsideFile,
      layoutSignature: layoutSignature,
      planLiveUpdate: planLiveUpdate,
      metricsModel: metricsModel,
      stepLine: stepLine,
      sceneText: sceneText,
      batchFragmentFor: batchFragmentFor,
      TEXT_BATCH_FRAGMENT: TEXT_BATCH_FRAGMENT,
      colorPart: colorPart,
      isMsdfTextMesh: isMsdfTextMesh,
      prewarmShaders: prewarmShaders,
      stepVerb: stepVerb,
      relativeTime: relativeTime,
      sourcesPage: sourcesPage,
      formatSigned: formatSigned,
      createPlayback: createPlayback,
      DIRECTOR: DIRECTOR,
      createDirectorPlanner: createDirectorPlanner,
      directorShotForStep: directorShotForStep,
      directorPose: directorPose,
      directorEase: directorEase,
      directorFlightMs: directorFlightMs,
      directorSnapshot: directorSnapshot,
      SPEED_PRESETS: SPEED_PRESETS,
      kindColor: kindColor,
      turnColor: turnColor,
      heatCategory: heatCategory,
      heatColor: heatColor,
      replayColor: replayColor,
      deltaCapStyle: deltaCapStyle,
      districtTone: districtTone,
      mixHex: mixHex,
      normalizeEntity: normalizeEntity,
      canDeleteSource: canDeleteSource,
      askDeleteSourceAt: askDeleteSourceAt,
      cancelDeleteSource: cancelDeleteSource,
      deleteSource: deleteSource,
      refs: refs,
      isAgentFlowActiveOrActivating: isAgentFlowActiveOrActivating,
      activate: activate,
      deactivate: deactivate,
      selectMode: selectMode,
      normalizeFloors: normalizeFloors,
      floorViewsAt: floorViewsAt,
      floorStands: floorStands,
      showTooltip: showTooltip,
      tooltipModel: tooltipModel,
      legendModel: legendModel,
      editorTargetOf: editorTargetOf,
      togglePin: togglePin,
      layoutLegends: layoutLegends,
      bindLegendClicks: bindLegendClicks,
      pointerOnLegend: pointerOnLegend,
      skylineY: skylineY,
      cloudAltitude: cloudAltitude,
      FORECAST_SKY: FORECAST_SKY,
      normalizeForecast: normalizeForecast,
      forecastCells: forecastCells,
      forecastStorms: forecastStorms,
      riskyEditAt: riskyEditAt,
      turnStormSummary: turnStormSummary,
      riskCardModel: riskCardModel,
      forecastPanelLine: forecastPanelLine,
      forecastSnapshot: function () { return forecastSnapshot(view); },
      ufoAltitude: ufoAltitude,
      legendAltitude: legendAltitude,
      planetAltitude: planetAltitude,
      SKY: SKY,
      PLANET_BODIES: PLANET_BODIES,
      PLANET_SPECS: PLANET_SPECS,
      planetForIndex: planetForIndex,
      planetSpot: planetSpot,
      mcpRelaySpot: mcpRelaySpot,
      mcpFirstCalls: mcpFirstCalls,
      calledServerOrder: calledServerOrder,
      idleServersAt: idleServersAt,
      MCP_ROW: MCP_ROW,
      planetCardModel: planetCardModel,
      refreshMcpSky: refreshMcpSky,
      crowdGroups: crowdGroups,
      spreadGroup: spreadGroup,
      CROWD_GAP: CROWD_GAP,
      crowdTagLayout: crowdTagLayout,
      leaderStart: leaderStart,
      mcpSkySnapshot: function () { return mcpSkySnapshot(view); },
      labelPlacements: function () { return view?.placer?.snapshot() || []; },
      MCP_SKY: MCP_SKY,
      share: shareApi,
      getView: function () { return view; }
    },
    destroy: function () {
      state.playback?.dispose();
      state.disposables.forEach(function (dispose) { if (typeof dispose === 'function') { dispose(); } });
      state.disposables = [];
      state.unsubscribeBudget?.();
      state.unsubscribeBudget = null;
      state.unregisterMode?.();
      state.unregisterPanel?.();
      state.unregisterLifecycle?.();
      state.unregisterMode = null;
      state.unregisterPanel = null;
      state.unregisterLifecycle = null;
      state.collaborationRegistered = false;
      removeRoot();
      refs.panel = null;
      state.initialized = false;
    }
  };

  if (doc()) {
    if (doc().readyState === 'loading') { doc().addEventListener('DOMContentLoaded', autoInit, { once: true }); }
    else { autoInit(); }
  }
})(typeof window !== 'undefined' ? window : this);
