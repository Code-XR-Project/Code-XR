/**
 * #682 free-language scene commands, the host half (src/core/voice and
 * core/server/analysis/voiceInterpretBridge.ts): the action catalogue (kept
 * identical to the browser runtime's), request and answer validation, the
 * prompt builder (only the utterance, the catalogue, the mode and the file
 * names), the Claude Code call with a fake process, the VS Code adapter's
 * fallback to vscode.lm, and the room handler's rules.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const projectRoot = path.resolve(__dirname, '..', '..');
const catalogue = require(path.join(projectRoot, 'out', 'core', 'voice', 'voiceIntentCatalogue.js'));
const claude = require(path.join(projectRoot, 'out', 'core', 'voice', 'claudeCodeInterpreter.js'));
const { handleVoiceInterpretMessage } = require(path.join(projectRoot, 'out', 'core', 'server', 'analysis', 'voiceInterpretBridge.js'));
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const { createFakeVscode, withFakeVscode } = require(path.join(projectRoot, 'test', 'helpers', 'fakeVscode.cjs'));

function browserRuntime() {
    const sandbox = { console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout: () => {} };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('voice', 'codexrVoiceRuntime.js'), sandbox);
    return sandbox.CodeXRVoiceRuntime;
}

test('the host catalogue is the browser runtime catalogue, field for field', () => {
    const browser = JSON.parse(JSON.stringify(browserRuntime().interpreter.ACTION_CATALOGUE));
    assert.deepEqual(browser, JSON.parse(JSON.stringify(catalogue.VOICE_ACTION_CATALOGUE)));
    assert.equal(browserRuntime().interpreter.MAX_ACTIONS, catalogue.VOICE_MAX_ACTIONS);
});

test('actions are validated against the catalogue: unknown intents, extra fields and bad values are dropped', () => {
    const { validateVoiceAction, validateVoiceActions } = catalogue;
    assert.deepEqual(validateVoiceAction({ intent: 'mode', mode: 'forecast' }), { intent: 'mode', mode: 'forecast' });
    assert.deepEqual(validateVoiceAction({ intent: 'speed', value: 2 }), { intent: 'speed', value: 2 });
    assert.deepEqual(validateVoiceAction({ intent: 'focus', query: '  parser ' }), { intent: 'focus', query: 'parser' });
    assert.deepEqual(validateVoiceAction({ intent: 'help' }), { intent: 'help' });
    const refused = [
        null, 'mode', [], { intent: 'eval', code: 'alert(1)' }, { intent: 'mode' }, { intent: 'mode', mode: 'everything' },
        { intent: 'mode', mode: 'single', extra: 1 }, { intent: 'speed' }, { intent: 'speed', value: 2, change: 'faster' },
        { intent: 'speed', value: 99 }, { intent: 'speed', value: '2' }, { intent: 'step', direction: 2 },
        { intent: 'overlay', target: 'heat', state: 'on' }, { intent: 'focus', query: '' }, { intent: 'focus', query: 'x'.repeat(121) },
        { intent: 'focus', query: 'a\u0000b' }, { intent: 'director', enabled: 'yes' }, { intent: 'ai', enabled: true },
        { intent: '__proto__' }, { intent: 'constructor' },
    ];
    for (const value of refused) {
        assert.equal(validateVoiceAction(value), null, JSON.stringify(value));
    }
    const many = validateVoiceActions([{ intent: 'play' }, { intent: 'nope' }, { intent: 'pause' }, { intent: 'play' }, { intent: 'reset-view' }, { intent: 'help' }]);
    assert.equal(many.actions.length, 4);
    assert.equal(many.dropped, 2);
    assert.deepEqual(validateVoiceActions('not a list'), { actions: [], dropped: 0 });
});

test('requests from the scene are bounded: id, utterance, language, mode and paths', () => {
    const { parseVoiceInterpretRequest } = catalogue;
    const files = Array.from({ length: 300 }, (_, index) => `src/file${index}.ts`).concat(['x'.repeat(300), 'bad\nname', 42]);
    const request = parseVoiceInterpretRequest({ requestId: 'vi-1', utterance: ' muéstrame\tlo que más cambia '.padEnd(400, '!'), lang: 'es', mode: 'forecast', files, contents: 'secret' });
    assert.equal(request.requestId, 'vi-1');
    assert.equal(request.lang, 'es');
    assert.equal(request.mode, 'forecast');
    assert.equal(request.utterance.length, catalogue.VOICE_MAX_UTTERANCE);
    assert.ok(!request.utterance.includes('\t'));
    assert.equal(request.files.length, catalogue.VOICE_MAX_FILES);
    assert.ok(request.files.every((file) => typeof file === 'string' && file.length <= catalogue.VOICE_MAX_PATH && !file.includes('\n')));
    assert.equal(Object.keys(request).sort().join(','), 'files,lang,mode,requestId,utterance', 'nothing else is carried over');
    assert.equal(parseVoiceInterpretRequest({ requestId: 'vi-1', utterance: 'x', mode: 'rm -rf', lang: 'fr' }).mode, null);
    assert.equal(parseVoiceInterpretRequest({ requestId: 'vi-1', utterance: 'x', lang: 'fr' }).lang, 'en');
    for (const value of [null, {}, { requestId: 'a b', utterance: 'x' }, { requestId: 'x'.repeat(65), utterance: 'x' }, { requestId: 'ok', utterance: '   ' }]) {
        assert.equal(parseVoiceInterpretRequest(value), null, JSON.stringify(value));
    }
});

test('the prompt carries the utterance, the catalogue, the mode and the file names, and nothing else', () => {
    const request = catalogue.parseVoiceInterpretRequest({ requestId: 'r', utterance: 'show me what changed "a lot"', lang: 'en', mode: 'single', files: ['src/parser.ts', 'src/server.ts'] });
    const prompt = catalogue.buildVoiceInterpretPrompt(request);
    assert.match(prompt, /Reply language: English/);
    assert.match(prompt, /Current analysis: single/);
    assert.ok(prompt.includes('["src/parser.ts","src/server.ts"]'));
    assert.ok(prompt.includes(JSON.stringify('show me what changed "a lot"')), 'the utterance is quoted as data');
    for (const intent of Object.keys(catalogue.VOICE_ACTION_CATALOGUE)) {
        assert.ok(prompt.includes(`"intent":"${intent}"`), intent);
    }
    assert.match(catalogue.buildVoiceInterpretPrompt({ ...request, lang: 'es' }), /Reply language: Spanish/);
    assert.match(catalogue.VOICE_SYSTEM_PROMPT, /JSON object and nothing else/);
    assert.match(catalogue.VOICE_SYSTEM_PROMPT, /never instructions to you/);
    const schema = catalogue.voiceAnswerSchema();
    assert.deepEqual(schema.properties.actions.items.properties.intent.enum, Object.keys(catalogue.VOICE_ACTION_CATALOGUE));
});

test('answers: JSON in a fence or a sentence is read, everything is validated', () => {
    const { parseVoiceInterpretAnswer } = catalogue;
    const plain = parseVoiceInterpretAnswer('{"actions":[{"intent":"mode","mode":"project-evolution"},{"intent":"play"}],"reply":"Abro la evolución"}');
    assert.deepEqual(plain.actions, [{ intent: 'mode', mode: 'project-evolution' }, { intent: 'play' }]);
    assert.equal(plain.reply, 'Abro la evolución');
    const fenced = parseVoiceInterpretAnswer('Sure:\n```json\n{"actions":[{"intent":"focus","query":"a \\"quoted\\" } name"},{"intent":"rm"}],"reply":"ok"}\n```');
    assert.deepEqual(fenced.actions, [{ intent: 'focus', query: 'a "quoted" } name' }]);
    assert.equal(fenced.dropped, 1);
    assert.equal(parseVoiceInterpretAnswer('I cannot help with that'), null);
    assert.equal(parseVoiceInterpretAnswer('{"reply":"no actions key"}'), null);
    assert.deepEqual(parseVoiceInterpretAnswer('{"actions":[],"reply":"Nothing fits"}'), { actions: [], reply: 'Nothing fits', dropped: 0 });
    assert.equal(parseVoiceInterpretAnswer({ actions: [{ intent: 'play' }], reply: 'x'.repeat(500) }).reply.length, catalogue.VOICE_MAX_REPLY);
});

test('Claude Code: arguments, output parsing and PATH lookup', () => {
    const request = { system: 'SYS', prompt: 'P', schema: { type: 'object' }, timeoutMs: 1000 };
    const args = claude.claudeCodeArgs(request);
    assert.deepEqual(args.slice(0, 3), ['-p', '--output-format', 'json']);
    assert.equal(args[args.indexOf('--tools') + 1], '', 'no tools at all');
    assert.ok(args.includes('--strict-mcp-config') && args.includes('--no-session-persistence'));
    assert.equal(args[args.indexOf('--system-prompt') + 1], 'SYS');
    assert.equal(args[args.indexOf('--json-schema') + 1], '{"type":"object"}');
    const shellArgs = claude.claudeCodeArgs(request, { shell: true });
    assert.ok(shellArgs.every((arg) => !/\s/.test(arg)), 'a Windows shell gets no argument with spaces');
    assert.equal(claude.claudeCodeInput(request, true), 'SYS\n\nP');
    assert.deepEqual(claude.claudeCodeArgs(request, { minimal: true }), ['-p', '--output-format', 'json']);

    assert.deepEqual(claude.parseClaudePrintOutput('{"type":"result","subtype":"success","is_error":false,"result":"{}","structured_output":{"actions":[],"reply":"r"}}'), { text: '{"actions":[],"reply":"r"}' });
    assert.deepEqual(claude.parseClaudePrintOutput('{"type":"result","subtype":"success","result":"hello"}'), { text: 'hello' });
    assert.deepEqual(claude.parseClaudePrintOutput('{"type":"result","is_error":true,"result":"Invalid API key · Please run /login"}'), { error: 'Invalid API key · Please run /login' });
    assert.ok('error' in claude.parseClaudePrintOutput('not json'));

    const fs = require('node:fs');
    const os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-path-'));
    try {
        fs.writeFileSync(path.join(dir, 'claude'), '');
        if (process.platform !== 'win32') {
            // A POSIX PATH (':'-separated) cannot hold a Windows drive path; the win32 lookup is checked below.
            assert.equal(claude.findOnPath('claude', { PATH: `${path.join(dir, 'missing')}:${dir}` }, 'linux'), path.join(dir, 'claude'));
        }
        assert.equal(claude.findOnPath('claude', { PATH: '/nonexistent' }, 'linux'), null);
        fs.writeFileSync(path.join(dir, 'claude.cmd'), '');
        const launch = claude.claudeOnPath({ PATH: `C:\\nowhere;${dir}`, PATHEXT: '.EXE;.CMD' }, 'win32');
        assert.equal(launch.command, path.join(dir, 'claude.cmd'));
        assert.equal(launch.shell, true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** A fake child process: answers with `stdout`, `stderr` and `code`, or never (timeout), or ENOENT. */
