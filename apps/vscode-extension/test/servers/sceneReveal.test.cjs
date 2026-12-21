/**
 * #178: "Reveal in XR scene", server side. The scene side is
 * test/analysis/sceneReveal.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { scenePathOf, revealInScene, REVEAL_IN_SCENE_MESSAGE } = require('../../out/core/server/analysis/sceneReveal.js');
const { getActiveServerRegistry } = require('../../out/core/server/registry/activeServerRegistry.js');

test('#178 the scene path of a file is relative to the analysed folder, with forward slashes', () => {
    const root = path.resolve('/work', 'project');
    assert.equal(REVEAL_IN_SCENE_MESSAGE, 'reveal-in-scene');
    assert.equal(scenePathOf(root, path.join(root, 'src', 'a.py')), 'src/a.py');
    assert.equal(scenePathOf(root, path.join(root, 'a.py')), 'a.py');
    assert.equal(scenePathOf(path.join(root, 'src') + path.sep, path.join(root, 'src', 'deep', 'b.ts')), 'deep/b.ts');
    assert.equal(scenePathOf(root, root), null, 'the folder itself is not a file of it');
    assert.equal(scenePathOf(root, path.resolve('/work', 'project-two', 'a.py')), null, 'a sibling with the same prefix');
    assert.equal(scenePathOf(root, path.resolve('/work', 'other.py')), null);
});

test('#178 every running scene that holds the file is asked, the others are not', () => {
    const registry = getActiveServerRegistry();
    const original = registry.getServersByStatus;
    const asked = [];
    const server = (name, answer) => ({ id: name, serverInstance: { revealInScene: (file) => { asked.push([name, file]); return answer; } } });
    registry.getServersByStatus = (status) => (status === 'running'
        ? [server('holds', true), server('elsewhere', false), { serverInstance: {} }, {}]
        : []);
    try {
        assert.equal(revealInScene('/work/project/src/a.py'), 1);
        assert.deepEqual(asked, [['holds', '/work/project/src/a.py'], ['elsewhere', '/work/project/src/a.py']]);
        asked.length = 0;
        assert.equal(revealInScene('/work/project/src/a.py', ['elsewhere']), 0, 'the IDE asks its own window\'s scene only');
        assert.deepEqual(asked, [['elsewhere', '/work/project/src/a.py']]);
    } finally {
        registry.getServersByStatus = original;
    }
    assert.equal(revealInScene('/work/project/src/a.py'), 0, 'no running server');
});

test('#637 the risk lens asks for the forecast mode; menu arguments carry no options', () => {
    const { revealOptionsOf } = require('../../out/core/server/analysis/sceneReveal.js');
    assert.deepEqual(revealOptionsOf({ mode: 'forecast' }), { mode: 'forecast' });
    assert.deepEqual(revealOptionsOf({ mode: 'forecast', tour: true }), { mode: 'forecast', tour: true }, '#646: Tour in XR');
    assert.deepEqual(revealOptionsOf({ tour: true }), {}, 'a tour needs the forecast');
    assert.deepEqual(revealOptionsOf({ mode: 'forecast', tour: 'yes' }), { mode: 'forecast' });
    assert.deepEqual(revealOptionsOf({ mode: 'futures' }), { mode: 'futures' }, '#1006: the futures panels open the futures cities');
    assert.deepEqual(revealOptionsOf({ groupId: 0 }), {}, 'the editor tab menu passes a group id');
    assert.deepEqual(revealOptionsOf([{ fsPath: '/a' }]), {}, 'the explorer passes the selected URIs');
    assert.deepEqual(revealOptionsOf({ mode: 'other' }), {});
    // #646: the briefing's cycle items and history events.
    assert.deepEqual(revealOptionsOf({ mode: 'dependency-graph' }), { mode: 'dependency-graph' });
    assert.deepEqual(revealOptionsOf({ mode: 'evolution' }), { mode: 'evolution' });
    assert.deepEqual(revealOptionsOf({ mode: 'project-evolution' }), {}, 'the scene id is not an editor mode');
    assert.deepEqual(revealOptionsOf(undefined), {});
    // #635: the Code-XR IDE asks for a flight too.
    assert.deepEqual(revealOptionsOf({ mode: 'forecast', fly: true }), { mode: 'forecast', fly: true });
    assert.deepEqual(revealOptionsOf({ fly: 'yes' }), {});

    const registry = getActiveServerRegistry();
    const original = registry.getServersByStatus;
    const asked = [];
    registry.getServersByStatus = (status) => (status === 'running'
        ? [{ id: 's', serverInstance: { revealInScene: (file, options) => { asked.push([file, options]); return true; } } }]
        : []);
    try {
        assert.equal(revealInScene('/p/a.ts', undefined, { mode: 'forecast' }), 1);
        assert.equal(revealInScene('/p/b.ts'), 1);
        assert.deepEqual(asked, [['/p/a.ts', { mode: 'forecast' }], ['/p/b.ts', {}]]);
    } finally {
        registry.getServersByStatus = original;
    }
});

test('#1013 the team commands ask every running scene, with no file, for the forecast\'s Team layer, replay or newcomer tour', () => {
    const { revealOptionsOf, revealPayloadOptions, showTeamInScenes } = require('../../out/core/server/analysis/sceneReveal.js');
    assert.deepEqual(revealOptionsOf({ mode: 'forecast', team: 'replay' }), { mode: 'forecast', team: 'replay' });
    assert.deepEqual(revealOptionsOf({ team: 'tour' }), {}, 'the team lives in the forecast');
    assert.deepEqual(revealOptionsOf({ mode: 'forecast', team: 'dance' }), { mode: 'forecast' });
    assert.deepEqual(revealPayloadOptions({ mode: 'forecast', team: 'tour', fly: true }), { mode: 'forecast', fly: true, team: 'tour' });
    assert.deepEqual(revealPayloadOptions({ mode: 'evolution', team: 'tour', tour: true }), { mode: 'evolution' });
    const registry = getActiveServerRegistry();
    const original = registry.getServersByStatus;
    const asked = [];
    registry.getServersByStatus = (status) => (status === 'running'
        ? [{ id: 'a', serverInstance: { revealInScene: (file, options) => { asked.push(['a', file, options]); return true; } } },
            { id: 'b', serverInstance: { revealInScene: (file, options) => { asked.push(['b', file, options]); return true; } } }]
        : []);
    try {
        assert.equal(showTeamInScenes('tour'), 2);
        assert.deepEqual(asked, [['a', '', { mode: 'forecast', team: 'tour' }], ['b', '', { mode: 'forecast', team: 'tour' }]]);
        assert.equal(showTeamInScenes('show', ['b']), 1, 'the IDE asks its own window\'s scene');
    } finally {
        registry.getServersByStatus = original;
    }
});

test('#1141 an agent\'s pointing carries who points and the function; viewers are the people in those scenes\' rooms', () => {
    const { revealOptionsOf, revealPayloadOptions, sceneViewerCount } = require('../../out/core/server/analysis/sceneReveal.js');
    assert.deepEqual(revealPayloadOptions({ fly: true, by: 'Claude', function: 'parse' }), { fly: true, by: 'Claude', function: 'parse' });
    assert.deepEqual(revealPayloadOptions({ fly: true }), { fly: true });
    assert.deepEqual(revealPayloadOptions({ moveCamera: true }), { moveCamera: true });
    assert.deepEqual(revealOptionsOf({ fly: true, moveCamera: true }), { fly: true }, 'only /code-xr focus moves the camera in Agent Flow (#1148)');
    assert.deepEqual(revealOptionsOf({ fly: true, by: 'someone' }), { fly: true }, 'an editor command does not name an agent');
    const registry = getActiveServerRegistry();
    const original = registry.getServersByStatus;
    registry.getServersByStatus = (status) => (status === 'running'
        ? [{ id: 'a', serverInstance: { getConnectedParticipants: () => [{}, {}] } }, { id: 'b', serverInstance: { getConnectedParticipants: () => [{}] } }, { id: 'c', serverInstance: {} }]
        : []);
    try {
        assert.equal(sceneViewerCount(['a', 'c']), 2);
        assert.equal(sceneViewerCount(['c']), 0);
    } finally {
        registry.getServersByStatus = original;
    }
});
