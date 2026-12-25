'use strict';

/**
 * The backend writes 0 for the maintainability of a file without functions
 * (constants, types). It is "no data", never the worst score of the scale.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const out = (...parts) => require(path.join(__dirname, '..', '..', 'out', 'core', ...parts));

const TYPES = {
    fileName: 'types.ts', relativePath: 'types.ts', language: 'TypeScript', totalLines: 40, codeLines: 30, commentLines: 2,
    functionCount: 0, maxComplexity: 0, cyclomaticComplexityNumber: 0, averageMaintainabilityIndex: 0, minMaintainabilityIndex: 0, recentCommits: 0,
};

test('the risk of a file without functions does not name its maintainability', () => {
    const { assessFileRisk } = out('agent-context', 'riskReports.js');
    const kinds = (record) => assessFileRisk({ path: 'types.ts', records: [record], graph: null, forecast: null, movie: null, functions: null })
        .findings.map((finding) => finding.kind);
    assert.ok(!kinds(TYPES).includes('maintainability'));
    assert.ok(kinds({ ...TYPES, functionCount: 2, averageMaintainabilityIndex: 12 }).includes('maintainability'));
});

test('its building has no maintainability fact', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-no-functions-'));
    try {
        fs.writeFileSync(path.join(root, 'data.json'), JSON.stringify([{ ...TYPES, filePath: `${root.replace(/\\/g, '/')}/types.ts` }]));
        const dossier = await out('agent-context', 'building-talk', 'fileDossier.js').readFileDossier(root, 'types.ts', {});
        assert.ok(dossier.facts.some((fact) => fact.topic === 'size'));
        assert.ok(!dossier.facts.some((fact) => fact.topic === 'maintainability'));
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('its list of metrics says there is nothing to measure', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { fileMetricRows } = requireOut('features/ai-agents/services/sceneReports.js');
        const row = (record) => fileMetricRows(record, []).rows.find(({ label }) => label === 'Maintainability').description;
        assert.equal(row(TYPES), 'no functions to measure');
        assert.match(row({ ...TYPES, functionCount: 1, averageMaintainabilityIndex: 70, minMaintainabilityIndex: 60 }), /^70 on average, 60 the worst/);
    });
});
