'use strict';

/** Faults of an XR launch found by the audit of December 2026 (ANA-B9, B12, B13). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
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

test('ANA-B9: two directory launches at once each get their own page, and write nothing on the way', async () => {
    await withContext(async ({ context, requireOut }) => {
        const { XRFieldSchemaService } = requireOut('core/analysis/python/xrFieldSchemaService.js');
        XRFieldSchemaService.getInstance = () => ({ getFieldTypeMap: async () => ({}), getFieldKindMap: async () => ({}) });
        const { buildXRSceneFiles } = requireOut('core/analysis/parsers/xrSceneParser.js');
        const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('temp_xr_generation'));
        const launch = (targetName) => buildXRSceneFiles({ targetName, targetType: 'directory', targetPath: projectRoot, metadata: {} }, context, []);
        const pages = (await Promise.all([launch('one'), launch('two')])).map((files) => files.get('index.html').match(/<title>.*<\/title>/)[0]);
        assert.deepEqual(pages, ['<title>Directory Analysis: one</title>', '<title>Directory Analysis: two</title>']);
        assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('temp_xr_generation')), before);
        assert.equal(fs.existsSync(context.storageUri.fsPath) && fs.readdirSync(context.storageUri.fsPath).some((name) => name.startsWith('temp_xr')), false);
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
        const title = "File Analysis: $$cash$&-$'.ts";
        const mappings = [['area', 'loc'], ['height', 'loc'], ['color', 'loc']].map(([dimension, dataField]) => ({ dimension, dataField }));
        const { html, error } = await TemplateProcessor.generateXRVisualization('boats', mappings, title, 'data.json', context, [], { xrTargetType: 'file', fieldTypeMap: { loc: 'numeric' } });
        assert.equal(error, undefined);
        assert.ok(html.includes(`<title>${title}</title>`), html.match(/<title>.*/)?.[0]);
        assert.equal(/\$\{TITLE\}|\{\{TITLE\}\}/.test(html), false);
    });
});
