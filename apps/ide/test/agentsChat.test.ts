import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentChatEvent, ChatMessageView } from '../src/shared/agents.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { KeyVault, type SecretCipher } from '../src/main/agents/keyVault.ts';
import { ProviderRegistry } from '../src/main/agents/providerRegistry.ts';
import { AgentProfiles, parseProfile, STARTER_AGENTS } from '../src/main/agents/agentProfiles.ts';
import { ChatSessions, sessionToMarkdown, titleFrom } from '../src/main/agents/chatSessions.ts';
import { AgentChat, fitHistory, type ChatWindow } from '../src/main/agents/agentChat.ts';
import { ToolCatalog } from '../src/main/agents/tools/toolCatalog.ts';
import { WORKSPACE_TOOLS } from '../src/main/agents/tools/workspaceTools.ts';
import { delegateTaskTool } from '../src/main/agents/tools/delegateTool.ts';
import { ANALYSIS_TOOLS, dependenciesReport, evolutionReport, hotspotsReport, metricsReport } from '../src/main/agents/tools/analysisTools.ts';
import type { AgentTool, ToolWorkspace } from '../src/main/agents/tools/toolTypes.ts';
import { buildAttachmentContext } from '../src/main/agents/attachments.ts';
import { applyReplacements, proposeEditTool } from '../src/main/agents/tools/editTools.ts';
import { capOutput, plainOutput, ptyCommandRunner, runCommandTool, shellInvocation } from '../src/main/agents/tools/commandTool.ts';
import type { PtyProcess } from '../src/main/terminal/pty.ts';
import { applyHunks, diffLines, matchLineEndings } from '../src/shared/lineDiff.ts';
import type { FetchLike } from '../src/main/agents/providers/types.ts';
import { parseInline, parseMarkdown } from '../src/renderer/agents/markdownModel.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-chat-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const cipher: SecretCipher = {
    isAvailable: () => true,
    backend: () => 'gnome_libsecret',
    encrypt: (plain) => Buffer.from(Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x55)),
    decrypt: (data) => Buffer.from(data.map((byte) => byte ^ 0x55)).toString('utf8'),
};

function sse(chunks: readonly string[]): Response {
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({ start(controller) { for (const chunk of chunks) { controller.enqueue(encoder.encode(chunk)); } controller.close(); } }));
}

/** An in-memory folder: `ignored.txt` exists but is git-ignored, like quick open would skip it. */
function fakeWorkspace(files: Readonly<Record<string, string>>): ToolWorkspace {
    return {
        root: '/fake/project',
        listDirectory: (relative) => {
            const inside = Object.keys(files).filter((file) => relative === '' || file.startsWith(`${String(relative)}/`));
            return relative !== '' && inside.length === 0
                ? Promise.reject(new Error('ENOENT: no such file or directory'))
                : Promise.resolve(inside.map((file) => ({ name: file, path: file, kind: 'file' as const, ignored: false })));
        },
        readFile: (relative) => {
            const text = files[String(relative)];
            return text === undefined ? Promise.reject(new Error('ENOENT: no such file or directory')) : Promise.resolve({ kind: 'text' as const, path: String(relative), text, mtimeMs: 0 });
        },
        listFiles: () => Promise.resolve({ files: Object.keys(files).filter((file) => file !== 'ignored.txt'), truncated: false }),
        search: () => Promise.resolve({ files: 0, matches: 0, limitHit: false, cancelled: false }),
    };
}

function windowOf(events: AgentChatEvent[], workspace: ToolWorkspace | null = null, onEvent?: (event: AgentChatEvent) => void): ChatWindow {
    return { workspace, emit: (event) => { events.push(event); onEvent?.(event); } };
}

const quiet: ChatWindow = { workspace: null, emit: () => undefined };

/** A risky tool for the approval tests; records whether it ran. */
function riskyTool(log: string[]): AgentTool {
    return {
        name: 'touch_file',
        title: 'Touch a file',
        description: 'Test tool that pretends to change a file.',
        risk: 'write',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
        preview: (args) => ({ summary: `touch ${String(args['path'])}`, detail: `Will touch ${String(args['path'])}` }),
        run: (args) => { log.push(String(args['path'])); return Promise.resolve('touched'); },
    };
}

