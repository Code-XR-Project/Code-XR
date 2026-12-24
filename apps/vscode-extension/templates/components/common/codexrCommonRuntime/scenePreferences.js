// == codexrCommonRuntime.js | scenePreferences (assembled per manifest.json; see COMPONENTS.md) ==
  // #934: the host's "Reduce motion" (the Code-XR IDE's Settings > Appearance;
  // VS Code offers none, so its scenes follow the OS alone). The core writes it
  // into the scene's preferences as `motion.reduce` (fresh on every load) and
  // the IDE sends `scene-preferences` to the room when it changes. On, the
  // scene behaves as if the OS asked for reduced motion; off or missing, the
  // OS query decides, as before.
  const SCENE_PREFERENCES_ID = 'codexr-scene-preferences';
  const SCENE_PREFERENCES_MESSAGE = 'scene-preferences';
  const REDUCE_MOTION_ATTRIBUTE = 'data-codexr-reduce-motion';
  const motionState = { host: null, query: undefined, listeners: new Set(), last: null, registered: false };

  function hostReducedMotionOf(payload) {
    return !!(payload && typeof payload === 'object' && payload.motion && payload.motion.reduce === true);
  }

  /** The host's preferences as the page was served with them; null without them. */
  function embeddedScenePreferences() {
    try {
      const node = doc()?.getElementById?.(SCENE_PREFERENCES_ID);
      const text = node ? String(node.textContent || '').trim() : '';
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  const preferenceListeners = new Set();

  /** #1168: calls `listener(payload)` whenever the host's preferences change in this open scene; returns the unsubscribe. */
  function onScenePreferencesChange(listener) {
    preferenceListeners.add(listener);
    registerScenePreferencesMessage(0);
    return function () { preferenceListeners.delete(listener); };
  }

  // #1215: what the person clicks (a building, a function's floor, a record)
  // goes to the server of this computer, which keeps the last one for the
  // person's AI chat (get_scene_selection). Only from a page of this computer
  // (askHost), never a guest's, and never while the host's settings turn
  // `agentData.sceneSelection` off. The same selection twice in a row is sent once.
  const SCENE_SELECTION_MESSAGE = 'scene-selection';
  const selectionState = { preferences: null, last: null };

  function sceneSelectionAllowed() {
    const preferences = selectionState.preferences || embeddedScenePreferences();
    return !(preferences && preferences.agentData && preferences.agentData.sceneSelection === false);
  }

  /** `target` is { path, line?, function?, view? }, the path as the scene's editor targets carry it. */
  function reportSceneSelection(target) {
    if (!target || typeof target.path !== 'string' || !target.path || hostRoute('reportSceneSelection') === null) { return false; }
    // From now on a change of the host's settings reaches this page too.
    registerScenePreferencesMessage(0);
    if (!sceneSelectionAllowed()) { return false; }
    const payload = { path: target.path, view: typeof target.view === 'string' ? target.view : 'city' };
    if (Number.isInteger(target.line) && target.line > 0) { payload.line = target.line; }
    if (typeof target.function === 'string' && target.function) { payload.function = target.function; }
    const key = JSON.stringify(payload);
    if (key === selectionState.last) { return true; }
    const sent = askHost('reportSceneSelection', SCENE_SELECTION_MESSAGE, payload);
    if (sent) { selectionState.last = key; }
    return sent;
  }

  function osReducedMotion() {
    try {
      if (motionState.query === undefined) {
        motionState.query = root.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
        motionState.query?.addEventListener?.('change', notifyReducedMotion);
      }
      return !!motionState.query?.matches;
    } catch {
      return false;
    }
  }

  function hostReducedMotion() {
    if (motionState.host === null) {
      motionState.host = hostReducedMotionOf(embeddedScenePreferences());
      mirrorReducedMotionAttribute();
    }
    return motionState.host;
  }

  /** Reduced motion is in force: the host asked for it (#934), or the viewer's OS did. */
  function prefersReducedMotion() {
    return hostReducedMotion() || osReducedMotion();
  }

  /** `html[data-codexr-reduce-motion]` while the host asks for it, for the scene's CSS (the OS has its media query). */
  function mirrorReducedMotionAttribute() {
    const element = doc()?.documentElement;
    if (!element?.setAttribute) { return; }
    if (motionState.host) { element.setAttribute(REDUCE_MOTION_ATTRIBUTE, ''); } else { element.removeAttribute?.(REDUCE_MOTION_ATTRIBUTE); }
  }

  function notifyReducedMotion() {
    const reduced = prefersReducedMotion();
    if (reduced === motionState.last) { return; }
    motionState.last = reduced;
    motionState.listeners.forEach(function (listener) {
      try { listener(reduced); } catch (error) { root.console?.error?.('[CodeXR] A reduced-motion listener failed:', error); }
    });
  }

  /** The host's preference changed (the room's `scene-preferences`, or a test). */
  function setHostReducedMotion(reduce) {
    hostReducedMotion();
    motionState.host = reduce === true;
    mirrorReducedMotionAttribute();
    notifyReducedMotion();
  }

  /** Calls `listener(reduced)` whenever reduced motion turns on or off; returns the unsubscribe. */
  function onReducedMotionChange(listener) {
    if (typeof listener !== 'function') { return function () {}; }
    if (motionState.last === null) { motionState.last = prefersReducedMotion(); }
    motionState.listeners.add(listener);
    registerScenePreferencesMessage(0);
    return function () { motionState.listeners.delete(listener); };
  }

  // The collaboration client can load after this runtime, and an offline export never has one.
  function registerScenePreferencesMessage(attempt) {
    if (motionState.registered) { return; }
    const client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (typeof client?.onMessage !== 'function') {
      if (attempt < 60) { root.setTimeout?.(function () { registerScenePreferencesMessage(attempt + 1); }, attempt < 30 ? 100 : 1000)?.unref?.(); }
      return;
    }
    motionState.registered = true;
    client.onMessage(SCENE_PREFERENCES_MESSAGE, function (message) {
      if (message?.payload && typeof message.payload === 'object') { selectionState.preferences = message.payload; }
      setHostReducedMotion(hostReducedMotionOf(message?.payload));
      preferenceListeners.forEach(function (listener) {
        try { listener(message?.payload || null); } catch (error) { root.console?.error?.('[CodeXR] A scene preferences listener failed:', error); }
      });
    });
  }
