/**
 * The video call with the AI (#1165), as a person sees it: the Agent Flow
 * harness page plus the real virtual screen, avatar, voice and agent-call
 * runtimes, in Playwright Chromium. The chat and the host's voice are stand-ins
 * (window.CodeXRAgentVoiceHost / CodeXRVoiceOutputHost, as in the voice
 * harness); the sound is real Web Audio, so the mouth follows a real loudness.
 *
 *   node test/runners/run-agent-call-harness.cjs              run the checks
 *   node test/runners/run-agent-call-harness.cjs --shots DIR  also write screenshots into DIR
 *   node test/runners/run-agent-call-harness.cjs --frames DIR write the frames of a short demo into DIR
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { startStaticServer } = require('../helpers/staticHttpServer.cjs');
const { buildAssembledRuntimes } = require('../manual/buildAssembledRuntimes.cjs');
const { launchHarnessChromium, VENDOR } = require('../helpers/harnessBrowser.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const option = (name) => { const at = process.argv.indexOf(name); return at > 0 ? path.resolve(process.argv[at + 1]) : null; };
const shotsDir = option('--shots');
const framesDir = option('--frames');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The open chat, the host's voice, a microphone and a screen to share, before any page script runs. */
function installStandIns() {
    window.__CODEXR_VIRTUAL_SCREEN_CONFIG__ = {
        enabled: true, broadcastEnabled: false, sceneSelector: '#scene', followAnchorSelector: '#rig',
        collisionEnabled: false, anchoredPosition: { x: 0, y: 4.2, z: -22 }, anchoredRotation: { x: -12, y: 0, z: 0 },
    };
    const agent = { id: 'chat-1', kind: 'claude-code', label: 'Claude Code · demo-lab' };
    const chat = { agents: [agent], answer: null };
    window.__chat = chat;
    window.CodeXRAgentVoiceHost = {
        status: (request) => {
            const result = { requestId: request.requestId, ok: true, agents: chat.agents };
            if (request.agentId && chat.answer) { result.replies = [{ text: chat.answer, at: Date.now(), final: true }]; chat.answer = null; }
            return result;
        },
        send: (request) => ({ requestId: request.requestId, ok: true, agent, utteranceId: 'u1', at: Date.now() }),
    };
    // Four seconds of syllables: a tone that swells and falls about four times a second.
    const samples = new Int16Array(22050 * 4);
    for (let i = 0; i < samples.length; i++) {
        const t = i / 22050;
        samples[i] = Math.sin(t * 2 * Math.PI * 180) * Math.max(0, Math.sin(t * 2 * Math.PI * 2.1)) ** 0.7 * 14000;
    }
    let binary = '';
    new Uint8Array(samples.buffer).forEach((byte) => { binary += String.fromCharCode(byte); });
    const pcm = btoa(binary);
    window.CodeXRVoiceOutputHost = { status: () => ({ state: 'ready' }), download: () => ({ state: 'ready' }), speak: () => ({ ok: true, sampleRate: 22050, pcm: [pcm] }) };
    // The microphone (a tone) and the local speech model, which hears what the test says.
    const speech = { listening: false, words: '' };
    window.__voiceFake = speech;
    window.navigator.mediaDevices.getUserMedia = async () => {
        const context = new window.AudioContext();
        const oscillator = context.createOscillator();
        const destination = context.createMediaStreamDestination();
        oscillator.connect(destination);
        oscillator.start();
        return destination.stream;
    };
    window.CodeXRVoiceSpeechHost = {
        status: () => ({ state: 'ready' }), download: () => ({ state: 'ready' }),
        stream: (piece, answer) => {
            speech.listening = !piece.end;
            if (piece.end) { setTimeout(() => answer({ requestId: piece.requestId, final: true, ok: true, text: speech.words }), 100); }
        },
    };
    window.localStorage.setItem('codexr:voice:lang', 'en');
    window.navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 640; canvas.height = 360;
        const ctx = canvas.getContext('2d');
        window.__shared = setInterval(() => { ctx.fillStyle = '#7c3aed'; ctx.fillRect(0, 0, 640, 360); ctx.fillStyle = '#fff'; ctx.font = '48px sans-serif'; ctx.fillText('My shared window', 120, 190); }, 50);
        return canvas.captureStream(10);
    };
}

