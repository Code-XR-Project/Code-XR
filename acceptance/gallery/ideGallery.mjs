// A visual gallery of the Code-XR IDE (epic #705): the real Tauri window on the
// demo lab, captured in the states a person sees most, in dark and light, so a
// visual change can be judged before/after from real pixels.
//
//   node acceptance/gallery/ideGallery.mjs --out <dir> [--theme dark|light|both] [--only name,name] [--size 1440x900]
//   names: trust, home, agents, chat, tools (with chat), editor, classic, palette, panel, views
//
// Names for --only: trust, home, chat, editor, classic, palette, panel, menu (explorer context
// menu), toast (an error toast), guide (Getting Started tab), tour (welcome card and a step),
// nosearch (Search with no results), scenenote (the scene header's XR note opened), views.
//
// Needs the IDE layer of the acceptance environment (tauri-driver, xvfb, a
// built IDE: npm run ide:build). No WebGL in the cloud container, so the XR
// scene pane renders empty.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DemoProject, scratchDir } from '../lib/project.mjs';
import { IdeDriver } from '../lib/ideDriver.mjs';
import { startMockModel } from '../fixtures/mockModel.mjs';
import { addLocalModel, answerPermission, clickEl, closeToasts, newChat, openFile, pressKeys, sendPrompt, setWindowSize, sleep, waitForAssistant } from '../lib/agentchatHelpers.mjs';

function arg(name, fallback) {
    const index = process.argv.indexOf(`--${name}`);
    return index > 0 ? process.argv[index + 1] : fallback;
}

const OUT = path.resolve(arg('out', 'output/gallery'));
const THEMES = arg('theme', 'both') === 'both' ? ['dark', 'light'] : [arg('theme')];
const ONLY = arg('only', '') ? new Set(arg('only').split(',')) : null;
const [WIDTH, HEIGHT] = arg('size', '1440x900').split('x').map(Number);
const wanted = (name) => !ONLY || ONLY.has(name);

const ANSWER = [
    'I looked at `backend/services/loans.py`. The overdue check runs one query per loan, which is why the page is slow.',
    '',
    '1. Fetch every open loan once with its due date.',
    '2. Compare against `today` in memory.',
    '',
    '```python',
    'def overdue_loans(loans, today):',
    '    return [loan for loan in loans if loan.due < today and not loan.returned]',
    '```',
    '',
    'Want me to apply it and run the tests?',
].join('\n');

async function shot(ide, theme, name) {
    const file = path.join(OUT, `${theme}-${name}.png`);
    await sleep(500);
    await ide.screenshot(file);
    console.log(`  ${file}`);
}

/** #720: runs a palette command by its title (the row whose label ends with it). */
async function runCommand(ide, title) {
    await ide.exec(() => { document.activeElement?.blur?.(); return true; });
    await ide.keys('F1');
    await sleep(400);
    const ran = await ide.exec((wanted) => {
        const input = document.querySelector('[data-testid="quick-input-field"]');
        if (!input) { return false; }
        input.value = `>${wanted}`;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const row = [...document.querySelectorAll('[data-testid="quick-input-list"] .quick-input-row')].find((node) => node.querySelector('.quick-input-label')?.textContent.trim().endsWith(wanted));
        row?.click();
        return !!row;
    }, title);
    if (!ran) { await pressKeys(ide, 'Escape'); }
    return ran;
}

/** #720: opens the explorer's context menu on its first file. */
async function openExplorerMenu(ide) {
    return ide.exec(() => {
        // Clicking the active view's item would hide the side bar: only when the tree is not on screen.
        if (!document.querySelector('[data-testid="explorer-tree"]')?.offsetParent) { document.querySelector('button[data-view="explorer"]')?.click(); }
        const row = [...document.querySelectorAll('[data-testid="explorer-tree"] [role="treeitem"]')].find((node) => node.offsetParent && node.getAttribute('aria-expanded') === null);
        if (!row) { return false; }
        const box = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 60, clientY: box.top + box.height / 2 }));
        return true;
    });
}

