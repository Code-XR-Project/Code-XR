import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { PythonEnvironmentService } from '../src/main/python/pythonEnvironment.ts';

describe('setting up the Python environment (#1423)', () => {
    it('runs once when the button is pressed while the start-up one is on its way', async () => {
        const service = new PythonEnvironmentService(path.join(os.tmpdir(), 'codexr-no-such-folder'), () => undefined);
        let valid = false;
        const calls: string[] = [];
        const venv = {
            getEnvironmentStatus: () => ({ isValid: valid, exists: valid, metadata: null }),
            areRequiredPackagesInstalled: () => Promise.resolve(true),
            findSystemPython: () => new Promise((resolve) => setTimeout(() => resolve({ command: { executable: 'python3', args: [] }, version: '3.12.0' }), 10)),
            createEnvironment: async () => {
                calls.push('create');
                await new Promise((resolve) => setTimeout(resolve, 20));
                valid = true;
            },
            initializeEnvironment: () => Promise.resolve(calls.push('repair')),
        };
        (service as unknown as { venv: typeof venv }).venv = venv;

        const [first, second] = await Promise.all([service.ensureReady(), service.setUp()]);
        assert.deepEqual(calls, ['create']);
        assert.equal(first.state, 'ready');
        assert.equal(second.state, 'ready');
        await service.setUp();
        assert.deepEqual(calls, ['create'], 'a ready environment is left alone');
    });
});
