// == agentFlowRuntime.js | cityVariables (assembled per manifest.json; see COMPONENTS.md) ==
  // What the city of Agent Flow draws with its area, its height and its colour
  // (docs/agent-flow/city-variables.md, #1573). Pure: a dataset goes in with
  // the plan of the server (lines of code) and comes out with the plan of the
  // chosen variables. What tells the agent's work is not on offer: a floor is
  // a function, a lit window is where the agent has been, and the file the
  // step works on keeps the colour of its action.
  //
  // `state.city` is what somebody chose, for the room; citySelection() is what
  // this session can draw of it.

  var CITY_ACTIVITY = 'activity';
  var CITY_SAME = 'same';
  var CITY_DEFAULTS = { area: 'lines', height: 'lines', color: CITY_ACTIVITY };
  var CITY_DIMENSIONS = [
    { id: 'area', label: 'Area', options: ['lines', 'complexity', 'functions', 'dependents', CITY_SAME] },
    { id: 'height', label: 'Height', options: ['lines', 'complexity', 'functions', 'dependents'] },
    { id: 'color', label: 'Color', options: [CITY_ACTIVITY, 'lines', 'complexity', 'functions', 'dependents', 'language'] }
  ];
  var CITY_VARIABLE_LABELS = {
    lines: 'Lines', complexity: 'Complexity', functions: 'Functions', dependents: 'Dependents',
    same: 'All the same', activity: 'AI activity', language: 'Language'
  };

  function cityDimension(id) { return CITY_DIMENSIONS.find(function (dimension) { return dimension.id === id; }) || null; }

  function isCityVariable(dimensionId, variable) { return !!cityDimension(dimensionId) && cityDimension(dimensionId).options.indexOf(variable) >= 0; }

  /** A choice with every dimension valid; what is missing or unknown is the default. */
  function normalizeCityChoice(raw) {
    var choice = {};
    CITY_DIMENSIONS.forEach(function (dimension) {
      choice[dimension.id] = isCityVariable(dimension.id, raw?.[dimension.id]) ? raw[dimension.id] : CITY_DEFAULTS[dimension.id];
    });
    return choice;
  }

  /** The analysis read the file: its zeros are zeros, not something unknown. */
  function isMeasured(file) { return !!file.language || file.loc > 0; }

  /** The functions standing after the step with seq `seq` (Infinity: at the end of the session). */
  function functionsAt(file, seq) {
    if (!file.floors?.length) { return file.functions; }
    return file.floors.reduce(function (count, floor, index) { return count + (floorStands(file, index, seq) ? 1 : 0); }, 0);
  }

  /** A file's number for a variable at the end of the session; null when it is unknown. */
  function cityValue(file, variable) {
    if (variable === CITY_SAME) { return 1; }
    if (variable === 'dependents') { return file.dependents < 0 ? null : file.dependents; }
    if (!isMeasured(file)) { return null; }
    if (variable === 'lines') { return file.loc; }
    if (variable === 'complexity') { return file.complexity; }
    if (variable === 'functions') { return functionsAt(file, Infinity) ?? null; }
    return variable === 'language' ? file.language || null : null;
  }

  /**
   * The same number when the session began, for the ground: a plan that
   * followed every edit would move the whole city while the agent works.
   */
  function cityBaseValue(file, variable) {
    if (variable === 'complexity' && isMeasured(file)) { return Math.max(0, file.complexity - (file.delta?.complexity || 0)); }
    if (variable === 'functions' && isMeasured(file)) { return file.baseFunctions ?? file.functions; }
    return cityValue(file, variable);
  }

  /** '' when this session can draw the variable, else why not. */
  function cityVariableUnavailable(dataset, variable) {
    if (!dataset || variable === 'lines' || variable === CITY_SAME || variable === CITY_ACTIVITY) { return ''; }
    var known = dataset.files.some(function (file) {
      var value = cityValue(file, variable);
      return typeof value === 'string' || value > 0;
    });
    if (known) { return ''; }
    return variable === 'dependents'
      ? 'Dependents needs the dependency graph of this analysis: open it once.'
      : 'No file of this session has a value for ' + CITY_VARIABLE_LABELS[variable] + '.';
  }

  /** What is drawn of a choice: a variable that this session does not have is the default one. */
  function citySelection(dataset, choice) {
    var selection = normalizeCityChoice(choice);
    CITY_DIMENSIONS.forEach(function (dimension) {
      if (cityVariableUnavailable(dataset, selection[dimension.id])) { selection[dimension.id] = CITY_DEFAULTS[dimension.id]; }
    });
    return selection;
  }

  /** The ground plan for another area: the analysed files again, the strip outside the analysis as it was. */
  function planCityArea(files, outside, variable) {
    var inside = files.filter(function (file, index) { return !outside[index]; });
    var metrics = inside.map(function (file) { return { area: cityBaseValue(file, variable) }; });
    var largest = metrics.reduce(function (top, metric) { return Math.max(top, metric.area || 0); }, 0);
    var weights = cityKit.footprintWeights(metrics, { area: largest });
    return root.CodeXRCityLayout.layoutCity(inside.map(function (file, index) {
      return { path: file.path, weight: weights[index] };
    }), [], { width: CITY.width, depth: CITY.depth }, true);
  }

  /** Building height for a value, on the same square root scale the builder uses for the lines. */
  function heightForValue(value, largest) {
    if (!(value > 0) || !(largest > 0)) { return CITY.minHeight; }
    return CITY.minHeight + (CITY.maxHeight - CITY.minHeight) * Math.sqrt(Math.min(1.25, value / largest));
  }

  /** The scale of the colours, over every file; null while they tell the agent's activity. */
  function cityColorDomain(files, variable) {
    if (variable === CITY_ACTIVITY) { return null; }
    return cityKit.metricDomain(files.map(function (file) { return { area: 0, height: 0, color: cityValue(file, variable) }; }));
  }

  /**
   * The dataset with the city drawn from `choice`. `plain` keeps the one it
   * came from, so a second choice starts from the server's plan and not from
   * the first one.
   */
  function withCityVariables(dataset, choice) {
    var plain = dataset.plain || dataset;
    var selection = citySelection(plain, choice);
    var mapped = Object.assign({}, plain, { plain: plain, city: selection, cityColors: cityColorDomain(plain.files, selection.color) });
    if (selection.area === CITY_DEFAULTS.area && selection.height === CITY_DEFAULTS.height) { return mapped; }
    var plan = null;
    if (selection.area !== CITY_DEFAULTS.area) {
      var outside = plain.files.map(function (file) { return isOutsideFile(file, plain.districts); });
      plan = planCityArea(plain.files, outside, selection.area);
      mapped.districts = plan.districts;
      mapped.plateHeight = plan.plateHeight;
    }
    var byHeight = selection.height !== CITY_DEFAULTS.height;
    var largest = byHeight ? plain.files.reduce(function (top, file) { return Math.max(top, cityValue(file, selection.height) || 0); }, 0) : 0;
    mapped.files = plain.files.map(function (file) {
      var copy = Object.assign({}, file);
      var rect = plan?.files.get(file.path);
      if (rect) { copy.x = rect.x; copy.z = rect.z; copy.w = rect.w; copy.d = rect.d; copy.baseY = rect.y; }
      if (byHeight) {
        copy.heightBy = selection.height;
        copy.heightLargest = largest;
        copy.h = heightForValue(cityValue(file, selection.height), largest);
      }
      return copy;
    });
    return mapped;
  }

  /**
   * Building height with `loc` lines after the step with seq `seq`. Lines and
   * functions have a history; the complexity and the dependents of a file are
   * known only as they are now.
   */
  function heightAt(file, loc, seq) {
    if (!file.heightBy) { return heightForLoc(file, loc); }
    return file.heightBy === 'functions' ? heightForValue(functionsAt(file, seq), file.heightLargest) : file.h;
  }

  /** The colour of a building for the colour variable at the playhead, or null while the colours tell the activity. */
  function cityVariableColor(dataset, fileIndex, fileState, seq) {
    var domain = dataset?.cityColors;
    if (!domain) { return null; }
    var file = dataset.files[fileIndex];
    var variable = dataset.city.color;
    var value = cityValue(file, variable);
    if (value !== null && variable === 'lines' && Number.isFinite(fileState?.loc)) { value = fileState.loc; }
    if (value !== null && variable === 'functions') { value = functionsAt(file, seq) ?? null; }
    return cityKit.metricColor(value, domain);
  }

  /** What the scale of the colours says: { from, to, stops } for numbers, { categories } for text, null for the activity. */
  function cityColorScale(dataset) {
    var domain = dataset?.cityColors;
    if (!domain) { return null; }
    if (!domain.numeric) {
      return { categories: domain.categories.map(function (name) { return { name: name, color: cityKit.metricColor(name, domain) }; }) };
    }
    if (!Number.isFinite(domain.colorMin)) { return null; }
    var stops = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (step) {
      return cityKit.metricColor(domain.colorMin + (domain.colorMax - domain.colorMin) * step / 9, domain);
    });
    return { from: domain.colorMin, to: domain.colorMax, stops: stops };
  }
