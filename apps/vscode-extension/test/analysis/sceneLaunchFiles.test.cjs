'use strict';

/**
 * What an XR launch and a DOM launch leave in their folder: every file, with
 * the text it must hold, and what happens when one of the sources is missing.
 * The backend is a stand-in; everything after it is the real code, up to the
 * folder the server serves. Written before ANA-4 and ANA-5.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const TEMPLATES = path.join(projectRoot, 'templates');

/** Runtime file -> its folder under templates/components/codexr (parts), or its path under templates (one file). */
const PARTS = {
    'agentFlowRuntime.js': 'agent-flow', 'analysisModeRuntime.js': 'analysis-mode', 'analysisTableRuntime.js': 'analysis-table',
    'codexrCollaborationRuntime.js': 'collaboration', 'codexrLogoRuntime.js': 'logo', 'codexrTextFontRuntime.js': 'text-font',
    'codexrVoiceRuntime.js': 'voice', 'dependencyGraphRuntime.js': 'dependency-graph', 'drillDownRuntime.js': 'drill-down',
    'forecastRuntime.js': 'forecast', 'futuresRuntime.js': 'futures', 'guideScreenRuntime.js': 'guide-screen',
    'historicalComparisonRuntime.js': 'historical-comparison', 'projectEvolutionRuntime.js': 'project-evolution',
    'virtualScreenRuntime.js': 'virtual-screen', 'xrChartDebugRuntime.js': 'xr-chart-debug', 'xrChartMappingUiRuntime.js': 'xr-chart-mapping-ui',
};
const ONE_FILE = {
    'codexrAgentCallRuntime.js': 'components/codexr/agent-call', 'codexrAgentChatRuntime.js': 'components/codexr/agent-chat',
    'codexrPeoplePanelRuntime.js': 'components/codexr/people-panel', 'codexrAvatarRuntime.js': 'components/codexr/avatar',
    'codexrDebugRuntime.js': 'components/codexr/debug', 'codexrCommonRuntime.js': 'components/common',
    'codexrGitRefPickerRuntime.js': 'components/common', 'codexrImmersiveRigRuntime.js': 'components/codexr/immersive-rig',
    'codexrMultiScreenManagerRuntime.js': 'components/codexr/virtual-screen', 'codexrPointerPolicyRuntime.js': 'components/codexr/pointer-policy',
    'codexrRoomRuntime.js': 'components/codexr/xr-room', 'dependencyVisualBudgetRuntime.js': 'components/codexr/dependency-visual-budget',
    'renderBudgetRuntime.js': 'components/codexr/render-budget', 'guide.html': 'guide',
};
const TEXTURES = 'assets/codexr/xr-room/textures';

const read = (...segments) => fs.readFileSync(path.join(...segments), 'utf8');
const liveReload = (script) => `${read(TEMPLATES, 'components/live/liveChannel.js')}\n\n${read(TEMPLATES, 'xr/live', script)}`;

function sourceOf(name) {
    return name in PARTS ? readAssembledRuntime(PARTS[name], name) : read(TEMPLATES, ONE_FILE[name], name);
}

function expectedXrFiles(payload) {
    const files = Object.fromEntries([...Object.keys(PARTS), ...Object.keys(ONE_FILE)].map((name) => [name, sourceOf(name)]));
    for (const texture of fs.readdirSync(path.join(TEMPLATES, 'components/codexr/xr-room/textures'))) {
        files[`${TEXTURES}/${texture}`] = read(TEMPLATES, 'components/codexr/xr-room/textures', texture);
    }
    return { ...files, 'data.json': JSON.stringify(payload, null, 2), 'main.js': liveReload('liveReloadXR.js') };
}

function filesUnder(folder) {
    return Object.fromEntries(fs.readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
        .map((file) => [path.relative(folder, file).replace(/\\/g, '/'), fs.readFileSync(file, 'utf8')]));
}