function toolCallChunk(id: string, name: string, args: string): Response {
    return sse([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } }] })}\n\n`,
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
    ]);
}

let counter = 0;
async function setup(fetchImpl: FetchLike, extraTools: readonly AgentTool[] = []) {
    counter += 1;
    const dir = path.join(base, `case-${counter}`);
    const providers = new ProviderRegistry(new JsonKeyValueStore(path.join(dir, 'providers.json')), new KeyVault(path.join(dir, 'keys.json'), cipher), fetchImpl);
    const profiles = new AgentProfiles(new JsonKeyValueStore(path.join(dir, 'agents.json')));
    const sessions = new ChatSessions(path.join(dir, 'sessions'));
    const tools = new ToolCatalog([...WORKSPACE_TOOLS, ...ANALYSIS_TOOLS, ...extraTools]);
    const chat = new AgentChat(providers, profiles, sessions, tools);
    const provider = await providers.save({ kind: 'openai', apiKey: 'sk-test-0123456789' });
    const [assistant] = await profiles.list();
    assert.ok(assistant);
    const agent = await profiles.save({ ...assistant, providerId: provider.id, model: 'gpt-test', tools: [...assistant.tools, ...extraTools.map((tool) => tool.name)] }, assistant.id);
    return { dir, providers, profiles, sessions, chat, agent, provider };
}

describe('AgentProfiles', () => {
    it('seeds the starters unbound, validates input, and unbinds a removed provider', async () => {
        const profiles = new AgentProfiles(new JsonKeyValueStore(path.join(base, 'profiles', 'agents.json')));
        const seeded = await profiles.list();
        assert.deepEqual(seeded.map((agent) => agent.name), STARTER_AGENTS.map((agent) => agent.name));
        assert.ok(seeded.every((agent) => agent.providerId === '' && agent.model === ''));
        const saved = await profiles.save({ name: ' Reviewer ', providerId: 'p1', model: 'm', instructions: 'x', temperature: 0.5, tools: [] });
        assert.equal(saved.name, 'Reviewer');
        await profiles.unbindProvider('p1');
        assert.equal((await profiles.get(saved.id))?.providerId, '');
        assert.throws(() => parseProfile({ name: '', providerId: '', model: '', instructions: '', tools: [] }), /needs a name/);
        assert.throws(() => parseProfile({ name: 'a', temperature: 3, tools: [] }), /between 0 and 2/);
        assert.throws(() => parseProfile({ name: 'a', tools: [1] }), /Invalid tools/);
        await profiles.remove(saved.id);
        assert.equal(await profiles.get(saved.id), undefined);
    });
});

describe('ChatSessions', () => {
    it('keeps chats per folder, refuses ids that could leave the folder, exports Markdown', async () => {
        const sessions = new ChatSessions(path.join(base, 'sessions'));
        const a = await sessions.create('/work/a', 'agent');
        await sessions.create('/work/b', 'agent');
        assert.deepEqual((await sessions.list('/work/a')).map((session) => session.id), [a.id]);
        assert.equal((await sessions.list(null)).length, 0);
        await assert.rejects(sessions.get('/work/a', '../../etc/passwd'), /no longer exists/);
        const renamed = await sessions.rename('/work/a', a.id, '  Hello  ');
        assert.equal(renamed.title, 'Hello');
        const markdown = sessionToMarkdown({ ...a, title: 'T', messages: [{ role: 'user', content: 'hi', at: '' }, { role: 'assistant', content: '', at: '', error: 'boom' }] }, 'Bot');
        assert.match(markdown, /# T[\s\S]*## You\n\nhi[\s\S]*## Bot\n\n_boom_/);
        await sessions.delete('/work/a', a.id);
        assert.equal((await sessions.list('/work/a')).length, 0);
    });

    it('titles a chat from its first line', () => {
        assert.equal(titleFrom('Why is main slow?\nmore'), 'Why is main slow?');
        assert.equal(titleFrom('a '.repeat(40)).endsWith('…'), true);
        assert.equal(titleFrom('   '), 'New chat');
    });
});

describe('fitHistory', () => {
    const message = (role: 'user' | 'assistant', size: number): ChatMessageView => ({ role, content: 'x'.repeat(size), at: '' });
    it('keeps the newest messages that fit, starting with a user turn', () => {
        const history = [message('user', 50), message('assistant', 50), message('user', 50), message('assistant', 50), message('user', 50)];
        assert.deepEqual(fitHistory(history, 10_000), { kept: history, trimmed: 0 });
        const fitted = fitHistory(history, 150);
        assert.equal(fitted.kept[0]?.role, 'user');
        assert.equal(fitted.kept.length + fitted.trimmed, history.length);
        assert.ok(fitted.trimmed > 0);
        assert.equal(fitHistory([message('user', 10_000)], 10).kept.length, 1, 'the last message is always sent');
    });
});

describe('AgentChat', () => {
    it('streams an answer, stores both turns and titles the chat', async () => {
        let body: Record<string, unknown> = {};
        const { chat, agent, sessions } = await setup((_url, init) => {
            body = JSON.parse(String(init.body)) as Record<string, unknown>;
            return Promise.resolve(sse([
                'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
                'data: {"choices":[{"delta":{"content":"there"},"finish_reason":"stop"}]}\n\n',
                'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
            ]));
        });
        const session = await chat.create('/w', agent.id);
        const events: AgentChatEvent[] = [];
        await chat.send('/w', session.id, 'Explain the build', [], windowOf(events));
        assert.deepEqual(events.map((event) => event.type), ['start', 'delta', 'delta', 'end']);
        const stored = await chat.get('/w', session.id);
        assert.equal(stored.title, 'Explain the build');
        assert.deepEqual(stored.messages.map((m) => [m.role, m.content]), [['user', 'Explain the build'], ['assistant', 'Hello there']]);
        assert.deepEqual(stored.messages[1]?.usage, { inputTokens: 9, outputTokens: 2 });
        assert.equal(body['model'], 'gpt-test');
        assert.deepEqual((body['messages'] as unknown[])[0], { role: 'system', content: agent.instructions });
        assert.deepEqual((body['tools'] as Array<{ function: { name: string } }>).map((tool) => tool.function.name), ['list_directory', 'read_file', 'find_files', 'search_text', ...ANALYSIS_TOOLS.map((tool) => tool.name)]);
        assert.equal((await sessions.list('/w'))[0]?.messageCount, 2);
    });

    it('records a provider error as an assistant turn instead of throwing', async () => {
        const { chat, agent } = await setup(() => Promise.resolve(new Response('{"error":{"message":"bad key"}}', { status: 401 })));
        const session = await chat.create(null, agent.id);
        await chat.send(null, session.id, 'hi', [], quiet);
        const answer = (await chat.get(null, session.id)).messages[1];
        assert.match(answer?.error ?? '', /API key was rejected \(401\): bad key/);
    });

    it('explains an agent with no provider without calling the network', async () => {
        let called = false;
        const { chat, profiles, provider } = await setup(() => { called = true; return Promise.reject(new Error('no')); });
        const unbound = await profiles.save({ name: 'Lonely', providerId: '', model: '', instructions: '', tools: [] });
        const session = await chat.create(null, unbound.id);
        await chat.send(null, session.id, 'hi', [], quiet);
        assert.match((await chat.get(null, session.id)).messages[1]?.error ?? '', /has no provider/);
        assert.equal(called, false);
        assert.ok(provider.id);
    });

    it('stops a streaming answer and keeps what arrived', async () => {
        const { chat, agent } = await setup((_url, init) => {
            const encoder = new TextEncoder();
            return Promise.resolve(new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
                    init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
                },
            })));
        });
        const session = await chat.create(null, agent.id);
        const sending = chat.send(null, session.id, 'long task', [], windowOf([], null, (event) => {
            if (event.type === 'delta') {
                chat.stop(session.id);
            }
        }));
        await assert.rejects(chat.send(null, session.id, 'again', [], quiet), /still answering/);
        await sending;
        const answer = (await chat.get(null, session.id)).messages[1];
        assert.equal(answer?.stopped, true);
        assert.equal(answer?.content, 'partial');
    });
});

describe('AgentChat tools (A7)', () => {
    it('runs a read tool without asking and sends the result back to the model', async () => {
        const bodies: Array<Record<string, unknown>> = [];
        const { chat, agent } = await setup((_url, init) => {
            bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
            return Promise.resolve(bodies.length === 1
                ? toolCallChunk('call_1', 'read_file', '{"path":"src/a.ts"}')
                : sse(['data: {"choices":[{"delta":{"content":"It exports x."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n']));
        });
        const session = await chat.create('/w', agent.id);
        const events: AgentChatEvent[] = [];
        await chat.send('/w', session.id, 'What is in a.ts?', [], windowOf(events, fakeWorkspace({ 'src/a.ts': 'export const x = 1;' })));
        assert.equal(events.some((event) => event.type === 'approval'), false);
        const toolMessage = (bodies[1]?.['messages'] as Array<Record<string, unknown>>).find((message) => message['role'] === 'tool');
        assert.match(String(toolMessage?.['content']), /src\/a\.ts \(lines 1-1 of 1\)\n1  export const x = 1;/);
        const answer = (await chat.get('/w', session.id)).messages[1];
        assert.equal(answer?.content, 'It exports x.');
        assert.deepEqual(answer?.toolRuns?.map((run) => [run.name, run.status]), [['read_file', 'done']]);
    });

    it('asks before a risky tool; "always" remembers it on the agent, "deny" skips it', async () => {
        const log: string[] = [];
        let calls = 0;
        const { chat, agent, profiles } = await setup(() => {
            calls += 1;
            return Promise.resolve(calls % 2 === 1
                ? toolCallChunk(`call_${calls}`, 'touch_file', `{"path":"f${calls}"}`)
                : sse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n']));
        }, [riskyTool(log)]);
        const session = await chat.create(null, agent.id);

        const denied: AgentChatEvent[] = [];
        await chat.send(null, session.id, 'touch', [], windowOf(denied, null, (event) => {
            if (event.type === 'approval') {
                assert.equal(event.request.detail, 'Will touch f1');
                chat.approve(event.request.id, 'deny');
            }
        }));
        assert.deepEqual(log, []);
        assert.equal((await chat.get(null, session.id)).messages[1]?.toolRuns?.[0]?.status, 'denied');

        await chat.send(null, session.id, 'touch again', [], windowOf([], null, (event) => {
            if (event.type === 'approval') {
                chat.approve(event.request.id, 'always');
            }
        }));
        assert.deepEqual(log, ['f3']);
        assert.deepEqual((await profiles.get(agent.id))?.alwaysAllow, ['touch_file']);

        const third: AgentChatEvent[] = [];
        await chat.send(null, session.id, 'and again', [], windowOf(third));
        assert.equal(third.some((event) => event.type === 'approval'), false, 'an always-allowed tool runs without asking');
        assert.deepEqual(log, ['f3', 'f5']);
    });

    it('refuses a tool the agent was not given', async () => {
        let calls = 0;
        const { chat, agent } = await setup(() => {
            calls += 1;
            return Promise.resolve(calls === 1 ? toolCallChunk('c', 'run_command', '{}') : sse(['data: {"choices":[{"delta":{"content":"sorry"},"finish_reason":"stop"}]}\n\n']));
        });
        const session = await chat.create(null, agent.id);
        await chat.send(null, session.id, 'rm -rf', [], quiet);
        assert.equal((await chat.get(null, session.id)).messages[1]?.toolRuns?.[0]?.status, 'error');
    });
});

describe('stopping, renaming and deleting a chat that is answering (#1352)', () => {
    /** One turn with a call per path, then "ok". */
    const turn = (paths: readonly string[]): Response => sse([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: paths.map((file, index) => ({ index, id: `c${index}`, function: { name: 'touch_file', arguments: JSON.stringify({ path: file }) } })) } }] })}\n\n`,
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
    ]);
    const ok = (): Response => sse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n']);

    it('asks nothing more once it is stopped', async () => {
        const log: string[] = [];
        const { chat, agent } = await setup(() => Promise.resolve(turn(['a', 'b'])), [riskyTool(log)]);
        const session = await chat.create(null, agent.id);
        let asked = 0;
        await chat.send(null, session.id, 'touch both', [], windowOf([], null, (event) => {
            if (event.type === 'approval') {
                asked += 1;
                chat.stop(session.id);
            }
        }));
        assert.equal(asked, 1);
        assert.deepEqual(log, []);
    });

    it('an "always" counts for the rest of its turn, and keeps what changed in the agent meanwhile', async () => {
        const log: string[] = [];
        let calls = 0;
        const { chat, agent, profiles } = await setup(() => Promise.resolve((calls += 1) === 1 ? turn(['a', 'b']) : ok()), [riskyTool(log)]);
        const session = await chat.create(null, agent.id);
        let asked = 0;
        await chat.send(null, session.id, 'touch both', [], windowOf([], null, (event) => {
            if (event.type === 'approval') {
                asked += 1;
                const { id, ...input } = agent;
                void profiles.save({ ...input, instructions: 'edited' }, id).then(() => chat.approve(event.request.id, 'always'));
            }
        }));
        assert.equal(asked, 1);
        assert.deepEqual(log, ['a', 'b']);
        const now = await profiles.get(agent.id);
        assert.deepEqual([now?.instructions, now?.alwaysAllow], ['edited', ['touch_file']]);
    });

    it('keeps the new title, and does not bring a deleted chat back', async () => {
        let work: Promise<unknown> = Promise.resolve();
        const { chat, agent, sessions } = await setup(() => work.then(ok));
        const renamed = await chat.create(null, agent.id);
        const during = (start: () => Promise<unknown>) => windowOf([], null, (event) => { if (event.type === 'start') { work = start(); } });
        await chat.send(null, renamed.id, 'hi', [], during(() => sessions.rename(null, renamed.id, 'Mine')));
        const deleted = await chat.create(null, agent.id);
        await chat.send(null, deleted.id, 'hi', [], during(() => chat.delete(null, deleted.id)));
        assert.deepEqual((await sessions.list(null)).map((session) => [session.title, session.messageCount]), [['Mine', 2]]);
    });
});

