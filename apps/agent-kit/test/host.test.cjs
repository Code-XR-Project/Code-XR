'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { loadTs } = require('./helpers/loadTs.cjs');

const { resolveInstallRoot, storageDirOf, projectKey, projectPaths } = loadTs('host/kitPaths.ts');
const { askYesNo, JsonFileStore, HeadlessHost, openerFor } = loadTs('host/headlessHost.ts');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-kit-'));

test('resolveInstallRoot: override, then the staged runtime, then the repository', () => {
    const bundle = path.resolve('/kit/lib');
    assert.deepEqual(resolveInstallRoot(bundle, { CODEXR_INSTALL_ROOT: '/opt/codexr' }, () => false), { installRoot: path.resolve('/opt/codexr'), mode: 'production' });
    const staged = path.resolve('/kit/runtime');
    assert.deepEqual(
        resolveInstallRoot(bundle, {}, (file) => file === path.join(staged, 'templates')),
        { installRoot: staged, mode: 'production' },
    );
    const repo = path.resolve(bundle, '..', '..', 'vscode-extension');
    assert.deepEqual(
        resolveInstallRoot(bundle, {}, (file) => file === path.join(repo, 'templates')),
        { installRoot: repo, mode: 'development' },
    );
    assert.throws(() => resolveInstallRoot(bundle, {}, () => false), /runtime files not found/);
});

test('the repository checkout resolves to the extension in development mode', () => {
    const dist = path.resolve(__dirname, '..', 'dist');
    const resolved = resolveInstallRoot(dist, {});
    assert.equal(resolved.mode, 'development');
    assert.ok(fs.existsSync(path.join(resolved.installRoot, 'templates')));
});

test('storage: CODEXR_HOME, else ~/.codexr; one stable folder per project', () => {
    assert.equal(storageDirOf({ CODEXR_HOME: '/data/cx' }, '/home/a'), path.resolve('/data/cx'));
    assert.equal(storageDirOf({}, '/home/a'), path.resolve('/home/a/.codexr'));
    const key = projectKey('/work/My Project!');
    assert.match(key, /^My_Project_-[0-9a-f]{12}$/);
    assert.equal(projectKey('/work/My Project!'), key);
    assert.notEqual(projectKey('/other/My Project!'), key);
    const paths = projectPaths('/data/cx', '/work/app');
    assert.equal(path.dirname(paths.stateFile), path.join(paths.workspaceStorageDir, 'agent-context'));
    assert.equal(path.basename(paths.sceneFile), 'scene.json');
});

test('#1280 two processes that save different keys keep both', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-store-')), 'state.json');
    const [a, b] = [new JsonFileStore(file), new JsonFileStore(file)];
    await a.update('agreed', true);
    await b.update('port', 3001);
    await a.update('look', 'dark');
    await b.update('port', undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { agreed: true, look: 'dark' });
});

test('JsonFileStore persists values and survives a corrupt file', async () => {
    const dir = tmp();
    const file = path.join(dir, 'nested', 'state.json');
    const store = new JsonFileStore(file);
    assert.equal(store.get('a', 7), 7);
    await store.update('a', { b: 1 });
    await store.update('gone', 1);
    await store.update('gone', undefined);
    assert.deepEqual(new JsonFileStore(file).get('a'), { b: 1 });
    assert.equal(new JsonFileStore(file).get('gone'), undefined);
    fs.writeFileSync(file, '{not json');
    assert.equal(new JsonFileStore(file).get('a'), undefined);
});

test('AI-1: updates that overlap are all kept, and none fails', async () => {
    const file = path.join(tmp(), 'state.json');
    const store = new JsonFileStore(file);
    await Promise.all(Array.from({ length: 20 }, (_, n) => store.update(`key${n}`, n)));
    const kept = new JsonFileStore(file);
    assert.deepEqual(Array.from({ length: 20 }, (_, n) => kept.get(`key${n}`)), Array.from({ length: 20 }, (_, n) => n));
});

const hostWith = (interactive, answer) => {
    const lines = [];
    const asked = [];
    const dir = tmp();
    const host = new HeadlessHost({
        installRoot: dir, mode: 'production', storageDir: dir, workspaceStorageDir: dir, root: dir,
        log: (line) => lines.push(line), interactive,
    }, async (question) => { asked.push(question); return answer; });
    return { host, lines, asked };
};

test('confirm never says yes on its own in a pipe (the MCP server)', async () => {
    const { host, lines, asked } = hostWith(false, true);
    assert.equal(await host.notifier.confirm('Create the Python environment?', { actions: ['Create'] }), undefined);
    assert.equal(asked.length, 0);
    assert.match(lines.join('\n'), /Not confirmed/);
});

test('confirm asks at an interactive terminal and takes the answer', async () => {
    const yes = hostWith(true, true);
    assert.equal(await yes.host.notifier.confirm('Download?', { actions: ['Download', 'Cancel'] }), 'Download');
    assert.equal(yes.asked.length, 1);
    const no = hostWith(true, false);
    assert.equal(await no.host.notifier.confirm('Download?', { actions: ['Download'] }), undefined);
});

test('withConsent accepts confirmations only inside the task', async () => {
    const { host, asked } = hostWith(false, false);
    const inside = await host.withConsent(() => host.notifier.confirm('Create?', { actions: ['Create'] }));
    assert.equal(inside, 'Create');
    assert.equal(await host.notifier.confirm('Create?', { actions: ['Create'] }), undefined);
    assert.equal(asked.length, 0);
});

test('openerFor picks the system opener; on Windows the URL is one argument, with no shell', () => {
    assert.deepEqual(openerFor('darwin', 'http://a'), { command: 'open', args: ['http://a'] });
    assert.deepEqual(openerFor('linux', 'http://a'), { command: 'xdg-open', args: ['http://a'] });
    assert.deepEqual(openerFor('win32', 'http://a/?x=1&y=2'), { command: 'rundll32', args: ['url.dll,FileProtocolHandler', 'http://a/?x=1&y=2'] });
});

test('a question on the terminal is a yes only for y or yes, and a no when nobody answers', async () => {
    const answer = (typed) => {
        const input = new PassThrough();
        const asked = askYesNo('Delete it?', input, new PassThrough());
        input.end(typed);
        return asked;
    };
    assert.equal(await answer('y\n'), true);
    assert.equal(await answer(' YES \n'), true);
    assert.equal(await answer('yesterday\n'), false);
    assert.equal(await answer('\n'), false);
    assert.equal(await answer(''), false, 'the input closed');
});
