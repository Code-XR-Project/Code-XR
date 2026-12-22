/**
 * #714: the extension's `codeXR.voice.*` (and #1013 `codeXR.team.*`) settings come from the definitions
 * in packages/user-preferences (shared with the Code-XR IDE), and reach the
 * core's scene payload on activation and on every change.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const shared = require(path.join(projectRoot, '..', '..', 'packages', 'user-preferences', 'src', 'scenePreferences.js'));
const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));

test('package.json contributes every shared scene preference exactly as the package defines it', () => {
    const contributed = manifest.contributes.configuration.properties;
    const expected = shared.extensionConfigurationProperties();
    assert.equal(Object.keys(expected).length, shared.SCENE_PREFERENCES.length);
    for (const [key, schema] of Object.entries(expected)) {
        assert.match(key, /^codeXR\.(voice|team|agentFlow)\./, key);
        assert.deepEqual(contributed[key], schema, `${key} drifted from packages/user-preferences`);
    }
});

test('the payload is read from codeXR.* on activation and follows a configuration change', async () => {
    const fake = createFakeVscode({ config: { 'codeXR.voice.language': 'es', 'codeXR.voice.engine': 'nonsense' } });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const holder = requireOut('core/charts/scenePreferences.js');
        const { registerScenePreferences } = requireOut('features/visualization-settings/scenePreferencesSync.js');
        const context = fakeExtensionContext();
        registerScenePreferences(context);
        assert.deepEqual(holder.getScenePreferences(), { version: 1, voice: { enabled: true, language: 'es', engine: 'auto', speechModel: 'ask', readAloud: 'all' }, team: { authorNames: 'initials', aiNarrator: false }, agentFlow: { realTime: true, speed: 1, director: false, seeThrough: true, heat: false, aiFace: true, aiRobot: 'original' } });
        fake.setConfig('codeXR.voice.enabled', false);
        fake.fireConfigChange('codeXR.voice.enabled');
        assert.deepEqual(holder.getScenePreferences().voice, { enabled: false, language: 'es', engine: 'auto', speechModel: 'ask', readAloud: 'all' });
        // A change elsewhere does not rebuild it (nor break it).
        fake.setConfig('codeXR.voice.language', 'en');
        fake.fireConfigChange('codeXR.debug.verboseLogs');
        assert.equal(holder.getScenePreferences().voice.language, 'es');
        assert.ok(holder.scenePreferencesJson().includes('"enabled":false'));
    });
});

test('the shared validation rejects values outside each definition', () => {
    assert.equal(shared.validScenePreference('voice.enabled', 'yes'), undefined);
    assert.equal(shared.validScenePreference('voice.language', 'fr'), undefined);
    assert.equal(shared.validScenePreference('voice.language', 'es'), 'es');
    assert.equal(shared.validScenePreference('voice.unknown', true), undefined);
    const payload = shared.scenePreferencesPayload(() => undefined);
    assert.deepEqual(payload.voice, { enabled: true, language: 'auto', engine: 'auto', speechModel: 'ask', readAloud: 'all' });
});

test('#1168 the AI robot takes the colors of the participants, by name', () => {
    const { COLLABORATION_AVATARS } = require(path.join(projectRoot, 'out', 'core', 'collaboration', 'collaborationProfile.js'));
    const robot = shared.SCENE_PREFERENCES.find((definition) => definition.key === 'agentFlow.aiRobot');
    assert.deepEqual([...robot.options], ['original', ...COLLABORATION_AVATARS.map((avatar) => avatar.label.toLowerCase())]);
});
