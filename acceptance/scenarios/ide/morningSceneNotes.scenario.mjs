// #591 (D7, morning 12-Dec, epic #941): notes on scene nodes sent to the agent
// with the next message. The IDE opens the demo lab and its scene; a building
// (a file) and a district (a folder) get a note through the scene's own card
// ("Add note", the note box), here in the same scene opened in Chromium on the
// IDE's local server (a page on this machine: its notes go over the room to
// the window holding the node, as the IDE's own pane sends them through its
// scene bridge). The notes show as chips in the active chat's composer, the
// noted file carries a marker in the scene, and on send a scripted ACP agent
// (acceptance/lib/sceneNotesAgent.mjs) receives one text block with each
// node's path, its metrics as the card showed them and the note.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ideLayerUnavailable } from './ideSession.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { setWindowSize } from '../../lib/agentchatHelpers.mjs';
import { CRASH_HOOK, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady } from '../../lib/overnightHelpers.mjs';

const AGENT = path.join(path.dirname(CRASH_HOOK), 'sceneNotesAgent.mjs');
const FILE = 'backend/services/loans.py';
const FOLDER = 'backend/services';
const FILE_NOTE = 'Why is the loan logic so branchy? Split it if it helps.';
const FOLDER_NOTE = 'Is this the right place for the payment services?';
const CHIP = '[data-testid="agents-scene-note-chip"]';

function unitTests(names) {
    const files = names.map((name) => path.join('apps', 'ide', 'test', `${name}.test.ts`));
    const result = spawnSync(process.execPath, [
        '--import', pathToFileURL(path.join(REPO_ROOT, 'apps', 'ide', 'scripts', 'testCoreAlias.mjs')).href,
        '--test', '--test-reporter=tap', '--experimental-strip-types', '--no-warnings', ...files,
    ], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NODE_OPTIONS: '' } });
    const count = (label) => Number(new RegExp(`^# ${label} (\\d+)`, 'm').exec(result.stdout)?.[1] ?? NaN);
    assert.equal(result.status, 0, result.stdout.slice(-1500));
    assert.ok(count('pass') > 0 && count('fail') === 0, result.stdout.slice(-800));
    return { pass: count('pass'), files };
}

/** Pins the card of the chart element for `relative` (a file's building or a folder's district) with a real DOM click, then presses its Add note. */
async function addNoteThroughCard(page, relative, kind, note) {
    const found = await page.evaluate(({ wanted, kind }) => {
        const chart = document.getElementById('chart');
        const elements = [...chart.querySelectorAll('*')];
        const tail = (value) => String(value || '').replace(/\\/g, '/');
        const element = elements.find((node) => {
            const raw = node.babiaRawData;
            if (!raw) { return false; }
            if (kind === 'file') { return !Array.isArray(raw.children) && tail(raw.filePath).endsWith(`/${wanted}`); }
            return Array.isArray(raw.children) && tail(raw.uid).endsWith(wanted);
        });
        if (!element) { return null; }
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const cards = window.CodeXRDrillDownRuntime.getState().cards;
        const button = [...document.querySelectorAll('[data-codexr-role="drill-down action add-note"]')].at(-1);
        if (!button) { return { cards, button: false }; }
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return { cards, button: true };
    }, { wanted: relative, kind });
    assert.ok(found?.button, `no Add note on the card of ${relative}: ${JSON.stringify(found)}`);
    await page.waitForSelector('#codexr-scene-note-editor textarea', { timeout: 20000 });
    await page.fill('#codexr-scene-note-editor textarea', note);
    return found;
}

