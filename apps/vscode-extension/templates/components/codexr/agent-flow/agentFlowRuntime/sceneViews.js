// == agentFlowRuntime.js | sceneViews (assembled per manifest.json; see COMPONENTS.md) ==
  // What the table shows of the session (docs/agent-flow/scene-views.md): the
  // city, or another representation of the same steps. A view registers itself
  // with registerSceneView; the panel's View row, the room and the saved state
  // work for any of them. The transport is one for all: a view only draws the
  // playhead it is given.
  //
  // state.sceneView is the view asked for, v.sceneView the one on the table:
  // one that is not available for this session leaves the city there, and is
  // looked at again with every fresher dataset.

  var CITY_VIEW = 'city';
  /** Places in the panel's View row. */
  var SCENE_VIEW_SLOTS = 5;
  var sceneViews = [{ id: CITY_VIEW, label: 'City' }];

  /**
   * { id, label } and, all optional:
   *   available(v)                     '' or why this session cannot be shown so
   *   enter(v, animate)                on the table from now on; v.cityState may not be there yet
   *   leave(v, animate)                another view was chosen: everything back as it was
   *   render(v, cityState, animate, options)   the playhead moved (called as the flight starts)
   *   refresh(v)                       fresher data on the same layout
   *   tick(v, dt, now, camera)         every frame
   *   destroy(v)                       the scene is torn down while it is shown
   *   toggles                          the view switches that change something in it (all, when missing)
   *   files: false                     it has no files to point at: pointing at one goes back to the city
   *   cardHome(v)                      where a turn's card opened by hand stands; with it, none opens by itself
   *   shot(v)                          { x, y, z, label } the one place the Director looks at
   * A view hides and shows by itself what it does not use of the city.
   */
  function registerSceneView(definition) {
    if (!definition?.id || !definition.label || sceneViews.length >= SCENE_VIEW_SLOTS || sceneViewById(definition.id)) { return false; }
    sceneViews.push(definition);
    return true;
  }

  function sceneViewById(id) { return sceneViews.find(function (entry) { return entry.id === id; }) || null; }

  /** '' when the view can be shown (or no session is open yet), else why not. */
  function sceneViewUnavailable(v, definition) { return (v && definition.available?.(v)) || ''; }

  /** The view that is on the table for this scene. */
  function shownSceneView(v) { return sceneViewById(v?.sceneView) || sceneViews[0]; }

  /** Puts the wanted view on the table, or the city when it cannot be shown. */
  function syncSceneView(v, animate) {
    if (!v) { return; }
    var wanted = sceneViewById(state.sceneView) || sceneViews[0];
    var next = sceneViewUnavailable(v, wanted) ? sceneViews[0] : wanted;
    var before = shownSceneView(v);
    if (before === next) { v.sceneView = next.id; return; }
    before.leave?.(v, !!animate);
    v.sceneView = next.id;
    next.enter?.(v, !!animate);
    if (v.cityState) { next.render?.(v, v.cityState, false, { reason: 'view' }); }
  }

  function setSceneView(id) {
    if (!sceneViewById(id) || state.sceneView === id) { return; }
    state.sceneView = id;
    syncSceneView(view, state.motion);
    refreshStatic();
    renderPanel();
  }

  /** The person chose a view: everyone in the room sees it (#1177). */
  function setSceneViewByPerson(id) {
    setSceneView(id);
    shared.toggles?.shareItem('sceneView', state.sceneView);
  }

  function renderSceneView(v, cityState, animate, options) { shownSceneView(v).render?.(v, cityState, animate, options || {}); }

  /** Fresher data: a view that could not be shown before may be possible now, and the other way round. */
  function refreshSceneView(v) {
    var before = v.sceneView;
    syncSceneView(v, false);
    if (v.sceneView === before) { shownSceneView(v).refresh?.(v); }
  }

  function tickSceneView(v, dt, now, camera) { shownSceneView(v).tick?.(v, dt, now, camera); }

  function destroySceneView(v) { shownSceneView(v).destroy?.(v); }

  /** Whether a view switch (trail, heat...) changes anything in the view on the table. */
  function toggleApplies(v, key) {
    var toggles = shownSceneView(v).toggles;
    return !toggles || toggles.indexOf(key) >= 0;
  }

  /** Somebody points at a file (the chat, the editor, a turn's card): a view without files makes way for the city. */
  function showFilesOnTable() {
    if (view && shownSceneView(view).files === false) { setSceneViewByPerson(CITY_VIEW); }
  }

  // -- The panel's View row ------------------------------------------------------

  function buildSceneViewRow(panel) {
    panel.appendChild(text('View', PANEL.left + ' ' + PANEL.viewY + ' 0.02', 1.4, '#94a3b8', 'left', 16));
    refs.sceneViewButtons = sceneViews.map(function (definition, order) {
      var button = panelButton(definition.label, -1.72 + order * 1.14, PANEL.viewY, 1.08, function () {
        var reason = sceneViewUnavailable(view, definition);
        if (reason) { setStatus(reason, false); return; }
        setSceneViewByPerson(definition.id);
      });
      button.view = definition;
      panel.appendChild(button.el);
      return button;
    });
  }

  function renderSceneViewRow() {
    var shown = view ? shownSceneView(view) : sceneViewById(state.sceneView);
    (refs.sceneViewButtons || []).forEach(function (button) {
      paintButton(button, button.view === shown ? BUTTON_ACTIVE : sceneViewUnavailable(view, button.view) ? BUTTON_DISABLED : BUTTON_IDLE);
    });
  }
