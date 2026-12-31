'use strict';
/* global window, document, navigator, performance -- evaluated in the browser pages through Playwright */
// Everything a person does with the room, done with a headset on and its laser alone: each step presses the real control
// and checks what it did, there and in the page of a guest at a desktop. The list is docs/xr-testing/VR_INTERACTIONS.md.
// From apps/vscode-extension, after `npm run compile-tests` and `npm run compile`:
//   node test/manual/collaboration-e2e/vr-room.cjs [section...]        (SECTIONS below)
// $HEADSET is one of headset.cjs's DEVICES. $CODEXR_CONTROLLER_MODELS: see headset.cjs. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { launch, lanGuest, routeLibs, watch, ctl, LOCAL } = require('./lib.cjs');
const { openers, stopEverything } = require('./openers.cjs');
const { wearHeadset, headset, thingsOnTheTable, buttonSaying } = require('./headset.cjs');
const { openChat } = require('./voiceScene.cjs');
const rest = require('./vr-room-rest.cjs');

const device = process.env.HEADSET || 'meta-quest-touch-plus';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vr-room-'));
const demo = path.join(work, 'demo-lab');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const logs = [];
const failures = [];
let me = null;
let guest = null;
let vr = null;
let lastPress = '';

const read = (page, state, argument) => page.evaluate(state, argument);
async function becomes(what, page, state, check, argument) {
  let value;
  for (const end = Date.now() + 20000; ;) {
    value = await read(page, state, argument);
    if (typeof check === 'function' ? check(value) : JSON.stringify(value) === JSON.stringify(check)) { return value; }
    if (Date.now() > end) { assert.fail(`${what}: ${JSON.stringify(value)}`); }
    await page.waitForTimeout(150);
  }
}
/** The same for who wears the headset and for the guest. */
async function both(what, state, check, argument) {
  const value = await becomes(what, me, state, check, argument);
  await becomes(`${what}, for the guest`, guest, state, typeof check === 'function' ? check : value, argument);
  return value;
}
async function step(what, action) {
  if (process.env.ONLY && !process.env.ONLY.split(',').some((part) => what.includes(part))) { return; }
  try { await action(); console.log(`ok  ${what}`); } catch (error) {
    failures.push(`${what}: ${error.message}`);
    console.log(`FAILED ${what}: ${error.message}\n    last press: ${lastPress}`);
    await me.screenshot({ path: path.join(shots, `vr-room-failure-${failures.length}.png`) }).catch(() => {});
  }
}

/** Presses the button that says `label`, turning to it first, as a person does. */
async function press(label, find = buttonSaying) {
  const point = await vr.at(find, label);
  assert.ok(point, `there is "${label}"`);
  await vr.lookAt(point);
  await me.evaluate(() => {
    window.__presses = [];
    if (!window.__watching) { window.__watching = true; ['mousedown', 'mouseup', 'click'].forEach((type) => document.addEventListener(type, (event) => { if (event.target.object3D) { window.__presses.push(`${type} ${event.target.id || event.target.getAttribute("text")?.value || event.target.className}`); } }, true)); }
  });
  let seen = await vr.aimAt('right', find, label);
  if (seen.short > 0.3) {
    // The table is in the way of a hand at the waist: held up, at the side of the eyes.
    const { x, y, z } = await vr.eyes();
    seen = await vr.aimAt('right', find, label, { x: x + 0.2, y: y - 0.05, z: z - 0.3 });
  }
  assert.ok(!(seen.short > 0.3), `the laser reaches "${label}": ${JSON.stringify(seen)}`);
  await vr.click('right');
  lastPress = `${label} at ${JSON.stringify(seen)}: ${await me.evaluate(() => window.__presses.join(', '))}`;
}
/** Presses a button of a panel drawn in one canvas (the people). */
const inPeople = (id) => {
  const { view, panel, design } = window.CodeXRPeoplePanelRuntime.__testing.state;
  const button = view.buttons.find((one) => one.id === id && one.on);
  if (!button || !design) { return null; }
  const at = new window.AFRAME.THREE.Vector3(button.x + button.width / 2 - design.width / 2, design.height / 2 - button.y - button.height / 2, 0);
  panel.plane.object3D.updateWorldMatrix(true, false);
  return panel.plane.object3D.localToWorld(at);
};
const pressPerson = (id) => press(id, inPeople);
const mode = () => { const s = window.CodeXRAnalysisModeRuntime.getState(); return s.transitioning ? 'changing' : s.mode; };
/** Things on the table, seen from before it. */
async function table() { await vr.head({ yaw: 0 }); return me.evaluate(thingsOnTheTable); }
async function pointAt(point) { await vr.hand('right', point); await vr.click('right'); await me.waitForTimeout(400); }

