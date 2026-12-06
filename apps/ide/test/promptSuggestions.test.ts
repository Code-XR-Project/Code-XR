import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agent, methods, type AgentContext } from '@agentclientprotocol/sdk';
import { applySessionEvent, emptySession, type AgentSessionMessage, type AgentSessionState, type TranscriptItem } from '../src/shared/agentSession.ts';
import { setLocale } from '../src/shared/i18n/i18n.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { AcpConnection } from '../src/main/agentSessions/acpConnection.ts';
import { mapPromptSuggestions } from '../src/main/agentSessions/acpMapping.ts';
import { AgentCatalog } from '../src/main/agentSessions/agentCatalog.ts';
import { AgentSessionService, type WindowPort } from '../src/main/agentSessions/agentSessionService.ts';
import { SessionStore } from '../src/main/agentSessions/sessionStore.ts';
import { latestTurnDelta, MAX_SUGGESTION_CHIPS, suggestionChips, suggestionsKey } from '../src/renderer/agentFirst/suggestionsModel.ts';

/**
 * #586 (D2): suggested next prompts. The agent's (ACP unstable
 * `prompt_suggestions_update`) are mapped, kept live only and never stored;
 * Code-XR's come from the shared core and the turn's function delta.
 */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ide-suggestions-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const AT = '2026-12-06T10:00:00.000Z';
const root = path.join(base, 'project');
const text = (value: string) => ({ type: 'text', text: value });
const link = (file: string, name = path.basename(file)) => ({ type: 'resource_link', uri: pathToFileURL(file).href, name });

describe('mapPromptSuggestions', () => {
    it('joins text blocks and turns links to workspace files into file mentions', () => {
        const out = mapPromptSuggestions({
            sessionUpdate: 'prompt_suggestions_update',
            suggestions: [
                { prompt: [text('Add tests for '), link(path.join(root, 'src', 'a.ts')), text(' please')] },
                { prompt: [text('Read '), link(path.join(base, 'outside.ts'), 'outside.ts')] },
                { prompt: [text('   ')] },
                { prompt: [{ type: 'image', data: 'x', mimeType: 'image/png' }] },
                { prompt: 'not a list' },
                null,
                { prompt: [text('Run the tests')], _meta: { any: 1 } },
            ],
        }, root);
        assert.deepEqual(out, [
            { text: 'Add tests for src/a.ts please', files: ['src/a.ts'] },
            { text: `Read [outside.ts](${pathToFileURL(path.join(base, 'outside.ts')).href})` },
            { text: 'Run the tests' },
        ]);
    });

    it('ignores a malformed update, keeps an empty one (it withdraws the list) and caps the list', () => {
        assert.equal(mapPromptSuggestions(null, root), null);
        assert.equal(mapPromptSuggestions({ suggestions: 'x' }, root), null);
        assert.deepEqual(mapPromptSuggestions({ suggestions: [] }, root), []);
        const many = mapPromptSuggestions({ suggestions: Array.from({ length: 20 }, (_, index) => ({ prompt: [text(`p${index}`)] })) }, null);
        assert.equal(many?.length, 8);
        assert.deepEqual(mapPromptSuggestions({ suggestions: [{ prompt: [link(path.join(root, 'a.ts'))] }] }, null), [{ text: `[a.ts](${pathToFileURL(path.join(root, 'a.ts')).href})` }], 'no root: links stay links');
    });
});

