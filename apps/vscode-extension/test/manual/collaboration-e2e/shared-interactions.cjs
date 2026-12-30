'use strict';
/* global window, document, CSS -- evaluated in the browser pages through Playwright */
// #1177: what one person does on purpose is seen by everyone, in every
// analysis. The host on this machine, a guest on the LAN and one through the
// stand-in tunnel; each step is done by one of them and read on all three.
// From apps/vscode-extension, after `npm run compile-tests`:
//   node test/manual/collaboration-e2e/shared-interactions.cjs [--in extension|claude|codex|gemini|ide] [section...]
// Sections: agent-flow city charts room drill-down graph evolution history file dom, and crowd (everybody at once, in every kind of scene).
// Starts and stops the place it opens the scene from (openers.cjs) and the
// tunnel. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, host, lanGuest, tunnelGuest } = require('./lib.cjs');
const { openers, stopEverything } = require('./openers.cjs');
const { crowd, failures, SEED } = require('./crowd.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-shared-'));
const demo = path.join(work, 'demo-lab');
const NOTE = 'words-for-the-agent-only';
// The folder above the project and what a note says: no guest from another device may read them.
const PRIVATE = [path.basename(work), NOTE];
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const SECRET = 'secret-words-of-the-chat';
const wanted = process.argv.slice(2);
const place = wanted[0] === '--in' ? wanted.splice(0, 2)[1] : 'extension';
const runs = (section) => !wanted.length || wanted.includes(section);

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

let people = {};
let browsers = [];
let scene = null;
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

/** Somebody who opens the scene when things already happened in it. */
const joinLate = () => (scene.lan ? lanGuest(browsers[3], logs, 'late', scene.lan, PRIVATE) : host(browsers[3], logs, 'late', scene.url));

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

/** The host holds a function of `file` with a controller whose ray points at `over`; `drop` lets it go. */
const carry = (page, file, over) => page.evaluate(([from, to]) => {
  const { files } = window.CodeXRAgentFlowRuntime.__testing.state.dataset;
  const find = (name) => files.findIndex((entry) => entry.path.endsWith(name));
  let mesh = document.querySelector('a-scene').object3D.getObjectByName('agentFlowBuildings');
  const object = mesh;
  while (mesh && !mesh.el) { mesh = mesh.parent; }
  const roof = (index) => { const matrix = new window.THREE.Matrix4(); object.getMatrixAt(index, matrix); return new window.THREE.Vector3(0, 0.45, 0).applyMatrix4(matrix).applyMatrix4(object.matrixWorld); };
  const hit = (index, floor) => ({ object: { name: 'agentFlowBuildings', userData: {} }, instanceId: index, point: roof(index), floor });
  if (!window.__hand) {
    window.__hand = { aim: hit(find(from)), components: {} };
    window.__hand.components.raycaster = { data: { enabled: true }, getIntersection: () => window.__hand.aim };
  }
  const gesture = window.CodeXRAgentFlowRuntime.__testing.refactorGesture();
  if (gesture.state === 'idle') { gesture.press({ pointer: { kind: 'controller', el: window.__hand }, pick: { file: find(from), floor: 0 }, immediate: true }, Date.now()); }
  window.__hand.aim = hit(find(to));
}, [file, over]);
const held = () => { const s = window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot(); const mine = s.carrying; const { files } = window.CodeXRAgentFlowRuntime.__testing.state.dataset; const short = (path) => path?.split('/').pop() || null; return s.ghost ? (mine ? [short(files[mine.file].path), short(files[mine.target]?.path)] : [short(s.seen?.file), short(s.seen?.over)]) : null; };