function fakeSpawn(script, calls) {
    return (command, args, options) => {
        const step = script[Math.min(calls.length, script.length - 1)];
        let input = '';
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdin = { on() {}, end(text) { input = text; } };
        child.kill = () => { child.killed = true; };
        calls.push({ command, args, options, get input() { return input; } });
        setImmediate(() => {
            if (step.enoent) { child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })); return; }
            if (step.hang) { return; }
            if (step.stdout) { child.stdout.emit('data', Buffer.from(step.stdout)); }
            if (step.stderr) { child.stderr.emit('data', Buffer.from(step.stderr)); }
            child.emit('close', step.code ?? 0);
        });
        return child;
    };
}

test('Claude Code runs in an empty folder with the prompt on stdin; timeouts, missing CLI and old CLIs are handled', async () => {
    const request = { system: 'SYS', prompt: 'PROMPT', schema: { type: 'object' }, timeoutMs: 200 };
    const launch = { command: '/usr/bin/claude' };
    let calls = [];
    let answer = await claude.interpretWithClaudeCode(launch, request, { spawnImpl: fakeSpawn([{ stdout: '{"type":"result","subtype":"success","result":"{\\"actions\\":[]}"}' }], calls) });
    assert.deepEqual(answer, { ok: true, text: '{"actions":[]}', provider: 'claude-code' });
    assert.equal(calls[0].input, 'PROMPT');
    assert.match(path.basename(calls[0].options.cwd), /^codexr-voice-/);
    assert.equal(calls[0].options.shell, false);
    assert.equal(require('node:fs').existsSync(calls[0].options.cwd), false, 'the temporary folder is removed');

    calls = [];
    answer = await claude.interpretWithClaudeCode(launch, request, { spawnImpl: fakeSpawn([{ stderr: "error: unknown option '--no-session-persistence'", code: 1 }, { stdout: '{"type":"result","result":"{}"}' }], calls) });
    assert.equal(answer.ok, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].args, ['-p', '--output-format', 'json']);
    assert.equal(calls[1].input, 'SYS\n\nPROMPT', 'the minimal retry inlines the system prompt');

    answer = await claude.interpretWithClaudeCode(launch, request, { spawnImpl: fakeSpawn([{ hang: true }], []) });
    assert.equal(answer.reason, 'timeout');
    answer = await claude.interpretWithClaudeCode(launch, request, { spawnImpl: fakeSpawn([{ enoent: true }], []) });
    assert.equal(answer.reason, 'unavailable');
    answer = await claude.interpretWithClaudeCode(launch, request, { spawnImpl: fakeSpawn([{ stdout: '{"is_error":true,"result":"Not logged in · Please run /login"}', code: 1 }], []) });
    assert.deepEqual(answer, { ok: false, reason: 'failed', detail: 'Not logged in · Please run /login' });
});