export default {
    id: 'ide-morning-scene-notes',
    title: 'IDE: a note on a scene building or district becomes a chip in the active chat and reaches the agent with the next message',
    layer: 'ide',
    issues: [591],
    manual: [
        { name: 'Add note from the IDE\'s own scene pane (click a building, Add note, type, Add note)', why: 'WebDriver reaches the main webview only; the pane\'s path (CodeXRHostBridge.addSceneNote) is unit-tested, the run drives the same runtime in Chromium on the same server', issues: [591] },
        { name: 'Add note with a controller ray inside a headset (the note goes without text)', why: 'no headset in the container', issues: [591] },
        { name: 'VS Code: Add note in a scene, then "Code-XR: Copy Scene Notes as Prompt"', why: 'the extension command is unit-tested here, not driven in a VS Code window', issues: [591] },
        { name: 'Taste: the chips, the note box and the markers in light and dark themes', why: 'a judgement, not a check', issues: [591] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-scene-notes-')), 'agent.log');
        const { ide } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
        const browser = await launchChromium();
        try {
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));

            await ide.exec((node, script, file) => {
                window.__acceptanceAgent = null;
                window.codexr.agentSessions.saveCustomAgent({ name: 'Scene notes agent', command: node, args: [script, file], description: 'Acceptance: logs what it receives' })
                    .then((agent) => { window.__acceptanceAgent = agent; }, (error) => { window.__acceptanceAgent = { error: String(error) }; });
                return true;
            }, process.execPath, AGENT, log);
            let dialog;
            for (let i = 0; i < 40 && !(dialog = dialogWindows(ide).find((window) => window.name === 'Add coding agent')); i += 1) { await sleep(250); }
            assert.ok(dialog, 'no consent dialog');
            clickInWindow(ide, dialog.id, 0.25, 16);
            const agent = await ide.waitFor(() => window.__acceptanceAgent, { timeout: 10000, what: 'the saved agent' });
            assert.ok(agent.ref, JSON.stringify(agent));
            await ide.exec((ref) => window.codexr.agentSessions.create(ref), agent.ref);
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-session"]')), { timeout: 10000, what: 'the chat in the list' });
            await ide.exec(() => document.querySelector('[data-testid="af-session"]').click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-input"]')?.offsetParent), { timeout: 10000, what: 'the chat composer' });

            const address = await ide.waitFor(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim() || null, { timeout: 60000, what: 'the scene address' });
            const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
            // The table and the cards over it, larger than the whole room (for the evidence only).
            const tableShot = { screenshot: ({ path: file }) => page.screenshot({ path: file, clip: { x: 300, y: 220, width: 680, height: 360 } }) };
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'single'
                && [...(document.getElementById('chart')?.querySelectorAll('*') ?? [])].some((node) => node.babiaRawData) && window.CodeXRDrillDownRuntime?.getState?.().entity, undefined, { timeout: 120000 });
            await page.waitForTimeout(2000);

            const fileCard = await addNoteThroughCard(page, FILE, 'file', FILE_NOTE);
            evidence.note(`Pinned card: ${JSON.stringify(fileCard.cards.at(-1))}`);
            await evidence.check('#591: a building\'s pinned card offers Add note, which opens the note box on a desktop', async () => {
                const box = await page.evaluate(() => document.getElementById('codexr-scene-note-editor')?.innerText.replace(/\s+/g, ' ').trim());
                assert.match(box ?? '', new RegExp(`Note on ${FILE.replace(/\./g, '\\.')}`));
                return box;
            }, { issues: [591] });
            await evidence.shot(page, 'scene-note-box', 'The scene (Chromium on the IDE\'s local server): the pinned card of loans.py with Add note, and the note box', { issues: [591] });
            await evidence.shot(tableShot, 'scene-card', 'Closer: the pinned card of loans.py, its metrics and the Add note button on its second row', { issues: [591] });
            await page.click('#codexr-scene-note-editor button:has-text("Add note")');
            await addNoteThroughCard(page, FOLDER, 'folder', FOLDER_NOTE);
            await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');

            const chips = await ide.waitFor((selector) => {
                const nodes = [...document.querySelectorAll(selector)];
                return nodes.length >= 2 ? nodes.map((node) => ({ text: node.innerText.replace(/\s+/g, ' ').trim(), title: node.title })) : null;
            }, { timeout: 20000, what: 'two scene note chips', args: [CHIP] });
            await evidence.check('#591: both notes show as removable chips in the active chat\'s composer', () => {
                assert.equal(chips.length, 2, JSON.stringify(chips));
                assert.match(chips[0].text, /Note: backend\/services\/loans\.py/);
                assert.match(chips[0].title, /branchy/);
                assert.match(chips[1].text, /Note: backend\/services(?!\/)/);
                return chips;
            }, { issues: [591] });
            const markers = await page.waitForFunction(() => document.querySelectorAll('[data-codexr-role="scene-note marker"]').length, undefined, { timeout: 10000 }).then((handle) => handle.jsonValue()).catch(() => 0);
            await evidence.check('#591: the noted file carries a marker in the scene; the folder does not', () => {
                assert.equal(markers, 1);
                return markers;
            }, { issues: [591] });
            await evidence.shot(tableShot, 'scene-note-marker', 'The marker over loans.py in the scene while its note waits to be sent', { issues: [591] });
            await ide.exec(() => document.querySelector('[data-testid="af-input"]')?.focus());
            // The X pointer away from anything with a tooltip (it rests where the consent dialog was clicked).
            spawnSync('xdotool', ['mousemove', '600', '300'], { env: { ...process.env, DISPLAY: ide.screen.display } });
            await sleep(400);
            await evidence.shot(ide.screenTarget(), 'ide-chips-dark', 'The IDE window (dark): two scene note chips in the chat composer, the scene pane beside it', { issues: [591] });
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'light'));
            await sleep(1500);
            await evidence.shot(ide.screenTarget(), 'ide-chips-light', 'The same in the light theme', { issues: [591] });
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'dark'));
            await sleep(1000);

            await ide.exec(() => {
                const input = document.querySelector('[data-testid="af-input"]');
                input.value = 'Look at what I pinned in the scene.';
                input.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('[data-testid="af-send"]').click();
                return true;
            });
            const blocks = await (async () => {
                for (let i = 0; i < 80; i += 1) {
                    if (fs.existsSync(log) && fs.readFileSync(log, 'utf8').trim()) { return JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]); }
                    await sleep(250);
                }
                return null;
            })();
            evidence.note(`The agent received: ${JSON.stringify(blocks)}`);
            await evidence.check('#591: the agent receives the message, then one block with each node\'s path, metrics and note', () => {
                assert.ok(blocks, 'the agent received nothing');
                assert.equal(blocks[0].text, 'Look at what I pinned in the scene.');
                const notes = blocks.find((block) => block.type === 'text' && /pinned on the Code-XR scene/.test(block.text));
                assert.ok(notes, JSON.stringify(blocks));
                assert.match(notes.text, /1\. File `backend\/services\/loans\.py`\n {3}Metrics: [^\n]*\(height\): \d/);
                assert.match(notes.text, /Note: Why is the loan logic so branchy\? Split it if it helps\./);
                assert.match(notes.text, /2\. Folder `backend\/services`\n {3}Metrics: files: \d+/);
                assert.match(notes.text, /Note: Is this the right place for the payment services\?/);
                return notes.text;
            }, { issues: [591] });
            await ide.waitFor(() => /Got the scene notes/.test(document.querySelector('[data-testid="af-chat"]')?.innerText || ''), { timeout: 20000, what: 'the agent\'s answer' });
            await evidence.check('#591: once sent the chips leave the composer, the message lists the notes, and the marker leaves the scene', async () => {
                const after = await ide.exec((selector) => ({
                    chips: document.querySelectorAll(`[data-testid="af-composer"] ${selector}, .af-composer ${selector}`).length,
                    message: [...document.querySelectorAll('[data-testid="af-user"] .chat-chip')].map((node) => node.textContent.trim()),
                }), CHIP);
                assert.equal(after.chips, 0);
                assert.deepEqual(after.message, ['Note: backend/services/loans.py', 'Note: backend/services']);
                const left = await page.waitForFunction(() => document.querySelectorAll('[data-codexr-role="scene-note marker"]').length === 0, undefined, { timeout: 10000 }).then(() => 0).catch(() => -1);
                assert.equal(left, 0, 'the marker stayed');
                return after;
            }, { issues: [591] });
            await evidence.shot(ide.screenTarget(), 'ide-sent', 'The IDE window after sending: the message with its two note labels and the agent\'s answer', { issues: [591] });
            await evidence.check('Unit tests of the IDE side pass', () => unitTests(['sceneNotes']));
        } finally {
            await browser.close().catch(() => undefined);
            await ide.close();
        }
    },
};
