'use strict';
/* global window, document -- evaluated in the browser pages through Playwright */
// Voice with a headset on: the person mutes and unmutes themselves with the controller's button and with the one above
// the shared screen, a guest on a desktop hears them only then, and the AI chat gets what they say, holding the button
// or by saying "Code XR", and answers aloud until they mute it there. The headset is headset.cjs's, one after another.
// From apps/vscode-extension, after `npm run compile-tests` and `npm run compile`:
//   node test/manual/collaboration-e2e/vr-voice.cjs [device...]        (headset.cjs: DEVICES)
// $CODEXR_SPEECH_MODELS and $CODEXR_CONTROLLER_MODELS: see the README. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { launch, lanGuest, routeLibs, watch, sleep, until, tapLoudspeakers } = require('./lib.cjs');
const { openers, stopEverything } = require('./openers.cjs');
const { openChat, voiceModule, hearingMicrophone, wav } = require('./voiceScene.cjs');
const { wearHeadset, headset } = require('./headset.cjs');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-vr-voice-'));
const demo = path.join(work, 'demo-lab');
const home = path.join(work, 'home');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const devices = process.argv.length > 2 ? process.argv.slice(2) : ['meta-quest-touch-plus', 'valve-index', 'hands', 'vision-pro'];
const CHAT = { id: 'shared-demo', kind: 'claude-code', label: 'Claude Code · codexr-demo-lab', root: demo };
const LINES = { talk: 'Hola a todos, ahora miro los informes.', call: 'Code equis erre, enséñame los tests del parser.', ask: 'Enséñame los tests del parser.' };
const lines = {};
const logs = [];
let pressed = '';

const say = (page, line) => page.evaluate((url) => window.__mic.say(url), lines[line]);
const microphone = (page) => page.evaluate(() => window.CodeXRRoomVoice.microphone().state);