async function openAgentFlow() {
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('agent-flow'));
  await people.host.waitForFunction(() => { window.CodeXRAgentFlowRuntime.requestSources(); return window.CodeXRAgentFlowRuntime.__testing.state.sources.length > 0; }, null, { timeout: 60000, polling: 1000 });
  await people.host.evaluate(() => window.CodeXRAgentFlowRuntime.openSource(window.CodeXRAgentFlowRuntime.__testing.state.sources[0].id));
  await everyone('Agent Flow is on every table', () => { const s = window.CodeXRAgentFlowRuntime.getState(); return s.active && s.steps > 0 && s.buildings > 0; }, true);
}
/** The panel "City data" (#1573): opened for one, what is chosen in it is for all, and it covers no table. */
async function cityVariables() {
  const drawn = () => { const s = window.CodeXRAgentFlowRuntime.getState(); return !s.moving && [s.city.area, s.city.height, s.city.color]; };
  const open = () => window.CodeXRAgentFlowRuntime.getState().city.open;
  await press(people.host, 'City data');
  await everyone('the host opens the panel of the city', open, true, ['host']);
  await press(people.host, 'Complexity');
  await everyone('the colours are the complexity for everybody', drawn, ['lines', 'lines', 'complexity']);
  await press(people.host, 'Area');
  await press(people.host, 'All the same');
  await everyone('and every building has the same area', drawn, ['same', 'lines', 'complexity']);
  await everyone('nobody else has the panel open', open, false, Object.keys(people).filter((name) => name !== 'host'));
  // At the left of the table the panel is on the other side of the controller.
  await press(people.lan, 'City data');
  await quiet();
  for (const name of ['host', 'lan']) {
    const over = await people[name].evaluate(() => {
      const table = document.querySelector('[codexr-analysis-table]').components['codexr-analysis-table'].data;
      const panel = new window.THREE.Box3().setFromObject(document.querySelector('[data-codexr-role="agent-flow city data"]').object3D);
      return { from: panel.min.x - table.anchorX, to: panel.max.x - table.anchorX, half: table.width / 2 };
    });
    assert.ok(over.from > over.half || over.to < -over.half, `the panel is beside the table for ${name}: ${JSON.stringify(over)}`);
  }
  await shoot('agent-flow-city-data');
  await press(people.host, 'Reset');
  await everyone('the city is the one of before', drawn, ['lines', 'lines', 'activity']);
  await press(people.host, 'City data');
  await press(people.lan, 'City data');
  await everyone('and the panels are put away', open, false);
}
async function agentFlow() {
  await openAgentFlow();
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
  people.late = await joinLate();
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

  await cityVariables();

  await carry(people.host, 'reports.py', 'validation.py');
  await everyone('a function in the host\'s hands, over another building', held, ['reports.py', 'validation.py']);
  await shoot('agent-flow-carried');
  await carry(people.host, 'reports.py', 'book.py');
  await everyone('they see it go to the next one', held, ['reports.py', 'book.py']);
  await people.host.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.refactorGesture().release(null));
  await everyone('and let go', held, null);
  const card = () => !!window.CodeXRAgentFlowRuntime.__testing.refactorSnapshot().card;
  await everyone('the card to send it is the host\'s', card, true, ['host']);
  await everyone('and nobody else\'s', card, false, ['tunnel']);
  await people.host.keyboard.press('Escape');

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
  // Only a guest of the tunnel is kept from them; Codex and Gemini open the scene on this computer alone.
  assert.ok(!scene.invite || paths.every((value) => !value.includes('codexr-shared')), 'the guest sees no folder above the project: ' + paths);
  await clickBox(people.lan, 'reports.py');
  await everyone('closed by the LAN guest', cards, ['validation.py']);
  if (place === 'ide') { return; } // Its notes go to the chat open in its window (sceneNotes.test).
  const marks = () => document.querySelectorAll('[data-codexr-role="scene-note marker"]').length;
  await people.host.evaluate((text) => window.CodeXRCollaborationRuntime.getClient().sendMessage('scene-note', { kind: 'file', path: 'backend/services/reports.py', metrics: [], text }), NOTE);
  await everyone('the building the host leaves a note on is marked', marks, 1);
  people.late = await joinLate();
  await everyone('also for somebody who joins now', marks, 1);
  await people.late.context().close(); delete people.late;
  await shoot('city-note');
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
  await clickInside(people.host, 'codexrProjectEvolutionChart', 'routes.py');
  await everyone('a building\'s card the host clicks', labels, ['routes.py']);
  await shoot('evolution-card');
  await evolutionOfAFile();
}

/** What the movie or the comparison shows on this page: its target, and how many buildings each chart has. */
const jumped = () => {
  const evolution = window.CodeXRAnalysisModeRuntime.getState().mode === 'project-evolution';
  const movie = window.CodeXRProjectEvolutionRuntime.getState();
  if (evolution && (movie.applyingMapping || movie.appliedFrameIndex !== movie.frameIndex)) { return null; }
  const { result } = evolution ? movie : window.CodeXRHistoricalComparisonRuntime.getState();
  const ids = evolution ? ['codexrProjectEvolutionChart'] : ['codexrComparisonChartLeft', 'codexrComparisonChartRight'];
  return [result?.drill?.relativePath || '', ...ids.map((id) => [...(document.getElementById(id)?.components['codexr-code-city']?.boxes?.values() || [])].filter((el) => el.babiaRawData && !el.babiaRawData.children).length)];
};
const onlyIn = (path) => (value) => value?.[0] === path && value.slice(1).every((count) => count > 0);

/** The movie and the comparison are opened on their folders and files, as the normal analysis is. */
async function evolutionOfAFile() {
  await people.host.evaluate(() => window.CodeXRProjectEvolutionRuntime.seek(2));
  await everyone('the host goes to a frame that has the file', movie, [2, false]);
  await quiet();
  await people.lan.evaluate(() => window.CodeXRDrillDownRuntime.goto('backend/services', 'directory'));
  await everyone('a guest opens a folder of the movie', jumped, onlyIn('backend/services'));
  await shoot('evolution-folder');
  await people.host.evaluate(() => window.CodeXRDrillDownRuntime.goto('backend/services/reports.py', 'file'));
  await everyone('the host opens a file of the movie', jumped, onlyIn('backend/services/reports.py'));
  await everyone('on the same frame', movie, [2, false]);
  await quiet();
  await clickInside(people.tunnel, 'codexrProjectEvolutionChart', 'report_section_4');
  await everyone('the card of a function the tunnel guest opens', labels, ['report_section_4']);
  await shoot('evolution-file');
  await people.tunnel.evaluate(() => window.CodeXRProjectEvolutionRuntime.seek(0));
  await everyone('the version without the file is an empty table', jumped, ['backend/services/reports.py', 0]);
  await everyone('and the card closes with its building', labels, []);
  await shoot('evolution-file-missing');
  await people.lan.evaluate(() => window.CodeXRProjectEvolutionRuntime.seek(2));
  await everyone('until the function is back', labels, ['report_section_4']);
  await people.tunnel.evaluate(() => window.CodeXRProjectEvolutionRuntime.seek(0));
  await everyone('and gone again', labels, []);
  await people.host.evaluate(() => window.CodeXRProjectEvolutionRuntime.togglePlay());
  await everyone('the movie of the file plays for everyone', movie, ([index, playing]) => playing && index >= 1);
  await people.lan.evaluate(() => window.CodeXRDrillDownRuntime.home());
  await everyone('home in the middle of it', jumped, onlyIn(''));
  await everyone('and the whole movie goes on', movie, ([, playing]) => playing);
  await people.host.evaluate(() => window.CodeXRProjectEvolutionRuntime.pause());
}
const clickInside = (page, chart, name) => page.evaluate(([id, label]) => {
  const box = [...document.getElementById(id).components['codexr-code-city'].boxes.values()].find((el) => String(el.babiaRawData?.functionName ?? el.babiaRawData?.fileName ?? el.babiaRawData?.name).split('/').pop() === label);
  if (!box) { throw new Error('no building ' + label); }
  box.emit('click', {}, true);
}, [chart, name]);

