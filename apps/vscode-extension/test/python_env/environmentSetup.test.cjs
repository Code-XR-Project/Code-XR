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
            // The state first: requireOut loads a fresh copy, and the manager must keep this one.
            const { PythonEnvUiStateService } = requireOut('core/python-env/pythonEnvUiState.js');
            const { VenvManager } = requireOut('core/python-env/venvManager.js');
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

test('on a Debian or Ubuntu without python3-venv the first line says what to install', async () => {
    const debian = 'Command failed (exit code 1): python3 -m venv /x/venv\nThe virtual environment was not created successfully because ensurepip is not\n'
        + 'available.  On Debian/Ubuntu systems, you need to install the python3-venv\npackage using the following command.\n\n    apt install python3.12-venv\n';
    for (const [output, name] of [[debian, 'python3.12-venv'], ['Command failed (exit code 1): python3 -m venv /x\n/usr/bin/python3: No module named venv', 'python3-venv']]) {
        const answer = (line) => {
            if (/ --version$/.test(line)) { return ok('Python 3.12.1'); }
            return line.includes('-m venv') ? new Error(output) : undefined;
        };
        await withManager(answer, async ({ manager }) => {
            await assert.rejects(manager.createEnvironment(), (error) => {
                assert.ok(error.message.split('\n')[0].includes(`sudo apt install ${name})`), error.message);
                assert.ok(error.message.includes(output), 'Show Details keeps what Python said');
                return true;
            });
        });
    }
});

test('an environment whose pip no longer runs is built again, not repaired for ever', async () => {
    // What a distribution upgrade leaves: bin/python is now 3.12 and every package sits under lib/python3.10.
    let rebuilt = false;
    const answer = (line) => {
        if (/python3 --version|py -3 --version/.test(line)) { return ok('Python 3.12.1'); }
        if (line.includes('-m venv')) { rebuilt = true; return undefined; }
        if (!rebuilt && (/-m (pip|ensurepip)/.test(line) || line.includes('import tree_sitter'))) { return new Error('No module named pip'); }
        return undefined;
    };
    await withManager(answer, async ({ manager, venv, uiState }) => {
        writeVenv(venv, '3.10.12');
        await manager.initializeEnvironment();
        assert.equal(rebuilt, true);
        assert.equal(uiState.getState().status, 'ready');
    });
});

test('an environment made with a Python that is now too old is built again', async () => {
    let rebuilt = false;
    const answer = (line) => {
        if (/python3 --version|py -3 --version/.test(line)) { return ok('Python 3.12.1'); }
        if (line.includes('-m venv')) { rebuilt = true; return undefined; }
        if (!rebuilt && line.includes('import tree_sitter')) { return new Error('No module named tree_sitter_language_pack'); }
        if (!rebuilt && line.includes('tree-sitter-language-pack')) { return new Error('No matching distribution found'); }
        return undefined;
    };
    await withManager(answer, async ({ manager, venv, uiState }) => {
        writeVenv(venv, '3.9.6');
        await manager.initializeEnvironment();
        assert.equal(rebuilt, true);
        assert.equal(uiState.getState().status, 'ready');
    });
});

test('a healthy environment is verified, not built again', async () => {
    await withManager(() => undefined, async ({ manager, venv, lines }) => {
        writeVenv(venv, '3.12.1');
        await manager.initializeEnvironment();
        assert.equal(lines.some((line) => line.includes('-m venv')), false);
    });
});

test('the set-up runs away from the project, whose files would shadow the modules of Python', async () => {
    const fake = createFakeVscode();
    const context = fakeExtensionContext();
    const cp = require('node:child_process');
    const spawn = cp.spawn;
    const folders = [];
    cp.spawn = (_program, _args, options) => {
        folders.push(options.cwd);
        return spawn(process.execPath, ['-e', 'console.log("Python 3.12.1")'], options);
    };
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { VenvManager } = requireOut('core/python-env/venvManager.js');
            await new VenvManager(context).findSystemPython();
        });
        assert.deepEqual(folders, [path.join(context.globalStorageUri.fsPath, 'python-env')]);
    } finally {
        cp.spawn = spawn;
        context.cleanup?.();
    }
});

test('"Recreate" answered with a no to the deletion leaves the environment as it is', async () => {
    await withManager(() => undefined, async ({ venv, lines, fake, context, requireOut }) => {
        const { VenvManager } = requireOut('core/python-env/venvManager.js');
        const { PythonEnvCommands } = requireOut('features/python-env/commands/pythonEnvCommands.js');
        const run = VenvManager.prototype.executeCommand;
        VenvManager.prototype.executeCommand = async (command) => { lines.push(PythonEnvUtils.formatCommand(command)); return ok(); };
        try {
            writeVenv(venv, '3.12.1');
            fs.writeFileSync(path.join(path.dirname(venv), 'state.json'), JSON.stringify({ venvPath: venv, dependencies: [] }));
            const create = new PythonEnvCommands(context).getCommandRegistrations().find((entry) => entry.id === 'codeXR.pythonEnv.create');
            fake.queueAnswer('Recreate Environment');
            fake.queueAnswer(undefined);
            await create.handler();
            assert.deepEqual(lines, [], 'nothing may run: `venv --clear` empties the environment');
            assert.equal(fs.existsSync(path.join(venv, 'pyvenv.cfg')), true);
        } finally {
            VenvManager.prototype.executeCommand = run;
        }
    });
});

