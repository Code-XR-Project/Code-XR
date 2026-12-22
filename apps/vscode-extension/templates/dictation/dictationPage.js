/* global acquireVsCodeApi, CodeXRDictation */
// #951: the "Code-XR: Dictate Prompt" webview (src/features/ai-agents/commands/
// dictatePromptCommand.ts). The session, the microphone capture and the WAV
// reader are the shared modules of core/voice (dist/webview/dictation.js,
// window.CodeXRDictation), the same ones the Code-XR IDE's chat dictation runs;
// this script only draws them. Speech messages go to the extension host, which
// answers with the scene's own speech handlers (the local speech model, #1175).
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const lib = CodeXRDictation;
  const app = document.getElementById('app');
  const strings = JSON.parse(document.getElementById('strings').textContent);
  const lang = app.dataset.lang === 'es' ? 'es' : 'en';

  function format(text, values) {
    return String(text).replace(/\{(\w+)\}/g, function (all, key) { return values && values[key] !== undefined ? String(values[key]) : all; });
  }
  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) { element.className = className; }
    if (text !== undefined) { element.textContent = text; }
    return element;
  }

  const intro = node('p', 'intro', strings.intro);
  const status = node('p', 'status');
  status.setAttribute('role', 'status');
  const partial = node('p', 'partial');
  const card = node('section', 'card');
  const cardTitle = node('h2', '', strings.modelTitle);
  const cardBody = node('p', 'muted');
  const download = node('button', 'primary', strings.download);
  const notNow = node('button', 'secondary', strings.notNow);
  const cardActions = node('div', 'actions');
  cardActions.append(download, notNow);
  card.append(cardTitle, cardBody, cardActions);
  const toggle = node('button', 'primary', strings.start);
  toggle.setAttribute('aria-pressed', 'false');
  const discard = node('button', 'secondary', strings.discard);
  const wav = node('button', 'secondary', strings.wav);
  const actions = node('div', 'actions');
  actions.append(toggle, discard, wav);
  const hint = node('p', 'muted hint', strings.hint);
  app.append(intro, actions, status, partial, card, hint);

  const microphone = lib.createMicrophoneAudio(window);
  let source = microphone;
  let wavTimer = 0;
  let notice = '';
  const timers = { set: function (callback, ms) { return window.setTimeout(callback, ms); }, clear: function (handle) { window.clearTimeout(handle); } };
  const audio = {
    start: function (onPiece) { return source.start(onPiece); },
    stop: function () { return source.stop(); },
    abort: function () { window.clearTimeout(wavTimer); source.abort(); },
  };
  const listeners = new Set();
  window.addEventListener('message', function (event) {
    const data = event.data || {};
    if (data.kind === 'speech') { listeners.forEach(function (listener) { listener(data.message); }); }
    if (data.kind === 'start' && session.snapshot.phase === 'idle') { useMicrophone(); session.start(); }
    if (data.kind === 'wav') { playWav(data.base64); }
  });
  const session = lib.createDictationSession({
    transport: {
      send: function (message) { vscode.postMessage({ kind: 'speech', message: message }); },
      onMessage: function (listener) { listeners.add(listener); return function () { listeners.delete(listener); }; },
    },
    audio: audio,
    timers: timers,
    lang: function () { return lang; },
    onChange: render,
    onText: function (text) { vscode.postMessage({ kind: 'text', text: text }); },
  });

  function problem(snapshot) {
    return format(strings.errors[snapshot.problem] || strings.errors.failed, { detail: snapshot.detail || '—' });
  }

  function render(snapshot) {
    const phase = snapshot.phase;
    const recording = phase === 'recording';
    toggle.textContent = recording ? strings.stop : strings.start;
    toggle.setAttribute('aria-pressed', String(recording));
    toggle.disabled = phase === 'checking' || phase === 'transcribing' || phase === 'downloading';
    discard.disabled = !(recording || phase === 'transcribing' || phase === 'checking');
    wav.disabled = phase !== 'idle';
    card.hidden = phase !== 'needs-model' && phase !== 'downloading';
    if (!card.hidden) {
      const model = snapshot.model || {};
      const body = format(strings.modelBody, { model: model.label || 'Parakeet', size: model.megabytes || '—', source: model.source || 'huggingface.co' });
      cardBody.textContent = snapshot.problem === 'download-failed' ? problem(snapshot) + ' ' + body : body;
      const progress = snapshot.download;
      const percent = progress && progress.total > 0 ? Math.min(99, Math.floor((progress.received / progress.total) * 100)) : 0;
      download.textContent = phase === 'downloading' ? format(strings.downloading, { percent: percent }) : strings.download;
      download.disabled = phase === 'downloading';
    }
    if (phase === 'idle' && snapshot.problem) { notice = problem(snapshot); } else if (phase === 'idle' && snapshot.modelJustReady) { notice = strings.ready; } else if (phase !== 'idle') { notice = ''; }
    status.textContent = recording ? strings.listening : phase === 'checking' ? strings.checking : phase === 'transcribing' ? strings.transcribing : notice;
    partial.textContent = recording ? snapshot.partial : '';
    document.body.dataset.phase = phase;
  }

  function useMicrophone() { window.clearTimeout(wavTimer); source = microphone; }

  function playWav(base64) {
    if (session.snapshot.phase !== 'idle') { return; }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) { bytes[index] = binary.charCodeAt(index); }
    const decoded = lib.decodeWav(bytes);
    if (!decoded) { notice = strings.errors['bad-wav']; status.textContent = notice; return; }
    const samples = lib.downsampleTo16k(decoded.samples, decoded.rate);
    source = lib.createRecordedAudio(samples, timers);
    session.start();
    // The recording "ends" when the file does: stop then, as a person would.
    const waitForRecording = function () {
      if (session.snapshot.phase === 'recording') {
        wavTimer = window.setTimeout(function () { session.stop(); source = microphone; }, (samples.length / 16000) * 1000 + 200);
      } else if (session.snapshot.phase === 'checking') {
        wavTimer = window.setTimeout(waitForRecording, 100);
      } else {
        source = microphone;
      }
    };
    waitForRecording();
  }

  toggle.addEventListener('click', function () {
    if (session.snapshot.phase === 'idle') { useMicrophone(); }
    session.toggle();
  });
  discard.addEventListener('click', function () { session.discard(); });
  wav.addEventListener('click', function () { vscode.postMessage({ kind: 'pickWav' }); });
  download.addEventListener('click', function () { session.acceptDownload(); });
  notNow.addEventListener('click', function () { session.discard(); });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { session.discard(); }
  });
  render(session.snapshot);
  useMicrophone();
  session.start();
}());