// ---- Classic city: its nine charts -----------------------------------------
const chart = () => { const ui = window.CodeXRMappingUiRuntime.getState(); const el = document.getElementById('chart'); return [ui.chartId, [...el.getAttributeNames()].find((name) => /^(codexr-code-city|babia-(bars|barsmap|cyls|cylsmap|doughnut|pie|bubbles|boats))$/.test(name))]; };
const pickChart = (page, id) => page.evaluate((chartId) => { window.CodeXRMappingUiRuntime.openMappingTab('chart'); document.querySelector(`[data-codexr-chart-id="${chartId}"]`).emit('click', {}, false); }, id);
const CHARTS = { bars: 'babia-bars', barsmap: 'babia-barsmap', cyls: 'babia-cyls', cylsmap: 'babia-cylsmap', donut: 'babia-doughnut', pie: 'babia-pie', bubbles: 'babia-bubbles', boats: 'babia-boats', city: 'codexr-code-city' };
async function charts() {
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('single'));
  await everyone('the classic city is on every table', mode, 'single');
  const who = Object.keys(people);
  for (const [index, [id, component]] of Object.entries(CHARTS).entries()) {
    const by = who[index % who.length];
    await pickChart(people[by], id);
    await everyone(`${by} picks the chart "${id}"`, chart, [id, component]);
    await everyone('and it is drawn', () => { const el = document.getElementById('chart'); const box = new window.THREE.Box3().setFromObject(el.object3D); return !box.isEmpty(); }, true);
    // Only a city has cards; on the others a click changes nothing for anybody.
    const clickable = await people[by].evaluate(() => [...document.getElementById('chart').querySelectorAll('.babiaxraycasterclass')].slice(0, 3).map((el) => { el.emit('click', {}, true); return !!el.babiaRawData; }));
    if (!['boats', 'city'].includes(id)) { assert.ok(!clickable.includes(true), id + ' has buildings with a card'); }
    if (index % 3 === 0) { await shoot('chart-' + id); }
  }
  // Another field for one dimension, by clicking its button on the controller.
  const field = () => JSON.stringify(window.CodeXRMappingUiRuntime.getState().lastKnownGoodMapping);
  const before = await people.host.evaluate(field);
  await people.tunnel.evaluate(() => {
    window.CodeXRMappingUiRuntime.openMappingTab('area');
    const free = [...document.querySelectorAll('.codexr-mapping-ui-option')].filter((el) => el.getAttribute('color') === '#1e3a5f');
    free[0].emit('click', {}, false);
  });
  await everyone('the tunnel guest maps another field', field, (value) => value !== before);
  const after = await people.tunnel.evaluate(field);
  await everyone('the same one for everyone', field, after);
  // Two people at the same moment, one dimension each: both stay.
  const mapped = () => window.CodeXRMappingUiRuntime.getState().lastKnownGoodMapping;
  const pickField = (page, tab) => page.evaluate((id) => {
    window.CodeXRMappingUiRuntime.openMappingTab(id);
    [...document.querySelectorAll('.codexr-mapping-ui-option')].filter((el) => el.getAttribute('color') === '#1e3a5f')[0].emit('click', {}, false);
  }, tab);
  const start = await people.host.evaluate(mapped);
  await Promise.all([pickField(people.host, 'area'), pickField(people.lan, 'glow')]);
  const changed = (value) => Object.keys(start).filter((id) => value?.[id] !== start[id]).length;
  await everyone('two people map two dimensions at once, both stay', mapped, (value) => changed(value) === 2);
  const both = await people.host.evaluate(field);
  await everyone('and everyone has the same', field, both);
  // On cylinders, a field that is zero everywhere would leave no row to draw.
  await pickChart(people.host, 'cyls');
  await everyone('back to the cylinders', chart, ['cyls', 'babia-cyls']);
  const refused = await people.lan.evaluate(() => {
    const labels = () => [...document.querySelectorAll('a-text, [text]')].map((el) => String(el.getAttribute('value') || el.getAttribute('text')?.value || ''));
    const tabs = [...document.querySelectorAll('[data-codexr-mapping-tab]')].map((el) => el.getAttribute('data-codexr-mapping-tab')).filter((id) => id !== 'chart');
    const picks = tabs.flatMap((tab) => { window.CodeXRMappingUiRuntime.openMappingTab(tab); return [...document.querySelectorAll('.codexr-mapping-ui-option')].map((_, at) => [tab, at]); });
    for (const [tab, at] of picks) {
      window.CodeXRMappingUiRuntime.openMappingTab(tab);
      document.querySelectorAll('.codexr-mapping-ui-option')[at]?.emit('click', {}, false);
      if (labels().some((text) => text.includes('would be empty'))) { return true; }
    }
    return false;
  });
  assert.ok(refused, 'a field without a value above zero is refused, and the panel says why');
  await everyone('and the cylinders stand', () => { const el = document.getElementById('chart'); return !new window.THREE.Box3().setFromObject(el.object3D).isEmpty(); }, true);
  await quiet();
  await everyone('with the same fields', field, await people.host.evaluate(field));
  await pickChart(people.host, 'city');
  await everyone('and the city again', chart, ['city', 'codexr-code-city']);
}

