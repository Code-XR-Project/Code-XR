// == agentFlowRuntime.js | dependencyView (assembled per manifest.json; see COMPONENTS.md) ==
  // The dependencies of the project as a view of the table (#1548,
  // docs/agent-flow/dependencies-view.md). The buildings sink into their lots
  // and every file with dependencies rises over its own as a star; the agents
  // work on the same picture. The city stays alive underneath (heights,
  // colours, floors), only out of sight, so it comes back as it was.
  //
  // What stands on a file asks the city where it is (getBuildingTop,
  // getFootprint...): `places` makes it answer with the star, and the UFOs,
  // beams, legends and leaders follow without knowing which view is up.

  var DEPENDENCY_VIEW = 'dependencies';
  var DEPENDENCY_COLORS = {
    // Both ends of a dependency, seen from the file being looked at.
    uses: '#7dd3fc',
    usedBy: '#fdba74',
    unread: COLORS.unread,
    plain: '#64748b'
  };

  /** The places the files have now when it is not their building, or null. */
  function placesOf(v) { return v?.city?.state?.places || null; }

  function dependencyViewUnavailable(v) {
    if (!v.dataset.dependencies) { return 'The dependencies of the project are not ready yet.'; }
    return v.dataset.dependencies.length ? '' : 'No file of this project uses another one.';
  }

  // -- The buildings step aside ------------------------------------------------------

  /** Everything of the city that stands on the ground; the ground and its names stay. */
  function cityBlocks(v) {
    return [v.city.state.group, v.buildingsEl.getObject3D?.('mesh'), v.buildingsEl.getObject3D?.('floors')].filter(Boolean);
  }

  var UNHIT = function () {};

  /** Presses the buildings into the table: 1 stands, 0 is gone and out of the pointer's way. */
  function pressCity(v, share) {
    cityBlocks(v).forEach(function (block) {
      block.scale.y = Math.max(0.0001, share);
      block.visible = share > 0.01;
      if (share < 1 && block.raycast !== UNHIT) {
        block.userData.codexrRaycast = Object.prototype.hasOwnProperty.call(block, 'raycast') ? block.raycast : null;
        block.raycast = UNHIT;
      } else if (share >= 1 && block.raycast === UNHIT) {
        if (block.userData.codexrRaycast) { block.raycast = block.userData.codexrRaycast; } else { delete block.raycast; }
      }
    });
  }

  // -- In and out ----------------------------------------------------------------------

  function enterDependencyView(v, animate) {
    // Asked for again while the stars were still coming down: they turn back from where they are.
    var risen = v.starSky ? v.starSky.mix : 0;
    if (v.starSky) { disposeStarSky(v, v.starSky); }
    closeAccordionNow(v);
    var sky = v.starSky = buildStarSky(v, dependencyGraph(v.files.length, v.dataset.dependencies));
    v.city.state.places = sky.places;
    sky.mix = animate && state.motion ? risen : 1;
    pressCity(v, 1 - sky.mix);
    refreshMcpSky(v);
    renderRefactorMarkers(v);
    moveCrew(v, animate);
  }

  function leaveDependencyView(v, animate) {
    var sky = v.starSky;
    if (!sky) { return; }
    v.city.state.places = null;
    hideStarNames(v);
    refreshMcpSky(v);
    // Another view takes the table at once: only the city waits for the stars to come down.
    if (animate && state.motion && state.sceneView === CITY_VIEW) { sky.mixTo = 0; } else { endDependencyView(v); }
    if (v.cityState) { syncAccordion(v, v.cityState, false); }
    renderRefactorMarkers(v);
    moveCrew(v, animate);
  }

  function endDependencyView(v) {
    if (!v.starSky) { return; }
    disposeStarSky(v, v.starSky);
    v.starSky = null;
    removeStarNames(v);
    pressCity(v, 1);
  }

  /** The agents fly over to where their files are now; what they left behind them starts again from there. */
  function moveCrew(v, animate) {
    if (!v.cityState || !v.workerInfo) { return; }
    var before = (v.workers || []).map(function (worker) {
      var hovering = worker?.present && worker.group.visible;
      if (worker?.hop || worker?.route) { endFlight(worker); }
      return hovering ? { x: worker.group.position.x, y: worker.group.position.y - WORKER_HOVER, z: worker.group.position.z, ground: null } : null;
    });
    placeWorkersAt(v, v.cityState.stepIndex, v.workerInfo);
    if (!animate || !state.motion) { return; }
    (v.workers || []).forEach(function (worker, actor) {
      var to = worker?.rest;
      if (!before[actor] || !worker.present || !to) { return; }
      worker.rest = before[actor];
      setWorkerPosition(worker, before[actor]);
      startHop(v, worker, to, STAR_SKY.morphMs, null, true);
    });
  }

  /** Fresher data on the same plan: another graph moves the stars, the same one only repaints them. */
  function refreshDependencyView(v) {
    var graph = dependencyGraph(v.files.length, v.dataset.dependencies);
    if (v.starSky && JSON.stringify(graph.pairs) === JSON.stringify(v.starSky.graph.pairs)) { return; }
    enterDependencyView(v, false);
    if (v.cityState) { syncDependencyView(v, v.cityState, v.workerInfo); }
  }

  // -- What the playhead says ----------------------------------------------------------

  /** The files looked at: the ones agents work on now, the pinned one and the one under the pointer. */
  function litFiles(v, workers) {
    var lit = {};
    (workers || []).forEach(function (info) {
      if (!info.active || !info.step || info.step.target.type !== 'file') { return; }
      lit[info.step.target.primary] = 'agent';
    });
    if (v.pin && v.pin.file >= 0) { lit[v.pin.file] = lit[v.pin.file] || 'person'; }
    if (v.hoverFile >= 0) { lit[v.hoverFile] = lit[v.hoverFile] || 'person'; }
    return lit;
  }

  /** What each file is being used for now: 'read', 'write', 'search', 'failed', 'delete'. */
  function starFocus(workers) {
    var focus = {};
    (workers || []).forEach(function (info) {
      var step = info.active ? info.step : null;
      if (!step || step.kind === 'execute' || step.kind === 'wait') { return; }
      step.files.forEach(function (index) { focus[index] = step.failed ? 'failed' : step.kind; });
      (step.deletes || []).forEach(function (index) { focus[index] = 'delete'; });
    });
    return focus;
  }

  /** The colour and the light of a star: its branch until the agent comes, what it did there after. */
  function starLook(v, sky, index, focus, dimmed) {
    var fileState = v.cityState.files[index];
    var branch = sky.colours[index].star;
    if (state.toggles.heat) { return { hex: heatColor(fileState, v.outside[index]), glow: heatCategory(fileState) === 'untouched' ? 0 : 0.5 }; }
    if (focus) {
      var acting = focus === 'delete' ? COLORS.deltaUp : (focus === 'write' && fileState.created ? COLORS.created : kindColor(focus, focus === 'failed'));
      return { hex: acting, glow: focus === 'search' ? 0.7 : 1 };
    }
    var category = heatCategory(fileState);
    var hex = { created: COLORS.created, written: COLORS.write, read: COLORS.read, searched: mixHex(branch, COLORS.search, 0.35) }[category] || branch;
    var glow = { created: 0.42, written: 0.42, read: 0.3 }[category] || 0;
    return dimmed ? { hex: mixHex(hex, '#0b1220', 0.6), glow: 0 } : { hex: hex, glow: glow };
  }

  function paintStars(v, sky, focus, unread) {
    var involved = state.toggles.blast ? starsInvolved(v, sky) : null;
    var pointed = districtUnderPointer(v);
    v.files.forEach(function (file, index) {
      var fileState = v.cityState.files[index];
      var standing = fileState.visible && !fileState.deleted;
      setEased(sky.radius, index, standing ? starRadiusAt(sky.places.r[index], file, fileState.loc) : 0);
      var look = starLook(v, sky, index, focus[index], involved && !involved[index]);
      if (unread[index] && !focus[index]) { look = { hex: COLORS.unread, glow: 0.3 }; }
      if (pointed && pointed[index]) { look.glow = Math.max(look.glow, 0.75); }
      setEased(sky.glow, index, look.glow);
      setEasedColour(sky, sky.tint, index, look.hex, 1);
      setEasedColour(sky, sky.lotTint, index, mixHex(sky.colours[index].lot, look.hex, focus[index] ? 0.75 : 0), standing ? 1 : 0.5);
    });
  }

  /** The files of the folder under the pointer or pinned, which light up over it. */
  function districtUnderPointer(v) {
    var station = [v.hoverStation, v.pin?.station].find(isDistrictStation);
    if (!station) { return null; }
    var inside = {};
    districtFiles(v, station).forEach(function (index) { inside[index] = true; });
    return inside;
  }

  /** The changed files and every file that uses one: the rest steps back while Blast radius is on. */
  function starsInvolved(v, sky) {
    var involved = {};
    sky.graph.pairs.forEach(function (pair) {
      if (v.cityState.files[pair[1]].touches.writes > 0) { involved[pair[0]] = involved[pair[1]] = true; }
    });
    v.cityState.files.forEach(function (fileState, index) { if (fileState.touches.writes > 0) { involved[index] = true; } });
    return involved;
  }

  /** How strong an idle dependency may be: the more there are, the fainter each. */
  function plainStrength(count) { return Math.max(0.045, Math.min(0.6, 3 / Math.sqrt(Math.max(1, count)))); }

  function paintLinks(v, sky, lit, focus) {
    var roles = dependencyRoles(sky.graph, v.cityState.files, lit);
    var looking = roles.some(function (role) { return role === 'uses' || role === 'usedBy'; });
    var plain = plainStrength(roles.length) * (looking || state.toggles.blast ? 0.45 : 1);
    var styles = {
      gone: { hex: '#000000', strength: 0, width: 0 },
      plain: { hex: DEPENDENCY_COLORS.plain, strength: plain, width: 1 },
      reached: { hex: DEPENDENCY_COLORS.usedBy, strength: 0.32, width: 1.3 },
      unread: { hex: DEPENDENCY_COLORS.unread, strength: 0.7, width: 1.8 },
      uses: { hex: DEPENDENCY_COLORS.uses, strength: 0.85, width: 2.1 },
      usedBy: { hex: DEPENDENCY_COLORS.usedBy, strength: 0.85, width: 2.1 }
    };
    roles.forEach(function (role, index) {
      var style = styles[role];
      setEasedColour(sky, sky.linkTint, index, style.hex, style.strength);
      setEased(sky.linkWidth, index, style.width);
      // A change travels to who uses the file; a read brings what the file uses to it.
      var pair = sky.graph.pairs[index];
      var flow = 0;
      if (focus[pair[1]] === 'write' || focus[pair[1]] === 'delete') { flow = -1; } else if (role === 'uses' && focus[pair[0]] === 'read') { flow = -0.45; }
      if (role === 'gone') { flow = 0; }
      if (sky.flows[index] !== flow) { sky.flows[index] = flow; sky.flowsDirty = true; }
    });
  }

  /** The rings: amber round who uses a change and was not opened, red after a failed run, green round what is new. */
  function markStars(v, sky, unread) {
    var rings = Object.keys(unread).map(function (key) { return { file: Number(key), color: COLORS.unread, size: 1.7, tilt: 0.5, beat: true }; });
    v.city.hazardIndexes('warning').forEach(function (index) { rings.push({ file: index, color: COLORS.failed, size: 2.1, tilt: 0.9, beat: true }); });
    v.cityState.files.forEach(function (fileState, index) {
      if (fileState.created && fileState.visible && !fileState.deleted) { rings.push({ file: index, color: COLORS.created, size: 1.5, tilt: 0.25 }); }
    });
    if (v.pin && v.pin.file >= 0) { rings.push({ file: v.pin.file, color: '#f8fafc', size: 1.9, tilt: 0.12 }); }
    sky.rings = rings;
  }

  /** Everything the playhead and the pointers say, as targets the frames ease to. */
  function syncDependencyView(v, cityState, workers) {
    var sky = v.starSky;
    if (!sky || !cityState || !placesOf(v)) { return; }
    var lit = litFiles(v, workers);
    var focus = starFocus(workers);
    var unread = unreadUsers(sky.graph, cityState.files);
    v.unreadCount = Object.keys(unread).length;
    paintStars(v, sky, focus, unread);
    paintLinks(v, sky, lit, focus);
    markStars(v, sky, unread);
    syncStarNames(v, sky, lit);
    sky.keys = lookedAtKey(v);
  }

  function lookedAtKey(v) { return v.hoverFile + ':' + (v.hoverStation || '') + ':' + (v.pin ? v.pin.file + (v.pin.station || '') : ''); }

  function tickDependencyView(v, dt, now, camera) {
    var sky = v.starSky;
    if (!sky) { return; }
    if (placesOf(v) && sky.keys !== lookedAtKey(v)) { syncDependencyView(v, v.cityState, v.workerInfo); }
    if (tickStarSky(v, sky, dt, now)) { pressCity(v, 1 - easeInOutCubic(Math.min(1, sky.mix * 1.6))); }
    if (sky.mix <= 0 && sky.mixTo <= 0) { endDependencyView(v); return; }
    if (placesOf(v)) { faceStarNames(v, camera); }
  }

  /** What the file's card says of its dependencies, instead of what only the city shows. */
  function dependencyRows(v, fileIndex) {
    var graph = v.starSky?.graph;
    if (!graph || !placesOf(v)) { return null; }
    var level = graph.level[fileIndex];
    return [
      { label: 'Uses', value: String(graph.uses[fileIndex].length) },
      { label: 'Used by', value: String(graph.usedBy[fileIndex].length) },
      { label: 'Reaches', value: String(dependencyReach(graph, fileIndex).length) },
      { label: 'Level', value: level < 0 ? '-' : (level + 1) + ' of ' + (graph.top + 1) + (graph.circular[fileIndex] ? ', circular' : '') }
    ];
  }

  /** For the timeline invariant: what the view shows at the playhead, without what is on its way. */
  function dependencySnapshot(v) {
    var sky = placesOf(v) ? v.starSky : null;
    if (!sky) { return null; }
    var plain = function (values) { return Array.prototype.map.call(values.to, round4); };
    return {
      radius: plain(sky.radius), glow: plain(sky.glow), tint: plain(sky.tint), links: plain(sky.linkTint), widths: plain(sky.linkWidth),
      flows: Array.prototype.slice.call(sky.flows), rings: sky.rings.map(function (ring) { return ring.color + ring.file; }).sort()
    };
  }

  registerSceneView({
    id: DEPENDENCY_VIEW,
    label: 'Dependencies',
    toggles: ['trail', 'heat', 'blast'],
    available: dependencyViewUnavailable,
    enter: enterDependencyView,
    leave: leaveDependencyView,
    refresh: refreshDependencyView
    // tick and destroy are viewController.js's: the stars go on coming down when the city is already the view.
  });
