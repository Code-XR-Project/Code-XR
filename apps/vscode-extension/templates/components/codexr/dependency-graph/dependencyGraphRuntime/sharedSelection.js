// == dependencyGraphRuntime.js | sharedSelection (assembled per manifest.json; see COMPONENTS.md) ==
  // The cards a person clicks open on nodes and edges, and the architecture
  // smells they turn on or focus, are seen by everyone in the room (#1177).
  // The page of the smell list goes with them; hovering and the camera stay theirs, and the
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

  function selectionOf(key) {
    var cut = key.indexOf(':');
    return { type: key.slice(0, cut), id: key.slice(cut + 1) };
  }

  /** The graph was drawn again, without its cards. */
  function sharedCardsStrayed(entry) {
    var component = graphComponent();
    if (!component?.togglePinnedSelection) { return false; }
    var shown = selectionItems();
    return Object.keys(entry.items || {}).some(function (key) { return !shown[key] && !!component.recordFor(selectionOf(key)); });
  }

  function applySharedCards(entry) {
    var component = graphComponent();
    if (!component?.togglePinnedSelection) { return false; }
    var wanted = Object.keys(entry.items || {});
    var shown = selectionItems();
    Object.keys(shown).concat(wanted).forEach(function (key) {
      if (!!shown[key] === (wanted.indexOf(key) >= 0)) { return; }
      var selection = selectionOf(key);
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
    // With it, the oldest card when this one took its place.
    sharedCards?.shareItemsSince(before);
    reportSelectedNode(component, selection);
  }

  /** #1215: a file or symbol the person pinned is what "this one" means to their AI chat. */
  function reportSelectedNode(component, selection) {
    if (selection?.type !== 'node' || !component.isPinned?.(selection)) { return; }
    var data = component.recordFor?.(selection)?.data;
    if (!data || data.external || data.syntheticExternal || data.syntheticKind || !data.relativePath) { return; }
    if (data.kind !== 'file' && data.kind !== 'symbol' && data.kind !== 'group') { return; }
    root.CodeXRCommonRuntime?.reportSceneSelection?.({
      path: String(data.relativePath),
      view: 'dependency-graph',
      line: data.kind === 'symbol' && Number(data.lineStart) > 0 ? Number(data.lineStart) : undefined,
      function: data.kind === 'symbol' && data.label ? String(data.label) : undefined
    });
  }

  function shareSmells() {
    sharedSmells?.share({ enabled: smellState.enabled, focusId: smellState.focusId, page: smellState.page });
  }

  function applySharedSmells(entry) {
    var wanted = entry.value || {};
    if (smellState.enabled !== !!wanted.enabled) { setSmellsEnabled(!!wanted.enabled); }
    if (smellState.focusId !== (wanted.focusId || null) || smellState.page !== (wanted.page || 0)) {
      smellState.focusId = wanted.focusId || null;
      smellState.page = wanted.page || 0;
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
      maxItems: MAX_PINNED_LEGENDS,
      apply: applySharedCards,
      strayed: sharedCardsStrayed,
      describe: function () { return 'changed the open cards'; }
    });
    sharedSmells = connection.createSharedInteraction({
      facet: 'dependency-graph:smells',
      context: function () { return 'smells'; },
      apply: applySharedSmells,
      describe: function (entry) { return entry.value?.focusId ? 'focused an architecture smell' : 'changed the architecture smells'; }
    });
  }
