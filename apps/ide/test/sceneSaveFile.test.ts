// #1129: a file a scene offers to save (Agent Flow's "Export metrics" ZIP):
// the scene bridge message and its checks. The IDE then asks where to save
// it (ipc.ts); the report and the ZIP are tested in the extension
// (test/analysis/agentFlowReport.test.cjs).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toSceneBridgeMessage, toSceneSaveFile } from '../src/shared/sceneBridge.ts';

describe('the scene bridge carries a file to save, checked again in the main process', () => {
    it('accepts a plain name with a known extension and base64 bytes', () => {
        const file = { name: 'agent-flow-metrics-2026-12-21-1a2b3c4d.zip', base64: 'UEsFBgAAAAA=' };
        assert.deepEqual(toSceneBridgeMessage({ type: 'save-file', file }), { type: 'save-file', file });
        assert.deepEqual(toSceneSaveFile({ ...file, mime: 'application/zip' }), file, 'extra fields are dropped');
    });
    it('refuses folders, hidden files, unknown extensions and anything that is not base64', () => {
        for (const name of ['../x.zip', 'a/b.zip', '.hidden.zip', 'run.exe', 'x.zip.sh', '', 'C:\\x.zip']) {
            assert.equal(toSceneSaveFile({ name, base64: 'AA==' }), null, name);
        }
        assert.equal(toSceneSaveFile({ name: 'a.zip', base64: '' }), null);
        assert.equal(toSceneSaveFile({ name: 'a.zip', base64: 'not base64!' }), null);
        assert.equal(toSceneSaveFile({ name: 'a.zip', base64: 42 }), null);
        assert.equal(toSceneSaveFile('a.zip'), null);
        assert.equal(toSceneBridgeMessage({ type: 'save-file', file: { name: '../a.zip', base64: 'AA==' } }), null);
    });
});
