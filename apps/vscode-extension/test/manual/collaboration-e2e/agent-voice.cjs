'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// #1191: everybody in the scene hears the AI chat, and each person mutes it for
// themselves. The host on this computer, a guest on the LAN and one through the
// stand-in tunnel, with Code-XR's real voice; what counts as heard is what each
// page sends to its loudspeakers. First (#1200), each is greeted by name as they arrive.
// From apps/vscode-extension, after `npm run compile-tests` and `npm run compile`
// (for the plugin, `npm run build --workspace code-xr-agent-kit`):
//   node test/manual/collaboration-e2e/agent-voice.cjs [--in extension|claude]
// $CODEXR_SPEECH_MODELS: the speech-models folder of a computer where the voice was
// downloaded (~264 MB; Code-XR's storage folder). Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, host, lanGuest, tunnelGuest, watch } = require('./lib.cjs');
const { openers, stopEverything } = require('./openers.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-voice-'));
const demo = path.join(work, 'demo-lab');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const models = process.env.CODEXR_SPEECH_MODELS;
const place = process.argv[2] === '--in' ? process.argv[3] : 'extension';
const home = place === 'claude' ? path.join(work, 'kit-home-claude-plugin') : path.join(work, 'home');
const CHAT = { id: 'shared-demo', kind: 'claude-code', label: 'Claude Code · codexr-demo-lab', root: demo };
const ASKED = 'please look at the reports service';
const WORKING = 'I am reading the reports service now, and then I will check its tests.';
const ANSWER = 'The reports service is ready. I moved the totals to their own function, and the tests pass. '
  + 'The next step would be to do the same with the loans, because they repeat the same sum in three places.';
const PRIVATE = [ASKED, 'reading the reports service', 'moved the totals', path.basename(work)];
// The local network reads the conversation beside the screen (#1202); a guest through the tunnel does not.
const PRIVATE_LAN = [path.basename(work)];
const logs = [];
const people = {};
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The Claude Code chat that Agent Flow draws. */
function writeChat() {
  const dir = path.join(work, 'claude', 'projects', demo.replace(/[^A-Za-z0-9]/g, '-'));
  const file = path.join(demo, 'backend', 'services', 'reports.py');
  const say_ = (role, content) => ({ type: role, message: { role, content } });
  const records = [
    say_('user', 'words of the terminal'),
    say_('assistant', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }]),
    say_('user', [{ type: 'tool_result', tool_use_id: 't1', content: '...' }]),
    say_('assistant', [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'a\nb' } }]),
    say_('user', [{ type: 'tool_result', tool_use_id: 't2', content: 'done' }]),
  ];
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, CHAT.id + '.jsonl'), records.map((record, index) => JSON.stringify({ sessionId: CHAT.id, cwd: demo, uuid: 'u' + index, timestamp: new Date(Date.now() - 60000 + index * 1500).toISOString(), ...record })).join('\n') + '\n');
}

