'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// #1202: who reads the conversation with the AI beside the shared screen. The
// host on this computer and four phones: two that are in before `/code-xr share
// chat on` (local network and stand-in tunnel) and two that come in after it.
// The local network reads it always; the internet, from that command to `share chat off`.
// Needs no voice models: the host types. From apps/vscode-extension, after
// `npm run compile-tests` and `npm run build --workspace code-xr-agent-kit`:
//   node test/manual/collaboration-e2e/conversation.cjs
// $CODEXR_VENV: a Python environment with backend/requirements.txt. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, host, lanGuest, tunnelGuest, writeChat } = require('./lib.cjs');
const { openers, stopEverything, until } = require('./openers.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-conversation-'));
const demo = path.join(work, 'demo-lab');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const home = path.join(work, 'kit-home-claude-plugin');
const CHAT = { id: 'shared-demo', kind: 'claude-code', label: 'Claude Code · codexr-demo-lab', root: demo };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const logs = [];
const people = {};

const panel = (page) => page.evaluate(() => { const s = window.CodeXRAgentChatRuntime?.getState(); return s ? { shown: s.shown, texts: s.messages.map((message) => message.text) } : null; });
const reads = (name, text) => until(`${name} reads "${text}"`, async () => { const now = await panel(people[name]); return now?.shown && now.texts.some((said) => said.includes(text)); }, 30000)
  .then(() => console.log(`ok  ${name} reads "${text}"`));
const shot = (name, what) => people[name].screenshot({ path: path.join(shots, `conversation-${what}.png`) });

/** Whether the left and the right side of the panel are in the view. */
const inside = (page) => page.evaluate(() => {
  const { state } = window.CodeXRAgentChatRuntime.__testing;
  return [-1, 1].map((side) => {
    const at = state.panel.plane.object3D.localToWorld(new window.AFRAME.THREE.Vector3(side * state.design.width / 2, 0, 0)).project(document.querySelector('a-scene').camera);
    return Math.abs(at.x) <= 1 && at.z < 1;
  });
});

async function talk(mailbox, asked, answer) {
  await people.host.evaluate((text) => { window.CodeXRVoiceRuntime.send(text); }, asked);
  const said = await until('sentence for the chat', () => mailbox.take(CHAT.id));
  assert.equal(said.text, asked);
  await mailbox.reply(CHAT.id, said.id, answer);
}

async function run(mailbox, scene, phone) {
  people.host = await host(await phone(null), logs, 'host', scene.url);
  people.lan = await lanGuest(await phone(PHONE), logs, 'lan', scene.lan);
  await until('chat to talk to', () => people.host.evaluate(() => window.CodeXRVoiceRuntime?.getState().available));

  await talk(mailbox, 'What does the parser do?', 'It reads **28 languages**.');
  await reads('host', '28 languages');
  await reads('lan', '28 languages');
  await until('whole panel in the view of lan', async () => (await inside(people.lan)).join() === 'true,true', 20000);
  await shot('lan', 'phone-lan');
  people.internet = await tunnelGuest(await phone(PHONE), logs, 'internet', scene);
  await people.host.waitForTimeout(1500);
  assert.deepEqual((await panel(people.internet))?.texts, [], 'the internet, not before the chat is shared');

  console.log((await scene.shareChat('on')).text);
  await reads('internet', '28 languages');
  await shot('internet', 'phone-internet');
  await talk(mailbox, 'And the tests?', 'They all pass.');
  for (const name of ['host', 'lan', 'internet']) { await reads(name, 'They all pass'); }

  people.lanLater = await lanGuest(await phone(PHONE), logs, 'lanLater', scene.lan, null, 'Han');
  people.internetLater = await tunnelGuest(await phone(PHONE), logs, 'internetLater', scene);
  for (const name of ['lanLater', 'internetLater']) { await reads(name, 'They all pass'); await reads(name, '28 languages'); }
  for (const name of ['lan', 'internet', 'internetLater']) { await until(`whole panel in the view of ${name}`, async () => (await inside(people[name])).join() === 'true,true', 20000); }
  await shot('internetLater', 'phone-internet-later');

  console.log((await scene.shareChat('off')).text);
  for (const name of ['internet', 'internetLater']) { await until(`${name} without the conversation`, async () => (await panel(people[name]))?.texts.length === 0, 15000); console.log(`ok  ${name} reads it no more`); }
  await reads('lan', 'They all pass');
  await scene.shareChat('on');
  await reads('internet', 'They all pass');

  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('agent-flow'));
  await until('call on every page', async () => (await Promise.all(Object.values(people).map((page) => page.evaluate(() => { window.CodeXRAgentFlowRuntime?.requestSources?.(); return !!window.CodeXRAgentCallRuntime?.getState().shown; })))).every(Boolean));
  await people.host.waitForTimeout(3000);
  await shot('internet', 'phone-internet-agent-flow');
  await shot('host', 'host');
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  writeChat(work, demo, CHAT.id);
  fs.mkdirSync(home, { recursive: true });
  const { AgentVoiceMailbox } = require(path.join(REPO, 'apps', 'vscode-extension', 'out', 'core', 'voice', 'agentVoiceMailbox.js'));
  const mailbox = new AgentVoiceMailbox(path.join(home, 'agent-voice'));
  await mailbox.announce(CHAT);
  const beat = setInterval(() => { void mailbox.announce(CHAT); }, 10000);
  const browsers = [];
  let failed = null;
  try {
    const scene = await openers.claude({ target: demo, kind: 'directory-deep', folder: demo, work, name: 'Paco' });
    await run(mailbox, scene, async (device) => {
      const made = await launch();
      browsers.push(made);
      const newContext = made.newContext.bind(made);
      made.newContext = (options) => newContext({ ...options, ...device });
      return made;
    });
  } catch (error) {
    failed = error;
    for (const [name, page] of Object.entries(people)) {
      console.log(name, JSON.stringify(await page.evaluate(() => ({ url: window.location.href, chat: window.CodeXRAgentChatRuntime?.getState(), voice: window.CodeXRVoiceRuntime?.getState() })).catch(String)).slice(0, 1200));
      await page.screenshot({ path: path.join(shots, `conversation-failure-${name}.png`) }).catch(() => {});
    }
  }
  clearInterval(beat);
  await Promise.all(browsers.map((made) => made.close()));
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  const errors = logs.filter((entry) => /PAGEERROR/.test(entry));
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : 'EVERYBODY READS IT', '\nlogs and screenshots:', work);
  process.exit(failed || errors.length ? 1 : 0);
})();