describe('Prompt suggestions in the session state', () => {
    const start = (): AgentSessionState => emptySession({ id: 'chat-s', title: 'S', agentRef: 'acp:x', agentName: 'X', workspaceRoot: root, createdAt: AT, updatedAt: AT });

    it('replaces the list, withdraws it on an empty update and on a new prompt, without counting as activity', () => {
        let state = applySessionEvent(start(), { type: 'prompt-suggestions', suggestions: [{ text: 'a' }] }, '2026-12-06T11:00:00.000Z');
        assert.deepEqual(state.promptSuggestions, [{ text: 'a' }]);
        assert.equal(state.updatedAt, AT);
        state = applySessionEvent(state, { type: 'prompt-suggestions', suggestions: [{ text: 'b', files: ['x.ts'] }] });
        assert.deepEqual(state.promptSuggestions, [{ text: 'b', files: ['x.ts'] }]);
        const withdrawn = applySessionEvent(state, { type: 'prompt-suggestions', suggestions: [] });
        assert.equal('promptSuggestions' in withdrawn, false);
        assert.equal(applySessionEvent(withdrawn, { type: 'prompt-suggestions', suggestions: [] }), withdrawn, 'nothing to withdraw: same state');
        const prompted = applySessionEvent(state, { type: 'user', id: 'u1', text: 'go', at: AT });
        assert.equal('promptSuggestions' in prompted, false);
        assert.equal(prompted.status, 'running');
    });

    it('never writes them to disk', async () => {
        const dir = path.join(base, 'store');
        const store = new SessionStore(dir, { debounceMs: 5 });
        await store.saveNow({ ...start(), promptSuggestions: [{ text: 'secret next step' }] });
        const file = fs.readdirSync(dir, { recursive: true }).map(String).find((name) => name.endsWith('chat-s.json'));
        assert.ok(file);
        assert.ok(!fs.readFileSync(path.join(dir, file), 'utf8').includes('secret next step'));
        // A file an older build wrote with them is read without them.
        fs.writeFileSync(path.join(dir, file), JSON.stringify({ ...start(), promptSuggestions: [{ text: 'old' }] }));
        const loaded = await new SessionStore(dir).load(root, 'chat-s');
        assert.equal(loaded && 'promptSuggestions' in loaded, false);
    });
});

describe('Suggestion chips (renderer model)', () => {
    setLocale('en');
    const delta = {
        summary: '',
        totals: [],
        files: [],
        moreFiles: 0,
        functions: [
            { path: 'src/api.ts', name: 'route', lineStart: 12, status: 'changed' as const, before: { complexity: 4, lineCount: 20, parameters: 1 }, after: { complexity: 11, lineCount: 40, parameters: 1 } },
        ],
    };
    const items: TranscriptItem[] = [
        { kind: 'user', id: 'u1', text: 'go', at: AT },
        { kind: 'turn-end', id: 'e1', stopReason: 'end_turn', at: AT, metricDelta: delta },
    ];
    const thresholds = { complexity: 10, lines: 60, parameters: 5 };

    it('puts the agent\'s first, then Code-XR\'s from the last turn, labelled and capped', () => {
        const chips = suggestionChips({ items, promptSuggestions: [{ text: 'Run the\ntests', files: ['a.ts'] }] }, thresholds);
        assert.deepEqual(chips.map((chip) => [chip.source, chip.label]), [
            ['agent', 'Run the tests'],
            ['codexr', 'Simplify route() in api.ts: its complexity rose from 4 to 11 in the last turn (limit 10)'],
            ['codexr', 'Add tests for route() in api.ts: its complexity rose from 4 to 11 in the last turn (limit 10)'],
        ]);
        assert.deepEqual(chips[0]?.files, ['a.ts']);
        assert.equal(chips[0]?.text, 'Run the\ntests', 'the composer gets the text as sent');
        assert.match(chips[1]?.text ?? '', /^Refactor the function `route` in `src\/api\.ts`/);
        const crowded = suggestionChips({ items, promptSuggestions: Array.from({ length: 8 }, (_, index) => ({ text: `p${index}` })) }, thresholds);
        assert.equal(crowded.length, MAX_SUGGESTION_CHIPS);
        assert.deepEqual(crowded.map((chip) => chip.source), ['agent', 'agent', 'agent', 'codexr'], 'Code-XR keeps one place');
        assert.notEqual(suggestionsKey(chips), suggestionsKey(crowded));
    });

    it('offers Code-XR\'s only while the last turn is the latest thing in the chat', () => {
        assert.equal(latestTurnDelta({ items }), delta);
        assert.equal(latestTurnDelta({ items: [...items, { kind: 'user', id: 'u2', text: 'more', at: AT }] }), null);
        assert.deepEqual(suggestionChips({ items: [...items, { kind: 'user', id: 'u2', text: 'more', at: AT }] }, thresholds), []);
        assert.deepEqual(suggestionChips({ items: [] }, null), []);
    });

    it('labels them in Spanish too', () => {
        setLocale('es');
        try {
            const chips = suggestionChips({ items }, thresholds);
            assert.equal(chips[0]?.label, 'Simplificar route() en api.ts: su complejidad subió de 4 a 11 en el último turno (límite 10)');
        } finally {
            setLocale('en');
        }
    });
});

// ---- End to end through the service, with an agent that suggests ------------

