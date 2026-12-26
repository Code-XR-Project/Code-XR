// == codexrCommonRuntime.js | sceneFrames (assembled per manifest.json; see COMPONENTS.md) ==
  function sceneElement() { return doc()?.querySelector?.('a-scene') || null; }

  function isImmersiveScene(scene) {
    const el = scene || sceneElement();
    return el?.is?.('vr-mode') === true || el?.is?.('ar-mode') === true || el?.renderer?.xr?.isPresenting === true;
  }

  /**
   * The WebXR session presenting `scene`, when it can schedule frames.
   * A-Frame assigns sceneEl.xrSession before emitting enter-vr; three.js
   * keeps its own copy on renderer.xr.
   */
  function presentingXrSession(scene) {
    const el = scene || sceneElement();
    let session = el?.xrSession || null;
    if (!session && el?.renderer?.xr?.isPresenting === true) {
      try { session = el.renderer.xr.getSession?.() || null; } catch { session = null; }
    }
    return session && typeof session.requestAnimationFrame === 'function' ? session : null;
  }

  const SCENE_FRAME_TIMEOUT_MS = 50;

  /**
   * Runs `callback(time)` once, on the next frame the scene actually draws.
   * A standalone headset (Quest Browser) does not fire
   * window.requestAnimationFrame while an immersive session is presenting:
   * only the session's own frame loop runs. So the session's rAF is used when
   * one is presenting, the window's always, and a short timer (default 50 ms)
   * races both so the callback can never hang (hidden tab, a session that
   * ended with the request pending). Whichever comes first wins; the others
   * are cancelled. Returns a cancel function. Every runtime that waits for a
   * frame goes through this (or, in the self-contained DOM-scene runtimes, a
   * local copy); test/analysis/sceneFrame.test.cjs fails on a bare
   * requestAnimationFrame elsewhere.
   */
  function requestSceneFrame(scene, callback, options) {
    if (typeof callback !== 'function') { return function () {}; }
    const timeoutMs = Number.isFinite(options?.timeoutMs) ? Math.max(0, options.timeoutMs) : SCENE_FRAME_TIMEOUT_MS;
    const session = presentingXrSession(scene);
    let done = false;
    let sessionHandle = null;
    let windowHandle = null;
    let timer = null;
    function cancelPending() {
      if (sessionHandle !== null) { try { session.cancelAnimationFrame?.(sessionHandle); } catch { /* session ended */ } }
      if (windowHandle !== null) { root.cancelAnimationFrame?.(windowHandle); }
      if (timer !== null) { root.clearTimeout?.(timer); }
      sessionHandle = windowHandle = timer = null;
    }
    function fire(time) {
      if (done) { return; }
      done = true;
      cancelPending();
      callback(Number.isFinite(time) ? time : flightNow());
    }
    if (session) {
      try { sessionHandle = session.requestAnimationFrame(function (time) { fire(time); }); } catch { sessionHandle = null; }
    }
    if (typeof root.requestAnimationFrame === 'function') {
      windowHandle = root.requestAnimationFrame(function (time) { fire(time); });
    }
    if (typeof root.setTimeout === 'function') {
      timer = root.setTimeout(function () { fire(flightNow()); }, timeoutMs);
    }
    return function cancelSceneFrame() {
      if (done) { return; }
      done = true;
      cancelPending();
    };
  }

  /** Promise form of requestSceneFrame: resolves with the frame time. */
  function nextSceneFrame(scene, options) {
    return new Promise(function (resolve) { requestSceneFrame(scene, resolve, options); });
  }
