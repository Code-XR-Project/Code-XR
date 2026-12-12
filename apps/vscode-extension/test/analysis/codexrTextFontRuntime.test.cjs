'use strict';

/**
 * The scenes' text font (#664, templates/components/codexr/text-font): an
 * MSDF Roboto with Latin-1 and Latin Extended-A that becomes A-Frame's
 * default text font. Runs the assembled runtime in a bare vm (nothing
 * installs) and against a stub A-Frame (the default and the image hook);
 * the real rendering is checked in the forecast harness.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('text-font', 'codexrTextFontRuntime.js');
const FOLDER = path.join(projectRoot, 'templates', 'components', 'codexr', 'text-font');

function load(extra = {}) {
    const sandbox = { console, ...extra };
    sandbox.window = sandbox;
    vm.runInNewContext(source, sandbox, { filename: 'codexrTextFontRuntime.js' });
    return sandbox;
}

const bare = load();
const font = bare.CodeXRTextFont;
const atlas = font.__testing.atlas;

/** Spanish, Latin-1 and Latin Extended-A, and the marks the runtimes print. */
const REQUIRED = [
    ...Array.from({ length: 0x7f - 0x20 }, (_, i) => 0x20 + i),
    ...Array.from({ length: 0x100 - 0xa1 }, (_, i) => 0xa1 + i).filter((code) => code !== 0xad),
    ...Array.from({ length: 0x180 - 0x100 }, (_, i) => 0x100 + i),
    0x2014, 0x2013, 0x2026, 0x2018, 0x2019, 0x201c, 0x201d, 0x20ac, 0x2022, 0x2192,
];

test('the atlas covers ASCII, Latin-1, Latin Extended-A and the typographic marks', () => {
    const covered = font.__testing.coveredCodes(atlas);
    const missing = REQUIRED.filter((code) => !covered[code]).map((code) => `U+${code.toString(16).toUpperCase()}`);
    assert.deepEqual(missing, []);
    for (const character of 'áéíóúüñÁÉÍÓÚÜÑ¿¡«»·—…') { assert.ok(font.supports(character), character); }
    assert.equal(font.supports('中'), false, 'no CJK');
});

test('the inline atlas is a real PNG of the size the metrics name, and the metrics are A-Frame-compatible', () => {
    const png = Buffer.from(atlas.png, 'base64');
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), atlas.scaleW);
    assert.equal(png.readUInt32BE(20), atlas.scaleH);
    // One IDAT stream inflates to height rows of (1 filter byte + width * 3 RGB bytes).
    let offset = 8;
    const idat = [];
    while (offset < png.length) {
        const length = png.readUInt32BE(offset);
        if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') { idat.push(png.subarray(offset + 8, offset + 8 + length)); }
        offset += 12 + length;
    }
    assert.equal(zlib.inflateSync(Buffer.concat(idat)).length, atlas.scaleH * (1 + atlas.scaleW * 3));
    const bmfont = font.__testing.bmfontOf(atlas);
    assert.equal(bmfont.pages.length, 1, 'A-Frame supports single-page fonts only');
    assert.equal(bmfont.chars.length, atlas.chars.length / 8);
    assert.ok(bmfont.chars.every((glyph) => glyph.x + glyph.width <= atlas.scaleW && glyph.y + glyph.height <= atlas.scaleH), 'every glyph inside the atlas');
    assert.ok(bmfont.kernings.length > 100 && bmfont.kernings.every((pair) => Number.isInteger(pair.amount) && pair.amount !== 0));
    assert.equal(bmfont.common.lineHeight, atlas.lineHeight);
    // A-Frame's width factor averages the digits' advance: they must be there.
    assert.ok(bmfont.chars.filter((glyph) => glyph.id >= 48 && glyph.id <= 57).length === 10);
});

