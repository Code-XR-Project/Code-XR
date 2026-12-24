'use strict';

/**
 * ANA-16: the size of the Python environment is measured by the status
 * command, which shows it, and not on every draw of the sidebar header.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

test('only the status command walks the environment, and it shows the size', async () => {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    const venv = path.join(context.globalStorageUri.fsPath, 'python-env', 'venv');
    fs.mkdirSync(path.join(venv, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(venv, 'lib', 'big.bin'), Buffer.alloc(2 * 1024 * 1024));
    fs.writeFileSync(path.join(path.dirname(venv), 'state.json'), JSON.stringify({
        venvPath: venv, createdAt: '2026-01-01T00:00:00Z', pythonVersion: '3.12', isActive: true,
        lastValidated: '2026-01-01T00:00:00Z', dependencies: [],
    }));

    const readdirSync = fs.readdirSync;
    let walked = 0;
    fs.readdirSync = (target, ...rest) => {
        if (String(target).startsWith(venv)) { walked += 1; }
        return readdirSync(target, ...rest);
    };
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { VenvManager } = requireOut('core/python-env/venvManager.js');
            const { PythonEnvCommands } = requireOut('features/python-env/commands/pythonEnvCommands.js');

            const status = new VenvManager(context).getEnvironmentStatus();
            assert.equal(status.exists, true);
            assert.equal(status.isValid, false);
            assert.equal(walked, 0, 'the header asks for the status on every draw');

            const command = new PythonEnvCommands(context).getCommandRegistrations()
                .find((entry) => entry.id === 'codeXR.pythonEnv.status');
            await command.handler();
            assert.match(fake.messages.at(-1).message, /Environment Size: ~2 MB/);
            assert.ok(walked > 0);
        });
    } finally {
        fs.readdirSync = readdirSync;
        context.cleanup?.();
    }
});

test('ANA-B14: a warning of pip is not a package', async () => {
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { VenvManager } = requireOut('core/python-env/venvManager.js');
            const manager = new VenvManager(context);
            const stdout = 'chardet==5.2.0\r\nradon==6.0.1\n';
            const stderr = 'WARNING: Ignoring invalid distribution ~ip\n';
            manager.runVenvPip = async () => ({ stdout, stderr, output: stdout + stderr });
            assert.deepEqual(await manager.getInstalledDependencies(), ['chardet==5.2.0', 'radon==6.0.1']);
        });
    } finally {
        context.cleanup?.();
    }
});
