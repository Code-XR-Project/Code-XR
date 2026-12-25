import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    analysedFilesLabel, analysisKindLabel, displayAddress, elapsedLabel, INITIAL_SHARE_VIEW, reduceShare, SCENE_LOADING, SCENE_PLACEHOLDER_TIMEOUT_MS,
    initialSceneLoad, initialSceneStatus, SceneReports, sceneFreshness, sceneLoadView, scenePlaceholderText, sceneStatusLabel, sceneStatusTitle, sceneStatusVisible, shareControls, type ShareAction, type ShareView,
} from '../src/renderer/sceneHeaderModel.ts';
import { SCENE_LOAD_TIMEOUT_MS, type SceneUpdatedEvent } from '../src/shared/api.ts';
import { setLocale } from '../src/shared/i18n/i18n.ts';

const PUBLIC = 'https://calm-river-42.trycloudflare.com';

function run(...actions: ShareAction[]): ShareView {
    return actions.reduce(reduceShare, INITIAL_SHARE_VIEW);
}

describe('scene header labels', () => {
    it('names the analysis kind', () => {
        assert.equal(analysisKindLabel('project-xr-deep'), 'XR · project, deep');
        assert.equal(analysisKindLabel('project-livepanel-deep'), 'LivePanel · project, deep');
        assert.equal(analysisKindLabel('directory-xr'), 'XR · folder');
        assert.equal(analysisKindLabel('file-xr'), 'XR · file');
        assert.equal(analysisKindLabel('file-livepanel'), 'LivePanel · file');
        assert.equal(analysisKindLabel('dom'), 'DOM · file');
    });

    it('shows a root URL as its origin', () => {
        assert.equal(displayAddress('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');
        assert.equal(displayAddress('http://localhost:3001'), 'http://localhost:3001');
        assert.equal(displayAddress('http://[::1]:3443/'), 'http://[::1]:3443');
    });

    it('keeps a path and shows anything unparseable as given', () => {
        assert.equal(displayAddress('http://127.0.0.1:3000/scene/index.html'), 'http://127.0.0.1:3000/scene/index.html');
        assert.equal(displayAddress('not a url'), 'not a url');
    });
});

describe('reduceShare / shareControls', () => {
    it('starts stopped with the share button', () => {
        const controls = shareControls(INITIAL_SHARE_VIEW);
        assert.equal(controls.shareVisible, true);
        assert.equal(controls.shareDisabled, false);
        assert.equal(controls.shareLabel, 'Share through Cloudflare');
        assert.equal(controls.stopVisible, false);
        assert.equal(controls.publicUrl, null);
        assert.equal(controls.error, null);
    });

    it('is busy while the tunnel starts, and ignores a second click', () => {
        const view = run({ type: 'share' });
        assert.deepEqual(view, { status: 'starting', busy: true });
        assert.equal(reduceShare(view, { type: 'share' }), view);
        const controls = shareControls(view);
        assert.equal(controls.shareDisabled, true);
        assert.equal(controls.shareLabel, 'Starting tunnel…');
    });

    it('shows the public URL and Stop sharing once shared', () => {
        const controls = shareControls(run({ type: 'share' }, { type: 'update', share: { status: 'shared', publicUrl: PUBLIC } }));
        assert.equal(controls.shareVisible, false);
        assert.equal(controls.stopVisible, true);
        assert.equal(controls.stopDisabled, false);
        assert.equal(controls.publicUrl, PUBLIC);
    });

    it('waits on Stop sharing, then goes back to stopped', () => {
        const stopping = run({ type: 'update', share: { status: 'shared', publicUrl: PUBLIC } }, { type: 'stop' });
        assert.equal(shareControls(stopping).stopDisabled, true);
        assert.equal(shareControls(stopping).publicUrl, PUBLIC);
        const stopped = reduceShare(stopping, { type: 'update', share: { status: 'stopped' } });
        assert.deepEqual(stopped, { status: 'stopped', publicUrl: undefined, error: undefined, busy: false });
    });

    it('shows a failure and lets the person try again', () => {
        const view = run({ type: 'share' }, { type: 'failed', message: 'cloudflared exited' });
        const controls = shareControls(view);
        assert.equal(controls.error, 'cloudflared exited');
        assert.equal(controls.shareVisible, true);
        assert.equal(controls.shareDisabled, false);
    });

    it('takes the state of a newly opened scene as it is', () => {
        const view = run({ type: 'share' }, { type: 'reset', share: { status: 'shared', publicUrl: PUBLIC } });
        assert.equal(view.busy, false);
        assert.equal(shareControls(view).publicUrl, PUBLIC);
    });

    it('never shows a shared row without an address', () => {
        assert.equal(shareControls(run({ type: 'update', share: { status: 'shared' } })).stopVisible, false);
    });
});

describe('analysedFilesLabel (#203)', () => {
    it('counts the files the analysis took, and says nothing while unknown', () => {
        assert.equal(analysedFilesLabel(870), '870 files');
        assert.equal(analysedFilesLabel(1), '1 file');
        assert.equal(analysedFilesLabel(0), '0 files');
        assert.equal(analysedFilesLabel(12345), '12,345 files');
        assert.equal(analysedFilesLabel(undefined), '');
        assert.equal(analysedFilesLabel(-1), '');
    });
});


describe('scene freshness chip (O10, #512)', () => {
    afterEach(() => setLocale('en'));
    const status = (overrides: Partial<Pick<SceneUpdatedEvent, 'refresh' | 'mode' | 'following'>> = {}): Pick<SceneUpdatedEvent, 'refresh' | 'mode' | 'following'> => ({ refresh: 'settled', mode: 'single', following: true, ...overrides });

    it('says how fresh the scene is, most important first', () => {
        assert.equal(sceneStatusLabel(sceneFreshness(status({ refresh: 'pending' }), 0, 0)), 'Updating…');
        assert.equal(sceneStatusLabel(sceneFreshness(status(), 1_000, 13_500)), 'Updated 12 s ago');
        assert.equal(sceneStatusLabel(sceneFreshness(status(), 0, 180_000)), 'Updated 3 min ago');
        assert.equal(sceneStatusLabel(sceneFreshness(status({ refresh: 'paused', mode: 'dependency-graph' }), 0, 0)), 'Paused: dependency graph shown');
        assert.equal(sceneStatusLabel(sceneFreshness(status({ refresh: 'paused', mode: 'something-new' }), 0, 0)), 'Paused: another analysis shown');
        // Not following wins over everything: nothing will refresh.
        assert.equal(sceneStatusLabel(sceneFreshness(status({ refresh: 'pending', following: false }), 0, 0)), 'Not following changes');
        assert.deepEqual(sceneFreshness(status(), 5_000, 1_000), { kind: 'updated', seconds: 0 });
    });

    it('counts elapsed time in seconds, minutes, hours and days', () => {
        assert.equal(elapsedLabel(59), '59 s');
        assert.equal(elapsedLabel(60), '1 min');
        assert.equal(elapsedLabel(7_200), '2 h');
        assert.equal(elapsedLabel(3 * 86_400 + 5), '3 d');
    });

    it('speaks Spanish too', () => {
        setLocale('es');
        assert.equal(sceneStatusLabel(sceneFreshness(status({ refresh: 'paused', mode: 'dependency-graph' }), 0, 0)), 'En pausa: se muestra el grafo de dependencias');
        assert.equal(sceneStatusLabel(sceneFreshness(status(), 0, 12_000)), 'Actualizada hace 12 s');
    });

    it('has a tooltip for every state', () => {
        const states = [status({ following: false }), status({ refresh: 'paused' }), status({ refresh: 'pending' }), status()];
        for (const state of states) {
            assert.notEqual(sceneStatusTitle(sceneFreshness(state, 0, 0)), '');
        }
    });
});

describe('scene placeholder (O10, #512)', () => {
    it('loads, then shows nothing, or says the scene did not load', () => {
        assert.equal(scenePlaceholderText(SCENE_LOADING), 'Loading the scene…');
        assert.deepEqual(sceneLoadView('loaded'), { kind: 'loaded' });
        assert.equal(scenePlaceholderText(sceneLoadView('loaded')), '');
        assert.equal(scenePlaceholderText(sceneLoadView('failed')), 'Scene did not load.');
        assert.equal(scenePlaceholderText(sceneLoadView('timeout')), 'Scene did not load: it took too long.');
        // The renderer's backstop never fires before the main process's own timeout (a cold WebKitGTK takes up to 35 s).
        assert.ok(SCENE_PLACEHOLDER_TIMEOUT_MS > SCENE_LOAD_TIMEOUT_MS);
        assert.ok(SCENE_LOAD_TIMEOUT_MS >= 40_000);
    });

    it('starts from a load reported before the panel showed the scene (#550)', () => {
        const url = 'http://localhost:3000';
        assert.deepEqual(initialSceneLoad(url, null), SCENE_LOADING);
        assert.deepEqual(initialSceneLoad(url, { url, state: 'loaded' }), { kind: 'loaded' });
        assert.deepEqual(initialSceneLoad(url, { url, state: 'timeout' }), { kind: 'failed', state: 'timeout' });
        // A load of another scene (the one this replaces) says nothing about this one.
        assert.deepEqual(initialSceneLoad(url, { url: 'http://localhost:3001', state: 'loaded' }), SCENE_LOADING);
    });

    it('does not take the load of the scene before, at the same address, for its own (#1246)', () => {
        const url = 'http://localhost:3000';
        const reports = new SceneReports();
        assert.equal(reports.announced, false);
        reports.opened();
        reports.load = { url, state: 'loaded' };
        reports.status = { url, revision: 4, refresh: 'settled', mode: 'single', following: true };
        assert.deepEqual(initialSceneLoad(url, reports.load), { kind: 'loaded' });
        reports.closed();
        assert.equal(reports.announced, false, 'a scene closed during the startup animation is not shown after it');
        reports.opened();
        assert.deepEqual(initialSceneLoad(url, reports.load), SCENE_LOADING);
        assert.equal(initialSceneStatus(url, reports.status), null);
    });

    it('starts from a refresh state reported before the panel showed the scene, so the chip is there at once (#576)', () => {
        const url = 'http://localhost:3000';
        const status: SceneUpdatedEvent = { url, revision: 0, files: 12, refresh: 'settled', mode: 'single', following: true };
        assert.equal(initialSceneStatus(url, null), null);
        assert.equal(initialSceneStatus(url, status), status);
        assert.equal(initialSceneStatus('http://localhost:3001', status), null, 'the status of the scene this replaces');
    });

    it('shows no freshness chip on a scene that did not load (#576)', () => {
        const status: SceneUpdatedEvent = { url: 'http://localhost:3000', revision: 2, refresh: 'settled', mode: 'single', following: true };
        assert.equal(sceneStatusVisible(status, sceneLoadView('loaded')), true);
        assert.equal(sceneStatusVisible(status, SCENE_LOADING), true);
        assert.equal(sceneStatusVisible(status, sceneLoadView('timeout')), false);
        assert.equal(sceneStatusVisible(status, sceneLoadView('failed')), false);
        assert.equal(sceneStatusVisible(null, sceneLoadView('loaded')), false);
    });
});
