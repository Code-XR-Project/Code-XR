'use strict';

/**
 * The dimension mapping of a file analysis and the one of a directory
 * analysis are the same setting: each asks the field schema for its own
 * target, and both say so when the schema is not there yet.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const STORAGE = {
    getChartTypeFile: async () => 'boats',
    getDirectoryChartType: async () => 'boats',
    getDimensionMappingFile: async () => ({ area: 'loc' }),
    getDimensionMappingDirectory: async () => ({ area: 'loc' }),
};

for (const target of ['file', 'directory']) {
    test(`${target}: the rows and the picker ask the schema for their own target`, async () => {
        const fake = createFakeVscode();
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { dimensionMappingSetting } = requireOut('features/analysis/sections/settings/dimensionMappingSettings.js');
            const asked = [];
            const schema = {
                getFields: async (...args) => { asked.push(args); return [{ id: 'loc', label: 'Lines', description: '', valueType: 'numeric' }]; },
                getFieldsForDataType: async (...args) => { asked.push(args); return []; },
            };
            const setting = dimensionMappingSetting(target, STORAGE, schema);
            const [area] = await setting.children.rows();
            assert.equal(area.label, 'Area: Lines');
            assert.equal(area.description, '→ Lines');
            assert.equal(area.contextValue, `dimension-${target}-area`);

            const [command] = setting.commands(() => {});
            assert.equal(area.command.command, command.id);
            await command.handler(...area.command.arguments);
            assert.deepEqual(asked, [[target, true], [target, 'numeric', true]]);
        });
    });

    test(`${target}: without a schema the row and the picker say that Python is not ready`, async () => {
        const fake = createFakeVscode();
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { dimensionMappingSetting } = requireOut('features/analysis/sections/settings/dimensionMappingSettings.js');
            const setting = dimensionMappingSetting(target, STORAGE, { getFields: async () => undefined, getFieldsForDataType: async () => undefined });
            const rows = await setting.children.rows();
            assert.deepEqual(rows.map(({ label, contextValue }) => [label, contextValue]), [['Python Environment Not Ready', `${target}-schema-unavailable`]]);
            await setting.commands(() => {})[0].handler('area');
            assert.deepEqual(fake.messages.map(({ kind, message }) => [kind, message]), [
                ['warning', 'Python Environment Not Ready. Code-XR could not load the XR field schema yet.'],
            ]);
        });
    });
}