/** Listens to what the page sends to the loudspeakers: `__heard()` is its loudness now. */
function tapLoudspeakers() {
  const connect = window.AudioNode.prototype.connect;
  const taps = new Map();
  window.AudioNode.prototype.connect = function (to, ...rest) {
    if (to === this.context.destination) {
      if (!taps.has(this.context)) { taps.set(this.context, this.context.createAnalyser()); }
      connect.call(this, taps.get(this.context));
    }
    return connect.call(this, to, ...rest);
  };
  window.__peak = 0;
  window.setInterval(() => {
    taps.forEach((tap) => { const wave = new Float32Array(tap.fftSize); tap.getFloatTimeDomainData(wave); window.__peak = Math.max(window.__peak, ...wave.map(Math.abs)); });
  }, 30);
}
/** Keeps the greetings the page gets, from the first: a scene may open in Agent Flow. */
function keepGreetings() {
  window.__greetings = [];
  const timer = window.setInterval(() => {
    const client = window.CodeXRCollaborationRuntime?.getClient?.();
    if (!client) { return; }
    window.clearInterval(timer);
    client.onMessage('agent-greeting', (message) => window.__greetings.push(message.payload));
  }, 20);
}
async function browser(options) {
  const made = await launch(options);
  const newContext = made.newContext.bind(made);
  made.newContext = async (options) => { const context = await newContext(options); await context.addInitScript(tapLoudspeakers); await context.addInitScript(keepGreetings); return context; };
  return made;
}
/** Who hears something, and whose picture of the chat moves its mouth, in the next `ms`. */
async function listen(ms = 1500) {
  const heard = await Promise.all(Object.entries(people).map(async ([name, page]) => {
    const [peak, mouth] = await page.evaluate(async (wait) => {
      let level = 0;
      window.__peak = 0;
      for (const end = Date.now() + wait; Date.now() < end;) { level = Math.max(level, window.CodeXRVoiceRuntime.getPresence().level); await new Promise((r) => { window.setTimeout(r, 40); }); }
      return [window.__peak, level];
    }, ms);
    return [name, { hears: peak > 0.01, mouth: mouth > 0.01 }];
  }));
  return Object.fromEntries(heard);
}
async function until(what, check, timeout = 40000) {
  for (const end = Date.now() + timeout; ;) {
    const value = await check();
    if (value) { console.log('ok  ' + what); return value; }
    if (Date.now() > end) { assert.fail(what); }
    await sleep(150);
  }
}
const hears = (what, expected) => until(`${what}: ${JSON.stringify(expected)}`, async () => {
  const now = await listen(700);
  return Object.entries(expected).every(([name, sound]) => now[name].hears === sound);
});
/** The sentence itself plays on every page (its mouth), whoever muted it. */
const everyMouth = (what) => until(what, async () => Object.values(await listen(700)).every((person) => person.mouth));
const silence = (what) => until(what, async () => Object.values(await listen(1200)).every((person) => !person.hears && !person.mouth), 60000);
const screenSound = (page) => page.evaluate(() => { const s = window.CodeXRVirtualScreenRuntime.getState(); return [s.soundPresent, s.soundMuted]; });
/** Presses the button of the virtual screen as the pointer or a controller does. */
const pressScreen = (page, button = 'codexrScreenSound') => page.evaluate((id) => document.getElementById(id).emit('click', {}, true), button);
const row = (page) => page.evaluate(() => window.CodeXRVirtualScreenRuntime.getState().soundRow);

async function say(mailbox) {
  await people.host.evaluate((text) => {
    const field = document.querySelector('[data-codexr-voice="command-box"] input');
    if (!window.CodeXRVoiceRuntime.getState().commandBoxOpen) { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '/', bubbles: true })); }
    field.value = text;
    field.form.requestSubmit();
  }, ASKED);
  return until('the chat gets what the host said', () => mailbox.take(CHAT.id));
}

/** #1200: every arrival is greeted by name, for everybody; a reload is not an arrival, a new tab is one. */
async function greetings(reopenLan) {
  const seen = () => people.host.evaluate(() => window.__greetings);
  const names = await people.host.evaluate(() => window.CodeXRCollaborationRuntime.getClient().getParticipants().map((person) => (person.identityMode === 'custom' ? person.displayName : 'User')));
  assert.equal(names.length, 3);
  if (place === 'claude') { assert.equal(names[0], 'Paco', 'the name of the settings'); }
  await until('the three are greeted by name', async () => { const said = await seen(); return names.every((name) => said.some((greeting) => greeting.text.includes(name))); }, 60000);
  if (place === 'extension') { await hears('the greetings', { host: true, lan: true, tunnel: true }); }
  await people.host.screenshot({ path: path.join(shots, `${place}-greeting-host.png`) });
  await silence('the greetings end');
  console.log('    ' + (await seen()).map((greeting) => greeting.text).join(' | '));
  assert.equal((await seen()).length, 3, 'one each');
  await people.lan.reload({ waitUntil: 'load' });
  await until('the LAN guest reloads the page', () => onTheCall(people.lan));
  await sleep(4000);
  assert.equal((await seen()).length, 3, 'a reload is not an arrival');
  people.lan = await reopenLan();
  await until('the LAN guest comes in again from a new tab and is greeted', async () => (await seen()).length === 4, 60000);
  await hears('that greeting', { host: true, lan: true, tunnel: true });
  console.log('    ' + (await seen())[3].text);
  await silence('it ends');
}
const onTheCall = (page) => page.evaluate(() => !!window.CodeXRAgentCallRuntime?.getState().shown);

