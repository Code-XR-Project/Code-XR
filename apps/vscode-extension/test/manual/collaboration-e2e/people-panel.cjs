'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// #1228: the panel of people beside the shared screen, with real pages: the
// host on this computer, a visitor of the local network and one through the
// stand-in tunnel. Every button is pressed with the mouse where it is drawn.
// Checks that the codes reach the administrators' pages and no other, that
// each person changes their own name, that whoever is expelled is told so and
// kept out (reload, the same link, a new one) until let back in, and that the
// administration changes hands and comes back.
// From apps/vscode-extension, after `npm run compile-tests` and
// `npm run build --workspace code-xr-agent-kit`:
//   node test/manual/collaboration-e2e/people-panel.cjs [claude|extension]
// $CODEXR_VENV: a Python environment with backend/requirements.txt. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, host, lanGuest, tunnelGuest, writeChat } = require('./lib.cjs');
const { openers, stopEverything, until } = require('./openers.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const opener = process.argv[2] || 'claude';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-people-'));
const demo = path.join(work, 'demo-lab');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const logs = [];
const people = {};
// What each page was sent about people for administrators: the codes must be in no other.
const told = {};

const panel = (page) => page.evaluate(() => window.CodeXRPeoplePanelRuntime?.getState() || null);
const shot = (name, what) => people[name].screenshot({ path: path.join(shots, `people-${opener}-${what}.png`) });
const ok = (text) => console.log('ok  ' + text);

/** Waits until the panel of `name` is as `check` says. */
async function sees(name, what, check) {
  let last = null;
  try { await until(what, async () => { last = await panel(people[name]); return last?.active && check(last); }, 20000); }
  catch (error) { throw new Error(`${name}: ${error.message}; it shows ${JSON.stringify(last)}`); }
  ok(`${name}: ${what}`);
}
const titles = (now) => now.rows.map((row) => row.title);

/** Turns the person to the panel, if it is not in their view, and presses the button there with the mouse. */
async function press(name, id) {
  const page = people[name];
  const find = () => page.evaluate((wanted) => {
    const { state } = window.CodeXRPeoplePanelRuntime.__testing;
    const button = state.view.buttons.find((item) => (typeof wanted === 'string' ? item.id === wanted : item.id.startsWith(wanted.start)) && item.on);
    const { camera } = document.querySelector('a-scene');
    const { design, panel: { plane } } = state;
    if (!button) { return null; }
    const at = plane.object3D.localToWorld(new window.AFRAME.THREE.Vector3(button.x + (button.width / 2) - (design.width / 2), (design.height / 2) - button.y - (button.height / 2), 0));
    const local = camera.worldToLocal(at.clone());
    const seen = at.project(camera);
    return { bearing: Math.atan2(local.x, -local.z), inView: Math.abs(seen.x) < 0.9 && Math.abs(seen.y) < 0.9 && seen.z < 1, x: (seen.x + 1) / 2 * window.innerWidth, y: (1 - seen.y) / 2 * window.innerHeight };
  }, id);
  let at = await until(`button ${JSON.stringify(id)} for ${name}`, find, 15000);
  if (!at.inView) {
    await page.evaluate((bearing) => { document.getElementById('rig').object3D.rotation.y -= bearing; }, at.bearing);
    await page.waitForTimeout(600);
    at = await find();
  }
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(250);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
}

async function renameTo(name, value) {
  await press(name, 'rename');
  await people[name].fill('#codexr-people-name input', value);
  await people[name].keyboard.press('Enter');
}

function listen(name) {
  told[name] = [];
  people[name].on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
    if (typeof payload === 'string' && payload.includes('people-admin')) { told[name].push(payload); }
  }));
}

const removed = (name) => until(`${name} told they were expelled`, () => people[name].evaluate(() => document.getElementById('codexrDisconnectScreen')?.textContent || ''), 15000);