// ---- The room itself: the guide, a screen that follows, a lost connection -------
const guide = () => { const { sectionIndex, view, pageIndex, mounted } = window.CodeXRGuideRuntime.getState(); return mounted && [sectionIndex, view, pageIndex]; };
const guideRoot = () => document.querySelector('[id^="codexrVirtualScreenRoot"][id$="guide"]') || [...document.querySelectorAll('[id^="codexrVirtualScreenRoot"]')].find((el) => /Code-XR Guide/.test([...el.querySelectorAll('a-text')].map((text) => text.getAttribute('value')).join()));
const guideFollows = () => window.CodeXRGuideRuntime.getScreen().getState().follow;
const guideAt = `(() => { const { x, y, z } = (${guideRoot})().object3D.position; return [x, y, z].map((value) => Math.round(value * 10) / 10); })()`;
const pressHeader = (page, button) => page.evaluate(`(${guideRoot})().querySelector('[id^="${button}"]').emit('click', {}, false)`);
/** The page loses its connection and cannot get it back until `reconnect`. */
const cut = (page) => page.evaluate(() => {
  const Live = window.WebSocket;
  window.reconnect = () => { window.WebSocket = Live; };
  const { send } = Live.prototype;
  Live.prototype.send = function (...data) { if (/codexr-room/.test(this.url)) { Live.prototype.send = send; this.close(); } return send.apply(this, data); };
  window.WebSocket = class { static OPEN = 1; constructor() { setTimeout(() => this.onclose?.({ code: 1006 }), 20); } close() {} };
  window.CodeXRCollaborationRuntime.getClient().sendMessage('interactive-ping', {});
});
async function room() {
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('single'));
  await everyone('the classic city is on every table', mode, 'single');
  await everyone('the guide is on its screen', guide, (value) => !!value);
  await press(people.lan, await people.lan.evaluate(() => window.CodeXRGuideRuntime.__testing.GUIDE_SECTIONS[2].tab));
  await everyone('a guest turns to another section of the guide', guide, (value) => value?.[0] === 2);
  people.late = await joinLate();
  await everyone('somebody who joins now reads the same', guide, (value) => value?.[0] === 2);
  await people.late.context().close(); delete people.late;

  const before = await people.lan.evaluate(guideAt);
  await pressHeader(people.host, 'codexrHeaderFollow');
  await everyone('the host makes the guide follow them', guideFollows, true);
  await people.host.evaluate(() => { document.getElementById('rig').object3D.position.x += 1.5; });
  await everyone('it goes with the host on every page', guideAt, (value) => Math.abs(value[0] - before[0]) > 0.5);
  await quiet();
  const [mine, ...theirs] = await each((page) => page.evaluate(guideAt));
  theirs.forEach((value) => assert.ok(value.every((n, axis) => Math.abs(n - mine[axis]) <= 0.2), 'the same place: ' + JSON.stringify([mine, value])));
  await shoot('room-follow');
  await pressHeader(people.tunnel, 'codexrHeaderFollow');
  await everyone('the tunnel guest stops it', guideFollows, false);

  // Into a folder and back: the city again, with no card of the sections before.
  await people.host.evaluate(() => window.CodeXRDrillDownRuntime.goto('backend/services', 'directory'));
  await everyone('the host enters a folder', drilled, (value) => /services$/.test(value?.[1] || ''));
  await people.host.evaluate(() => window.CodeXRDrillDownRuntime.home());
  await everyone('and comes back', mode, 'single');
  await everyone('to a city with no card open', cards, []);
  await each((page) => page.waitForFunction(() => [...(document.getElementById('chart')?.querySelectorAll('*') || [])].some((el) => el.babiaRawData?.fileName === 'reports.py'), null, { timeout: 60000 }));
  const online = () => window.CodeXRCollaborationRuntime.getClient().sendMessage('presence-update', {});
  await cut(people.lan);
  await everyone('a guest loses the connection', online, false, ['lan']);
  await clickBox(people.lan, 'reports.py');
  await quiet();
  await everyone('what they open is theirs for now', cards, [], ['host', 'tunnel']);
  await people.lan.evaluate(() => window.reconnect());
  await everyone('and everyone sees it when they come back', cards, ['reports.py']);
  await cut(people.lan);
  await everyone('they lose it again', online, false, ['lan']);
  await clickBox(people.lan, 'reports.py');
  await clickBox(people.host, 'validation.py');
  await quiet();
  await people.lan.evaluate(() => window.reconnect());
  await everyone('the card they closed meanwhile and the one the host opened both count', cards, ['validation.py']);
}