async function run(mailbox, reopenLan, click) {
  await until('the host can talk to the chat', () => people.host.evaluate(() => window.CodeXRVoiceRuntime.getState().available));
  await until('the guests can hear it, and only that', async () => (await Promise.all([people.lan, people.tunnel].map((page) => page.evaluate(() => {
    const s = window.CodeXRVoiceRuntime.getState();
    const page_ = window.getComputedStyle(document.querySelector('.cxv-row')).display;
    return s.hears && !s.available && page_ === 'none' && window.CodeXRVirtualScreenRuntime.getState().soundRow.join() === 'Mute sound,,';
  })))).every(Boolean));
  await until('the host has the sound, the language and the chat under the screen', async () => (await row(people.host)).join() === 'Mute sound,EN,Claude Code · codexr-demo-lab');
  await pressScreen(people.host, 'codexrScreenLanguage');
  assert.deepEqual([(await row(people.host))[1], await people.host.evaluate(() => window.CodeXRVoiceRuntime.getState().lang)], ['ES', 'es']);
  await pressScreen(people.host, 'codexrScreenLanguage');
  await people.host.evaluate(() => window.CodeXRAnalysisModeRuntime.selectModeOption('agent-flow'));
  await until('everybody is in Agent Flow', async () => (await Promise.all(Object.values(people).map((page) => page.evaluate(() => { const s = window.CodeXRAnalysisModeRuntime.getState(); return !s.transitioning && s.mode === 'agent-flow'; })))).every(Boolean));
  await people.host.waitForFunction(() => { window.CodeXRAgentFlowRuntime.requestSources(); return window.CodeXRAgentFlowRuntime.__testing.state.sources.length > 0; }, null, { timeout: 60000, polling: 1000 });
  await people.host.evaluate(() => window.CodeXRAgentFlowRuntime.openSource(window.CodeXRAgentFlowRuntime.__testing.state.sources[0].id));
  await until('the chat is on every table', async () => (await Promise.all(Object.values(people).map((page) => page.evaluate(() => { const s = window.CodeXRAgentFlowRuntime.getState(); return s.active && s.buildings > 0; })))).every(Boolean));
  // At their own side of the table, so nobody covers the tunnel guest's picture.
  await Promise.all(Object.entries({ host: -4, lan: 4, tunnel: 0 }).map(([name, x]) => people[name].evaluate((at) => { document.getElementById('rig').object3D.position.x = at; }, x)));

  await greetings(reopenLan);
  await click();
  await silence('the greetings of the fourth person end');
  await people.lan.evaluate(() => { document.getElementById('rig').object3D.position.x = 4; });

  let said = await say(mailbox);
  await mailbox.reply(CHAT.id, said.id, WORKING, Date.now(), false);
  await hears('what it says while it works', { host: true, lan: true, tunnel: true });
  await mailbox.reply(CHAT.id, said.id, ANSWER);
  await sleep(6000);
  await everyMouth('its answer sounds, with the mouth, on the three pages');
  await people.host.evaluate(() => { document.getElementById('rig').object3D.position.x = 0; });
  await people.tunnel.evaluate(() => { document.getElementById('rig').object3D.position.x = -4; });
  await sleep(1500);
  await people.host.screenshot({ path: path.join(shots, `${place}-talking-host.png`) });
  await people.host.evaluate(() => { document.getElementById('rig').object3D.position.x = -4; });
  await people.tunnel.evaluate(() => { document.getElementById('rig').object3D.position.x = 0; });
  await people.lan.evaluate(() => window.CodeXRVirtualScreenRuntime.minimize());
  await pressScreen(people.lan);
  await hears('the LAN guest folds the screen away and mutes it there', { host: true, lan: false, tunnel: true });
  await silence('the reading ends');

  said = await say(mailbox);
  await mailbox.reply(CHAT.id, said.id, ANSWER);
  await hears('the guest is still the only one without it', { host: true, lan: false, tunnel: true });
  assert.deepEqual(await screenSound(people.tunnel), [true, false]);
  await pressScreen(people.tunnel);
  await hears('the tunnel guest mutes it on the virtual screen', { host: true, lan: false, tunnel: false });
  await pressScreen(people.lan);
  await hears('and the LAN guest hears it again there', { host: true, lan: true, tunnel: false });
  await people.tunnel.screenshot({ path: path.join(shots, `${place}-muted-tunnel.png`) });
  await silence('the reading ends');

  await pressScreen(people.tunnel);
  await pressScreen(people.host);
  said = await say(mailbox);
  await mailbox.reply(CHAT.id, said.id, ANSWER);
  await hears('muted on the host, the guests hear it all the same', { host: false, lan: true, tunnel: true });
  await people.host.keyboard.press('Escape');
  await sleep(1000);
  assert.ok(Object.values(await listen(1500)).every((person) => !person.mouth), 'Escape on the host cuts the reading for everybody');
  console.log('ok  Escape on the host cuts the reading for everybody');
}

