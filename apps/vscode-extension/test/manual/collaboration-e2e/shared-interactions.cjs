'use strict';
/* global window, document, CSS -- evaluated in the browser pages through Playwright */
// #1177: what one person does on purpose is seen by everyone, in every
// analysis. The host on this machine, a guest on the LAN and one through the
// stand-in tunnel; each step is done by one of them and read on all three.
// From apps/vscode-extension, after `npm run compile-tests`:
//   node test/manual/collaboration-e2e/shared-interactions.cjs [agent-flow] [city] [graph] [evolution]
// Starts and stops its own server and tunnel. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, host, lanGuest, tunnelGuest } = require('./lib.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-shared-'));
const demo = path.join(work, 'demo-lab');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const SECRET = 'secret-words-of-the-chat';
const wanted = process.argv.slice(2);
const runs = (section) => !wanted.length || wanted.includes(section);
const children = [];

/** A finished Claude Code chat about the demo: four turns that read and edit its files. */
function writeChat() {
  const files = ['backend/utils/validation.py', 'backend/services/reports.py', 'backend/models/book.py'];
  const dir = path.join(work, 'claude', 'projects', demo.replace(/[^A-Za-z0-9]/g, '-'));
  let at = Date.now() - 3600e3; let id = 0;
  const lines = [];
  const line = (record) => { at += 1500; lines.push(JSON.stringify({ sessionId: 'shared-demo', cwd: demo, uuid: 'u' + lines.length, timestamp: new Date(at).toISOString(), ...record })); };
  const tool = (name, input, result) => {
    id += 1;
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't' + id, name, input }] } });
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + id, content: result }] } });
  };
  for (let turn = 1; turn <= 4; turn += 1) {
    line({ type: 'user', message: { role: 'user', content: SECRET + ' ' + turn } });
    for (const file of files) { tool('Read', { file_path: path.join(demo, file) }, '...'); }
    tool('Edit', { file_path: path.join(demo, files[turn % 3]), old_string: 'a', new_string: 'a\nb' }, 'done');
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: SECRET + ' done' }], stop_reason: 'end_turn' } });
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'shared-demo.jsonl'), lines.join('\n') + '\n');
}

function start(script, args, ready, env) {
  const child = spawn(process.execPath, [path.join(__dirname, script), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const log = fs.createWriteStream(path.join(work, script + '.log'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(script + ' did not start, see ' + work)), 90000);
    const read = (chunk) => { log.write(chunk); if (String(chunk).includes(ready)) { clearTimeout(timer); resolve(); } };
    child.stdout.on('data', read); child.stderr.on('data', read);
  });
}

let people = {};
let browsers = [];
const logs = [];
const each = (work) => Promise.all(Object.entries(people).map(([name, page]) => work(page, name)));
async function everyone(what, read, expected, only = Object.keys(people)) {
  const check = typeof expected === 'function' ? expected : (value) => JSON.stringify(value) === JSON.stringify(expected);
  const since = Date.now();
  await Promise.all(only.map(async (name) => {
    let value;
    for (;;) {
      value = await people[name].evaluate(read);
      if (check(value)) { return; }
      if (Date.now() - since > 40000) { assert.fail(`${what}: ${name} shows ${JSON.stringify(value)}`); }
      await people[name].waitForTimeout(150);
    }
  }));
  console.log(`ok  ${what} (${Date.now() - since} ms)`);
}
/** Long enough for a message to reach everyone: for what must NOT arrive. */
const quiet = () => people.host.waitForTimeout(2500);
async function shoot(name) { await each((page, who) => page.screenshot({ path: path.join(shots, `${name}-${who}.png`) })); }

/** Clicks a button of the scene by its text, as the pointer does. */
const press = (page, label) => page.evaluate((text) => {
  const lit = (el) => { for (let at = el.object3D; at; at = at.parent) { if (!at.visible) { return false; } } return true; };
  const label = [...document.querySelectorAll('a-entity, a-text, a-troika-text')].find((el) => {
    const value = el.getAttribute('value') || el.getAttribute('text')?.value || el.getAttribute('codexr-text')?.value || el.getAttribute('troika-text')?.value;
    return value === text && el.object3D && lit(el);
  });
  let at = label;
  while (at && !/raycaster|interactive|clickable/.test(at.className + (at.hasAttribute?.('data-codexr-interactive') ? 'interactive' : ''))) {
    const near = [...(at.parentElement?.children || [])].find((el) => el !== at && /raycaster/.test(el.className));
    if (near) { at = near; break; }
    at = at.parentElement;
  }
  if (!at?.emit) { throw new Error('no button "' + text + '"'); }
  at.emit('click', {}, true);
}, label);
const mode = () => { const s = window.CodeXRAnalysisModeRuntime.getState(); return s.transitioning ? 'changing' : s.mode; };

