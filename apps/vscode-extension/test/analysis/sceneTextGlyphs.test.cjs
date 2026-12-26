'use strict';

/**
 * Scene text only draws what the Code-XR MSDF atlas holds (#828, VR review N10-3).
 *
 * Every A-Frame text in a scene uses templates/components/codexr/text-font:
 * ASCII, Latin-1, Latin Extended-A and a few marks. three-bmfont-text skips
 * any other character without a trace, so a button labelled with a symbol
 * the atlas lacks renders as an empty square, in VR with no tooltip to
 * explain it. This scans the source of every scene runtime and fails on a
 * string literal carrying a character the atlas cannot draw, unless the
 * literal only ever reaches the 2D DOM (the browser's own fonts draw those)
 * or is listed below with the reason it is not scene text.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const projectRoot = path.resolve(__dirname, '..', '..');
const { unsupportedCharacters } = require(path.join(projectRoot, 'test', 'helpers', 'sceneTextFont.cjs'));
const COMPONENTS = path.join(projectRoot, 'templates', 'components');
// Runtimes injected into XR scenes. livepanel/ and live/ are 2D webviews.
const SCENE_FOLDERS = ['codexr', 'common'];
const GENERATED = /[\\/]fontAtlas\.js$/;

// DOM text sinks: the browser draws these with its own fonts.
const DOM_PROPERTIES = new Set(['textContent', 'innerText', 'innerHTML', 'title', 'placeholder', 'ariaLabel']);
const DOM_ATTRIBUTES = new Set(['title', 'aria-label', 'placeholder', 'alt']);

/**
 * Literals that are not scene text, as `<path from templates/components>`
 * -> the characters allowed there and why. Keep it short: a symbol that a
 * visitor sees in the scene belongs in the atlas or out of the label.
 */
const ALLOWED = {
    // Voice HUD: U+25CF prefixes the VR caption; PR #753 replaces it with an
    // atlas glyph (remove this entry when it lands; an entry whose characters are
    // gone is simply unused, so the test passes either way). U+2713 is the 2D toast icon.
    'codexr/voice/codexrVoiceRuntime/hud.js': { characters: '\u2713', reason: 'DOM toast icon only (the VR caption no longer uses a dot since #753)' },
    'codexr/agent-chat/codexrAgentChatRuntime.js': { characters: '\u2610\u2611\u00a0', reason: 'the boxes of a task list and the spaces a person typed, drawn in a canvas with the fonts of the system, never the atlas (#1202)' },
};

function walk(folder, out = []) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) { walk(full, out); } else if (entry.name.endsWith('.js') && !GENERATED.test(full)) { out.push(full); }
    }
    return out;
}

/** The literal only feeds a DOM text property or attribute. */
function reachesOnlyDom(node) {
    for (let current = node.parent; current && !ts.isStatement(current); current = current.parent) {
        if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken
            && ts.isPropertyAccessExpression(current.left) && DOM_PROPERTIES.has(current.left.name.text)) {
            return true;
        }
        if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)
            && current.expression.name.text === 'setAttribute' && current.arguments[0]
            && ts.isStringLiteralLike(current.arguments[0]) && DOM_ATTRIBUTES.has(current.arguments[0].text)) {
            return true;
        }
    }
    return false;
}

/** Text of a string or template piece, escapes decoded. */
function literalText(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) { return node.text; }
    if (node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle || node.kind === ts.SyntaxKind.TemplateTail) {
        return node.text;
    }
    return null;
}

function scan(file) {
    const relative = path.relative(COMPONENTS, file).split(path.sep).join('/');
    const allowed = ALLOWED[relative]?.characters || '';
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const findings = [];
    const visit = (node) => {
        const text = literalText(node);
        if (text !== null && !reachesOnlyDom(node)) {
            // NUL..US and DEL..APC are never drawn: they appear as separators and sanitizer ranges.
            const bad = unsupportedCharacters(text).filter((character) => character.codePointAt(0) > 0x9f && !allowed.includes(character));
            if (bad.length) {
                const { line } = source.getLineAndCharacterOfPosition(node.getStart());
                findings.push(`${relative}:${line + 1} ${bad.map((character) => `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`).join(' ')} in ${JSON.stringify(text.slice(0, 60))}`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return findings;
}

const files = SCENE_FOLDERS.flatMap((folder) => walk(path.join(COMPONENTS, folder)));

test('scene runtimes only put atlas characters in their text literals', () => {
    assert.ok(files.length > 50, `scanned ${files.length} scene runtime files`);
    assert.deepEqual(files.flatMap(scan), []);
});

test('the scan catches what it is for (a header glyph outside the atlas)', () => {
    const probe = 'const b = createButton(HEADER_BUTTONS.lookAt, \'\\u25C8\', 0.24, 0.24, 0.65, 3);\n'
        + 'label.setAttribute(\'text\', { value: `\u25B6 ${join}` });\n'
        + 'icon.textContent = \'\u2713\';\n';
    const file = path.join(COMPONENTS, 'codexr', '__probe__.js');
    const findings = (() => {
        const original = fs.readFileSync;
        fs.readFileSync = (target, ...rest) => (target === file ? probe : original(target, ...rest));
        try { return scan(file); } finally { fs.readFileSync = original; }
    })();
    assert.equal(findings.length, 2, findings.join('\n'));
    assert.match(findings[0], /U\+25C8/);
    assert.match(findings[1], /U\+25B6/);
});
