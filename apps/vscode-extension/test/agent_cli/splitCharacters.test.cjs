const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');

const core = path.resolve(__dirname, '..', '..', 'out', 'core');
const { createStdioTransport } = require(path.join(core, 'agent-context', 'mcpStdioTransport.js'));
const { peekTranscript } = require(path.join(core, 'agent-flow', 'transcriptPeek.js'));
const { JsonlTail } = require(path.join(core, 'agent-flow', 'jsonlTail.js'));
const { ClaudeCodeTranscriptParser } = require(path.join(core, 'agent-flow', 'claudeCodeTranscript.js'));

/** AI-3: a letter such as "ñ" is two bytes; a read that ends between them must not break it. */

const cutInside = (text, letter) => {
    const bytes = Buffer.from(text);
    const at = bytes.indexOf(Buffer.from(letter)) + 1;
    return [bytes.subarray(0, at), bytes.subarray(at)];
};

function tempFile(t, name) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-split-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    return path.join(folder, name);
}

test('the MCP stdio transport: one message per line, a parse error for the rest, nothing after closing', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const said = [];
    output.on('data', (chunk) => said.push(...String(chunk).trim().split('\n').map((line) => JSON.parse(line))));
    const heard = [];
    const transport = createStdioTransport({ input, output });
    transport.onMessage((message) => heard.push(message));
    input.write('{"id":1}\r\n\n{"id"');
    input.write(':2}\nnot json\n');
    await new Promise(setImmediate);
    assert.deepEqual(heard, [{ id: 1 }, { id: 2 }]);
    assert.deepEqual(said, [{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: a line was not JSON.' } }]);
    await transport.send({ jsonrpc: '2.0', id: 1, result: {} });
    await transport.close();
    input.write('{"id":3}\n');
    await new Promise(setImmediate);
    assert.equal(heard.length, 2);
    assert.deepEqual(said[1], { jsonrpc: '2.0', id: 1, result: {} });
});

test('the MCP stdio transport keeps a letter that two reads share', async () => {
    const input = new PassThrough();
    const heard = [];
    createStdioTransport({ input, output: new PassThrough() }).onMessage((message) => heard.push(message));
    for (const part of cutInside('{"text":"mañana"}\n', 'ñ')) {
        input.write(part);
        await new Promise(setImmediate);
    }
    assert.deepEqual(heard, [{ text: 'mañana' }]);
});

test('a chat title keeps a letter that two listings share', (t) => {
    const file = tempFile(t, 'chat.jsonl');
    const line = `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-01T10:00:00.000Z', cwd: '/p', message: { role: 'user', content: 'Revisa el diseño' } })}\n`;
    fs.writeFileSync(file, line);
    const [first] = cutInside(line, 'ñ');
    const peek = () => peekTranscript(file, () => new ClaudeCodeTranscriptParser(), first.length);
    assert.equal(peek().prompt, '');
    assert.deepEqual(peek(), { cwd: '/p', prompt: 'Revisa el diseño' });
});

test('a followed transcript keeps a letter written in two halves, and forgets a half one when the file starts again', (t) => {
    const file = tempFile(t, 'followed.jsonl');
    const [first, second] = cutInside('uno\ncaña\n', 'ñ');
    fs.writeFileSync(file, first);
    const tail = new JsonlTail(file, { pushLine: (line) => [line] });
    assert.deepEqual(tail.read(), ['uno']);
    fs.appendFileSync(file, second);
    assert.deepEqual(tail.read(), ['caña']);
    fs.appendFileSync(file, first);
    assert.deepEqual(tail.read(), ['uno']);
    fs.writeFileSync(file, 'dos\n');
    assert.deepEqual(tail.read(), ['dos']);
});