// ---- The room --------------------------------------------------------------------
async function room() {
  await step('the guide: another section, for everybody', async () => {
    await press('Normal');
    await both('the section', () => window.CodeXRGuideRuntime.getState().sectionIndex, 1);
  });
  const screens = () => document.querySelectorAll('[id^="codexrVirtualScreenRoot"]').length;
  await step('a screen is added and taken away', async () => {
    const before = await read(me, screens);
    await press('+ Add screen');
    await both('one more', screens, before + 1);
    await press('Del');
    await both('and gone', screens, before);
  });
  await step('a screen is minimized and opened again', async () => {
    const small = () => [...document.querySelectorAll('.babiaxraycasterclass')].filter((el) => el.getAttribute('text')?.value === 'Exp').length;
    await press('Min');
    await both('minimized', small, 1);
    await press('Exp');
    await both('opened', small, 0);
  });
  await step('sharing a screen, where the headset has none to share, says so', async () => {
    await me.evaluate(() => { if (navigator.mediaDevices) { Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined, configurable: true }); } });
    await press('Share');
    await becomes('said in the scene', me, () => [...document.querySelectorAll('a-scene a-text')].some((el) => /not available in this browser/.test(el.getAttribute('value') || '')), true);
  });
}

// ---- The people --------------------------------------------------------------------
async function people() {
  const others = () => window.CodeXRCollaborationRuntime.getClient().getState().participants.map((one) => one.displayName).sort();
  const leia = await read(guest, () => window.CodeXRCollaborationRuntime.getClient().getState().peerId);
  const mine = await read(me, () => window.CodeXRCollaborationRuntime.getClient().getState().peerId);
  await step('writing one\'s name with the keyboard of the room', async () => {
    await pressPerson('rename');
    for (const key of ['key:A', 'key:n', 'key:a']) { await pressPerson(key); }
    await vr.picture(path.join(shots, 'vr-room-keyboard.png'));
    await pressPerson('save');
    await both('everybody reads it', others, (names) => names.includes('Ana'));
  });
  await step('turning somebody down, silencing them and hearing them again', async () => {
    const heard = (id) => { const person = window.CodeXRRoomVoice.person(id); return [person.volume, !!person.silenced]; };
    const [volume] = await read(me, heard, leia);
    await pressPerson(`quieter:${leia}`);
    await becomes('lower', me, heard, ([now]) => now < volume, leia);
    await pressPerson(`silence:${leia}`);
    await becomes('silent', me, heard, ([, silenced]) => silenced, leia);
    await pressPerson(`silence:${leia}`);
    await becomes('heard', me, heard, ([, silenced]) => !silenced, leia);
  });
  await step('the others see them go up, and where they point', async () => {
    const seen = (id) => { const el = [...document.querySelectorAll('[codexr-avatar]')].find((one) => one.id.includes(id) || one.getAttribute('data-peer-id') === id) || document.querySelector('[codexr-avatar]'); return el.components['codexr-avatar'].bodyRoot.object3D.position.y; };
    const before = await read(guest, seen, mine);
    const sticks = !['hands', 'vision-pro'].includes(device);
    const climb = (way) => document.querySelector(`[data-codexr-climb="${way}"]`);
    if (sticks) { await vr.stick('right', 0, -1, 900); } else { await press('up', climb); }
    await becomes('higher', guest, seen, (y) => y > before + 0.4, mine);
    if (sticks) { await vr.stick('right', 0, 1, 2500); } else { await press('down', climb); }
    await becomes('on the floor again', guest, seen, (y) => Math.abs(y - before) < 0.15, mine);
  });
  await step('the goodbye of somebody else is seen', async () => {
    await guest.evaluate(() => window.CodeXRCollaborationRuntime.getClient().wave());
    await becomes('they wave', me, () => [...document.querySelectorAll('[codexr-avatar]')].some((el) => el.components['codexr-avatar'].waveLeft > 0), true);
  });
  await step('Manage and Expel ask first', async () => {
    await pressPerson(`manage:${leia}`);
    await pressPerson(`expel:${leia}`);
    const asks = () => window.CodeXRPeoplePanelRuntime.__testing.state.confirm?.peerId || '';
    await becomes('Sure?', me, asks, leia);
    assert.deepEqual((await read(guest, others)).length, 2, 'nobody is out yet');
    await pressPerson(`manage:${leia}`);
  });
}

