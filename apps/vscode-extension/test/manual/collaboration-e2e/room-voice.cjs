'use strict';
/* global window, document, navigator -- evaluated in the browser pages through Playwright */
// #367, #1227: the people of a room talk to each other, and the host gives the AI a prompt by saying "Code XR". The
// host, a guest on the LAN and one through the stand-in tunnel; each page's microphone hears a real voice (Code-XR's
// own, made here) and, when asked, what its own loudspeakers play, with none of the echo cancelling of a real browser.
// From apps/vscode-extension, after `npm run compile-tests` and `npm run compile`:
//   node test/manual/collaboration-e2e/room-voice.cjs
// $CODEXR_SPEECH_MODELS: a speech-models folder with both models downloaded. Screenshots: $SHARED_SHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { launch, host, lanGuest, tunnelGuest, sleep, until, tapLoudspeakers, ctl } = require('./lib.cjs');
const { openers, stopEverything } = require('./openers.cjs');
const { openChat, voiceModule } = require('./voiceScene.cjs');
const { emulateHeadset, exitHeadset } = require('../../helpers/headsetEmulation.cjs');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-room-voice-'));
const demo = path.join(work, 'demo-lab');
const home = path.join(work, 'home');
const shots = process.env.SHARED_SHOT_DIR || path.join(work, 'shots');
const CHAT = { id: 'shared-demo', kind: 'claude-code', label: 'Claude Code · codexr-demo-lab', root: demo };
const LINES = {
  talk: 'Hola a todos, he terminado la parte de los préstamos y ahora miro los informes.',
  call: 'Code equis erre, enséñame los tests del parser.',
  more: 'Y dime cuál es el más lento.',
};
const logs = [];
const people = {};
const lines = {};

/** A microphone that hears what it is told: `__mic.say(line)`, and `__mic.echo(gain)`, its own loudspeakers a fifth of a second later. */
function hearingMicrophone() {
  let context = null;
  let room = null;
  let echo = null;
  const speakers = new Set();
  const connect = window.AudioNode.prototype.connect;
  const listenTo = (stream) => { if (context) { connect.call(context.createMediaStreamSource(stream), echo); } };
  window.AudioNode.prototype.connect = function (to, ...rest) {
    if (to === this.context.destination) {
      const copy = this.context.createMediaStreamDestination();
      connect.call(this, copy);
      speakers.add(copy.stream);
      listenTo(copy.stream);
    }
    return connect.call(this, to, ...rest);
  };
  const ready = () => {
    if (context) { return; }
    context = new window.AudioContext();
    room = context.createGain();
    echo = context.createDelay(1);
    echo.delayTime.value = 0.2;
    window.__mic.echoGain = context.createGain();
    window.__mic.echoGain.gain.value = 0;
    connect.call(connect.call(echo, window.__mic.echoGain), room);
    speakers.forEach(listenTo);
  };
  window.__mic = {
    /** Gives `to` what this page's loudspeakers play, a tenth of a second at a time. */
    loudspeakers(to) {
      ready();
      const tap = context.createScriptProcessor(4096, 1, 1);
      tap.onaudioprocess = (event) => { to(Array.from(event.inputBuffer.getChannelData(0), (sample) => Math.round(sample * 32767)), context.sampleRate); };
      speakers.forEach((stream) => { connect.call(context.createMediaStreamSource(stream), tap); });
      connect.call(tap, context.destination);
    },
    /** What another device of the same real room plays, into this microphone. */
    hears(samples, rate, gain) {
      ready();
      const buffer = context.createBuffer(1, samples.length, rate);
      buffer.getChannelData(0).set(samples.map((sample) => sample / 32767 * gain));
      const source = context.createBufferSource();
      source.buffer = buffer;
      connect.call(source, room);
      window.__mic.heardTo = Math.max(window.__mic.heardTo || 0, context.currentTime + 0.05);
      source.start(window.__mic.heardTo);
      window.__mic.heardTo += buffer.duration;
    },
    async say(url) {
      ready();
      const audio = await context.decodeAudioData(await (await window.fetch(url)).arrayBuffer());
      const samples = audio.getChannelData(0);
      const source = context.createBufferSource();
      source.buffer = audio;
      connect.call(source, room);
      source.start();
      window.__saidAt = Date.now() + samples.findIndex((sample) => Math.abs(sample) > 0.05) / audio.sampleRate * 1000;
      return new Promise((resolve) => { source.onended = resolve; });
    },
    echo(gain) { ready(); window.__mic.echoGain.gain.value = gain; },
  };
  navigator.mediaDevices.getUserMedia = async () => {
    ready();
    const out = context.createMediaStreamDestination();
    connect.call(room, out);
    return out.stream;
  };
  // When this page began to sound, since somebody set it to 0.
  window.setInterval(() => { if (window.__level > 0.01) { window.__soundedAt ||= Date.now(); } }, 10);
}

