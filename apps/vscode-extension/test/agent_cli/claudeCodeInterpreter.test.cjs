const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { findOnPath, claudeOnPath } = require('../../out/core/agent-cli/claudeCli.js');
const { interpretWithClaudeCode } = require('../../out/core/voice/claudeCodeInterpreter.js');

/** How Code-XR starts the person's own Claude Code for one answer (#682): what it runs, sends and reads. */

const REQUEST = { system: 'You are "short".', prompt: 'Which file?', schema: { type: 'object' }, timeoutMs: 5000 };

/** A spawn that answers each call with the next of `replies`; `record` keeps what was started and its stdin. */
function fakeSpawn(replies, record = []) {
    return (command, args, options) => {
        const reply = replies[Math.min(record.length, replies.length - 1)];
        const call = { command, args, options, input: '', cwdExisted: fs.existsSync(options.cwd), killed: false };
        record.push(call);
        if (reply.throws) { throw new Error('spawn failed'); }
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.kill = () => { call.killed = true; };
        child.stdin.on('data', (chunk) => { call.input += chunk; });
        child.stdin.on('finish', () => setImmediate(() => {
            if (reply.error) { child.emit('error', Object.assign(new Error('no'), { code: reply.error })); return; }
            if (reply.hangs) { return; }
            for (const chunk of [].concat(reply.stdout ?? [])) { child.stdout.write(chunk); }
            for (const chunk of [].concat(reply.stderr ?? [])) { child.stderr.write(chunk); }
            setImmediate(() => child.emit('close', reply.code ?? 0));
        }));
        return child;
    };
}

const answer = (fields) => JSON.stringify({ type: 'result', subtype: 'success', ...fields });

