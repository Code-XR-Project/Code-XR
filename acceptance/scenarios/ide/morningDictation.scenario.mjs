// #951 (epic #941, M11): dictation in the chat composer with the local speech model.
//
// What is real: the Tauri IDE window, its chat, the microphone button and the
// chat.dictate key (Ctrl+Shift+Space), the page's capture code
// (core/voice/dictationCapture.ts: ScriptProcessor blocks, windowed-sinc
// downsampling to 16 kHz, 0.8 s pieces), the shared session, the IPC, the
// main process's speech host and the scene's own speech handlers
// (voiceSpeechBridge.ts: model status from the profile's speech-models folder,
// prepareSpeechAudio, live partials, cleanTranscript).
//
// What is stubbed, and why:
// - The microphone. The container has no sound card and the IDE binary built
//   before this change has no getUserMedia in the workbench on WebKitGTK, so a
//   scripted microphone plays a recorded WAV (written here, speech-like
//   harmonics under a syllable envelope) into the page's real capture code at
//   48 kHz, block by block, in real time.
// - The Whisper engine. huggingface.co is unreachable here, so the model
//   cannot be downloaded; a fake engine (dist/speech/whisperEngine.js in a
//   copy of the install layout) answers words in proportion to the audio it
//   receives and logs what it heard. It appends a Whisper sign-off to the last
//   answer, which the shared cleaner must remove.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, REPO_ROOT, scratchDir } from '../../lib/project.mjs';
import { addLocalModel, clickEl, closeToasts, newChat, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { startMockModel } from '../../fixtures/mockModel.mjs';

const RATE = 48000;
const MODEL_FILES = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'];
const SENTENCES = {
    en: 'Add a unit test for the parser and run the whole suite again',
    es: 'Añade un test unitario para el parser y vuelve a ejecutar la suite',
};
const COMPOSER = '[data-testid="af-chat"] [data-testid="af-input"]';
const BUTTON = '[data-testid="af-chat"] [data-testid="af-dictate"]';

/** 3.6 s of "speech" (harmonics under a syllable envelope) between 0.4 s of room noise, 48 kHz mono. */
function speechLike() {
    const samples = new Float32Array(Math.round(4.4 * RATE));
    let seed = 7;
    const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648 - 0.5) * 0.004; };
    for (let index = 0; index < samples.length; index++) {
        const time = index / RATE;
        const voiced = time > 0.4 && time < 4.0;
        const envelope = voiced ? 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.2 * time) : 0;
        const pitch = 140 + 25 * Math.sin(2 * Math.PI * 0.7 * time);
        samples[index] = noise() + 0.12 * envelope * (Math.sin(2 * Math.PI * pitch * time) + 0.6 * Math.sin(4 * Math.PI * pitch * time) + 0.3 * Math.sin(6 * Math.PI * pitch * time));
    }
    return samples;
}

function writeWav(file, samples) {
    const data = Buffer.alloc(samples.length * 2);
    samples.forEach((value, index) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), index * 2));
    const header = Buffer.alloc(44);
    header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24);
    header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
    fs.writeFileSync(file, Buffer.concat([header, data]));
}

/** The 16-bit mono WAV back as samples (what the scripted microphone plays). */
function readWav(file) {
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    const count = bytes.readUInt32LE(40) / 2;
    return Array.from({ length: count }, (_, index) => bytes.readInt16LE(44 + index * 2) / 32768);
}

/** A fake Whisper engine with the real engine's interface (createTranscriber → transcribe(audio, lang)). */
function fakeEngine(log) {
    return `'use strict';
const fs = require('fs');
const SENTENCES = ${JSON.stringify(SENTENCES)};
exports.createTranscriber = async function () {
    return {
        async transcribe(audio, lang) {
            let peak = 0;
            for (const value of audio) { peak = Math.max(peak, Math.abs(value)); }
            const seconds = audio.length / 16000;
            fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ seconds, lang, peak }) + '\\n');
            if (seconds === 1 && peak === 0) { return ''; }
            const words = (SENTENCES[lang] || SENTENCES.en).split(' ');
            const count = Math.max(1, Math.min(words.length, Math.round(seconds * 3.4)));
            const text = words.slice(0, count).join(' ');
            return count === words.length ? ' ' + text + '. Subtítulos realizados por la comunidad de Amara.org' : ' ' + text;
        },
    };
};
`;
}

/**
 * A copy of the IDE's install layout whose extension folder is the real one but
 * for dist/speech, which holds the fake engine (the real bundle reads a real model).
 */