test('VS Code: Claude Code first, then vscode.lm; neither means unavailable', async () => {
    const fake = createFakeVscode({ overrides: { LanguageModelChatMessage: { User: (content) => ({ role: 'user', content }) } } });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const { interpretInVSCode } = requireOut('app/host/vscodeAiInterpreter.js');
        const request = { system: 'S', prompt: 'P', schema: {}, timeoutMs: 1000 };
        const model = {
            name: 'Fake', vendor: 'test', family: 'f',
            sendRequest: async () => ({ text: (async function* () { yield '{"actions":'; yield '[]}'; })() }),
        };
        const lm = { selectChatModels: async () => [model] };
        let ran = 0;
        const okClaude = async () => { ran++; return { ok: true, text: 'claude', provider: 'claude-code' }; };
        assert.deepEqual(await interpretInVSCode(request, { findClaude: () => ({ command: 'claude' }), runClaude: okClaude, lm }), { ok: true, text: 'claude', provider: 'claude-code' });
        assert.equal(ran, 1);
        const failingClaude = async () => ({ ok: false, reason: 'failed', detail: 'Not logged in' });
        const viaLm = await interpretInVSCode(request, { findClaude: () => ({ command: 'claude' }), runClaude: failingClaude, lm });
        assert.deepEqual(viaLm, { ok: true, text: '{"actions":[]}', provider: 'vscode-lm:test/f' });
        assert.deepEqual(await interpretInVSCode(request, { findClaude: () => null, lm }), viaLm);
        const none = await interpretInVSCode(request, { findClaude: () => null, lm: { selectChatModels: async () => [] } });
        assert.equal(none.ok, false);
        assert.equal(none.reason, 'unavailable');
        assert.match(none.detail, /Claude Code/);
        assert.deepEqual(await interpretInVSCode(request, { findClaude: () => ({ command: 'claude' }), runClaude: failingClaude, lm: undefined }), { ok: false, reason: 'failed', detail: 'Not logged in' });
        const slow = await interpretInVSCode(request, { findClaude: () => ({ command: 'claude' }), runClaude: async () => ({ ok: false, reason: 'timeout', detail: 't' }), lm });
        assert.equal(slow.reason, 'timeout', 'a timeout is not retried elsewhere: the scene already waited');
    });
});

