const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const scanRoots = ['src', 'templates', 'resources'];
const audioExtensions = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac']);
// The virtual screen runtime is split into part files; every part under its
// parts directory shares the broadcast-audio allowance.
const allowedBroadcastAudioDir = path.join(
    projectRoot,
    'templates',
    'components',
    'codexr',
    'virtual-screen',
    'virtualScreenRuntime',
);

function walkFiles(directory) {
    if (!fs.existsSync(directory)) {
        return [];
    }

    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const files = [];

    for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...walkFiles(entryPath));
            continue;
        }
        files.push(entryPath);
    }

    return files;
}

function readProjectFile(...segments) {
    return fs.readFileSync(path.join(projectRoot, ...segments), 'utf8');
}

function toProjectRelative(filePath) {
    return path.relative(projectRoot, filePath).replace(/\\/g, '/');
}

test('plugin-owned assets do not bundle UI audio files', () => {
    const bundledAudioFiles = scanRoots.flatMap((root) => (
        walkFiles(path.join(projectRoot, root))
            .filter((filePath) => audioExtensions.has(path.extname(filePath).toLowerCase()))
            .map(toProjectRelative)
    ));

    assert.deepEqual(
        bundledAudioFiles,
        [],
        `Unexpected bundled audio files were found: ${bundledAudioFiles.join(', ')}`,
    );
});

// The one exception, and only for speech synthesis (every other pattern is
// still checked there): the Briefing tour's optional narration (#646, N24,
// docs/briefing/tour.md). It was asked for explicitly, is off by default
// (a viewer turns it on in the tour HUD), speaks only through voices that run
// on this machine (localService === true) and plays no sound of its own. The
// test below this one pins those three conditions, so the allowance cannot
// quietly grow into UI sound.
const narrationFile = path.join(projectRoot, 'templates', 'components', 'codexr', 'forecast', 'forecastRuntime', 'briefingTour.js');
const narrationAllowance = new Set(['speech synthesis']);
// #1000: the buildings' answers read aloud ("talk to the buildings", epic
// #994, docs/building-talk/README.md). Same three conditions, pinned by its
// own test below: on only when asked (a question said aloud, or the viewer's
// "Read aloud" toggle, off by default), local voices only, speech only.
const buildingTalkFile = path.join(projectRoot, 'templates', 'components', 'codexr', 'drill-down', 'drillDownRuntime', 'buildingTalk.js');
// #1159/#1164: the open chat's words read aloud in the scene (Adrián asked for
// it, 22-dic: only the prose, never code or terminal output; read with
// Code-XR's own voice, the same everywhere, never a voice of the system or the
// browser). The voice is synthesized on this computer by the scene's server
// and played here with Web Audio: playback of that audio only, pinned below
// (a toggle the viewer can turn off, no browser speech synthesis, no
// oscillator, no <audio>, nothing but the buffers the voice sent).
const agentSpeechFile = path.join(projectRoot, 'templates', 'components', 'codexr', 'voice', 'codexrVoiceRuntime', 'agentSpeech.js');
const agentVoicePlaybackAllowance = new Set(['Web Audio API']);
const speechFiles = new Set([narrationFile, buildingTalkFile]);

// #687, #367: the scene's microphone is recorded with Web Audio (getUserMedia
// into an AudioWorklet), in one part that everything that listens shares.
// Capture only, never a sound source: the last test pins that the part creates
// no oscillator, no buffer source, no <audio>, and never writes the
// processor's output (it stays silent).
const speechCaptureFile = path.join(projectRoot, 'templates', 'components', 'codexr', 'voice', 'codexrVoiceRuntime', 'microphone.js');
// #367: the voices of the others in the room, played as they arrive: only what the room sent, pinned below.
const roomVoiceFile = path.join(projectRoot, 'templates', 'components', 'codexr', 'voice', 'codexrVoiceRuntime', 'roomVoice.js');
// #951: dictation (the IDE's chat composer, the extension's Dictate Prompt) records the same way, in the shared core.
const dictationCaptureFile = path.join(projectRoot, 'src', 'core', 'voice', 'dictationCapture.ts');
const speechCaptureFiles = new Set([speechCaptureFile, dictationCaptureFile]);
const speechCaptureAllowance = new Set(['Web Audio API']);

