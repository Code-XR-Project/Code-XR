/**
 * #934: the host's scene preferences reach a scene already open (the room's
 * `scene-preferences`) and a scene loaded later (written into the page the
 * server serves). The scene side is test/analysis/hostReducedMotion.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const holder = require('../../out/core/charts/scenePreferences.js');
const { pushScenePreferences, SCENE_PREFERENCES_MESSAGE } = require('../../out/core/server/analysis/scenePreferencesPush.js');
const { getActiveServerRegistry } = require('../../out/core/server/registry/activeServerRegistry.js');

const PAGE = '<head><script id="codexr-scene-preferences" type="application/json">{"version":1}</script></head>';

test('#934 a served scene carries the preferences in force now, not the ones it was generated with', () => {
    const fresh = holder.withCurrentScenePreferences(PAGE, { version: 1, motion: { reduce: true }, note: '</script>' });
    assert.equal(fresh, '<head><script id="codexr-scene-preferences" type="application/json">{"version":1,"motion":{"reduce":true},"note":"\\u003c/script>"}</script></head>');
    assert.equal(holder.withCurrentScenePreferences(PAGE, {}), PAGE, 'nothing set by a host yet: the page as generated');
    assert.equal(holder.withCurrentScenePreferences('<p>no scene</p>', { motion: { reduce: true } }), '<p>no scene</p>');
});

test('#934 every running server is told the payload; the server sends it to its room', () => {
    assert.equal(SCENE_PREFERENCES_MESSAGE, 'scene-preferences');
    const registry = getActiveServerRegistry();
    const original = registry.getServersByStatus;
    const told = [];
    registry.getServersByStatus = (status) => (status === 'running'
        ? [{ id: 'a', serverInstance: { sendScenePreferences: (payload) => { told.push(['a', payload]); return true; } } }, { id: 'old', serverInstance: {} }, {}]
        : []);
    try {
        assert.equal(pushScenePreferences({ motion: { reduce: true } }), 1);
        assert.deepEqual(told, [['a', { motion: { reduce: true } }]]);
    } finally {
        registry.getServersByStatus = original;
    }
    const server = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', 'server', 'httpServer.ts'), 'utf8');
    assert.match(server, /this\.tellRoom\(SCENE_PREFERENCES_MESSAGE, \{ \.\.\.payload \}\)/);
    assert.match(server, /const rewriteHtml = \(html: string\): string => this\.visitorNames\.pageFor\(req, withCurrentScenePreferences\(localLibraries \? rewriteSceneLibraryUrls\(html\) : html\)\);/);
});
