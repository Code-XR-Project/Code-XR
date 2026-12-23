const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { reviewGuidelineTargets, parseNameList, coversDescription } = require('../../out/features/ai-agents/services/reviewGuidelineTargets.js');

const root = path.resolve('/work/app');
const at = (...parts) => path.join(root, ...parts);

// #590 (D6): the extension's command resolves the working tree changes with the shared core.
test('each workspace folder gets the nearest REVIEW.md of its changed files (#590)', () => {
    const targets = reviewGuidelineTargets([{
        name: 'app',
        root,
        changedFiles: [at('src', 'api', 'a.ts'), at('src', 'b.ts'), path.resolve('/elsewhere/c.ts')],
        reviewFiles: [at('REVIEW.md'), at('src', 'api', 'REVIEW.md')],
    }]);
    assert.deepEqual(targets.map((target) => [target.folder.name, target.guideline.path, target.guideline.covers]), [
        ['app', 'src/api/REVIEW.md', ['src/api/a.ts']],
        ['app', 'REVIEW.md', ['src/b.ts']],
    ]);
    assert.deepEqual(reviewGuidelineTargets([{ name: 'app', root, changedFiles: [at('x.ts')], reviewFiles: [] }]), []);
});

test('git name lists and the QuickPick description (#590)', () => {
    assert.deepEqual(parseNameList('a.ts\r\nsrc/b.ts\n\n'), ['a.ts', 'src/b.ts']);
    assert.equal(coversDescription({ path: 'REVIEW.md', folder: '', covers: ['a'] }), 'applies to 1 changed file');
    assert.equal(coversDescription({ path: 'REVIEW.md', folder: '', covers: ['a', 'b'] }), 'applies to 2 changed files');
});

test('the command is contributed and registered once (#590)', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
    const contributed = manifest.contributes.commands.filter((command) => command.command === 'codeXR.agents.openReviewGuidelines');
    assert.deepEqual(contributed.map((command) => command.title), ['Code-XR: Open Review Guidelines for Changed Files']);
    const register = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'app', 'commands', 'registerAllCommands.ts'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(register, /\.\.\.getReviewGuidelinesCommandRegistrations\(\),/);
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'ai-agents', 'commands', 'reviewGuidelinesCommand.ts'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(source, /vscode\.extensions\.getExtension<GitExtensionExports>\('vscode\.git'\)/);
    assert.match(source, /vscode\.workspace\.findFiles\(`\*\*\/\$\{REVIEW_FILE_NAME\}`/);
});

test('AI-4: without the Git extension, a changed file and a new file with ñ in their names find their REVIEW.md', async (t) => {
    const { execFileSync } = require('node:child_process');
    const os = require('node:os');
    const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-review-')));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    for (const name of ['año', 'señal']) {
        fs.mkdirSync(path.join(folder, name));
        fs.writeFileSync(path.join(folder, name, 'REVIEW.md'), 'rules\n');
    }
    fs.writeFileSync(path.join(folder, 'año', 'ñ.ts'), '1\n');
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'first');
    fs.writeFileSync(path.join(folder, 'año', 'ñ.ts'), '2\n');
    fs.writeFileSync(path.join(folder, 'señal', 'nueva.ts'), '1\n');

    const workspaceFolder = { uri: { fsPath: folder, toString: () => 'folder' }, name: 'app', index: 0 };
    const offered = [];
    const fake = createFakeVscode({ overrides: {
        extensions: { getExtension: () => undefined },
        workspace: {
            workspaceFolders: [workspaceFolder],
            getWorkspaceFolder: () => workspaceFolder,
            findFiles: async () => ['año', 'señal'].map((name) => ({ fsPath: path.join(folder, name, 'REVIEW.md') })),
        },
        window: { showQuickPick: async (items) => { offered.push(...items.map((item) => [item.label, item.detail])); return undefined; } },
    } });
    await withFakeVscode(fake, ({ requireOut }) => requireOut('features/ai-agents/commands/reviewGuidelinesCommand.js').openReviewGuidelines());
    assert.deepEqual(offered, [['año/REVIEW.md', 'año/ñ.ts'], ['señal/REVIEW.md', 'señal/nueva.ts']]);
});
