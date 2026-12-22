/**
 * #707 VR review, text a headset user can actually read:
 * - the in-headset voice caption (voice hud.js buildVrCaption): only glyphs the
 *   Code-XR MSDF atlas has (three-bmfont-text drops the rest silently), the
 *   "Listening" label kept, separators between the toast's parts, the plane
 *   sized to the lines it holds;
 * - the VR voice consent notice clears when its 10 s window closes;
 * - the "Virtual screens" wall panel: characters at least ~0.4 deg from the
 *   spawn point, and every label still inside its button.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

function loadWithFont() {
    const timers = [];
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimeout: () => {},
    };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('text-font', 'codexrTextFontRuntime.js'), sandbox, { filename: 'codexrTextFontRuntime.js' });
    vm.runInNewContext(readAssembledRuntime('voice', 'codexrVoiceRuntime.js'), sandbox, { filename: 'codexrVoiceRuntime.js' });
    return { font: sandbox.CodeXRTextFont, voice: sandbox.CodeXRVoiceRuntime, timers };
}

const { font, voice, timers } = loadWithFont();
// #1159: the controller talks only while a chat is open for the project.
voice.__testing.setAgentsForTests([{ id: 'session-1', kind: 'claude-code', label: 'Claude Code · demo' }]);
const { buildVrCaption } = voice.__testing;

function assertAllSupported(value) {
    for (const character of Array.from(value)) {
        assert.ok(font.supports(character), `U+${character.codePointAt(0).toString(16).toUpperCase()} is not in the atlas: ${JSON.stringify(value)}`);
    }
}

test('VR caption: listening keeps its label and uses only atlas glyphs', () => {
    const built = buildVrCaption({ listening: true, label: 'Listening', text: '\u2026' }, font);
    assert.match(built.value, /Listening/);
    assert.doesNotMatch(built.value, /\u25CF/);
    assertAllSupported(built.value);
    const es = buildVrCaption({ listening: true, label: 'Escuchando', text: 'abre el grafo\u2026 \u2192 Grafo' }, font);
    assert.match(es.value, /^\u2022 Escuchando: abre el grafo/);
    assertAllSupported(es.value);
});

test('VR caption: the toast has separators, no check mark, every glyph in the atlas', () => {
    const built = buildVrCaption({
        label: 'Heard', text: '\u201Copen x\u201D',
        toast: { ok: true, message: 'Opened X', heard: 'open x' },
    }, font);
    const lines = built.value.split('\n');
    assert.equal(lines.length, 2);
    assert.equal(lines[0], 'Heard: \u201Copen x\u201D');
    assert.doesNotMatch(lines[1], /Opened X\u201C/, 'message and heard text are separated');
    assert.match(lines[1], /^Opened X \u2014 \u201Copen x\u201D$/);
    assert.doesNotMatch(built.value, /\u2713/);
    assertAllSupported(built.value);
    const failed = buildVrCaption({ toast: { ok: false, message: 'No screen called \u2605', heard: '' } }, font);
    assert.match(failed.value, /^! No screen called \?$/, 'a glyph outside the atlas becomes "?" instead of vanishing');
});

test('VR caption: at most two parts of two lines each, and the plane holds them', () => {
    const long = 'Opened src/components/really/long/path/to/someVeryLongFileName.tsx in the editor beside the scene';
    const built = buildVrCaption({
        override: 'Voice uses the browser speech service. Press again to enable.',
        label: 'Understood', text: 'Open someVeryLongFileName and show the dependency graph of the project',
        toast: { ok: true, message: long, heard: 'open the very long file' },
    }, font);
    const parts = built.value.split('\n');
    assert.equal(parts.length, 2, 'two parts only: the latest one and the notice');
    assert.ok(built.lines <= 4, `at most four wrapped lines, got ${built.lines}`);
    assert.ok(parts[0].endsWith('\u2026'), 'a part too long for two lines is cut with an ellipsis');
    assert.equal(parts[1], 'Voice uses the browser speech service. Press again to enable.', 'the notice is always kept, last (#707 N10)');
    // a-text width 0.8 m at wrap-count 40 in the Code-XR font: line pitch 0.8 / (40.5 * 24) * 44 m.
    const linePitch = 0.8 / (40.5 * 24) * 44;
    assert.ok(built.height >= built.lines * linePitch, `plane ${built.height} m holds ${built.lines} lines`);
    assert.equal(buildVrCaption({}, font).value, '');
});

test('VR consent notice clears when the consent window closes', () => {
    const notices = [];
    voice.__testing.setHudForTests({ setVrNotice: (key) => notices.push(key) });
    voice.__testing.setListenerForTests({ supported: true, local: false, isListening: () => false });
    timers.length = 0;
    voice.__testing.onControllerDown();
    assert.deepEqual(notices, ['vrConsent']);
    const timer = timers.find((entry) => entry.ms === voice.__testing.VR_CONSENT_WINDOW_MS);
    assert.ok(timer, 'a timer for the consent window is armed');
    timer.fn();
    assert.deepEqual(notices, ['vrConsent', ''], 'the notice is cleared when the window expires');
    // A later press arms a fresh window; the old timer must not clear the new notice.
    voice.__testing.onControllerDown();
    timer.fn();
    assert.deepEqual(notices, ['vrConsent', '', 'vrConsent'], 'a stale timer leaves a newer notice alone');
    // Its own timer closes the newer window too (and leaves no armed consent for the next test).
    timers.filter((entry) => entry.ms === voice.__testing.VR_CONSENT_WINDOW_MS).at(-1).fn();
    assert.deepEqual(notices, ['vrConsent', '', 'vrConsent', '']);
});

test('every VR notice timer clears only its own notice, never a newer one', () => {
    const notices = [];
    voice.__testing.setHudForTests({ setVrNotice: (key) => notices.push(key) });
    // No recognizer: the 4 s "unsupported" notice.
    voice.__testing.setListenerForTests({ supported: false });
    timers.length = 0;
    voice.__testing.onControllerDown();
    const unsupportedTimer = timers.find((entry) => entry.ms === 4000);
    assert.ok(unsupportedTimer, 'the unsupported notice arms its 4 s timer');
    // A recognizer now, still no consent: the consent notice replaces it.
    voice.__testing.setListenerForTests({ supported: true, local: false, isListening: () => false });
    voice.__testing.onControllerDown();
    const consentTimer = timers.find((entry) => entry.ms === voice.__testing.VR_CONSENT_WINDOW_MS);
    assert.deepEqual(notices, ['vrUnsupported', 'vrConsent']);
    unsupportedTimer.fn();
    assert.deepEqual(notices, ['vrUnsupported', 'vrConsent'], 'the stale 4 s timer leaves the consent notice up');
    // The model notice (5 s) over a fresh one, then an older timer fires.
    voice.__testing.showVrNotice('vrModel', 5000);
    const modelTimer = timers.find((entry) => entry.ms === 5000);
    consentTimer.fn();
    assert.equal(notices.at(-1), 'vrModel', 'the stale consent timer leaves the model notice up');
    modelTimer.fn();
    assert.equal(notices.at(-1), '', 'a notice still showing is cleared by its own timer');
    const count = notices.length;
    modelTimer.fn();
    assert.equal(notices.length, count, 'a timer fires its clear once');
});

// ---- Wall panel ------------------------------------------------------------

const managerSource = fs.readFileSync(path.join(projectRoot, 'templates', 'components', 'codexr', 'virtual-screen', 'codexrMultiScreenManagerRuntime.js'), 'utf8');
const xrTemplate = fs.readFileSync(path.join(projectRoot, 'templates', 'xr', 'file', 'xr-visualization.html'), 'utf8');

function atlasAdvances() {
    const atlas = font.__testing.atlas;
    const advance = {};
    for (let i = 0; i < atlas.chars.length; i += 8) { advance[atlas.chars[i]] = atlas.chars[i + 7]; }
    const digits = [];
    for (let code = 48; code <= 57; code += 1) { digits.push(advance[code]); }
    // A-Frame's computeFontWidthFactor: the mean advance of the digits.
    return { advance, widthFactor: digits.reduce((a, b) => a + b, 0) / digits.length };
}

const { advance, widthFactor } = atlasAdvances();
/** Metres per font pixel for an a-text of `width` at the default wrap-count 40 (A-Frame 1.7). */
const scaleOf = (width) => width / ((0.5 + 40) * widthFactor);
const labelWidth = (label, width) => Array.from(label).reduce((sum, c) => sum + advance[c.codePointAt(0)], 0) * scaleOf(width);