// ---- Inside a folder and a file (drill-down) ---------------------------------
const drilled = () => { const { active, entity, chartBuilt } = window.CodeXRDrillDownRuntime.getState(); return active && chartBuilt && entity.status === 'ready' ? [entity.target.kind, entity.target.relativePath] : null; };
const clickCard = (page, name) => page.evaluate((label) => {
  const root = document.querySelector('[id^="codexrDrillDownChart"]') || document.getElementById('chart');
  const box = [...root.querySelectorAll('*')].find((el) => el.babiaRawData && !el.babiaRawData.children && [el.babiaRawData.fileName, el.babiaRawData.functionName, el.babiaRawData.name].includes(label));
  if (!box) { throw new Error('no building ' + label); }
  box.emit('click', {}, true);
}, name);
const labels = () => window.CodeXRDrillDownRuntime.getState().cards.map((card) => card.label).sort();
async function drillDown() {
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('single'));
  await everyone('the classic city is on every table', mode, 'single');
  await people.host.evaluate(() => window.CodeXRDrillDownRuntime.goto('backend/services', 'directory'));
  await everyone('the host enters a folder', drilled, (value) => /services$/.test(value?.[1] || ''));
  await quiet();
  await clickCard(people.host, 'reports.py');
  await everyone('a card the host opens inside', labels, ['reports.py']);
  await shoot('drill-folder');
  await clickCard(people.lan, 'reports.py');
  await everyone('closed by the LAN guest', labels, []);
  await people.lan.evaluate(() => window.CodeXRDrillDownRuntime.goto('backend/services/reports.py', 'file'));
  await everyone('a guest enters a file', drilled, (value) => /reports\.py$/.test(value?.[1] || ''));
  await quiet();
  await clickCard(people.tunnel, 'report_section_4');
  await everyone('the card of a function the tunnel guest opens', labels, ['report_section_4']);
  await shoot('drill-file');
  people.late = await joinLate();
  await everyone('somebody who joins now sees the same file and card', labels, ['report_section_4']);
  await people.late.context().close(); delete people.late;
  await people.lan.evaluate(() => window.CodeXRDrillDownRuntime.back());
  await everyone('back to the folder, for everyone', drilled, (value) => /services$/.test(value?.[1] || ''));
  await everyone('with no card of the file', labels, []);
  await people.tunnel.evaluate(() => window.CodeXRDrillDownRuntime.home());
  await everyone('and home', mode, 'single');
}

// ---- Historical comparison ---------------------------------------------------
const compared = () => { const { result } = window.CodeXRHistoricalComparisonRuntime.getState(); const sides = ['Left', 'Right'].map((side) => document.getElementById('codexrComparisonChart' + side)); return result && sides.every((el) => el?.components['codexr-code-city']?.boxes?.size > 3) ? [result.left.source.id, result.right.source.id] : null; };
const clickSide = (page, side, name) => page.evaluate(([which, file]) => {
  const boxes = [...document.getElementById('codexrComparisonChart' + which).components['codexr-code-city'].boxes.values()];
  const box = boxes.find((el) => String(el.babiaRawData?.name ?? el.id).endsWith(file));
  if (!box) { throw new Error('no ' + file + ' among ' + boxes.map((el) => el.id).slice(0, 5)); }
  box.emit('click', {}, true);
}, [side, name]);
async function compare(by, left, right) {
  await by.waitForFunction(() => window.CodeXRHistoricalComparisonRuntime.__testing.state.references?.sources?.length > 2, null, { timeout: 60000 });
  const picked = await by.evaluate(([a, b]) => {
    const { state } = window.CodeXRHistoricalComparisonRuntime.__testing;
    const commits = state.references.sources.filter((source) => source.kind === 'gitRef');
    state.selected = { left: commits[a].id, right: commits[b].id };
    return state.selected;
  }, [left, right]);
  // After another comparison the controller shows its charts, not the picker.
  await by.evaluate(() => window.CodeXRMappingUiRuntime.showPanelView('historical-selection'));
  await press(by, 'Compare');
  await everyone('a guest compares two commits, everyone sees both cities', compared, [picked.left, picked.right]);
  await quiet();
}
async function history() {
  await people.host.evaluate(() => window.CodeXRHistoricalComparisonRuntime.activate());
  await everyone('the comparison is on every table', mode, 'historical-compare');
  await compare(people.lan, 1, 0);
  await clickSide(people.host, 'Left', 'reports.py');
  await everyone('a card the host opens on the left', labels, ['reports.py']);
  await clickSide(people.tunnel, 'Right', 'validation.py');
  await everyone('and one of the tunnel guest on the right', labels, ['reports.py', 'validation.py']);
  await shoot('history-legends');
  people.late = await joinLate();
  await everyone('somebody who joins now sees both', labels, ['reports.py', 'validation.py']);
  await people.late.context().close(); delete people.late;
  await clickSide(people.lan, 'Left', 'reports.py');
  await everyone('closed by the LAN guest', labels, ['validation.py']);
  await people.tunnel.evaluate(() => window.CodeXRDrillDownRuntime.goto('backend/services', 'directory'));
  await everyone('the tunnel guest opens a folder of both sides', jumped, onlyIn('backend/services'));
  await people.host.evaluate(() => window.CodeXRDrillDownRuntime.goto('backend/services/reports.py', 'file'));
  await everyone('the host opens a file of both sides', jumped, onlyIn('backend/services/reports.py'));
  await quiet();
  await clickInside(people.lan, 'codexrComparisonChartRight', 'report_section_4');
  await everyone('the card of a function on the right', labels, ['report_section_4']);
  await shoot('history-file');
  people.late = await joinLate();
  await everyone('somebody who joins now sees the same file and card', jumped, onlyIn('backend/services/reports.py'));
  await people.late.context().close(); delete people.late;
  await pickChart(people.host, 'cylsmap');
  const cylinders = () => ['Left', 'Right'].map((side) => !!document.getElementById('codexrComparisonChart' + side)?.components['babia-cylsmap']);
  await everyone('another chart for the functions', cylinders, [true, true]);
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('single'));
  await everyone('the normal analysis is as it was', chart, ([id]) => id !== 'cylsmap');
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('historical-compare'));
  await everyone('and the comparison comes back on the file, with its chart', cylinders, [true, true]);
  await people.lan.evaluate(() => window.CodeXRDrillDownRuntime.home());
  await everyone('home, both whole cities', jumped, onlyIn(''));
}