describe('line diff (A8)', () => {
    it('finds the hunks and applies any subset of them', () => {
        const original = 'a\nb\nc\nd\ne';
        const proposed = 'a\nB\nc\nd\ne\nf';
        const hunks = diffLines(original, proposed);
        assert.deepEqual(hunks, [
            { originalStart: 1, originalCount: 1, modifiedStart: 1, lines: ['B'] },
            { originalStart: 5, originalCount: 0, modifiedStart: 5, lines: ['f'] },
        ]);
        assert.equal(applyHunks(original, hunks, new Set([0, 1])), proposed);
        assert.equal(applyHunks(original, hunks, new Set()), original);
        assert.equal(applyHunks(original, hunks, new Set([1])), 'a\nb\nc\nd\ne\nf');
        assert.deepEqual(diffLines('same', 'same'), []);
        assert.equal(matchLineEndings('x\r\ny', 'p\nq'), 'p\r\nq');
    });
    it('replaces exactly once or explains why not', () => {
        assert.equal(applyReplacements('let a = 1;\nlet b = 2;', [{ find: 'b = 2', replace: 'b = 3' }]), 'let a = 1;\nlet b = 3;');
        assert.throws(() => applyReplacements('x x', [{ find: 'x', replace: 'y' }]), /more than once/);
        assert.throws(() => applyReplacements('x', [{ find: 'z', replace: 'y' }]), /not in the file/);
    });
});