// ---- The city --------------------------------------------------------------------
async function city() {
  const chart = () => window.CodeXRMappingUiRuntime.getState().chartId;
  const cards = () => window.CodeXRDrillDownRuntime.getState().cards.map((card) => card.label);
  await step('another chart, and the city back', async () => {
    await press('Chart', (label) => [...document.querySelectorAll('.codexr-mapping-ui-tab')].find((el) => el.getAttribute('data-codexr-mapping-tab') === label.toLowerCase()));
    const option = (id) => document.querySelector(`[data-codexr-chart-id="${id}"]`);
    await press('bars', option);
    await both('bars', chart, 'bars');
    await press('city', option);
    await both('the city', chart, 'city');
    await me.waitForTimeout(3000);
  });
  await step('another field for a dimension', async () => {
    const fields = () => JSON.stringify(window.CodeXRMappingUiRuntime.getState().lastKnownGoodMapping);
    const before = await read(me, fields);
    await press('Height', (label) => [...document.querySelectorAll('.codexr-mapping-ui-tab')].find((el) => el.getAttribute('data-codexr-mapping-tab') === label.toLowerCase()));
    await press('function Cnt');
    await both('mapped', fields, (value) => value !== before);
    await me.waitForTimeout(2500);
  });
  await step('the card of a building stays open, takes a note and closes', async () => {
    for (const point of await table()) { await pointAt(point); if ((await read(me, cards)).length) { break; } }
    await both('the card', cards, (list) => list.length === 1);
    await press('Add note');
    await both('its mark', () => document.querySelectorAll('[data-codexr-role="scene-note marker"]').length, (count) => count === 1);
    await vr.picture(path.join(shots, 'vr-room-note.png'));
    await press('Open in editor');
    const opened = async () => (await ctl('/opened')).length;
    for (const end = Date.now() + 8000; !await opened() && Date.now() < end;) { await me.waitForTimeout(200); }
    assert.ok(await opened(), 'its file is opened on the computer');
    await press('X');
    await both('closed', cards, []);
  });
}

// ---- The analyses --------------------------------------------------------------------
async function graph() {
  await step('the analyses menu, and the dependency graph from it', async () => {
    await press('Analyses');
    await both('the menu', mode, (value) => value !== 'single' && value !== 'changing');
    await vr.picture(path.join(shots, 'vr-room-analyses.png'));
    await press('dependency-graph', (id) => document.querySelector(`[data-codexr-mode-option="${id}"], [data-codexr-analysis-option="${id}"]`) || [...document.querySelectorAll('.babiaxraycasterclass')].find((el) => /dependency/i.test([el, ...el.querySelectorAll('*')].map((one) => one.getAttribute('value') || one.getAttribute('text')?.value || '').join(' ')) && el.object3D.visible));
    await both('the graph', mode, 'dependency-graph');
    await me.waitForFunction(() => window.CodeXRDependencyGraphRuntime.getState().active === true, null, { timeout: 40000, polling: 300 });
    await me.waitForTimeout(4000);
  });
  const component = () => [...document.querySelectorAll('*')].map((el) => el.components?.['codexr-dependency-graph']).find(Boolean);
  await step('a node opens its card', async () => {
    const pinned = `(${component})()?.pinnedSelections.length ?? 0`;
    for (const point of await table()) { await pointAt(point); if (await read(me, pinned)) { break; } }
    await both('open', pinned, 1);
  });
  await step('its layout and its smells', async () => {
    const layout = () => [...document.querySelectorAll('a-text, a-entity')].map((el) => el.getAttribute('value') || el.getAttribute('text')?.value || '').find((text) => /^Layout: /.test(text));
    const was = await read(me, layout);
    await press(was);
    await both('another layout', layout, (value) => value && value !== was);
    await press('Smells: off');
    await both('the smells', () => window.CodeXRDependencyGraphRuntime.getSmellsState().enabled, true);
  });
}

