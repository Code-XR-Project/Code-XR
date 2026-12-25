/** Reloading or closing the window in the middle of an analysis ends its Python process; it used to go on alone to the end. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOST = `
const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require(${JSON.stringify(path.join(__dirname, '..', 'helpers', 'fakeVscode.cjs'))});
withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
    const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
    const executor = new ExecutePython(fakeExtensionContext());
    executor.resolvePythonExecutable = () => process.execPath;
    executor.resolveScriptPath = (name) => require('node:path').join(__dirname, name);
    await executor.executePythonScript('quick.js', []);
    void executor.executePythonScript('long.js', []);
    await new Promise((done) => setTimeout(done, 1500));
    process.exit(0);
});
`;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('the analysis in progress ends with its host', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-host-ends-'));
    const pidFile = path.join(root, 'pid');
    let pid = 0;
    try {
        fs.writeFileSync(path.join(root, 'host.cjs'), HOST);
        fs.writeFileSync(path.join(root, 'quick.js'), '');
        fs.writeFileSync(path.join(root, 'long.js'), `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
        const host = spawn(process.execPath, [path.join(root, 'host.cjs')], { stdio: 'ignore' });
        assert.equal(await new Promise((done) => host.once('close', done)), 0);
        pid = Number(fs.readFileSync(pidFile, 'utf8'));
        for (let waited = 0; alive(pid) && waited < 3000; waited += 50) { await new Promise((done) => setTimeout(done, 50)); }
        assert.equal(alive(pid), false);
    } finally {
        if (pid && alive(pid)) { process.kill(pid, 'SIGKILL'); }
        fs.rmSync(root, { recursive: true, force: true });
    }
});
