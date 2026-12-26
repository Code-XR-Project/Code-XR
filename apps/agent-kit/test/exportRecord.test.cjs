'use strict';

/** `codexr export` makes a scene only to save it: the one that the project has open is still the one `codexr status`, `open` and `stop` find. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createRuntime } = require('./helpers/runtimeHarness.cjs');

test('an export leaves the record and the live state of the open scene alone', async (t) => {
    const kit = await createRuntime({ unlisted: true });
    t.after(kit.close);
    const { sceneFile, stateFile } = kit.paths;
    const page = http.createServer((_request, response) => response.end()).listen(0, '127.0.0.1');
    t.after(() => page.close());
    await once(page, 'listening');
    // The parent process stands for the one that serves the scene.
    const open = { [sceneFile]: { url: `http://127.0.0.1:${page.address().port}`, pid: process.ppid, target: kit.root }, [stateFile]: { analysisDir: '/open/scene', revision: 7 } };
    for (const [file, content] of Object.entries(open)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(content));
    }
    const untouched = () => Object.entries(open).forEach(([file, content]) => assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), content));
    assert.equal((await kit.analyze()).files, 2);
    untouched();
    await kit.runtime.dispose();
    untouched();
});
