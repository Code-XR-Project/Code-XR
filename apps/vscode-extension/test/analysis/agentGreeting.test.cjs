// #1200: the AI's face greets by name whoever starts or joins the session. The
// whole of it, with real voices and browsers: test/manual/collaboration-e2e/agent-voice.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const out = path.resolve(__dirname, '..', '..', 'out', 'core');
const { parseGreetingRequest, composeGreeting } = require(path.join(out, 'voice', 'agentGreeting.js'));
const { welcomeOnce } = require(path.join(out, 'server', 'collaboration', 'roomWelcome.js'));
const { handleAgentGreetMeMessage } = require(path.join(out, 'server', 'analysis', 'agentGreetingBridge.js'));
const { VOICE_ROOM_HANDLERS } = require(path.join(out, 'server', 'analysis', 'roomMessageHandlers.js'));
const { setScenePreferences, getScenePreferences } = require(path.join(out, 'charts', 'scenePreferences.js'));

const TAB = 'tab-0123456789';

/** Every phrase of one kind, by walking the random choice. */
const phrases = (request, name = 'Anakin') => new Set(Array.from({ length: 50 }, (_, i) => composeGreeting(request, name, null, () => i / 50).text));

test('several phrases in each language, others for who comes back, all with the name', () => {
    const all = [];
    for (const lang of ['es', 'en']) {
        for (const back of [false, true]) {
            const said = phrases({ lang, back });
            assert.ok(said.size >= 4, `${lang} ${back}: ${said.size}`);
            said.forEach((text) => assert.match(text, /\bAnakin\b/));
            all.push(...said);
        }
    }
    assert.equal(new Set(all).size, all.length, 'none is shared');
    assert.ok(phrases({ lang: 'es', back: false }).has('Bienvenido, Anakin.'));
    assert.ok(phrases({ lang: 'es', back: true }).has('Me alegro de que estés de vuelta, Anakin.'));
    assert.ok(phrases({ lang: 'en', back: false }).has('Welcome, Anakin.'));
});

test('never the same phrase twice in a row', () => {
    let previous = null;
    for (let i = 0; i < 40; i++) {
        const { phrase } = composeGreeting({ lang: 'es', back: false }, 'Leia', previous, () => 0);
        assert.notEqual(phrase, previous);
        previous = phrase;
    }
});

test('the voice says of a name what can be said; the screen shows it as it is', () => {
    const first = () => 0;
    const said = composeGreeting({ lang: 'en', back: false }, 'Zoë \u{1F680} <b>', null, first);
    assert.deepEqual([said.text, said.spoken], ['Welcome, Zoë \u{1F680} <b>.', 'Welcome, Zoë b.']);
    assert.equal(composeGreeting({ lang: 'en', back: false }, '\u{1F680}\u{1F680}', null, first).spoken, 'Welcome.');
    assert.equal(composeGreeting({ lang: 'en', back: false }, '$& Ana', null, first).text, 'Welcome, $& Ana.');
});

test('a request is a language, a tab and whether they come back', () => {
    assert.deepEqual(parseGreetingRequest({ lang: 'fr', tab: TAB, back: 'yes', text: 'say this' }), { lang: 'en', tab: TAB, back: false });
    for (const bad of [null, 'x', {}, { tab: 'short' }, { tab: 'with spaces in it' }, { tab: 'x'.repeat(65) }]) {
        assert.equal(parseGreetingRequest(bad), null);
    }
});

test('a person is welcomed once: not after a reload, a dropped connection, nor for another of their views', () => {
    const room = { participants: new Map(['a', 'b', 'c'].map((peerId) => [peerId, { peerId, displayName: peerId }])) };
    assert.equal(welcomeOnce(room, 'a', 'tab-one').displayName, 'a');
    assert.equal(welcomeOnce(room, 'a', 'tab-two'), null, 'a second view of the same person');
    assert.equal(welcomeOnce(room, 'b', 'tab-one'), null, 'the same tab, back as another participant');
    assert.equal(welcomeOnce(room, 'c', 'tab-three').displayName, 'c');
    assert.equal(welcomeOnce(room, 'gone', 'tab-four'), null);
    for (let i = 0; i < 2000; i++) { welcomeOnce(room, 'c', `tab-${i}-many`); }
    assert.ok(room.welcomed.size <= 500);
});

function room(name = 'Anakin', identityMode = 'custom') {
    const sent = [];
    let arrived = false;
    return { sent, sender: { welcomeOnce: () => { const first = !arrived; arrived = true; return first ? { displayName: name, identityMode } : null; }, broadcast: (message) => sent.push(message) } };
}
const voice = (state = 'ready', fail = false) => {
    const said = [];
    return { said, status: () => ({ state }), synthesize: async (text, lang) => { said.push({ text, lang }); if (fail) { throw new Error('no engine'); } return { audio: new Float32Array(44100 * 3), sampleRate: 44100 }; } };
};

test('everybody gets the words and then their sound, once, and a guest cannot choose them', async () => {
    assert.equal(VOICE_ROOM_HANDLERS.get('agent-greet-me'), handleAgentGreetMeMessage, 'the room answers it for every analysis and host');
    const service = voice();
    const { sent, sender } = room();
    await handleAgentGreetMeMessage(sender, { lang: 'es', tab: TAB, back: true, text: 'something else' }, () => service);
    const [words, ...sound] = sent;
    assert.equal(words.type, 'agent-greeting');
    assert.deepEqual([words.payload.lang, service.said], ['es', [{ text: words.payload.text, lang: 'es' }]]);
    assert.match(words.payload.text, /Anakin/);
    assert.match(words.payload.stream, /^greeting-/);
    assert.deepEqual(sound.map(({ type, payload }) => [type, payload.stream, payload.index, payload.total]), [0, 1].map((index) => ['agent-voice-heard', words.payload.stream, index, 2]));
    await handleAgentGreetMeMessage(sender, { lang: 'es', tab: TAB }, () => service);
    await handleAgentGreetMeMessage(sender, { lang: 'es' }, () => service);
    assert.equal(sent.length, 3);
});

test('who has set no name is called User or Usuario, never by the random name of the room', async () => {
    for (const [lang, called] of [['es', 'Usuario'], ['en', 'User']]) {
        for (const back of [false, true]) {
            const service = voice();
            const { sent, sender } = room('Anakin', 'anonymous');
            await handleAgentGreetMeMessage(sender, { lang, tab: TAB, back }, () => service);
            assert.match(sent[0].payload.text, new RegExp(`\\b${called}\\b`));
            assert.doesNotMatch(sent[0].payload.text, /Anakin/);
            assert.equal(service.said[0].text, sent[0].payload.text);
        }
    }
});

test('without the voice, or when it may not read, the greeting is only shown', async (t) => {
    const before = getScenePreferences();
    t.after(() => setScenePreferences(before));
    const shown = async (service) => {
        const { sent, sender } = room();
        await handleAgentGreetMeMessage(sender, { lang: 'en', tab: TAB }, () => service);
        assert.deepEqual(sent.map((message) => message.type), ['agent-greeting']);
    };
    await shown(voice('absent'));
    await shown(voice('ready', true));
    for (const preferences of [{ readAloud: 'off' }, { enabled: false }]) {
        setScenePreferences({ voice: preferences });
        const service = voice();
        await shown(service);
        assert.equal(service.said.length, 0);
    }
});