/** 16-bit mono WAV as a data: address. */
function wav({ audio, sampleRate }) {
  const samples = voiceModule('speechProtocol.js').float32ToPcm16(audio);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + samples.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(samples.length, 40);
  return 'data:audio/wav;base64,' + Buffer.concat([header, Buffer.from(samples)]).toString('base64');
}

async function browser() {
  const made = await launch();
  const newContext = made.newContext.bind(made);
  made.newContext = async (options) => {
    const context = await newContext(options);
    await context.addInitScript(tapLoudspeakers);
    await context.addInitScript(hearingMicrophone);
    await context.addInitScript(() => { try { window.localStorage.setItem('codexr:voice:lang', 'es'); } catch { /* not a page */ } });
    return context;
  };
  return made;
}

const say = (name, line) => people[name].evaluate((url) => window.__mic.say(url), lines[line]);
const micState = (name) => people[name].evaluate(() => window.CodeXRRoomVoice.microphone().state);
const peerId = (name) => people[name].evaluate(() => window.CodeXRCollaborationRuntime.getClient().getState().peerId);
const seenBy = (name, id) => people[name].evaluate((peer) => window.CodeXRRoomVoice.person(peer), id);
const ear = (name, call, id, value) => people[name].evaluate(([method, peer, to]) => window.CodeXRRoomVoice[method](peer, to), [call, id, value]);
const signLight = (name) => people[name].evaluate(() => Number(document.querySelector('[data-codexr-voice="prompt-sign"]').style.opacity || 0));

/** While `name` says a line: the loudest each page plays, from `after` ms on. */
async function heardWhile(name, line, after = 0) {
  const listen = () => Promise.all(Object.values(people).map((page) => page.evaluate(() => { window.__peak = 0; window.__soundedAt = 0; })));
  await listen();
  const said = say(name, line);
  if (after) { await sleep(after); await listen(); }
  await said;
  await sleep(700);
  return Object.fromEntries(await Promise.all(Object.entries(people).map(async ([who, page]) => [who, await page.evaluate(() => window.__peak)])));
}
async function hears(what, name, line, expected, after) {
  const peaks = await heardWhile(name, line, after);
  Object.entries(expected).forEach(([who, sound]) => assert.equal(peaks[who] > 0.01, sound, `${what}: ${who} ${JSON.stringify(peaks)}`));
  console.log('ok  ' + what, JSON.stringify(Object.fromEntries(Object.entries(peaks).map(([who, peak]) => [who, Number(peak.toFixed(3))]))));
  return peaks;
}
/** Three scenes drawn by the processor leave no time for anything else, which no computer with a graphics card suffers: drawn only for the pictures. */
const draw = (on) => Promise.all(Object.values(people).map((page) => page.evaluate((drawn) => { const scene = document.querySelector('a-scene'); scene.renderer.setAnimationLoop(drawn ? scene.render : null); }, on)));
async function picture(name, file) {
  await draw(true);
  await people[name].screenshot({ path: path.join(shots, file) });
  await draw(false);
}
async function open(name) {
  // As a person does: the button of the page.
  await people[name].click('[data-codexr-voice="mic"]');
  await until(`${name} opens the microphone`, async () => (await micState(name)) === 'on');
}

