// == dependencyGraphRuntime.js | sharedSelection (assembled per manifest.json; see COMPONENTS.md) ==
  // The cards a person clicks open on nodes and edges, and the architecture
  // smells they turn on or focus, are seen by everyone in the room (#1177).
  // Hovering, the page of the smell list and the camera stay theirs; the
  // graph's scope and settings travel in the `dependency-graph` entity.
  var sharedCards = null;
  var sharedSmells = null;

  function selectionItems() {
    var items = {};
    (graphComponent()?.pinnedSelections || []).forEach(function (selection) {
      items[selection.type + ':' + selection.id] = 1;
    });
    return items;
  }

  /** The folder or file on the table: a card of another scope has no node here. */
  function sharedGraphContext() {
    if (!state.active || !state.snapshot) { return null; }
    var scope = state.snapshot.scope || {};
    return [scope.kind || 'directory', normalizeRelativePath(scope.relativePath), client()?.tableEpoch?.() || 0].join('|');
  }

  function applySharedCards(entry) {
    var component = graphComponent();
    if (!component?.togglePinnedSelection) { return false; }
    var wanted = Object.keys(entry.items || {});
    var shown = selectionItems();
    Object.keys(shown).concat(wanted).forEach(function (key) {
      if (!!shown[key] === (wanted.indexOf(key) >= 0)) { return; }
      var cut = key.indexOf(':');
      var selection = { type: key.slice(0, cut), id: key.slice(cut + 1) };
      if (shown[key] || component.recordFor(selection)) { component.togglePinnedSelection(selection); }
    });
    // The layout may still be running: tried again until its nodes stand.
    var now = selectionItems();
    return wanted.every(function (key) { return !!now[key]; });
  }

  /** The person clicked a node, an edge or a card's X. */
  function togglePinnedByPerson(component, selection) {
    var before = selectionItems();
    component.togglePinnedSelection(selection);
    var after = selectionItems();
    var key = selection.type + ':' + selection.id;
    // The oldest card gave way to this one: it goes for everyone too.
    if (after[key] && Object.keys(before).some(function (other) { return !after[other]; })) {
      sharedCards?.shareItems(after);
    } else {
      sharedCards?.shareItem(key, after[key] ? 1 : null);
    }
  }

  function shareSmells() {
    sharedSmells?.share({ enabled: smellState.enabled, focusId: smellState.focusId });
  }

  function applySharedSmells(entry) {
    var wanted = entry.value || {};
    if (smellState.enabled !== !!wanted.enabled) { setSmellsEnabled(!!wanted.enabled); }
    if (smellState.focusId !== (wanted.focusId || null)) {
      smellState.focusId = wanted.focusId || null;
      graphComponent()?.smellOverlay?.rebuild?.();
    }
    return true;
  }

  function registerSharedSelection(connection) {
    if (!connection?.createSharedInteraction || sharedCards) { return; }
    sharedCards = connection.createSharedInteraction({
      facet: 'dependency-graph:pins',
      context: sharedGraphContext,
      items: selectionItems,
      apply: applySharedCards,
      describe: function () { return 'changed the open cards'; }
    });
    sharedSmells = connection.createSharedInteraction({
      facet: 'dependency-graph:smells',
      context: function () { return 'smells'; },
      apply: applySharedSmells,
      describe: function (entry) { return entry.value?.focusId ? 'focused an architecture smell' : 'changed the architecture smells'; }
    });
  }
