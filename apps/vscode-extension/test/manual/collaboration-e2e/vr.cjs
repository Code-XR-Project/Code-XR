'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// The room with a headset on, for every kind of controller, bare hands, and looking and pinching (headset.cjs): where
// the person appears, that each laser points and presses where the hand does, the grip, walking and turning, moving a
// screen, and leaving. Then, in each analysis, one press of the laser on every button and legend it can reach, and the
// cards of what is on the table.
// From apps/vscode-extension, after `npm run compile-tests`:
//   node test/manual/collaboration-e2e/vr.cjs                      everything (about eight minutes)
//   node test/manual/collaboration-e2e/vr.cjs devices [device...]  headset.cjs: DEVICES
//   node test/manual/collaboration-e2e/vr.cjs rooms [mode...]      single, dependency-graph, historical-compare, project-evolution, agent-flow
// $CODEXR_CONTROLLER_MODELS: see headset.cjs. Pictures of what both eyes see: $SHARED_SHOT_DIR. Voice: vr-voice.cjs.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, routeLibs, watch, writeChat, LOCAL } = require('./lib.cjs');
const { openers, stopEverything } = require('./openers.cjs');
const { wearHeadset, headset, DEVICES, thingsOnTheTable, buttonSaying } = require('./headset.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vr-'));
const demo = path.join(work, 'demo-lab');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const MODES = ['single', 'dependency-graph', 'historical-compare', 'project-evolution', 'agent-flow'];
const logs = [];
const failures = [];

async function wear(device, options = {}) {
  const browser = await launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 760, height: 400 } });
  await routeLibs(context);
  await wearHeadset(context, { device, ...options });
  const page = await context.newPage();
  watch(page, device, logs);
  await page.goto(LOCAL + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && document.querySelector('.codexr-mapping-ui-tab'), null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  return { browser, page, vr: headset(page) };
}

const near = (value, expected, margin, what) => assert.ok(Math.abs(value - expected) <= margin, `${what}: ${value.toFixed(3)}, not ${expected}`);
const rigAt = (page) => page.evaluate(() => { const { position, rotation } = document.getElementById('rig').object3D; return { x: position.x, y: position.y, z: position.z, yaw: rotation.y }; });

