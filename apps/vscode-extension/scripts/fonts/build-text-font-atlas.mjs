#!/usr/bin/env node
/**
 * Builds templates/components/codexr/text-font/codexrTextFontRuntime/fontAtlas.js,
 * the MSDF font every A-Frame text in a Code-XR scene uses (#664), from the
 * output of msdf-bmfont-xml (a BMFont JSON and its PNG atlas). A dev-time,
 * run-once step: the result is committed and nothing runs it at build or
 * install time. How the two inputs were generated: the README next to the
 * runtime (templates/components/codexr/text-font/README.md).
 *
 *   node scripts/fonts/build-text-font-atlas.mjs <msdf.json> <msdf.png>
 *
 * What it does to them:
 * - keeps the glyph metrics as flat integer rows and the kerning pairs of at
 *   least 1 px (the rest are invisible at scene sizes);
 * - inverts the atlas' RGB: A-Frame's msdf shader defaults to `negate: true`,
 *   the convention of its own Roboto atlas, so the scenes need no setting;
 * - drops the alpha channel (always opaque) and re-encodes the PNG with a
 *   per-row filter choice at zlib level 9;
 * - inlines the PNG as base64: the scene pipeline ships text files only, and
 *   an inline font also works over file:// and in exported folders.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.resolve(here, '..', '..', 'templates', 'components', 'codexr', 'text-font', 'codexrTextFontRuntime', 'fontAtlas.js');
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readChunks(png) {
    if (!png.subarray(0, 8).equals(SIGNATURE)) { throw new Error('not a PNG'); }
    const chunks = [];
    for (let offset = 8; offset < png.length;) {
        const length = png.readUInt32BE(offset);
        chunks.push({ type: png.toString('ascii', offset + 4, offset + 8), data: png.subarray(offset + 8, offset + 8 + length) });
        offset += 12 + length;
    }
    return chunks;
}

function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undoes the five PNG row filters in place (8-bit, `bpp` bytes per pixel). */
function unfilterRow(type, row, previous, bpp) {
    for (let i = 0; i < row.length; i += 1) {
        const left = i >= bpp ? row[i - bpp] : 0;
        const up = previous ? previous[i] : 0;
        const upLeft = previous && i >= bpp ? previous[i - bpp] : 0;
        const add = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][type];
        if (add === undefined) { throw new Error(`unknown PNG filter ${type}`); }
        row[i] = (row[i] + add) & 0xff;
    }
}

/** RGB bytes of an 8-bit RGB or RGBA, non-interlaced PNG. */
function decodePng(file) {
    const chunks = readChunks(fs.readFileSync(file));
    const ihdr = chunks.find((chunk) => chunk.type === 'IHDR');
    if (!ihdr) { throw new Error('PNG without IHDR'); }
    const header = ihdr.data;
    const width = header.readUInt32BE(0);
    const height = header.readUInt32BE(4);
    const [depth, colour, , , interlace] = header.subarray(8, 13);
    if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) { throw new Error('expected an 8-bit RGB(A) non-interlaced PNG'); }
    const bpp = colour === 6 ? 4 : 3;
    const raw = zlib.inflateSync(Buffer.concat(chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data)));
    const rgb = Buffer.alloc(width * height * 3);
    let previous = null;
    for (let y = 0; y < height; y += 1) {
        const start = y * (width * bpp + 1);
        const row = Buffer.from(raw.subarray(start + 1, start + 1 + width * bpp));
        unfilterRow(raw[start], row, previous, bpp);
        for (let x = 0; x < width; x += 1) { row.copy(rgb, (y * width + x) * 3, x * bpp, x * bpp + 3); }
        previous = row;
    }
    return { width, height, rgb };
}

function chunk(type, data) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
}

