// #541 (O38): "Show in scene" for an agent turn: the files and functions a
// turn sends, the IPC request's validation, why the action is off, and the
// window's store (show, clear, next turn, scene switches). The core's message
// builder and the scene runtime are tested in the extension
// (test/servers/sceneHighlight.test.cjs, test/analysis/sceneHighlight.test.cjs).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentSessionState, ToolKind, ToolStatus, TranscriptItem, TurnMetricDeltaView } from '../src/shared/agentSession.ts';
import type { SceneInfo } from '../src/shared/api.ts';
import type { SceneModeEvent } from '../src/shared/codexr.ts';
import { MAX_HIGHLIGHT_FILES, MAX_HIGHLIGHT_FUNCTIONS, SCENE_HIGHLIGHT_BLOCK_KEYS, sceneHighlightBlock, toSceneHighlightRequest, type SceneHighlightRequest, type SceneHighlightResult } from '../src/shared/sceneHighlight.ts';
import { lastTurnEndIndex, turnHighlightFiles, turnStartOf } from '../src/renderer/agentFirst/turnHighlightModel.ts';
import { createSceneHighlightStore } from '../src/renderer/sceneHighlightStore.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';

let nextId = 0;
const user = (): TranscriptItem => ({ kind: 'user', id: `u${nextId++}`, text: 'do it', at: '2026-12-05T00:00:00Z' });
function tool(toolKind: ToolKind, paths: readonly string[], diffs: readonly string[] = [], status: ToolStatus = 'completed'): TranscriptItem {
    return {
        kind: 'tool', id: `t${nextId++}`, title: toolKind, toolKind, status,
        locations: paths.map((path) => ({ path })),
        content: diffs.map((path) => ({ type: 'diff' as const, path, oldText: 'a', newText: 'b' })),
    };
}
const turnEnd = (metricDelta?: TurnMetricDeltaView): TranscriptItem => ({ kind: 'turn-end', id: `e${nextId++}`, stopReason: 'end_turn', at: '2026-12-05T00:01:00Z', ...(metricDelta ? { metricDelta } : {}) });

type TurnState = Pick<AgentSessionState, 'items' | 'workspaceRoot' | 'worktree'>;
const ROOT = '/home/me/project';
const state = (items: readonly TranscriptItem[], extra: Partial<TurnState> = {}): TurnState => ({ items, workspaceRoot: ROOT, ...extra });

describe('turnHighlightFiles', () => {
    it('takes the files the turn edited, from its diffs and edit locations, in order, once each', () => {
        const items = [
            user(), tool('edit', [`${ROOT}/old.ts`]), turnEnd(),
            user(),
            tool('read', [`${ROOT}/README.md`]),
            tool('edit', [`${ROOT}/src/b.ts`], [`${ROOT}/src/a.ts`, `${ROOT}/src/b.ts`]),
            tool('edit', [`${ROOT}/src/failed.ts`], [], 'failed'),
            tool('move', [`${ROOT}/src/c.ts`]),
            tool('edit', ['/elsewhere/x.ts']),
            turnEnd(),
        ];
        assert.deepEqual(turnHighlightFiles(state(items), items.length - 1), [{ path: 'src/a.ts' }, { path: 'src/b.ts' }, { path: 'src/c.ts' }]);
        assert.deepEqual(turnHighlightFiles(state(items), 2), [{ path: 'old.ts' }], 'the first turn, on its own');
        assert.deepEqual(turnHighlightFiles(state(items), 1), [], 'not a turn end');
    });

    it('adds the functions the metric delta names (not removed ones) and its files', () => {
        const delta: TurnMetricDeltaView = {
            summary: '', totals: [], moreFiles: 0,
            files: [{ path: 'src/d.ts', status: 'modified', changes: [] }],
            functions: [
                { path: 'src/a.ts', name: 'parse', lineStart: 3, status: 'changed', before: null, after: null },
                { path: 'src/a.ts', name: 'gone', lineStart: 9, status: 'removed', before: null, after: null },
                { path: 'src/e.ts', name: 'fresh', lineStart: 1, status: 'added', before: null, after: null },
            ],
        };
        const items = [user(), tool('edit', [], [`${ROOT}/src/a.ts`]), turnEnd(delta)];
        assert.deepEqual(turnHighlightFiles(state(items), 2), [
            { path: 'src/a.ts', functions: ['parse'] },
            { path: 'src/d.ts' },
            { path: 'src/e.ts', functions: ['fresh'] },
        ]);
    });

    it('maps a worktree chat onto the project paths, and accepts Windows paths', () => {
        const worktree = { branch: 'codexr/agent/x', path: 'C:\\Users\\me\\wt', cwd: 'C:\\Users\\me\\wt\\app', baseCommit: 'abc', repoRoot: 'C:\\Users\\me\\project' };
        const items = [user(), tool('edit', ['C:\\Users\\me\\wt\\app\\src\\a.ts']), turnEnd()];
        assert.deepEqual(turnHighlightFiles(state(items, { worktree, workspaceRoot: 'C:\\Users\\me\\project' }), 2), [{ path: 'src/a.ts' }]);
    });

    it('caps the files and the functions per file', () => {
        const paths = Array.from({ length: MAX_HIGHLIGHT_FILES + 3 }, (_, index) => `${ROOT}/f${index}.ts`);
        const items = [user(), tool('edit', paths), turnEnd()];
        assert.equal(turnHighlightFiles(state(items), 2).length, MAX_HIGHLIGHT_FILES);
        const functions = Array.from({ length: MAX_HIGHLIGHT_FUNCTIONS + 3 }, (_, index) => ({ path: 'a.ts', name: `f${index}`, lineStart: 1, status: 'added' as const, before: null, after: null }));
        const many = [user(), turnEnd({ summary: '', totals: [], files: [], moreFiles: 0, functions })];
        assert.equal(turnHighlightFiles(state(many), 1)[0]?.functions?.length, MAX_HIGHLIGHT_FUNCTIONS);
    });

    it('finds where a turn starts and the last finished turn', () => {
        const items = [user(), turnEnd(), user(), tool('edit', ['a']), turnEnd(), user()];
        assert.equal(turnStartOf(items, 4), 2);
        assert.equal(turnStartOf(items, 1), 0);
        assert.equal(lastTurnEndIndex(items), 4);
        assert.equal(lastTurnEndIndex([user()]), -1);
    });
});