function installLayout(root, log) {
    const realOut = process.env.CODEXR_IDE_OUT || path.join(REPO_ROOT, 'apps', 'ide', 'out');
    const extension = path.join(REPO_ROOT, 'apps', 'vscode-extension');
    fs.cpSync(realOut, path.join(root, 'apps', 'ide', 'out'), { recursive: true });
    fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'));
    if (fs.existsSync(path.join(REPO_ROOT, 'apps', 'ide', 'node_modules'))) {
        fs.symlinkSync(path.join(REPO_ROOT, 'apps', 'ide', 'node_modules'), path.join(root, 'apps', 'ide', 'node_modules'));
    }
    const fakeExtension = path.join(root, 'apps', 'vscode-extension');
    fs.mkdirSync(path.join(fakeExtension, 'dist', 'speech'), { recursive: true });
    for (const entry of fs.readdirSync(extension)) {
        if (entry !== 'dist') { fs.symlinkSync(path.join(extension, entry), path.join(fakeExtension, entry)); }
    }
    for (const entry of fs.existsSync(path.join(extension, 'dist')) ? fs.readdirSync(path.join(extension, 'dist')) : []) {
        if (entry !== 'speech') { fs.symlinkSync(path.join(extension, 'dist', entry), path.join(fakeExtension, 'dist', entry)); }
    }
    fs.writeFileSync(path.join(fakeExtension, 'dist', 'speech', 'whisperEngine.js'), fakeEngine(log));
    return path.join(root, 'apps', 'ide', 'out');
}

/** The model as localSpeech.ts finds it complete (files + marker), in the profile's core storage. */
function placeModel(profile) {
    const dir = path.join(profile, 'core', 'speech-models', 'onnx-community', 'whisper-small');
    for (const file of MODEL_FILES) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), file.endsWith('.json') ? '{}' : 'fake');
    }
    fs.writeFileSync(path.join(dir, '.complete.json'), JSON.stringify({ id: 'onnx-community/whisper-small', fake: true }));
}

/** Replaces the page's microphone with one that plays `samples` (48 kHz) into the page's own capture code, in real time. */
function installScriptedMicrophone(ide, samples) {
    return ide.exec((list, rate) => {
        const data = Float32Array.from(list);
        window.__mic = { requests: 0, constraints: null, stopped: 0, played: 0, length: data.length / rate };
        class ScriptedContext {
            constructor() { this.sampleRate = rate; this.destination = {}; this.at = 0; this.timer = 0; }
            createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
            createScriptProcessor(size) {
                const context = this;
                const node = {
                    onaudioprocess: null,
                    connect() {
                        context.timer = window.setInterval(() => {
                            const block = new Float32Array(size);
                            block.set(data.subarray(Math.min(context.at, data.length), Math.min(context.at + size, data.length)));
                            context.at += size;
                            window.__mic.played = context.at / rate;
                            node.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } });
                        }, (size / rate) * 1000);
                    },
                    disconnect() { window.clearInterval(context.timer); },
                };
                return node;
            }
            resume() {}
            close() { window.clearInterval(this.timer); }
        }
        Object.defineProperty(window, 'AudioContext', { value: ScriptedContext, configurable: true, writable: true });
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: { getUserMedia: async (constraints) => { window.__mic.requests += 1; window.__mic.constraints = constraints; return { getTracks: () => [{ stop() { window.__mic.stopped += 1; } }] }; } },
        });
        return true;
    }, samples, RATE);
}

/** Ctrl+Shift+Space with real key events (the chat.dictate key). */
async function dictationKey(ide) {
    const actions = [{ type: 'keyDown', value: '' }, { type: 'keyDown', value: '' }, { type: 'keyDown', value: '' }, { type: 'keyUp', value: '' }, { type: 'keyUp', value: '' }, { type: 'keyUp', value: '' }];
    await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'key', id: 'kbd', actions }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
}

function dictationState(ide) {
    return ide.exec((composer, button) => {
        const root = document.querySelector('[data-testid="af-chat"]');
        const mic = document.querySelector(button);
        const panel = root.querySelector('[data-testid="af-dictation"]');
        const card = root.querySelector('[data-testid="af-dictation-consent"]');
        return {
            value: document.querySelector(composer).value,
            pressed: mic?.getAttribute('aria-pressed'),
            label: mic?.getAttribute('aria-label'),
            title: mic?.title,
            phase: panel?.dataset.phase,
            panelVisible: Boolean(panel && !panel.hidden),
            partial: root.querySelector('[data-testid="af-dictation-partial"]')?.textContent ?? '',
            panelText: panel?.innerText.replace(/\s+/g, ' ').trim() ?? '',
            cardVisible: Boolean(card && !card.hidden),
            cardText: card?.innerText.replace(/\s+/g, ' ').trim() ?? '',
            announcer: root.querySelector('[data-testid="af-chat-announcer"]')?.textContent ?? '',
            mic: window.__mic ?? null,
        };
    }, COMPOSER, BUTTON);
}

