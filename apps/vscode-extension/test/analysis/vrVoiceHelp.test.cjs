/**
 * #707 VR review (N10): the voice commands that open DOM cards must not do so
 * in a headset, where the DOM overlay is invisible.
 * - "help" in VR: no help card (it would also still be open on exit); a few
 *   example phrases on the VR notice instead, in the user's language, with
 *   only glyphs the Code-XR MSDF atlas has, cut to fit the panel;
 * - "turn on AI interpretation" in VR: no DOM consent card; a VR notice saying
 *   where to accept it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const timers = [];
const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
};
sandbox.window = sandbox;
vm.runInNewContext(readAssembledRuntime('text-font', 'codexrTextFontRuntime.js'), sandbox, { filename: 'codexrTextFontRuntime.js' });
vm.runInNewContext(readAssembledRuntime('voice', 'codexrVoiceRuntime.js'), sandbox, { filename: 'codexrVoiceRuntime.js' });
const font = sandbox.CodeXRTextFont;
const voice = sandbox.CodeXRVoiceRuntime;
const { buildVrCaption } = voice.__testing;

/** A scene in `mode` ('vr-mode', 'ar-mode' or null), set after load so nothing mounts. */
function setScene(mode) {
    sandbox.document = { querySelector: (selector) => (selector === 'a-scene' ? { is: (state) => state === mode } : null) };
}

/** A stand-in HUD that records the DOM cards it is asked to open and the VR notices. */
function fakeHud() {
    const hud = {
        helpShown: false,
        aiCards: 0,
        notices: [],
        showHelp() { hud.helpShown = true; },
        hideHelp() { hud.helpShown = false; },
        isHelpOpen() { return hud.helpShown; },
        isCommandBoxOpen() { return false; },
        showAiConsent() { hud.aiCards += 1; },
        showResult() {},
        setVrNotice(key, text) { hud.notices.push({ key, text: text || '' }); },
    };
    voice.__testing.setHudForTests(hud);
    return hud;
}

function assertAllSupported(value) {
    for (const character of Array.from(value)) {
        assert.ok(font.supports(character), `U+${character.codePointAt(0).toString(16).toUpperCase()} is not in the atlas: ${JSON.stringify(value)}`);
    }
}

function runAll() { while (timers.length) { timers.shift().fn(); } }

test('"help" in VR opens no DOM card and puts example phrases on the VR notice', () => {
    for (const mode of ['vr-mode', 'ar-mode']) {
        setScene(mode);
        const hud = fakeHud();
        voice.showHelp('en');
        assert.equal(hud.helpShown, false, `${mode}: the DOM help card stays closed`);
        assert.equal(voice.getState().helpOpen, false);
        const notice = hud.notices.at(-1);
        assert.equal(notice.key, 'vrHelp');
        assert.match(notice.text, /^Try saying: “show dependency graph” • “play”/);
        assert.doesNotMatch(notice.text, /close help|what can I say/, 'the help section itself is not an example');
        // On the panel: every glyph in the atlas, nothing cut.
        const caption = buildVrCaption({ override: notice.text, label: 'Heard', text: '“help”', toast: { ok: true, message: 'Here is what you can say', heard: 'help' } }, font);
        assert.ok(caption.value.endsWith(font.displayText(notice.text)), 'the notice is shown whole, after the reply');
        assert.ok(caption.value.startsWith('Here is what you can say'), 'the reply is kept above it');
        assertAllSupported(caption.value);
        runAll();
        assert.equal(hud.notices.at(-1).key, '', 'the help notice clears on its own timer');
    }
});

test('"ayuda" in VR: Spanish examples, glyph-safe, cut to whole phrases that fit', () => {
    setScene('vr-mode');
    const hud = fakeHud();
    voice.showHelp('es');
    assert.equal(hud.helpShown, false);
    const { text } = hud.notices.at(-1);
    assert.match(text, /^Prueba a decir: “muestra el grafo de dependencias”/);
    const shown = font.displayText(text);
    assertAllSupported(shown);
    const caption = buildVrCaption({ override: text }, font);
    assert.equal(caption.value, shown, 'the examples fit the notice without an ellipsis');
    assert.ok(caption.lines <= 4, `at most four lines, got ${caption.lines}`);
    assert.equal((text.match(/“/g) || []).length, (text.match(/”/g) || []).length, 'whole phrases only');
    // "close help" clears it.
    voice.hideHelp();
    assert.equal(hud.notices.at(-1).key, '');
    timers.length = 0;
});

test('"help" outside a headset still opens the help card', () => {
    setScene(null);
    const hud = fakeHud();
    voice.showHelp('en');
    assert.equal(hud.helpShown, true);
    assert.equal(hud.notices.length, 0);
    voice.hideHelp();
    assert.equal(hud.helpShown, false);
});

test('"turn on AI interpretation" in VR opens no DOM card and says where to accept', () => {
    setScene('vr-mode');
    const hud = fakeHud();
    assert.equal(voice.setAiInterpretation(true), 'asking');
    runAll();
    assert.equal(hud.aiCards, 0, 'no DOM consent card while immersive');
    assert.equal(hud.notices[0].key, 'vrAiConsent');
    assert.equal(hud.notices.at(-1).key, '', 'the notice clears on its own timer');
    // Outside the headset the card is still the way to consent.
    setScene(null);
    const desktop = fakeHud();
    voice.setAiInterpretation(true);
    runAll();
    assert.equal(desktop.aiCards, 1);
});

test('ar-mode counts as immersive for the AI consent card and the speech-model card too', () => {
    setScene('ar-mode');
    const hud = fakeHud();
    hud.setHeard = () => {};
    hud.showSpeechConsent = () => { hud.speechCards = (hud.speechCards || 0) + 1; };
    // An unmatched command with AI consent unset: declined, no DOM card.
    const result = voice.run('zzqx blorf wibble');
    assert.equal(hud.aiCards, 0, 'no AI consent card in AR');
    assert.equal(result.ok, false);
    // The local model is missing: the VR notice, not the download card.
    voice.__testing.onModelStatus({ state: 'missing' });
    assert.equal(hud.speechCards || 0, 0, 'no model download card in AR');
    assert.equal(hud.notices.at(-1).key, 'vrModel');
    runAll();
});
