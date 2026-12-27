'use strict';

/**
 * What people install (scripts/stageInstallRepo.cjs): one plugin with its
 * version in one place, the licences of what it bundles, and never a version
 * that is not higher than the one they have. Run after `npm run build`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isHigher, stageInstallRepo } = require('../scripts/stageInstallRepo.cjs');

const DIST = path.resolve(__dirname, '..', 'dist');
const skip = fs.existsSync(path.join(DIST, 'claude-plugin', '.claude-plugin', 'plugin.json')) ? false : 'the kit is not staged (npm run build)';
const scratch = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-install-repo-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
};

test('a version is higher by its numbers, not by its letters', () => {
    assert.ok(isHigher('0.10.0', '0.9.9'));
    assert.ok(isHigher('1.0.0', '0.99.0'));
    assert.ok(!isHigher('0.1.0', '0.1.0'));
    assert.ok(!isHigher('0.9.0', '1.0.0'));
    assert.throws(() => isHigher('beta', '0.1.0'), /not a version/);
});

test('the staged repository is a marketplace with the plugin, its pages and its licences', { skip }, (t) => {
    const { out, version } = stageInstallRepo({ out: path.join(scratch(t), 'repo') });
    const marketplace = JSON.parse(fs.readFileSync(path.join(out, '.claude-plugin', 'marketplace.json'), 'utf8'));
    assert.equal(marketplace.name, 'code-xr');
    const [entry] = marketplace.plugins;
    assert.equal(entry.version, undefined, 'the version is only in plugin.json');
    const plugin = path.join(out, entry.source);
    const manifest = JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
    assert.deepEqual([manifest.name, manifest.version], [entry.name, version]);
    for (const page of ['README.md', 'PRIVACY.md', 'LICENSE']) {
        assert.ok(fs.existsSync(path.join(out, page)) && fs.existsSync(path.join(plugin, page)), page);
    }
    assert.match(fs.readFileSync(path.join(out, 'README.md'), 'utf8'), /claude plugin install code-xr@code-xr/);
    for (const [root, count] of [[out, 4], [plugin, 0]]) {
        const pictures = [...fs.readFileSync(path.join(root, 'README.md'), 'utf8').matchAll(/!\[.*?\]\((.*?)\)|<img src="(.*?)"/g)];
        assert.equal(pictures.length, count, root);
        pictures.map(([, clip, shot]) => clip ?? shot).forEach((file) => assert.ok(fs.existsSync(path.join(root, file)), file));
    }
    const notices = fs.readFileSync(path.join(plugin, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    for (const name of ['ws', 'selfsigned', 'qrcode-generator', '@huggingface/transformers', 'onnxruntime-web', 'sherpa-onnx', 'Devicon', 'Roboto', 'Robot Expressive']) {
        assert.match(notices, new RegExp(`^## ${name}`, 'm'), name);
    }
});

test('it refuses a version that is not higher than the one people have', { skip }, (t) => {
    const dir = scratch(t);
    const previous = path.join(dir, 'previous');
    const { version } = stageInstallRepo({ out: previous });
    assert.throws(() => stageInstallRepo({ out: path.join(dir, 'next'), previous }), new RegExp(`${version.replace(/\./g, '\\.')} is not higher`));
});
