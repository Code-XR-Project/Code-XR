'use strict';

/**
 * Runs the Analysis Settings commands the way the sidebar does: the real
 * registrations, the real settings file in a temporary global storage, and a
 * person who answers each question. The XR field schema comes from a stub, so
 * no Python runs.
 */

const fs = require('node:fs');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('./fakeVscode.cjs');

const FIELDS = [
    { id: 'parameters', label: 'Parameters', description: 'Parameter count', valueType: 'numeric' },
    { id: 'lineCount', label: 'Lines', description: 'Line count', valueType: 'numeric' },
    { id: 'complexity', label: 'Complexity', description: 'CCN', valueType: 'numeric' },
    { id: 'maxNestingDepth', label: 'Nesting', description: 'Deepest level', valueType: 'numeric', valueKind: 'count' },
    { id: 'heat', label: 'Heat', description: 'Recent work', valueType: 'numeric', valueKind: 'ratio' },
    { id: 'functionName', label: 'Function', description: 'Name', valueType: 'text' },
];

/**
 * `callback` gets:
 *  - run(commandId, answers, args): each answer is the label of a quick-pick
 *    row or a message button, or the text of an input box; undefined cancels.
 *  - stored(): the configuration now on disk.
 *  - fake, context, requireOut, refreshes().
 */
async function withSettingsCommands(callback) {
    let answers = [];
    let unknownRow;
    const next = () => answers.shift();
    const fake = createFakeVscode({
        overrides: {
            window: {
                showQuickPick(items, options) {
                    fake.dialogs.push({ kind: 'quickPick', items, options });
                    const label = next();
                    const picked = items.find((item) => item.label.trim() === label);
                    if (label !== undefined && !picked) {
                        unknownRow = `no row "${label}" among ${items.map((item) => item.label).join(', ')}`;
                    }
                    return Promise.resolve(picked);
                },
                showInputBox(options) {
                    fake.dialogs.push({ kind: 'inputBox', options });
                    return Promise.resolve(next());
                },
                showWarningMessage(message, ...buttons) {
                    fake.messages.push({ kind: 'warning', message, items: buttons });
                    return Promise.resolve(next());
                },
            },
        },
    });
    const context = fakeExtensionContext();
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { XRFieldSchemaService } = requireOut('core/analysis/python/xrFieldSchemaService.js');
            const { AnalysisConfigurationStorage } = requireOut('core/analysis/configuration/analysisConfigurationStorage.js');
            // Before the commands: requireOut loads a fresh copy each time.
            requireOut('core/server/serverSettingsManager.js').ServerSettingsManager.getInstance(context);
            const { getAnalysisCommandRegistrations } = requireOut('features/analysis/commands/analysisCommandRegistrations.js');
            const schema = {
                getFields: async () => FIELDS,
                getFieldsForDataType: async (_target, dataType) => FIELDS.filter((field) => [field.valueType, field.valueKind, 'any'].includes(dataType)),
                getFieldTypeMap: async () => Object.fromEntries(FIELDS.map((field) => [field.id, field.valueType])),
            };
            XRFieldSchemaService.getInstance = () => schema;
            const storage = AnalysisConfigurationStorage.initialize(context);
            await storage.loadConfiguration();

            let refreshes = 0;
            const registrations = getAnalysisCommandRegistrations(context, () => { refreshes += 1; });
            // The settings read their values from disk when they are built.
            await new Promise((resolve) => setImmediate(resolve));
            await callback({
                fake,
                context,
                requireOut,
                storage,
                refreshes: () => refreshes,
                stored: () => JSON.parse(fs.readFileSync(path.join(context.globalStorageUri.fsPath, 'codexr_analysis', 'configuration_analysis.json'), 'utf8')).configuration,
                async run(commandId, given = [], args = []) {
                    answers = [...given];
                    await registrations.find((entry) => entry.id === commandId).handler(...args);
                    if (unknownRow) {
                        throw new Error(unknownRow);
                    }
                    if (answers.length > 0) {
                        throw new Error(`${commandId} did not ask for: ${answers.join(', ')} (${JSON.stringify(fake.messages)})`);
                    }
                },
            });
        });
    } finally {
        context.cleanup?.();
    }
}

module.exports = { withSettingsCommands };
