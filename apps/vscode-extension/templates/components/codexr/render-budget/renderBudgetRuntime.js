(function registerCodeXRRenderBudgetRuntime(root) {
  'use strict';

  if (root.CodeXRRenderBudgetRuntime) { return; }

  const QUALITY = ['static', 'interactive', 'full'];
  const SAMPLE_WINDOW = 180;
  const WARMUP_FRAMES = 90;
  const DOWNGRADE_WINDOWS = 2;
  const UPGRADE_WINDOWS = 5;
  const subscribers = new Set();
  let samples = [];
  let frameHandle = null;
  // The loop that owns frameHandle: the window's, or the XR session's. Meta
  // Browser stops firing window.requestAnimationFrame during an immersive
  // session (#471), so in a headset the samples must come from the session.
  let frameLoop = null;
  let sceneHooked = false;
  let lastFrameAt = null;
  let badWindows = 0;
  let goodWindows = 0;
  let framesSinceEvaluation = 0;
  // Reduced motion pins the quality to 'static'. #934: asked of the common
  // runtime (the host's Reduce motion or the OS), which also reports changes;
  // without it (a bare test page) the OS query alone, as before.
  function prefersReducedMotion() {
    const common = root.CodeXRCommonRuntime;
    if (typeof common?.prefersReducedMotion === 'function') { return common.prefersReducedMotion(); }
    return root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  }
  let reducedMotion = prefersReducedMotion();
  let snapshot = {
    quality: reducedMotion ? 'static' : 'full',
    averageFps: 60,
    frameTimeP95: 16.7,
    targetFps: 60,
    xrSession: false
  };

  function percentile(values, ratio) {
    if (!values.length) { return 0; }
    const sorted = values.slice().sort(function (a, b) { return a - b; });
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
  }

  function getXrSession() {
    try {
      return root.document?.querySelector('a-scene')?.renderer?.xr?.getSession?.() || null;
    } catch {
      return null;
    }
  }

  function targetFps(session) {
    const rate = Number(session?.frameRate || 0);
    return rate > 0 ? rate : 60;
  }

  /** `always`: something the snapshot does not hold changed (reduced motion on a page that was already slow). */
  function publish(next, always) {
    const changed = always || next.quality !== snapshot.quality
      || next.xrSession !== snapshot.xrSession
      || Math.abs(next.averageFps - snapshot.averageFps) >= 1
      || Math.abs(next.frameTimeP95 - snapshot.frameTimeP95) >= 1;
    snapshot = next;
    if (!changed) { return; }
    subscribers.forEach(function (subscriber) {
      try { subscriber(Object.assign({}, snapshot)); } catch {}
    });
  }

  function evaluate() {
    if (samples.length < WARMUP_FRAMES) { return; }
    const averageFrame = samples.reduce(function (sum, value) { return sum + value; }, 0) / samples.length;
    const averageFps = averageFrame > 0 ? 1000 / averageFrame : 60;
    const p95 = percentile(samples, .95);
    const session = getXrSession();
    const target = targetFps(session);
    let quality = snapshot.quality;
    const healthy = averageFps >= target * .82 && p95 <= (1000 / target) * 1.65;
    const stressed = averageFps < target * .68 || p95 > (1000 / target) * 2.2;

    if (reducedMotion) {
      quality = 'static';
      badWindows = goodWindows = 0;
    } else if (stressed) {
      badWindows += 1;
      goodWindows = 0;
      if (badWindows >= DOWNGRADE_WINDOWS) {
        quality = QUALITY[Math.max(0, QUALITY.indexOf(quality) - 1)];
        badWindows = 0;
      }
    } else if (healthy) {
      goodWindows += 1;
      badWindows = 0;
      if (goodWindows >= UPGRADE_WINDOWS) {
        quality = QUALITY[Math.min(QUALITY.length - 1, QUALITY.indexOf(quality) + 1)];
        goodWindows = 0;
      }
    } else {
      badWindows = goodWindows = 0;
    }

    publish({
      quality: quality,
      averageFps: Math.round(averageFps * 10) / 10,
      frameTimeP95: Math.round(p95 * 10) / 10,
      targetFps: Math.round(target * 10) / 10,
      xrSession: !!session
    });
  }

  function resetSamples() {
    samples = [];
    badWindows = goodWindows = 0;
    framesSinceEvaluation = 0;
    lastFrameAt = null;
  }

  function onFrame(loop, time) {
    if (loop !== frameLoop) { return; }
    frameHandle = null;
    frameLoop = null;
    // A hidden page pauses its window loop; an immersive session keeps
    // rendering even when the browser reports the 2D page as hidden.
    if (loop === root && root.document?.hidden) {
      lastFrameAt = null;
      schedule();
      return;
    }
    if (lastFrameAt !== null) {
      const elapsed = Math.max(1, Math.min(250, time - lastFrameAt));
      samples.push(elapsed);
      if (samples.length > SAMPLE_WINDOW) { samples.shift(); }
      framesSinceEvaluation += 1;
      if (samples.length === SAMPLE_WINDOW && framesSinceEvaluation >= 60) {
        framesSinceEvaluation = 0;
        evaluate();
      }
    }
    lastFrameAt = time;
    schedule();
  }

  /** Entering or leaving a headset restarts the window: a desktop frame never judges a headset. */
  function onPresentationChange() {
    resetSamples();
    if (frameLoop && frameHandle !== null) {
      try { frameLoop.cancelAnimationFrame?.(frameHandle); } catch {}
    }
    frameHandle = null;
    frameLoop = null;
    schedule();
    // The snapshot says whether a session is on as soon as it changes, not a
    // whole sample window later.
    const session = getXrSession();
    publish(Object.assign({}, snapshot, { xrSession: !!session, targetFps: targetFps(session) }));
  }

  function hookScene() {
    if (sceneHooked) { return; }
    const scene = root.document?.querySelector?.('a-scene');
    if (!scene?.addEventListener) { return; }
    sceneHooked = true;
    scene.addEventListener('enter-vr', onPresentationChange);
    scene.addEventListener('exit-vr', onPresentationChange);
  }

  function schedule() {
    hookScene();
    if (frameHandle !== null) { return; }
    const session = getXrSession();
    const loop = session?.requestAnimationFrame ? session : root;
    if (!loop.requestAnimationFrame) { return; }
    frameLoop = loop;
    try {
      frameHandle = loop.requestAnimationFrame(function (time) { onFrame(loop, time); });
    } catch {
      frameHandle = null;
      frameLoop = null;
    }
  }

  function subscribe(subscriber) {
    if (typeof subscriber !== 'function') { return function () {}; }
    subscribers.add(subscriber);
    subscriber(Object.assign({}, snapshot));
    schedule();
    return function () { subscribers.delete(subscriber); };
  }

  /** #934: reduced motion turned on (straight to 'static') or off (back to 'full'; the samples judge from there). */
  function onReducedMotionChange(reduced) {
    if (reduced === reducedMotion) { return; }
    reducedMotion = reduced;
    resetSamples();
    publish(Object.assign({}, snapshot, { quality: reduced ? 'static' : 'full' }), true);
    schedule();
  }
  root.CodeXRCommonRuntime?.onReducedMotionChange?.(onReducedMotionChange);

  function resetForTests(nextSnapshot) {
    resetSamples();
    snapshot = Object.assign({}, snapshot, nextSnapshot || {});
  }

  root.CodeXRRenderBudgetRuntime = {
    getSnapshot: function () { return Object.assign({}, snapshot); },
    subscribe: subscribe,
    start: schedule,
    __testing: {
      percentile: percentile,
      onPresentationChange: onPresentationChange,
      onReducedMotionChange: onReducedMotionChange,
      reset: resetForTests,
      evaluateSamples: function (values) {
        samples = values.slice(-SAMPLE_WINDOW);
        evaluate();
        return Object.assign({}, snapshot);
      }
    }
  };
  schedule();
})(typeof window !== 'undefined' ? window : this);