function engineLog(log) {
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}

export default {
    id: 'ide-morning-dictation',
    title: 'IDE: dictation in the chat composer (microphone button, Ctrl+Shift+Space, live partials, insert at the caret, Esc, model consent)',
    layer: 'ide',
    issues: [951],
    manual: [
        { name: 'Dictate with a real microphone and the real Whisper small model on Windows (WebView2): the system microphone prompt on first use, words appearing while speaking, Spanish and English', why: 'no microphone, no sound card and no huggingface.co access here; the engine is faked and the microphone scripted', issues: [951] },
        { name: 'The same on macOS (WKWebView asks with the app\'s NSMicrophoneUsageDescription) and on Linux with an IDE built from this branch (WebKitGTK media stream setting turned on for the windows)', why: 'the IDE layer runs on Linux only, and the binary here predates the Rust change', issues: [951] },
        { name: 'VS Code: "Code-XR: Dictate Prompt" records in its webview or, where VS Code refuses the microphone, transcribes a WAV file, and inserts the text at the cursor', why: 'the extension command is not driven in a VS Code window here; its session and host are unit-tested', issues: [951] },
        { name: 'A screen reader announces "Dictation started", the inserted text and "Dictation discarded"', why: 'the run checks the status region and the button\'s pressed state, not how NVDA or VoiceOver read them', issues: [951] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-dictation-'));
        const wav = path.join(evidence.dir, 'dictation-sample.wav');
        writeWav(wav, speechLike());
        evidence.note(`The recorded WAV fed to the pipeline: ${path.basename(wav)} (4.4 s, 48 kHz mono, 3.6 s of voiced signal).`);
        const samples = readWav(wav);
        const mock = await context.shared('dictation:mock', async () => {
            const model = await startMockModel({ script: [] });
            return { ...model, close: () => model.close() };
        });

        for (const [theme, lang] of [['dark', 'en'], ['light', 'es']]) {
            const log = path.join(work, `engine-${theme}.log`);
            const out = installLayout(path.join(work, theme), log);
            const profile = path.join(work, `profile-${theme}`);
            fs.mkdirSync(profile, { recursive: true });
            const lab = new DemoProject(scratchDir(`ide-dictation-${theme}`));
            const ide = await IdeDriver.launch({
                folder: lab.root, profile,
                env: { CODEXR_IDE_OUT: out },
                settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': theme, 'chat.dictationLanguage': lang, ...(lang === 'es' ? { locale: 'es' } : {}) },
            });
            try {
                await setWindowSize(ide, 1500, 950).catch(() => undefined);
                await ide.trustFolder(lang === 'es' ? 'Confiar en la carpeta' : 'Trust Folder');
                const agentRef = await addLocalModel(ide, mock, { name: 'Mock coder' });
                await newChat(ide, agentRef);
                await closeToasts(ide).catch(() => undefined);

                const idle = await evidence.check(`${theme}: the composer has a microphone button with a name, a tooltip naming its key, and no panel while idle`, async () => {
                    const state = await dictationState(ide);
                    assert.equal(state.pressed, 'false');
                    assert.match(state.label, lang === 'es' ? /Dictar/ : /Dictate/);
                    assert.match(state.title, /Ctrl\+(?:Shift|Mayús)\+(?:Space|Espacio)/);
                    assert.equal(state.panelVisible, false);
                    return state;
                }, { issues: [951] });
                if (!idle) { continue; }
                await closeToasts(ide).catch(() => undefined);
                await evidence.shot(ide.page(), `dictation-idle-${theme}`, `${theme}: the microphone button beside Send (idle)`, { issues: [951] });

                await evidence.check(`${theme}: without the model, the button offers the scene's consent (size and source) and downloads nothing`, async () => {
                    await clickEl(ide, BUTTON, 'the microphone button');
                    await ide.waitFor(() => !document.querySelector('[data-testid="af-chat"] [data-testid="af-dictation-consent"]')?.hidden, { timeout: 15000, what: 'the consent card' });
                    const state = await dictationState(ide);
                    assert.equal(state.cardVisible, true);
                    assert.match(state.cardText, /250 MB/);
                    assert.match(state.cardText, lang === 'es' ? /Descargar/ : /Download/);
                    assert.match(state.cardText, /huggingface\.co\/onnx-community\/whisper-small/);
                    assert.match(state.cardText, /Whisper small/);
                    assert.equal(fs.existsSync(path.join(profile, 'core', 'speech-models', 'onnx-community', 'whisper-small.partial')), false, 'nothing downloaded before consent');
                    assert.equal(state.mic, null, 'the microphone is not asked for without the model');
                    return state.cardText;
                }, { issues: [951] });
                await closeToasts(ide).catch(() => undefined);
                await evidence.shot(ide.page(), `dictation-model-missing-${theme}`, `${theme}: the model is missing, so the composer offers the one-time download with its size and source`, { issues: [951] });
                await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-dictation-consent"] .ui-button.is-ghost', 'Not now');

                placeModel(profile);
                await installScriptedMicrophone(ide, samples);
                await ide.exec((composer) => { const input = document.querySelector(composer); input.focus(); input.value = ''; return true; }, COMPOSER);

                await evidence.check(`${theme}: Ctrl+Shift+Space starts dictation: the microphone is asked for (audio only), the button shows pressed and the words appear while speaking`, async () => {
                    await dictationKey(ide);
                    await ide.waitFor(() => document.querySelector('[data-testid="af-chat"] [data-testid="af-dictate"]')?.getAttribute('aria-pressed') === 'true', { timeout: 15000, what: 'recording' });
                    await ide.waitFor(() => (document.querySelector('[data-testid="af-chat"] [data-testid="af-dictation-partial"]')?.textContent ?? '').split(' ').length >= 3, { timeout: 20000, interval: 200, what: 'live partial text' });
                    const state = await dictationState(ide);
                    assert.equal(state.pressed, 'true');
                    assert.equal(state.mic.requests, 1);
                    assert.equal(state.mic.constraints.audio.channelCount, 1);
                    assert.equal(state.mic.constraints.video, undefined);
                    assert.ok(SENTENCES[lang].startsWith(state.partial), state.partial);
                    assert.equal(state.value, '', 'nothing is inserted while speaking');
                    return state;
                }, { issues: [951] });
                await closeToasts(ide).catch(() => undefined);
                await evidence.shot(ide.page(), `dictation-recording-${theme}`, `${theme}: recording, with the words heard so far under the message box`, { issues: [951] });

                await evidence.check(`${theme}: Ctrl+Shift+Space again stops; the cleaned text goes in at the caret (no Whisper sign-off) and the button is released`, async () => {
                    // The person stops once the recording has been said.
                    await ide.waitFor(() => window.__mic.played >= window.__mic.length, { timeout: 20000, interval: 100, what: 'the WAV to play out' });
                    await dictationKey(ide);
                    await ide.waitFor((composer) => document.querySelector(composer).value.length > 0, { args: [COMPOSER], timeout: 30000, what: 'the inserted text' });
                    const state = await dictationState(ide);
                    assert.equal(state.value, `${SENTENCES[lang]}.`);
                    assert.doesNotMatch(state.value, /Amara/);
                    assert.equal(state.pressed, 'false');
                    assert.ok(state.mic.stopped >= 1, 'the microphone track was stopped');
                    return state.value;
                }, { issues: [951] });
                await closeToasts(ide).catch(() => undefined);
                await evidence.shot(ide.page(), `dictation-inserted-${theme}`, `${theme}: the dictated text inserted in the composer`, { issues: [951] });

                await evidence.check(`${theme}: the engine heard the trimmed, normalised speech in the chosen language (${lang})`, async () => {
                    const heard = engineLog(log).filter((entry) => !(entry.seconds === 1 && entry.peak === 0));
                    assert.ok(heard.length >= 2, `partials and the final: ${JSON.stringify(heard)}`);
                    const final = heard.at(-1);
                    assert.equal(final.lang, lang);
                    assert.ok(final.seconds > 3.3 && final.seconds < 4.4, `speech trimmed to about 3.6 s plus margins, got ${final.seconds}`);
                    assert.ok(final.peak > 0.85, `peak normalised, got ${final.peak}`);
                    return heard;
                }, { issues: [951] });

                await evidence.check(`${theme}: Esc while dictating discards: nothing is inserted and the session ends`, async () => {
                    await installScriptedMicrophone(ide, samples);
                    await ide.exec((composer) => { const input = document.querySelector(composer); input.focus(); input.setSelectionRange(input.value.length, input.value.length); return true; }, COMPOSER);
                    const before = (await dictationState(ide)).value;
                    await clickEl(ide, BUTTON, 'the microphone button');
                    await ide.waitFor(() => (document.querySelector('[data-testid="af-chat"] [data-testid="af-dictation-partial"]')?.textContent ?? '').length > 0, { timeout: 20000, what: 'live partial text' });
                    await ide.exec((composer) => { document.querySelector(composer).focus(); return true; }, COMPOSER);
                    await ide.keys('Escape');
                    await sleep(4000);
                    const state = await dictationState(ide);
                    assert.equal(state.value, before);
                    assert.equal(state.pressed, 'false');
                    assert.notEqual(state.phase, 'recording');
                    return state;
                }, { issues: [951] });
            } finally {
                await ide.close();
            }
        }
    },
};
