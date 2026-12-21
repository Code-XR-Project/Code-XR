// #949 (M9, morning 12-Dec, epic #941): a local preview tab with an element
// picker that sends to the chat. A tiny web app runs on a loopback port
// (acceptance/lib/previewTestServer.mjs) and its address is printed in an IDE
// terminal; the preview tab offers it, opens it beside the chat, refuses a
// link to another site, and in Pick element mode outlines the element under
// the real X pointer; a real click puts the element in the chat's composer as
// a chip with its screenshot, and on send a scripted ACP agent
// (acceptance/lib/previewPickAgent.mjs) receives the element as one text block
// (selector, tag, text, attributes, box, page) plus the screenshot. The page's
// own self-test reports what it can reach of the IDE: nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ideLayerUnavailable } from './ideSession.mjs';
import { typeInto } from '../../lib/tauriHelpers.mjs';
import { clickEl, runCommand, runUnitTests, setWindowSize } from '../../lib/agentchatHelpers.mjs';
import { CRASH_HOOK, clickInWindow, dialogWindows, ideWindowId, launchIsolated, skipLaunchAnimation, sleep } from '../../lib/overnightHelpers.mjs';
import { startPreviewTestServer } from '../../lib/previewTestServer.mjs';

const AGENT = path.join(path.dirname(CRASH_HOOK), 'previewPickAgent.mjs');
const CHIP = '[data-testid="agents-page-element-chip"]';
/** The centre of Save loan, and of the docs link, in the page (previewTestServer.mjs places them). */
const SAVE = { x: 237, y: 249 };
const DOCS = { x: 70, y: 330 };

function xdo(ide, ...args) {
    return spawnSync('xdotool', args, { env: { ...process.env, DISPLAY: ide.screen.display }, encoding: 'utf8' });
}

/** Moves the real pointer to `point` of the preview's page (its slot in the window), and clicks when asked. */
async function pointInPreview(ide, point, click = false) {
    const slot = await ide.exec(() => {
        const node = [...document.querySelectorAll('[data-testid="preview-slot"]')].find((candidate) => candidate.getClientRects().length > 0);
        const rect = node?.getBoundingClientRect();
        // The page starts under the window's native menu bar: the X window's origin is above the webview's.
        return rect ? { x: rect.left, y: rect.top + Math.max(0, window.outerHeight - window.innerHeight) } : null;
    });
    assert.ok(slot, 'no preview slot on screen');
    const id = ideWindowId(ide);
    xdo(ide, 'mousemove', '--window', id, '--sync', String(Math.round(slot.x + point.x)), String(Math.round(slot.y + point.y)));
    await sleep(300);
    if (click) {
        xdo(ide, 'click', '1');
    }
}

async function runInTerminal(ide, command) {
    await clickEl(ide, '[data-testid="problems-status"]', 'the Problems count');
    await ide.waitFor(() => Boolean(document.querySelector('[data-testid="panel-tab-terminal"]')?.offsetParent), { timeout: 10000, what: 'the panel' });
    await clickEl(ide, '[data-testid="panel-tab-terminal"]', 'the Terminal tab');
    const hasTab = await ide.waitFor(() => document.querySelectorAll('[data-testid="terminal-tabs"] [role="tab"]').length > 0, { timeout: 8000, what: 'a terminal tab' }).catch(() => false);
    if (!hasTab) {
        await clickEl(ide, '[data-testid="terminal-new"]', 'New terminal');
        await ide.waitFor(() => document.querySelectorAll('[data-testid="terminal-tabs"] [role="tab"]').length > 0, { timeout: 15000, what: 'the new terminal' });
    }
    await ide.waitFor(() => !!document.querySelector('.terminal-host:not([hidden]) .xterm-helper-textarea'), { timeout: 30000, what: 'the terminal input' });
    await sleep(1500);
    await typeInto(ide, '.terminal-host:not([hidden]) .xterm-helper-textarea', `${command}`);
}

