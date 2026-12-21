// #485 (R7: workspace and terminal served by the Rust core) and #496 (search,
// .gitignore and explorer order match the Electron build exactly).
//
// A folder made to trip the differences R7 recorded (accents, case, numbers,
// .gitignore negations and nested rules, look-around and backreferences,
// Unicode \w): the IDE window shows it through the Rust core, and the same
// folder goes through the TypeScript implementation the Electron build used
// (src/main/workspace, still in the tree), so each claim compares both.
// Then the explorer's file operations, the watcher, the trash, recent
// folders and the terminal (profiles, two shells, resize, kill on exit).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { scratchDir } from '../../lib/project.mjs';
import { checkPluginGate, clickElement, descendants, pressXKeys, typeInto, ideProcess, isAlive, runIdeUnitTests, sleep, TAURI_ROOT } from '../../lib/tauriHelpers.mjs';
import { Workspace } from '../../../apps/ide/src/main/workspace/workspace.ts';
import { compileQuery } from '../../../apps/ide/src/shared/searchText.ts';

const GITIGNORE = 'build/\n*.log\n!keep.log\n/src/gen/*\n!/src/gen/keep.js\n**/deep/**\n';
const FILES = {
    'a1.txt': 'one', 'a2.txt': 'two', 'a10.txt': 'ten', 'file02.txt': '', 'file2.txt': '', 'File3.txt': '',
    'B.txt': 'upper b', 'b.md': 'lower b', 'é.txt': 'e acute', 'e.txt': 'plain e', 'f.txt': '', 'z.txt': '', 'Zeta.txt': '',
    'ñu.txt': '', 'nu.txt': '', 'ou.txt': '', 'Ölfass.txt': '', 'oz.txt': '',
    'foobar.txt': 'foobar foobaz foo bar\nfoobarfoobar\n',
    'letters.txt': 'aa bb cd ee\nhello moon\n',
    'price.txt': 'USD100 EUR200 100USD\nUSD7\n',
    'unicode.txt': 'café naïve straße\nplain ascii words\n',
    'debug.log': 'foobar in an ignored log\n', 'keep.log': 'foobar in a kept log\n',
    'build/out.txt': 'foobar in an ignored folder\n',
    'src/gen/drop.js': 'foobar generated\n', 'src/gen/keep.js': 'foobar kept generated\n',
    'src/deep/x/y.txt': 'foobar deep\n', 'src/main.ts': 'const foobar = 1; // aa\n',
    'dir9/x.txt': '', 'dir10/x.txt': '', 'Dir2/x.txt': '',
};
const PATTERNS = [
    { label: 'look-ahead', pattern: 'foo(?=bar)' },
    { label: 'look-behind', pattern: '(?<=USD)\\d+' },
    { label: 'negative look-ahead', pattern: 'foo(?!bar)' },
    { label: 'backreference', pattern: '(\\w)\\1' },
    { label: 'ASCII \\w and \\b (JavaScript)', pattern: '\\b\\w+\\b' },
];

function makeFolder() {
    const root = path.join(scratchDir('tauri-ws'), 'parity-lab');
    for (const [rel, text] of Object.entries(FILES)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), text);
    }
    fs.writeFileSync(path.join(root, '.gitignore'), GITIGNORE);
    execFileSync('git', ['init', '-q'], { cwd: root });
    return root;
}

/** The TypeScript (Electron build) search over the folder: { path: total }. */
async function tsSearch(workspace, query) {
    const compiled = compileQuery(query);
    if ('error' in compiled) { return { error: compiled.error }; }
    const found = {};
    await workspace.search(query, compiled, (file, _matches, total) => { found[file] = total; }, new AbortController().signal);
    return found;
}

