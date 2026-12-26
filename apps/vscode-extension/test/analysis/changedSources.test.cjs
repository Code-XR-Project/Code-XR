'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { changedSources } = require('../../out/core/analysis/watchers/changedSources.js');

test('a file or a folder whose name only changes its capitals is not measured twice', async (t) => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-capitals-')));
    fs.mkdirSync(path.join(root, 'views'));
    fs.writeFileSync(path.join(root, 'views', 'button.ts'), '1\n');
    // Windows and macOS find a file under any capitals.
    const onDisk = (file) => file.replace(/Views|Button/g, (name) => name.toLowerCase());
    for (const name of ['stat', 'lstat', 'readdir']) {
        const real = fs.promises[name].bind(fs.promises);
        t.mock.method(fs.promises, name, (file, ...rest) => real(onDisk(file), ...rest));
    }
    try {
        const { files, gone } = await changedSources(root, ['views/Button.ts', 'views/button.ts', 'Views', 'views/none.ts'], 20);
        assert.deepEqual(files.map((file) => file.relativePath), ['views/button.ts']);
        assert.deepEqual([...gone].sort(), ['Views', 'views/Button.ts', 'views/none.ts']);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
