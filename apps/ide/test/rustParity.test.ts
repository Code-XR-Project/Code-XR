import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SearchQuery } from '../src/shared/api.ts';
import { compileQuery, findInText, replaceInText } from '../src/shared/searchText.ts';
import { compileGlobs, pathMatches } from '../src/main/workspace/textSearch.ts';
import { isIgnored, parseGitignore } from '../src/main/workspace/ignoreRules.ts';
import { listWorkspaceFiles } from '../src/main/workspace/fileIndex.ts';
import { NATURAL_SORT_OPTIONS, Workspace } from '../src/main/workspace/workspace.ts';

/**
 * #496: the workspace channels are answered in Rust (src-tauri), and the
 * same rules also live in TypeScript (src/main), used by the main-process
 * services; both must give the same answers. This test runs the TypeScript implementation on the inputs below
 * and checks the expected outputs committed in test/fixtures/rust-parity/;
 * the Rust tests (src-tauri/src/parity.rs) run the Rust implementation on the
 * same files. A change to either side, or to the inputs, fails one of the two.
 *
 * After changing the TypeScript side or the inputs on purpose, regenerate:
 *   CODEXR_UPDATE_PARITY=1 npm run test:unit --workspace=code-xr-ide
 * then run `cargo test` in src-tauri.
 *
 * Kept out of the fixtures on purpose: patterns whose meaning depends on the
 * V8 version (duplicate named groups and `(?i:)` modifiers, which Node 24
 * accepts and older Node rejects).
 */

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rust-parity');
const UPDATE = process.env.CODEXR_UPDATE_PARITY === '1';

/**
 * JSON with every character outside printable ASCII written as a `\u` escape: the fixtures stay
 * ASCII, so the repository's text policies (no emoji, apps/vscode-extension's uiPolicy test) and
 * any checkout's encoding never touch them. serde_json reads the escapes, surrogate pairs included.
 */