/** Right-clicks an explorer row and clicks an item of its menu; retried, because a redraw of the tree can swallow the first right-click. */
async function rowMenu(ide, rowPath, itemTestId) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
        await ide.exec((p) => { const row = document.querySelector(`[data-testid="explorer-tree"] [data-path="${p}"]`); if (!row) { return false; } row.scrollIntoView({ block: 'center' }); const box = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 20, clientY: box.top + 5, button: 2 })); return true; }, rowPath);
        const shown = await ide.waitFor((id) => document.querySelector(`[data-testid="${id}"]`), { args: [itemTestId], timeout: 3000, what: itemTestId }).catch(() => false);
        if (shown) { await clickElement(ide, `[data-testid="${itemTestId}"]`); return attempt + 1; }
        await sleep(1000);
    }
    throw new Error(`the explorer menu of ${rowPath} never showed ${itemTestId}`);
}

export default {
    id: 'ide-tauri-workspace',
    title: 'IDE on Tauri: explorer, quick open, search, file operations and terminal from the Rust core, as on Electron',
    layer: 'ide',
    issues: [485, 496],
    manual: [
        { name: 'Windows: a deleted file lands in the Recycle Bin; a case-only rename (readme.md -> README.md) works; PowerShell/cmd profiles start, resize and die with the app', why: 'Windows only; this run is Linux', issues: [485, 496] },
        { name: 'macOS: the same explorer order, search results and terminal (zsh) as on Linux', why: 'macOS only; CI runs the parity unit tests and cargo test there', issues: [485, 496] },
        { name: 'Typing in a terminal feels instant and colours look right', why: 'latency and colour are judged by eye', issues: [485] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const root = makeFolder();
        const home = scratchDir('tauri-ws-home');
        const ide = await context.shared('ide:tauri-workspace', async () => {
            const launched = await IdeDriver.launch({ folder: root, env: { XDG_DATA_HOME: path.join(home, 'data') } });
            return { ide: launched, close: () => launched.close() };
        }).then((s) => s.ide);
        const electron = await Workspace.open(root);

        // --- The explorer ---
        await ide.waitFor(() => document.querySelector('[data-testid="explorer-tree"] [role="treeitem"]'), { timeout: 60000, what: 'the explorer listing' });
        await clickElement(ide, '.activity-item[data-view="explorer"]');
        await ide.waitFor(() => document.querySelector('[data-testid="explorer-tree"] [role="treeitem"]')?.offsetParent, { timeout: 20000, what: 'the explorer on screen' });
        const shown = await ide.waitFor(() => {
            const rows = [...document.querySelectorAll('[data-testid="explorer-tree"] > li > [role="treeitem"]')];
            return rows.length > 20 ? rows.map((row) => ({ name: row.textContent.trim(), ignored: row.classList.contains('is-ignored') })) : null;
        }, { what: 'the root listing' });
        const tsRoot = (await electron.listDirectory('')).map((e) => ({ name: e.name, ignored: e.ignored }));
        await evidence.check('The explorer shows the same entries, in the same order, as the Electron build\'s implementation (accents folded, case, numbers, folders first)', () => {
            assert.deepEqual(shown.map((r) => r.name), tsRoot.map((r) => r.name));
            const names = shown.map((r) => r.name);
            assert.ok(names.indexOf('é.txt') < names.indexOf('f.txt'), 'é sorts with e, before f (accents folded)');
            assert.ok(names.indexOf('a2.txt') < names.indexOf('a10.txt'), 'numbers sort naturally');
            return names;
        }, { issues: [496, 485] });
        await evidence.check('Ignored entries are the same ones as on Electron and are shown dimmed', () => {
            assert.deepEqual(shown.filter((r) => r.ignored).map((r) => r.name), tsRoot.filter((r) => r.ignored).map((r) => r.name));
            assert.ok(shown.find((r) => r.name === 'debug.log')?.ignored && !shown.find((r) => r.name === 'keep.log')?.ignored, 'debug.log ignored, keep.log kept (negation)');
            return shown.filter((r) => r.ignored).map((r) => r.name);
        }, { issues: [496, 485] });
        await evidence.shot(ide.page(), 'explorer-order', 'The explorer on the parity folder: folders first (build/ dimmed as ignored, Dir2, dir9, dir10, src), then a1/a2/a10 in natural order, é.txt right after e.txt (accent folded), debug.log dimmed and keep.log not (negated rule)', { issues: [496, 485] });

        for (const folder of ['src', 'src/gen']) {
            await evidence.check(`Listing ${folder}/ through the core matches the Electron build (names, kinds, ignored flags)`, async () => {
                const rust = await ide.exec((f) => window.codexr.workspace.listDirectory(f).then((list) => list.map((e) => [e.name, e.kind, e.ignored])), folder);
                const ts = (await electron.listDirectory(folder)).map((e) => [e.name, e.kind, e.ignored]);
                assert.deepEqual(rust, ts);
                return rust;
            }, { issues: [496] });
        }
        await evidence.check('Quick Open\'s file list (Rust) holds the same files as the Electron build\'s: ignored ones left out, negations kept', async () => {
            const rust = await ide.exec(() => window.codexr.workspace.listFiles());
            const ts = await electron.listFiles();
            assert.deepEqual([...rust.files].sort(), [...ts.files].sort());
            assert.ok(rust.files.includes('keep.log') && rust.files.includes('src/gen/keep.js'));
            assert.ok(!rust.files.includes('debug.log') && !rust.files.includes('src/gen/drop.js') && !rust.files.some((f) => f.startsWith('build/') || f.includes('/deep/')));
            return [...rust.files].sort();
        }, { issues: [496, 485] });

        // --- Search, through the Search view ---
        await ide.exec(() => document.querySelector('.activity-item[data-view="search"]')?.click());
        await ide.waitFor(() => document.querySelector('[data-testid="search-query"]')?.offsetParent, { what: 'the Search view' });
        await ide.exec(() => { const regex = document.querySelector('[data-testid="search-regex"]'); if (regex.getAttribute('aria-pressed') !== 'true') { regex.click(); } return true; });
        let lookaheadShot = false;
        for (const { label, pattern } of PATTERNS) {
            const query = { pattern, isRegex: true, matchCase: false, wholeWord: false, include: '', exclude: '' };
            const expected = await tsSearch(electron, query);
            await ide.exec(() => { const field = document.querySelector('[data-testid="search-query"]'); field.value = ''; field.dispatchEvent(new Event('input', { bubbles: true })); field.focus(); return true; });
            await typeInto(ide, '[data-testid="search-query"]', pattern);
            const wanted = Object.keys(expected).sort();
            const view = await ide.waitFor((p, files) => {
                const summary = document.querySelector('[data-testid="search-summary"]')?.textContent ?? '';
                const field = document.querySelector('[data-testid="search-query"]');
                const shownFiles = [...document.querySelectorAll('[data-testid="search-results"] .search-file')].map((row) => row.getAttribute('data-path')).sort();
                if (field.value !== p || /Searching/i.test(summary) || JSON.stringify(shownFiles) !== JSON.stringify(files)) { return null; }
                return { summary, files: shownFiles };
            }, { args: [pattern, wanted], timeout: 20000, what: `the Search view to list ${wanted.length} files for ${pattern}` }).catch((error) => ({ error: error.message }));
            await sleep(400);
            const rust = await ide.exec((q) => new Promise((resolve) => {
                const id = 900000 + Math.floor(Math.random() * 1000);
                const found = {};
                const offResult = window.codexr.workspace.onSearchResult((e) => { if (e.searchId === id) { found[e.path] = e.total; } });
                const offDone = window.codexr.workspace.onSearchDone((e) => { if (e.searchId === id) { offResult(); offDone(); resolve(found); } });
                window.codexr.workspace.search(id, q).catch((error) => resolve({ error: String(error) }));
            }), query);
            await evidence.check(`Search ${label} \`${pattern}\`: the Search view lists the same files and match counts as the Electron build`, () => {
                assert.ok(!('error' in expected), `the Electron build accepts it: ${expected.error}`);
                assert.deepEqual(rust, expected);
                assert.ok(!view.error, view.error);
                assert.deepEqual(view.files, wanted);
                return { files: Object.keys(expected).length, matches: Object.values(expected).reduce((a, b) => a + b, 0), summary: view.summary };
            }, { issues: [496] });
            if (!lookaheadShot) {
                await ide.exec(() => { for (const row of document.querySelectorAll('[data-testid="search-results"] .search-file.is-collapsed')) { row.click(); } return true; });
                await evidence.shot(ide.page(), 'search-lookahead', 'The Search view with the regex foo(?=bar) (look-ahead, which plain Rust regex rejects): matches in the files a JavaScript search finds, none in debug.log, build/ or src/gen/drop.js', { issues: [496] });
                lookaheadShot = true;
            }
        }
        const unicode = await tsSearch(electron, { pattern: '\\b\\w+\\b', isRegex: true, matchCase: false, wholeWord: false, include: 'unicode.txt', exclude: '' });
        evidence.note(`\\b\\w+\\b in unicode.txt (Electron build): ${JSON.stringify(unicode)} matches; "café naïve straße" splits at the accented letters as JavaScript's ASCII \\w does.`);

        // --- File operations in the explorer ---
        await ide.exec(() => document.querySelector('.activity-item[data-view="explorer"]')?.click());
        // Up to three tries: an explorer refresh (the watcher, the first analysis) can drop an open name box before Enter lands.
        for (let attempt = 0; attempt < 3 && !fs.existsSync(path.join(root, 'made-in-ide.txt')); attempt += 1) {
            await clickElement(ide, '[data-testid="new-file"]');
            await ide.waitFor(() => document.querySelector('[data-testid="explorer-name-input"]'), { what: 'the name field' });
            // The name goes in as a value (WebKitWebDriver drops a key now and then on fast typing), then a real Enter.
            await ide.exec(() => { const input = document.querySelector('[data-testid="explorer-name-input"]'); input.value = 'made-in-ide.txt'; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); return true; });
            await typeInto(ide, '[data-testid="explorer-name-input"]', '\uE007').catch(() => {});
            await sleep(2000);
        }
        await evidence.check('New File in the explorer creates the file on disk and shows it', async () => {
            await ide.waitFor(() => document.querySelector('[data-testid="explorer-tree"] [data-path="made-in-ide.txt"]'), { what: 'the new row' });
            assert.ok(fs.existsSync(path.join(root, 'made-in-ide.txt')));
            return 'made-in-ide.txt';
        }, { issues: [485] });
        // Right-click > Rename (F2): the menu, because the new file opens in the editor and may take the keyboard focus.
        // Up to three tries: the explorer redraws its rows when the watcher or the analysis refreshes it, which can drop an open name box.
        for (let attempt = 0; attempt < 3 && !fs.existsSync(path.join(root, 'renamed.txt')); attempt += 1) {
            await sleep(1000);
            await rowMenu(ide, 'made-in-ide.txt', 'explorer-menu-rename');
            await ide.waitFor(() => document.querySelector('[data-testid="explorer-name-input"]'), { what: 'the rename field' });
            await ide.exec(() => { const input = document.querySelector('[data-testid="explorer-name-input"]'); input.value = 'renamed.txt'; input.dispatchEvent(new Event('input', { bubbles: true })); return true; });
            await typeInto(ide, '[data-testid="explorer-name-input"]', '\uE007');
            await sleep(1500);
            if (attempt > 0) { evidence.note(`Rename needed ${attempt + 1} tries (the name box was dropped by a redraw).`); }
        }
        await evidence.check('Rename (F2 in the explorer menu) renames it on disk and in the explorer', async () => {
            await ide.waitFor(() => document.querySelector('[data-testid="explorer-tree"] [data-path="renamed.txt"]') && !document.querySelector('[data-testid="explorer-tree"] [data-path="made-in-ide.txt"]'), { what: 'the renamed row' });
            assert.ok(fs.existsSync(path.join(root, 'renamed.txt')) && !fs.existsSync(path.join(root, 'made-in-ide.txt')));
        }, { issues: [485] });
        fs.writeFileSync(path.join(root, 'from-outside.txt'), 'written by another program\n');
        await evidence.check('A file written by another program appears in the explorer by itself (the core\'s watcher)', async () => {
            await ide.waitFor(() => document.querySelector('[data-testid="explorer-tree"] [data-path="from-outside.txt"]'), { timeout: 15000, what: 'the outside file' });
        }, { issues: [485] });
        fs.rmSync(path.join(root, 'a1.txt'));
        await evidence.check('A file deleted by another program leaves the explorer by itself', async () => {
            await ide.waitFor(() => !document.querySelector('[data-testid="explorer-tree"] [data-path="a1.txt"]'), { timeout: 15000, what: 'a1.txt to go' });
        }, { issues: [485] });
        // Right-click > Delete (the Delete key works too, but the editor may take the focus as the renamed file opens).
        await rowMenu(ide, 'renamed.txt', 'explorer-menu-delete');
        // The question is a native GTK message box (app.confirm, #554): it shows on the X display, outside the page.
        await sleep(1500);
        await evidence.shot(ide.screenTarget(), 'trash-confirm', 'Delete on a file asks first, in a native dialog: "Move renamed.txt to the trash?" with OK and Cancel', { issues: [485] });
        pressXKeys(ide.screen.display, ['Return']);
        await evidence.check('Delete moves the file to the trash (gone from the folder, present in the XDG trash), not a permanent delete', async () => {
            await ide.waitFor(() => !document.querySelector('[data-testid="explorer-tree"] [data-path="renamed.txt"]'), { timeout: 15000, what: 'the row to go' });
            assert.ok(!fs.existsSync(path.join(root, 'renamed.txt')));
            const trashes = [path.join(home, 'data', 'Trash', 'files'), ...['/tmp', os.tmpdir()].map((top) => path.join(top, `.Trash-${process.getuid()}`, 'files'))];
            const where = trashes.find((dir) => fs.existsSync(dir) && fs.readdirSync(dir).some((name) => name.startsWith('renamed')));
            assert.ok(where, `renamed.txt in one of ${trashes.join(', ')}`);
            return where;
        }, { issues: [485] });
        await evidence.check('The folder is recorded in the recent folders the core keeps', async () => {
            const recent = await ide.exec(() => window.codexr.workspace.recentFolders());
            const list = JSON.stringify(recent);
            assert.ok(list.includes(root), list.slice(0, 300));
            assert.ok(fs.existsSync(path.join(ide.userData, 'recent-folders.json')));
            return recent;
        }, { issues: [485] });

        // --- The terminal ---
        const profiles = await ide.exec(() => window.codexr.terminal.profiles());
        await evidence.check('Shell profiles are detected on this machine', () => {
            assert.ok(profiles.profiles?.length >= 1, JSON.stringify(profiles));
            return profiles.profiles.map((p) => p.name ?? p.id);
        }, { issues: [485] });
        await ide.exec(() => { document.querySelector('.workbench')?.focus(); document.body.focus(); return true; });
        // Ctrl+` is a menu accelerator, which GTK handles before the page: pressed on the real X display.
        pressXKeys(ide.screen.display, ['Control_L+grave'], { pointer: [700, 300] });
        const lines = () => [...document.querySelectorAll('.terminal-host:not([hidden]) .xterm-rows > div')].map((row) => row.textContent.replace(/\u00a0/g, ' ').trimEnd());
        await ide.waitFor(() => document.querySelector('.terminal-host:not([hidden]) .xterm-helper-textarea') && document.querySelector('.terminal-tab[aria-selected="true"]'), { timeout: 30000, what: 'a terminal' });
        await sleep(1500);
        await typeInto(ide, '.terminal-host:not([hidden]) .xterm-helper-textarea', 'echo first-$((20+22)); echo pid=$$; stty size\uE007');
        const first = await ide.waitFor(new Function(`return (${lines.toString()})().join('\\n').match(/pid=(\\d+)[\\s\\S]*?\\n(\\d+) (\\d+)/)?.slice(1);`), { timeout: 15000, what: 'the first terminal\'s output' });
        await evidence.check('Ctrl+` opens a terminal; typed commands run and their output is drawn', async () => {
            const text = (await ide.exec(new Function(`return (${lines.toString()})().join('\\n');`))) ?? '';
            assert.match(text, /first-42/);
            return { shellPid: first[0], size: `${first[1]}x${first[2]}` };
        }, { issues: [485] });
        await clickElement(ide, '[data-testid="terminal-maximize"]');
        await sleep(1200);
        await typeInto(ide, '.terminal-host:not([hidden]) .xterm-helper-textarea', 'clear; stty size\uE007');
        const resized = await ide.waitFor(new Function(`const rows = (${lines.toString()})(); const m = rows.join('\\n').match(/\\n?(\\d+) (\\d+)\\s*$/m) || rows.map((r) => r.match(/^(\\d+) (\\d+)$/)).find(Boolean); return m && Number(m[1]) !== ${Number(first[1])} ? [m[1], m[2]] : null;`), { timeout: 15000, what: 'the new size' }).catch(() => null);
        await evidence.check('Maximizing the panel resizes the pty: the shell sees more rows', () => {
            assert.ok(resized, 'stty size changed');
            assert.ok(Number(resized[0]) > Number(first[1]), `${first[1]} -> ${resized[0]} rows`);
            return { before: `${first[1]}x${first[2]}`, after: `${resized[0]}x${resized[1]}` };
        }, { issues: [485] });
        await evidence.shot(ide.page(), 'terminal-maximized', 'The terminal maximized: stty size reports the new, taller size', { issues: [485] });
        await clickElement(ide, '[data-testid="terminal-new"]');
        await ide.waitFor(() => document.querySelectorAll('.terminal-tab').length >= 2, { timeout: 20000, what: 'a second terminal' });
        await sleep(1500);
        await typeInto(ide, '.terminal-host:not([hidden]) .xterm-helper-textarea', 'echo second pid=$$\uE007');
        const secondPid = await ide.waitFor(new Function(`return (${lines.toString()})().join('\\n').match(/second pid=(\\d+)/)?.[1];`), { timeout: 15000, what: 'the second terminal\'s pid' });
        await evidence.check('A second terminal is an independent shell (its own process)', () => {
            assert.notEqual(secondPid, first[0]);
            assert.ok(isAlive(Number(first[0])) && isAlive(Number(secondPid)));
            return { first: first[0], second: secondPid };
        }, { issues: [485] });

        await evidence.check('Rust unit tests exist for fs, watcher, search, trash, recent folders and the terminal; the TypeScript parity test runs both sides\' fixtures', async () => {
            const counts = {};
            for (const file of ['workspace.rs', 'watcher.rs', 'search.rs', 'recent.rs', 'terminal.rs', 'ignore_rules.rs', 'collation.rs', 'jsregex.rs', 'parity.rs']) {
                counts[file] = (fs.readFileSync(path.join(TAURI_ROOT, 'src', file), 'utf8').match(/#\[test\]/g) ?? []).length;
                assert.ok(counts[file] > 0, `${file} has tests`);
            }
            const parity = await runIdeUnitTests(['rustParity', 'tauriNative', 'workspace', 'search', 'ignoreRules']);
            assert.equal(parity.code, 0, parity.out);
            return { rust: counts, ts: `${parity.pass}/${parity.tests}` };
        }, { issues: [485, 496] });

        // Kill on exit: closing the IDE ends both shells.
        const me = ideProcess(ide);
        const shells = [Number(first[0]), Number(secondPid)];
        await evidence.check('Closing the IDE kills its shells (no orphaned pty processes)', async () => {
            assert.ok(me && descendants(me.pid).some((p) => shells.includes(p.pid)), 'the shells are children of the IDE');
            await ide.request('DELETE', ide.session('/window')).catch(() => {});
            const until = Date.now() + 15000;
            while (shells.some(isAlive) && Date.now() < until) { await sleep(250); }
            assert.deepEqual(shells.filter(isAlive), []);
            return shells;
        }, { issues: [485] });
        await checkPluginGate(evidence, [485, 496]);
    },
};