async function talk(ids) {
  await until('everybody arrives muted, with the button in the page', async () => (await Promise.all(Object.keys(people).map(async (name) => (await micState(name)) === 'off' && people[name].isVisible('[data-codexr-voice="mic"]')))).every(Boolean));
  await open('lan');
  await until('the others see who can be heard', async () => !(await seenBy('host', ids.lan)).muted && (await seenBy('host', ids.tunnel)).muted);
  await sleep(1500);
  await hears('the LAN guest talks and the others hear it', 'lan', 'talk', { host: true, tunnel: true, lan: false });
  await sleep(1000);
  const full = await hears('and again', 'lan', 'talk', { host: true, tunnel: true });
  const spoke = await people.lan.evaluate(() => window.__saidAt);
  const delays = await Promise.all(['host', 'tunnel'].map((name) => people[name].evaluate((at) => window.__soundedAt - at, spoke)));
  console.log(`    from the mouth to the ears: ${delays.map((ms) => Math.round(ms) + ' ms').join(' on this network, ')} through the tunnel (80 ms each way)`);
  assert.ok(delays.every((ms) => ms > 0 && ms < 700), 'it is a conversation');
  await open('tunnel');
  await hears('and the tunnel guest', 'tunnel', 'talk', { host: true, lan: true, tunnel: false });

  const aiVoice = (enabled) => Promise.all(Object.values(people).map((page) => page.evaluate((on) => window.CodeXRVoiceRuntime.__testing.onHostPreferences({ voice: { enabled: on } }), enabled)));
  await aiVoice(false);
  await hears('with "Talk to your AI chat" off, people still hear each other (#1445)', 'lan', 'talk', { host: true, tunnel: true });
  await aiVoice(true);

  await ear('host', 'setVolume', ids.lan, 0.25);
  const low = await hears('the host turns the LAN guest down', 'lan', 'talk', { host: true, tunnel: true });
  assert.ok(low.host < full.host * 0.45, `${low.host} against ${full.host}`);
  await ear('host', 'setVolume', ids.lan, 1);
  await ear('host', 'setSilenced', ids.lan, true);
  await hears('and silences them, only for the host', 'lan', 'talk', { host: false, tunnel: true });
  await ear('host', 'setSilenced', ids.lan, false);

  const both = Promise.all([say('lan', 'talk'), say('tunnel', 'talk')]);
  await until('two at once', async () => { const [one, other] = await Promise.all([seenBy('host', ids.lan), seenBy('host', ids.tunnel)]); return one.speaking && other.speaking; }, 6000);
  await picture('host', 'room-voice-two-talking.png');
  await both;
}