test('displayText keeps what the font has, folds what it lacks, and never drops a character silently', () => {
    assert.equal(font.displayText('¿Qué pasó? ¡Atención, Adrián! «ñandú» — Łódź…'), '¿Qué pasó? ¡Atención, Adrián! «ñandú» — Łódź…');
    assert.equal(font.displayText('Plain ASCII (z=6.4) -> ok\nline'), 'Plain ASCII (z=6.4) -> ok\nline');
    assert.equal(font.displayText('Ǹ ṁ'), 'N m', 'outside the set, folded to a base letter the font has');
    assert.equal(font.displayText('漢 \u{1F600} x'), '? ? x', 'nothing to fold to: a visible replacement');
    assert.equal(font.displayText(null), '');
    assert.equal(font.displayText(42), '42');
});

test('without A-Frame (a bare vm) nothing is installed and nothing throws', () => {
    assert.equal(font.isInstalled(), false);
    assert.equal(font.fontUrl(), null);
    assert.equal(font.install(), false);
});

function stubAframe() {
    const created = [];
    class Blob { constructor(parts, options) { this.parts = parts; this.type = options.type; } }
    const URL = { createObjectURL(blob) { created.push(blob); return `blob:http://127.0.0.1/${created.length}`; } };
    function Component() {}
    Component.prototype.getFontImageSrc = function getFontImageSrc() { return `own:${this.data.font}`; };
    Component.prototype.initMesh = function initMesh() { this.meshed = true; };
    Component.prototype.updateGeometry = function updateGeometry(geometry) { geometry.laidOut = this.data.value; return 'own'; };
    class Box3 { makeEmpty() { this.empty = true; return this; } }
    class Sphere { constructor() { this.radius = 1; } }
    const AFRAME = { THREE: { Box3, Sphere }, components: { text: { schema: { font: { default: 'roboto' }, fontImage: {} }, Component } } };
    return { AFRAME, Blob, URL, atob: (value) => Buffer.from(value, 'base64').toString('binary'), created };
}

test('with A-Frame: the font becomes the text default, A-Frame picks its msdf shader, and only that font gets the inline atlas', () => {
    const stub = stubAframe();
    const page = load(stub);
    const runtime = page.CodeXRTextFont;
    assert.equal(runtime.isInstalled(), true);
    const url = runtime.fontUrl();
    const text = stub.AFRAME.components.text;
    assert.equal(text.schema.font.default, url);
    assert.ok(url.includes('-msdf.'), 'A-Frame switches to the msdf shader for a font URL holding "-msdf."');
    assert.equal(stub.created.length, 2);
    const [jsonBlob, imageBlob] = stub.created;
    assert.equal(jsonBlob.type, 'application/json');
    assert.equal(JSON.parse(jsonBlob.parts[0]).chars.length, atlas.chars.length / 8);
    assert.equal(imageBlob.type, 'image/png');
    assert.equal(imageBlob.parts[0].length, Buffer.from(atlas.png, 'base64').length);
    const getFontImageSrc = text.Component.prototype.getFontImageSrc;
    assert.equal(getFontImageSrc.call({ data: { font: url } }), 'blob:http://127.0.0.1/2', 'our font: the inline atlas');
    assert.equal(getFontImageSrc.call({ data: { font: 'roboto' } }), 'own:roboto', 'a font an entity names keeps its own image');
    assert.equal(getFontImageSrc.call({ data: { font: url, fontImage: 'x.png' } }), 'own:' + url, 'an explicit fontImage wins');
    assert.equal(runtime.install(), true, 'idempotent');
    assert.equal(stub.created.length, 2, 'no second pair of blobs');
});

test('#664 a text mesh with no positions yet measures as empty instead of throwing', () => {
    // three-bmfont-text reads attributes.position.array unguarded; an empty
    // a-text joins the scene before it has one, and Box3.setFromObject threw.
    const stub = stubAframe();
    load(stub);
    const unguarded = () => ({
        attributes: {},
        boundingBox: null,
        boundingSphere: null,
        computeBoundingBox() { return this.attributes.position.array.length; },
        computeBoundingSphere() { return this.attributes.position.array.length; },
    });
    const component = new stub.AFRAME.components.text.Component();
    component.geometry = unguarded();
    component.initMesh();
    assert.equal(component.meshed, true, 'A-Frame own initMesh still runs');
    const geometry = component.geometry;
    assert.doesNotThrow(() => geometry.computeBoundingBox());
    assert.equal(geometry.boundingBox.empty, true);
    assert.doesNotThrow(() => geometry.computeBoundingSphere());
    assert.equal(geometry.boundingSphere.radius, 0);
    geometry.attributes.position = { array: [1, 2, 3, 4] };
    assert.equal(geometry.computeBoundingBox(), 4, 'with positions the own method measures');
    const wrapped = geometry.computeBoundingBox;
    component.initMesh();
    assert.equal(geometry.computeBoundingBox, wrapped, 'wrapped once');
});