function asciiJson(value: unknown): string {
    return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** One JSON value per line inside the top-level arrays, so a diff shows the case that moved. */
function serialize(value: Record<string, unknown>): string {
    const fields = Object.entries(value).map(([key, field]) => {
        const body = Array.isArray(field) ? `[\n${field.map((item) => `  ${asciiJson(item)}`).join(',\n')}\n ]` : asciiJson(field);
        return ` ${asciiJson(key)}: ${body}`;
    });
    return `{\n${fields.join(',\n')}\n}\n`;
}

function check(name: string, actual: Record<string, unknown>): void {
    const file = path.join(FIXTURES, name);
    const text = serialize(actual);
    if (UPDATE) {
        fs.mkdirSync(FIXTURES, { recursive: true });
        fs.writeFileSync(file, text);
        return;
    }
    assert.ok(fs.existsSync(file), `${name} is missing: run CODEXR_UPDATE_PARITY=1 npm run test:unit`);
    assert.equal(fs.readFileSync(file, 'utf8'), text, `${name} no longer matches the TypeScript code: regenerate it (CODEXR_UPDATE_PARITY=1) and run cargo test`);
}

/** A seeded generator (mulberry32), so the generated cases are the same on every run. */
function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// -- Search -------------------------------------------------------------------------------

const TEXTS = [
    'const foo = bar(1);\nfoo_bar Foo FOO foo1 foofoo\n\tfoo = "café" // TODO fix\r\nlast line foo',
    'Ünïcode ñandú résumé RÉSUMÉ Straße STRASSE\nσίσυφος ΣΊΣΥΦΟΣ ς\nİstanbul istanbul ISTANBUL ı I\nſ s S k K K Ω ω Ω Å å Å',
    'x\u{1F600}\u{1F600}y \u{1F600} emoji \u{1F600} end\n日本語のテキスト 日本\n中文 한국어 ٣٤ ²½',
    'aaa abab aab ab\nabcabc xyzxyz 123123 4545\n$1 $& $$ a.b a*b [x] (y) {z} a|b \\ / ^ $',
    'line one\r\nline two\r\n\r\n  indented\twith\ttabs  \n' + 'long '.repeat(12) + 'needle' + ' tail'.repeat(40),
];

type Q = Pick<SearchQuery, 'pattern' | 'isRegex' | 'matchCase' | 'wholeWord'>;
const literal = (pattern: string, matchCase = false, wholeWord = false): Q => ({ pattern, isRegex: false, matchCase, wholeWord });
const regex = (pattern: string, matchCase = false, wholeWord = false): Q => ({ pattern, isRegex: true, matchCase, wholeWord });

const QUERIES: Q[] = [
    literal('foo'), literal('foo', true), literal('foo', false, true), literal('foo', true, true), literal('FOO', true),
    literal('a.b'), literal('a*b'), literal('[x]'), literal('(y)'), literal('$1'), literal('\\'), literal('/'), literal('^'),
    literal('café'), literal('CAFÉ'), literal('café', true), literal('résumé'), literal('RÉSUMÉ', false, true), literal('straße'), literal('STRASSE'),
    literal('s'), literal('S'), literal('k'), literal('K', false, true), literal('ı'), literal('i'), literal('İ'), literal('ω'), literal('Ω'), literal('å'),
    literal('σ'), literal('ς'), literal('Σ'), literal('ü'), literal('Ü', true), literal('ñ'), literal('\u{1F600}'), literal('日本'), literal('needle'), literal(' '),
    regex('foo'), regex('fo+'), regex('\\bfoo\\b'), regex('\\w+'), regex('\\W+'), regex('\\d+'), regex('\\s+'), regex('\\S+'), regex('.'), regex('^.'), regex('.$'),
    regex('^$'), regex('a*'), regex('(?:)'), regex('\\b'), regex('foo(?=_)'), regex('(?<=\\$)\\d'), regex('(?<!f)oo'), regex('foo(?!1)'), regex('(\\w)\\1'),
    regex('(?<w>\\w+) \\k<w>'), regex('(ab)\\1'), regex('(a)(b)?'), regex('(\\d+)\\1'), regex('[a-z]+'), regex('[^a-z\\s]+'), regex('[\\w-]+'), regex('[ſk]', false),
    regex('[a-z]', false), regex('[A-Z]+', true), regex('[À-ÿ]+'), regex('é', false), regex('\\u00e9'), regex('\\x41'), regex('\\101'), regex('\\u{2}'), regex('\\cJ'),
    regex('\u{1F600}+'), regex('[\u{1F600}]'), regex('.{2}'), regex('\\uD83D'), regex('[\\uD800-\\uDBFF]'), regex('ς', false), regex('Σ+', false), regex('ﬀ'), regex('i̇'),
    regex('(a)|b'), regex('a|'), regex('a{2}'), regex('a{,2}'), regex('a{'), regex(']'), regex('}'), regex('\\8'), regex('\\k'), regex('[\\b]'), regex('\\/'),
    regex('(?<a>.)(?<b>.)'), regex('$'), regex('x$'), regex('\\r'), regex('\t'), regex('foo', false, true), regex('o+', true, true), regex('a|ab', false, true),
    // Invalid in JavaScript.
    regex('('), regex(')'), regex('['), regex('a**'), regex('*'), regex('\\'), regex('a{2,1}'), regex('[z-a]'), regex('(?<a>x)\\k<b>'), regex('(?<=a)+'),
    regex('\\b+'), regex('^*'), regex('(?<a>x)(?<a>y)'), regex('(?<1>x)'), regex('(?<a>x)[\\k]'), regex('(?<a'), literal(''),
];

const REPLACEMENTS = ['X', '$&$&', '[$1]', '$2-$1', '$<w>!', '$<nope>', '$$', '$0', '$10', '$01', '$', '$<', 'é\u{1F600}'];

const TOKENS = ['a', 'b', 'A', 's', 'S', 'ſ', 'k', 'K', 'K', 'é', 'É', 'ß', 'ẞ', 'ı', 'i', 'I', 'İ', 'σ', 'ς', 'Σ', 'ϴ', 'θ', 'Ω', 'Ω', 'Å', 'Å', 'µ', '\u{1F600}',
    '\\uD83D', '\\uDE00', '.', '\\w', '\\W', '\\d', '\\D', '\\s', '\\S', '\\b', '\\B', '^', '$', '*', '+', '?', '*?', '{2}', '{1,3}', '{,2}', '{', '}', ']', '[', '[^', '-', '|',
    '(', ')', '(?:', '(?=', '(?!', '(?<=', '(?<!', '(?<n>', '\\k<n>', '\\1', '\\2', '\\10', '\\0', '\\07', '\\101', '\\8', '\\x41', '\\x4', '\\u0041', '\\u00e9', '\\u{41}',
    '\\cA', '\\c1', '\\c', '\\-', '\\/', '\\.', '\\\\', '\\t', '\\v', '\\f', '\\q', '\\p{L}', ' ', '_', '0', '1', ',', ' ', '﻿', 'x'];
const TEXT_CHARS = ['a', 'b', 'A', 's', 'S', 'ſ', 'k', 'K', 'K', 'é', 'É', 'ß', 'ẞ', 'ı', 'i', 'I', 'İ', 'σ', 'ς', 'Σ', 'ϴ', 'θ', 'Ω', 'ω', 'Ω', 'Å', 'å', 'Å',
    'µ', 'Μ', '\u{1F600}', ' ', '_', '0', '1', '9', '\t', ' ', '﻿', '\u0001', '\u0008', '-', '.', '{', '}', '[', ']', '\\', '/', 'u', 'x', '\u0011', '!', '\r', '\n'];

function generatedCases(count: number): { query: Q; text: string }[] {
    const next = random(496);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
    const plain = TEXT_CHARS.filter((c) => !/[\\[\](){}.*+?^$|\r\n]/.test(c));
    const cases: { query: Q; text: string }[] = [];
    while (cases.length < count) {
        let pattern = '';
        const length = 1 + Math.floor(next() * 7);
        for (let k = 0; k < length; k++) {
            pattern += next() < 0.55 ? pick(plain) : pick(TOKENS);
        }
        if (/\(\?<n>[^]*\(\?<n>/.test(pattern)) {
            continue; // duplicate group names: their acceptance depends on the V8 version
        }
        let text = '';
        const size = Math.floor(next() * 40);
        for (let k = 0; k < size; k++) {
            text += pick(TEXT_CHARS);
        }
        cases.push({ query: { pattern, isRegex: next() < 0.85, matchCase: next() < 0.5, wholeWord: next() < 0.15 }, text });
    }
    return cases;
}

/** String.prototype.toWellFormed (ES2024, not in this project's lib): lone surrogates become U+FFFD. */
function wellFormed(text: string): string {
    return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

function searchCase(query: Q, text: string, replacement?: string): Record<string, unknown> {
    const full: SearchQuery = { ...query, include: '', exclude: '' };
    const compiled = compileQuery(full);
    if ('error' in compiled) {
        // V8's reason wording is not part of the contract; everything up to it is.
        const flags = query.matchCase ? 'g' : 'gi';
        const at = compiled.error.lastIndexOf(`/${flags}: `);
        return { query, text, error: at === -1 ? compiled.error : compiled.error.slice(0, at + flags.length + 3) };
    }
    const found = findInText(text, compiled.regex);
    // A preview can cut a surrogate pair in half (a match of `.` on an emoji, or the 40-unit cut
    // before it). The Rust core's JSON channel cannot carry a lone surrogate, so it sends U+FFFD,
    // which draws the same and keeps every offset; replaced text gets U+FFFD from Node's UTF-8
    // encoder anyway when it is written.
    const matches = found.matches.map((match) => ({ ...match, preview: wellFormed(match.preview) }));
    const result: Record<string, unknown> = { query, text, total: found.total, matches };
    if (replacement !== undefined) {
        const again = compileQuery(full);
        assert.ok(!('error' in again));
        result.replacement = replacement;
        const replaced = replaceInText(text, again.regex, replacement, query.isRegex);
        result.replaced = { text: wellFormed(replaced.text), count: replaced.count };
    }
    return result;
}

describe('Rust parity fixtures (#496)', () => {
    it('search: matches, previews, replacements and errors', () => {
        const cases: Record<string, unknown>[] = [];
        QUERIES.forEach((query, index) => {
            TEXTS.forEach((text, textIndex) => {
                const replacement = (index + textIndex) % 3 === 0 ? REPLACEMENTS[(index + textIndex) % REPLACEMENTS.length] : undefined;
                cases.push(searchCase(query, text, replacement));
            });
        });
        for (const [index, { query, text }] of generatedCases(1500).entries()) {
            cases.push(searchCase(query, text, index % 4 === 0 ? REPLACEMENTS[index % REPLACEMENTS.length] : undefined));
        }
        check('search.json', { cases });
    });

    it('search: JavaScript case canonicalization of every BMP unit', () => {
        // The specification's Canonicalize without `u`, through V8's own toUpperCase.
        const table: number[][] = [];
        for (let unit = 0; unit <= 0xffff; unit++) {
            const upper = String.fromCharCode(unit).toUpperCase();
            const canonical = upper.length === 1 && !(unit >= 128 && upper.charCodeAt(0) < 128) ? upper.charCodeAt(0) : unit;
            if (canonical !== unit) {
                table.push([unit, canonical]);
                const hex = (value: number): string => `\\u${value.toString(16).padStart(4, '0')}`;
                assert.ok(new RegExp(`^${hex(unit)}$`, 'i').test(String.fromCharCode(canonical)), `V8 folds ${hex(unit)}`);
            }
        }
        check('canonicalize.json', { table });
    });

    // -- .gitignore and globs ----------------------------------------------------------

    const PATHS: [string, boolean][] = [
        ['a.log', false], ['logs/a.log', false], ['keep.log', false], ['logs/keep.log', false], ['build', true], ['build', false], ['src/build', true],
        ['dist', true], ['dist/x.js', false], ['src/gen/a.js', false], ['src/gen/keep.js', false], ['src/gen', true], ['a/deep/b/c.ts', false], ['deep', true],
        ['docs/[weird].md', false], ['docs/w.md', false], ['sp ace ', false], ['sp ace', false], ['#hash', false], ['!bang', false], ['x.txt', false], ['\u{1F600}.txt', false],
        ['é.txt', false], ['e.txt', false], ['Ölfass.md', false], ['ölfass.md', false], ['a/b/c', false], ['a/x/b/c', false], ['README.md', false], ['readme.md', false],
        ['node_modules', true], ['.env', false], ['.env.local', false], ['foo/.env', false], ['abc', false], ['a\\b', false], ['a/b', true], ['c', false],
    ];
    const GITIGNORES = [
        '# comment\n\n*.log\n!keep.log\nbuild/\n/dist\nsrc/gen/*\n!src/gen/keep.js\n**/deep/**\ndocs/\\[weird\\].md\nsp\\ ace\\ \n\\#hash\n\\!bang\n',
        '?.txt\n[!a-z].txt\n*.[mM][dD]\n.env*\n!.env.local\na/**/c\n',
        'README.md   \nÖlfass.md\n\u{1F600}.txt\n﻿.env\n  \n\t# not a comment\n/\n!\nabc\\\n',
        'a\\b\n[\\w]bc\n[]a]\n[^a]bc\nc\r\n*\r\n!*.md\r\n',
        '[z-a]\n',
        '﻿*.log\n',
    ];
    const GLOBS = ['src', '*.md, docs', ' build/ , *.log ', 'src/**/c.ts', '**/deep', 'a/b', '[!a-z]*', '\u{1F600}*', '', ' , ', '[z-a]', 'é.txt,E.TXT'];

    it('.gitignore rules and include/exclude globs', () => {
        const gitignore = GITIGNORES.map((text) => {
            try {
                const rules = parseGitignore(text);
                return { text, ignored: PATHS.map(([relative, isDirectory]) => isIgnored(relative, isDirectory, rules)) };
            } catch (error) {
                return { text, error: String(error) };
            }
        });
        const globs = GLOBS.map((text) => {
            try {
                const rules = compileGlobs(text);
                return { text, matches: rules === null ? null : PATHS.map(([relative]) => pathMatches(relative, rules)) };
            } catch (error) {
                return { text, error: String(error) };
            }
        });
        check('ignore.json', { paths: PATHS, gitignore, globs });
    });

    // -- The explorer's natural sort ------------------------------------------------------

    const NAMES = ['file1', 'file2', 'file10', 'File2', 'file02', 'file002', 'a', 'A', 'á', 'Á', 'à', 'ä', 'b', 'é', 'e', 'E', 'ê', 'z', 'Z', 'ñ', 'n', 'N', 'o', 'ö', 'Ü',
        'u', 'ü', 'v', 'w', 'y', 'ß', 'ss', 'SS', 'æ', 'ae', 'ø', 'å', 'aa', 'ı', 'i', 'I', 'İ', 'ch', 'c', 'd', '_x', '-x', '.x', '.git', '.env', 'x.txt', 'x-txt', 'x_txt',
        'x txt', '10', '9', '٣', '3', '١٠', '²', '½', '\u{1F600}', '中文', '日本', '한국', 'Ωmega', 'ωmega', 'ǅ', 'dz', 'straße', 'strasse', 'a1b', 'a01b', 'a1.5', 'a1,5',
        'résumé', 'resume', 'Résumé', 'co-op', 'coop', 'a b', 'ab', '#a', '~a', '@a', '(a)', '[a]', 'x10y2', 'x10y10', 'x9y10', 'ğ', 'g', 'Ç', 'ş', 's', 'œ', 'oe',
        'ł', 'l', 'll', 'ĳ', 'ij', 'ƒ', 'f', 'đ', 'ð', 'þ', 'th', 'ж', 'е', 'ё', 'README.md', 'Readme.md', 'readme.md', 'index.ts', 'Index.test.ts', 'util10.ts', 'util2.ts'];
    const LOCALES = ['en-US', 'es-ES', 'sv-SE', 'de-DE', 'tr-TR', 'fr-FR', 'da-DK', 'pl-PL', 'is-IS', 'cs-CZ', 'ja-JP', 'zh-CN', 'zh-TW', 'ru-RU', 'pt-BR', 'fi-FI'];

    it('natural sort: Intl.Collator with the explorer options in each locale', () => {
        const orders: Record<string, string[]> = {};
        for (const locale of LOCALES) {
            const collator = new Intl.Collator(locale, NATURAL_SORT_OPTIONS);
            orders[locale] = NAMES.map((a) => NAMES.map((b) => {
                const order = collator.compare(a, b);
                return order < 0 ? '<' : order === 0 ? '=' : '>';
            }).join(''));
        }
        check('collation.json', { options: [NATURAL_SORT_OPTIONS], names: NAMES, locales: LOCALES, orders: LOCALES.map((locale) => orders[locale]) });
    });

    // -- A real folder: the explorer, quick open and renames --------------------------------

    const TREE_FILES = [
        'README.md', 'Readme.md', 'readme.md', 'e.txt', 'é.txt', 'E10.txt', 'e2.txt', 'file1.txt', 'file10.txt', 'File2.txt', 'file02.txt', '_underscore', '.dotfile',
        '.env', '.DS_Store', 'Ünïcode.md', 'uber.md', 'zeta', 'Zeta2', '10', '9', 'a b.txt', 'a-b.txt', 'a_b.txt', 'a.b.txt', 'debug.log', 'keep.log',
        'src/index.ts', 'src/Index.test.ts', 'src/util10.ts', 'src/util2.ts', 'src/gen/out.js', 'src/gen/keep.js', 'src/deep/nested/file.ts', 'build/out.js',
        'logs/a.log', 'logs/keep.log', 'node_modules/x/index.js', '.git/HEAD', 'docs/Ölfass.md', 'docs/oil.md', 'docs/[weird].md', 'docs/#hash.md', 'nested/.gitignore',
        'nested/a.ts', 'emoji/\u{1F600}.txt', 'emoji/x.txt', 'emoji/xy.txt',
    ];
    const TREE_GITIGNORE = '# root rules only (nested/.gitignore is not read)\nbuild/\n*.log\n!keep.log\n/src/gen/*\n!/src/gen/keep.js\ndocs/\\[weird\\].md\n**/deep/**\nemoji/?.txt\n';
    const FOLDERS = ['', 'src', 'src/gen', 'src/deep', 'docs', 'logs', 'nested', 'emoji', 'build'];

    /** False on a case-insensitive disk (macOS, Windows), where the tree cannot hold README.md and readme.md. */
    function caseSensitive(base: string): boolean {
        fs.writeFileSync(path.join(base, 'probe'), '');
        return !fs.existsSync(path.join(base, 'PROBE'));
    }

    it('a folder: the explorer listing, quick open and renames', { skip: !caseSensitive(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-parity-case-'))) && 'case-insensitive disk' }, async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-parity-tree-'));
        for (const file of TREE_FILES) {
            const absolute = path.join(root, ...file.split('/'));
            fs.mkdirSync(path.dirname(absolute), { recursive: true });
            fs.writeFileSync(absolute, file === 'nested/.gitignore' ? '*.ts\n' : '');
        }
        fs.writeFileSync(path.join(root, '.gitignore'), TREE_GITIGNORE);
        const workspace = await Workspace.open(root);
        const listings: unknown[] = [];
        for (const folder of FOLDERS) {
            listings.push({ folder, entries: (await workspace.listDirectory(folder)).map((entry) => [entry.name, entry.kind, entry.ignored]) });
        }
        // Quick open walks in the file system's order (fs.opendir), so the set is compared, not the order.
        const files = [...(await listWorkspaceFiles(root, parseGitignore(TREE_GITIGNORE))).files].sort();

        // Renames: a taken name is refused unless lstat calls it the same entry (dev and ino).
        fs.linkSync(path.join(root, 'zeta'), path.join(root, 'zeta-link'));
        const renames: unknown[] = [];
        for (const [from, to] of [['e.txt', 'e2.txt'], ['zeta', 'zeta-link'], ['e2.txt', 'E2.txt'], ['E2.txt', 'e2.txt'], ['missing', 'x'], ['10', '9']]) {
            try {
                renames.push({ from, to, path: await workspace.rename(from, to) });
            } catch (error) {
                renames.push({ from, to, error: error instanceof Error ? error.message.replace(root, '<root>') : String(error) });
            }
        }
        const after = (await workspace.listDirectory('')).map((entry) => entry.name);
        fs.rmSync(root, { recursive: true, force: true });
        check('tree.json', {
            locale: [new Intl.Collator(undefined, NATURAL_SORT_OPTIONS).resolvedOptions().locale],
            files: TREE_FILES, gitignore: [TREE_GITIGNORE], listings, quickOpen: files, renames, after,
        });
    });
});
