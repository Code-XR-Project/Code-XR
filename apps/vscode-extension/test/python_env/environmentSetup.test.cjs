'use strict';

/**
 * How the set-up of the Python environment picks its Python, repairs what it
 * finds and runs its commands. The commands themselves are answered by the test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');
const { PythonEnvUtils } = require('../../out/core/python-env/pythonEnvUtils.js');

const ok = (stdout = '') => ({ stdout, stderr: '', output: stdout });

/** A venv folder that `isValidVenv` accepts, made with the Python of `version`. */
function writeVenv(venv, version) {
    for (const file of [PythonEnvUtils.getVenvPythonPath(venv), PythonEnvUtils.getVenvPipPath(venv)]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '');
    }
    fs.writeFileSync(path.join(venv, 'pyvenv.cfg'), `home = /usr/bin\nversion = ${version}\n`);
}

/** Runs `body` with a manager whose commands `answer(line, command)` answers; an Error it returns is thrown. */
async function withManager(answer, body) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    const venv = path.join(context.globalStorageUri.fsPath, 'python-env', 'venv');
    const lines = [];
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { VenvManager } = requireOut('core/python-env/venvManager.js');
            const { PythonEnvUiStateService } = requireOut('core/python-env/pythonEnvUiState.js');
            const run = async (command) => {
                const line = PythonEnvUtils.formatCommand(command);
                lines.push(line);
                const result = await answer(line, command);
                if (result instanceof Error) {
                    throw result;
                }
                return result ?? ok();
            };
            const createManager = () => {
                const manager = new VenvManager(context);
                manager.executeCommand = run;
                return manager;
            };
            await body({ manager: createManager(), createManager, venv, lines, fake, context, requireOut, uiState: PythonEnvUiStateService.getInstance() });
        });
    } finally {
        context.cleanup?.();
    }
}

test('a Python too old for the analysis packages is skipped for one that is not', async () => {
    const answer = (line) => {
        if (line === 'python3 --version' || line === 'py -3 --version') { return ok('Python 3.9.6'); }
        if (line === 'python --version') { return ok('Python 3.12.1'); }
        return undefined;
    };
    await withManager(answer, async ({ manager }) => {
        assert.deepEqual(await manager.findSystemPython(), { command: { executable: 'python', args: [] }, version: '3.12.1' });
    });
});

test('with nothing but an old Python the set-up says which one it found and which one it needs', async () => {
    const answer = (line) => {
        if (line === 'python3 --version' || line === 'py -3 --version') { return ok('Python 3.9.6'); }
        return / --version$/.test(line) ? new Error('ENOENT') : undefined;
    };
    await withManager(answer, async ({ manager, lines }) => {
        await assert.rejects(manager.createEnvironment(), (error) => {
            assert.match(error.message, /Python 3\.10 or newer/);
            assert.match(error.message, /3\.9\.6/);
            return true;
        });
        assert.equal(lines.some((line) => line.includes('-m venv')), false, 'an environment it cannot fill is not created');
    });
});
