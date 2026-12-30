// == agentFlowRuntime.js | floorModel (assembled per manifest.json; see COMPONENTS.md) ==
  // Pure model of the function floors (docs/agent-flow/floors.md): a file's
  // floors are its functions bottom to top in source order; a floor stands
  // from the step that built it (bornStep, a seq; -1 = before the session),
  // remembers what was done to it, and lights in the verb's colour while the
  // current step works on it. The building's height is split evenly between
  // the floors standing at the playhead.

  var FLOOR_DARK = '#0b1220';
  // The second tone of a floor pair: the same hue, darker, so adjacent floors read apart
  // (cityFacades.js darkens the glass of the same floors, or the windows would hide it).
  var FLOOR_TWO_TONE = 0.3;

  /** A dataset file's floors, validated; [] when the file has none. */
  function normalizeFloors(raw) {
    if (!Array.isArray(raw)) { return []; }
    return raw.filter(function (floor) { return floor && typeof floor === 'object'; }).map(function (floor) {
      var start = Math.max(1, Math.floor(toNumber(floor.lineStart, 1)));
      return {
        name: String(floor.name || 'function'),
        lineStart: start,
        lineEnd: Math.max(start, Math.floor(toNumber(floor.lineEnd, start))),
        bornStep: Math.floor(toNumber(floor.bornStep, -1)),
        // The step that removed the function (it stands before it), or -1.
        diedStep: floor.diedStep === undefined || floor.diedStep === null ? -1 : Math.floor(toNumber(floor.diedStep, -1))
      };
    });
  }

  /** A step's floor touches, keeping only files it names and floors that exist. */
  function normalizeStepFloors(raw, files) {
    if (!Array.isArray(raw)) { return null; }
    var list = raw.filter(function (entry) {
      var index = Number(entry?.file);
      return Number.isInteger(index) && index >= 0 && index < files.length && Array.isArray(entry.floors);
    }).map(function (entry) {
      var count = files[Number(entry.file)].floors.length;
      return {
        file: Number(entry.file),
        floors: entry.floors.map(Number).filter(function (floor) { return Number.isInteger(floor) && floor >= 0 && floor < count; })
      };
    });
    return list.length ? list : null;
  }

  /** The floor indexes a step names for a file, or null when it has no floor detail there. */
  function stepFloorsOf(step, fileIndex) {
    if (!step?.floors) { return null; }
    for (var i = 0; i < step.floors.length; i += 1) {
      if (step.floors[i].file === fileIndex) { return step.floors[i].floors.length ? step.floors[i].floors : null; }
    }
    return null;
  }

  function initialFloorStates(file) {
    return (file.floors || []).map(function () { return { reads: 0, writes: 0, lastKind: null }; });
  }

  /** Folds one step into a file's floor states (stateAt calls it per touched file). */
  function applyStepToFloors(fileState, step) {
    var floors = stepFloorsOf(step, fileState.fileIndex);
    if (!floors || !fileState.floors) { return; }
    floors.forEach(function (floor) {
      var entry = fileState.floors[floor];
      if (!entry) { return; }
      if (step.kind === 'write') { entry.writes += 1; }
      if (step.kind === 'read') { entry.reads += 1; }
      entry.lastKind = step.kind;
    });
  }

  /** True when floor `floor` of `file` stands after the step with seq `seq` (-Infinity: before the session). */
  function floorStands(file, floor, seq) {
    var entry = file.floors[floor];
    var born = entry?.bornStep;
    var standing = born === undefined || born < 0 || born <= seq;
    return standing && !(entry && entry.diedStep >= 0 && entry.diedStep <= seq);
  }

  /** The floor's colour when nothing points at it: its own touches, else the building's colour. */
  function floorRestColor(buildingHex, entry, neutral) {
    if (entry && entry.writes > 0) { return mixHex(neutral, COLORS.write, 0.42); }
    if (entry && entry.reads > 0) { return mixHex(neutral, COLORS.read, 0.34); }
    return buildingHex;
  }

  function twoTone(hex, rank) {
    return rank % 2 === 1 ? mixHex(hex, FLOOR_DARK, FLOOR_TWO_TONE) : hex;
  }

  /**
   * The floors of one file at the playhead, bottom to top: floor index, name,
   * colour and whether it is lit (the current step works on it). `buildingHex`
   * is the colour applyColors chose for the whole building; `override` is
   * true when a view (heat, blast radius, a failure) owns that colour, so the
   * floors only two-tone it. `variableHex` is the building's colour while the
   * colours tell a variable of the city (cityVariables.js): every floor that
   * is not lit has it, whatever was done to it.
   */
  function floorViewsAt(file, fileState, current, buildingHex, outside, override, variableHex) {
    var floors = file.floors || [];
    if (!floors.length) { return []; }
    var seq = current ? current.seq : -Infinity;
    var lit = current && !override ? stepFloorsOf(current, file.index) : null;
    var neutral = baseColor(outside);
    // A step on this file with floor detail lights only its floors; the rest keep their own tint.
    var restHex = lit ? variableHex || replayColor(fileState, outside, null) : buildingHex;
    var views = [];
    floors.forEach(function (floor, index) {
      if (!floorStands(file, index, seq)) { return; }
      var isLit = !!lit && lit.indexOf(index) >= 0;
      var born = isLit && current.kind === 'write' && floor.bornStep === current.seq;
      var hex = isLit
        ? (born ? COLORS.created : kindColor(current.kind, current.failed))
        : (override || variableHex ? restHex : floorRestColor(restHex, fileState?.floors?.[index], neutral));
      views.push({ floor: index, name: floor.name, lit: isLit, born: born, kind: isLit ? current.kind : null, color: hex });
    });
    views.forEach(function (entry, rank) { if (!entry.lit) { entry.color = twoTone(entry.color, rank); } });
    return views;
  }