// ---- One file ------------------------------------------------------------------
async function oneFile() {
  await each((page) => page.waitForFunction(() => [...(document.getElementById('chart')?.querySelectorAll('*') || [])].some((el) => el.babiaRawData?.functionName), null, { timeout: 60000 }));
  await clickCard(people.host, 'report_section_4');
  await everyone('the card of a function the host opens', labels, ['report_section_4']);
  await clickCard(people.tunnel, 'report_section_9');
  await everyone('and one of the tunnel guest', labels, ['report_section_4', 'report_section_9']);
  await shoot('file-cards');
  await clickCard(people.lan, 'report_section_4');
  await everyone('closed by the LAN guest', labels, ['report_section_9']);
  await pickChart(people.lan, 'cylsmap');
  await everyone('a guest picks another chart', chart, ['cylsmap', 'babia-cylsmap']);
}

// ---- The DOM of a page -----------------------------------------------------------
const domBoxes = () => [...document.getElementById('htmlDOM').children].filter((el) => el.tagName.toLowerCase() === 'a-box');
const DOM = `(${domBoxes})()`;
const openDom = `[${DOM}.length > 5, ${DOM}.flatMap((el, index) => (el.classList.contains('clicked') && el.permanentPlane ? [index] : []))]`;
const clickDom = (page, index) => page.evaluate(`${DOM}[${index}].emit('click', {}, true)`);
const turned = () => { const { x, y, z } = document.getElementById('htmlDOM').getAttribute('rotation'); return [x, y, z]; };
async function dom() {
  await everyone('the page is drawn for everyone', openDom, [true, []]);
  await people.host.evaluate(() => document.getElementById('rotateY').emit('click', {}, true));
  await everyone('the host turns it', turned, [0, 90, 0]);
  await clickDom(people.lan, 3);
  await everyone('the HTML a guest clicks open', openDom, [true, [3]]);
  await clickDom(people.tunnel, 5);
  await everyone('and the tunnel guest\'s', openDom, [true, [3, 5]]);
  await shoot('dom-open');
  await people.host.evaluate(() => document.getElementById('collapse').emit('click', {}, true));
  await everyone('collapsed by the host', () => document.getElementById('htmlDOM').getAttribute('babia-html')?.distanceLevels, 0.01);
  await quiet();
  await everyone('with the same HTML open', openDom, [true, [3, 5]]);
  people.late = await joinLate();
  await everyone('somebody who joins now sees the same', openDom, [true, [3, 5]]);
  await people.late.context().close(); delete people.late;
  await clickDom(people.host, 3);
  await everyone('closed by the host', openDom, [true, [5]]);
}

// ---- Everybody at once -----------------------------------------------------------
const any = (random, list) => list[Math.floor(random() * list.length)];
const FILES = ['reports.py', 'validation.py', 'book.py'];
/** Once they stopped, somebody who joins and somebody who lost the connection see the same table too. */
async function crowdIn(what, actions, read, options = {}) {
  if (process.env.CROWD_ONLY && !what.includes(process.env.CROWD_ONLY)) { return; }
  await crowd(what, people, actions, read, options);
  await cut(people.lan);
  await crowd(`${what}, one of them offline`, people, actions, () => 1, { rounds: 1, count: 4 });
  await people.lan.evaluate(() => window.reconnect());
  await options.before?.();
  await crowd(`${what}, back online`, people, {}, read, { rounds: 1, count: 0 });
  people.late = await joinLate();
  await crowd(`${what}, with somebody who joins`, people, {}, read, { rounds: 1, count: 0 });
  await people.late.context().close(); delete people.late;
}
const flowTable = () => { const s = window.CodeXRAgentFlowRuntime.getState(); return s.active && [s.stepIndex, s.playing, s.speed, s.realTime, s.pin?.path ?? null, s.turnSummary ? [s.turnSummary.turn, s.turnSummary.how] : null, s.toggles]; };
const cityTable = `(() => { const el = document.getElementById('chart'); const ui = window.CodeXRMappingUiRuntime.getState(); return !ui.applying && window.CodeXRAnalysisModeRuntime.getState().mode === 'single' && [(${chart})(), el.getAttributeNames().filter((name) => /^(babia-|codexr-code-city)/.test(name)), el.dataset.codexrActiveChartId, ui.lastKnownGoodMapping, (${cards})()]; })()`;
const movieTable = () => { const s = window.CodeXRProjectEvolutionRuntime.getState(); return s.applyingMapping || s.appliedFrameIndex !== s.frameIndex ? `not yet: ${s.appliedFrameIndex} of ${s.frameIndex}, ${s.status}` : [s.frameIndex, s.playing, s.speed]; };
const onTable = () => { const m = window.CodeXRAnalysisModeRuntime.getState(); const d = window.CodeXRDrillDownRuntime.getState(); return !m.transitioning && [m.mode, d.active ? [d.entity.status, d.entity.target?.relativePath] : null, d.cards.map((card) => card.label).sort()]; };
/** The legends open on these charts, by their path below the project. */
const clickAny = (page, random, root) => page.evaluate(([selector, at]) => {
  const boxes = [...document.querySelectorAll(selector)].flatMap((el) => [...(el.components['codexr-code-city']?.boxes?.values() || [])]).filter((box) => box.babiaRawData && !box.babiaRawData.children);
  boxes[Math.floor(at * boxes.length)].emit('click', {}, true);
}, [root, random()]);

