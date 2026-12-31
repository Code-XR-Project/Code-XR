'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// A Meta Quest 3 for the pages of these scripts: IWER, Meta's own WebXR
// emulation runtime, stands behind navigator.xr. The scene enters through
// A-Frame's real button and gets a real session: head and hand poses, two
// views, controllers with their profiles and gamepads. As in Quest Browser,
// window.requestAnimationFrame does not run while the session does.
//
//   const page = await host(browser, logs);         // lib.cjs, after wearHeadset(context)
//   const vr = headset(page);
//   await vr.enter();
//   await vr.aimAt('right', () => object3D);         // points the hand, as a wrist does
//   await vr.click('right');                         // pulls the trigger
//
// wearHeadset(context, { device: 'valve-index' }) puts another controller in
// both hands (DEVICES below); 'hands' is a Quest with the controllers put down
// and 'vision-pro' looks and pinches: there is nothing in the session until
// vr.press(side), as visionOS does it.
//
// The controllers' models come from cdn.aframe.io: A-Frame learns from them
// where each one points. $CODEXR_CONTROLLER_MODELS is a copy of
// github.com/aframevr/assets/controllers, for computers without that address.
const fs = require('node:fs'); const path = require('node:path');

const IWER = path.join(path.dirname(require.resolve('iwer/package.json')), 'build', 'iwer.js');

// Which buttons and axes each one has, from the WebXR input profiles registry
// (github.com/immersive-web/webxr-input-profiles).
const STICK = 'generic-trigger-squeeze-thumbstick';
const DEVICES = {
  'meta-quest-touch-plus': null,
  'oculus-touch-v3': { profiles: ['oculus-touch-v3', 'oculus-touch', STICK], stick: true, face: 2 },
  'valve-index': { profiles: ['valve-index', 'generic-trigger-squeeze-touchpad-thumbstick'], pad: true, stick: true, face: 1 },
  'htc-vive': { profiles: ['htc-vive', 'generic-trigger-squeeze-touchpad'], pad: true },
  'htc-vive-cosmos': { profiles: ['htc-vive-cosmos', STICK], stick: true, face: 2 },
  'htc-vive-focus-3': { profiles: ['htc-vive-focus-3', STICK], stick: true, face: 2 },
  'pico-4': { profiles: ['pico-4', STICK], stick: true, face: 2 },
  'hp-mixed-reality': { profiles: ['hp-mixed-reality', 'oculus-touch', STICK], stick: true, face: 2 },
  'microsoft-mixed-reality': { profiles: ['microsoft-mixed-reality', 'generic-trigger-squeeze-touchpad-thumbstick'], pad: true, stick: true },
  'samsung-galaxyxr': { profiles: ['samsung-galaxyxr', STICK], stick: true, face: 2 },
  'magicleap-two': { profiles: ['magicleap-two', 'generic-trigger-squeeze-touchpad'], pad: true },
  'yvr-touch': { profiles: ['yvr-touch', STICK], stick: true, face: 2 },
  // One nobody has a component or a model for.
  'unknown-maker': { profiles: ['unknown-maker-one', STICK], stick: true, face: 2 },
  hands: null,
  'vision-pro': null,
};