async function run(scene, browser) {
  people.host = await host(await browser(), logs, 'host', scene.url);
  await sees('host', 'alone, folded', (now) => now.folded && /· 1$/.test(now.title));
  await shot('host', '1-alone');

  people.lan = await lanGuest(await browser(), logs, 'lan', scene.lan);
  listen('lan');
  await sees('host', 'opens when somebody comes in, and says from where', (now) => !now.folded && now.rows.some((row) => row.title === 'Leia' && /Local network/.test(row.detail)));
  await sees('lan', 'who is in, without administration', (now) => now.rows.length === 2 && !now.administrator && !now.buttons.some((id) => /^(manage|promote|expel|code)/.test(id)));

  // The guest of the tunnel types the code the host's panel shows.
  const waiting = { ...scene, code: async () => {
    const row = (await panel(people.host)).rows.find(({ code }) => code);
    if (!row) { return null; }
    if (!waiting.seen) { waiting.seen = row.code; await press('host', 'fold'); await press('host', 'fold'); await shot('host', '2-code'); }
    return row.code;
  } };
  const link = await scene.invite();
  const outside = await browser();
  people.internet = await tunnelGuest(outside, logs, 'internet', { ...waiting, invite: async () => link });
  listen('internet');
  assert.match(waiting.seen, /^\d{6}$/);
  ok('the host gave the code their panel showed');
  await sees('host', 'three people, nobody waiting', (now) => now.rows.length === 3 && now.rows.every((row) => !row.code));
  await sees('internet', 'the three, without administration', (now) => now.rows.length === 3 && !now.administrator);

  await renameTo('lan', 'Han Solo');
  await sees('internet', 'the new name of the visitor of the network', (now) => titles(now).includes('Han Solo'));
  await renameTo('internet', 'Lando');
  await sees('host', 'the new name of the visitor of the internet', (now) => titles(now).includes('Lando'));
  await renameTo('host', 'Adri');
  await sees('lan', 'the new name of the host', (now) => titles(now).includes('Adri'));
  await shot('lan', '3-guest');

  // The administration goes to the visitor of the network and comes back.
  const peer = (name) => people[name].evaluate(() => window.CodeXRCollaborationRuntime.getClient(window).getPeerId());
  await press('host', 'manage:' + await peer('lan'));
  await shot('host', '4-manage');
  await press('host', 'promote:' + await peer('lan'));
  await sees('lan', 'administrator now', (now) => now.administrator && now.buttons.some((id) => id.startsWith('manage:')));
  assert.ok(told.internet.length === 0);
  await press('host', 'promote:' + await peer('host'));
  await sees('lan', 'a guest again, without what administrators see', (now) => !now.administrator);

  // Expelled: told so, and kept out by every way in.
  const lando = await peer('internet');
  await press('host', 'manage:' + lando);
  await press('host', 'expel:' + lando);
  await press('host', 'expel:' + lando);
  assert.match(await removed('internet'), /expelled/);
  await shot('internet', '5-expelled');
  await sees('host', 'who was expelled', (now) => now.rows.some((row) => row.title === 'Lando' && row.detail === 'Expelled'));
  for (const [way, url] of [['the same link', link], ['a new link', await scene.invite()], ['the scene itself', new URL('/', link).href]]) {
    const answer = await people.internet.goto(url);
    assert.equal(answer.status(), 403, way);
    ok(`internet: kept out by ${way}`);
  }
  await shot('internet', '6-kept-out');
  const han = await peer('lan');
  await press('host', 'manage:' + han);
  await press('host', 'expel:' + han);
  await press('host', 'expel:' + han);
  await removed('lan');
  assert.equal((await people.lan.reload()).status(), 403);
  ok('lan: kept out after a reload');
  await sees('host', 'both expelled', (now) => now.rows.filter((row) => row.detail === 'Expelled').length === 2);
  await shot('host', '7-expelled');
  await press('host', { start: 'back:' });
  await press('host', { start: 'back:' });
  assert.equal((await people.lan.reload()).status(), 200);
  await sees('lan', 'in again', (now) => now.rows.length === 2);

  assert.deepEqual(told.internet, [], 'nothing for administrators reached the internet');
  const codes = [...logs.filter((line) => /^\[(lan|internet)\] PRIVATE/.test(line)), ...told.lan.filter((text) => text.includes(waiting.seen))];
  assert.deepEqual(codes, [], 'no code reached a guest');
  ok('no guest was sent a code');
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  writeChat(work, demo, 'shared-demo');
  const browsers = [];
  let failed = null;
  try {
    const scene = await openers[opener]({ target: demo, kind: 'directory-deep', folder: demo, work });
    await run(scene, async () => { const made = await launch(); browsers.push(made); return made; });
  } catch (error) {
    failed = error;
    for (const [name, page] of Object.entries(people)) { await page.screenshot({ path: path.join(shots, `people-failure-${name}.png`) }).catch(() => {}); }
  }
  await Promise.all(browsers.map((made) => made.close()));
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  const errors = logs.filter((entry) => /PAGEERROR/.test(entry));
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : 'THE PEOPLE PANEL WORKS', '\nlogs and screenshots:', work);
  process.exit(failed || errors.length ? 1 : 0);
})();