async function evolution() {
  const movie = () => { const s = window.CodeXRProjectEvolutionRuntime.getState(); return [s.frameIndex, s.playing, s.speed]; };
  await step('the movie of the project is made and played', async () => {
    await me.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('project-evolution'));
    await me.waitForFunction(() => window.CodeXRProjectEvolutionRuntime.getState().references?.sources?.length > 1 || document.querySelector('a-scene').textContent !== null, null, { timeout: 30000, polling: 300 });
    await me.waitForTimeout(5000);
    await press('Generate movie');
    await both('its frames', () => window.CodeXRProjectEvolutionRuntime.getState().result?.frames?.length ?? 0, (count) => count > 2);
    await me.waitForTimeout(3000);
    if (await vr.at(buttonSaying, 'Pause')) { await press('Pause'); }
    await both('paused', movie, ([, playing]) => !playing);
    await press('2x');
    await both('faster', movie, ([, , speed]) => speed === 2);
    const [at] = await read(me, movie);
    await press(at ? 'Prev' : 'Next');
    await both('a step', movie, ([index]) => index === (at ? at - 1 : 1));
    await press('Play');
    await both('it plays', movie, ([, playing]) => playing);
    await press('Pause');
    await both('and stops', movie, ([, playing]) => !playing);
  });
}