async function tryDevice(device) {
  // Not in the middle of their room, nor facing its front.
  const { browser, page, vr } = await wear(device, { x: 0.8, z: 0.5, yaw: 0.7 });
  try {
    await page.evaluate(() => {
      window.__told = [];
      document.addEventListener('click', (event) => { if (event.target.matches?.('.codexr-mapping-ui-tab')) { window.__told.push('click ' + event.target.getAttribute('data-codexr-mapping-tab')); } }, true);
      ['left', 'right'].forEach((side) => ['gripdown', 'gripup'].forEach((type) => document.getElementById(side + 'Controller').addEventListener(type, () => window.__told.push(type))));
    });
    const told = () => page.evaluate(() => window.__told.splice(0));
    await vr.enter();
    const eyes = await vr.eyes();
    near(eyes.x, 0.07, 0.06, 'before the table'); near(eyes.y, 1.65, 0.06, 'at their own height'); near(eyes.z, -13.1, 0.06, 'near the table');
    near(eyes.look.z, -1, 0.01, 'facing it');
    for (const [side, tab] of [['right', 'height'], ['left', 'color']]) {
      const { point } = await vr.aimAt(side, (name) => document.querySelector(`.codexr-mapping-ui-tab[data-codexr-mapping-tab="${name}"]`), tab);
      await told();
      await vr.press(side);
      near((await vr.pointer(point)).off, 0, 0.01, `the ray of the ${side} hand goes where it points`);
      await vr.release(side);
      assert.deepEqual(await told(), [`click ${tab}`], `one press of the ${side} hand is one click`);
    }
    const before = await rigAt(page);
    if (device === 'hands' || device === 'vision-pro') {
      await vr.hand('right', { x: 3, y: 0.09, z: -11 });
      await vr.click('right');
      const there = await vr.eyes();
      near(there.x, 3, 0.4, 'pressing the floor goes there'); near(there.z, -11, 0.4, 'pressing the floor goes there');
      const climb = (way) => document.querySelector(`[data-codexr-climb="${way}"]`);
      for (const [way, height] of [['up', 0.5], ['up', 1], ['down', 0.5], ['down', 0], ['down', 0]]) {
        await vr.aimAt('right', climb, way);
        if (way === 'up' && height === 0.5) { await vr.picture(path.join(shots, `vr-climb-${device}.png`)); }
        await vr.click('right');
        near((await rigAt(page)).y, height, 0.01, `the ${way} button`);
      }
    } else {
      await vr.click('right', 'squeeze');
      assert.deepEqual(await told(), ['gripdown', 'gripup'], 'the grip, once');
      await vr.stick('left', 0, 1, 900);
      const walked = await rigAt(page);
      assert.ok(Math.hypot(walked.x - before.x, walked.z - before.z) > 0.1, 'the left stick walks');
      const from = await vr.eyes();
      await vr.stick('right', 1, 0, 700);
      const to = await vr.eyes();
      assert.ok(Math.abs((await rigAt(page)).yaw - walked.yaw) > 0.1, 'the right stick turns');
      assert.ok(Math.hypot(to.x - from.x, to.z - from.z) < 0.12, 'on the spot');
      // Pushed forward is -1 (headset.cjs gives the axis as it is).
      await vr.stick('right', 0, -1, 900);
      const risen = await rigAt(page);
      assert.ok(risen.y > 0.5, 'the right stick goes up: ' + risen.y);
      near(risen.yaw, (await rigAt(page)).yaw, 0.001, 'without turning');
      near((await vr.eyes()).y, 1.65 + risen.y, 0.06, 'and the eyes with it');
      await vr.stick('right', 0, 1, 2500);
      near((await rigAt(page)).y, 0, 0.001, 'and down to the floor, never under it');
      assert.equal(await page.evaluate(() => !!document.querySelector('[data-codexr-climb]')), false, 'no buttons for who has two controllers');
    }
    await vr.picture(path.join(shots, `vr-${device}.png`));
    await vr.exit();
    const back = await rigAt(page);
    near(back.y, 1.75, 0.01, 'at the height of the desktop again'); near(back.z, -10.75, 0.01, 'where they were');
    console.log(`ok  ${device}`);
  } catch (error) {
    failures.push(`${device}: ${error.message}`);
    console.log(`FAILED ${device}: ${error.message}`);
  }
  await browser.close();
}

/** In the page: a hand aims at every button and legend it can reach, presses, and says which got the click. Nothing is done with the clicks. */
async function pressEverything(limit) {
  const { THREE } = window.AFRAME;
  const scene = document.querySelector('a-scene');
  const { raycaster } = document.getElementById('rightController').components;
  const controller = window.__headset.inputs.right;
  const rig = document.getElementById('rig').object3D;
  const lit = (object) => { for (let one = object; one; one = one.parent) { if (!one.visible) { return false; } } return true; };
  const owner = (object) => { for (let one = object; one; one = one.parent) { if (one.el) { return one.el; } } return null; };
  const text = (el) => [el, ...el.querySelectorAll('*')].map((one) => one.getAttribute('codexr-text')?.value || one.getAttribute('text')?.value || one.getAttribute('value')).find(Boolean) || '';
  const same = (one, other) => one === other || one.contains(other) || other.contains(one);
  const frames = async (count) => { for (let left = count; left; left -= 1) { await new Promise((resolve) => { scene.xrSession.requestAnimationFrame(resolve); }); } };
  raycaster.refreshObjects();
  const from = new THREE.Vector3().setFromMatrixPosition(scene.renderer.xr.getCamera().matrixWorld).add(new THREE.Vector3(0.2, -0.35, 0));
  const ray = new THREE.Raycaster(from, new THREE.Vector3(), 0, 100);
  const within = [];
  document.querySelectorAll('.babiaxraycasterclass').forEach((el) => {
    if (!el.object3D || !lit(el.object3D) || el.closest('#codexrRoom')) { return; }
    const box = new THREE.Box3().setFromObject(el.getObject3D('mesh') || el.object3D);
    if (box.isEmpty()) { return; }
    const at = box.getCenter(new THREE.Vector3());
    ray.set(from, at.clone().sub(from).normalize());
    const hit = ray.intersectObjects(raycaster.objects, true).find((one) => lit(one.object));
    if (hit && same(owner(hit.object), el)) { within.push({ el, at, text: text(el) }); }
  });
  const got = [];
  const keep = (event) => { if (event.target?.object3D) { got.push(event.target); event.stopImmediatePropagation(); } };
  const types = ['click', 'mousedown', 'mouseup'];
  types.forEach((type) => document.addEventListener(type, keep, true));
  const missed = [];
  const chosen = within.slice(0, limit);
  for (const { el, at, text: label } of chosen) {
    rig.updateMatrixWorld(true);
    const hand = rig.worldToLocal(from.clone());
    const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(hand, rig.worldToLocal(at.clone()), new THREE.Vector3(0, 1, 0)));
    controller.position.set(hand.x, hand.y, hand.z);
    controller.quaternion.set(turn.x, turn.y, turn.z, turn.w);
    await frames(3);
    got.length = 0;
    controller.updateButtonValue('trigger', 1);
    await frames(2);
    controller.updateButtonValue('trigger', 0);
    await frames(2);
    // A panel drawn again has new elements: its button is the one that says the same.
    if (!got.some((one) => one.id !== 'rightController' && (same(one, el) || (label && text(one) === label)))) { missed.push(label || el.id || el.className); }
  }
  types.forEach((type) => document.removeEventListener(type, keep, true));
  return { pressed: chosen.length, missed };
}