async function prompts(ids, mailbox) {
  await people.host.keyboard.press('m');
  await until('M opens the microphone of the host', async () => (await micState('host')) === 'on');
  await until('the speech model is ready', () => people.host.evaluate(() => window.CodeXRVoiceRuntime.getState().callable), 60000);
  await sleep(1500);
  await hears('the host talks to the room', 'host', 'talk', { lan: true, tunnel: true });
  await sleep(4000);
  assert.equal(await mailbox.take(CHAT.id), null, 'which is not for the AI');

  const said = say('host', 'breath');
  await until('"Code XR": the sign is lit', async () => (await signLight('host')) > 0.5, 15000);
  assert.equal(await micState('host'), 'prompt');
  await until('the guests are told, with no sign of their own', async () => (await seenBy('lan', ids.host)).prompting && (await signLight('lan')) === 0, 3000);
  await picture('host', 'room-voice-prompt-host.png');
  await picture('lan', 'room-voice-prompt-guest.png');
  await said;
  const heard = await until('two seconds of silence send it', () => mailbox.take(CHAT.id), 20000);
  console.log('    ' + heard.text);
  assert.match(heard.text, /test/i);
  // The model writes the last words in many ways, "dime" in one.
  assert.match(heard.text, /dime/i, 'what was said after a breath is in it');
  assert.doesNotMatch(heard.text, /\bXR\b|equis/i);
  await until('and the sign goes out', async () => (await signLight('host')) === 0 && (await micState('host')) === 'on', 5000);
  await mailbox.reply(CHAT.id, heard.id, 'Hecho.');
  await sleep(4000);

  // Only the host's own voice: not a guest's, not even through the host's loudspeakers.
  await hears('a guest says "Code XR"', 'lan', 'call', { host: true, tunnel: true });
  await people.host.evaluate(() => window.__mic.echo(0.5));
  for (const name of ['tunnel', 'lan']) { await say(name, 'call'); }
  await sleep(5000);
  assert.equal(await mailbox.take(CHAT.id), null);
  assert.equal(await signLight('host'), 0);
  console.log('ok  and nothing reaches the AI, with the host\'s loudspeakers in their own microphone');
  // The first second is the browser's echo cancelling's, which there is none of here.
  await hears('nobody goes on hearing themselves back', 'lan', 'talk', { host: true, lan: false }, 2500);
  await say('host', 'call');
  const again = await until('while the host still can, loudspeakers and all', () => mailbox.take(CHAT.id), 20000);
  console.log('    ' + again.text);
  await mailbox.reply(CHAT.id, again.id, 'Hecho.');
  await people.host.evaluate(() => window.__mic.echo(0));
  await sleep(4000);
}

async function inHeadset(mailbox) {
  await emulateHeadset(people.host);
  await people.host.evaluate(() => { document.querySelector('[camera]').object3D.position.y = 1.6; });
  const said = say('host', 'call');
  await until('in a headset, the ring around the person', () => people.host.evaluate(() => { const ring = document.querySelector('a-scene').object3D.getObjectByName('codexr-prompt-sign'); return !!ring?.visible && ring.material.opacity > 0.5; }), 15000);
  await people.host.screenshot({ path: path.join(shots, 'room-voice-prompt-headset.png') });
  await said;
  await until('the prompt is sent from the headset', () => mailbox.take(CHAT.id), 20000);
  // It draws again when it leaves, which takes the sound of this check its time.
  await exitHeadset(people.host);
  await draw(false);
}

/** The LAN guest beside the host's computer, whose loudspeakers their microphone hears louder than they sound. */
async function inOneRoom(ids) {
  await people.host.exposeFunction('__toGuest', (samples, rate) => people.lan.evaluate(([heard, at]) => window.__mic.hears(heard, at, 1.3), [samples, rate]).catch(() => {}));
  await people.host.evaluate(() => window.__mic.loudspeakers(window.__toGuest));
  await people.host.evaluate(() => { window.__peak = 0; });
  let talking = true;
  const talk_ = (async () => { while (talking) { await say('lan', 'talk'); } })();
  const began = Date.now();
  await until('the voice that comes back from the host\'s loudspeakers is cut', async () => (await seenBy('lan', ids.host)).sameRoom, 15000);
  console.log(`    after ${((Date.now() - began) / 1000).toFixed(1)} s, at most ${(await people.host.evaluate(() => window.__peak)).toFixed(2)} loud`);
  await until('only the host is in that room, once everybody was tried', async () => (await seenBy('lan', ids.host)).sameRoom && !(await seenBy('lan', ids.tunnel)).sameRoom && (await people.lan.evaluate(() => document.body.innerText)).includes('misma habitación'), 40000);
  talking = false;
  await talk_;
  await sleep(3000);
  await hears('they do not sound in each other, the tunnel guest hears both', 'lan', 'talk', { host: false, tunnel: true });
  await hears('and the other way round', 'host', 'talk', { lan: false, tunnel: true });
}

