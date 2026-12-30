'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// #1563: the avatars and the AI on the screen wave goodbye, in a real scene of
// /code-xr with the host and two people of the local network. Needs no voice
// models. From apps/vscode-extension, after `npm run compile-tests` and
// `npm run build --workspace code-xr-agent-kit`:
//   node test/manual/collaboration-e2e/waves.cjs
// $CODEXR_VENV: a Python environment with backend/requirements.txt. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, host, lanGuest, writeChat, until } = require('./lib.cjs');
const { openers, stopEverything } = require('./openers.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-waves-'));
const demo = path.join(work, 'demo-lab');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const logs = [];
const people = {};
const everybody = (check) => Promise.all(Object.values(people).map((page) => page.evaluate(check)));

/** What a page sees moving: the clip of every other person, by name, and the AI (its face moves only while it is in view: not for the two who look away). */
const seen = (page) => page.evaluate(() => Object.fromEntries([
  ...[...document.querySelectorAll('[codexr-avatar]')].map((entity) => { const avatar = entity.components['codexr-avatar']; return [avatar.data.displayName, avatar.currentAnimation]; }),
  ['AI', window.CodeXRAgentCallRuntime.__testing.state.faces[0]?.wave?.isRunning() ? 'Goodbye' : 'Idle'],
]));
const sees = (name, expected) => until(`${name} sees ${JSON.stringify(expected)}`, async () => {
  const now = await seen(people[name]);
  return Object.entries(expected).every(([who, clip]) => now[who] === clip);
}, 20000);
const wave = (name) => people[name].evaluate(() => window.CodeXRCollaborationRuntime.getClient().wave());

async function run(scene) {
  people.host = await host(await launch(), logs, 'host', scene.url);
  people.leia = await lanGuest(await launch(), logs, 'leia', scene.lan, null, 'Leia');
  people.leo = await lanGuest(await launch(), logs, 'leo', scene.lan, null, 'Leo');
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('agent-flow'));
  await until('everybody is in Agent Flow, in a call with the AI', async () => (await everybody(() => { window.CodeXRAgentFlowRuntime?.requestSources?.(); return !!window.CodeXRAgentCallRuntime?.getState().shown; })).every(Boolean), 90000);
  // Between the host and the table, looking at the host.
  for (const [name, x] of [['leia', -1.5], ['leo', 1.5]]) {
    await people[name].evaluate((at) => {
      document.getElementById('rig').object3D.position.set(at, 1.6, -13.6);
      document.querySelector('[look-controls]').components['look-controls'].yawObject.rotation.y = Math.PI;
    }, x);
  }
  await people.host.evaluate(() => { document.getElementById('rig').object3D.position.set(0, 2.3, -8.6); document.querySelector('[look-controls]').components['look-controls'].pitchObject.rotation.x = 0.1; });
  // The AI waves hello to who arrives (#1200): that one ends first.
  await sees('host', { Leia: 'Idle', Leo: 'Idle', AI: 'Idle' });

  assert.equal(await wave('leia'), true);
  await sees('host', { Leia: 'Goodbye', Leo: 'Idle', AI: 'Goodbye' });
  await sees('host', { Leia: 'Idle', AI: 'Idle' });
  await Promise.all([wave('leia'), wave('leo'), wave('host')]);
  await Promise.all([sees('host', { Leia: 'Goodbye', Leo: 'Goodbye', AI: 'Goodbye' }), sees('leia', { Leo: 'Goodbye' }), sees('leo', { Leia: 'Goodbye' })]);
  await people.host.screenshot({ path: path.join(shots, 'waves-host.png') });
  await sees('host', { Leia: 'Idle', Leo: 'Idle', AI: 'Idle' });
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  writeChat(work, demo, 'shared-demo');
  let failed = null;
  try {
    await run(await openers.claude({ target: demo, kind: 'directory-deep', folder: demo, work, name: 'Paco' }));
  } catch (error) {
    failed = error;
    for (const [name, page] of Object.entries(people)) {
      console.log(name, JSON.stringify(await seen(page).catch(String)));
      await page.screenshot({ path: path.join(shots, `waves-failure-${name}.png`) }).catch(() => {});
    }
  }
  await Promise.all(Object.values(people).map((page) => page.context().browser().close()));
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  const errors = logs.filter((entry) => /PAGEERROR/.test(entry));
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : 'EVERYBODY WAVES', '\nlogs and screenshots:', work);
  process.exit(failed || errors.length ? 1 : 0);
})();
