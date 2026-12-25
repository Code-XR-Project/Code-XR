import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { windowForScene, type SceneWindows } from '../src/main/analysis/sceneOwner.ts';

interface FakeWindow {
    closed: boolean;
    folder: string | null;
}

describe('the window a finished analysis is shown in', () => {
    const other: FakeWindow = { closed: false, folder: '/other' };
    const windows: SceneWindows<FakeWindow> = { isDestroyed: (window) => window.closed, folderOf: (window) => window.folder, fallback: () => other };

    it('is the one that asked for it', () => {
        const window: FakeWindow = { closed: false, folder: '/a' };
        assert.equal(windowForScene({ window, folder: '/a' }, windows), window);
    });

    it('is none once that window closed: another window keeps its own scene', () => {
        assert.equal(windowForScene({ window: { closed: true, folder: null }, folder: '/a' }, windows), null);
    });

    it('is none once that window opened another folder', () => {
        assert.equal(windowForScene({ window: { closed: false, folder: '/b' }, folder: '/a' }, windows), null);
    });

    it('is the focused window for a scene no window asked for', () => {
        assert.equal(windowForScene(null, windows), other);
    });
});