async function leaving(ids) {
  await people.lan.keyboard.press('m');
  await until('the LAN guest mutes', async () => (await seenBy('host', ids.lan)).muted);
  await hears('and is not heard', 'lan', 'talk', { host: false, tunnel: false });
  assert.equal((await ctl('/kick?id=' + ids.tunnel)).removed, true);
  await sleep(1000);
  await hears('nor is somebody expelled', 'tunnel', 'talk', { host: false, lan: false });
}

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const { mailbox, close } = await openChat({ work, demo, home, chat: CHAT });
  const voice = voiceModule('localVoice.js').localVoiceFor({ installRoot: path.resolve(__dirname, '..', '..', '..'), globalStorageDir: home });
  const spoken = {};
  for (const [name, text] of Object.entries(LINES)) { lines[name] = wav(spoken[name] = await voice.synthesize(text, 'es')); }
  // The breath is part of the sound: a timer in a busy page made it longer than the two seconds that end a prompt.
  const { sampleRate } = spoken.call;
  const breath = new Float32Array(spoken.call.audio.length + Math.round(sampleRate * 0.9) + spoken.more.audio.length);
  breath.set(spoken.call.audio);
  breath.set(spoken.more.audio, breath.length - spoken.more.audio.length);
  lines.breath = wav({ audio: breath, sampleRate });
  let failed = null;
  const browsers = [];
  try {
    const scene = await openers.extension({ target: demo, kind: 'directory-deep', folder: demo, work });
    browsers.push(...await Promise.all([browser(), browser(), browser()]));
    people.host = await host(browsers[0], logs, 'host', scene.url);
    people.lan = await lanGuest(browsers[1], logs, 'lan', scene.lan);
    people.tunnel = await tunnelGuest(browsers[2], logs, 'tunnel', scene);
    await Promise.all(Object.values(people).map((page) => page.waitForFunction(() => window.CodeXRCollaborationRuntime?.getClient?.()?.getState?.().peerId && window.CodeXRRoomVoice, null, { timeout: 60000 })));
    await until('the host can talk to the chat', () => people.host.evaluate(() => window.CodeXRVoiceRuntime.getState().available));
    const ids = { host: await peerId('host'), lan: await peerId('lan'), tunnel: await peerId('tunnel') };
    // In front of the host, who sees their names.
    await Promise.all(Object.entries({ lan: -1.2, tunnel: 1.2 }).map(([name, x]) => people[name].evaluate((at) => { const rig = document.getElementById('rig').object3D.position; rig.x = at; rig.z -= 2.5; }, x)));
    await sleep(2000);
    await draw(false);
    await talk(ids);
    await prompts(ids, mailbox);
    await inHeadset(mailbox);
    await inOneRoom(ids);
    await leaving(ids);
  } catch (error) {
    failed = error;
    for (const [name, page] of Object.entries(people)) {
      console.log(name, JSON.stringify(await page.evaluate(() => [window.CodeXRRoomVoice?.microphone(), window.CodeXRVoiceRuntime?.getState()]).catch(String)).slice(0, 1500));
      await page.screenshot({ path: path.join(shots, `room-voice-failure-${name}.png`) }).catch(() => {});
    }
  }
  close();
  await Promise.all(browsers.map((made) => made.close()));
  stopEverything();
  fs.writeFileSync(path.join(work, 'pages.log'), logs.join('\n'));
  // The headset is emulated without its reference spaces.
  const errors = logs.filter((entry) => /PAGEERROR/.test(entry) && !/requestReferenceSpace/.test(entry));
  if (errors.length) { console.log(errors.slice(0, 10).join('\n')); }
  console.log(failed ? 'FAILED ' + (failed.stack || failed) : 'EVERYBODY TALKS', '\nlogs and screenshots:', work);
  process.exit(failed || errors.length ? 1 : 0);
})();
