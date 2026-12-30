// == drillDownRuntime.js | sharedPins (assembled per manifest.json; see COMPONENTS.md) ==
  // The cards a person clicks open on the classic city or a drilled one are
  // opened for everyone in the room (#1177); the hover preview stays theirs.
  // A card travels as what it is about (type, path inside the analysed folder,
  // line): each scene finds the building on its own chart and draws the card.
  var sharedPins = null;

  /** A target as the room knows it: { key, item }. */
  function sharedCardOf(target) {
    var path = target.relativePath === null || target.relativePath === undefined ? target.path : target.relativePath;
    var item = { type: target.type, path: path, line: target.line || null };
    if (target.versioned) { item.mark = targetMark(target); }
    return { key: target.type + ':' + path + ':' + targetMark(target), item: item };
  }

  function sharedCards() {
    var items = {};
    (refs.pinned || []).forEach(function (record) {
      var card = sharedCardOf(record.target);
      items[card.key] = card.item;
    });
    return items;
  }

  /** What is on the table: cards of another target, or from before another analysis was shown, are not its own. */
  function sharedPinsContext() {
    if (!isNavigableMode()) { return null; }
    var context = viewContext();
    var where = relativeTo(context.rootPath, context.currentPath);
    return [currentMode(), context.viewKind, where === null ? '' : where, client()?.tableEpoch?.() || 0].join('|');
  }

  /** The buildings and districts of the charts on the table, by the key of their card. */
  function picksByKey() {
    var picks = {};
    tableCharts().forEach(function (tableChart) {
      var chart = doc()?.getElementById?.(tableChart.id);
      if (!chart) { return; }
      var context = viewContext(tableChart.side);
      var visit = function (element) {
        if (element.babiaRawData) {
          var target = targetFromRaw(element.babiaRawData, context);
          if (target) {
            var key = sharedCardOf(target).key;
            if (!picks[key]) { picks[key] = { element: element, picked: { element: element, raw: element.babiaRawData }, chart: chart, target: target }; }
          }
        }
        Array.prototype.forEach.call(element.children || [], visit);
      };
      visit(chart);
    });
    return picks;
  }

  function applySharedPins(entry) {
    var wanted = Object.keys(entry.items || {});
    (refs.pinned || []).slice().forEach(function (record) {
      if (wanted.indexOf(sharedCardOf(record.target).key) < 0) { closeRecord(record); }
    });
    var shown = Object.keys(sharedCards());
    var missing = wanted.filter(function (key) { return shown.indexOf(key) < 0; });
    if (!missing.length) { return true; }
    var picks = picksByKey();
    missing.forEach(function (key) { if (picks[key]) { togglePinned(picks[key]); } });
    // The chart is still being drawn: tried again until its buildings stand.
    return missing.every(function (key) { return !!picks[key]; });
  }

  /** The same folder was opened again, or its chart redrawn: the cards were closed with it. */
  function sharedPinsStrayed(entry) {
    var shown = sharedCards();
    var missing = Object.keys(entry.items || {}).filter(function (key) { return !shown[key]; });
    var picks = missing.length ? picksByKey() : {};
    return missing.some(function (key) { return !!picks[key]; });
  }

  /** The person clicked a building or a district: its card opens (or closes) for everyone. */
  function togglePinnedByPerson(pick) {
    var before = sharedCards();
    var record = togglePinned(pick);
    // With it, the oldest card when this one took its place.
    sharedPins?.shareItemsSince(before);
    // #1215: what the person opened a card on is what "this one" means to their AI chat.
    var target = record?.target;
    var selected = target ? (target.type === 'folder' ? target.path : target.filePath) : null;
    if (selected) {
      root.CodeXRCommonRuntime?.reportSceneSelection?.({
        path: selected,
        view: 'city',
        line: target.line || undefined,
        function: target.type === 'function' ? target.label : undefined
      });
    }
    return record;
  }

  function closeRecordByPerson(record) {
    var before = sharedCards();
    closeRecord(record);
    sharedPins?.shareItemsSince(before);
  }

  function registerSharedPins(connection) {
    if (!connection.createSharedInteraction || sharedPins) { return; }
    sharedPins = connection.createSharedInteraction({
      facet: 'drill-down:pins',
      context: sharedPinsContext,
      items: sharedCards,
      maxItems: MAX_PINNED,
      apply: applySharedPins,
      strayed: sharedPinsStrayed,
      describe: function () { return 'changed the open cards'; }
    });
    state.disposables.push(function () { sharedPins?.dispose(); sharedPins = null; });
  }
