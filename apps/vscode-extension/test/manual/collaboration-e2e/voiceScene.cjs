'use strict';
// A project with an open AI chat and Code-XR's real speech models, for the scripts that speak and listen
// (agent-voice.cjs, room-voice.cjs).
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

module.exports = { openChat, voiceModule };
