// == agentFlowRuntime.js | cityChange (assembled per manifest.json; see COMPONENTS.md) ==
  // The city goes from the variables it was drawn with to the ones just chosen
  // (#1573). The new city is built where it ends, and then its buildings, its
  // terraces and its colours are put back where they were on screen and taken
  // to their place. The way there is the shared city's (transitionAt): never
  // outside the two plans, so never off the table.

  var CITY_CHANGE_MS = 1300;

  function rectOf(item, y, h) { return { x: item.x, z: item.z, w: item.w, d: item.d, y: y, h: h }; }

  function colorsOf(mesh) { return mesh?.instanceColor ? mesh.instanceColor.array.slice() : null; }

  function cityMeshes(c) { return [c.buildings, c.floors, c.curvedFloors]; }

  /** The city as it is on screen now, also in the middle of a change. */
  function captureCity(v) {
    var c = v.city.state;
    return {
      files: c.files.map(function (file, index) { return rectOf(file, c.baseY[index], c.heights[index]); }),
      plates: c.ground.map(function (plate) { return Object.assign(rectOf(plate, plate.y0, plate.y1 - plate.y0), { station: plate.station }); }),
      colors: cityMeshes(c).map(colorsOf)
    };
  }

  /** What stands beside the buildings while a step is on: it is drawn where the building ends, so it waits. */
  function showCitySite(v, shown) {
    var c = v.city.state;
    [c.scaffolds, c.foundations, c.hazards].forEach(function (list) {
      Object.keys(list).forEach(function (key) {
        var object = list[key]?.group || list[key];
        if (object) { object.visible = shown && !(list === c.scaffolds && c.hiddenScaffolds?.[key]); }
      });
    });
    setNodeVisible(c.streetNamesEl, shown);
  }

  function writeCityMoment(v, change, t) {
    var c = v.city.state;
    c.files.forEach(function (file, index) {
      var to = change.to.files[index];
      var at = t < 1 ? cityKit.transitionAt(change.from.files[index], to, t) : to;
      file.x = at.x;
      file.z = at.z;
      file.w = at.w;
      file.d = at.d;
      c.baseY[index] = at.y;
      c.heights[index] = at.h;
      writeBuildingMatrix(c, index);
    });
    c.ground.forEach(function (plate, index) {
      var from = change.from.plates[index];
      var to = change.to.plates[index];
      var at = t < 1 ? cityKit.transitionAt(from, to, t, true) : to;
      plate.x = at.x;
      plate.z = at.z;
      plate.w = at.w;
      plate.d = at.d;
      plate.y0 = at.y;
      plate.y1 = at.y + at.h;
      writePlate(c, c.plates, index, plate);
    });
    c.plates.instanceMatrix.needsUpdate = true;
    c.plates.boundingSphere = null;
    c.plates.boundingBox = null;
    cityMeshes(c).forEach(function (mesh, order) {
      var before = change.from.colors[order];
      var after = change.to.colors[order];
      if (!mesh?.instanceColor || !before || !after || before.length !== after.length) { return; }
      var shown = mesh.instanceColor.array;
      for (var i = 0; i < shown.length; i += 1) { shown[i] = before[i] + (after[i] - before[i]) * t; }
      mesh.instanceColor.needsUpdate = true;
    });
    markBuildingsDirty(c);
    markFloorsDirty(c);
  }

  /** The terraces of `from` in the order of `to`: another plan can list the folders in another order. */
  function platesInOrder(from, to) {
    var byStation = new Map(from.map(function (plate) { return [plate.station, plate]; }));
    return to.map(function (plate) { return byStation.get(plate.station) || null; });
  }

  /** Takes the city from `from` (captureCity) to how it is drawn now. The transport waits for it. */
  function startCityChange(v, from) {
    var to = captureCity(v);
    if (!state.motion || from.files.length !== to.files.length) { return false; }
    v.cityChange = { from: Object.assign({}, from, { plates: platesInOrder(from.plates, to.plates) }), to: to, age: 0 };
    showCitySite(v, false);
    writeCityMoment(v, v.cityChange, 0);
    state.playback?.hopStarted();
    return true;
  }

  /** Puts a change that is on its way at its end. `quiet`: the caller releases the transport. */
  function finishCityChange(v, quiet) {
    var change = v?.cityChange;
    if (!change) { return; }
    v.cityChange = null;
    writeCityMoment(v, change, 1);
    showCitySite(v, true);
    v.overlaysDirty = true;
    if (!quiet && !(v.workers || []).some(function (worker) { return !!worker?.hop; })) { state.playback?.hopFinished(); }
  }

  function tickCityChange(v, dt) {
    var change = v.cityChange;
    if (!change) { return; }
    change.age += dt;
    if (change.age >= CITY_CHANGE_MS) { finishCityChange(v); return; }
    writeCityMoment(v, change, change.age / CITY_CHANGE_MS);
  }

  /** Another choice of variables: { area?, height?, color? }, the rest as it was. */
  function setCityVariables(change) {
    var next = normalizeCityChoice(Object.assign({}, state.city, change));
    if (CITY_DIMENSIONS.every(function (dimension) { return next[dimension.id] === state.city[dimension.id]; })) { return false; }
    var inCity = !!view && shownSceneView(view).id === CITY_VIEW;
    var from = inCity ? captureCity(view) : null;
    state.city = next;
    if (state.dataset) {
      applyDataset(state.dataset);
      if (from && view) { startCityChange(view, from); }
    }
    renderPanel();
    return true;
  }

  /** The person chose a variable: everybody's city changes, and it is on the table to be seen. */
  function setCityVariableByPerson(dimensionId, variable) {
    if (!isCityVariable(dimensionId, variable)) { return false; }
    var reason = cityVariableUnavailable(state.dataset, variable);
    if (reason) { setStatus(reason, false); renderPanel(); return false; }
    if (state.sceneView !== CITY_VIEW) { setSceneViewByPerson(CITY_VIEW); }
    // The heat view paints every building: the colour that was asked for would not be seen.
    if (dimensionId === 'color' && state.toggles.heat) { setToggleByPerson('heat', false); }
    var change = {};
    change[dimensionId] = variable;
    var changed = setCityVariables(change);
    if (changed) { shareCityVariables(); }
    return changed;
  }

  function resetCityVariablesByPerson() {
    var changed = setCityVariables(CITY_DEFAULTS);
    if (changed) { shareCityVariables(); }
    return changed;
  }

  function shareCityVariables() { shared.toggles?.shareItem('city', Object.assign({}, state.city)); }
