'use strict';
/* global window, document -- installHeadset runs inside the page (page.evaluate). */

/**
 * Faithful frame-loop emulation of a standalone headset (Quest Browser) for
 * the Playwright harnesses (#707 VR review, group frameloop).
 *
 * While an immersive WebXR session presents, a headset does NOT fire
 * window.requestAnimationFrame: only the XR session's own frame loop runs,
 * and it drives A-Frame's render loop (component ticks + render). A harness
 * that merely adds the `vr-mode` state keeps window frames running and hides
 * every runtime that waits on them. Once `emulateHeadset(page)` runs:
 *
 * - window.requestAnimationFrame accepts requests and never answers them;
 * - A-Frame's own loop is stopped (renderer.setAnimationLoop(null)) and a
 *   private loop stands in for the XR session: each frame it runs the
 *   callbacks queued on the fake session's requestAnimationFrame, then
 *   sceneEl.render(time) (ticks + draw), exactly the order three.js uses;
 * - sceneEl.xrSession is that fake session (A-Frame assigns it before
 *   emitting enter-vr), the scene gets `vr-mode` and `enter-vr` is emitted.
 *
 * `exitHeadset(page)` ends it the way a real exit does: the pending session
 * callbacks are dropped, window frames come back (the requests made during
 * the session are answered then, which is how a stale desktop-only action
 * replays after exit-vr), A-Frame's loop restarts.
 * `headsetStats(page)` reports how many window frames were requested during
 * the session and how many session frames ran.
 */

function installHeadset() {
  const scene = document.querySelector('a-scene');
  if (!scene || window.__codexrHeadset) { return false; }
  const nativeRequest = window.requestAnimationFrame;
  const nativeCancel = window.cancelAnimationFrame;
  const request = nativeRequest.bind(window);
  const sessionCallbacks = new Map();
  let nextHandle = 1;
  let windowHandle = 1;
  const stats = { windowRequests: 0, sessionFrames: 0, sessionRequests: 0, active: true };
  const session = new EventTarget();
  session.requestAnimationFrame = (callback) => {
    stats.sessionRequests += 1;
    const handle = nextHandle++;
    sessionCallbacks.set(handle, callback);
    return handle;
  };
  session.cancelAnimationFrame = (handle) => { sessionCallbacks.delete(handle); };
  session.end = () => Promise.resolve();
  session.inputSources = [];

  // Window frames stop: accepted, held, never answered during the session.
  const heldWindowFrames = new Map();
  window.requestAnimationFrame = (callback) => {
    stats.windowRequests += 1;
    windowHandle += 1;
    heldWindowFrames.set(windowHandle, callback);
    return windowHandle;
  };
  window.cancelAnimationFrame = (handle) => { heldWindowFrames.delete(handle); };
  scene.renderer.setAnimationLoop(null);

  const loop = (time) => {
    if (!stats.active) { return; }
    const due = [...sessionCallbacks.values()];
    sessionCallbacks.clear();
    for (const callback of due) {
      try { callback(time, {}); } catch (error) { setTimeout(() => { throw error; }); }
    }
    stats.sessionFrames += 1;
    scene.render(time);
    request(loop);
  };
  request(loop);

  scene.xrSession = session;
  scene.addState('vr-mode');
  scene.emit('enter-vr');
  window.__codexrHeadset = {
    stats,
    exit() {
      stats.active = false;
      sessionCallbacks.clear();
      window.requestAnimationFrame = nativeRequest;
      window.cancelAnimationFrame = nativeCancel;
      heldWindowFrames.forEach((callback) => request(callback));
      heldWindowFrames.clear();
      delete scene.xrSession;
      scene.removeState('vr-mode');
      scene.emit('exit-vr');
      scene.renderer.setAnimationLoop(scene.render);
      delete window.__codexrHeadset;
    },
  };
  return true;
}

async function emulateHeadset(page) {
  const installed = await page.evaluate(installHeadset);
  if (!installed) { throw new Error('headset emulation: no a-scene, or already in a session'); }
}

async function exitHeadset(page) {
  await page.evaluate(() => window.__codexrHeadset?.exit());
}

async function headsetStats(page) {
  return page.evaluate(() => (window.__codexrHeadset ? Object.assign({}, window.__codexrHeadset.stats) : null));
}

module.exports = { emulateHeadset, exitHeadset, headsetStats, installHeadset };