/** In the page: every text that can be read now. */
function textsNow() {
  const texts = [];
  document.querySelectorAll('a-scene *').forEach((el) => {
    const value = el.getAttribute('codexr-text')?.value ?? el.getAttribute('text')?.value ?? (el.tagName === 'A-TEXT' ? el.getAttribute('value') : null);
    if (!value || !el.object3D) { return; }
    for (let one = el.object3D; one; one = one.parent) { if (!one.visible) { return; } }
    texts.push(String(value));
  });
  return texts;
}

/** Opens a building or a folder with the laser alone (its card, Analyze) and comes back with Home. */
async function openWithTheLaser(page, vr, mode, points) {
  const inside = () => page.evaluate((id) => {
    if (id === 'single') { const { active, chartBuilt, entity } = window.CodeXRDrillDownRuntime.getState(); return active && chartBuilt ? entity.target.relativePath : ''; }
    const runtime = id === 'project-evolution' ? window.CodeXRProjectEvolutionRuntime : window.CodeXRHistoricalComparisonRuntime;
    return runtime.getState().result?.drill?.relativePath || '';
  }, mode);
  const becomes = async (check, what) => { for (let left = 60; left; left -= 1) { if (check(await inside())) { return; } await page.waitForTimeout(500); } assert.fail(what); };
  let analyze = null;
  for (const point of points) {
    await vr.hand('right', point);
    await vr.click('right');
    await page.waitForTimeout(500);
    analyze = await vr.at(buttonSaying, 'Analyze file') || await vr.at(buttonSaying, 'Analyze folder');
    if (analyze) { break; }
  }
  assert.ok(analyze, 'a building opens its card with a press');
  await vr.hand('right', analyze);
  await vr.click('right');
  await becomes((path) => path !== '', 'Analyze goes into it');
  await page.waitForTimeout(1500);
  await vr.aimAt('right', buttonSaying, 'Home');
  await vr.click('right');
  await becomes((path) => path === '', 'and Home comes back');
  await page.waitForTimeout(1500);
}