describe('propose_edit (A8)', () => {
    const files = { 'src/a.ts': 'const a = 1;\r\nconst b = 2;\r\n' };
    const contextWith = (outcome: 'applied' | 'rejected', seen: unknown[]) => ({
        workspace: fakeWorkspace(files),
        signal: new AbortController().signal,
        reviewEdit: (request: unknown) => { seen.push(request); return Promise.resolve({ outcome, accepted: 1, total: 1 }); },
    });
    it('sends the proposed file (with the file\'s line endings) to review and reports the outcome', async () => {
        const seen: Array<Record<string, unknown>> = [];
        const text = await proposeEditTool.run({ path: 'src/a.ts', summary: 'bump b', edits: [{ find: 'const b = 2;', replace: 'const b = 3;' }] }, contextWith('applied', seen));
        assert.match(text, /Applied and saved: src\/a\.ts/);
        assert.equal(seen[0]?.['proposed'], 'const a = 1;\r\nconst b = 3;\r\n');
        assert.equal(seen[0]?.['isNew'], false);
        assert.match(await proposeEditTool.run({ path: 'src/a.ts', summary: 'x', content: 'other' }, contextWith('rejected', [])), /rejected/);
    });
    it('proposes a new file only inside an existing folder, and refuses ambiguous arguments', async () => {
        const seen: Array<Record<string, unknown>> = [];
        await proposeEditTool.run({ path: 'src/new.ts', summary: 'add', content: 'export {};' }, contextWith('applied', seen));
        assert.equal(seen[0]?.['isNew'], true);
        await assert.rejects(proposeEditTool.run({ path: 'nope/new.ts', summary: 'add', content: 'x' }, contextWith('applied', [])), /does not exist/);
        await assert.rejects(proposeEditTool.run({ path: 'src/a.ts', summary: 'x' }, contextWith('applied', [])), /either "edits" or "content"/);
        assert.match(await proposeEditTool.run({ path: 'src/a.ts', summary: 'x', content: files['src/a.ts'] }, contextWith('applied', [])), /No change/);
    });
    it('runs through AgentChat without an approval card and waits for the review', async () => {
        let calls = 0;
        const { chat, agent } = await setup(() => {
            calls += 1;
            return Promise.resolve(calls === 1
                ? toolCallChunk('e1', 'propose_edit', JSON.stringify({ path: 'src/a.ts', summary: 'bump', edits: [{ find: '2', replace: '3' }] }))
                : sse(['data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n']));
        }, [proposeEditTool]);
        const session = await chat.create(null, agent.id);
        const events: AgentChatEvent[] = [];
        await chat.send(null, session.id, 'bump b', [], windowOf(events, fakeWorkspace(files), (event) => {
            if (event.type === 'review') {
                chat.resolveReview(event.request.id, { outcome: 'applied', accepted: 1, total: 1 });
            }
        }));
        assert.equal(events.some((event) => event.type === 'approval'), false);
        assert.equal(events.filter((event) => event.type === 'review').length, 1);
        const run = (await chat.get(null, session.id)).messages[1]?.toolRuns?.[0];
        assert.deepEqual([run?.name, run?.status], ['propose_edit', 'done']);
        assert.match(run?.result ?? '', /Applied and saved/);
    });
});