describe('toSceneHighlightRequest', () => {
    it('keeps well-formed files, trims names, drops the rest', () => {
        assert.deepEqual(toSceneHighlightRequest({ files: [{ path: 'src/a.ts', functions: [' run ', '', 4] }, { path: '' }, { path: 'b.ts', functions: 'x' }, null, { path: 'c\0.ts' }] }), {
            files: [{ path: 'src/a.ts', functions: ['run'] }, { path: 'b.ts' }],
        });
        assert.equal(toSceneHighlightRequest({ files: [] }), null);
        assert.equal(toSceneHighlightRequest({ files: 'a.ts' }), null);
        assert.equal(toSceneHighlightRequest(null), null);
        const many = { files: Array.from({ length: MAX_HIGHLIGHT_FILES + 1 }, (_, index) => ({ path: `f${index}` })) };
        assert.equal(toSceneHighlightRequest(many)?.files.length, MAX_HIGHLIGHT_FILES);
    });
});

describe('sceneHighlightBlock', () => {
    it('is on for an XR scene showing the classic city or Agent Flow, and says why not otherwise', () => {
        assert.equal(sceneHighlightBlock({ mode: 'XR', activeAnalysis: null }, 2), null);
        assert.equal(sceneHighlightBlock({ mode: 'XR', activeAnalysis: 'single' }, 2), null);
        assert.equal(sceneHighlightBlock({ mode: 'XR', activeAnalysis: 'agent-flow' }, 2), null);
        assert.equal(sceneHighlightBlock({ mode: 'XR', activeAnalysis: 'dependency-graph' }, 2), 'otherAnalysis');
        assert.equal(sceneHighlightBlock({ mode: 'XR', activeAnalysis: 'selection' }, 2), 'otherAnalysis');
        assert.equal(sceneHighlightBlock({ mode: 'LivePanel', activeAnalysis: null }, 2), 'notXr');
        assert.equal(sceneHighlightBlock({ mode: 'VisualizeDOM', activeAnalysis: null }, 2), 'notXr');
        assert.equal(sceneHighlightBlock(null, 2), 'noScene');
        assert.equal(sceneHighlightBlock({ mode: 'XR', activeAnalysis: null }, 0), 'noFiles');
    });

    it('has every reason and message in English and Spanish', () => {
        const keys = [...Object.values(SCENE_HIGHLIGHT_BLOCK_KEYS), 'chat.sceneHighlight.show', 'chat.sceneHighlight.clear', 'chat.sceneHighlight.command', 'chat.sceneHighlight.noMatch', 'chat.sceneHighlight.shownMany'] as const;
        for (const key of keys) {
            assert.ok(en[key], key);
            assert.ok(es[key] && es[key] !== en[key], key);
        }
    });
});

