'use strict';

/** What the JSON visualizer finds in a file: its fields, and which can feed which dimension. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { JsonFieldAnalyzer } = require('../../out/features/visualize-data/services/jsonFieldAnalyzer.js');

async function analyze(content) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-json-'));
    try {
        const file = path.join(folder, 'data.json');
        fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
        return await JsonFieldAnalyzer.analyzeJsonFile(file);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
}

const namesFor = (result, type) => JsonFieldAnalyzer.getFieldsForDimensionType(result, type).map((field) => field.name);

test('a null value does not hide the fields after it', async () => {
    const result = await analyze([{ name: 'a', owner: null, size: 3 }, { name: 'b', owner: null, size: 4 }]);
    assert.deepEqual(result.fields.map(({ name, valueCount }) => [name, valueCount]), [['name', 2], ['owner', 0], ['size', 2]]);
});

test('a text that starts with digits is a text', async () => {
    const result = await analyze([{ address: '12 Main St', date: '2024-01-01', zip: '28933', price: '9.5', size: 3 }]);
    assert.deepEqual(namesFor(result, 'numeric'), ['zip', 'price', 'size']);
    assert.deepEqual(namesFor(result, 'text'), ['address', 'date']);
});
