/**
 * Refactor with your hands (epic #1015, HR1 #1016): the shared contract
 * (core/agent-prompts/handsRefactor.ts) and the server's placement and
 * impact preview (core/server/analysis/handsRefactor.ts). The scene's gesture
 * is test/analysis/handsRefactorRuntime.test.cjs; the IDE tests its routing
 * on top of these.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hr = require('../../out/core/agent-prompts/handsRefactor.js');
const server = require('../../out/core/server/analysis/handsRefactor.js');

const PROPOSAL = {
    op: 'move-function',
    source: { path: 'src/app/table.ts', name: 'parseRows', lineStart: 3, lineEnd: 6 },
    target: { path: 'src/io/csv.ts', after: 'loadFile', before: null },
};

function project() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-hands-'));
    const write = (file, text) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
    };
    write('src/app/table.ts', [
        "import { loadFile } from '../io/csv';",
        '',
        'export function parseRows(text: string): string[] {',
        "    const rows = text.split('\\n');",
        '    return rows.filter(Boolean);',
        '}',
        '',
        'export const table = parseRows(loadFile());',
        '',
    ].join('\n'));
    write('src/io/csv.ts', 'export function loadFile(): string {\n    return "";\n}\n');
    write('src/main.ts', "import { parseRows } from './app/table';\nconsole.log(parseRows('a'));\n");
    write('src/other.ts', 'export const parseRowsCount = 1; // not a mention: another word\n');
    write('node_modules/lib/index.js', 'parseRows();\n');
    write('src/util.py', 'def helper():\n    pass\n');
    return { root, write, rmdir: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('a proposal from the scene is checked: operation, paths, name, lines, insertion point', () => {
    assert.deepEqual(hr.toRefactorProposalInput(PROPOSAL), PROPOSAL);
    assert.equal(hr.toRefactorProposalInput(null), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, op: 'delete-function' }), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, source: { ...PROPOSAL.source, path: '' } }), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, source: { ...PROPOSAL.source, path: 'a\0b' } }), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, source: { ...PROPOSAL.source, name: '  ' } }), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, source: { ...PROPOSAL.source, lineStart: 0 } }), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, source: { ...PROPOSAL.source, lineEnd: 2 } }), null, 'end before start');
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, source: { ...PROPOSAL.source, lineStart: 1.5 } }), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, target: { path: 'x.ts', after: 42 } }), null);
    assert.equal(hr.toRefactorProposalInput({ ...PROPOSAL, target: { path: 'x.ts', before: ' ' } }), null);
    assert.deepEqual(hr.toRefactorProposalInput({ ...PROPOSAL, target: { path: 'x.ts' } }).target, { path: 'x.ts', after: null, before: null }, 'no insertion point: the agent picks');
});

test('languages: a function may move inside its family, never across', () => {
    assert.equal(server.sameLanguageFamily('a.js', 'b.ts'), true);
    assert.equal(server.sameLanguageFamily('a.c', 'b.cpp'), true);
    assert.equal(server.sameLanguageFamily('a.py', 'b.py'), true);
    assert.equal(server.sameLanguageFamily('a.py', 'b.ts'), false);
    assert.equal(server.sameLanguageFamily('a.py', 'README'), true, 'an unknown file does not block');
    assert.equal(server.languageNameOf('x.tsx'), 'TypeScript');
});

test('the prompt names the move, what Code-XR found and the limits of the request', () => {
    const text = hr.handsRefactorPrompt({
        ...PROPOSAL,
        preview: {
            lines: 4, sourceLanguage: 'TypeScript', targetLanguage: 'TypeScript', callerCount: 10, callers: ['src/main.ts', 'src/b.ts'], callersCapped: false,
            sourceLinesBefore: 9, sourceLinesAfter: 5, targetLinesBefore: 3, targetLinesAfter: 8,
            warnings: [{ kind: 'name-clash', detail: 'src/io/csv.ts already mentions parseRows.' }],
        },
    });
    assert.match(text, /move the function `parseRows` from `src\/app\/table.ts` \(lines 3-6\) to `src\/io\/csv.ts`, after `loadFile`\./);
    assert.match(text, /found 10 other files that mention `parseRows`: `src\/main.ts`, `src\/b.ts`, and 8 more/);
    assert.match(text, /Note: src\/io\/csv.ts already mentions parseRows\./);
    assert.match(text, /stop and explain/);
    assert.match(text, /do not commit/);
    const first = hr.handsRefactorPrompt({ ...PROPOSAL, target: { path: 'src/io/csv.ts', after: null, before: 'loadFile' } });
    assert.match(first, /before `loadFile`/);
    assert.match(hr.handsRefactorPrompt({ ...PROPOSAL, target: { path: 'b.ts', after: 'a', before: 'c' } }), /between `a` and `c`/);
    assert.match(hr.handsRefactorPrompt({ ...PROPOSAL, target: { path: 'b.ts', after: null, before: null } }), /where it fits best/);
    assert.equal(hr.refactorPlaceLabel({ path: 'b.ts', after: 'a', before: 'c' }), 'between a() and c()');
    assert.doesNotMatch(first, /Code-XR found/, 'no preview, no claim about callers');
    assert.equal(hr.refactorLabel(PROPOSAL), 'Move parseRows() to src/io/csv.ts');
    assert.equal(hr.handsRefactorsPrompt([]), '');
    assert.match(hr.handsRefactorsPrompt([PROPOSAL, { ...PROPOSAL, source: { ...PROPOSAL.source, name: 'other' } }]), /^2 refactors requested[\s\S]*## 1\. Move parseRows\(\)[\s\S]*## 2\. Move other\(\)/);
});

test('waiting proposals: a function goes to one place, the oldest give way, markers follow', () => {
    const collection = new hr.RefactorProposalCollection('t');
    let changes = 0;
    collection.onDidChange(() => changes++);
    const a = collection.add(PROPOSAL);
    const b = collection.add({ ...PROPOSAL, target: { path: '.\\src\\other.ts', after: null, before: null } });
    assert.equal(collection.size, 1, 'the same function dropped again replaces its first proposal');
    assert.equal(collection.list()[0].id, b.id);
    assert.equal(collection.list()[0].target.path, 'src/other.ts');
    assert.equal(collection.remove(a.id), false);
    for (let i = 0; i < hr.REFACTOR_MAX_PROPOSALS + 3; i++) {
        collection.add({ ...PROPOSAL, source: { ...PROPOSAL.source, name: `f${i}` } });
    }
    assert.equal(collection.size, hr.REFACTOR_MAX_PROPOSALS);
    assert.deepEqual(hr.refactorMarkers([PROPOSAL]), [{ source: 'src/app/table.ts', name: 'parseRows', target: 'src/io/csv.ts' }]);
    assert.equal(collection.take().length, hr.REFACTOR_MAX_PROPOSALS);
    assert.equal(collection.size, 0);
    assert.ok(changes > 3);
});

test('placing: both files inside the analysed folder and one workspace folder, not the same file, same language', () => {
    const p = project();
    try {
        const places = server.placeRefactor(p.root, [p.root], PROPOSAL);
        assert.equal(typeof places, 'object');
        assert.equal(places.source.workspacePath, 'src/app/table.ts');
        assert.equal(places.target.workspacePath, 'src/io/csv.ts');
        assert.equal(server.placeRefactor(p.root, [p.root], { ...PROPOSAL, target: { path: 'src/app/table.ts', after: null, before: null } }), 'same-file');
        assert.equal(server.placeRefactor(p.root, [p.root], { ...PROPOSAL, target: { path: 'src/missing.ts', after: null, before: null } }), 'missing-file');
        assert.equal(server.placeRefactor(p.root, [p.root], { ...PROPOSAL, target: { path: '../../etc/passwd', after: null, before: null } }), 'outside-project');
        assert.equal(server.placeRefactor(p.root, [p.root], { ...PROPOSAL, target: { path: '../no-such-folder/x.ts', after: null, before: null } }), 'outside-project', 'outside is said before missing, and never looked up');
        assert.equal(server.placeRefactor(p.root, [path.join(p.root, 'src', 'app')], PROPOSAL), 'outside-project', 'target outside every workspace folder');
        assert.equal(server.placeRefactor(p.root, [p.root], { ...PROPOSAL, target: { path: 'src/util.py', after: null, before: null } }), 'cross-language');
    } finally {
        p.rmdir();
    }
});

test('preview: lines, callers outside the source (skipping dependencies), line counts and warnings', async () => {
    const p = project();
    try {
        const checked = await server.checkSceneRefactor(true, PROPOSAL, p.root, [p.root]);
        assert.equal(checked.ok, true);
        const preview = checked.preview;
        assert.equal(preview.lines, 4);
        assert.equal(preview.sourceLanguage, 'TypeScript');
        assert.deepEqual(preview.callers, ['src/main.ts'], 'whole word only, node_modules skipped, source and target excluded');
        assert.equal(preview.callerCount, 1);
        assert.equal(preview.callersCapped, false);
        assert.equal(preview.sourceLinesBefore, 8);
        assert.equal(preview.sourceLinesAfter, 4);
        assert.equal(preview.targetLinesBefore, 3);
        assert.equal(preview.targetLinesAfter, 8);
        assert.deepEqual(preview.warnings, []);
        assert.deepEqual(checked.proposal.source.path, 'src/app/table.ts');

        p.write('src/io/csv.ts', "export function loadFile(): string { return ''; }\nexport function parseRows() { return []; }\n");
        const clash = await server.checkSceneRefactor(true, PROPOSAL, p.root, [p.root]);
        assert.equal(clash.preview.warnings[0].kind, 'name-clash');

        const capped = await server.checkSceneRefactor(true, PROPOSAL, p.root, [p.root], 1);
        assert.equal(capped.preview.callersCapped, true, 'the search stops at its file cap and says so');
    } finally {
        p.rmdir();
    }
});

test('preview refusals: a guest, a malformed request, stale lines', async () => {
    const p = project();
    try {
        assert.deepEqual(await server.checkSceneRefactor(false, PROPOSAL, p.root, [p.root]), { ok: false, reason: 'not-local' });
        assert.deepEqual(await server.checkSceneRefactor(true, { op: 'x' }, p.root, [p.root]), { ok: false, reason: 'malformed' });
        assert.deepEqual(await server.checkSceneRefactor(true, PROPOSAL, null, [p.root]), { ok: false, reason: 'malformed' });
        const moved = { ...PROPOSAL, source: { ...PROPOSAL.source, lineStart: 7, lineEnd: 8 } };
        assert.deepEqual(await server.checkSceneRefactor(true, moved, p.root, [p.root]), { ok: false, reason: 'stale' });
        assert.equal(server.functionStillAt('@decorator\n\ndef parse_rows():\n', 'parse_rows', 1), true, 'a decorated or wrapped signature still counts');
        assert.equal(server.functionStillAt('x\ny\n', 'parse_rows', 1), false);
        assert.ok(hr.refactorRefusalText('stale').length > 20);
        assert.equal(hr.isRefactorRefusal('stale'), true);
        assert.equal(hr.isRefactorRefusal('nope'), false);
    } finally {
        p.rmdir();
    }
});

test('marker payload: paths relative to each scene, the ones outside it dropped', () => {
    const root = path.resolve('/proj');
    const payload = server.refactorMarkersPayload(root, [
        { source: path.join(root, 'src', 'a.ts'), name: 'f', target: path.join(root, 'src', 'b.ts') },
        { source: path.resolve('/elsewhere/a.ts'), name: 'g', target: path.join(root, 'b.ts') },
    ]);
    assert.deepEqual(payload, { items: [{ source: 'src/a.ts', name: 'f', target: 'src/b.ts' }] });
});

test('a definition is told from a use, across languages', () => {
    const yes = [
        ['export async function parseRows(text) {', 'parseRows'],
        ['def parse_rows(self):', 'parse_rows'],
        ['    public static List<String> parseRows(String s) {', 'parseRows'],
        ['const parseRows = (text) => text;', 'parseRows'],
        ['fn parse_rows(x: &str) -> Vec<String> {', 'parse_rows'],
        ['func (r *Reader) ParseRows() []string {', 'ParseRows'],
        ['  parseRows(text) {', 'parseRows'],
        ['local function parse_rows(t)', 'parse_rows'],
    ];
    for (const [line, name] of yes) {
        assert.equal(server.definesName(line, name), true, line);
    }
    const no = [
        ['export const table = parseRows(loadFile());', 'parseRows'],
        ['    return parseRows(text);', 'parseRows'],
        ['foo(a, parseRows)', 'parseRows'],
        ['print("parse_rows")', 'parse_rows'],
    ];
    for (const [line, name] of no) {
        assert.equal(server.definesName(line, name), false, line);
    }
});