function fakeApi(result: SceneHighlightResult = { ok: true }, active: string | null = 'single') {
    const calls: (SceneHighlightRequest | 'clear')[] = [];
    let modeListener: ((event: SceneModeEvent) => void) | null = null;
    const api = {
        analysis: {
            highlightInScene: (request: SceneHighlightRequest) => { calls.push(request); return Promise.resolve(result); },
            clearSceneHighlight: () => { calls.push('clear'); return Promise.resolve(); },
        },
        codexr: {
            sceneModes: () => Promise.resolve({ active, modes: [] }),
            onDidChangeSceneMode: (listener: (event: SceneModeEvent) => void) => { modeListener = listener; return () => undefined; },
        },
    };
    return { api: api as never, calls, emitMode: (event: SceneModeEvent) => modeListener?.(event) };
}
const scene = (kind: SceneInfo['kind'] = 'project-xr-deep'): SceneInfo => ({ url: 'http://127.0.0.1:3000/', title: 'p', kind, target: 'p', targetPath: ROOT, share: { status: 'stopped' } as SceneInfo['share'] });
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('createSceneHighlightStore', () => {
    it('shows, clears, and a new turn clears what is up', async () => {
        const { api, calls } = fakeApi();
        const status: string[] = [];
        const store = createSceneHighlightStore(api, (message) => status.push(message));
        let changes = 0;
        store.onDidChange(() => changes++);
        assert.equal(store.block(1), 'noScene');
        store.sceneOpened(scene());
        await settle();
        assert.equal(store.block(1), null);
        await store.show([{ path: 'src/a.ts', functions: ['run'] }]);
        assert.deepEqual(calls, [{ files: [{ path: 'src/a.ts', functions: ['run'] }] }]);
        assert.equal(store.active, true);
        assert.match(status.at(-1) ?? '', /1 file/);
        store.turnStarted();
        await settle();
        assert.equal(store.active, false);
        assert.equal(calls.at(-1), 'clear');
        const before = calls.length;
        store.turnStarted();
        assert.equal(calls.length, before, 'nothing to clear');
        assert.ok(changes >= 3);
    });

    it('refuses with the reason: another analysis, a LivePanel, a scene that holds none of the files', async () => {
        const graph = fakeApi({ ok: true }, 'dependency-graph');
        const status: string[] = [];
        const store = createSceneHighlightStore(graph.api, (message) => status.push(message));
        store.sceneOpened(scene());
        await settle();
        await store.show([{ path: 'a.ts' }]);
        assert.deepEqual(graph.calls, []);
        assert.equal(status.at(-1), en['chat.sceneHighlight.otherAnalysis']);

        const panel = fakeApi();
        const panelStore = createSceneHighlightStore(panel.api, () => undefined);
        panelStore.sceneOpened(scene('project-livepanel'));
        assert.equal(panelStore.block(1), 'notXr');

        const none = fakeApi({ ok: false, reason: 'no-match' });
        const noneStatus: string[] = [];
        const noneStore = createSceneHighlightStore(none.api, (message) => noneStatus.push(message));
        noneStore.sceneOpened(scene());
        await noneStore.show([{ path: 'a.ts' }]);
        assert.equal(noneStore.active, false);
        assert.equal(noneStatus.at(-1), en['chat.sceneHighlight.noMatch']);
    });

    it('follows the scene: an analysis switch turns it off and drops the highlight, a closed scene too', async () => {
        const { api, emitMode } = fakeApi();
        const store = createSceneHighlightStore(api, () => undefined);
        store.sceneOpened(scene());
        await settle();
        await store.show([{ path: 'a.ts' }]);
        emitMode({ url: 'http://127.0.0.1:3000/', active: 'dependency-graph' });
        assert.equal(store.active, false);
        assert.equal(store.block(1), 'otherAnalysis');
        emitMode({ url: 'http://127.0.0.1:3000/', active: 'agent-flow' });
        assert.equal(store.block(1), null);
        emitMode({ url: 'http://elsewhere/', active: 'dependency-graph' });
        assert.equal(store.block(1), null, 'another scene\'s switch');
        store.sceneClosed();
        assert.equal(store.block(1), 'noScene');
    });
});
