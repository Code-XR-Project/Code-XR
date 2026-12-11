'use strict';

/**
 * The scene text font (templates/components/codexr/text-font) for tests:
 * which characters it draws, and how wide a label comes out in metres
 * under A-Frame 1.7.1's text layout. Glyphs outside the atlas are skipped
 * silently by three-bmfont-text, so a label made of them renders blank.
 */
const path = require('node:path');
const vm = require('node:vm');
const { readAssembledRuntime } = require(path.join(__dirname, 'runtimeAssembly.cjs'));

const sandbox = { console };
sandbox.window = sandbox;
vm.runInNewContext(readAssembledRuntime('text-font', 'codexrTextFontRuntime.js'), sandbox, { filename: 'codexrTextFontRuntime.js' });
const font = sandbox.CodeXRTextFont;
const bmfont = font.__testing.bmfontOf(font.__testing.atlas);
const glyphs = new Map(bmfont.chars.map((glyph) => [glyph.id, glyph]));

// A-Frame's text component: widthFactor is the mean advance of the digits,
// and a text of `width` metres holds (0.5 + wrapCount) of those
// (aframe 1.7.1, computeWidth(wrapPixels, wrapCount, widthFactor)).
const digits = bmfont.chars.filter((glyph) => glyph.id >= 48 && glyph.id <= 57);
const WIDTH_FACTOR = digits.reduce((sum, glyph) => sum + glyph.xadvance, 0) / digits.length;
// msdf-bmfont-xml pads each glyph box by distanceRange / 2 on every side.
const GLYPH_PAD = bmfont.distanceField.distanceRange / 2;

/** Characters of `text` the atlas lacks (newlines and tabs are layout). */
function unsupportedCharacters(text) {
    return [...new Set([...String(text)].filter((character) => !font.supports(character)))];
}

/** Inked width, in metres, of the longest line of `text` at A-Frame's text scale. */
function inkWidth(text, textWidth, wrapCount) {
    const scale = Number(textWidth) / ((0.5 + Number(wrapCount)) * WIDTH_FACTOR);
    return Math.max(0, ...String(text).split('\n').map((line) => {
        const row = [...line].map((character) => glyphs.get(character.codePointAt(0))).filter(Boolean);
        if (!row.length) { return 0; }
        const first = row[0];
        const last = row[row.length - 1];
        const advance = row.slice(0, -1).reduce((sum, glyph) => sum + glyph.xadvance, 0);
        const pixels = advance + last.xoffset + last.width - GLYPH_PAD - (first.xoffset + GLYPH_PAD);
        return Math.max(0, pixels) * scale;
    }));
}

const kernings = new Map(bmfont.kernings.map((pair) => [`${pair.first},${pair.second}`, pair.amount]));

/**
 * A line of `text` does not fit A-Frame's wrap box, so the label breaks
 * (mid-word if it must). Same test as layout-bmfont-text's measure: a glyph
 * fits while neither the pen after it nor its box reaches the box width.
 */
function wraps(text, wrapCount) {
    const box = (0.5 + Number(wrapCount)) * WIDTH_FACTOR;
    return String(text).split('\n').some((line) => {
        let pen = 0;
        let previous = null;
        for (const character of line) {
            const glyph = glyphs.get(character.codePointAt(0));
            if (!glyph) { continue; }
            if (previous) { pen += kernings.get(`${previous.id},${glyph.id}`) || 0; }
            if (pen + glyph.xadvance >= box || pen + glyph.width >= box) { return true; }
            pen += glyph.xadvance;
            previous = glyph;
        }
        return false;
    });
}

module.exports = { font, inkWidth, unsupportedCharacters, wraps, WIDTH_FACTOR };