/** Not deepEqual on the texts: a difference would print whole runtimes. */
function assertSameFiles(actual, expected) {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
    assert.deepEqual(Object.keys(expected).filter((name) => actual[name] !== expected[name]), []);
}

const FILE_ROWS = [{ functionName: 'f', totalLines: 3 }];
const DIRECTORY_ROWS = [{ fileName: 'a.py', relativePath: 'a.py', totalLines: 3 }];

/** Launches up to the served folder; `extensionPath` may be a copy with something missing. */
async function launch(analysisMode, targetType, { payload, extensionPath = projectRoot } = {}) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext({ extensionPath });
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-scene-target-'));
    fs.writeFileSync(path.join(target, 'a.py'), 'x = 1\n');
    try {
        return await withFakeVscode(fake, async ({ requireOut }) => {
            requireOut('core/charts/settings/settingsAccessors.js').initializeSettingsAccessors(context);
            const { XRFieldSchemaService } = requireOut('core/analysis/python/xrFieldSchemaService.js');
            XRFieldSchemaService.getInstance = () => ({ getFieldTypeMap: async () => ({ totalLines: 'numeric' }), getFieldKindMap: async () => ({}) });
            const { ExecutePython } = requireOut('core/analysis/python/executePython.js');
            let runs = 0;
            ExecutePython.prototype.executeAnalysis = async () => { runs += 1; return payload; };
            requireOut('core/analysis/parsers/visualizeDOMParser.js');
            requireOut('core/analysis/parsers/xrSceneParser.js');
            const { AnalysisBootstrap } = requireOut('core/analysis/processors/analysisBootstrap.js');
            const { SaveFiles } = requireOut('core/analysis/utils/saveFiles.js');
            const isFile = targetType === 'file';
            const session = {
                id: 's', analysisMode, targetType, targetName: isFile ? 'a.py' : 'proj',
                targetPath: isFile ? path.join(target, 'a.py') : target,
                outputDirectory: 'one', outputPath: path.join(context.storageUri.fsPath, 'fileAnalysis', 'one'),
                filesToHash: [], requiredFiles: new Map(), metadata: {},
            };
            let error;
            let files = {};
            try {
                const { loadedFiles } = await new AnalysisBootstrap(context).bootstrap(session);
                files = filesUnder(await new SaveFiles().saveFilesToStorage(loadedFiles, 'fileAnalysis', 'one', context));
                delete files['favicon.ico'];
            } catch (thrown) {
                error = thrown.message;
            }
            const temporary = fs.existsSync(context.storageUri.fsPath)
                ? fs.readdirSync(context.storageUri.fsPath).filter((name) => name.startsWith('temp_')) : [];
            assert.deepEqual(temporary, []);
            return { files, error, session, runs, messages: fake.messages.map(({ kind, message }) => [kind, message]) };
        });
    } finally {
        fs.rmSync(target, { recursive: true, force: true });
        context.cleanup();
    }
}

for (const [targetType, payload, title] of [['file', FILE_ROWS, 'XR Analysis: a.py'], ['directory', DIRECTORY_ROWS, 'Directory Analysis: proj']]) {
    test(`XR of a ${targetType}: the served folder holds the page, the data and every runtime as it is in templates/`, async () => {
        const { files, error, session, runs } = await launch('XR', targetType, { payload });
        assert.equal(error, undefined);
        const { 'index.html': page, ...others } = files;
        assertSameFiles(others, expectedXrFiles(payload));
        assert.ok(page.includes(`<title>${title}</title>`), page.match(/<title>.*/)?.[0]);
        // The page loads nothing that is not there.
        for (const [, script] of page.matchAll(/<script[^>]*\ssrc="\.\/([^"?]+)/g)) {
            assert.ok(script in files, script);
        }
        assert.equal(runs, 1, 'one run of the backend');
        assert.equal(session.metadata.mainHtmlFileName, 'index.html');
        assert.deepEqual(session.filesToHash.map(({ filePath }) => path.basename(filePath)), targetType === 'file' ? [] : ['a.py']);
    });
}