async function wearing(browser, device, scene, guest, mailbox) {
  console.log(`== ${device}`);
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 700, height: 360 } });
  await routeLibs(context);
  await wearHeadset(context, { device });
  await context.addInitScript(tapLoudspeakers);
  await context.addInitScript(hearingMicrophone);
  await context.addInitScript(() => { try { window.localStorage.setItem('codexr:voice:lang', 'es'); } catch { /* not a page */ } });
  const page = await context.newPage();
  watch(page, device, logs);
  await page.goto(scene.url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().peerId && window.CodeXRRoomVoice && document.querySelector('a-scene').hasLoaded, null, { timeout: 60000 });
  await until('the chat is there', () => page.evaluate(() => window.CodeXRVoiceRuntime.getState().available));
  const vr = headset(page);
  const id = await page.evaluate(() => window.CodeXRCollaborationRuntime.getClient().getState().peerId);
  const heard = async () => {
    await guest.evaluate(() => { window.__peak = 0; });
    await say(page, 'talk');
    await sleep(700);
    return (await guest.evaluate(() => window.__peak)) > 0.01;
  };
  const becomes = async (what, state) => {
    await until(what, async () => (await microphone(page)) === state, 8000);
    await until('  and the guest sees it', async () => (await guest.evaluate((peer) => window.CodeXRRoomVoice.person(peer), id))?.muted === (state === 'off'), 8000);
    await sleep(1200);
    assert.equal(await heard(), state === 'on', `the guest hears them: ${state}`);
    console.log(`ok    and ${state === 'on' ? 'hears' : 'does not hear'} them`);
  };
  /** The button above the shared screen. */
  const screenButton = async (name) => {
    const seen = await vr.aimAt('right', (element) => document.getElementById(element), name);
    await page.evaluate(() => {
      window.__presses = [];
      if (!window.__watching) { window.__watching = true; ['mousedown', 'mouseup', 'click'].forEach((type) => document.addEventListener(type, (event) => { if (event.target.object3D) { window.__presses.push(`${type} ${event.target.id || event.target.className}`); } }, true)); }
    });
    await vr.click('right');
    pressed = `${name} at ${JSON.stringify(seen)}: ${await page.evaluate(() => window.__presses.join(', '))}`;
  };
  const reply = async (said, text) => { await mailbox.reply(CHAT.id, said.id, text); };

  await vr.enter();
  assert.equal(await microphone(page), 'off');
  await screenButton('codexrScreenMic');
  await becomes('the button of the scene opens the microphone', 'on');
  await vr.lookAt(() => document.getElementById('codexrScreenMic'));
  await vr.picture(path.join(shots, `vr-voice-${device}.png`));
  await vr.head({ yaw: 0 });

  await until('the speech model is ready', () => page.evaluate(() => window.CodeXRVoiceRuntime.getState().callable), 60000);
  await sleep(1500);
  await say(page, 'call');
  const called = await until('"Code XR" gives the chat a prompt', () => mailbox.take(CHAT.id), 25000);
  console.log('    ' + called.text);
  assert.match(called.text, /test/i);
  await page.evaluate(() => { window.__peak = 0; });
  await reply(called, 'Los tests del parser pasan. He mirado los tres ficheros y no falta ninguno por revisar. Cuando quieras sigo con los préstamos, que son bastante más largos que estos.');
  await until('its answer sounds in the headset', () => page.evaluate(() => window.__peak > 0.01), 30000);
  await screenButton('codexrScreenSound');
  await until('until it is muted there', async () => { await page.evaluate(() => { window.__peak = 0; }); await sleep(900); return page.evaluate(() => window.__peak < 0.01 && window.CodeXRVirtualScreenRuntime.getState().soundMuted); }, 8000);
  await screenButton('codexrScreenSound');
  // The guest hears it too, and the pauses between its sentences are not the end.
  const quiet = () => guest.evaluate(() => { window.__peak = 0; return new Promise((resolve) => { window.setTimeout(() => resolve(window.__peak < 0.01), 2500); }); });
  await until('the answer ends', quiet, 40000);

  await screenButton('codexrScreenMic');
  await becomes('the button of the scene closes the microphone', 'off');

  const holds = device === 'hands' || device === 'vision-pro' ? null
    : await page.evaluate(() => { const pad = document.getElementById('rightController').components['tracked-controls'].controller.gamepad; return pad.buttons.length > 5 ? 'b-button' : pad.buttons.length > 4 ? 'a-button' : null; });
  if (holds) {
    for (const [side, state] of [['right', 'on'], ['left', 'off']]) {
      // A Touch names those of the left hand X and Y.
      await vr.click(side, side === 'left' && device === 'meta-quest-touch-plus' ? 'y-button' : holds);
      await becomes(`the button of the ${side} controller: ${state}`, state);
    }
  }
  if (holds) { await vr.press('right', holds); } else { await vr.aimAt('right', () => document.getElementById('codexrScreenMic')); await vr.press('right'); }
  await until('kept pressed, it listens for the AI', () => page.evaluate(() => window.CodeXRVoiceRuntime.getState().listening), 8000);
  await sleep(800);
  await say(page, 'ask');
  await sleep(600);
  await vr.release('right', holds || 'trigger');
  const asked = await until('released, the chat gets it', () => mailbox.take(CHAT.id), 25000);
  console.log('    ' + asked.text);
  assert.match(asked.text, /test/i);
  assert.equal(await microphone(page), 'off', 'and the room has not heard it');
  await reply(asked, 'Hecho.');
  await sleep(3000);
  await until('and its answer ends', quiet, 20000);
  await vr.exit();
  await context.close();
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { mailbox, close } = await openChat({ work, demo, home, chat: CHAT });
  const voice = voiceModule('localVoice.js').localVoiceFor({ installRoot: path.resolve(__dirname, '..', '..', '..'), globalStorageDir: home });
  for (const [name, text] of Object.entries(LINES)) { lines[name] = wav(await voice.synthesize(text, 'es')); }
  let failed = null;
  const browsers = [];
  try {
    const scene = await openers.extension({ target: demo, kind: 'directory-deep', folder: demo, work });
    browsers.push(...await Promise.all([launch(), launch()]));
    const newContext = browsers[1].newContext.bind(browsers[1]);
    browsers[1].newContext = async (options) => { const context = await newContext({ ...options, viewport: { width: 500, height: 300 } }); await context.addInitScript(tapLoudspeakers); return context; };
    const guest = await lanGuest(browsers[1], logs, 'lan', scene.lan);
    await guest.waitForFunction(() => window.CodeXRRoomVoice && document.querySelector('a-scene').hasLoaded, null, { timeout: 60000 });
    // Two scenes drawn by the processor leave no time for the sound.
    await guest.evaluate(() => document.querySelector('a-scene').renderer.setAnimationLoop(null));
    for (const device of devices) {
      try { await wearing(browsers[0], device, scene, guest, mailbox); } catch (error) {
        failed = error;
        console.log(`FAILED ${device}: ${error.message}\nlast press: ${pressed}`);
        const page = browsers[0].contexts().at(-1)?.pages()[0];
        console.log(JSON.stringify(await page?.evaluate(() => [window.CodeXRRoomVoice?.microphone(), window.CodeXRVoiceRuntime?.getState()]).catch(String)).slice(0, 1500));
        await page?.screenshot({ path: path.join(shots, `vr-voice-failure-${device}.png`) }).catch(() => {});
        await Promise.all(browsers[0].contexts().map((context) => context.close()));
      }
    }
  } catch (error) { failed = error; }
  close();
  await Promise.all(browsers.map((made) => made.close()));
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  const errors = logs.filter((entry) => /PAGEERROR/.test(entry));
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : 'EVERY HEADSET TALKS', '\nlogs and screenshots:', work);
  process.exit(failed || errors.length ? 1 : 0);
})();
