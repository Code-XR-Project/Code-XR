'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { loadTs, SRC } = require('./helpers/loadTs.cjs');

const { cityPayload, cityText, folderFilter, toCityFile } = loadTs('mcp/cityPayload.ts');
const layoutModule = () => import(pathToFileURL(path.join(SRC, 'view', 'cityLayout.mjs')).href);

const target = path.resolve('/work/app');
const context = { project: 'app', projectRoot: target, target, analysedAt: null, sceneUrl: 'http://127.0.0.1:3000', canAct: true, folder: null };
const row = (relativePath, extra = {}) => ({ relativePath, language: 'TypeScript', codeLines: 10, maxComplexity: 2, functionCount: 1, ...extra });

test('toCityFile reads the analysis row and falls back between metric names', () => {
    const file = toCityFile({ filePath: path.join(target, 'src', 'a.ts'), totalLines: 30, cyclomaticComplexityNumber: 4, averageMaintainabilityIndex: 61.234, heat: 0.12345 }, target);
    assert.deepEqual(file, { p: 'src/a.ts', lang: '', loc: 30, cc: 4, cog: 0, fn: 0, mi: 61.2, heat: 0.123 });
    assert.equal(toCityFile(row('src\\b.ts'), target).p, 'src/b.ts');
    assert.equal(toCityFile(row('x.ts', { minMaintainabilityIndex: Number.NaN }), target).mi, null);
});

test('cityPayload drops failed files, filters by folder and keeps the largest when over the limit', () => {
    const rows = [row('src/a.ts', { codeLines: 5 }), row('src/b.ts', { codeLines: 50 }), row('lib/c.ts', { codeLines: 500 }), { relativePath: 'bad.ts', status: 'error' }, null];
    const all = cityPayload(rows, context);
    assert.equal(all.files.length, 3);
    assert.equal(all.truncated, 0);
    const src = cityPayload(rows, { ...context, folder: 'src/' });
    assert.deepEqual(src.files.map((f) => f.p), ['src/a.ts', 'src/b.ts']);
    assert.equal(src.folder, 'src');
    const capped = cityPayload(rows, context, 2);
    assert.deepEqual(capped.files.map((f) => f.p), ['lib/c.ts', 'src/b.ts']);
    assert.equal(capped.truncated, 1);
});

test('folderFilter accepts absolute, relative and analysis-relative folders', () => {
    assert.equal(folderFilter(null, target, target), '');
    assert.equal(folderFilter(path.join(target, 'src'), target, target), 'src');
    assert.equal(folderFilter('./src/core', target, target), 'src/core');
    assert.equal(folderFilter('core', target, path.join(target, 'src')), 'core');
});

test('cityText tells the agent whether the person sees the city', () => {
    const payload = cityPayload([row('a.ts', { maxComplexity: 9 }), row('b.ts')], context);
    assert.match(cityText(payload, true), /interactive city is shown/);
    assert.match(cityText(payload, false), /shows tool results as text/);
    assert.match(cityText(payload, false), /- a\.ts: 9 \(10 lines\)/);
    assert.match(cityText(payload, false), /open_scene/);
});

test('layoutCity places every file once, inside the plot, without overlaps', async () => {
    const { buildTree, layoutCity } = await layoutModule();
    const files = [];
    for (let i = 0; i < 60; i++) {
        files.push({ p: `src/${i % 4 ? 'core' : 'ui'}/f${i}.ts`, lang: 'TypeScript', loc: 10 + i * 7, cc: i % 9, cog: 0, fn: 1, mi: 70, heat: 0 });
    }
    const list = layoutCity(buildTree(files), 1000).buildings;
    assert.equal(list.length, files.length);
    assert.equal(new Set(list.map((b) => b.file.p)).size, files.length);
    for (const b of list) {
        assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= 1000.001 && b.y + b.h <= 1000.001, `${b.file.p} outside the plot`);
        assert.ok(b.w > 0 && b.h > 0);
    }
    for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
            const a = list[i];
            const c = list[j];
            const overlap = a.x < c.x + c.w - 1e-6 && c.x < a.x + a.w - 1e-6 && a.y < c.y + c.h - 1e-6 && c.y < a.y + a.h - 1e-6;
            assert.ok(!overlap, `${a.file.p} overlaps ${c.file.p}`);
        }
    }
});

test('helpers: heights grow with the metric, colours and hit-testing behave', async () => {
    const { heightOf, rampColour, languageColour, pointInPolygon, visibleSides } = await layoutModule();
    assert.ok(heightOf(10, 10) > heightOf(1, 10));
    assert.ok(heightOf(0, 10) > 0);
    assert.match(rampColour(0), /^hsl\(210,/);
    assert.match(rampColour(1), /^hsl\(0,/);
    assert.equal(languageColour('TypeScript'), languageColour('TypeScript'));
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    assert.equal(pointInPolygon(5, 5, square), true);
    assert.equal(pointInPolygon(15, 5, square), false);
    assert.equal(visibleSides(0.3).filter(Boolean).length, 2);
});