test('DOM: the served folder holds the page and the runtimes the DOM scene uses', async () => {
    const { files, error } = await launch('VisualizeDOM', 'file', { payload: { htmlContent: '<html><body><p>hello there</p></body></html>' } });
    assert.equal(error, undefined);
    const { 'index.html': page, ...others } = files;
    assert.match(page, /hello there/);
    const names = ['codexrTextFontRuntime.js', 'codexrAvatarRuntime.js', 'codexrCollaborationRuntime.js', 'virtualScreenRuntime.js',
        'codexrMultiScreenManagerRuntime.js', 'codexrPointerPolicyRuntime.js', 'codexrImmersiveRigRuntime.js'];
    assertSameFiles(others, {
        ...Object.fromEntries(names.map((name) => [name, sourceOf(name)])),
        'codexrDomSceneCollaborationRuntime.js': read(TEMPLATES, 'components/codexr/dom-scene/codexrDomSceneCollaborationRuntime.js'),
        'main.js': liveReload('liveReloadDOM.js'),
    });
});

test('XR of a file with no data stops with a message; a directory with no data opens an empty scene', async () => {
    const message = 'Python analysis returned no data. Cannot generate XR visualization.';
    const file = await launch('XR', 'file', { payload: [] });
    assert.deepEqual([file.error, file.messages.at(-1)], [message, ['error', `XR Analysis Configuration Error: ${message}`]]);
    const directory = await launch('XR', 'directory', { payload: [] });
    assert.deepEqual([directory.error, directory.files['data.json'], directory.messages], [undefined, '[]', []]);
});

test('XR of a file says whether its configuration is ready; a directory says nothing', async () => {
    const [[kind, message]] = (await launch('XR', 'file', { payload: FILE_ROWS })).messages;
    assert.match(`${kind}: ${message}`, /^(info: XR config ready|warning: XR config needs attention): \w+ chart with \d+\/\d+ dimensions mapped \(\d+ required\)$/);
    assert.deepEqual((await launch('XR', 'directory', { payload: DIRECTORY_ROWS })).messages, []);
});

test('a missing source stops both XR launches, except the live reload script of a file', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-scene-extension-'));
    try {
        fs.cpSync(TEMPLATES, path.join(root, 'templates'), { recursive: true });
        const without = async (relative, targetType) => {
            const file = path.join(root, 'templates', ...relative.split('/'));
            fs.renameSync(file, `${file}.away`);
            try {
                const { error, files } = await launch('XR', targetType, {
                    payload: targetType === 'file' ? FILE_ROWS : DIRECTORY_ROWS, extensionPath: root,
                });
                return error ? error.replaceAll(root, 'ROOT').replaceAll('\\', '/') : Object.keys(files).includes('main.js');
            } finally {
                fs.renameSync(`${file}.away`, file);
            }
        };
        assert.equal(await without('xr/live/liveReloadXR.js', 'file'), false);
        assert.equal(await without('xr/live/liveReloadXR.js', 'directory'), 'XR live reload script not found under: ROOT/templates/xr/live/liveReloadXR.js');
        for (const targetType of ['file', 'directory']) {
            assert.equal(await without('components/common/codexrGitRefPickerRuntime.js', targetType),
                'Code-XR Git ref picker runtime not found at ROOT/templates/components/common/codexrGitRefPickerRuntime.js');
            assert.equal(await without('components/codexr/xr-room/textures', targetType),
                'Code-XR room texture directory not found at ROOT/templates/components/codexr/xr-room/textures');
            assert.equal(await without('components/codexr/logo/codexrLogoRuntime/manifest.json', targetType),
                'Runtime parts manifest not found at ROOT/templates/components/codexr/logo/codexrLogoRuntime/manifest.json');
        }
        assert.equal(await without('xr/file/xr-visualization.html', 'file'), 'Template generation failed: Failed to load XR template');
        assert.equal(await without('xr/file/xr-visualization.html', 'directory'), 'HTML generation failed: Failed to load XR template');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
