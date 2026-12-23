'use strict';

/**
 * The scene asset table (core/analysis/scene-assets/sceneAssets): where each
 * file comes from, and the refusal of a source that is not there. The text and
 * the exact set each scene ships are pinned by sceneLaunchFiles.test.cjs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { XR_SCENE_ASSETS, DOM_SCENE_ASSETS, readSceneAssets, readRoomTextures } = require('../../out/core/analysis/scene-assets/sceneAssets.js');

const projectRoot = path.resolve(__dirname, '..', '..');
const MISSING_ROOT = path.join(os.tmpdir(), 'codexr-no-such-extension-root');

const SINGLE_FILES = [
    ['codexrAvatarRuntime.js', 'components/codexr/avatar', 'Code-XR avatar runtime'],
    ['codexrDebugRuntime.js', 'components/codexr/debug', 'Code-XR debug runtime'],
    ['codexrCommonRuntime.js', 'components/common', 'Code-XR common runtime'],
    ['codexrGitRefPickerRuntime.js', 'components/common', 'Code-XR Git ref picker runtime'],
    ['dependencyVisualBudgetRuntime.js', 'components/codexr/dependency-visual-budget', 'Dependency visual budget runtime'],
    ['codexrImmersiveRigRuntime.js', 'components/codexr/immersive-rig', 'Code-XR immersive-rig runtime'],
    ['codexrPointerPolicyRuntime.js', 'components/codexr/pointer-policy', 'Code-XR pointer-policy runtime'],
    ['renderBudgetRuntime.js', 'components/codexr/render-budget', 'Render budget runtime'],
    ['codexrAgentCallRuntime.js', 'components/codexr/agent-call', 'Code-XR agent call runtime'],
    ['codexrAgentChatRuntime.js', 'components/codexr/agent-chat', 'Code-XR agent chat runtime'],
    ['codexrPeoplePanelRuntime.js', 'components/codexr/people-panel', 'Code-XR people panel runtime'],
    ['codexrRoomRuntime.js', 'components/codexr/xr-room', 'Code-XR room runtime'],
    ['codexrMultiScreenManagerRuntime.js', 'components/codexr/virtual-screen', 'Virtual screen manager runtime'],
    ['codexrDomSceneCollaborationRuntime.js', 'components/codexr/dom-scene', 'Code-XR DOM scene collaboration runtime'],
];

const byName = new Map([...XR_SCENE_ASSETS, ...DOM_SCENE_ASSETS].map((asset) => [asset.outputName, asset]));

test('every one-file runtime is read from its own folder, and says so when it is not there', async () => {
    for (const [name, folder, label] of SINGLE_FILES) {
        const relative = path.join('templates', ...folder.split('/'), name);
        assert.ok(await byName.get(name).read(projectRoot) === fs.readFileSync(path.join(projectRoot, relative), 'utf8'), name);
        await assert.rejects(byName.get(name).read(MISSING_ROOT), { message: `${label} not found at ${path.join(MISSING_ROOT, relative)}` });
    }
});

test('every other asset refuses a missing source too, and no scene names a file twice', async () => {
    for (const asset of byName.values()) {
        await assert.rejects(asset.read(MISSING_ROOT), asset.outputName);
    }
    await assert.rejects(byName.get('guide.html').read(MISSING_ROOT), { code: 'ENOENT' });
    for (const assets of [XR_SCENE_ASSETS, DOM_SCENE_ASSETS]) {
        assert.equal(new Set(assets.map(({ outputName }) => outputName)).size, assets.length);
        assert.deepEqual([...(await readSceneAssets(assets, projectRoot)).keys()], assets.map(({ outputName }) => outputName));
    }
});

test('the textures of the room are walked with posix paths, and a missing folder is refused', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-room-nested-'));
    try {
        const textures = path.join(root, 'templates', 'components', 'codexr', 'xr-room', 'textures');
        await assert.rejects(readRoomTextures(root), { message: `Code-XR room texture directory not found at ${textures}` });
        fs.mkdirSync(path.join(textures, 'inner'), { recursive: true });
        fs.writeFileSync(path.join(textures, 'inner', 'a.svg'), '<svg/>');
        assert.deepEqual([...await readRoomTextures(root)], [['assets/codexr/xr-room/textures/inner/a.svg', '<svg/>']]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