test('one answer: no tools, no servers, nothing saved, an empty folder of its own, the prompt on stdin', async () => {
    const record = [];
    const result = await interpretWithClaudeCode({ command: '/bin/claude', prefixArgs: ['cli.js'] }, REQUEST, { env: { PATH: '/bin' }, spawnImpl: fakeSpawn([{ stdout: answer({ result: 'x', structured_output: { file: 'a.ts' } }) }], record) });
    assert.deepEqual(result, { ok: true, text: '{"file":"a.ts"}', provider: 'claude-code' });
    assert.equal(record.length, 1);
    const [call] = record;
    assert.equal(call.command, '/bin/claude');
    assert.deepEqual(call.args, ['cli.js', '-p', '--output-format', 'json', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--system-prompt', REQUEST.system, '--json-schema', '{"type":"object"}']);
    assert.equal(call.input, 'Which file?');
    assert.deepEqual(call.options.env, { PATH: '/bin' });
    assert.equal(call.options.windowsHide, true);
    assert.ok(!call.options.shell);
    assert.ok(call.cwdExisted && !fs.existsSync(call.options.cwd), 'its folder is made for the call and removed after it');
});

test('an older Claude Code that refuses a flag is asked once more with the plain ones', async () => {
    const record = [];
    const spawnImpl = fakeSpawn([{ code: 1, stderr: "error: unknown option '--tools'\n" }, { stdout: answer({ result: 'yes' }) }], record);
    assert.deepEqual(await interpretWithClaudeCode({ command: 'claude' }, REQUEST, { spawnImpl }), { ok: true, text: 'yes', provider: 'claude-code' });
    assert.deepEqual(record[1].args, ['-p', '--output-format', 'json']);
    assert.equal(record[1].input, `${REQUEST.system}\n\n${REQUEST.prompt}`);
});

test('each failure says why', async () => {
    const run = (reply, request = REQUEST, record = []) => interpretWithClaudeCode({ command: 'claude' }, request, { spawnImpl: fakeSpawn([reply], record) });
    const missing = { ok: false, reason: 'unavailable', detail: 'Claude Code (the claude command) was not found' };
    assert.deepEqual(await run({ throws: true }), missing);
    assert.deepEqual(await run({ error: 'ENOENT' }), missing);
    assert.deepEqual(await run({ error: 'EACCES' }), { ok: false, reason: 'failed', detail: 'Claude Code exited with code null' });
    assert.deepEqual(await run({ code: 1, stderr: '\n  Invalid API key \nmore' }), { ok: false, reason: 'failed', detail: 'Invalid API key' });
    assert.deepEqual(await run({ code: 3 }), { ok: false, reason: 'failed', detail: 'Claude Code exited with code 3' });
    assert.deepEqual(await run({ stdout: 'hello' }), { ok: false, reason: 'failed', detail: 'Claude Code did not answer with JSON' });
    assert.deepEqual(await run({ stdout: answer({ result: '' }) }), { ok: false, reason: 'failed', detail: 'Claude Code returned an empty answer' });
    assert.deepEqual(await run({ stdout: answer({ is_error: true, result: 'Usage limit' }) }), { ok: false, reason: 'failed', detail: 'Usage limit' });
    const record = [];
    assert.deepEqual(await run({ hangs: true }, { ...REQUEST, timeoutMs: 30 }, record), { ok: false, reason: 'timeout', detail: 'Claude Code did not answer in time' });
    assert.equal(record[0].killed, true);
});

test('claude is looked for on PATH; a .cmd on Windows needs cmd.exe', (t) => {
    const os = require('node:os');
    const path = require('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-path-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    assert.equal(findOnPath('claude', { PATH: dir }, 'linux'), null);
    assert.equal(claudeOnPath({ PATH: dir }, 'linux'), null);
    fs.mkdirSync(path.join(dir, 'claude'));
    assert.equal(findOnPath('claude', { PATH: dir }, 'linux'), null, 'a folder is not a program');
    fs.rmSync(path.join(dir, 'claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'claude'), '');
    fs.writeFileSync(path.join(dir, 'claude.cmd'), '');
    if (process.platform !== 'win32') { // A folder with a drive ("C:") cannot be in a list separated by ":".
        assert.deepEqual(claudeOnPath({ PATH: `/nowhere:${dir}` }, 'linux'), { command: path.join(dir, 'claude'), shell: false });
    }
    assert.deepEqual(claudeOnPath({ Path: `C:/nowhere;${dir}` }, 'win32'), { command: path.join(dir, 'claude.cmd'), shell: true });
    fs.writeFileSync(path.join(dir, 'claude.exe'), '');
    assert.deepEqual(claudeOnPath({ Path: dir, PATHEXT: '.EXE;.CMD' }, 'win32'), { command: path.join(dir, 'claude.exe'), shell: false });
});

test('AI-2: claude.cmd starts from a folder with a space, and the arguments stay whole', async () => {
    const record = [];
    const launch = { command: 'C:\\Users\\Ana Gil\\npm\\claude.cmd', shell: true };
    const spawnImpl = fakeSpawn([{ stdout: answer({ result: 'yes' }) }], record);
    assert.deepEqual(await interpretWithClaudeCode(launch, REQUEST, { spawnImpl }), { ok: true, text: 'yes', provider: 'claude-code' });
    const [call] = record;
    // Node joins command and arguments with bare spaces when `shell` is on: the line is written for cmd.exe here instead.
    assert.ok(!call.options.shell);
    assert.equal(call.options.windowsVerbatimArguments, true);
    assert.deepEqual(call.args.slice(0, 3), ['/d', '/s', '/c']);
    const line = call.args[3].slice(1, -1);
    assert.ok(line.startsWith('C:\\Users\\Ana^ Gil\\npm\\claude.cmd '), line);
    // What cmd.exe leaves once it has read its carets: an empty --tools, and the instructions on stdin.
    assert.equal(line.replace(/\^(.)/g, '$1').slice(launch.command.length + 1), '"-p" "--output-format" "json" "--model" "haiku" "--tools" "" "--strict-mcp-config" "--no-session-persistence"');
    assert.equal(call.input, `${REQUEST.system}\n\n${REQUEST.prompt}`);
});

test('AI-3: a letter that falls across two reads of the answer, or of an error, is not broken', async () => {
    const cut = (text) => {
        const bytes = Buffer.from(text);
        const at = bytes.indexOf(Buffer.from('ñ')) + 1;
        return [bytes.subarray(0, at), bytes.subarray(at)];
    };
    const run = (reply) => interpretWithClaudeCode({ command: 'claude' }, REQUEST, { spawnImpl: fakeSpawn([reply]) });
    assert.equal((await run({ stdout: cut(answer({ result: 'mañana' })) })).text, 'mañana');
    assert.equal((await run({ code: 1, stderr: cut('Contraseña caducada') })).detail, 'Contraseña caducada');
});
