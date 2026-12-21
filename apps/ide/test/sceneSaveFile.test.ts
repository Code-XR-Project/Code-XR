// #1128/#1129: an Agent Flow video, replay or metrics ZIP saved from the scene view. The scene
// side (recorder, replay file) is tested in the extension
// (test/analysis/agentFlowReplay.test.cjs).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SCENE_SAVE_FILE_MAX_BYTES, toSceneBridgeMessage, toSceneSaveFile } from '../src/shared/sceneBridge.ts';
import { saveSceneFile, type SceneSaveDeps } from '../src/main/analysis/sceneSaveFile.ts';

const DATA = Buffer.from('hello video').toString('base64');

describe('the scene bridge carries a file to save, checked again in the main process', () => {
    it('accepts a plain name with a known extension and base64 data', () => {
        const file = toSceneSaveFile({ name: 'agent-flow-demo-2026-12-21.webm', data: DATA });
        assert.deepEqual(file, { name: 'agent-flow-demo-2026-12-21.webm', data: DATA, filter: { name: 'WebM video', extensions: ['webm'] } });
        assert.equal(toSceneSaveFile({ name: 'agent-flow-demo-2026-12-21.codexr-replay.json', data: DATA })?.filter.name, 'Code-XR replay');
        assert.equal(toSceneSaveFile({ name: 'clip.MP4', data: DATA })?.filter.extensions[0], 'mp4');
        // #1129: Agent Flow's metrics archive.
        assert.equal(toSceneSaveFile({ name: 'agent-flow-metrics-2026-12-21-1a2b3c4d.zip', data: DATA })?.filter.name, 'ZIP archive');
        assert.deepEqual(toSceneBridgeMessage({ type: 'save-file', file: { name: 'a.webm', data: DATA } }), { type: 'save-file', file: { name: 'a.webm', data: DATA, filter: { name: 'WebM video', extensions: ['webm'] } } });
    });

    it('refuses folders, unknown types, bad data and oversized files', () => {
        for (const name of ['../a.webm', 'a/b.webm', 'C:\\a.webm', '.bashrc', 'a.exe', 'a.sh', 'noext', '', 'x'.repeat(121) + '.webm', 'a:b.webm']) {
            assert.equal(toSceneSaveFile({ name, data: DATA }), null, name);
        }
        assert.equal(toSceneSaveFile({ name: 'a.webm', data: '' }), null);
        assert.equal(toSceneSaveFile({ name: 'a.webm', data: 'not base64!' }), null);
        assert.equal(toSceneSaveFile({ name: 'a.webm', data: 'abc' }), null, 'not a multiple of 4');
        assert.equal(toSceneSaveFile({ name: 'a.webm', data: 'A'.repeat(Math.ceil(SCENE_SAVE_FILE_MAX_BYTES / 3) * 4 + 4) }), null);
        assert.equal(toSceneSaveFile(null), null);
        assert.equal(toSceneSaveFile([]), null);
        assert.equal(toSceneBridgeMessage({ type: 'save-file', file: { name: 'a.exe', data: DATA } }), null);
    });
});

function deps(answer: { canceled: boolean; filePath?: string }, fail = false) {
    const calls: { dialog: unknown[]; writes: Array<[string, string]> } = { dialog: [], writes: [] };
    const d: SceneSaveDeps = {
        showSaveDialog: async (options) => { calls.dialog.push(options); return answer; },
        writeFile: async (filePath, bytes) => {
            if (fail) { throw new Error('disk full'); }
            calls.writes.push([filePath, Buffer.from(bytes).toString()]);
        },
        defaultFolder: () => '/home/me',
    };
    return { d, calls };
}

describe('saving a scene file asks where, and writes only there', () => {
    const file = toSceneSaveFile({ name: 'agent-flow-demo-2026-12-21.webm', data: DATA })!;

    it('writes the decoded bytes to the picked path', async () => {
        const { d, calls } = deps({ canceled: false, filePath: '/tmp/out.webm' });
        assert.deepEqual(await saveSceneFile(file, d), { status: 'saved', filePath: '/tmp/out.webm' });
        assert.deepEqual(calls.writes, [['/tmp/out.webm', 'hello video']]);
        const options = calls.dialog[0] as { defaultPath: string; filters: unknown };
        assert.match(options.defaultPath, /agent-flow-demo-2026-12-21\.webm$/);
        assert.deepEqual(options.filters, [{ name: 'WebM video', extensions: ['webm'] }]);
    });

    it('writes nothing when the dialog is cancelled', async () => {
        const { d, calls } = deps({ canceled: true });
        assert.deepEqual(await saveSceneFile(file, d), { status: 'canceled' });
        assert.deepEqual(calls.writes, []);
    });

    it('reports a failed write', async () => {
        const { d } = deps({ canceled: false, filePath: '/tmp/out.webm' }, true);
        assert.deepEqual(await saveSceneFile(file, d), { status: 'failed', message: 'disk full' });
    });
});
