// A local OpenAI-compatible model server for the acceptance scenarios: the
// IDE adds it as a local model ("Add local model", packages/local-models) and
// its local agent (apps/ide/src/localAgent) talks to it exactly as it talks
// to Ollama or LM Studio. There are no real AI accounts in the acceptance
// environment, so this is how a scenario drives a real agent chat: the agent
// loop, its tools (read_file, edit_file, run_command...), the permission
// prompts, the Changes review and the transcript are all the IDE's own; only
// the model's answers are scripted.
//
//   const model = await startMockModel({ script: [
//       { toolCalls: [{ name: 'read_file', arguments: { path: 'src/app.py' } }] },
//       { toolCalls: [{ name: 'edit_file', arguments: { path: 'src/app.py', old_string: 'a', new_string: 'b' } }] },
//       { text: 'Done: I renamed a to b.' },
//   ] });
//   model.url        -> 'http://127.0.0.1:<port>/v1' (the address to type in the form)
//   model.requests   -> every request received: { method, path, body, at }
//   model.chats()    -> only the POST /v1/chat/completions bodies
//   model.push(turn) -> appends turns to the script while the scenario runs
//   await model.close()
//
// Each chat completion request consumes the next turn of the script. A turn:
//   { text: 'Markdown answer' }                       streamed in chunks
//   { toolCalls: [{ name, arguments }], text? }       the model asks for tools (arguments: object or JSON text)
//   { error: { status: 500, message: '...' } }        the server fails the request
//   { hangUntilAbort: true, text? }                   streams `text`, then never finishes (until the client aborts)
//   (request) => turn                                  computed from the request (e.g. echo the tool result)
// Options per turn: `delayMs` before the first chunk, `chunkDelayMs` between chunks.
// When the script is exhausted the server answers `fallback` (a plain text turn).
import http from 'node:http';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Splits text into small pieces so the stream looks like a real one (several SSE deltas). */
function chunksOf(text, size = 12) {
    const out = [];
    for (let i = 0; i < text.length; i += size) { out.push(text.slice(i, i + size)); }
    return out;
}

function readBody(req) {
    return new Promise((resolve) => {
        let raw = '';
        req.setEncoding('utf8');
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            try { resolve(raw ? JSON.parse(raw) : null); } catch { resolve(raw); }
        });
    });
}

/** The last tool result in a chat request, or null: handy for turns that react to what a tool returned. */
export function lastToolResult(body) {
    const messages = body?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role === 'tool') { return messages[i]; }
        if (messages[i].role === 'user') { return null; }
    }
    return null;
}

/** The text of the last user message in a chat request. */
export function lastUserText(body) {
    const messages = body?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role === 'user') { return typeof messages[i].content === 'string' ? messages[i].content : JSON.stringify(messages[i].content); }
    }
    return '';
}

/**
 * Starts the server on 127.0.0.1 and a free port.
 * @param {{ script?: Array<object|Function>, model?: string, models?: string[], fallback?: string }} options
 */