async function crowdTable() {
  console.log('    CROWD_SEED=' + SEED);
  await openAgentFlow();
  const stop = async () => { await people.host.waitForTimeout(1500); await people.host.evaluate(() => window.CodeXRAgentFlowRuntime.pause()); };
  await crowdIn('Agent Flow', {
    seek: (page, random) => page.evaluate((to) => window.CodeXRAgentFlowRuntime.seek(to), Math.floor(random() * 25)),
    'Prev turn': (page) => press(page, 'Prev turn'),
    Next: (page) => press(page, 'Next'),
    toggle: (page) => page.evaluate(() => window.CodeXRAgentFlowRuntime.togglePlay()),
    speed: (page, random) => page.evaluate((to) => window.CodeXRAgentFlowRuntime.setSpeed(to), any(random, [0.5, 1, 2])),
    legend: (page, random) => clickBuilding(page, any(random, FILES)),
    'turn card': (page, random) => page.evaluate((turn) => (turn ? window.CodeXRAgentFlowRuntime.showTurnSummary(turn) : window.CodeXRAgentFlowRuntime.hideTurnSummary()), Math.floor(random() * 4)),
    switch: (page, random) => page.evaluate((name) => { const r = window.CodeXRAgentFlowRuntime; r.setToggle(name, !r.getState().toggles[name]); }, any(random, ['trail', 'heat', 'blast', 'rings', 'seeThrough'])),
  }, flowTable, { before: stop });

  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('single'));
  await everyone('the classic city is on every table', mode, 'single');
  await crowdIn('the city\'s cards', { card: (page, random) => clickBox(page, any(random, FILES)) }, cityTable);
  await crowdIn('the city\'s chart and fields', {
    chart: (page, random) => pickChart(page, any(random, ['bars', 'cyls', 'bubbles', 'boats', 'city'])),
    field: (page, random) => page.evaluate((at) => { const tabs = [...document.querySelectorAll('[data-codexr-mapping-tab]')].slice(1); window.CodeXRMappingUiRuntime.openMappingTab(tabs[Math.floor(at * 97) % tabs.length].getAttribute('data-codexr-mapping-tab')); const free = [...document.querySelectorAll('.codexr-mapping-ui-option')].filter((el) => el.getAttribute('color') === '#1e3a5f'); free[Math.floor(at * free.length)].emit('click', {}, false); }, random()),
  }, cityTable);
  await pickChart(people.host, 'city');
  await everyone('back to the city', chart, ['city', 'codexr-code-city']);

  const goTo = (target, kind) => (page) => page.evaluate(([to, what]) => window.CodeXRDrillDownRuntime.goto(to, what), [target, kind]);
  await crowdIn('folders and files', {
    services: goTo('backend/services', 'directory'), models: goTo('backend/models', 'directory'), file: goTo('backend/services/reports.py', 'file'),
    back: (page) => page.evaluate(() => window.CodeXRDrillDownRuntime.back()),
    home: (page) => page.evaluate(() => window.CodeXRDrillDownRuntime.home()),
    card: (page, random) => clickAny(page, random, '[id^="codexrDrillDownChart"]'),
  }, onTable, { count: 8 });

  await people.host.evaluate(() => window.CodeXRDependencyGraphRuntime.start());
  await everyone('the graph is on every table', () => window.CodeXRDependencyGraphRuntime.getState().active === true && document.querySelectorAll('[data-node-id]').length > 2, true);
  await crowdIn('the graph', {
    node: (page, random) => page.evaluate((at) => { const nodes = [...document.querySelectorAll('[data-node-id]')]; nodes[Math.floor(at * Math.min(6, nodes.length))].emit('click', {}, false); }, random()),
    smells: (page) => page.evaluate(() => { const r = window.CodeXRDependencyGraphRuntime; r.setSmellsEnabled(!r.getSmellsState().enabled); }),
  }, `[(${pinned})() || [], window.CodeXRDependencyGraphRuntime.getSmellsState().enabled]`);

  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('project-evolution'));
  await people.host.waitForFunction(() => { try { window.CodeXRProjectEvolutionRuntime.start(); return true; } catch { return false; } }, null, { timeout: 40000, polling: 500 });
  await everyone('the movie is on every table', () => { const s = window.CodeXRProjectEvolutionRuntime.getState(); return s.result?.frames?.length > 2 && s.appliedFrameIndex >= 0 && !s.applyingMapping; }, true);
  await crowdIn('the evolution', {
    seek: (page, random) => page.evaluate((at) => { const r = window.CodeXRProjectEvolutionRuntime; r.seek(Math.floor(at * r.getState().result.frames.length)); }, random()),
    next: (page) => page.evaluate(() => window.CodeXRProjectEvolutionRuntime.nextFrame()),
    previous: (page) => page.evaluate(() => window.CodeXRProjectEvolutionRuntime.previousFrame()),
    toggle: (page) => page.evaluate(() => window.CodeXRProjectEvolutionRuntime.togglePlay()),
    speed: (page, random) => page.evaluate((to) => window.CodeXRProjectEvolutionRuntime.setSpeed(to), any(random, [0.5, 1, 2])),
  }, movieTable, { before: () => people.host.evaluate(() => window.CodeXRProjectEvolutionRuntime.pause()) });

  await crowdIn('the legends of the evolution', { legend: (page, random) => clickAny(page, random, '#codexrProjectEvolutionChart') }, labels);

  await people.host.evaluate(() => window.CodeXRHistoricalComparisonRuntime.activate());
  await everyone('the comparison is on every table', mode, 'historical-compare');
  await compare(people.lan, 1, 0);
  await crowdIn('the legends of a comparison', { legend: (page, random) => clickAny(page, random, any(random, ['#codexrComparisonChartLeft', '#codexrComparisonChartRight'])) }, labels);

  await crowdIn('the guide and its screen', {
    section: (page, random) => page.evaluate((at) => window.CodeXRGuideRuntime.__testing.GUIDE_SECTIONS[at].tab, Math.floor(random() * 5)).then((tab) => press(page, tab)),
    follow: (page) => pressHeader(page, 'codexrHeaderFollow'),
  }, `[(${guide})(), (${guideFollows})()]`);

  await crowdIn('which analysis is on the table', {
    city: (page) => page.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('single')),
    'agent flow': (page) => page.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('agent-flow')),
    graph: (page) => page.evaluate(() => window.CodeXRDependencyGraphRuntime.start()),
    services: goTo('backend/services', 'directory'),
  }, onTable, { count: 5 });
}
async function crowdFile() {
  await crowdIn('the functions of a file', { card: (page, random) => clickCard(page, 'report_section_' + (4 + Math.floor(random() * 4))) }, `(${labels})()`);
}
async function crowdDom() {
  const button = (id) => (page) => page.evaluate((name) => document.getElementById(name).emit('click', {}, true), id);
  await crowdIn('the DOM', { box: (page, random) => clickDom(page, Math.floor(random() * 6)), turn: button('rotateY'), collapse: button('collapse'), expand: button('expand') },
    `[${openDom}, (${turned})(), document.getElementById('htmlDOM').getAttribute('babia-html')?.distanceLevels ?? 'being drawn']`);
}