async function tryRoom(mode) {
  const { browser, page, vr } = await wear('meta-quest-touch-plus');
  try {
    await page.evaluate((id) => window.CodeXRAnalysisModeRuntime.selectModeOption(id), mode);
    if (mode === 'agent-flow') {
      await page.waitForFunction(() => { window.CodeXRAgentFlowRuntime.requestSources(); return window.CodeXRAgentFlowRuntime.__testing.state.sources.length > 0; }, null, { timeout: 30000, polling: 500 });
      await page.evaluate(() => window.CodeXRAgentFlowRuntime.openSource(window.CodeXRAgentFlowRuntime.__testing.state.sources[0].id));
    }
    if (mode === 'project-evolution') {
      // The commits arrive after the mode opens; until then there is nothing to start.
      await page.waitForFunction(() => { try { window.CodeXRProjectEvolutionRuntime.start(); return true; } catch { return false; } }, null, { timeout: 40000, polling: 500 });
      await page.waitForFunction(() => { const s = window.CodeXRProjectEvolutionRuntime.getState(); return s.result?.frames?.length > 2 && s.appliedFrameIndex >= 0 && !s.applyingMapping; }, null, { timeout: 60000, polling: 500 });
      await page.evaluate(() => { window.CodeXRProjectEvolutionRuntime.pause(); window.CodeXRProjectEvolutionRuntime.seek(window.CodeXRProjectEvolutionRuntime.getState().result.frames.length - 1); });
    }
    if (mode === 'historical-compare') {
      const references = () => window.CodeXRHistoricalComparisonRuntime.__testing.state;
      await page.waitForFunction(`(${references})().references?.sources?.filter((source) => source.kind === 'gitRef').length > 1`, null, { timeout: 40000, polling: 500 });
      await page.evaluate(() => {
        const { state } = window.CodeXRHistoricalComparisonRuntime.__testing;
        const commits = state.references.sources.filter((source) => source.kind === 'gitRef');
        state.selected = { left: commits[1].id, right: commits[0].id };
      });
    }
    await page.waitForTimeout(6000);
    await vr.enter();
    if (mode === 'historical-compare') {
      await vr.aimAt('right', buttonSaying, 'Compare');
      await vr.click('right');
      await page.waitForFunction(() => window.CodeXRHistoricalComparisonRuntime.getState().result, null, { timeout: 30000, polling: 500 });
      await page.waitForTimeout(3000);
    }
    const away = { x: 0, y: 9, z: -15 };
    await vr.hand('right', away);
    const before = await page.evaluate(textsNow);
    const fresh = async () => (await page.evaluate(textsNow)).filter((text) => !before.includes(text));
    const points = await page.evaluate(thingsOnTheTable);
    let legends = 0;
    for (const point of points) {
      await vr.hand('right', point);
      await page.waitForTimeout(250);
      if ((await fresh()).length) {
        legends += 1;
        if (legends === 2) { await vr.lookAt({ x: point.x / 2, y: 1.6, z: point.z }); await vr.hand('right', point); await vr.picture(path.join(shots, `vr-room-${mode}.png`)); await vr.head({ yaw: 0 }); }
      }
    }
    assert.ok(legends >= Math.min(3, points.length), `the laser brings up the legends of what is on the table: ${legends} of ${points.length}`);
    await vr.hand('right', away);
    await page.waitForTimeout(700);
    assert.deepEqual(await fresh(), [], 'and they go with it');
    if (['single', 'project-evolution', 'historical-compare'].includes(mode)) { await openWithTheLaser(page, vr, mode, points); }
    const { pressed, missed } = await page.evaluate(pressEverything, 120);
    assert.ok(pressed > 10, `buttons in reach: ${pressed}`);
    assert.deepEqual(missed, [], 'every button gets its press');
    await vr.exit();
    console.log(`ok  ${mode}: ${pressed} buttons and legends pressed, ${legends} of ${points.length} things on the table say what they are`);
  } catch (error) {
    failures.push(`${mode}: ${error.message}`);
    console.log(`FAILED ${mode}: ${error.message}`);
    await page.screenshot({ path: path.join(shots, `vr-failure-${mode}.png`) }).catch(() => {});
  }
  await browser.close();
}

(async () => {
  const [section, ...chosen] = process.argv.slice(2);
  fs.mkdirSync(shots, { recursive: true });
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  writeChat(work, demo, 'shared-demo');
  try {
    await openers.extension({ target: demo, kind: 'directory-deep', folder: demo, work });
    if (section !== 'rooms') {
      const devices = chosen.length ? chosen : Object.keys(DEVICES);
      // Three at a time: with more, the processor draws so few frames that nobody walks.
      await Promise.all([0, 1, 2].map(async () => { while (devices.length) { await tryDevice(devices.shift()); } }));
    }
    // One after another: whoever is in the room changes the analysis for everybody.
    if (section !== 'devices') { for (const mode of chosen.length ? chosen : MODES) { await tryRoom(mode); } }
  } catch (error) { failures.push(error.stack); }
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  const errors = [...new Set(logs.filter((entry) => /PAGEERROR/.test(entry)))];
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failures.length ? 'FAILED\n' + failures.join('\n') : 'EVERY HEADSET WORKS', '\nlogs and pictures:', work);
  process.exit(failures.length || errors.length ? 1 : 0);
})();
