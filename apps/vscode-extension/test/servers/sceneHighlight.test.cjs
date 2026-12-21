/**
 * #541 (O38): "Show in scene" for an agent turn, server side: the one
 * message format (core/server/analysis/sceneHighlight.ts). The scene side is
 * test/analysis/sceneHighlight.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
    buildSceneHighlightPayload, clearSceneHighlightPayload, highlightInScene, sceneHighlightUnsupportedMode,
    HIGHLIGHT_IN_SCENE_MESSAGE, SCENE_HIGHLIGHT_MAX_FILES, SCENE_HIGHLIGHT_MAX_FUNCTIONS,
} = require('../../out/core/server/analysis/sceneHighlight.js');
const { getActiveServerRegistry } = require('../../out/core/server/registry/activeServerRegistry.js');

const root = path.resolve('/work', 'project');
const inRoot = (...parts) => path.join(root, ...parts);

test('#541 the payload: paths relative to the analysed folder, outside files dropped, functions merged', () => {
    assert.equal(HIGHLIGHT_IN_SCENE_MESSAGE, 'highlight-in-scene');
    assert.deepEqual(buildSceneHighlightPayload(root, [
        { absolutePath: inRoot('src', 'a.ts'), functions: ['run'] },
        { absolutePath: inRoot('src', 'a.ts'), functions: ['stop', 'run', '  ', 7] },
        { absolutePath: inRoot('b.ts') },
        { absolutePath: path.resolve('/work', 'project-two', 'c.ts') },
        { absolutePath: path.resolve('/elsewhere', 'd.ts') },
        { absolutePath: root },
        { absolutePath: `${inRoot('e.ts')}\0` },
    ]), { action: 'set', files: [{ path: 'src/a.ts', functions: ['run', 'stop'] }, { path: 'b.ts' }] });
    assert.equal(buildSceneHighlightPayload(root, [{ absolutePath: path.resolve('/elsewhere', 'd.ts') }]), null, 'nothing under the folder');
    assert.equal(buildSceneHighlightPayload(root, []), null);
    assert.deepEqual(clearSceneHighlightPayload(), { action: 'clear' });
});

test('#541 the payload is capped in files and in functions per file', () => {
    const many = Array.from({ length: SCENE_HIGHLIGHT_MAX_FILES + 5 }, (_, index) => ({ absolutePath: inRoot(`f${index}.ts`) }));
    assert.equal(buildSceneHighlightPayload(root, many).files.length, SCENE_HIGHLIGHT_MAX_FILES);
    const names = Array.from({ length: SCENE_HIGHLIGHT_MAX_FUNCTIONS + 5 }, (_, index) => `fn${index}`);
    assert.equal(buildSceneHighlightPayload(root, [{ absolutePath: inRoot('a.ts'), functions: names }]).files[0].functions.length, SCENE_HIGHLIGHT_MAX_FUNCTIONS);
});

test('#541 only the classic city and Agent Flow can show a highlight', () => {
    assert.equal(sceneHighlightUnsupportedMode('single'), null);
    assert.equal(sceneHighlightUnsupportedMode('agent-flow'), null);
    assert.equal(sceneHighlightUnsupportedMode(null), null, 'a scene before any switch shows the classic view');
    assert.equal(sceneHighlightUnsupportedMode('dependency-graph'), 'dependency-graph');
    assert.equal(sceneHighlightUnsupportedMode('selection'), 'selection');
});

test('#541 the running scenes named are asked; null clears', () => {
    const registry = getActiveServerRegistry();
    const original = registry.getServersByStatus;
    const asked = [];
    const server = (name, answer) => ({ id: name, serverInstance: { highlightInScene: (inputs) => { asked.push([name, inputs]); return answer; } } });
    registry.getServersByStatus = (status) => (status === 'running' ? [server('holds', true), server('elsewhere', false), { serverInstance: {} }, {}] : []);
    try {
        const inputs = [{ absolutePath: inRoot('a.ts') }];
        assert.equal(highlightInScene(inputs), 1);
        assert.deepEqual(asked, [['holds', inputs], ['elsewhere', inputs]]);
        asked.length = 0;
        assert.equal(highlightInScene(null, ['holds']), 1);
        assert.deepEqual(asked, [['holds', null]]);
    } finally {
        registry.getServersByStatus = original;
    }
    assert.equal(highlightInScene(null), 0, 'no running server');
});