/** Runs before the page's own scripts. `floorOffset`: where the person is in their room when they put the headset on. */
function installDevice(options) {
  const native = window.requestAnimationFrame.bind(window);
  const nativeCancel = window.cancelAnimationFrame.bind(window);
  const held = new Map();
  let handle = 1e9;
  const { XRDevice, metaQuest3 } = window.IWER;
  const kind = options.device || 'meta-quest-touch-plus';
  const made = options.made;
  const gamepad = made && {
    mapping: 'xr-standard',
    buttons: [{ id: 'trigger', type: 'analog', eventTrigger: 'select' }, { id: 'squeeze', type: 'analog', eventTrigger: 'squeeze' },
      made.pad ? { id: 'touchpad', type: 'binary' } : null, made.stick ? { id: 'thumbstick', type: 'binary' } : null,
      ...['a-button', 'b-button'].slice(0, made.face || 0).map((id) => ({ id, type: 'binary' }))],
    axes: [made.pad ? { id: 'touchpad', type: 'x-axis' } : null, made.pad ? { id: 'touchpad', type: 'y-axis' } : null,
      ...(made.stick ? [{ id: 'thumbstick', type: 'x-axis' }, { id: 'thumbstick', type: 'y-axis' }] : [])],
  };
  // Held as a Touch is: the hand's grip some 40 degrees from where it points.
  const grip = metaQuest3.controllerConfig.layout;
  const side = (hand) => ({ gamepad, gripOffsetMatrix: grip[hand].gripOffsetMatrix, numHapticActuators: 1 });
  const device = new XRDevice(made ? { ...metaQuest3, name: kind, controllerConfig: { profileId: made.profiles[0], fallbackProfileIds: made.profiles.slice(1), layout: { left: side('left'), right: side('right') } } } : metaQuest3, { stereoEnabled: true });
  if (kind === 'hands') { device.primaryInputMode = 'hand'; }
  if (kind === 'vision-pro') {
    ['left', 'right'].forEach((hand) => {
      const { inputSource } = device.controllers[hand];
      Object.defineProperties(inputSource, { targetRayMode: { value: 'transient-pointer' }, gamepad: { value: undefined }, profiles: { value: ['generic-hand-select', 'generic-trigger'] } });
      device.controllers[hand].connected = false;
    });
  }
  device.installRuntime({ forceInstall: true });
  device.position.set(options.x || 0, options.height || 1.65, options.z || 0);
  const half = (options.yaw || 0) / 2;
  device.quaternion.set(0, Math.sin(half), 0, Math.cos(half));
  const presenting = () => !!device.activeSession;
  const inputs = kind === 'hands' ? device.hands : device.controllers;
  window.__headset = { device, inputs, kind, windowFramesAsked: 0, options };
  // The session's own loop is IWER's `onDeviceFrame`; whatever else asks the window waits until the headset is taken off.
  window.requestAnimationFrame = (callback) => {
    if (!presenting() || callback.name === 'onDeviceFrame') { return native(callback); }
    window.__headset.windowFramesAsked += 1;
    handle += 1;
    held.set(handle, callback);
    return handle;
  };
  window.cancelAnimationFrame = (id) => { if (!held.delete(id)) { nativeCancel(id); } };
  window.__headset.takeOff = () => { held.forEach((callback) => native(callback)); held.clear(); };
}

/** Every page of `context` has a headset beside it. */
async function wearHeadset(context, options = {}) {
  await context.addInitScript({ path: IWER });
  const kind = options.device || 'meta-quest-touch-plus';
  if (!(kind in DEVICES)) { throw new Error(`no such device: ${kind} (${Object.keys(DEVICES).join(', ')})`); }
  await context.addInitScript(installDevice, { ...options, made: DEVICES[kind] });
  const models = process.env.CODEXR_CONTROLLER_MODELS;
  if (models) {
    await context.route(/^https:\/\/cdn\.aframe\.io\/controllers\//, (route) => {
      const file = path.join(models, new URL(route.request().url()).pathname.replace('/controllers/', ''));
      return fs.existsSync(file) ? route.fulfill({ path: file, contentType: 'model/gltf-binary', headers: { 'access-control-allow-origin': '*' } }) : route.abort('blockedbyclient');
    });
  }
}

/** In the page: turns a hand so that its pointing ray goes through `at` (world), from where a person holds it. */
function pointHand(side, at, from) {
  const { THREE } = window.AFRAME;
  const { device } = window.__headset;
  const rig = document.querySelector('[codexr-immersive-rig]').object3D;
  rig.updateMatrixWorld(true);
  const target = rig.worldToLocal(new THREE.Vector3(at.x, at.y, at.z));
  const head = new THREE.Vector3(device.position.x, device.position.y, device.position.z);
  const look = new THREE.Quaternion(device.quaternion.x, device.quaternion.y, device.quaternion.z, device.quaternion.w);
  const yaw = new THREE.Euler().setFromQuaternion(look, 'YXZ').y;
  // visionOS: the ray of a pinch leaves from between the eyes.
  const hand = window.__headset.kind === 'vision-pro' ? head.clone() : from ? rig.worldToLocal(new THREE.Vector3(from.x, from.y, from.z))
    : new THREE.Vector3(side === 'right' ? 0.22 : -0.22, -0.4, -0.35).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(head);
  const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(hand, target, new THREE.Vector3(0, 1, 0)));
  const controller = window.__headset.inputs[side];
  controller.position.set(hand.x, hand.y, hand.z);
  controller.quaternion.set(turn.x, turn.y, turn.z, turn.w);
}

/** What the ray of the lit laser meets first, and how far from `at` it passes. */
function readPointer(at) {
  const el = ['#leftController', '#rightController', '#gazeCursor', '#mouseCursor'].map((id) => document.querySelector(id))
    .find((one) => one?.components.raycaster?.data.enabled);
  if (!el) { return null; }
  const { raycaster } = el.components.raycaster;
  const hit = el.components.cursor?.intersectedEl || null;
  const { THREE } = window.AFRAME;
  return {
    id: el.id, line: !!el.getAttribute('line') && el.getAttribute('raycaster').showLine === true,
    hit: hit && (hit.id || hit.getAttribute('data-codexr-role') || hit.className || hit.tagName),
    off: at ? raycaster.ray.distanceToPoint(new THREE.Vector3(at.x, at.y, at.z)) : null,
    // Metres left to `at` when something is in the way.
    short: at && el.components.raycaster.intersections[0] ? raycaster.ray.origin.distanceTo(new THREE.Vector3(at.x, at.y, at.z)) - el.components.raycaster.intersections[0].distance : null,
  };
}