async function openPage(browser, url) {
    const page = await browser.newPage({ viewport: framesDir ? { width: 960, height: 540 } : { width: 1280, height: 720 }, deviceScaleFactor: shotsDir ? 2 : 1 });
    page.pageErrors = [];
    page.on('pageerror', (error) => page.pageErrors.push(error.message));
    page.on('console', (message) => { if (/AgentCall/.test(message.text())) { page.pageErrors.push(message.text()); } });
    await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => route.fulfill({
        path: path.join(VENDOR, 'fonts', route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json'),
    }));
    await page.addInitScript(installStandIns);
    await page.goto(`${url}/test/manual/agent-flow-harness.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.CodeXRAgentFlowRuntime?.getState().sources > 0, null, { timeout: 30000 });
    for (const src of [
        '/test/manual/assembled/codexrTextFontRuntime.js', '/templates/components/codexr/avatar/codexrAvatarRuntime.js', '/test/manual/assembled/virtualScreenRuntime.js',
        '/test/manual/assembled/codexrVoiceRuntime.js', '/templates/components/codexr/agent-call/codexrAgentCallRuntime.js',
    ]) { await page.addScriptTag({ url: src }); }
    await page.evaluate(() => {
        window.CodeXRAgentFlowHarness.hideControls();
        window.CodeXRAgentFlowHarness.lookAt({ x: 0, y: 4.0, z: -16.9 }, { x: 0, y: 4.1, z: -22 });
        return window.CodeXRAvatarRuntime.configureAsset({ available: true, modelUrl: '/resources/avatars/robot-expressive.glb' }).then(() => undefined);
    });
    return page;
}

const call = (page) => page.evaluate(() => window.CodeXRAgentCallRuntime.getState());
const until = (page, predicate, arg, timeout = 15000) => page.waitForFunction(predicate, arg, { timeout, polling: 50 });
const phase = (page, name) => until(page, (wanted) => window.CodeXRAgentCallRuntime.getState().phase === wanted, name);
const parts = (page) => page.evaluate(() => {
    const visible = (id) => !!document.getElementById(id)?.object3D.visible;
    return {
        face: visible('codexrVirtualScreenIdleContent'), video: visible('codexrVirtualScreenDisplay'), status: visible('codexrVirtualScreenStatus'),
        share: visible('codexrShareSource'), shareX: document.getElementById('codexrShareSource').object3D.position.x,
        mode: window.CodeXRVirtualScreenRuntime.getState().mode, presentation: window.CodeXRVirtualScreenRuntime.getState().presentationMode,
    };
});
const clickOn = (page, id) => page.evaluate((target) => document.getElementById(target).dispatchEvent(new Event('click')), id);
/** The most the mouth opened during `ms`. */
const widestMouth = (page, ms) => page.evaluate(async (time) => {
    let widest = 0;
    for (const end = performance.now() + time; performance.now() < end;) {
        widest = Math.max(widest, window.CodeXRAgentCallRuntime.getState().mouth);
        await new Promise((resolve) => setTimeout(resolve, 30));
    }
    return widest;
}, ms);

async function shot(page, name) {
    if (!shotsDir) { return; }
    fs.mkdirSync(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
}

async function talk(page, words) {
    await page.keyboard.down('v');
    await until(page, () => window.__voiceFake.listening);
    await phase(page, 'listening');
    return async () => { await page.evaluate((text) => window.__voiceFake.words = text, words); await page.keyboard.up('v'); };
}

const tiles = (page) => page.evaluate(() => window.CodeXRAgentCallRuntime.getState().tiles);
const tilesReady = (page, count) => until(page, (n) => {
    const seen = window.CodeXRAgentCallRuntime.getState().tiles;
    return seen.length === n && seen.every((tile) => tile.ready);
}, count, 20000);
/** The table as if `count` sub-agents were out: the sample session has two. */
const fakeCrew = (page, count) => page.evaluate((n) => {
    const runtime = window.CodeXRAgentFlowRuntime;
    window.__representedChat = window.__representedChat || runtime.representedChat;
    const kinds = ['read', 'write', 'search', 'execute', '', 'mcp'];
    runtime.representedChat = !n ? window.__representedChat : () => Object.assign(window.__representedChat(), {
        crew: Array.from({ length: n }, (_, i) => ({ actor: i + 1, id: `s${i}`, label: ['Map the tooltip code', 'Write the parser tests', 'Find the callers', 'Run the suite', 'Review the design', 'Check the docs', 'Last one'][i], color: runtime.__testing.actorColor(i + 1), docked: false, kind: kinds[i % 6], file: i < 2 ? 'parser.ts' : '' })),
    });
}, count);

/** #1200: the words of a greeting show over the face, inside the panel, and go. */
async function checkGreeting(page, text, name) {
    await page.evaluate((words) => window.CodeXRAgentFlowHarness.roomSays('agent-greeting', { stream: 'greeting-1', text: words, lang: 'es' }), text);
    await until(page, (words) => window.CodeXRAgentCallRuntime.getState().greeting === words, text);
    await sleep(1200);
    await shot(page, name);
    await until(page, () => !window.CodeXRAgentCallRuntime.getState().greeting, null, 9000);
}

/** Sub-agents split the panel, each in its scene colour, and leave it when they are back. */
async function checkCrew(page) {
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.pause(); window.CodeXRAgentFlowRuntime.seek(4); });
    await tilesReady(page, 3);
    let seen = await tiles(page);
    assert.deepEqual(seen.map((tile) => tile.name), ['Claude Code \u00b7 demo-lab', 'Map the tooltip code', 'Find the dependency tests']);
    assert.deepEqual(seen.map((tile) => tile.color), await page.evaluate(() => [0, 1, 2].map(window.CodeXRAgentFlowRuntime.__testing.actorColor)), 'the colours of the scene');
    assert.match(seen[1].caption, /^Reading \S+/);
    assert.equal(seen[2].caption, 'Searching');
    await sleep(3200);
    await shot(page, '6-two-subagents');
    await checkGreeting(page, 'Bienvenido a la sesión, Leia.', '6-greeting');
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(9));
    await until(page, () => window.CodeXRAgentCallRuntime.getState().tiles[1]?.caption === 'Done');
    await until(page, () => window.CodeXRAgentCallRuntime.getState().tiles.length === 2, null, 8000);
    seen = await tiles(page);
    assert.equal(seen[1].name, 'Find the dependency tests', 'the one that is back leaves; the other stays');
    await sleep(500);
    await shot(page, '7-one-subagent');
    await page.evaluate(() => window.CodeXRAgentFlowRuntime.seek(30));
    await until(page, () => window.CodeXRAgentCallRuntime.getState().tiles.length === 1, null, 8000);
    for (const [out, shown] of [[3, 4], [4, 5], [7, 6]]) {
        await fakeCrew(page, out);
        await tilesReady(page, shown);
        await sleep(2600);
        await shot(page, `8-${out}-subagents`);
    }
    assert.match((await tiles(page))[5].name, /^\+2 /, 'the ones without a tile are counted');
    await fakeCrew(page, 0);
    await until(page, () => window.CodeXRAgentCallRuntime.getState().tiles.length === 1, null, 8000);
}

async function runChecks(page) {
    assert.deepEqual([(await parts(page)).face, (await parts(page)).status], [false, true], 'no chat on the table: the plain panel');
    await shot(page, '0-no-chat');

    await page.evaluate(() => window.CodeXRAgentFlowHarness.openSample());
    await until(page, () => window.CodeXRAgentCallRuntime.getState().shown);
    let seen = await parts(page);
    assert.equal(seen.face, true);
    assert.equal(seen.status, false, 'the face replaces the "Share a screen" message');
    assert.equal(seen.share, true, 'sharing stays on offer');
    assert.ok(seen.shareX > 1, 'in the corner, off the face');
    await until(page, () => /Hold V to talk/.test(window.CodeXRAgentCallRuntime.getState().caption));
    await sleep(2500);
    await shot(page, '1-idle');
    await checkGreeting(page, 'Me alegro de que estés de vuelta, Anakin.', '1-greeting');
    await checkGreeting(page, 'Hola, Maximiliano de los Santos Pérez. Te doy la bienvenida a la sesión.', '1-greeting-long');

    const release = await talk(page, 'What does the parser do?');
    await sleep(1200);
    assert.equal(await widestMouth(page, 500), (await call(page)).mouth, 'the listener does not move its mouth');
    assert.ok((await call(page)).mouth < 0.01, 'a closed mouth while the person talks');
    await shot(page, '2-listening');
    await release();
    await phase(page, 'thinking');
    await sleep(900);
    assert.ok(await widestMouth(page, 300) < 0.01, 'silent while it thinks');
    await shot(page, '3-thinking');

    await page.evaluate(() => { window.__chat.answer = 'It reads each file and builds the scene from its metrics.'; });
    await phase(page, 'speaking');
    assert.ok(await widestMouth(page, 1200) > 0.4, 'the mouth follows the voice');
    await until(page, () => window.CodeXRAgentCallRuntime.getState().mouth > 0.5);
    await shot(page, '4-speaking');
    await phase(page, 'idle');
    await sleep(700);
    assert.ok((await call(page)).mouth < 0.02, 'shut again when the voice ends');

    await clickOn(page, 'codexrShareSource');
    await until(page, () => window.CodeXRVirtualScreenRuntime.getState().mode === 'broadcasting');
    seen = await parts(page);
    assert.deepEqual([seen.face, seen.video, seen.share], [false, true, false], 'a share takes the whole panel');
    await sleep(500);
    await shot(page, '5-sharing');
    await clickOn(page, 'codexrHeaderStop');
    await until(page, () => window.CodeXRAgentCallRuntime.getState().shown);
    seen = await parts(page);
    assert.equal(seen.presentation, 'expanded', 'the panel is not folded away: the face is back');
    assert.equal(seen.status, true, 'the notice passes over it');
    await until(page, () => !document.getElementById('codexrVirtualScreenStatus').object3D.visible, null, 9000);

    await page.evaluate(() => window.CodeXRVirtualScreenRuntime.minimize());
    assert.equal((await parts(page)).face, false, 'hung up while minimized');
    await page.evaluate(() => window.CodeXRVirtualScreenRuntime.expand());
    assert.equal((await parts(page)).face, true);

    // #1168: the settings, changed with the scene open.
    const settle = (agentFlow, voice = {}) => page.evaluate((payload) => window.CodeXRAgentFlowHarness.roomSays('scene-preferences', payload), { version: 1, voice, agentFlow });
    await settle({ aiFace: true, aiRobot: 'violet' });
    await until(page, () => window.CodeXRAgentCallRuntime.getState().robot === 'violet');
    await sleep(400);
    await shot(page, '6-violet');
    await settle({ aiFace: false, aiRobot: 'violet' });
    await until(page, () => !window.CodeXRAgentCallRuntime.getState().active);
    seen = await parts(page);
    assert.deepEqual([seen.face, seen.status], [false, true], 'no video call: the plain panel');
    await settle({ aiFace: true, aiRobot: 'original' }, { enabled: false });
    await until(page, () => { const state = window.CodeXRAgentCallRuntime.getState(); return state.shown && /\|$/.test(state.caption); });
    assert.equal(await page.isVisible('[data-codexr-voice="mic"]'), false, 'voice turned off: no microphone');
    await shot(page, '7-voice-off');
    await settle({ aiFace: true, aiRobot: 'original' }, { enabled: true });
    await until(page, () => /Hold V to talk/.test(window.CodeXRAgentCallRuntime.getState().caption));

    await checkCrew(page);

    await page.evaluate(() => { window.__chat.agents = []; });
    await until(page, () => /Not connected/.test(window.CodeXRAgentCallRuntime.getState().caption));

    await page.evaluate(() => window.CodeXRAnalysisModeRuntime.changeAnalysis('selection'));
    await until(page, () => !window.CodeXRAgentCallRuntime.getState().active);
    seen = await parts(page);
    assert.deepEqual([seen.face, seen.status, seen.shareX], [false, true, 0], 'outside Agent Flow the panel is as it was');
}

/** Frames of the call, each with the time it was taken (frames.txt, for ffmpeg's concat demuxer). */
async function recordDemo(page) {
    fs.mkdirSync(framesDir, { recursive: true });
    await page.evaluate(() => window.CodeXRAgentFlowHarness.openSample());
    await until(page, () => window.CodeXRAgentCallRuntime.getState().shown);
    let running = true;
    const taken = [];
    const camera = (async () => {
        while (running) {
            const file = `f${String(taken.length).padStart(4, '0')}.jpg`;
            const at = Date.now();
            await page.screenshot({ path: path.join(framesDir, file), type: 'jpeg', quality: 90 });
            taken.push({ file, at });
        }
    })();
    await sleep(3500);
    const release = await talk(page, 'What does the parser do?');
    await sleep(2200);
    await release();
    await sleep(2600);
    await page.evaluate(() => { window.__chat.answer = 'It reads each file and builds the scene from its metrics.'; });
    await phase(page, 'speaking');
    await phase(page, 'idle');
    await sleep(700);
    // Two sub-agents are sent out, work and come back, one after the other.
    await page.evaluate(() => { window.CodeXRAgentFlowRuntime.pause(); window.CodeXRAgentFlowRuntime.seek(2); });
    for (const step of [3, 4, 7, 8, 9, 10, 12]) {
        await sleep(step === 3 ? 2500 : 1700);
        await page.evaluate((at) => window.CodeXRAgentFlowRuntime.seek(at), step);
    }
    await until(page, () => window.CodeXRAgentCallRuntime.getState().tiles.length === 1, null, 9000);
    await sleep(1000);
    running = false;
    await camera;
    fs.writeFileSync(path.join(framesDir, 'frames.txt'), taken.map((frame, i) => `file ${frame.file}\nduration ${(((taken[i + 1]?.at ?? frame.at + 100) - frame.at) / 1000).toFixed(3)}`).join('\n'));
    console.log(`[agent-call-harness] ${taken.length} frames`);
}

(async () => {
    buildAssembledRuntimes();
    const server = await startStaticServer(projectRoot);
    const browser = await launchHarnessChromium(chromium, { args: ['--autoplay-policy=no-user-gesture-required'] });
    try {
        const page = await openPage(browser, server.url('').replace(/\/$/, ''));
        await (framesDir ? recordDemo(page) : runChecks(page));
        assert.deepEqual(page.pageErrors, []);
        console.log('[agent-call-harness] OK');
    } finally {
        await browser.close();
        await server.close();
    }
})().catch((error) => { console.error(error); process.exitCode = 1; });