/** Each person at their own side of the table, so nobody's avatar covers the picture. */
const spread = () => each((page, name) => page.evaluate((x) => { const { position } = document.getElementById('rig').object3D; position.x = x; }, { host: 0, lan: -3.2, tunnel: 3.2 }[name] ?? 0));

// ---- Agent Flow -------------------------------------------------------------
const flow = () => { const s = window.CodeXRAgentFlowRuntime.getState(); return [s.stepIndex, s.playing]; };
const pin = () => window.CodeXRAgentFlowRuntime.getState().pin ?? null;
const clickBuilding = (page, file) => page.evaluate((path) => {
  const dataset = window.CodeXRAgentFlowRuntime.__testing.state.dataset;
  const index = dataset.files.findIndex((entry) => entry.path.endsWith(path));
  let mesh = document.querySelector('a-scene').object3D.getObjectByName('agentFlowBuildings');
  while (mesh && !mesh.el) { mesh = mesh.parent; }
  const { el } = mesh;
  el.emit('click', { intersection: { object: { name: 'agentFlowBuildings', userData: {} }, instanceId: index } }, false);
}, file);

const hovered = () => document.querySelector('[data-codexr-role="agent-flow legend hover"]')?.object3D?.visible === true;
/** Where a building's roof is on this page's screen. */
const onScreen = (page, file) => page.evaluate((path) => {
  const index = window.CodeXRAgentFlowRuntime.__testing.state.dataset.files.findIndex((entry) => entry.path.endsWith(path));
  const scene = document.querySelector('a-scene');
  const mesh = scene.object3D.getObjectByName('agentFlowBuildings');
  const matrix = new window.THREE.Matrix4(); mesh.getMatrixAt(index, matrix); mesh.updateWorldMatrix(true, false);
  const at = new window.THREE.Vector3(0, 0.45, 0).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld).project(scene.camera);
  return { x: (at.x + 1) / 2 * window.innerWidth, y: (1 - at.y) / 2 * window.innerHeight };
}, file);

async function agentFlow() {
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('agent-flow'));
  await people.host.waitForFunction(() => { window.CodeXRAgentFlowRuntime.requestSources(); return window.CodeXRAgentFlowRuntime.__testing.state.sources.length > 0; }, null, { timeout: 60000, polling: 1000 });
  await people.host.evaluate(() => window.CodeXRAgentFlowRuntime.openSource(window.CodeXRAgentFlowRuntime.__testing.state.sources[0].id));
  await everyone('Agent Flow is on every table', () => { const s = window.CodeXRAgentFlowRuntime.getState(); return s.active && s.steps > 0 && s.buildings > 0; }, true);

  await people.lan.evaluate(() => window.CodeXRAgentFlowRuntime.seek(15));
  await everyone('a guest moves the timeline, everyone goes there', flow, [15, false]);
  await press(people.host, 'Prev turn');
  const [turn] = await people.host.evaluate(flow);
  assert.notEqual(turn, 15);
  await everyone('Prev turn on the host\'s controller', flow, [turn, false]);
  await press(people.tunnel, 'Next');
  await everyone('Next on the tunnel guest\'s controller', flow, [turn + 1, false]);

  await clickBuilding(people.host, 'reports.py');
  await everyone('the legend the host clicks stays open for everyone', pin, (value) => /reports\.py$/.test(value?.path || ''));
  await shoot('agent-flow-legend');
  await clickBuilding(people.lan, 'reports.py');
  await everyone('a guest closes it, for everyone', pin, null);

  const spot = await onScreen(people.host, 'validation.py');
  await people.host.mouse.move(spot.x - 4, spot.y);
  await people.host.mouse.move(spot.x, spot.y);
  await everyone('the host\'s pointer rests on a building: they see its legend', hovered, true, ['host']);
  await quiet();
  await everyone('nobody else does', hovered, false, ['lan', 'tunnel']);
  await shoot('agent-flow-hover');
  await people.host.mouse.click(spot.x, spot.y);
  await everyone('clicked with the mouse, it opens for everyone', pin, (value) => !!value?.path);
  const clicked = await people.host.evaluate(pin);
  people.late = await lanGuest(browsers[3], logs, 'late');
  await everyone('somebody who joins now sees the same legend', pin, clicked);
  await everyone('and the same step', flow, [turn + 1, false]);
  await people.late.context().close(); delete people.late;
  await people.host.mouse.click(spot.x, spot.y);
  await everyone('and closes for everyone', pin, null);

  await people.host.evaluate(() => window.CodeXRAgentFlowRuntime.showTurnSummary(1));
  await everyone('a turn card opened by hand', () => window.CodeXRAgentFlowRuntime.getState().turnSummary?.turn ?? -1, 1);
  await people.tunnel.evaluate(() => window.CodeXRAgentFlowRuntime.hideTurnSummary());
  await everyone('closed by the tunnel guest', () => window.CodeXRAgentFlowRuntime.getState().turnSummary?.turn ?? -1, -1);
  const [toggle, was] = await people.host.evaluate(() => Object.entries(window.CodeXRAgentFlowRuntime.getState().toggles)[0]);
  await people.lan.evaluate(([key, on]) => window.CodeXRAgentFlowRuntime.setToggle(key, on), [toggle, !was]);
  await everyone(`the "${toggle}" switch`, `window.CodeXRAgentFlowRuntime.getState().toggles[${JSON.stringify(toggle)}]`, !was);

  await people.host.evaluate(() => { const r = window.CodeXRAgentFlowRuntime; r.seek(0); r.setSpeed(0.5); r.setRealTime(false); r.play(); });
  await everyone('the host plays, everyone plays', flow, ([index, playing]) => playing && index > 0);
  await people.host.waitForTimeout(4000);
  const at = await each((page) => page.evaluate(flow));
  assert.ok(Math.max(...at.map((v) => v[0])) - Math.min(...at.map((v) => v[0])) <= 3, 'they play together: ' + JSON.stringify(at));
  await press(people.lan, 'Pause');
  const [stopped] = await people.lan.evaluate(flow);
  await everyone('a guest pauses it where they are', flow, [stopped, false]);
}

