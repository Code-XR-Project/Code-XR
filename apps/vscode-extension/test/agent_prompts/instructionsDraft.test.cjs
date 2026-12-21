const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildProjectBrief, projectBriefText, instructionsDraftPrompt, manifestCommands, packageManagerOf } = require('../../out/core/agent-prompts/instructionsDraft.js');
const { readProjectBriefSources } = require('../../out/core/agent-context/projectBriefSources.js');

// #945 (M4): the Code-XR brief and the first message of "Draft AGENTS.md / CLAUDE.md with the agent", shared by the IDE and the extension.

const FIXTURE = path.join(__dirname, '..', 'ai_agents', 'fixtures', 'agent-context');

test('the brief names languages, hotspots, the most depended-on modules, test folders and commands (#945)', () => {
    const brief = buildProjectBrief({
        projectName: 'shop',
        records: [
            { relativePath: 'src/a.ts', language: 'TypeScript', maxComplexity: 30, codeLines: 400 },
            { relativePath: 'src/b.ts', language: 'TypeScript', maxComplexity: 4 },
            { relativePath: 'src/tests/a.test.ts', language: 'TypeScript', maxComplexity: 1 },
            { relativePath: 'py/x.py', language: 'Python', maxComplexity: 0 },
            { relativePath: 'py/tests/test_x.py', language: 'Python', maxComplexity: 2 },
        ],
        graph: {
            nodes: [{ id: 'a', relativePath: 'src/a.ts' }, { id: 'b', relativePath: 'src/b.ts', metrics: { fanIn: 7 } }, { id: 'ext', label: 'react', external: true }],
            edges: [{ source: 'b', target: 'a' }, { source: 'x', target: 'a' }, { source: 'a', target: 'ext' }, { source: 'a', target: 'a' }],
        },
        manifests: [
            { path: 'package.json', text: JSON.stringify({ scripts: { lint: 'eslint .', test: 'node --test', build: 'vite build', 'test:e2e': 'playwright test', postinstall: 'x' } }) },
            { path: 'apps/web/package.json', text: JSON.stringify({ scripts: { dev: 'vite' } }) },
            { path: 'Cargo.toml', text: '[package]' },
            { path: 'pyproject.toml', text: '[tool.pytest.ini_options]' },
            { path: 'Makefile', text: 'build:\n\tcc\ntest: build\n\t./t\nFOO := 1\nclean:\n' },
            { path: 'package.json', text: '{ not json' },
        ],
        rootEntries: ['package.json', 'pnpm-lock.yaml', 'e2e', 'src'],
    });
    assert.equal(brief.analysed, true);
    assert.equal(brief.fileCount, 5);
    assert.deepEqual(brief.languages, [{ language: 'TypeScript', files: 3 }, { language: 'Python', files: 2 }]);
    assert.deepEqual(brief.hotspots.map((entry) => [entry.path, entry.maxComplexity, entry.codeLines]), [['src/a.ts', 30, 400], ['src/b.ts', 4, null], ['py/tests/test_x.py', 2, null], ['src/tests/a.test.ts', 1, null]]);
    assert.deepEqual(brief.central, [{ path: 'src/b.ts', dependents: 7 }, { path: 'src/a.ts', dependents: 2 }]);
    assert.deepEqual(brief.testFolders, [{ path: 'py/tests', files: 1 }, { path: 'src/tests', files: 1 }, { path: 'e2e', files: null }]);
    assert.deepEqual(brief.commands.map((entry) => entry.command), [
        'pnpm run build  # vite build', 'pnpm run test  # node --test', 'pnpm run lint  # eslint .', 'pnpm run test:e2e  # playwright test',
        'cd apps/web && pnpm run dev  # vite',
        'cargo build', 'cargo test', 'pytest', 'make build', 'make test',
    ]);
    const text = projectBriefText(brief);
    assert.match(text, /^## Code-XR brief: shop/u);
    assert.match(text, /Languages \(files\):\nTypeScript 3, Python 2/u);
    assert.match(text, /- src\/a\.ts: max complexity 30, 400 lines of code/u);
    assert.match(text, /- src\/b\.ts: used by 7/u);
    assert.match(text, /- e2e\/\n/u);
    assert.match(text, /- cargo test \(Cargo\.toml\)/u);
});

test('without an analysis the brief says so and still lists manifests and test folders (#945)', () => {
    const brief = buildProjectBrief({ projectName: 'p', records: null, graph: null, manifests: [{ path: 'package.json', text: '{"scripts":{"test":"jest"}}' }], rootEntries: ['tests'] });
    const text = projectBriefText(brief);
    assert.equal(brief.analysed, false);
    assert.match(text, /No Code-XR analysis is open/u);
    assert.doesNotMatch(text, /Complexity hotspots/u);
    assert.match(text, /- tests\//u);
    assert.match(text, /- npm test {2}# jest \(package\.json\)/u);
    assert.equal(packageManagerOf(['yarn.lock']), 'yarn');
    assert.equal(packageManagerOf(['bun.lock']), 'bun');
    assert.deepEqual(manifestCommands({ path: 'go.mod', text: 'module x' }).map((entry) => entry.command), ['go build ./...', 'go test ./...']);
    assert.deepEqual(manifestCommands({ path: 'pyproject.toml', text: '[project]' }), []);
});

test('the prompt asks to write or improve the file with the agent\'s own tools, and carries the brief (#945)', () => {
    const write = instructionsDraftPrompt({ file: 'AGENTS.md', exists: false, brief: '## Code-XR brief: p\n\nedited by the person' });
    assert.match(write, /^Write AGENTS\.md at the root of this project/u);
    assert.match(write, /never invent commands/u);
    assert.match(write, /Write the file with your edit tools, so it shows up in the review of changes/u);
    assert.match(write, /edited by the person\n$/u);
    const improve = instructionsDraftPrompt({ file: 'AGENTS.md', exists: true, brief: 'b' });
    assert.match(improve, /^Improve AGENTS\.md .*Read it first/u);
    const claude = instructionsDraftPrompt({ file: 'CLAUDE.md', exists: false, agentsExists: true, brief: 'b' });
    assert.match(claude, /^Write CLAUDE\.md .*Claude Code reads it/u);
    assert.match(claude, /start CLAUDE\.md with a line `@AGENTS\.md`/u);
    assert.doesNotMatch(instructionsDraftPrompt({ file: 'CLAUDE.md', exists: false, agentsExists: false, brief: 'b' }), /@AGENTS\.md/u);
});

test('the sources reader makes analysis paths relative to the project root and reads workspace manifests (#945)', async () => {
    const fromFixture = await readProjectBriefSources('/work/shop', FIXTURE);
    assert.equal(fromFixture.projectName, 'shop');
    assert.ok(fromFixture.records.some((record) => record.relativePath === 'src/core/cart.ts'), JSON.stringify(fromFixture.records.map((record) => record.relativePath)));
    assert.ok(fromFixture.graph.nodes.some((node) => node.relativePath === 'src/core/model.ts'));
    const brief = buildProjectBrief(fromFixture);
    assert.deepEqual(brief.hotspots[0], { path: 'src/core/cart.ts', maxComplexity: 27, codeLines: 610 });
    assert.equal(brief.central[0].path, 'src/core/model.ts');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-brief-'));
    try {
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'packages/core', '../evil'], scripts: { test: 'x' } }));
        fs.mkdirSync(path.join(root, 'apps', 'ide'), { recursive: true });
        fs.mkdirSync(path.join(root, 'packages', 'core'), { recursive: true });
        fs.writeFileSync(path.join(root, 'apps', 'ide', 'package.json'), '{"scripts":{"build":"b"}}');
        fs.writeFileSync(path.join(root, 'packages', 'core', 'package.json'), '{}');
        fs.writeFileSync(path.join(root, 'go.mod'), 'module m');
        const sources = await readProjectBriefSources(root, null);
        assert.equal(sources.records, null);
        assert.deepEqual(sources.manifests.map((manifest) => manifest.path), ['package.json', 'go.mod', 'apps/ide/package.json', 'packages/core/package.json']);
        assert.ok(sources.rootEntries.includes('apps'));
        const missing = await readProjectBriefSources(root, path.join(root, 'no-analysis'));
        assert.equal(missing.records, null);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
