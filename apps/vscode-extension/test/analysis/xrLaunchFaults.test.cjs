'use strict';

/** Faults of an XR launch found by the audit of December 2026 (ANA-B9, B12, B13). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');

async function withContext(body) {
    const fake = createFakeVscode();
    const context = fakeExtensionContext({ extensionPath: projectRoot });
    try {
        await withFakeVscode(fake, ({ requireOut }) => {
            requireOut('core/charts/settings/settingsAccessors.js').initializeSettingsAccessors(context);
            return body({ fake, context, requireOut });
        });
    } finally {
        context.cleanup();
    }
}

test('ANA-B9: two directory launches at once do not share their temporary folder', async () => {
    await withContext(async ({ context, requireOut }) => {
        const { XRFieldSchemaService } = requireOut('core/analysis/python/xrFieldSchemaService.js');
        XRFieldSchemaService.getInstance = () => ({ getFieldTypeMap: async () => ({}), getFieldKindMap: async () => ({}) });
        const { TemplateProcessor } = requireOut('core/charts/processing/templateProcessor.js');
        const folders = [];
        let release;
        const bothWaiting = new Promise((resolve) => { release = resolve; });
        TemplateProcessor.generateXRVisualization = async (_chart, _mappings, title, _source, _context, outputPath) => {
            folders.push(path.dirname(outputPath));
            if (folders.length === 2) { release(); }
            await bothWaiting;
            fs.writeFileSync(outputPath, title);
            return { success: true };
        };
        const { DirectoryXRParser } = requireOut('core/analysis/parsers/directoryXRParser.js');
        const launch = (targetName) => new DirectoryXRParser().parseDirectoryForXR(
            { targetName, targetPath: projectRoot, metadata: {} }, context, { payload: [], trackedFiles: [] },
        );
        const [one, two] = await Promise.all([launch('one'), launch('two')]);
        assert.equal(one.error ?? two.error, undefined);
        assert.equal(one.generatedFiles.get('index.html'), 'Directory Analysis: one');
        assert.equal(two.generatedFiles.get('index.html'), 'Directory Analysis: two');
        assert.deepEqual(folders.map((folder) => fs.existsSync(folder)), [false, false]);

        // Nothing stays behind when the scene cannot be generated either.
        TemplateProcessor.generateXRVisualization = async (...args) => {
            folders.push(path.dirname(args[5]));
            return { success: false, error: 'no chart' };
        };
        assert.equal((await launch('three')).error, 'HTML generation failed: no chart');
        assert.equal(fs.existsSync(folders[2]), false);
    });
});

test('ANA-B12: a wrong XR configuration is reported once', async () => {
    await withContext(async ({ fake, context, requireOut }) => {
        const { AnalysisConfigurationStorage } = requireOut('core/analysis/configuration/analysisConfigurationStorage.js');
        AnalysisConfigurationStorage.getInstance = () => ({
            getChartTypeFile: async () => 'nope', getDimensionMappingFile: async () => ({ area: 'x' }),
        });
        const statuses = [];
        const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
        UnifiedSessionRegistry.getInstance = () => ({ updateSessionStatus: (...args) => statuses.push(args) });
        const { LauncherXRAnalysis } = requireOut('core/analysis/launchers/launcherXRAnalysis.js');
        const session = { id: 's', targetName: 'a.ts', targetPath: '/tmp/a.ts', hash256: 'f'.repeat(64), filesToHash: [], metadata: {} };
        await LauncherXRAnalysis.launchFileXRAnalysis(session, context).catch(() => undefined);
        const message = "File XR Analysis Error: Unknown chart type 'nope'. Please select a valid chart type.";
        assert.deepEqual(fake.messages.map(({ kind, message: text }) => [kind, text]), [['error', `Failed to start analysis: ${message}`]]);
        assert.deepEqual([statuses.at(-1)[1], statuses.at(-1)[3]], ['error', message]);
    });
});

test('ANA-B13: a name with $& or $$ reaches the page as it is', async () => {
    await withContext(async ({ context, requireOut }) => {
        const { TemplateProcessor } = requireOut('core/charts/processing/templateProcessor.js');
        const outputPath = path.join(context.globalStorageUri.fsPath, 'index.html');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        const title = "File Analysis: $$cash$&-$'.ts";
        const mappings = [['area', 'loc'], ['height', 'loc'], ['color', 'loc']].map(([dimension, dataField]) => ({ dimension, dataField }));
        const result = await TemplateProcessor.generateXRVisualization('boats', mappings, title, 'data.json', context, outputPath, [], { xrTargetType: 'file', fieldTypeMap: { loc: 'numeric' } });
        assert.deepEqual(result, { success: true });
        const html = fs.readFileSync(outputPath, 'utf8');
        assert.ok(html.includes(`<title>${title}</title>`), html.match(/<title>.*/)?.[0]);
        assert.equal(/\$\{TITLE\}|\{\{TITLE\}\}/.test(html), false);
    });
});
