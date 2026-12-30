'use strict';

// #13 step 8: the analysis configuration is read and written with Node fs
// instead of vscode.workspace.fs. Same folder, same file name, same JSON
// shape, so a configuration saved by an earlier version is still read.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { measure } = require('../tooling/folderDependencies.cjs');

const compiled = path.join(__dirname, '..', '..', 'out', 'core', 'analysis', 'configuration', 'analysisConfigurationStorage.js');

function freshStorage(globalStorageDir) {
    delete require.cache[compiled];
    const { AnalysisConfigurationStorage } = require(compiled);
    return AnalysisConfigurationStorage.initialize({ globalStorageUri: { fsPath: globalStorageDir } });
}

function withTempDir(callback) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-config-storage-'));
    return Promise.resolve(callback(dir)).finally(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        delete require.cache[compiled];
    });
}

test('the configuration storage never reaches vscode', () => {
    assert.ok(new Set(measure().vscodeFree).has('core/analysis/configuration/analysisConfigurationStorage.ts'));
});

test('with no file, defaults are returned and written to <globalStorage>/codexr_analysis/configuration_analysis.json', () => withTempDir(async (dir) => {
    const storage = freshStorage(dir);
    assert.equal(await storage.configurationExists(), false);
    const config = await storage.loadConfiguration();
    const file = path.join(dir, 'codexr_analysis', 'configuration_analysis.json');
    assert.equal(storage.getConfigurationFilePath(), file);
    assert.equal(await storage.configurationExists(), true);
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(written.metadata.version, '1.1.0');
    assert.deepEqual(written.configuration, JSON.parse(JSON.stringify(config)), 'the defaults, as JSON keeps them');
}));

test('a file written by an earlier version is read and merged over the defaults', () => withTempDir(async (dir) => {
    const first = freshStorage(dir);
    const defaults = await first.loadConfiguration();
    const file = first.getConfigurationFilePath();
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = Object.keys(defaults).find((name) => typeof defaults[name] === 'string');
    assert.ok(key, 'canary: the defaults have a string setting to change');
    stored.configuration[key] = `${defaults[key]}-changed`;
    fs.writeFileSync(file, JSON.stringify(stored), 'utf8');

    const second = freshStorage(dir);
    const loaded = await second.loadConfiguration();
    assert.equal(loaded[key], `${defaults[key]}-changed`);
    assert.equal(await second.debugGetConfigurationFileContent(), JSON.stringify(stored));
}));

test('the old default chart, saved as if it had been chosen, becomes the city once; Babia Boats chosen since is kept (#1567)', () => withTempDir(async (dir) => {
    const first = freshStorage(dir);
    await first.loadConfiguration();
    const file = first.getConfigurationFilePath();
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const metadata of [{ version: '1.0.0' }, undefined]) {
        fs.writeFileSync(file, JSON.stringify({ metadata, configuration: { ...stored.configuration, chartTypeFile: 'boats', chartTypeDirectory: 'bars' } }), 'utf8');
        const storage = freshStorage(dir);
        assert.deepEqual([await storage.getChartTypeFile(), await storage.getDirectoryChartType()], ['city', 'bars'], 'a chart of their choice is not touched');
    }
    const storage = freshStorage(dir);
    await storage.chooseChart('file', 'boats');
    assert.equal(await freshStorage(dir).getChartTypeFile(), 'boats');
}));

/** A storage of another window: the same folder, a copy of the module of its own. */
test('two windows do not undo each other\'s settings', () => withTempDir(async (dir) => {
    const one = freshStorage(dir);
    const two = freshStorage(dir);
    await one.loadConfiguration();
    await two.loadConfiguration();
    await one.setViewTheme('Light');
    await two.setAnalysisFileMode('LivePanel');
    assert.equal(await one.getAnalysisFileMode(), 'LivePanel', 'the other window sees the change');
    const third = await freshStorage(dir).loadConfiguration();
    assert.deepEqual([third.viewTheme, third.analysisFileMode], ['Light', 'LivePanel']);
}));

test('settings changed at the same time are all kept', () => withTempDir(async (dir) => {
    const storage = freshStorage(dir);
    await Promise.all([storage.setViewTheme('Light'), storage.setAnalysisFileMode('LivePanel'), storage.setAnalysisDirectoryMode('LivePanel')]);
    const saved = await freshStorage(dir).loadConfiguration();
    assert.deepEqual([saved.viewTheme, saved.analysisFileMode, saved.analysisDirectoryMode], ['Light', 'LivePanel', 'LivePanel']);
}));

test('a file that cannot be read now is not replaced by the defaults', () => withTempDir(async (dir) => {
    const storage = freshStorage(dir);
    await storage.setViewTheme('Light');
    const file = storage.getConfigurationFilePath();
    const half = fs.readFileSync(file, 'utf8').slice(0, 40);
    fs.writeFileSync(file, half);
    assert.equal(await storage.getViewTheme(), 'Light', 'this window keeps what it had read');
    await freshStorage(dir).loadConfiguration();
    assert.equal(fs.readFileSync(file, 'utf8'), half);
}));