async function run(theme) {
    console.log(`theme ${theme}`);
    // WebKitGTK keeps localStorage outside the profile: start every theme from a clean window state.
    // (Parallel runs set XDG_DATA_HOME / XDG_CACHE_HOME apart; WebKitGTK follows them.)
    const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
    const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
    for (const dir of [dataHome, cacheHome]) { fs.rmSync(path.join(dir, 'org.codexr.ide'), { recursive: true, force: true }); }
    const project = new DemoProject(scratchDir('gallery'));
    const mock = await startMockModel({ script: [] });
    const settings = { 'workbench.colorTheme': theme, 'workbench.welcomeTour': false, 'workbench.startupAnimation': false };
    const ide = await IdeDriver.launch({ folder: project.root, settings });
    try {
        await setWindowSize(ide, WIDTH, HEIGHT);
        await sleep(1500);
        if (wanted('trust')) { await shot(ide, theme, '01-trust-prompt'); }
        await ide.trustFolder();
        await closeToasts(ide);
        await sleep(1500);
        if (wanted('home')) { await shot(ide, theme, '02-agent-home'); }
        const agentRef = await addLocalModel(ide, mock, { name: 'Mock coder' });
        await closeToasts(ide);
        // #719: two agent rows of the chats column opened (detail, actions).
        if (wanted('agents')) {
            await ide.exec(() => {
                for (const row of document.querySelectorAll('[data-testid="af-agents"] .af-agent')) {
                    if (/Claude Code|Mock coder/.test(row.textContent || '')) { row.querySelector('.af-agent-toggle')?.click(); }
                }
                return true;
            });
            await sleep(600);
            await shot(ide, theme, '02b-agents-open');
            await ide.exec(() => { document.querySelectorAll('.af-agent-toggle[aria-expanded="true"]').forEach((toggle) => toggle.click()); return true; });
        }
        if (wanted('chat')) {
            await newChat(ide, agentRef);
            await closeToasts(ide);
            await sleep(800);
            await shot(ide, theme, '03-chat-empty');
            mock.push({ text: ANSWER, chunkDelayMs: 5 });
            await sendPrompt(ide, 'Why is the overdue loans page slow?');
            await waitForAssistant(ide, /Want me to apply/);
            await closeToasts(ide);
            await sleep(800);
            await shot(ide, theme, '04-chat-answer');
            // #719: tool rows and a permission card waiting for an answer (needs `chat` too).
            if (wanted('tools')) {
                mock.push(
                    { text: 'Let me read the service first.', toolCalls: [{ name: 'read_file', arguments: { path: 'backend/services/loans.py' } }] },
                    { toolCalls: [{ name: 'write_file', arguments: { path: 'NOTES.md', content: '# Overdue loans\n\nOne query for every open loan.\n' } }] },
                    { text: 'Wrote the plan to `NOTES.md`.' },
                );
                await sendPrompt(ide, 'Write the plan down in NOTES.md');
                await ide.waitFor(() => !!document.querySelector('[data-testid="af-permission"]:not(.is-resolved) button:not(:disabled)'), { timeout: 30000, what: 'the permission request' });
                await closeToasts(ide);
                await sleep(800);
                await shot(ide, theme, '04b-chat-tools');
                await answerPermission(ide);
                await waitForAssistant(ide, /Wrote the plan/);
            }
        }
        if (wanted('review')) {
            // A turn that edits a file (with the permission prompt), then the Changes review and the Board.
            const file = 'backend/utils/dates.py';
            mock.push(
                { toolCalls: [{ name: 'edit_file', arguments: { path: file, old_string: '"""Date helpers."""', new_string: '"""Date helpers (reviewed)."""' } }] },
                { text: 'Updated the module docstring of `dates.py`.' },
            );
            await sendPrompt(ide, 'Update the docstring of dates.py');
            await ide.waitFor(() => !!document.querySelector('[data-testid="af-permission"]:not(.is-resolved) button:not(:disabled)'), { timeout: 30000, what: 'a permission request' });
            await sleep(600);
            await shot(ide, theme, '10-permission');
            await answerPermission(ide);
            await waitForAssistant(ide, /Updated the module docstring/);
            await closeToasts(ide);
            await ide.waitFor(() => [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-chat-changes"]')].some((b) => b.offsetParent && !b.hidden), { timeout: 30000, what: 'the Changes button' });
            await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-chat-changes"]', 'the Changes button');
            await ide.waitFor(() => !!document.querySelector('[data-testid="af-changes-list"] li'), { timeout: 15000, what: 'the Changes list' });
            await ide.exec(() => { document.querySelector('[data-testid="af-changes-list"] li')?.click(); return true; });
            await sleep(1500);
            await shot(ide, theme, '11-changes-review');
            const board = await ide.exec(() => { const b = document.querySelector('.af-board-button'); b?.click(); return !!b; });
            if (board) {
                await sleep(1500);
                await shot(ide, theme, '12-board');
            }
        }
        if (wanted('editor')) {
            await openFile(ide, 'backend/services/loans.py', { backToChats: false });
            await sleep(1200);
            await shot(ide, theme, '05-editor-explorer');
        }
        // #851: the scene header with its XR note opened from the info button.
        if (wanted('scenenote')) {
            await ide.exec(() => { document.querySelector('[data-testid="scene-xr-info"]')?.click(); return true; });
            await sleep(500);
            await shot(ide, theme, '05b-scene-xr-note');
            await ide.exec(() => { document.querySelector('[data-testid="scene-xr-info"]')?.click(); return true; });
        }
        if (wanted('classic')) {
            await ide.exec(() => {
                if (!document.querySelector('.af-mode-button[data-mode="classic"]')?.offsetParent) { document.querySelector('button[data-view="chats"]')?.click(); }
                document.querySelector('.af-mode-button[data-mode="classic"]')?.click();
                document.querySelector('button[data-view="explorer"]')?.click();
                return true;
            });
            await sleep(1000);
            await shot(ide, theme, '06-classic');
        }
        if (wanted('palette')) {
            await ide.exec(() => { document.activeElement?.blur?.(); return true; });
            await ide.keys('F1');
            await sleep(700);
            await shot(ide, theme, '07-command-palette');
            await pressKeys(ide, 'Escape');
        }
        if (wanted('panel')) {
            await ide.exec(() => { document.querySelector('button[data-view="search"]')?.click(); return true; });
            await runCommand(ide, 'Create New Terminal');
            await sleep(1500);
            await shot(ide, theme, '08-search-terminal');
        }
        if (wanted('menu')) {
            if (await openExplorerMenu(ide)) {
                await sleep(400);
                await shot(ide, theme, '10-context-menu');
                await pressKeys(ide, 'Escape');
            }
        }
        if (wanted('toast')) {
            // A real error toast: Ctrl+Enter in the commit box with an empty message (the button rests on a clean tree).
            await closeToasts(ide);
            await ide.exec(() => { document.querySelector('button[data-view="scm"]')?.click(); return true; });
            await sleep(600);
            await ide.exec(() => { document.querySelector('[data-testid="scm-message"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); return true; });
            await sleep(400);
            await shot(ide, theme, '11-error-toast');
            await closeToasts(ide);
        }
        if (wanted('guide')) {
            if (await runCommand(ide, 'Show Getting Started')) {
                await sleep(1000);
                await shot(ide, theme, '12-getting-started');
            }
        }
        if (wanted('tour')) {
            if (await runCommand(ide, 'Start the Guided Tour')) {
                await sleep(900);
                await shot(ide, theme, '13-tour-welcome');
                await ide.exec(() => { document.querySelector('[data-testid="tour-start"]')?.click(); return true; });
                await sleep(900);
                await shot(ide, theme, '14-tour-step');
                await pressKeys(ide, 'Escape');
                await sleep(300);
            }
        }
        if (wanted('settings')) {
            // Settings, Connectors and Keyboard Shortcuts (the settings work of the same night).
            await closeToasts(ide);
            for (const [title, name] of [['Open Settings', '16-settings'], ['Open Connectors', '17-connectors'], ['Open Keyboard Shortcuts', '18-keybindings']]) {
                if (await runCommand(ide, title)) {
                    await sleep(1200);
                    await shot(ide, theme, name);
                }
            }
        }
        if (wanted('nosearch')) {
            // Search with no results: the empty state of a side-bar view.
            await ide.exec(() => {
                if (!document.querySelector('[data-testid="search-query"]')?.offsetParent) { document.querySelector('button[data-view="search"]')?.click(); }
                const field = document.querySelector('[data-testid="search-query"]');
                field.value = 'zzqx-nothing-matches';
                field.dispatchEvent(new Event('input', { bubbles: true }));
                field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                return true;
            });
            await sleep(1500);
            await shot(ide, theme, '15-search-empty');
        }
        if (wanted('views')) {
            for (const view of ['scm', 'debug', 'codexr', 'extensions', 'agents']) {
                const ok = await ide.exec((v) => { const b = document.querySelector(`button[data-view="${v}"]`); if (b && b.getAttribute('aria-pressed') !== 'true') { b.click(); } return !!b; }, view);
                if (!ok) { continue; }
                await sleep(1000);
                await shot(ide, theme, `09-view-${view}`);
            }
        }
    } finally {
        await ide.close();
        await mock.close();
    }
}

fs.mkdirSync(OUT, { recursive: true });
for (const theme of THEMES) {
    await run(theme);
}
console.log('done');
