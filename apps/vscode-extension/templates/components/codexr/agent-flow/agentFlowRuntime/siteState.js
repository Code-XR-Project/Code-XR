// == agentFlowRuntime.js | siteState (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Site state from the playhead -------------------------------------------

  /** Files written in a turn up to (and including) a step. */
  function writtenInTurn(v, step) {
    var files = {};
    for (var i = step.index; i >= 0; i -= 1) {
      var other = v.timeline.steps[i];
      if (other.turn !== step.turn) { break; }
      if (other.kind === 'write' && !other.noEffect) { other.files.forEach(function (fileIndex) { files[fileIndex] = true; }); }
    }
    return Object.keys(files).map(Number);
  }

  /**
   * Everything the playhead implies on the site: scaffolds on active writes,
   * foundations under created files, hazard stripes on blind writes, amber
   * tape round unread dependents, red tape after a failed run, the tower
   * state and each worker's props.
   */
  function syncSite(v, cityState, workers) {
    var scaffolds = {};
    var warning = {};
    var tower = 'idle';
    workers.forEach(function (info) {
      if (!info.active || !info.step) { return; }
      var step = info.step;
      if (step.kind === 'write' && !step.noEffect) {
        step.files.forEach(function (fileIndex) {
          // A file the step deletes is torn down, not built: no scaffold, no crane (#594).
          if (step.deletes && step.deletes.indexOf(fileIndex) >= 0) { return; }
          var created = v.files[fileIndex].created && cityState.files[fileIndex]?.touches.writes <= 1;
          scaffolds[fileIndex] = created ? COLORS.created : '#fdba74';
        });
      }
      if (step.kind === 'execute') {
        tower = step.failed ? 'failed' : 'ok';
        if (step.failed) { writtenInTurn(v, step).forEach(function (fileIndex) { warning[fileIndex] = true; }); }
      }
    });
    v.city.scaffoldIndexes().forEach(function (fileIndex) {
      if (!scaffolds[fileIndex]) { v.city.removeScaffold(fileIndex); }
    });
    Object.keys(scaffolds).forEach(function (key) {
      v.city.addScaffold(Number(key), { color: scaffolds[key], crane: true });
    });
    setTowerMode(v, tower);
    var unread = state.toggles.blast ? unreadDependentSet(v, cityState) : {};
    cityState.files.forEach(function (fileState, index) {
      var standing = fileState.visible && !fileState.deleted;
      v.city.setFoundation(index, standing && v.files[index].created);
      v.city.setHazard(index, standing && fileState.blind ? 'blind' : null, 'blind');
      v.city.setHazard(index, standing && unread[index] ? 'unread' : null, 'unread');
      v.city.setHazard(index, standing && warning[index] ? 'warning' : null, 'warning');
    });
    workers.forEach(function (info) {
      var worker = v.workers?.[info.actor];
      if (worker) { syncWorkerProps(v, worker, info); setWorkerMonitor(v, worker, info.monitoring); }
    });
    syncAirfield(v, workers);
    syncMcpSky(v, workers);
    syncDependencyView(v, cityState, workers);
  }

  /** The worker standing for a step's actor (for labels), or null. */
  function workerRest(v, actorIndex) {
    var worker = v.workers?.[actorIndex];
    return worker?.rest || null;
  }
