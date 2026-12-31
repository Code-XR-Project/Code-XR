'use strict';
/* global window, navigator -- evaluated in the browser pages through Playwright */
// A project with an open AI chat and Code-XR's real speech models, for the scripts that speak and listen
// (agent-voice.cjs, room-voice.cjs, vr-voice.cjs).
const fs = require('node:fs'); const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { writeChat } = require('./lib.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const voiceModule = (name) => require(path.join(REPO, 'apps', 'vscode-extension', 'out', 'core', 'voice', name));

/** Writes the demo project and its chat, which takes sentences until `close()`. */
async function openChat({ work, demo, home, chat }) {
  const models = process.env.CODEXR_SPEECH_MODELS;
  if (!models) { throw new Error('set CODEXR_SPEECH_MODELS (see the README of this folder)'); }
  const { createDemoLab } = await import(pathToFileURL(path.join(REPO, 'acceptance', 'fixtures', 'createDemoLab.mjs')).href);
  createDemoLab(demo, { force: true });
  writeChat(work, demo, chat.id);
  process.env.CODEXR_HOME = home;
  fs.mkdirSync(home, { recursive: true });
  fs.symlinkSync(path.resolve(models), path.join(home, 'speech-models'), 'dir');
  const { AgentVoiceMailbox } = voiceModule('agentVoiceMailbox.js');
  const mailbox = new AgentVoiceMailbox(path.join(home, 'agent-voice'));
  await mailbox.announce(chat);
  const beat = setInterval(() => { void mailbox.announce(chat); }, 10000);
  return { mailbox, close: () => clearInterval(beat) };
}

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

module.exports = { openChat, voiceModule, hearingMicrophone, wav };