/** #1200, #1203: a browser that wants a click. The one on the page that asks the name is enough; a page opened with none waits, and does not ask for it. */
async function firstClick(made, address) {
  const greeted = (text) => people.host.evaluate((name) => window.__greetings.filter((greeting) => greeting.text.includes(name)).length, text);
  const page = await lanGuest(made, logs, 'click', address, PRIVATE_LAN, 'Hera Syndulla');
  await until('the click that gave the name is enough to be greeted', async () => (await greeted('Hera Syndulla')) === 1, 60000);
  await until('and the greeting sounds there', async () => page.evaluate(() => { const loud = window.__peak > 0.01; window.__peak = 0; return loud; }), 20000);
  const tab = await page.context().newPage();
  await page.close();
  watch(tab, 'click again', logs);
  // Nothing is evaluated in it before the click: for the browser, what Playwright runs is something the person did.
  await tab.addInitScript(() => {
    window.setInterval(() => {
      console.log('PAGE ' + JSON.stringify({ asksName: !!document.getElementById('visitor'), call: !!window.CodeXRAgentCallRuntime?.getState().shown, asksClick: /click anywhere/i.test(document.body?.innerText || ''), loud: window.__peak > 0.01 }));
      window.__peak = 0;
    }, 250);
  });
  const told = [];
  tab.on('console', (message) => { if (message.text().startsWith('PAGE ')) { told.push(JSON.parse(message.text().slice(5))); } });
  await tab.goto(address, { waitUntil: 'load' });
  await until('the page that has had no click is on the call', () => told.at(-1)?.call, 60000);
  await sleep(4000);
  assert.equal(await greeted('Hera Syndulla'), 1, 'it waits');
  assert.ok(told.every((now) => !now.asksName && !now.asksClick && !now.loud), 'the name is asked once, and no click is asked for');
  await tab.screenshot({ path: path.join(shots, `${place}-waiting-for-click.png`) });
  await tab.mouse.click(500, 300);
  await until('greeted with the first click', async () => (await greeted('Hera Syndulla')) === 2, 20000);
  await until('which sounds', () => told.at(-1).loud, 20000);
  await tab.close();
}

(async () => {
  if (!models) { throw new Error('set CODEXR_SPEECH_MODELS (see the top of this file)'); }
  fs.mkdirSync(shots, { recursive: true });
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  writeChat();
  process.env.CODEXR_HOME = home;
  fs.mkdirSync(home, { recursive: true });
  fs.symlinkSync(path.resolve(models), path.join(home, 'speech-models'), 'dir');
  const { AgentVoiceMailbox } = require(path.join(REPO, 'apps', 'vscode-extension', 'out', 'core', 'voice', 'agentVoiceMailbox.js'));
  const mailbox = new AgentVoiceMailbox(path.join(home, 'agent-voice'));
  await mailbox.announce(CHAT);
  const beat = setInterval(() => { void mailbox.announce(CHAT); }, 10000);
  let failed = null;
  const browsers = [];
  try {
    const scene = await openers[place]({ target: demo, kind: 'directory-deep', folder: demo, work, name: 'Paco' });
    browsers.push(...await Promise.all([browser(), browser(), browser(), browser({ sound: 'click' })]));
    people.host = await host(browsers[0], logs, 'host', scene.url);
    people.lan = await lanGuest(browsers[1], logs, 'lan', scene.lan, PRIVATE_LAN);
    people.tunnel = await tunnelGuest(browsers[2], logs, 'tunnel', { ...scene, private: PRIVATE });
    await Promise.all(Object.values(people).map((page) => page.waitForFunction(() => window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().peerId && window.CodeXRVoiceRuntime?.getState().mounted, null, { timeout: 60000 })));
    await run(mailbox, async () => {
      const page = await people.lan.context().newPage();
      await people.lan.close();
      watch(page, 'lan again', logs);
      await page.goto(scene.lan, { waitUntil: 'load' });
      await until('the LAN guest is on the call again', () => onTheCall(page));
      return page;
    }, () => firstClick(browsers[3], scene.lan));
  } catch (error) {
    failed = error;
    for (const [name, page] of Object.entries(people)) {
      console.log(name, JSON.stringify(await page.evaluate(() => [window.CodeXRVoiceRuntime?.getState(), window.CodeXRVirtualScreenRuntime?.getState()]).catch(String)).slice(0, 1500));
      await page.screenshot({ path: path.join(shots, `${place}-failure-${name}.png`) }).catch(() => {});
    }
  }
  clearInterval(beat);
  await Promise.all(browsers.map((made) => made.close()));
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  const errors = logs.filter((entry) => /PAGEERROR|PRIVATE/.test(entry));
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : 'EVERYBODY HEARS IT', '\nlogs and screenshots:', work);
  process.exit(failed || errors.length ? 1 : 0);
})();
