// #935 the page's expected cancellations stay out of the console; #934 Reduce motion reaches the XR scene.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isExpectedCancellation } from '../src/shared/pageErrors.ts';
import { ideScenePreferences, isScenePreference } from '../src/main/settings/scenePayload.ts';
import { resolveSettings } from '../src/shared/settings.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (relative: string): string => fs.readFileSync(path.join(here, '..', relative), 'utf8');

describe('expected rejections (#935)', () => {
    it('recognises Monaco\'s CancellationError and nothing else', () => {
        const canceled = Object.assign(new Error('Canceled'), { name: 'Canceled' });
        assert.equal(isExpectedCancellation(canceled), true);
        assert.equal(isExpectedCancellation({ name: 'Canceled', message: 'Canceled' }), true, 'from another realm too');
        assert.equal(isExpectedCancellation(new Error('Canceled')), false, 'an ordinary error that says so');
        assert.equal(isExpectedCancellation(Object.assign(new Error('Request canceled by the server'), { name: 'Canceled' })), false);
        assert.equal(isExpectedCancellation('Canceled'), false);
        assert.equal(isExpectedCancellation(null), false);
        assert.equal(isExpectedCancellation(undefined), false);
    });

    it('the bridge drops them before the console and the log, and reports every other rejection', () => {
        const bridge = source('src/bridge/index.ts');
        assert.match(bridge, /addEventListener\('unhandledrejection', \(event\) => \{\s*\/\/[^\n]*\n\s*if \(isExpectedCancellation\(event\.reason\)\) \{\s*event\.preventDefault\(\);\s*return;\s*\}\s*forward\('error', \['Unhandled rejection:', event\.reason\]\);/);
    });

    it('the notification plugin is registered without its page script (it called a command no capability grants)', () => {
        const main = source('src-tauri/src/main.rs');
        assert.match(main, /\.plugin\(notifications::WithoutPageScript\(tauri_plugin_notification::init\(\)\)\)/);
        assert.doesNotMatch(main, /\.plugin\(tauri_plugin_notification::init\(\)\)/);
        for (const file of ['app.json', 'scene.json']) {
            assert.doesNotMatch(source(`src-tauri/capabilities/${file}`), /notification/, `${file} still grants the page nothing of the plugin`);
        }
    });
});

describe('Reduce motion in the XR scene (#934)', () => {
    it('is written into the IDE\'s scene preferences with the Voice settings', () => {
        const defaults = resolveSettings({}, {}).effective;
        assert.deepEqual(ideScenePreferences(defaults).motion, { reduce: false }, 'Auto: the scene follows the OS');
        const on = ideScenePreferences({ ...defaults, 'workbench.reduceMotion': 'on', 'voice.language': 'es' });
        assert.deepEqual(on.motion, { reduce: true });
        assert.equal(on.voice.language, 'es');
        assert.equal(on.version, 1);
    });

    it('a change of it is a scene preference change, sent to the open scenes', () => {
        assert.equal(isScenePreference('workbench.reduceMotion'), true);
        assert.equal(isScenePreference('voice.readAloud'), true);
        assert.equal(isScenePreference('workbench.density'), false);
        assert.equal(isScenePreference(undefined), false);
        assert.match(source('src/main/settings/settingsIpc.ts'), /applyScenePreferences\(\(await settings\.snapshot\(null\)\)\.effective, \{ live: true \}\)/);
    });
});