function headset(page) {
  const wait = (ms) => page.waitForTimeout(ms);
  /** `frames` frames of the session, however slow this computer draws them. */
  const frames = (count = 3) => page.evaluate((n) => new Promise((resolve) => {
    const scene = document.querySelector('a-scene');
    const step = (left) => (left ? scene.xrSession.requestAnimationFrame(() => step(left - 1)) : resolve());
    if (scene.xrSession) { step(n); } else { resolve(); }
  }), count);
  // `brief`: let go two frames later, whatever this computer takes to say so.
  const button = async (side, id, value, brief = false) => {
    await page.evaluate(async ([hand, name, both]) => {
     const set = (to) => {
      const { device, kind } = window.__headset;
      if (kind === 'hands') { device.hands[hand].updatePinchValue(to); return null; }
      const controller = device.controllers[hand];
      if (kind !== 'vision-pro') { controller.updateButtonValue(name, to); return null; }
      // visionOS: the source comes with the pinch and leaves with it.
      const { xrSession } = document.querySelector('a-scene');
      const { inputSource } = controller;
      const tell = (type) => new Promise((resolve) => {
        xrSession.requestAnimationFrame((time, frame) => { xrSession.dispatchEvent(new window.IWER.XRInputSourceEvent(type, { frame, inputSource })); resolve(); });
      });
      if (to) { controller.connected = true; return new Promise((resolve) => { xrSession.requestAnimationFrame(resolve); }).then(() => tell('selectstart')); }
      return tell('selectend').then(() => { controller.connected = false; });
     };
     await set(both[0]);
     if (both.length > 1) {
       const { xrSession } = document.querySelector('a-scene');
       for (let left = 2; left; left -= 1) { await new Promise((resolve) => { xrSession.requestAnimationFrame(resolve); }); }
       await set(both[1]);
     }
    }, [side, id, brief ? [value, 0] : [value]]);
    await frames(3);
  };
  const at = (find, argument) => page.evaluate(({ source, value }) => {
    const { THREE } = window.AFRAME;
    // The function came from this file's caller.
    const found = new Function('value', `return (${source})(value)`)(value);
    if (!found) { return null; }
    if (found.isVector3 || !found.isObject3D && 'x' in found) { return { x: found.x, y: found.y, z: found.z }; }
    const object = found.isObject3D ? found : found.object3D;
    object.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(object);
    const centre = box.isEmpty() ? object.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
    return { x: centre.x, y: centre.y, z: centre.z };
  }, { source: find.toString(), value: argument });
  const self = {
    page, frames, at,
    /** Presses the page's own Enter VR button (or AR), as a person does with the headset's browser. */
    async enter(mode = 'vr') {
      await page.locator(mode === 'ar' ? '.a-enter-ar-button' : '.a-enter-vr-button').click({ timeout: 20000 });
      await page.waitForFunction(() => !!document.querySelector('a-scene').xrSession, null, { timeout: 20000, polling: 100 });
      await frames(4);
      if (await page.evaluate(() => window.__headset.inputs !== window.__headset.device.hands && window.__headset.kind !== 'vision-pro')) {
        await page.waitForFunction(() => ['left', 'right'].every((side) => document.getElementById(side + 'Controller')?.components['tracked-controls']?.controller), null, { timeout: 8000, polling: 100 }).catch(() => {});
      }
      await wait(500);
    },
    async exit() { await page.evaluate(() => { const done = document.querySelector('a-scene').exitVR(); window.__headset.takeOff(); return done; }); await wait(300); },
    async hand(side, point, from) { await page.evaluate(({ source, args }) => new Function('args', `return (${source})(...args)`)(args), { source: pointHand.toString(), args: [side, point, from] }); await frames(4); await wait(120); },
    /** Points at an object, an element or a point found in the page; answers what the laser meets. */
    async aimAt(side, find, argument, from) {
      const point = await at(find, argument);
      if (!point) { throw new Error('nothing to point at: ' + find); }
      await self.hand(side, point, from);
      return { point, ...await page.evaluate(readPointer, point) };
    },
    pointer: (point) => page.evaluate(readPointer, point),
    press: (side, id = 'trigger') => button(side, id, 1),
    release: (side, id = 'trigger') => button(side, id, 0),
    click: (side, id = 'trigger') => button(side, id, 1, true),
    /** Holds a stick for `ms`. */
    async stick(side, x, y, ms = 600) {
      const push = (dx, dy) => page.evaluate(([hand, a, b]) => {
        const controller = window.__headset.device.controllers[hand];
        const pad = window.__headset.options.made && !window.__headset.options.made.stick;
        controller.updateAxes(pad ? 'touchpad' : 'thumbstick', a, b);
        if (pad) { controller.updateButtonValue('touchpad', a || b ? 1 : 0); }
      }, [side, dx, dy]);
      await push(x, y); await wait(ms); await push(0, 0); await frames(3);
    },
    /** Moves the person's head in their own room: { x, y, z, yaw }. */
    async head(pose) {
      await page.evaluate((to) => {
        const { device } = window.__headset;
        device.position.set(to.x ?? device.position.x, to.y ?? device.position.y, to.z ?? device.position.z);
        const turn = new window.AFRAME.THREE.Quaternion().setFromEuler(new window.AFRAME.THREE.Euler(to.pitch || 0, to.yaw || 0, 0, 'YXZ'));
        device.quaternion.set(turn.x, turn.y, turn.z, turn.w);
      }, pose);
      await frames(4);
    },
    /** Turns the head towards a point of the scene. */
    async lookAt(find, argument) {
      const point = typeof find === 'function' ? await at(find, argument) : find;
      await page.evaluate((to) => {
        const { THREE } = window.AFRAME;
        const { device } = window.__headset;
        const rig = document.querySelector('[codexr-immersive-rig]').object3D;
        rig.updateMatrixWorld(true);
        const local = rig.worldToLocal(new THREE.Vector3(to.x, to.y, to.z));
        const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(device.position.x, device.position.y, device.position.z), local, new THREE.Vector3(0, 1, 0)));
        device.quaternion.set(turn.x, turn.y, turn.z, turn.w);
      }, point);
      await frames(4);
    },
    /** Where the person's eyes are in the scene, and where they look. */
    eyes: () => page.evaluate(() => {
      const { THREE } = window.AFRAME;
      const xr = document.querySelector('a-scene').renderer.xr.getCamera();
      const eye = new THREE.Vector3().setFromMatrixPosition(xr.matrixWorld);
      const look = new THREE.Vector3(0, 0, -1).transformDirection(xr.matrixWorld);
      return { x: eye.x, y: eye.y, z: eye.z, look: { x: look.x, y: look.y, z: look.z } };
    }),
    /** What both eyes see, side by side. */
    async picture(file) { await frames(2); await page.screenshot({ path: file, timeout: 60000 }); },
  };
  return self;
}