test('every text in the font is laid out through displayText, so a glyph the atlas lacks prints as "?" instead of vanishing', () => {
    // Only forecast called displayText; a CJK file name in the dependency
    // graph or a gitmoji commit subject in the evolution overlay lost its
    // characters silently, and a fully CJK label rendered blank.
    const stub = stubAframe();
    const runtime = load(stub).CodeXRTextFont;
    const url = runtime.fontUrl();
    const component = new stub.AFRAME.components.text.Component();
    const geometry = {};
    component.data = { font: url, value: '\u6570\u636e.ts' };
    assert.equal(component.updateGeometry(geometry, {}), 'own', "A-Frame's own layout still runs");
    assert.equal(geometry.laidOut, '??.ts');
    assert.equal(component.data.value, '\u6570\u636e.ts', 'the entity keeps its own value');
    component.data = { font: url, value: '\ud83d\ude80 Ship it' };
    component.updateGeometry(geometry, {});
    assert.equal(geometry.laidOut, '? Ship it', 'a surrogate pair is one character');
    component.data = { font: url, value: 'Espa\u00f1a' };
    component.updateGeometry(geometry, {});
    assert.equal(geometry.laidOut, 'Espa\u00f1a', 'covered text is untouched');
    component.data = { font: 'roboto', value: '\u6570' };
    component.updateGeometry(geometry, {});
    assert.equal(geometry.laidOut, '\u6570', 'a font an entity names is left alone');
});

test('the generated atlas is ASCII-only source, carries its licence and its recipe', () => {
    assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(source), 'the runtime source is ASCII (no encoding surprises when served)');
    assert.match(fs.readFileSync(path.join(FOLDER, 'OFL.txt'), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
    const readme = fs.readFileSync(path.join(FOLDER, 'README.md'), 'utf8');
    assert.match(readme, /msdf-bmfont-xml/);
    assert.match(readme, /build-text-font-atlas\.mjs/);
});

test('the forecast runtime prints accents with the font, folds them without it', () => {
    const forecast = readAssembledRuntime('forecast', 'forecastRuntime.js');
    const run = (extra) => {
        const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {}, ...extra };
        sandbox.window = sandbox;
        installCommonRuntime(sandbox);
        vm.runInNewContext(forecast, sandbox, { filename: 'forecastRuntime.js' });
        return sandbox.CodeXRForecastRuntime.__testing.sceneText;
    };
    const withFont = run({ CodeXRTextFont: { displayText: font.displayText, isInstalled: () => true } });
    assert.equal(withFont('Atención, Adrián: ¿qué?'), 'Atención, Adrián: ¿qué?');
    const without = run({});
    assert.equal(without('Atención, Adrián: ¿qué? «x» – … 漢'), 'Atencion, Adrian: que? "x" - ... ?');
});

// #828: runtimes shorten labels (a sharer's name on the join button) with
// the font's own metrics, at A-Frame's text scale: width over
// (0.5 + wrapCount) mean digit advances. Roboto's digits are tabular, so
// four digits at width 4.5 and wrapCount 4 are exactly 4 m wide.
test('layoutWidth measures a line at A-Frame\'s text scale', () => {
    assert.ok(Math.abs(font.layoutWidth('0000', 4.5, 4) - 4) < 1e-9);
    assert.equal(font.layoutWidth('', 1, 4), 0);
    assert.ok(font.layoutWidth('Wide label', 1, 4) > font.layoutWidth('Wide', 1, 4));
    assert.equal(font.layoutWidth('ab\nabcd', 1, 4), font.layoutWidth('abcd', 1, 4), 'the longest line');
});
