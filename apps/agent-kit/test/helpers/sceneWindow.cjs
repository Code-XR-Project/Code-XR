'use strict';

/**
 * One Claude Code window of a project, as far as its scene goes: a process
 * with its own ProjectScene (the scene file is its first argument), told what
 * to do over IPC. `startWindow` runs one; run as a script, this file is it.
 */
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { loadTs } = require('./loadTs.cjs');

/** `renameMs`: how long each of its renames takes, as with an antivirus on Windows. */
async function startWindow(sceneFile, name, renameMs = 0) {
    const child = fork(__filename, [sceneFile, name, renameMs], { stdio: 'inherit' });
    const waiting = new Map();
    let next = 1;
    child.on('message', ({ id, result }) => { waiting.get(id)?.(result); waiting.delete(id); });
    await once(child, 'spawn');
    /** What a method of its ProjectScene answers. */
    const run = (method, ...args) => new Promise((resolve) => {
        const id = next++;
        waiting.set(id, resolve);
        child.send({ id, method, args });
    });
    return {
        child, pid: child.pid, run,
        /** What its /code-xr is answered by another window; null when none does. */
        ask: (typed = '', tool = 'run_command') => run('askOwner', { tool, args: { args: typed } }),
        serve: () => run('write', { url: 'http://127.0.0.1:1', serverId: 's', target: '/work/shop', analysisDir: null, depth: 'deep', files: 1, pid: child.pid, startedAt: '' }, name),
    };
}

if (require.main === module) {
    const [sceneFile, name, renameMs] = process.argv.slice(2);
    const { rename } = fs.promises;
    fs.promises.rename = async (...args) => {
        await new Promise((resolve) => { setTimeout(resolve, Number(renameMs)); });
        return rename(...args);
    };
    const { ProjectScene } = loadTs('runtime/projectScene.ts');
    let serving = false;
    const scene = new ProjectScene(sceneFile, () => serving);
    scene.setAnswer(async ({ args }) => {
        if (args.args === 'slow') {
            await new Promise((resolve) => { setTimeout(resolve, 4000); });
        }
        return `${name}: ${args.args}`;
    });
    process.on('message', async ({ id, method, args }) => {
        if (method === 'write') {
            serving = args[0] !== null;
        }
        process.send({ id, result: await scene[method](...args) ?? null });
    });
}

module.exports = { startWindow };