const SECTIONS = {
  'directory-deep': [['agent-flow', agentFlow], ['city', city], ['charts', charts], ['room', room], ['drill-down', drillDown], ['graph', dependencies], ['evolution', evolution], ['history', history], ['crowd', crowdTable]],
  file: [['file', oneFile], ['crowd', crowdFile]],
  dom: [['dom', dom], ['crowd', crowdDom]],
};
const PAGE = '<!DOCTYPE html>\n<html><head><title>Demo</title></head><body>\n<header><h1>Library</h1><nav><a href="#a">Books</a><a href="#b">Loans</a></nav></header>\n<main><section id="a"><h2>Books</h2><ul><li>One</li><li>Two</li></ul></section><section id="b"><p>None</p></section></main>\n</body></html>\n';

/** Opens one kind of scene in the place under test, brings the three people in and runs its sections. */
async function session(kind, sections) {
  const target = { file: path.join(demo, 'backend', 'services', 'reports.py'), dom: path.join(demo, 'page.html') }[kind] || demo;
  scene = await openers[place]({ target, kind, folder: demo, work });
  if (!scene) { console.log(`-- ${sections.map(([name]) => name)}: ${place} does not open it`); return; }
  try {
    browsers = await Promise.all([launch(), launch(), launch(), launch()]);
    people = {};
    people.host = await host(browsers[0], logs, 'host', scene.url);
    people.lan = scene.lan ? await lanGuest(browsers[1], logs, 'lan', scene.lan, PRIVATE) : await host(browsers[1], logs, 'lan', scene.url);
    people.tunnel = scene.invite ? await tunnelGuest(browsers[2], logs, 'tunnel', { ...scene, private: PRIVATE }) : await host(browsers[2], logs, 'tunnel', scene.url);
    console.log(`== ${place}, ${kind}: host, ${scene.lan ? 'LAN guest' : 'second person on this computer'}, ${scene.invite ? 'tunnel guest' : 'third person on this computer'}`);
    await each((page) => page.waitForFunction(() => window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().peerId, null, { timeout: 60000 }));
    if (kind !== 'dom') { await spread(); }
    for (const [name, section] of sections) { console.log('-- ' + name); await section(); }
    await scene.shot?.(path.join(shots, `${place}-${kind}-window.png`));
  } catch (error) {
    await shoot('failure').catch(() => {});
    throw error;
  } finally {
    await Promise.all(browsers.map((browser) => browser.close()));
    await scene.stop();
  }
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  fs.writeFileSync(path.join(demo, 'page.html'), PAGE);
  writeChat();
  let failed = null;
  try {
    for (const [kind, all] of Object.entries(SECTIONS)) {
      const sections = all.filter(([name]) => runs(name));
      if (sections.length) { await session(kind, sections); }
    }
  } catch (error) { failed = error; }
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  // A-Frame's and BabiaXR's own: an animation that begins or ends on a chart that has just left the table.
  // Asked for just as another movie or folder replaced it on the table: the only 404 that is right.
  const theirs = /at beginAnimation \(.*aframe|reading 'removeChild'[^]*aframe-babia-components|Error: 404\s+at (\w+\.)?getJSON/;
  const errors = logs.filter((entry) => /PAGEERROR|Shared interaction|PRIVATE|status of 404/.test(entry) && !theirs.test(entry)
    && !/404.*\/(codexr-export-manifest\.json|evolution\/revision-\d+\/data\d+\.json|drilldown\/drill-\d+\.json)/.test(entry));
  stopEverything();
  failures.forEach((entry) => console.log('NOT THE SAME  ' + entry));
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : failures.length ? 'NOT ALL SHARED' : 'ALL SHARED', '\nlogs and screenshots:', work);
  process.exit(failed || failures.length || errors.length ? 1 : 0);
})();