// ---- Agent Flow --------------------------------------------------------------------
async function agentFlow() {
  const flow = (key) => { const s = window.CodeXRAgentFlowRuntime.getState(); return key ? key.split('.').reduce((value, name) => value?.[name], s) ?? null : s.active; };
  await step('a chat is opened from the list', async () => {
    await me.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('agent-flow'));
    await me.waitForFunction(() => { window.CodeXRAgentFlowRuntime.requestSources(); return window.CodeXRAgentFlowRuntime.__testing.state.sources.length > 0; }, null, { timeout: 30000, polling: 500 });
    await me.waitForTimeout(1500);
    const row = () => [...document.querySelectorAll('.babiaxraycasterclass')].find((el) => /^Claude Code/.test([el, ...el.querySelectorAll('*')].map((one) => one.getAttribute('value') || one.getAttribute('codexr-text')?.value || one.getAttribute('text')?.value).find(Boolean) || ''));
    await press('chat', row);
    await both('its city', flow, (steps) => steps > 1, 'steps');
    await me.waitForTimeout(5000);
  });
  await step('Prev turn, Next, Play and Pause', async () => {
    await press('Prev turn');
    const at = await read(me, flow, 'stepIndex');
    await both('the step', flow, at, 'stepIndex');
    await press('Next');
    await both('the next', flow, at + 1, 'stepIndex');
    await press('Play');
    await both('playing', flow, true, 'playing');
    await press('Pause');
    await both('paused', flow, false, 'playing');
  });
  await step('the timeline goes where it is pressed', async () => {
    await press('timeline', () => document.querySelector('.codexr-agent-flow-timeline'));
    const middle = Math.floor(await read(me, flow, 'steps') / 2);
    await both('the middle', flow, (index) => Math.abs(index - middle) <= 1, 'stepIndex');
  });
  await step('the legend of a building stays open and closes', async () => {
    let point = null;
    for (const one of await table()) { await pointAt(one); if (await read(me, flow, 'pin')) { point = one; break; } }
    assert.ok(point, 'a building');
    await both('open', flow, (pin) => !!pin, 'pin');
    await vr.picture(path.join(shots, 'vr-room-legend.png'));
    await pointAt(point);
    await both('closed', flow, null, 'pin');
  });
  await step('the panel City data', async () => {
    await press('City data');
    await becomes('open', me, flow, true, 'city.open');
    await vr.picture(path.join(shots, 'vr-room-city-data.png'));
    await press('Complexity');
    await both('its colours', flow, 'complexity', 'city.color');
    await press('Area');
    await press('All the same');
    await both('its areas', flow, 'same', 'city.area');
    await press('Reset');
    await both('as before', flow, 'activity', 'city.color');
    await press('City data');
    await becomes('put away', me, flow, false, 'city.open');
  });
  await step('the switches', async () => {
    for (const [label, key] of [['Wake', 'wake'], ['Heat', 'heat'], ['Turn rings', 'rings']]) {
      const was = await read(me, flow, `toggles.${key}`);
      await press(label);
      await both(label, flow, !was, `toggles.${key}`);
      await press(label);
      await both(`${label} back`, flow, was, `toggles.${key}`);
    }
  });
  const card = () => !!window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card;
  const grip = device === 'hands' || device === 'vision-pro' ? 'trigger' : 'squeeze';
  const pickUp = async () => {
    const held = () => { const s = window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot(); return !!(s.carrying || s.ghost); };
    const points = await table();
    for (const point of points) {
      await vr.hand('right', point);
      await vr.press('right', grip);
      await me.waitForTimeout(grip === 'trigger' ? 1200 : 300);
      if (await read(me, held)) { break; }
      await vr.release('right', grip);
      await me.waitForTimeout(200);
      if (grip === 'trigger' && await read(me, flow, 'pin')) { await vr.click('right'); }
    }
    await both('in the hand', held, true);
  };
  const carry = async () => {
    await pickUp();
    // Over the other buildings, until one can take it (the same language, not deleted).
    const others = await read(me, () => {
      const view = window.CodeXRAgentFlowRuntime.__testing.getView();
      const { carrying } = window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot();
      return view.files.map((file, index) => index).filter((index) => index !== carrying.file && !view.files[index].deleted)
        .map((index) => { const base = view.city.getBuildingBase(index); const { x, y, z } = view.buildingsEl.object3D.localToWorld(new window.AFRAME.THREE.Vector3(base.x, base.y, base.z)); return { x, y: y + 0.05, z }; });
    });
    const taken = () => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().carrying?.target >= 0;
    for (const point of others) { await vr.hand('right', point); await me.waitForTimeout(400); if (await read(me, taken)) { break; } }
    assert.ok(await read(me, taken), 'a building that takes it');
    await vr.picture(path.join(shots, 'vr-room-carried.png'));
    await vr.release('right', grip);
    await becomes('its card', me, card, true);
  };
  await step('a carried floor is seen in the air too', async () => {
    // Where it is on the table, for who carries it and for who sees it.
    const height = () => { const { refactor } = window.CodeXRAgentFlowRuntime.__testing.getView(); return refactor.visuals?.ghost.visible ? refactor.carry?.at?.y ?? refactor.seen?.to?.[1] ?? null : null; };
    await pickUp();
    const before = await read(me, height);
    const eyes = await vr.eyes();
    await vr.hand('right', { x: eyes.x, y: eyes.y + 2, z: eyes.z - 5 });
    await both('higher', height, (y) => y !== null && y > before + 0.5);
    await vr.release('right', grip);
    await both('put back', () => { const { carrying, ghost } = window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot(); return !!carrying || ghost; }, false);
    assert.equal(await read(me, card), false, 'let go in the air, nothing is asked');
  });
  await step('a floor is taken with the grip, carried and let go', async () => {
    await carry();
    await press('Cancel');
    await becomes('cancelled', me, card, false);
  });
  await step('a floor is sent to the AI', async () => {
    const markers = () => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().markers.length;
    await carry();
    const name = await read(me, () => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card.proposal.source.name);
    await vr.picture(path.join(shots, 'vr-room-send.png'));
    await press('Send to agent');
    await becomes('sent', me, () => window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card?.status ?? 'sent', 'sent');
    await both('marked for everybody', markers, 1);
    const { prompt } = await ctl('/refactors?take=1');
    assert.ok(prompt.includes(name), prompt);
    await both('and taken away with it', markers, 0);
  });
  await step('the metro map, a station and the city again', async () => {
    await press('Metro map');
    await both('the map', flow, (view) => view === 'metro', 'sceneView');
    await me.waitForTimeout(3000);
    const before = await read(me, flow, 'stepIndex');
    await vr.picture(path.join(shots, 'vr-room-metro.png'));
    const stop = (index) => {
      const surface = [...document.querySelectorAll('.babiaxraycasterclass')].find((el) => /metro/.test(el.className + (el.getAttribute('data-codexr-role') || '')));
      const { metro } = window.CodeXRAgentFlowRuntime.__testing.state.view || {};
      const one = metro?.stops?.find((place) => !place.station.steps.includes(index));
      return one && (surface || {}).object3D ? metro.group?.localToWorld?.(new window.AFRAME.THREE.Vector3(one.x, one.y, 0)) || surface : surface;
    };
    if (await vr.at(stop, before)) { await press(before, stop); await both('the step of the station', flow, (index) => index !== null, 'stepIndex'); }
    await press('City');
    await both('the city', flow, 'city', 'sceneView');
  });
}