test('two windows that open at once set the environment up one after the other', async () => {
    let built = 0;
    let busy = 0;
    let overlapped = false;
    let root;
    const answer = async (line) => {
        if (/python3 --version|py -3 --version/.test(line)) { return ok('Python 3.12.1'); }
        const changes = / -m venv | install /.test(line);
        if (!changes) { return undefined; }
        overlapped = overlapped || busy > 0;
        busy += 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (line.includes('-m venv')) { built += 1; writeVenv(root, '3.12.1'); }
        busy -= 1;
        return undefined;
    };
    await withManager(answer, async ({ manager, createManager, venv, uiState }) => {
        root = venv;
        const messages = [];
        uiState.onDidChangeState((state) => messages.push(state.message));
        await Promise.all([manager.initializeEnvironment(), createManager().initializeEnvironment()]);
        assert.equal(overlapped, false, 'both changed the folder at the same time');
        assert.equal(built, 1, 'the second window emptied what the first had made');
        assert.ok(messages.some((message) => /Another window/.test(message)));
        assert.equal(uiState.getState().status, 'ready');
        assert.equal(fs.existsSync(path.join(path.dirname(venv), 'setup.lock')), false);
    });
});

test('a set-up lock left by a window that crashed does not stop the next one', async () => {
    const answer = (line) => (/python3 --version|py -3 --version/.test(line) ? ok('Python 3.12.1') : undefined);
    await withManager(answer, async ({ manager, venv, lines }) => {
        const lock = path.join(path.dirname(venv), 'setup.lock');
        fs.writeFileSync(lock, String(process.pid));
        const old = new Date(Date.now() - 60_000);
        fs.utimesSync(lock, old, old);
        await manager.createEnvironment();
        assert.ok(lines.some((line) => line.includes('-m venv')));
    });
});

test('deleting the environment waits for the set-up in progress', async () => {
    let installed;
    const building = new Promise((resolve) => { installed = resolve; });
    let release;
    const slow = new Promise((resolve) => { release = resolve; });
    const answer = async (line) => {
        if (/python3 --version|py -3 --version/.test(line)) { return ok('Python 3.12.1'); }
        if (/ -m venv /.test(line)) { installed(); await slow; }
        return undefined;
    };
    await withManager(answer, async ({ manager, venv, fake }) => {
        writeVenv(venv, '3.12.1');
        fake.vscode.window.showWarningMessage = async () => 'Delete Environment';
        const created = manager.createEnvironment();
        await building;
        const deleted = manager.deleteEnvironment();
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.ok(fs.existsSync(venv), 'the folder is there while it is being filled');
        release();
        await Promise.all([created, deleted]);
        assert.ok(!fs.existsSync(venv));
    });
});

test('a pip set to install for the user still installs into the environment', async () => {
    const context = fakeExtensionContext();
    const before = process.env.PIP_USER;
    process.env.PIP_USER = '1';
    try {
        await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
            const { VenvManager } = requireOut('core/python-env/venvManager.js');
            const manager = new VenvManager(context);
            const { stdout } = await manager.executeCommand({ executable: process.execPath, args: ['-p', 'process.env.PIP_USER'] });
            assert.equal(stdout, '0', 'pip refuses a user install inside an environment');
        });
    } finally {
        if (before === undefined) { delete process.env.PIP_USER; } else { process.env.PIP_USER = before; }
        context.cleanup?.();
    }
});

test('building and installing are given minutes, not the time of a version check', async () => {
    const answer = (line) => (/python3 --version|py -3 --version/.test(line) ? ok('Python 3.12.1') : undefined);
    await withManager(answer, async ({ manager }) => {
        const short = [];
        const run = manager.executeCommand;
        manager.executeCommand = (command, timeoutMs = 60_000) => {
            const line = PythonEnvUtils.formatCommand(command);
            if (/ -m venv | ensurepip | install /.test(line) && timeoutMs < 5 * 60_000) { short.push(line); }
            return run(command, timeoutMs);
        };
        await manager.createEnvironment();
        assert.deepEqual(short, []);
    });
});

test('an environment whose set-up stopped halfway can be seen and deleted', async () => {
    await withManager(() => undefined, async ({ venv, context, fake, requireOut }) => {
        writeVenv(venv, '3.12.1');
        const { PythonEnvCommands } = requireOut('features/python-env/commands/pythonEnvCommands.js');
        const registrations = new PythonEnvCommands(context).getCommandRegistrations();
        const run = (name) => registrations.find(({ id }) => id === `codeXR.pythonEnv.${name}`).handler();
        fake.queueAnswer('Delete Environment');
        await run('delete');
        assert.equal(fs.existsSync(venv), false, fake.messages.map(({ message }) => message).join('\n'));
        await run('delete');
        assert.equal(fake.messages.at(-1).message, 'No Python virtual environment exists to delete.');
    });
});

test('the details of the environment use one output channel however often they are asked for', async () => {
    await withManager(() => undefined, async ({ context, fake, requireOut }) => {
        const { PythonEnvCommands } = requireOut('features/python-env/commands/pythonEnvCommands.js');
        const status = new PythonEnvCommands(context).getCommandRegistrations().find(({ id }) => id === 'codeXR.pythonEnv.status');
        const created = [];
        const create = fake.vscode.window.createOutputChannel;
        fake.vscode.window.createOutputChannel = (name) => { created.push(name); return create(name); };
        for (let time = 0; time < 2; time += 1) {
            fake.queueAnswer('Show Details');
            await status.handler();
        }
        assert.deepEqual(created.filter((name) => /Python Environment Details/.test(name)).length, 1);
    });
});