/** An 8-bit RGB PNG, each row filtered with whichever filter leaves the smallest absolute sum. */
function encodePng({ width, height, rgb }) {
    const stride = width * 3;
    const rows = [];
    for (let y = 0; y < height; y += 1) {
        const row = rgb.subarray(y * stride, (y + 1) * stride);
        const previous = y ? rgb.subarray((y - 1) * stride, y * stride) : null;
        let best = null;
        for (let type = 0; type <= 4; type += 1) {
            const filtered = Buffer.alloc(stride + 1);
            filtered[0] = type;
            let cost = 0;
            for (let i = 0; i < stride; i += 1) {
                const left = i >= 3 ? row[i - 3] : 0;
                const up = previous ? previous[i] : 0;
                const upLeft = previous && i >= 3 ? previous[i - 3] : 0;
                const value = (row[i] - [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][type]) & 0xff;
                filtered[i + 1] = value;
                cost += value < 128 ? value : 256 - value;
            }
            if (!best || cost < best.cost) { best = { cost, filtered }; }
        }
        if (best) { rows.push(best.filtered); }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([
        SIGNATURE,
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function main() {
    const [jsonPath, pngPath] = process.argv.slice(2);
    if (!jsonPath || !pngPath) {
        console.error('usage: node scripts/fonts/build-text-font-atlas.mjs <msdf.json> <msdf.png>');
        process.exit(2);
    }
    const font = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const image = decodePng(pngPath);
    if (image.width !== font.common.scaleW || image.height !== font.common.scaleH) { throw new Error('the atlas does not match the font metrics'); }
    for (let i = 0; i < image.rgb.length; i += 1) { image.rgb[i] = 255 - image.rgb[i]; }
    const png = encodePng(image);
    const chars = font.chars
        .slice()
        .sort((a, b) => a.id - b.id)
        .flatMap((c) => [c.id, c.x, c.y, c.width, c.height, c.xoffset, c.yoffset, c.xadvance].map((value) => Math.round(value)));
    const kept = new Set(font.chars.map((c) => c.id));
    const kernings = (font.kernings || [])
        .filter((pair) => Math.abs(pair.amount) >= 1 && kept.has(pair.first) && kept.has(pair.second))
        .flatMap((pair) => [pair.first, pair.second, Math.round(pair.amount)]);
    const atlas = {
        face: font.info.face,
        size: font.info.size,
        distanceRange: font.distanceField ? font.distanceField.distanceRange : null,
        lineHeight: font.common.lineHeight,
        base: font.common.base,
        scaleW: font.common.scaleW,
        scaleH: font.common.scaleH,
    };
    const source = [
        '// == codexrTextFontRuntime.js | fontAtlas (assembled per manifest.json; see COMPONENTS.md) ==',
        '(function registerCodeXRTextFontRuntime(root) {',
        "  'use strict';",
        '',
        '  // GENERATED by scripts/fonts/build-text-font-atlas.mjs from msdf-bmfont-xml',
        '  // output (see ../README.md). Regenerate rather than hand-edit.',
        `  // ${font.info.face} Regular, SIL Open Font License 1.1 (../OFL.txt). ${font.chars.length} glyphs:`,
        '  // ASCII, Latin-1, Latin Extended-A and a few typographic marks.',
        '  // chars: [id, x, y, width, height, xoffset, yoffset, xadvance] per glyph;',
        '  // kernings: [first, second, amount] per pair; png: the inverted RGB atlas.',
        `  var FONT_ATLAS = ${JSON.stringify(atlas)};`,
        `  FONT_ATLAS.chars = [${chars.join(',')}];`,
        `  FONT_ATLAS.kernings = [${kernings.join(',')}];`,
        `  FONT_ATLAS.png = '${png.toString('base64')}';`,
        '',
    ].join('\n');
    fs.writeFileSync(OUTPUT, source, 'utf8');
    console.log(`[text-font] ${font.chars.length} glyphs, ${kernings.length / 3} kerning pairs, atlas ${image.width}x${image.height}`);
    console.log(`[text-font] PNG ${fs.statSync(pngPath).size} -> ${png.length} bytes; ${path.relative(process.cwd(), OUTPUT)} ${Buffer.byteLength(source)} bytes`);
}

main();