const CHATS = ['shared-demo', 'second-chat'].map((id, index) => ({ id, kind: 'claude-code', label: `Claude Code · ${index ? 'other' : 'codexr-demo-lab'}`, root: demo }));
const kit = {
  step, press, pressPerson, both, becomes, read, table, pointAt, shots, logs, device, chats: CHATS,
  get me() { return me; }, get guest() { return guest; }, get vr() { return vr; }, scene: null, mailbox: null,
};
const { dom, screens, ...more } = rest(kit);
// The panel of the screens is folded away while Agent Flow is on the table, so they come before.
const SECTIONS = { room, screens, people, city, graph, evolution, 'agent-flow': agentFlow, ...more, dom };
const PAGE = '<!DOCTYPE html>\n<html><head><title>Demo</title></head><body>\n<header><h1>Library</h1><nav><a href="#a">Books</a><a href="#b">Loans</a></nav></header>\n<main><section id="a"><h2>Books</h2><ul><li>One</li><li>Two</li></ul></section><section id="b"><p>None</p></section></main>\n</body></html>\n';

/** Eight more commits, one of them unusual: a big file among small changes. */
function busierHistory() {
  // A minute apart: commits of the same second come in any order.
  const start = Date.now();
  const git = (nth, ...args) => execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', ...args], {
    cwd: demo, stdio: 'ignore', env: { ...process.env, GIT_COMMITTER_DATE: new Date(start + nth * 60000).toISOString() },
  });
  for (let nth = 1; nth <= 8; nth += 1) {
    const body = Array.from({ length: nth === 5 ? 240 : 2 }, (_, line) => `    if value > ${line}:\n        value -= 1\n`).join('');
    fs.appendFileSync(path.join(demo, 'history.py'), `def step_${nth}(value):\n${body}    return value\n\n\n`);
    git(nth, 'add', 'history.py');
    git(nth, 'commit', '-m', `History, step ${nth}`);
  }
}

/** Opens one kind of scene with the headset on, a guest at a desktop in it, and does its sections. */
async function session(kind, sections) {
  const scene = await openers.extension({ target: kind === 'dom' ? path.join(demo, 'page.html') : demo, kind, folder: demo, work });
  const browsers = await Promise.all([launch(), launch()]);
  try {
    kit.scene = scene;
    const context = await browsers[0].newContext({ ignoreHTTPSErrors: true, viewport: { width: 760, height: 400 } });
    await routeLibs(context);
    await wearHeadset(context, { device });
    me = await context.newPage();
    watch(me, device, logs);
    await me.goto(LOCAL + '/', { waitUntil: 'load' });
    guest = await lanGuest(browsers[1], logs, 'lan', scene.lan);
    await guest.setViewportSize({ width: 320, height: 200 });
    for (const page of [me, guest]) {
      await page.waitForFunction((what) => document.querySelector('a-scene')?.hasLoaded && document.querySelector(what) && window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().participants.length === 2, kind === 'dom' ? '#htmlDOM a-box' : '.codexr-mapping-ui-tab', { timeout: 60000 });
    }
    await me.waitForTimeout(2000);
    vr = headset(me);
    await vr.enter();
    for (const name of sections) {
      const since = performance.now();
      await SECTIONS[name]();
      console.log(`== ${name}: ${Math.round((performance.now() - since) / 1000)} s`);
    }
    await vr.exit();
  } finally {
    await Promise.all(browsers.map((browser) => browser.close()));
    await scene.stop();
  }
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { mailbox, close } = await openChat({ work, demo, home: path.join(work, 'home'), chat: CHATS[0] });
  kit.mailbox = mailbox;
  const beat = setInterval(() => { void mailbox.announce(CHATS[1]); }, 10000);
  await mailbox.announce(CHATS[1]);
  fs.writeFileSync(path.join(demo, 'page.html'), PAGE);
  busierHistory();
  const chosen = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(SECTIONS);
  try {
    for (const [kind, sections] of [['directory-deep', chosen.filter((name) => name !== 'dom')], ['dom', chosen.filter((name) => name === 'dom')]]) {
      if (sections.length) { await session(kind, sections); }
    }
  } catch (error) { failures.push(error.stack); }
  close();
  clearInterval(beat);
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  const errors = [...new Set(logs.filter((entry) => /PAGEERROR/.test(entry)))];
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failures.length ? 'FAILED\n' + failures.join('\n') : 'THE ROOM WORKS WITH A HEADSET', '\nlogs and pictures:', work);
  process.exit(failures.length || errors.length ? 1 : 0);
})();