function suggestingAgent(log: { capabilities?: unknown }) {
    let client: AgentContext | null = null;
    const update = (sessionId: string, value: unknown): Promise<void> => (client as AgentContext).notify(methods.client.session.update, { sessionId, update: value as never });
    return agent({ name: 'suggesting' })
        .onConnect((connection) => {
            client = connection.client;
        })
        // Raw params: the stable schema of the fake would strip the unstable capability.
        .onRequest(methods.agent.initialize, { parse: (value: unknown) => value as { clientCapabilities?: unknown } }, ({ params }) => {
            log.capabilities = params.clientCapabilities;
            return { protocolVersion: 1, agentCapabilities: { loadSession: false } } as never;
        })
        .onRequest(methods.agent.session.new, () => ({ sessionId: 'agent-s' }))
        .onRequest(methods.agent.session.prompt, async ({ params }) => {
            const first = params.prompt[0];
            const said = first?.type === 'text' ? first.text : '';
            await update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
            if (said === 'suggest') {
                await update(params.sessionId, { sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [text('Now test '), link(path.join(root, 'a.txt'))] }] });
                await update(params.sessionId, { sessionUpdate: 'prompt_suggestions_update', suggestions: 'garbage' });
            } else if (said === 'withdraw') {
                await update(params.sessionId, { sessionUpdate: 'prompt_suggestions_update', suggestions: [{ prompt: [text('Soon gone')] }] });
                await update(params.sessionId, { sessionUpdate: 'prompt_suggestions_update', suggestions: [] });
            }
            return { stopReason: 'end_turn' };
        });
}

describe('AgentSessionService: prompt suggestions (#586)', () => {
    it('advertises the capability, keeps the agent\'s list live, and a new prompt clears it', async () => {
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
        const catalog = new AgentCatalog({ packagesDir: path.join(base, 'packages'), store: new JsonKeyValueStore(path.join(base, 'agents.json')), env: { PATH: '' }, platform: process.platform, execPath: process.execPath, builtinProfiles: () => Promise.resolve([]) });
        const custom = await catalog.saveCustom({ name: 'Suggesting', command: process.execPath, args: [] });
        const log: { capabilities?: unknown } = {};
        const messages: AgentSessionMessage[] = [];
        const window: WindowPort = { id: 1, send: (message) => messages.push(message), isDestroyed: () => false };
        const store = new SessionStore(path.join(base, 'service-sessions'), { debounceMs: 5 });
        const service = new AgentSessionService({
            catalog,
            store,
            decisions: new JsonKeyValueStore(path.join(base, 'decisions.json')),
            rootOf: () => root,
            isTrusted: () => true,
            readText: (file) => fs.promises.readFile(file, 'utf8'),
            writeText: (file, content) => fs.promises.writeFile(file, content),
            openTerminal: () => Promise.reject(new Error('no terminal in tests')),
            connect: (_launch, _cwd, handlers) => AcpConnection.inProcess(suggestingAgent(log), handlers),
            beforePrompt: () => Promise.resolve({ checkpointId: 'cp-1' }),
            spawnAllowed: true,
            probeDir: path.join(base, 'probe'),
            homeDir: os.homedir(),
            terminalEnv: { PATH: process.env['PATH'] ?? '' },
            cancelGraceMs: 2000,
        });
        const created = await service.create(window, `acp:${custom.id}`);
        await service.prompt(window, created.id, 'suggest', []);
        assert.deepEqual((log.capabilities as { session?: Record<string, unknown> }).session?.['promptSuggestions'], {});
        let state = await service.get(window, created.id);
        assert.deepEqual(state.promptSuggestions, [{ text: 'Now test a.txt', files: ['a.txt'] }], 'the malformed update after it is ignored');
        assert.ok(messages.some((message) => message.kind === 'event' && message.event.type === 'prompt-suggestions'), 'the renderer hears of them');
        await store.flush();
        const file = fs.readdirSync(path.join(base, 'service-sessions'), { recursive: true }).map(String).find((name) => name.endsWith(`${created.id}.json`));
        assert.ok(file && !fs.readFileSync(path.join(base, 'service-sessions', file), 'utf8').includes('Now test'), 'not in the stored chat');

        await service.prompt(window, created.id, 'plain', []);
        state = await service.get(window, created.id);
        assert.equal(state.promptSuggestions, undefined, 'a new prompt clears them');
        await service.prompt(window, created.id, 'withdraw', []);
        state = await service.get(window, created.id);
        assert.equal(state.promptSuggestions, undefined, 'an empty update withdraws them');
        const last = messages.filter((message) => message.kind === 'event' && message.event.type === 'prompt-suggestions').at(-1);
        assert.ok(last?.kind === 'event' && last.event.type === 'prompt-suggestions' && last.event.suggestions.length === 0);
        await service.stopAll();
    });
});
