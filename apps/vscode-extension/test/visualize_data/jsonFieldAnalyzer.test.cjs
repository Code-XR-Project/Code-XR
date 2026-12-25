'use strict';

/** What the JSON visualizer finds in a file: its fields, and which can feed which dimension. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { JsonFieldAnalyzer } = require('../../out/features/visualize-data/services/jsonFieldAnalyzer.js');
const { copyJsonAsUtf8 } = require('../../out/features/visualize-data/services/jsonText.js');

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

test('a file with a byte order mark, in UTF-8 or UTF-16, is read, and copied as the page reads it', async () => {
    const text = JSON.stringify([{ name: 'Peña', size: 3 }]);
    const files = {
        'UTF-8 with a mark': Buffer.from(`\ufeff${text}`, 'utf8'),
        'UTF-16 LE': Buffer.from(`\ufeff${text}`, 'utf16le'),
        'UTF-16 BE': Buffer.from(`\ufeff${text}`, 'utf16le').swap16(),
        'plain UTF-8': Buffer.from(text, 'utf8'),
    };
    for (const [name, bytes] of Object.entries(files)) {
        const result = await analyze(bytes);
        assert.deepEqual(namesFor(result, 'any'), ['name', 'size'], `${name}: ${result.error}`);
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-json-'));
        try {
            fs.writeFileSync(path.join(folder, 'in.json'), bytes);
            copyJsonAsUtf8(path.join(folder, 'in.json'), path.join(folder, 'data.json'));
            assert.equal(fs.readFileSync(path.join(folder, 'data.json'), 'utf8'), text, name);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    }
});

test('the samples of a field stay small whatever it holds', async () => {
    const tree = { children: Array.from({ length: 20_000 }, (_, id) => ({ id, label: `node ${id}` })) };
    const result = await analyze([{ name: 'x'.repeat(100_000), tree, size: 3 }]);
    assert.ok(JSON.stringify(result).length < 2_000, `${JSON.stringify(result).length} characters are kept in the workspace state`);
    const details = result.fields.map((field) => JsonFieldAnalyzer.formatFieldForDisplay(field).detail);
    assert.ok(details.every((detail) => detail.length < 400));
    assert.equal(details[2], '1 values • Samples: 3');
});