// ---- Classic city -----------------------------------------------------------
const cards = () => window.CodeXRDrillDownRuntime.getState().cards.map((card) => card.path.split('/').pop()).sort();
const clickBox = (page, id) => page.evaluate((name) => {
  const box = [...document.getElementById('chart').querySelectorAll('*')].find((el) => el.babiaRawData && String(el.babiaRawData.fileName || el.babiaRawData.name) === name && !el.babiaRawData.children);
  box.emit('click', {}, true);
}, id);

async function city() {
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('single'));
  await everyone('the classic city is on every table', mode, 'single');
  await each((page) => page.waitForFunction(() => [...(document.getElementById('chart')?.querySelectorAll('*') || [])].some((el) => el.babiaRawData && el.babiaRawData.fileName === 'reports.py'), null, { timeout: 60000 }));
  await clickBox(people.host, 'reports.py');
  await everyone('a card the host opens', cards, ['reports.py']);
  await clickBox(people.tunnel, 'validation.py');
  await everyone('and one of the tunnel guest', cards, ['reports.py', 'validation.py']);
  await shoot('city-cards');
  const paths = await people.tunnel.evaluate(() => window.CodeXRDrillDownRuntime.getState().cards.map((card) => card.path));
  assert.ok(paths.every((value) => !value.includes('codexr-shared')), 'the guest sees no folder above the project: ' + paths);
  await clickBox(people.lan, 'reports.py');
  await everyone('closed by the LAN guest', cards, ['validation.py']);
}

// ---- Dependency graph -------------------------------------------------------
const pinned = () => [...document.querySelectorAll('*')].map((el) => el.components?.['codexr-dependency-graph']?.pinnedSelections).find(Boolean)?.map((s) => s.id).sort();
async function dependencies() {
  await people.host.evaluate(() => window.CodeXRDependencyGraphRuntime.start());
  await everyone('the graph is on every table', () => window.CodeXRDependencyGraphRuntime.getState().active === true && document.querySelectorAll('[data-node-id]').length > 2, true);
  await quiet();
  const nodes = await people.host.evaluate(() => [...document.querySelectorAll('[data-node-id]')].map((el) => el.getAttribute('data-node-id')).slice(0, 2));
  const clickNode = (page, id) => page.evaluate((node) => document.querySelector(`[data-node-id="${CSS.escape(node)}"]`).emit('click', {}, false), id);
  await clickNode(people.host, nodes[0]);
  await everyone('a node the host clicks', pinned, [nodes[0]]);
  await clickNode(people.tunnel, nodes[1]);
  await everyone('and one of the tunnel guest', pinned, nodes.slice().sort());
  await shoot('graph-cards');
  await clickNode(people.lan, nodes[0]);
  await everyone('closed by the LAN guest', pinned, [nodes[1]]);
  await people.lan.evaluate(() => window.CodeXRDependencyGraphRuntime.setSmellsEnabled(!window.CodeXRDependencyGraphRuntime.getSmellsState().enabled));
  const smells = await people.lan.evaluate(() => window.CodeXRDependencyGraphRuntime.getSmellsState().enabled);
  await everyone('the architecture smells switch', () => window.CodeXRDependencyGraphRuntime.getSmellsState().enabled, smells);
}