function panelText() {
    const block = managerSource.match(/const PANEL_TEXT = \{([\s\S]*?)\};/);
    assert.ok(block, 'PANEL_TEXT is declared');
    const values = {};
    for (const match of block[1].matchAll(/(\w+):\s*([\d.]+)/g)) { values[match[1]] = Number(match[2]); }
    return values;
}

function vec(text) { return text.trim().split(/\s+/).map(Number); }

test('wall panel: controls read at >= ~0.4 deg per character from the spawn point', () => {
    const spawn = vec(xrTemplate.match(/<a-entity id="rig"[^>]*?position="([^"]+)"/)[1]);
    const panel = vec(managerSource.match(/controlsRoot\.setAttribute\('position', '([^']+)'\)/)[1]);
    const distance = Math.hypot(panel[0] - spawn[0], panel[1] - spawn[1], panel[2] - spawn[2]);
    assert.ok(distance > 12 && distance < 15, `the panel sits ~13 m from spawn (${distance.toFixed(2)} m)`);
    const text = panelText();
    for (const key of ['title', 'addButton', 'heading', 'button', 'name']) {
        const character = widthFactor * scaleOf(text[key]);
        const degrees = Math.atan2(character, distance) * 180 / Math.PI;
        assert.ok(degrees >= 0.39, `${key}: ${degrees.toFixed(2)} deg per character at ${distance.toFixed(1)} m`);
    }
});

test('wall panel: every button label fits its button, and a long name stays clear of them', () => {
    const text = panelText();
    const buttons = [...managerSource.matchAll(/this\.makeButton\((?:'(\w+)'|minimized \? '(\w+)' : '(\w+)'), '[^']+', '([-\d.]+) 0 0\.02', ([\d.]+)/g)];
    assert.ok(buttons.length >= 3, 'the row buttons are found');
    let firstButtonLeft = Infinity;
    for (const match of buttons) {
        const labels = [match[1], match[2], match[3]].filter(Boolean);
        const x = Number(match[4]);
        const width = Number(match[5]);
        firstButtonLeft = Math.min(firstButtonLeft, x - width / 2);
        for (const label of labels) {
            const ink = labelWidth(label, text.button);
            assert.ok(ink < width - 0.02, `"${label}" ${ink.toFixed(3)} m fits its ${width} m button`);
        }
    }
    assert.ok(labelWidth('+ Add screen', text.addButton) < 1.7 - 0.1, '"+ Add screen" fits its 1.7 m button');
    // The name starts at -rowWidth/2 + 0.18 (rowWidth 3.9) and is cut to nameMaxChars.
    const nameLeft = -3.9 / 2 + 0.18;
    const sample = 'Virtual screen 12 (Adri'.padEnd(text.nameMaxChars - 1, 'n') + '\u2026';
    assert.ok(nameLeft + labelWidth(sample, text.name) < firstButtonLeft, 'a name at the cut length ends before the buttons');
    assert.match(managerSource, /name\.setAttribute\('value', fitPanelName\(entry\.displayName\)\)/);
});