export default {
    id: 'ide-morning-local-preview',
    title: 'IDE: a local preview tab opens a dev server, refuses other sites, and its element picker puts the clicked element in the chat for the agent',
    layer: 'ide',
    issues: [949],
    manual: [
        { name: 'Windows (WebView2) and macOS (WKWebView): open a preview, pick an element; the chip comes without a screenshot there', why: 'the container runs Linux only; the snapshot is WebKitGTK-only (documented)', issues: [949] },
        { name: 'VS Code: "Code-XR: Open Local Preview with Element Picker", pick an element, paste the copied prompt', why: 'the extension\'s proxy and prompt are unit-tested here, not driven in a VS Code window', issues: [949] },
        { name: 'Taste: the preview toolbar, the outline over the page and the chip in light and dark themes', why: 'a judgement, not a check', issues: [949] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-preview-')), 'agent.log');
        const app = await startPreviewTestServer();
        const { ide } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
        try {
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));

            await ide.exec((node, script, file) => {
                window.__acceptanceAgent = null;
                window.codexr.agentSessions.saveCustomAgent({ name: 'Preview pick agent', command: node, args: [script, file], description: 'Acceptance: logs what it receives' })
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

            // The dev server announces itself in a terminal, as `npm run dev` does.
            await runInTerminal(ide, `echo "  VITE ready.  Local:   ${app.url}"`);
            await sleep(1000);
            // The scene pane closes: the chat stays on the left, the preview opens in a group of its own on the right.
            await ide.exec(() => { document.querySelector('[aria-label="Close the scene"]')?.click(); return true; });
            await sleep(800);
            await runCommand(ide, 'Split Editor Right');
            await runCommand(ide, 'Open Local Preview');
            const offered = await ide.waitFor(() => {
                const buttons = [...document.querySelectorAll('[data-testid="preview-suggestion"]')].filter((node) => node.getClientRects().length > 0);
                return buttons.length ? buttons.map((node) => node.textContent.trim()) : null;
            }, { timeout: 15000, what: 'the dev servers offered' });
            await evidence.check('#949: a new Preview tab offers the dev server printed in the IDE\'s terminal', () => {
                assert.ok(offered.includes(`http://localhost:${app.port}`), JSON.stringify(offered));
                return offered;
            }, { issues: [949] });
            await evidence.shot(ide.screenTarget(), 'preview-empty', 'A new Preview tab: the address bar and the dev server found in the terminal', { issues: [949] });

            await evidence.check('#949: an address that is not on this computer is refused with a message', async () => {
                await ide.exec(() => {
                    const input = [...document.querySelectorAll('[data-testid="preview-address"]')].find((node) => node.getClientRects().length > 0);
                    input.value = 'example.org';
                    input.form.requestSubmit();
                    return true;
                });
                const notice = await ide.waitFor(() => [...document.querySelectorAll('[data-testid="preview-notice"]')].find((node) => !node.hidden)?.textContent || null, { timeout: 5000, what: 'the refusal' });
                assert.match(notice, /Only pages on this computer/);
                return notice;
            }, { issues: [949] });

            await clickEl(ide, '[data-testid="preview-suggestion"]', 'the offered dev server');
            const report = await (async () => {
                for (let i = 0; i < 80 && app.reports.length === 0; i += 1) { await sleep(250); }
                return app.reports[0] ?? null;
            })();
            await sleep(1500);
            await evidence.check('#949: the preview shows the page with the address bar on its URL and the tab named after its host', async () => {
                const state = await ide.exec(() => ({
                    address: [...document.querySelectorAll('[data-testid="preview-address"]')].find((node) => node.getClientRects().length > 0)?.value,
                    tab: [...document.querySelectorAll('[data-testid="editor-tabs"] [role="tab"]')].map((node) => node.textContent.trim()),
                }));
                assert.equal(state.address, app.url);
                assert.ok(state.tab.some((title) => title.includes(`Preview: localhost:${app.port}`)), JSON.stringify(state.tab));
                return state;
            }, { issues: [949] });
            evidence.note(`The page's self-test: ${JSON.stringify(report)}`);
            await evidence.check('#949: the page is isolated: no window.codexr, no scene bridge, the app\'s and the scene\'s commands and the opener refused', () => {
                assert.ok(report, 'the page never reported');
                assert.equal(report.codexr, 'undefined');
                assert.equal(report.hostBridge, 'undefined');
                assert.match(report.ipc, /^refused/);
                assert.match(report.scene, /^refused/);
                assert.match(report.opener, /^refused/);
                return report;
            }, { issues: [949] });
            await evidence.check('#949: a pick the page forges while the person did not ask for one reaches no chat', async () => {
                const chips = await ide.exec((selector) => document.querySelectorAll(selector).length, CHIP);
                assert.equal(chips, 0);
                return { forgedPick: report.forgedPick, chips };
            }, { issues: [949] });
            await evidence.shot(ide.screenTarget(), 'preview-page', 'The page of the local dev server in the Preview tab, the chat beside it', { issues: [949] });

            await pointInPreview(ide, DOCS, true);
            await evidence.check('#949: a link to a site that is not on this computer is blocked, and the tab says so', async () => {
                const notice = await ide.waitFor(() => [...document.querySelectorAll('[data-testid="preview-notice"]')].find((node) => !node.hidden && /blocked/.test(node.textContent))?.textContent || null, { timeout: 8000, what: 'the blocked notice' });
                assert.match(notice, /example\.org/);
                return notice;
            }, { issues: [949] });

            await evidence.check('#949: Pick element arms the picker; Esc leaves the mode', async () => {
                await clickEl(ide, '[data-testid="preview-pick"]', 'Pick element');
                const armed = await ide.waitFor(() => document.querySelector('[data-testid="preview-pick"]')?.getAttribute('aria-pressed') === 'true', { timeout: 3000, what: 'the pressed button' });
                await ide.keys('');
                const left = await ide.waitFor(() => document.querySelector('[data-testid="preview-pick"]')?.getAttribute('aria-pressed') === 'false', { timeout: 3000, what: 'the released button' });
                return { armed, left };
            }, { issues: [949] });

            await clickEl(ide, '[data-testid="preview-pick"]', 'Pick element');
            await sleep(500);
            await pointInPreview(ide, SAVE);
            await sleep(500);
            await evidence.shot(ide.screenTarget(), 'preview-picking-dark', 'Pick element: the button under the pointer is outlined with its tag and size; the notice says how to leave', { issues: [949] });
            await pointInPreview(ide, SAVE, true);
            const chip = await ide.waitFor((selector) => {
                const node = document.querySelector(selector);
                return node ? { text: node.innerText.replace(/\s+/g, ' ').trim(), title: node.title, thumbnail: Boolean(node.querySelector('img')) } : null;
            }, { timeout: 15000, what: 'the element chip', args: [CHIP] });
            await evidence.check('#949: a click adds the element to the chat\'s composer as a chip (selector, page, text, screenshot) and leaves the mode', async () => {
                assert.match(chip.text, /Element: button\.primary:nth-of-type\(2\)/);
                assert.match(chip.title, /#loan-form > div\.actions > button\.primary:nth-of-type\(2\)/);
                assert.match(chip.title, /"Save loan"/);
                assert.ok(chip.thumbnail, 'no screenshot on the chip');
                const pressed = await ide.exec(() => document.querySelector('[data-testid="preview-pick"]')?.getAttribute('aria-pressed'));
                assert.equal(pressed, 'false');
                return chip;
            }, { issues: [949] });
            xdo(ide, 'mousemove', '5', '5');
            await sleep(400);
            await evidence.shot(ide.screenTarget(), 'preview-chip-dark', 'The picked button as a chip (with its screenshot) in the chat composer, the preview beside it (dark)', { issues: [949] });
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'light'));
            await sleep(1500);
            await evidence.shot(ide.screenTarget(), 'preview-chip-light', 'The same in the light theme', { issues: [949] });
            await ide.exec(() => window.codexr.settings.update('user', 'workbench.colorTheme', 'dark'));
            await sleep(1000);

            await ide.exec(() => {
                const input = [...document.querySelectorAll('[data-testid="af-input"]')].find((node) => node.offsetParent);
                input.value = 'Fix this button: it should say Save.';
                input.dispatchEvent(new Event('input', { bubbles: true }));
                [...document.querySelectorAll('[data-testid="af-send"]')].find((node) => node.offsetParent).click();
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
            await evidence.check('#949: the agent receives the message, one block naming the element (selector, tag, text, attributes, box, page) and its screenshot', () => {
                assert.ok(blocks, 'the agent received nothing');
                assert.equal(blocks[0].text, 'Fix this button: it should say Save.');
                const element = blocks.find((block) => block.type === 'text' && /picked in the running page/.test(block.text));
                assert.ok(element, JSON.stringify(blocks));
                assert.match(element.text, /1\. `<button>` at `#loan-form > div\.actions > button\.primary:nth-of-type\(2\)`/);
                assert.match(element.text, new RegExp(`Page: http://localhost:${app.port}/`));
                assert.match(element.text, /Text: "Save loan"/);
                assert.match(element.text, /Attributes: [^\n]*class=primary[^\n]*type=submit/);
                assert.match(element.text, /Box: 120x36 px at \(\d+, \d+\)/);
                assert.match(element.text, /Screenshot: attached/);
                const image = blocks.find((block) => block.type === 'image');
                assert.ok(image && image.mimeType === 'image/png' && image.bytes > 200, JSON.stringify(image));
                return element.text;
            }, { issues: [949] });
            await ide.waitFor(() => /Got the picked element/.test([...document.querySelectorAll('[data-testid="af-chat"]')].map((node) => node.innerText).join('\n')), { timeout: 20000, what: 'the agent\'s answer' });
            await evidence.shot(ide.screenTarget(), 'preview-sent', 'After sending: the message lists the element, the agent answered', { issues: [949] });
            await evidence.check('Unit tests of the IDE side pass', () => runUnitTests(['apps/ide/test/localPreview.test.ts']));
        } finally {
            await ide.close();
            await app.close();
        }
    },
};