// ---- Project evolution ------------------------------------------------------
const movie = () => { const s = window.CodeXRProjectEvolutionRuntime.getState(); return [s.frameIndex, s.playing]; };
async function evolution() {
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('project-evolution'));
  // The commits arrive after the mode opens; until then there is nothing to start.
  await people.host.waitForFunction(() => { try { window.CodeXRProjectEvolutionRuntime.start(); return true; } catch { return false; } }, null, { timeout: 40000, polling: 500 });
  await everyone('the movie is on every table', () => { const s = window.CodeXRProjectEvolutionRuntime.getState(); return s.result?.frames?.length > 2 && s.appliedFrameIndex >= 0 && !s.applyingMapping; }, true);
  await quiet();
  await people.host.evaluate(() => window.CodeXRProjectEvolutionRuntime.pause());
  await people.lan.evaluate(() => window.CodeXRProjectEvolutionRuntime.seek(0));
  await everyone('a guest goes to the first frame', movie, [0, false]);
  await people.host.evaluate(() => window.CodeXRProjectEvolutionRuntime.togglePlay());
  await everyone('the host plays, it shows as playing for everyone', movie, ([, playing]) => playing);
  await everyone('and the frames go on for everyone', movie, ([index]) => index >= 1);
  await shoot('evolution-playing');
  await people.tunnel.evaluate(() => window.CodeXRProjectEvolutionRuntime.togglePlay());
  await everyone('the tunnel guest pauses it', movie, ([, playing]) => !playing);
  await quiet();
  const frames = await each((page) => page.evaluate(() => window.CodeXRProjectEvolutionRuntime.getState().frameIndex));
  assert.equal(new Set(frames).size, 1, 'on the same frame: ' + frames);
  await people.tunnel.evaluate(() => window.CodeXRProjectEvolutionRuntime.previousFrame());
  await everyone('and steps back', movie, [Math.max(0, frames[0] - 1), false]);
  await quiet();
  const legends = () => [...(document.getElementById('codexrProjectEvolutionChart')?.components['babia-boats']?.boxes?.values() || [])].filter((box) => box.alreadyActive).map((box) => box.id.split('/demo-lab').pop());
  const box = await people.host.evaluate(() => {
    const boxes = [...document.getElementById('codexrProjectEvolutionChart').components['babia-boats'].boxes.values()];
    const el = boxes.find((candidate) => /reports\.py$/.test(candidate.id)) || boxes.at(-1);
    el.emit('click', {}, true);
    return el.id.split('/demo-lab').pop();
  });
  await everyone('a building\'s legend the host clicks', legends, [box]);
  await shoot('evolution-legend');
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  writeChat();
  await Promise.all([
    start('launch-server.cjs', [demo], 'CONTROL', { CLAUDE_CONFIG_DIR: path.join(work, 'claude') }),
    start('tunnel-proxy.cjs', [], 'TUNNEL', { LATENCY_MS: '80' }),
  ]);
  let failed = null;
  try {
    browsers = await Promise.all([launch(), launch(), launch(), launch()]);
    people.host = await host(browsers[0], logs);
    people.lan = await lanGuest(browsers[1], logs);
    people.tunnel = await tunnelGuest(browsers[2], logs, 'tunnel');
    await each((page) => page.waitForFunction(() => window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().peerId, null, { timeout: 60000 }));
    await spread();
    for (const [name, section] of [['agent-flow', agentFlow], ['city', city], ['graph', dependencies], ['evolution', evolution]]) {
      if (runs(name)) { console.log('-- ' + name); await section(); }
    }
  } catch (error) { failed = error; await shoot('failure').catch(() => {}); }
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  // A-Frame's own: an animation about to begin on a chart that has just left the table.
  const errors = logs.filter((entry) => /PAGEERROR|Shared interaction/.test(entry) && !/at beginAnimation \(.*aframe/.test(entry));
  await Promise.all(browsers.map((browser) => browser.close()));
  children.forEach((child) => child.kill());
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : 'ALL SHARED', '\nlogs and screenshots:', work);
  process.exit(failed || errors.length ? 1 : 0);
})();
