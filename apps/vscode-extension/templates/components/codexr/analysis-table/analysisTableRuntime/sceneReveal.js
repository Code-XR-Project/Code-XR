// == analysisTableRuntime.js | sceneReveal (assembled per manifest.json; see COMPONENTS.md) ==
  // #178: "Reveal in XR scene". The editor (VS Code or the Code-XR IDE) asks
  // the analysis server, which sends `reveal-in-scene` { path } to the room,
  // the path relative to the analysed folder. In the classic analysis the
  // file's element in the chart on the table gets a marker over it and its
  // Babia legend; in the dependency graph its node's card is pinned and
  // marked. Only a page on this machine acts on it: a guest's view never
  // jumps because the host clicked something in the editor.
  var REVEAL_MESSAGE = 'reveal-in-scene';
  var REVEAL_MARKER_ID = 'codexr-reveal-marker';
  var REVEAL_DURATION_MS = 8000;
  var REVEAL_COLOR = '#2fb0ff';
  var revealState = { marker: null, target: null, hoverHost: null, timer: null, registered: false, bounds: null, poll: null, last: null };
  // #646: the briefing's "Show in XR" names the analysis to switch to first; #1006: the futures panels open the futures cities.
  var REVEAL_MODE_IDS = { 'dependency-graph': 'dependency-graph', evolution: 'project-evolution', futures: 'futures' };
  var REVEAL_POLL_MS = 250;
  var REVEAL_POLL_LIMIT = 60;

  function revealIsLocalPage() {
    var host = String(root.location?.hostname || '');
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  }

  function normalizeRevealPath(value) {
    return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  }

  function revealMode() {
    return root.CodeXRAnalysisModeRuntime?.getState?.()?.mode || 'single';
  }

  // The chart entity of the file: Babia keeps the data row on boats
  // (babiaRawData) and the x label on bars and cylinders (babia-name). An
  // exact relative path wins; a bare file name is the fallback for charts
  // whose rows only carry it.
  function chartElementForPath(relativePath) {
    var doc = root.document;
    var chart = doc?.getElementById?.('chart');
    if (!chart?.querySelectorAll) { return null; }
    var fileName = relativePath.split('/').pop();
    var fallback = null;
    var elements = chart.querySelectorAll('*');
    for (var index = 0; index < elements.length; index++) {
      var element = elements[index];
      var raw = element.babiaRawData;
      var label = element.getAttribute?.('babia-name');
      if ((raw && normalizeRevealPath(raw.relativePath) === relativePath) || label === relativePath) {
        return element;
      }
      if (!fallback && ((raw && !raw.relativePath && raw.fileName === fileName) || (label && label === fileName))) {
        fallback = element;
      }
    }
    return fallback;
  }

  function dependencyElementForPath(relativePath) {
    var graph = root.document?.querySelector?.('[codexr-dependency-graph]');
    return graph?.components?.['codexr-dependency-graph']?.revealFile?.(relativePath) || null;
  }

  // The element a pointer would hover to get the element's label: the bar or
  // cylinder body (babia-bar / babia-cyl listen on their `box` child, not on
  // the babia-name wrapper the reveal finds), the element itself otherwise.
  function revealHoverHost(target) {
    var components = target?.components || {};
    return components['babia-bar']?.box || components['babia-cyl']?.box || target;
  }

  /** True when a real cursor (mouse or controller) is on `host` right now. */
  function pointerRestsOn(host) {
    var cursors = root.document?.querySelectorAll?.('[cursor]') || [];
    for (var index = 0; index < cursors.length; index++) {
      if (cursors[index]?.components?.cursor?.intersectedEl === host) { return true; }
    }
    return false;
  }

  // The hover a pointer would make, as A-Frame's cursor makes it: on the
  // hovered body and bubbling. Without bubbles the reveal showed no label at
  // all: on boats the classic analysis answers a hover with the drill-down
  // preview card, listened for on the scene; on bars the label listens on
  // the bar body. Babia's boats track hover per cursor (detail.cursorEl), so
  // this detail-less hover is its own entry and never takes a real one.
  function startRevealHover(target) {
    var host = revealHoverHost(target);
    revealState.hoverHost = host;
    if (host?.dispatchEvent && root.CustomEvent) { host.dispatchEvent(new root.CustomEvent('mouseenter', { bubbles: true })); }
  }

  // Ends that hover, unless the real pointer has come to rest on the element
  // meanwhile: then the label is the pointer's. A boats lot still gets the
  // leave without bubbling, which only drops Babia's entry for this hover
  // (its listener is a capture one) and leaves the scene's card alone.
  function endRevealHover() {
    var host = revealState.hoverHost;
    revealState.hoverHost = null;
    if (!host?.dispatchEvent || !root.CustomEvent) { return; }
    var rests = pointerRestsOn(host);
    if (rests && !host.babiaFigure) { return; }
    host.dispatchEvent(new root.CustomEvent('mouseleave', { bubbles: !rests }));
  }

  function clearRevealMarker() {
    if (revealState.timer) { root.clearTimeout?.(revealState.timer); }
    revealState.timer = null;
    if (revealState.marker?.parentNode) { revealState.marker.parentNode.removeChild(revealState.marker); }
    revealState.marker = null;
    endRevealHover();
    revealState.target = null;
  }

  // A cone pointing down at the element plus a ring around its foot, in world
  // coordinates (the marker hangs from the scene, so the table's scale and
  // the chart's rotation do not distort it), bobbing for a few seconds.
  function showRevealMarker(target) {
    var doc = root.document;
    var scene = doc?.querySelector?.('a-scene');
    var THREE = root.AFRAME?.THREE;
    if (!scene || !THREE || !target.object3D) { return false; }
    var box = new THREE.Box3().setFromObject(target.object3D);
    if (box.isEmpty()) { return false; }
    var center = box.getCenter(new THREE.Vector3());
    var size = box.getSize(new THREE.Vector3());
    var span = Math.min(Math.max(Math.max(size.x, size.z), 0.25), 3);
    var lift = Math.min(Math.max(span * 0.6, 0.35), 1.5);
    // What a fly-to frames (#635): the element and the cone hanging over it.
    revealState.bounds = { minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y + lift, maxZ: box.max.z };
    clearRevealMarker();
    var marker = doc.createElement('a-entity');
    marker.id = REVEAL_MARKER_ID;
    marker.setAttribute('data-codexr-role', 'reveal-marker');
    marker.setAttribute('position', center.x + ' ' + (box.max.y + lift) + ' ' + center.z);
    var cone = doc.createElement('a-entity');
    cone.setAttribute('geometry', 'primitive: cone; radiusBottom: ' + (lift * 0.35) + '; radiusTop: 0; height: ' + (lift * 0.7));
    cone.setAttribute('material', 'color: ' + REVEAL_COLOR + '; shader: flat');
    cone.setAttribute('rotation', '180 0 0');
    cone.setAttribute('animation', 'property: position; from: 0 0 0; to: 0 ' + (lift * 0.25) + ' 0; dir: alternate; loop: true; dur: 600; easing: easeInOutSine');
    var ring = doc.createElement('a-entity');
    ring.setAttribute('geometry', 'primitive: ring; radiusInner: ' + (span * 0.6) + '; radiusOuter: ' + (span * 0.6 + Math.max(span * 0.08, 0.03)));
    ring.setAttribute('material', 'color: ' + REVEAL_COLOR + '; shader: flat; side: double');
    ring.setAttribute('rotation', '-90 0 0');
    ring.setAttribute('position', '0 ' + (box.min.y - box.max.y - lift + 0.01) + ' 0');
    marker.appendChild(cone);
    marker.appendChild(ring);
    scene.appendChild(marker);
    revealState.marker = marker;
    revealState.target = target;
    // The same label (or drill-down card) a pointer resting on it would show.
    startRevealHover(target);
    revealState.timer = root.setTimeout?.(clearRevealMarker, REVEAL_DURATION_MS) || null;
    return true;
  }

  /**
   * #1141: Agent Flow marks with its own beacon and legend (pointer.js)
   * and never flies: the viewer keeps their camera, also with `fly: true`.
   * `by` is the chat's agent that points, `functionName` the floor to mark.
   * Only `moveCamera` (#1148, the person typed `/code-xr focus`) takes it there.
   */
  function pointInAgentFlow(relativePath, details) {
    var runtime = root.CodeXRAgentFlowRuntime;
    if (typeof runtime?.pointAt !== 'function') { return { shown: false }; }
    return runtime.pointAt({ path: relativePath, by: details?.by, functionName: details?.function, moveCamera: details?.moveCamera === true });
  }

  /** Marks the file in the analysis on show; false when the scene does not show it. */
  function revealInScene(path, details) {
    var relativePath = normalizeRevealPath(path);
    if (!relativePath) { return false; }
    var mode = revealMode();
    if (mode === 'agent-flow') { return pointInAgentFlow(relativePath, details).shown; }
    var target = mode === 'dependency-graph' ? dependencyElementForPath(relativePath)
      : mode === 'single' ? chartElementForPath(relativePath)
        : null;
    return !!target && showRevealMarker(target);
  }

  /**
   * #635: marks the file like revealInScene and, on a desktop screen, flies
   * the camera to it (CodeXRCommonRuntime.flyCameraTo, docs/xr/fly-to.md).
   * In a headset the marker alone stays, as before. Returns { shown, flight }.
   */
  function focusInScene(path, options) {
    revealState.bounds = null;
    var shown = revealInScene(path);
    var flyTo = root.CodeXRCommonRuntime?.flyCameraTo;
    var flight = shown && revealState.bounds && typeof flyTo === 'function'
      ? flyTo(revealState.bounds, Object.assign({ label: normalizeRevealPath(path) }, options || {}))
      : { flown: false, reason: shown ? 'no-camera' : 'no-target' };
    return { shown: shown, flight: flight };
  }

  /**
   * #635: a reveal the host asked to fly to (`fly: true`, the Code-XR IDE):
   * the same routing as voice "fly to" (executor.js showFile). The table's
   * focus in the classic analysis and the dependency graph, the runtime's own
   * pin + flight in the forecast city and the evolution movie. In a headset
   * the flight declines and the mark alone stays. { mode, shown, flight }.
   */
  function flyToFileInScene(path, details) {
    var relativePath = normalizeRevealPath(path);
    var mode = revealMode();
    var outcome;
    if (!relativePath) {
      outcome = { shown: false, flight: null };
    } else if (mode === 'agent-flow') {
      outcome = pointInAgentFlow(relativePath, details);
    } else if (mode === 'forecast' && root.CodeXRForecastRuntime?.flyToFile) {
      outcome = root.CodeXRForecastRuntime.flyToFile(relativePath);
    } else if (mode === 'project-evolution' && root.CodeXRProjectEvolutionRuntime?.flyToFiles) {
      var evolution = root.CodeXRProjectEvolutionRuntime.flyToFiles([relativePath], relativePath);
      outcome = { shown: !!evolution && evolution.files > 0, flight: evolution || null };
    } else {
      outcome = focusInScene(relativePath);
    }
    revealState.last = { path: relativePath, mode: mode, fly: true, shown: !!outcome?.shown, flown: !!outcome?.flight?.flown };
    return outcome;
  }

  function cancelRevealPoll() {
    if (revealState.poll) { root.clearTimeout?.(revealState.poll); }
    revealState.poll = null;
  }

  // The graph draws its nodes a moment after the mode switch: wait for the
  // file's node (about 15 s at most), then mark it as a plain reveal would.
  function awaitDependencyNode(relativePath, attempt, fly) {
    revealState.poll = null;
    var target = revealMode() === 'dependency-graph' ? dependencyElementForPath(relativePath) : null;
    if (target) {
      // #635: with fly (the Code-XR IDE) the camera flies to the node as well.
      if (fly) { flyToFileInScene(relativePath); } else { showRevealMarker(target); }
      return;
    }
    if (attempt < REVEAL_POLL_LIMIT) {
      revealState.poll = root.setTimeout?.(function () { awaitDependencyNode(relativePath, attempt + 1, fly); }, REVEAL_POLL_MS) || null;
    }
  }

  /**
   * #646: switches the scene to the analysis the editor named, as a click on
   * the selector would, then marks the file there (the dependency graph; the
   * project evolution has no per-file mark). When the mode cannot be opened
   * (missing, disabled) the file is marked in the analysis on show.
   */
  function revealInMode(path, requested, fly) {
    var modeId = REVEAL_MODE_IDS[requested];
    var runtime = root.CodeXRAnalysisModeRuntime;
    var fallback = function () { return fly ? !!flyToFileInScene(path)?.shown : revealInScene(path); };
    if (!modeId || typeof runtime?.selectModeOption !== 'function') { return fallback(); }
    if (revealMode() !== modeId && !(runtime.selectModeOption(modeId) || {}).ok) { return fallback(); }
    var relativePath = normalizeRevealPath(path);
    if (modeId === 'dependency-graph' && relativePath) { awaitDependencyNode(relativePath, 0, fly); }
    return true;
  }

  function onRevealMessage(message) {
    cancelRevealPoll();
    var payload = message?.payload || {};
    // #1113: Code Forecast is paused. A host asking for it (risk lens "Show in XR",
    // briefing tour, team commands) gets the file shown in the open analysis instead.
    if (payload.mode === 'forecast' && root.CodeXRAnalysisModeRuntime?.isModePaused?.('forecast') === true) {
      if (!payload.path) { revealState.last = { path: '', mode: 'forecast', fly: false, shown: false, flown: null, reason: 'paused' }; return; }
      payload = Object.assign({}, payload, { mode: null, tour: false, team: null });
    }
    // #1013: the host's team commands: the Team layer, its replay or the newcomer tour (the runtime opens the forecast itself).
    if (payload.mode === 'forecast' && ['show', 'replay', 'tour'].indexOf(payload.team) >= 0 && root.CodeXRForecastRuntime?.showTeam) {
      var forecast = root.CodeXRForecastRuntime;
      var answer = payload.team === 'tour' ? forecast.startNewcomerTour() : forecast.showTeam({ replay: payload.team === 'replay' });
      revealState.last = { path: '', mode: 'forecast', fly: false, shown: !!(answer?.started || answer?.shown), flown: null, team: payload.team, reason: answer?.reason || null };
      return;
    }
    // #646: the Project Briefing's "Tour in XR" starts the Briefing tour (it opens the forecast itself).
    if (payload.mode === 'forecast' && payload.tour === true && root.CodeXRForecastRuntime?.startTour) {
      var started = root.CodeXRForecastRuntime.startTour();
      revealState.last = { path: normalizeRevealPath(payload.path), mode: 'forecast', fly: false, shown: !!started?.started, flown: null, tour: true };
      return;
    }
    var fly = payload.fly === true || payload.moveCamera === true;
    var relativePath = normalizeRevealPath(payload.path);
    // #637: the editor's risk lens asks for the Code Forecast, focused on the file.
    if (payload.mode === 'forecast' && root.CodeXRForecastRuntime?.reveal) {
      var forecastShown = root.CodeXRForecastRuntime.reveal(relativePath, { fly: fly });
      revealState.last = { path: relativePath, mode: 'forecast', fly: fly, shown: !!forecastShown, flown: null };
      return;
    }
    if (REVEAL_MODE_IDS[payload.mode]) {
      var switched = revealInMode(payload.path, payload.mode, fly);
      if (!fly) { revealState.last = { path: relativePath, mode: REVEAL_MODE_IDS[payload.mode], fly: false, shown: !!switched, flown: false }; }
      return;
    }
    // #635: the host asked to fly there too (the Code-XR IDE).
    if (fly) {
      flyToFileInScene(payload.path, payload);
      return;
    }
    var shown = revealInScene(payload.path, payload);
    revealState.last = { path: relativePath, mode: revealMode(), fly: false, shown: !!shown, flown: false };
  }

  function registerSceneReveal(attempt) {
    if (revealState.registered || !revealIsLocalPage()) { return; }
    var client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (typeof client?.onMessage !== 'function') {
      // The collaboration client can load after this runtime; a page with no
      // room (an offline export) simply never gets one.
      if (attempt < 60) { root.setTimeout?.(function () { registerSceneReveal(attempt + 1); }, attempt < 30 ? 100 : 1000)?.unref?.(); }
      return;
    }
    revealState.registered = true;
    client.onMessage(REVEAL_MESSAGE, onRevealMessage);
  }

  root.CodeXRSceneReveal = {
    reveal: revealInScene,
    focus: focusInScene,
    flyTo: flyToFileInScene,
    /** The last reveal the room asked for: { path, mode, fly, shown, flown } (null before one). */
    lastReveal: function () { return revealState.last ? Object.assign({}, revealState.last) : null; },
    clear: clearRevealMarker,
    __testing: {
      chartElementForPath: chartElementForPath,
      normalizeRevealPath: normalizeRevealPath,
      revealInMode: revealInMode,
      reset: function () { cancelRevealPoll(); clearRevealMarker(); revealState.registered = false; revealState.last = null; }
    }
  };
  if (root.document) { registerSceneReveal(0); }