describe('run_command (A9)', () => {
    /** A pty that prints `script` and exits with `code`, or never exits (code null) until killed. */
    function fakeSpawn(script: readonly string[], code: number | null, seen: Array<{ file: string; args: readonly string[]; cwd: string }>) {
        return (file: string, args: readonly string[], options: { cwd: string }): PtyProcess => {
            seen.push({ file, args, cwd: options.cwd });
            let onData: (data: string) => void = () => undefined;
            let onExit: (event: { exitCode: number }) => void = () => undefined;
            setTimeout(() => {
                for (const chunk of script) {
                    onData(chunk);
                }
                if (code !== null) {
                    onExit({ exitCode: code });
                }
            }, 5);
            return {
                pid: 1,
                onData: (listener) => { onData = listener; },
                onExit: (listener) => { onExit = listener; },
                write: () => undefined,
                resize: () => undefined,
                kill: () => setTimeout(() => onExit({ exitCode: 143 }), 1),
            };
        };
    }
    const context = (signal = new AbortController().signal, progress?: (text: string) => void) => ({
        workspace: fakeWorkspace({}),
        signal,
        reviewEdit: () => Promise.reject(new Error('unused')),
        ...(progress ? { progress } : {}),
    });

    it('picks the right flag for each shell', () => {
        assert.deepEqual(shellInvocation('/bin/bash', 'ls'), ['-c', 'ls']);
        assert.deepEqual(shellInvocation('C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'ls'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'ls']);
        assert.deepEqual(shellInvocation('C:\\Windows\\System32\\cmd.exe', 'dir'), ['/d', '/s', '/c', 'dir']);
    });
    it('strips colours and redraws, and keeps both ends of long output', () => {
        assert.equal(plainOutput('\u001b[32mok\u001b[0m\r\n10%\r50%\r100%\n'), 'ok\n100%\n');
        const capped = capOutput(`${'a'.repeat(100)}${'b'.repeat(100)}`, 50);
        assert.ok(capped.startsWith('a'.repeat(15)) && capped.endsWith('b'.repeat(35)) && capped.includes('left out'));
    });
    it('runs in the project folder and reports exit code and output, streaming progress', async () => {
        const seen: Array<{ file: string; args: readonly string[]; cwd: string }> = [];
        const runner = ptyCommandRunner(fakeSpawn(['\u001b[1mbuilding\u001b[0m\r\n', 'done\r\n'], 2, seen), () => Promise.resolve('/bin/bash'), {});
        const progress: string[] = [];
        const text = await runCommandTool(runner).run({ command: 'npm run build' }, context(undefined, (chunk) => progress.push(chunk)));
        assert.deepEqual(seen[0], { file: '/bin/bash', args: ['-c', 'npm run build'], cwd: '/fake/project' });
        assert.equal(text, '$ npm run build\nExit code 2.\nbuilding\ndone');
        assert.ok(progress.length > 0);
    });
    it('kills a command on timeout and on Stop', async () => {
        const runner = ptyCommandRunner(fakeSpawn(['waiting'], null, []), () => Promise.resolve('/bin/sh'), {});
        const timed = await runner.run('sleep 99', '/p', { timeoutMs: 20, signal: new AbortController().signal, onOutput: () => undefined });
        assert.deepEqual([timed.timedOut, timed.exitCode], [true, null]);
        const controller = new AbortController();
        const stopping = runCommandTool(runner).run({ command: 'sleep 99' }, context(controller.signal));
        setTimeout(() => controller.abort(), 20);
        assert.match(await stopping, /Stopped by the person/);
    });
    it('asks before running, through AgentChat', async () => {
        let calls = 0;
        const runner = ptyCommandRunner(fakeSpawn(['hi\n'], 0, []), () => Promise.resolve('/bin/sh'), {});
        const { chat, agent } = await setup(() => {
            calls += 1;
            return Promise.resolve(calls === 1 ? toolCallChunk('r1', 'run_command', '{"command":"echo hi"}') : sse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n']));
        }, [runCommandTool(runner)]);
        const session = await chat.create(null, agent.id);
        const approvals: string[] = [];
        await chat.send(null, session.id, 'say hi', [], windowOf([], fakeWorkspace({}), (event) => {
            if (event.type === 'approval') {
                approvals.push(event.request.detail);
                chat.approve(event.request.id, 'once');
            }
        }));
        assert.deepEqual(approvals, ['$ echo hi\n\nin the project folder']);
        assert.match((await chat.get(null, session.id)).messages[1]?.toolRuns?.[0]?.result ?? '', /Exit code 0/);
    });
});

describe('Code-XR analysis tools (A10)', () => {
    const records = [
        { relativePath: 'src/a.ts', language: 'TypeScript', codeLines: 100, maxComplexity: 12, functionCount: 5, cyclomaticComplexityNumber: 3 },
        { relativePath: 'src/b.ts', language: 'TypeScript', codeLines: 40, maxComplexity: 3, functionCount: 2, cyclomaticComplexityNumber: 1 },
        { relativePath: 'test/a.test.ts', language: 'TypeScript', codeLines: 60, maxComplexity: 1, functionCount: 4, cyclomaticComplexityNumber: 1 },
    ];
    const graph = {
        nodes: [
            { id: 'n1', relativePath: 'src/a.ts', metrics: { fanIn: 1, fanOut: 1, degree: 2, cycleSize: 0 } },
            { id: 'n2', relativePath: 'src/b.ts', metrics: { fanIn: 1, fanOut: 0, degree: 1, cycleSize: 0 } },
            { id: 'n3', relativePath: 'test/a.test.ts', metrics: { fanIn: 0, fanOut: 1, degree: 1, cycleSize: 0 } },
        ],
        edges: [{ source: 'n1', target: 'n2', kind: 'import' }, { source: 'n3', target: 'n1', kind: 'import' }],
    };

    it('reports one file, a folder summary and hot spots', () => {
        assert.match(metricsReport(records, 'src/a.ts'), /^src\/a\.ts \(TypeScript\): codeLines=100, functionCount=5, maxComplexity=12/);
        const folder = metricsReport(records, 'src');
        assert.match(folder, /src: 2 analysed files/);
        assert.match(folder, /total codeLines: 140/);
        assert.match(folder, /max maxComplexity: 12/);
        assert.throws(() => metricsReport(records, 'nope'), /no file at or under "nope"/);
        const hot = hotspotsReport(records, 'maxComplexity', 2, undefined);
        assert.match(hot, /1\. src\/a\.ts: maxComplexity=12[\s\S]*2\. src\/b\.ts: maxComplexity=3/);
        assert.throws(() => hotspotsReport(records, 'bogus', 5, undefined), /Known metrics: codeLines, maxComplexity/);
    });
    it('reads the dependency graph and the evolution frames', () => {
        const forA = dependenciesReport(graph, 'src/a.ts', 10);
        assert.match(forA, /Depends on \(1\):\n- src\/b\.ts \(import\)\nUsed by \(1\):\n- test\/a\.test\.ts \(import\)/);
        assert.match(dependenciesReport(graph, undefined, 10), /3 nodes, 2 edges\.[\s\S]*src\/a\.ts: fanIn=1, fanOut=1[\s\S]*No dependency cycles/);
        const evolution = evolutionReport([
            { frame: { date: '2026-01-01', label: 'v1' }, records: records.slice(0, 1) },
            { frame: { date: '2026-06-01', label: 'v2' }, records },
        ], 'src', 'codeLines');
        assert.match(evolution, /2 snapshots[\s\S]*2026-01-01 v1: codeLines=100\n- 2026-06-01 v2: codeLines=140 over 2 files/);
    });
    it('reads the files of the window\'s analysis, and explains when there is none', async () => {
        const root = fs.mkdtempSync(path.join(base, 'scene-'));
        fs.writeFileSync(path.join(root, 'data.json'), JSON.stringify(records));
        fs.mkdirSync(path.join(root, 'evolution', 'revision-2'), { recursive: true });
        fs.writeFileSync(path.join(root, 'evolution', 'revision-2', 'manifest.json'), JSON.stringify({ frames: [{ label: 'old', url: '/evolution/revision-2/data1.json' }, { label: 'new', url: '/evolution/revision-2/data2.json' }] }));
        fs.writeFileSync(path.join(root, 'evolution', 'revision-2', 'data1.json'), JSON.stringify(records.slice(1)));
        fs.writeFileSync(path.join(root, 'evolution', 'revision-2', 'data2.json'), JSON.stringify(records));
        const tool = (name: string) => ANALYSIS_TOOLS.find((candidate) => candidate.name === name)!;
        const context = (output: string | null) => ({ workspace: fakeWorkspace({}), signal: new AbortController().signal, reviewEdit: () => Promise.reject(new Error('unused')), analysisOutput: () => output });
        assert.match(await tool('get_hotspots').run({ limit: 1 }, context(root)), /1\. src\/a\.ts: maxComplexity=12/);
        assert.match(await tool('get_evolution').run({}, context(root)), /- old: files=2[\s\S]*- new: files=3/);
        await assert.rejects(tool('get_dependencies').run({}, context(root)), /Dependency graph mode/);
        await assert.rejects(tool('get_metrics').run({}, context(null)), /No Code-XR analysis is open/);
        fs.writeFileSync(path.join(root, 'dependency-graph.json'), JSON.stringify(graph));
        assert.match(await tool('get_dependencies').run({ path: 'src/b.ts' }, context(root)), /Used by \(1\):\n- src\/a\.ts/);
        // O22 (#524): get_functions reads the window's per-function metrics (the Problems panel's).
        await assert.rejects(tool('get_functions').run({}, context(root)), /not measured for this analysis/);
        const functions = { root, files: [{ path: 'src/a.ts', functions: [{ name: 'parse', lineStart: 3, lineEnd: 20, lineCount: 15, complexity: 7, parameters: 2 }] }] };
        assert.equal(await tool('get_functions').run({ path: 'src/a.ts' }, { ...context(root), functionMetrics: () => functions }), 'src/a.ts: 1 functions\n- parse (lines 3-20): CCN=7, NLOC=15, params=2');
        await assert.rejects(tool('get_functions').run({}, { ...context(null), functionMetrics: () => functions }), /No Code-XR analysis is open/);
    });
});

describe('sub-agents (A11)', () => {
    /** Binds every starter to the test provider so the supervisor can delegate to them. */
    async function bindAll(profiles: AgentProfiles, providerId: string): Promise<void> {
        for (const profile of await profiles.list()) {
            const { id, ...input } = profile;
            await profiles.save({ ...input, providerId, model: profile.model || 'gpt-test' }, id);
        }
    }
    const answer = (text: string, tokens = 5) => sse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n`,
        `data: {"choices":[],"usage":{"prompt_tokens":${tokens},"completion_tokens":1}}\n\ndata: [DONE]\n\n`,
    ]);
    const twoDelegations = () => sse([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [
            { index: 0, id: 'd1', function: { name: 'delegate_task', arguments: JSON.stringify({ agent: 'Code reviewer', task: 'review a.ts' }) } },
            { index: 1, id: 'd2', function: { name: 'delegate_task', arguments: JSON.stringify({ agent: 'architect', task: 'map the modules' }) } },
        ] } }] })}\n\n`,
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
    ]);

    it('runs two sub-agents in parallel with clean contexts and returns their answers to the supervisor', async () => {
        let active = 0;
        let peak = 0;
        // O14: a barrier instead of a 30 ms sleep. Each sub-agent holds its reply until both are
        // in flight; run one after the other, the first would wait out the guard and peak stay 1.
        let bothIn: () => void = () => undefined;
        const bothInFlight = new Promise<void>((resolve) => { bothIn = resolve; });
        const bodies: Array<Record<string, unknown>> = [];
        const { chat, agent, profiles, provider } = await setup(async (_url, init) => {
            const body = JSON.parse(String(init.body)) as { messages: Array<{ role: string; content: string }> };
            bodies.push(body);
            const last = body.messages.at(-1);
            if (last?.role === 'user' && last.content === 'plan it') {
                return twoDelegations();
            }
            if (last?.role === 'tool') {
                return answer('Combined.');
            }
            active += 1;
            peak = Math.max(peak, active);
            if (active === 2) {
                bothIn();
            }
            let guard: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([bothInFlight, new Promise((resolve) => { guard = setTimeout(resolve, 5_000); })]);
            clearTimeout(guard);
            active -= 1;
            return answer(last?.content === 'review a.ts' ? 'Looks fine.' : 'Three layers.', 10);
        }, [delegateTaskTool]);
        await bindAll(profiles, provider.id);
        const session = await chat.create(null, agent.id);
        const events: AgentChatEvent[] = [];
        await chat.send(null, session.id, 'plan it', [], windowOf(events));
        assert.equal(peak, 2, 'both sub-agents ran at once');
        const children = bodies.filter((body) => (body['messages'] as Array<{ content: string }>).length <= 2 && (body['messages'] as Array<{ role: string }>).every((m) => m.role !== 'tool') && (body['messages'] as Array<{ content: string }>).at(-1)?.content !== 'plan it');
        assert.equal(children.length, 2);
        for (const body of children) {
            const names = ((body['tools'] ?? []) as Array<{ function: { name: string } }>).map((tool) => tool.function.name);
            assert.equal(names.includes('delegate_task'), false, 'sub-agents cannot delegate');
            assert.equal((body['messages'] as unknown[]).filter((m) => (m as { role: string }).role === 'user').length, 1, 'only the task as context');
        }
        const answerTurn = (await chat.get(null, session.id)).messages[1];
        assert.equal(answerTurn?.content, 'Combined.');
        const runs = answerTurn?.toolRuns ?? [];
        assert.deepEqual(runs.map((run) => [run.child?.agent, run.child?.status, run.child?.text]), [['Code reviewer', 'done', 'Looks fine.'], ['Architect', 'done', 'Three layers.']]);
        assert.deepEqual(answerTurn?.usage, { inputTokens: 10 + 10 + 5, outputTokens: 3 }, 'sub-agents\' tokens count in the answer');
        const lastSupervisorCall = bodies.at(-1)?.['messages'] as Array<{ role: string; content: string }>;
        assert.deepEqual(lastSupervisorCall.filter((m) => m.role === 'tool').map((m) => m.content), ['Code reviewer answered:\nLooks fine.', 'Architect answered:\nThree layers.']);
    });

    it('cancels one sub-agent while the supervisor carries on', async () => {
        const { chat, agent, profiles, provider } = await setup((_url, init) => {
            const body = JSON.parse(String(init.body)) as { messages: Array<{ role: string; content: string }> };
            const last = body.messages.at(-1);
            if (last?.content === 'plan it') {
                return Promise.resolve(twoDelegations());
            }
            if (last?.role === 'tool') {
                return Promise.resolve(answer('Partial plan.'));
            }
            if (last?.content === 'review a.ts') {
                // Never answers until aborted.
                return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
            }
            return Promise.resolve(answer('Three layers.'));
        }, [delegateTaskTool]);
        await bindAll(profiles, provider.id);
        const session = await chat.create(null, agent.id);
        await chat.send(null, session.id, 'plan it', [], windowOf([], null, (event) => {
            if (event.type === 'tool' && event.run.id === 'd1' && event.run.child?.status === 'running') {
                setTimeout(() => chat.cancelRun(session.id, 'd1'), 10);
            }
        }));
        const turn = (await chat.get(null, session.id)).messages[1];
        assert.equal(turn?.content, 'Partial plan.');
        assert.deepEqual(turn?.toolRuns?.map((run) => run.child?.status), ['stopped', 'done']);
    });

    it('explains an unknown agent name', async () => {
        let calls = 0;
        const { chat, agent } = await setup(() => {
            calls += 1;
            return Promise.resolve(calls === 1 ? toolCallChunk('x', 'delegate_task', '{"agent":"Ghost","task":"boo"}') : answer('ok'));
        }, [delegateTaskTool]);
        const session = await chat.create(null, agent.id);
        await chat.send(null, session.id, 'go', [], quiet);
        assert.match((await chat.get(null, session.id)).messages[1]?.toolRuns?.[0]?.result ?? '', /no agent named "Ghost"\. Available: Assistant, Code reviewer, Architect/);
    });
});

describe('attachments (A6)', () => {
    const workspace = fakeWorkspace({ 'src/a.ts': 'const a = 1;', 'ignored.txt': 'secret' });
    it('wraps files and selections as labelled context', async () => {
        const context = await buildAttachmentContext(workspace, [
            { kind: 'file', path: 'src/a.ts' },
            { kind: 'selection', path: 'src/a.ts', startLine: 1, endLine: 1, text: 'a = 1' },
        ]);
        assert.deepEqual(context.labels, ['src/a.ts', 'src/a.ts:1-1']);
        assert.match(context.text, /<context source="src\/a\.ts">\n```ts\nconst a = 1;\n```\n<\/context>/);
    });
    it('refuses git-ignored files, missing folders and oversize context', async () => {
        await assert.rejects(buildAttachmentContext(workspace, [{ kind: 'file', path: 'ignored.txt' }]), /not a project file/);
        await assert.rejects(buildAttachmentContext(null, [{ kind: 'file', path: 'src/a.ts' }]), /Open a folder/);
        await assert.rejects(buildAttachmentContext(fakeWorkspace({ 'big.txt': 'x'.repeat(130_000) }), [{ kind: 'file', path: 'big.txt' }]), /does not fit/);
        assert.deepEqual(await buildAttachmentContext(null, []), { text: '', labels: [] });
    });
    it('stores attachment labels on the user turn and sends the context to the model', async () => {
        let body: Record<string, unknown> = {};
        const { chat, agent } = await setup((_url, init) => {
            body = JSON.parse(String(init.body)) as Record<string, unknown>;
            return Promise.resolve(sse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n']));
        });
        const session = await chat.create('/w', agent.id);
        await chat.send('/w', session.id, 'Review this', [{ kind: 'file', path: 'src/a.ts' }], windowOf([], workspace));
        const user = (await chat.get('/w', session.id)).messages[0];
        assert.deepEqual(user?.attachments, ['src/a.ts']);
        const sent = (body['messages'] as Array<Record<string, unknown>>).at(-1);
        assert.match(String(sent?.['content']), /^<context source="src\/a\.ts">[\s\S]*Review this$/);
    });
});

describe('parseMarkdown', () => {
    it('reads code fences (open while streaming), headings, lists, quotes and paragraphs', () => {
        const blocks = parseMarkdown('# Title\n\nSome **bold** and `code`.\n\n- one\n- two\n\n1. a\n2. b\n\n> quoted\n\n```ts\nconst x = 1;\n```\n\n```py\nprint(1)');
        assert.deepEqual(blocks.map((block) => block.kind), ['heading', 'paragraph', 'list', 'list', 'quote', 'code', 'code']);
        assert.deepEqual(blocks[5], { kind: 'code', language: 'ts', text: 'const x = 1;', open: false });
        assert.deepEqual(blocks[6], { kind: 'code', language: 'py', text: 'print(1)', open: true });
    });
    it('parses inline spans and leaves odd markup as text', () => {
        assert.deepEqual(parseInline('a `b` **c** *d* [e](https://x.org) snake_case_name <img>'), [
            { kind: 'text', text: 'a ' },
            { kind: 'code', text: 'b' },
            { kind: 'text', text: ' ' },
            { kind: 'strong', children: [{ kind: 'text', text: 'c' }] },
            { kind: 'text', text: ' ' },
            { kind: 'em', children: [{ kind: 'text', text: 'd' }] },
            { kind: 'text', text: ' ' },
            { kind: 'link', text: 'e', href: 'https://x.org' },
            { kind: 'text', text: ' snake_case_name <img>' },
        ]);
        assert.deepEqual(parseInline('[x](javascript:alert(1))'), [{ kind: 'text', text: '[x](javascript:alert(1))' }]);
    });
});