/** In the page: one point of each thing on the table that the right hand sees (on Vision Pro, the eyes), the largest first. */
function thingsOnTheTable() {
  const { THREE } = window.AFRAME;
  const { raycaster } = document.getElementById('rightController').components;
  raycaster.refreshObjects();
  const from = new THREE.Vector3().setFromMatrixPosition(document.querySelector('a-scene').renderer.xr.getCamera().matrixWorld);
  if (window.__headset.kind !== 'vision-pro') { from.add(new THREE.Vector3(0.22, -0.4, -0.35)); }
  const ray = new THREE.Raycaster(from, new THREE.Vector3(), 0, 40);
  ray.camera = document.querySelector('a-scene').camera; // sprites ask for it
  const found = new Map();
  for (let x = -3; x <= 3; x += 0.1) {
    for (let y = 0.95; y <= 2.4; y += 0.08) {
      ray.set(from, new THREE.Vector3(x, y, -18).sub(from).normalize());
      const hit = ray.intersectObjects(raycaster.objects, true).find((one) => { for (let up = one.object; up; up = up.parent) { if (!up.visible) { return false; } } return one.object.isMesh; });
      if (!hit || hit.point.z < -20.2 || Math.abs(hit.point.x) > 3.2 || hit.object.el?.hasAttribute('data-codexr-room-part')) { continue; }
      const key = hit.object.uuid + '#' + hit.instanceId;
      const thing = found.get(key) || { seen: 0 };
      thing.seen += 1;
      if (thing.seen <= 2) { thing.point = { x: hit.point.x, y: hit.point.y, z: hit.point.z }; }
      found.set(key, thing);
    }
  }
  return [...found.values()].sort((a, b) => b.seen - a.seen).slice(0, 8).map((thing) => thing.point);
}

/** In the page: the button that says `label`, on what is in the room now. */
const buttonSaying = (label) => {
  const lit = (el) => { for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return false; } } return !!el.object3D; };
  const says = (el) => [el, ...el.querySelectorAll('*')].some((one) => (one.getAttribute('codexr-text')?.value || one.getAttribute('text')?.value || one.getAttribute('value')) === label);
  return [...document.querySelectorAll('.babiaxraycasterclass')].findLast((el) => lit(el) && says(el));
};

module.exports = { thingsOnTheTable, buttonSaying, wearHeadset, headset, DEVICES };