test('plugin-owned audio APIs stay scoped to screen sharing broadcast only', () => {
    const restrictedAudioPatterns = [
        { label: 'HTMLAudioElement construction', regex: /\bnew\s+(?:win\.)?Audio\s*\(/ },
        { label: 'audio element creation', regex: /createElement\s*\(\s*['"]audio['"]\s*\)|<audio\b/i },
        { label: 'Web Audio API', regex: /\b(?:webkit)?AudioContext\b/ },
        { label: 'oscillator audio generation', regex: /\b(?:createOscillator|oscillator)\b/ },
        { label: 'speech synthesis', regex: /\b(?:speechSynthesis|SpeechSynthesisUtterance)\b/ },
        { label: 'screen audio capture flags', regex: /\b(?:systemAudio|windowAudio)\b/ },
    ];

    const violations = [];
    const codeFiles = scanRoots.flatMap((root) => (
        walkFiles(path.join(projectRoot, root)).filter((filePath) => {
            const extension = path.extname(filePath).toLowerCase();
            return extension === '.js' || extension === '.ts' || extension === '.html';
        })
    ));

    for (const filePath of codeFiles) {
        if (filePath.startsWith(allowedBroadcastAudioDir + path.sep)) {
            continue;
        }

        const source = fs.readFileSync(filePath, 'utf8');
        for (const pattern of restrictedAudioPatterns) {
            if (speechFiles.has(filePath) && narrationAllowance.has(pattern.label)) {
                continue;
            }
            if (speechCaptureFiles.has(filePath) && speechCaptureAllowance.has(pattern.label)) {
                continue;
            }
            if ((filePath === agentSpeechFile || filePath === roomVoiceFile) && agentVoicePlaybackAllowance.has(pattern.label)) {
                continue;
            }
            if (pattern.regex.test(source)) {
                violations.push(`${toProjectRelative(filePath)} -> ${pattern.label}`);
            }
        }
    }

    assert.deepEqual(
        violations,
        [],
        `Unexpected non-broadcast audio hooks were found: ${violations.join(', ')}`,
    );

    const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
    const runtimeSource = readAssembledRuntime('virtual-screen', 'virtualScreenRuntime.js');

    assert.match(runtimeSource, /createElement\s*\(\s*['"]audio['"]\s*\)/);
    assert.match(runtimeSource, /\baudio\.play\s*\(/);
    assert.match(runtimeSource, /\bvideo\.muted = true\b/);
    assert.match(runtimeSource, /\baudio\.muted = false\b/);
    assert.match(runtimeSource, /\bsystemAudio: 'include'/);
    assert.match(runtimeSource, /\bwindowAudio: 'system'/);
    assert.doesNotMatch(runtimeSource, /\bnew\s+(?:win\.)?Audio\s*\(/);
    assert.doesNotMatch(runtimeSource, /\b(?:createOscillator|oscillator)\b/);
    assert.doesNotMatch(runtimeSource, /\b(?:speechSynthesis|SpeechSynthesisUtterance)\b/);
});

test('the Web Audio API is only ever a sink for relayed capture, never a sound source', () => {
    // The rule this protects is "CodeXR never produces sound of its own": no
    // synthesis, no bundled clips, only the capture the host chose to share.
    // Relayed audio arrives as encoded packets, so it has to be decoded and
    // pushed into a MediaStream before the existing <audio> element can play
    // it — that sink is the single allowed use of Web Audio, and it lives in
    // one part file so this stays easy to audit.
    const partsDirectory = allowedBroadcastAudioDir;
    const offenders = walkFiles(partsDirectory)
        .filter((filePath) => path.extname(filePath) === '.js')
        .filter((filePath) => /\b(?:webkit)?AudioContext\b/.test(fs.readFileSync(filePath, 'utf8')))
        .map(toProjectRelative);

    assert.deepEqual(
        offenders,
        ['templates/components/codexr/virtual-screen/virtualScreenRuntime/relayTransport.js'],
        'Web Audio may only appear in the relay transport',
    );

    const relaySource = readProjectFile(
        'templates', 'components', 'codexr', 'virtual-screen', 'virtualScreenRuntime', 'relayTransport.js',
    );
    // A sink: decoded remote samples go out through a MediaStream destination,
    // which is what the existing remote-audio element plays.
    assert.match(relaySource, /createMediaStreamDestination\(\)/);
    assert.match(relaySource, /source\.connect\(destination\)/);
    // And never a generator.
    assert.doesNotMatch(relaySource, /\b(?:createOscillator|createConstantSource|speechSynthesis)\b/);
    assert.doesNotMatch(relaySource, /\bnew\s+(?:win\.)?Audio\s*\(/);
    // The samples come from the decoder, not from anything the plugin invents.
    assert.match(relaySource, /function playRelayAudio\(receiver, audioData\)/);
    assert.match(relaySource, /audioData\.copyTo\(samples, \{ planeIndex: channel, format: 'f32-planar' \}\)/);
});

test('the Briefing tour narration is opt-in and local-voice only (the one speech-synthesis allowance)', () => {
    const source = fs.readFileSync(narrationFile, 'utf8');
    // Off unless the viewer stored '1'.
    assert.match(source, /getItem\?\.\(NARRATE_KEY\) === '1'/, 'narration defaults to off');
    // Only voices of this machine: the filter, and the picker that every utterance goes through.
    assert.match(source, /voice\.localService === true/, 'only local voices are considered');
    assert.match(source, /narrationEnabled\(\) \{[\s\S]*?localVoices\(\)\.length > 0/, 'no local voice, no narration');
    assert.match(source, /utterance\.voice = voice;/, 'every utterance is given the local voice it was picked with');
    // Speech only: no other sound in the file.
    assert.doesNotMatch(source, /\b(?:webkit)?AudioContext\b|new\s+Audio\s*\(|createElement\s*\(\s*['"]audio['"]/);
});

test('the buildings read their answers aloud only when asked, with local voices only (#1000)', () => {
    const source = fs.readFileSync(buildingTalkFile, 'utf8');
    // The toggle is off unless the viewer stored 'on'; a typed question is read only then.
    assert.match(source, /function speakOn\(\) \{ return talkStorage\(TALK_SPEAK_KEY\) === 'on'; \}/, 'reading aloud defaults to off');
    assert.match(source, /voice\.localService === true/, 'only local voices are considered');
    assert.match(source, /utterance\.voice = voice;/, 'every utterance is given the local voice it was picked with');
    assert.doesNotMatch(source, /\b(?:webkit)?AudioContext\b|new\s+Audio\s*\(|createElement\s*\(\s*['"]audio['"]/);
});

test('the chat\'s answers are read aloud with Code-XR\'s own voice only, and can be turned off (#1159, #1164)', () => {
    const source = fs.readFileSync(agentSpeechFile, 'utf8');
    assert.match(source, /return choice\[0\] === 'on';[^}]*\}\s*return setting !== 'off';/, 'a viewer, or the host\'s setting, can turn reading aloud off');
    assert.match(source, /if \(!reads\(\)\) \{ return refuse\('off'\); \}/, 'off: nothing is asked or played');
    // #1191: muted by this person, it is still said for the others in the room, unless the host's setting is off.
    assert.match(source, /function shares\(\) \{ return setting\(\) !== 'off' && !!handlers\?\.others\?\.\(\); \}/);
    assert.match(source, /state\.volume\.gain\.value = hearsIt\(\) && !state\.echo \? 1 : 0;/, 'and silent on this page');
    assert.match(source, /function refuse\(reason\) \{ done\(\); return Promise\.resolve\(\{ spoken: false, reason: reason/, 'a refusal answers at once, before any request or sound');
    assert.doesNotMatch(source, /\b(?:speechSynthesis|SpeechSynthesisUtterance)\b/, 'never a voice of the browser or the system');
    assert.match(source, /createBufferSource\(\)/, 'plays the buffers Code-XR\'s voice sent');
    for (const forbidden of [/createOscillator/, /createMediaElementSource/, /new\s+Audio\s*\(/, /createElement\s*\(\s*['"]audio['"]/, /getUserMedia/]) {
        assert.doesNotMatch(source, forbidden, String(forbidden));
    }
});

test('the room\'s voices are the frames the room sent and nothing else, silent for whoever silenced them (#367)', () => {
    const source = fs.readFileSync(roomVoiceFile, 'utf8');
    assert.equal(source.match(/createBufferSource\(\)/g).length, 1);
    assert.match(source, /getChannelData\(0\)\.set\(frame\.samples\)/);
    assert.match(source, /ear\?\.silenced \|\| person\.apart \? 0 : ear\?\.volume \?\? 1/);
    for (const forbidden of [/createOscillator/, /createMediaElementSource/, /new\s+Audio\s*\(/, /createElement\s*\(\s*['"]audio['"]/, /getUserMedia/, /speechSynthesis/]) {
        assert.doesNotMatch(source, forbidden, String(forbidden));
    }
});

test('the microphone is recorded with Web Audio for capture only, never as a sound source (#687)', () => {
    for (const file of speechCaptureFiles) {
        const source = fs.readFileSync(file, 'utf8');
        assert.match(source, /getUserMedia\(/);
        assert.match(source, /createMediaStreamSource\(/);
        assert.match(source, file === speechCaptureFile ? /AudioWorkletNode\(/ : /createScriptProcessor\(/);
        for (const forbidden of [/createOscillator/, /createBufferSource/, /outputBuffer/, /process\(inputs,/, /\.play\s*\(/, /new\s+Audio\s*\(/, /createElement\s*\(\s*['"]audio['"]/, /speechSynthesis/]) {
            assert.doesNotMatch(source, forbidden, `${toProjectRelative(file)}: ${forbidden}`);
        }
    }
});