export async function startMockModel({ script = [], model = 'mock-coder', models, fallback = 'The mock model has no more scripted answers.' } = {}) {
    const queue = [...script];
    const requests = [];
    const open = new Set();
    let callCounter = 0;
    const modelIds = models ?? [model];

    const server = http.createServer(async (req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        const url = new URL(req.url, 'http://127.0.0.1');
        const body = req.method === 'POST' ? await readBody(req) : null;
        const record = { method: req.method, path: url.pathname, body, at: Date.now(), aborted: false };
        requests.push(record);
        // The client hung up before the answer ended (Stop / Esc Esc aborts the model request).
        res.on('close', () => { if (!res.writableEnded) { record.aborted = true; } });

        if (req.method === 'GET' && /\/models$/.test(url.pathname)) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ object: 'list', data: modelIds.map((id) => ({ id, object: 'model', owned_by: 'acceptance' })) }));
            return;
        }
        if (req.method !== 'POST' || !/\/chat\/completions$/.test(url.pathname)) {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: `no route ${req.method} ${url.pathname}` } }));
            return;
        }

        let turn = queue.length > 0 ? queue.shift() : { text: fallback };
        if (typeof turn === 'function') { turn = await turn(body, requests) ?? { text: fallback }; }
        record.turn = turn;
        if (turn.delayMs) { await sleep(turn.delayMs); }

        if (turn.error) {
            res.writeHead(turn.error.status ?? 500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: turn.error.message ?? 'mock failure', type: 'server_error' } }));
            return;
        }

        const id = `chatcmpl-mock-${requests.length}`;
        const created = Math.floor(Date.now() / 1000);
        const calls = (turn.toolCalls ?? []).map((call) => ({
            id: call.id ?? `call_mock_${++callCounter}`,
            name: call.name,
            arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}),
        }));
        const finish = calls.length > 0 ? 'tool_calls' : 'stop';
        const text = turn.text ?? '';
        const usage = { prompt_tokens: 100 + requests.length, completion_tokens: Math.max(1, Math.ceil(text.length / 4)), total_tokens: 0 };

        if (body?.stream === false || body?.stream === undefined) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
                id, object: 'chat.completion', created, model: body?.model ?? model,
                choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content: text || (calls.length ? null : ''), ...(calls.length ? { tool_calls: calls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })) } : {}) } }],
                usage,
            }));
            return;
        }

        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        const send = (payload) => { if (!res.writableEnded && !res.destroyed) { res.write(`data: ${JSON.stringify(payload)}\n\n`); } };
        const delta = (d, finishReason = null) => send({ id, object: 'chat.completion.chunk', created, model: body?.model ?? model, choices: [{ index: 0, delta: d, finish_reason: finishReason }] });
        delta({ role: 'assistant', content: '' });
        for (const piece of chunksOf(text)) {
            if (res.destroyed) { return; }
            delta({ content: piece });
            if (turn.chunkDelayMs) { await sleep(turn.chunkDelayMs); }
        }
        if (turn.hangUntilAbort) {
            // Keeps the stream open; the client's Stop aborts the request (recorded as `aborted`).
            const keepAlive = setInterval(() => { if (!res.destroyed) { res.write(': keep-alive\n\n'); } }, 1000);
            res.on('close', () => clearInterval(keepAlive));
            return;
        }
        calls.forEach((call, index) => {
            // Fragmented as real servers send them: id + name first, the arguments after.
            delta({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: '' } }] });
            for (const piece of chunksOf(call.arguments, 40)) { delta({ tool_calls: [{ index, function: { arguments: piece } }] }); }
        });
        delta({}, finish);
        send({ id, object: 'chat.completion.chunk', created, model: body?.model ?? model, choices: [], usage });
        res.write('data: [DONE]\n\n');
        res.end();
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}/v1`,
        port,
        model,
        requests,
        /** The chat completion request bodies, in order. */
        chats: () => requests.filter((entry) => entry.path.endsWith('/chat/completions')).map((entry) => entry.body),
        /** Turns still waiting in the script. */
        pending: () => queue.length,
        push: (...turns) => { queue.push(...turns); },
        close: () => new Promise((resolve) => {
            for (const res of open) { res.destroy(); }
            server.close(() => resolve());
        }),
    };
}

// CLI: `node acceptance/fixtures/mockModel.mjs` serves a model that greets and lists the root folder (for trying it by hand).
if (import.meta.url === `file://${process.argv[1]}`) {
    const mock = await startMockModel({ script: [{ toolCalls: [{ name: 'list_directory', arguments: { path: '' } }] }, (body) => ({ text: `I listed the folder:\n\n\`\`\`\n${lastToolResult(body)?.content ?? ''}\n\`\`\`` })] });
    console.log(`mock model on ${mock.url} (model ${mock.model}); Ctrl+C to stop`);
}