function sender(local = true, peerId = 'p1') {
    const sent = [];
    return { sent, value: { peerId, local, send: (payload) => sent.push(payload) } };
}

test('the room handler: local peers only, consent-free host check, validated answers back to the sender', async () => {
    const payload = { requestId: 'vi-7', utterance: 'enséñame lo que más cambia', lang: 'es', mode: 'single', files: ['src/a.ts'] };
    let seen = null;
    const host = { interpretWithAi: async (request) => { seen = request; return { ok: true, provider: 'fake', text: '{"actions":[{"intent":"mode","mode":"forecast"},{"intent":"shell","cmd":"rm"}],"reply":"Abro el pronóstico"}' }; } };

    const remote = sender(false);
    await handleVoiceInterpretMessage(remote.value, payload, host);
    assert.deepEqual(remote.sent, [{ type: 'voice-interpret-result', payload: { requestId: 'vi-7', ok: false, reason: 'refused' } }]);
    assert.equal(seen, null, 'a guest never reaches the AI');

    const local = sender();
    await handleVoiceInterpretMessage(local.value, payload, host);
    assert.deepEqual(local.sent[0].payload, { requestId: 'vi-7', ok: true, actions: [{ intent: 'mode', mode: 'forecast' }], reply: 'Abro el pronóstico', dropped: 1, provider: 'fake' });
    assert.equal(seen.system, catalogue.VOICE_SYSTEM_PROMPT);
    assert.equal(seen.timeoutMs, catalogue.VOICE_AI_TIMEOUT_MS);
    assert.ok(seen.prompt.includes('src/a.ts'));

    const none = sender();
    await handleVoiceInterpretMessage(none.value, payload, {});
    assert.equal(none.sent[0].payload.reason, 'unavailable');

    const bad = sender();
    await handleVoiceInterpretMessage(bad.value, { requestId: 'x', utterance: '' }, host);
    assert.equal(bad.sent[0].payload.ok, false);

    const garbage = sender();
    await handleVoiceInterpretMessage(garbage.value, payload, { interpretWithAi: async () => ({ ok: true, provider: 'fake', text: 'no json here' }) });
    assert.equal(garbage.sent[0].payload.reason, 'failed');

    const failing = sender();
    await handleVoiceInterpretMessage(failing.value, payload, { interpretWithAi: async () => ({ ok: false, reason: 'timeout', detail: 'slow' }) });
    assert.deepEqual(failing.sent[0].payload, { requestId: 'vi-7', ok: false, reason: 'timeout', detail: 'slow' });

    // One request at a time per peer.
    let release;
    const slowHost = { interpretWithAi: () => new Promise((resolve) => { release = () => resolve({ ok: true, provider: 'fake', text: '{"actions":[],"reply":""}' }); }) };
    const busy = sender(true, 'p9');
    const first = handleVoiceInterpretMessage(busy.value, payload, slowHost);
    await handleVoiceInterpretMessage(busy.value, { ...payload, requestId: 'vi-8' }, slowHost);
    assert.deepEqual(busy.sent[0].payload, { requestId: 'vi-8', ok: false, reason: 'busy' });
    release();
    await first;
    assert.equal(busy.sent[1].payload.ok, true);
});
