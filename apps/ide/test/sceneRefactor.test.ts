// Refactor with your hands in the IDE (epic #1015, HR6 #1021): the scene
// bridge message and the window's delivery to the active chat. The shared
// core (proposal checks, preview, prompt) and the scene's gesture are tested
// in the extension (test/agent_prompts/handsRefactor.test.cjs,
// test/analysis/agentFlowHandsRefactor.test.cjs).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CodeXRApi, SceneRefactorEvent } from '../src/shared/api.ts';
import { toSceneBridgeMessage } from '../src/shared/sceneBridge.ts';
import { createSceneRefactorDelivery } from '../src/renderer/sceneRefactorDelivery.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';

const EVENT: SceneRefactorEvent = {
    proposal: { op: 'move-function', source: { path: 'src/app/table.ts', name: 'parseRows', lineStart: 12, lineEnd: 40 }, target: { path: 'src/io/csv.ts', after: 'loadFile', before: null } },
    preview: { lines: 29, sourceLanguage: 'TypeScript', targetLanguage: 'TypeScript', callerCount: 2, callers: ['src/main.ts', 'src/b.ts'], callersCapped: false, sourceLinesBefore: 120, sourceLinesAfter: 91, targetLinesBefore: 12, targetLinesAfter: 42, warnings: [] },
};

function fakeApi() {
    let listener: ((event: SceneRefactorEvent) => void) | null = null;
    const analysis = {
        onDidProposeRefactor: (next: (event: SceneRefactorEvent) => void) => {
            listener = next;
            return () => { listener = null; };
        },
    };
    return { api: { analysis } as unknown as Pick<CodeXRApi, 'analysis'>, propose: (event: SceneRefactorEvent) => listener?.(event), listening: () => listener !== null };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the scene bridge carries a refactor proposal as an object, checked again in the main process', () => {
    it('accepts an object proposal and nothing else', () => {
        assert.deepEqual(toSceneBridgeMessage({ type: 'scene-refactor', proposal: { op: 'move-function' } }), { type: 'scene-refactor', proposal: { op: 'move-function' } });
        assert.equal(toSceneBridgeMessage({ type: 'scene-refactor', proposal: 'x' }), null);
        assert.equal(toSceneBridgeMessage({ type: 'scene-refactor', proposal: [] }), null);
        assert.equal(toSceneBridgeMessage({ type: 'scene-refactor' }), null);
    });
});

describe('the window sends a confirmed scene refactor in the active chat', () => {
    it('sends the shared prompt and says what happened', async () => {
        const fake = fakeApi();
        const sent: string[] = [];
        const status: string[] = [];
        const stop = createSceneRefactorDelivery({ api: fake.api, sendInChat: async (text) => { sent.push(text); return 'sent'; }, onStatus: (message) => status.push(message) });
        fake.propose(EVENT);
        await flush();
        assert.equal(sent.length, 1);
        assert.match(sent[0]!, /move the function `parseRows` from `src\/app\/table.ts` \(lines 12-40\) to `src\/io\/csv.ts`, after `loadFile`/);
        assert.match(sent[0]!, /found 2 other files/);
        assert.match(status[0]!, /sent to the agent: Move parseRows\(\) to src\/io\/csv.ts/);
        stop();
        assert.equal(fake.listening(), false);
    });

    it('a running turn queues it, no chat drafts it, a failure says so', async () => {
        for (const [outcome, pattern] of [['queued', /queued/], ['drafted', /drafted in a new chat/], [false, /Open a chat/]] as const) {
            const fake = fakeApi();
            const status: string[] = [];
            createSceneRefactorDelivery({ api: fake.api, sendInChat: async () => outcome, onStatus: (message) => status.push(message) });
            fake.propose(EVENT);
            await flush();
            assert.match(status[0]!, pattern);
        }
    });

    it('a proposal the main process refused sends nothing and says why', async () => {
        const fake = fakeApi();
        const sent: string[] = [];
        const status: string[] = [];
        createSceneRefactorDelivery({ api: fake.api, sendInChat: async (text) => { sent.push(text); return 'sent'; }, onStatus: (message) => status.push(message) });
        fake.propose({ refused: 'The file changed since the scene was drawn.', label: 'Move parseRows() to src/io/csv.ts' });
        await flush();
        assert.deepEqual(sent, []);
        assert.match(status[0]!, /not sent: Move parseRows\(\) to src\/io\/csv.ts\. The file changed/);
    });

    it('has every message in both languages', () => {
        assert.ok(en['chat.sceneRefactor.refused'].includes('{reason}') && es['chat.sceneRefactor.refused'].includes('{reason}'));
        for (const key of ['chat.sceneRefactor.sent', 'chat.sceneRefactor.queued', 'chat.sceneRefactor.drafted', 'chat.sceneRefactor.noChat', 'chat.sceneRefactor.refused'] as const) {
            assert.ok(en[key].includes('{label}'), key);
            assert.ok(es[key].includes('{label}'), key);
        }
    });
});
