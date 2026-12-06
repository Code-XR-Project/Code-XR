// #522 (O20): analysis-aware `@` mentions in an agent chat's composer, and
// images. A real local-model chat (fixtures/mockModel.mjs): the person types
// `@` in the composer, picks @hotspots, @problems, @diff, @terminal and
// @metrics:<file> from the popup as chips, types one more mention in the text,
// and sends. The request the model receives is read back from the mock: each
// mention arrives resolved by the main process (the live analysis, git, the
// window's Problems and terminal snapshots) as a <context> block within the
// size cap. The local agent advertises no image support, so a pasted image is
// refused in the composer and a direct API call with one is refused too.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';
import { typeInto } from '../../lib/tauriHelpers.mjs';
import {
    assertHostNeutral, clickEl, closeToasts, ideWithMockModel, newChat, pressKeys, runUnitTests, sendPrompt, setWindowSize, sleep, typeText,
    waitForAssistant,
} from '../../lib/agentchatHelpers.mjs';

const DIFF_FILE = 'backend/utils/dates.py';
const METRICS_FILE = 'backend/services/loans.py';
const TERMINAL_MARK = 'CODEXR_TERMINAL_MARK_42';
const CONTEXT_BUDGET_CHARS = 120_000;

const COMPOSER = '[data-testid="af-chat"] [data-testid="af-input"]';

function popupRows(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"] .chat-mention:not([hidden]) .chat-mention-row')].map((row) => row.textContent.trim()));
}

function chips(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"] .chat-chip .chat-chip-label')].map((chip) => chip.textContent.trim()));
}

/** Types `@` + `query` in the composer with real keys and returns the popup's rows. */
async function typeMention(ide, query) {
    await ide.exec((sel) => { const input = document.querySelector(sel); input.focus(); input.setSelectionRange(input.value.length, input.value.length); return true; }, COMPOSER);
    const before = await ide.exec((sel) => document.querySelector(sel).value, COMPOSER);
    if (before && !/\s$/.test(before)) { await typeText(ide, ' '); }
    await typeText(ide, `@${query}`);
    await sleep(500);
    return popupRows(ide);
}

/** The text of the last user message of a chat completion request. */
function lastUser(body) {
    const messages = body?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role === 'user') { return typeof messages[i].content === 'string' ? messages[i].content : JSON.stringify(messages[i].content); }
    }
    return '';
}

/** The `<context source="...">` blocks of a message, by source. */
function contextBlocks(text) {
    const out = {};
    for (const match of text.matchAll(/<context source="([^"]+)">\n([\s\S]*?)\n<\/context>/g)) { out[match[1]] = match[2]; }
    return out;
}

/** Opens the bottom panel's terminal and runs a command there, as a person does. */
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
    id: 'ide-agent-chat-context',
    title: 'IDE: @hotspots/@problems/@diff/@terminal/@metrics mentions reach the agent as live context; images only for agents that accept them',
    layer: 'ide',
    issues: [522],
    manual: [
        { name: 'With an agent that advertises image support (Claude Code, Codex): paste and drop a screenshot into the composer; it shows as a chip with a thumbnail, the transcript keeps the thumbnail, the agent sees the image, and a picture over 5 MB or a 9th image is refused with its message', why: 'needs a real Claude Code / Codex account; the only agent the acceptance environment can run (the local model agent) advertises promptCapabilities.image = false, so the run checks the refusal path and the unit tests check the caps and the thumbnail size', issues: [522] },
        { name: 'Dropping an image file from the system file manager onto the composer (a real OS drag) behaves like the paste', why: 'a native drag from outside the window cannot be produced through WebDriver; the run dispatches the paste in the page', issues: [522] },
        { name: 'Windows and macOS: the @ popup, the chips and the resolved context behave the same (the terminal snapshot with PowerShell / zsh)', why: 'the IDE layer runs on Linux only', issues: [522] },
        { name: 'The VS Code extension\'s chat reuses the mention parser and the context formatter once its chat UI lands (#214-#216)', why: 'the extension has no chat UI yet; the run checks the shared core module and its extension unit test', issues: [522] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, mock, project, agentRef } = await ideWithMockModel(context, { key: 'agentchat:context' });
        await setWindowSize(ide, 1700, 950);
        await ide.waitFor(() => /Analysis ready/.test(document.body.innerText), { timeout: 180000, what: '"Analysis ready"' });

        // Live sources: an uncommitted change for @diff, a command's output for @terminal.
        const diffAbs = path.join(project.root, DIFF_FILE);
        fs.writeFileSync(diffAbs, fs.readFileSync(diffAbs, 'utf8').replace('"""Date helpers."""', '"""Date helpers, edited for the diff."""'));
        await runInTerminal(ide, `echo ${TERMINAL_MARK}`);
        const terminalShown = await ide.waitFor((mark) => [...document.querySelectorAll('.terminal-host:not([hidden]) .xterm-rows > div')].some((row) => row.textContent.replace(/\u00a0/g, ' ').trim() === mark), { args: [TERMINAL_MARK], timeout: 15000, what: 'the command output in the terminal' }).catch(() => false);
        await closeToasts(ide);

        const sessionId = await newChat(ide, agentRef);

        // ---- The @ popup ----------------------------------------------------------------------------
        const all = await typeMention(ide, '');
        await evidence.shot(ide.page(), 'mention-popup', 'Typing @ in the composer: @selection, the five analysis-aware mentions, then files', { issues: [522] });
        await evidence.check('Typing @ in the composer offers @hotspots, @problems, @diff, @terminal and @metrics:<file>, each described', () => {
            for (const expected of ['@hotspots: the project\'s complexity hotspots', '@problems: the Problems panel', '@diff: the uncommitted changes', '@terminal: the terminal\'s recent output', '@metrics:<file>: one file\'s Code-XR metrics']) {
                assert.ok(all.includes(expected), `${expected} missing from ${JSON.stringify(all)}`);
            }
            return all;
        }, { issues: [522] });
        await pressKeys(ide, 'Escape');
        await ide.exec((sel) => { const input = document.querySelector(sel); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); return true; }, COMPOSER);

        // ---- Picking each mention as a chip ----------------------------------------------------------
        const picked = {};
        for (const kind of ['hotspots', 'problems', 'terminal']) {
            picked[kind] = await typeMention(ide, kind.slice(0, 4));
            await pressKeys(ide, 'Enter');
            await sleep(300);
        }
        // @metrics: first keeps "@metrics:" and lists files, then the file.
        await typeMention(ide, 'metr');
        await pressKeys(ide, 'Enter');
        await sleep(400);
        await typeText(ide, 'loans');
        await sleep(600);
        const metricsRows = await popupRows(ide);
        await evidence.shot(ide.page(), 'metrics-file-popup', '@metrics: then a file name: the popup lists "Metrics of <file>" rows', { issues: [522] });
        await pressKeys(ide, 'Enter');
        await sleep(400);
        const chipLabels = await chips(ide);
        await evidence.check('Picking from the popup turns each mention into a chip, @metrics: first listing the files ("Metrics of …")', () => {
            assert.ok(metricsRows.includes(`Metrics of ${METRICS_FILE}`), JSON.stringify(metricsRows));
            assert.deepEqual(chipLabels, ['@hotspots', '@problems', '@terminal', `@metrics:${METRICS_FILE}`]);
            return { chipLabels, metricsRows };
        }, { issues: [522] });

        // ---- Send, with one mention typed in the text (not picked) -----------------------------------
        mock.push({ text: 'I read the context you attached.' });
        const sentBefore = mock.chats().length;
        const composerNow = await ide.exec((sel) => document.querySelector(sel).value, COMPOSER);
        await sendPrompt(ide, `${composerNow.trim()} Summarize this context and look at @diff, please.`.trim());
        await waitForAssistant(ide, /read the context you attached/);
        const request = mock.chats()[sentBefore];
        const userText = lastUser(request);
        const blocks = contextBlocks(userText);
        await evidence.shot(ide.page(), 'context-sent', 'The message in the transcript carries the five mentions as labels; the agent answered', { issues: [522] });
        const userLabels = await ide.exec(() => {
            const users = [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-user"]')];
            return users.at(-1)?.textContent.replace(/\s+/g, ' ').trim() ?? '';
        });
        await evidence.check('The request the model receives carries each mention resolved in the main process as a <context> block: hotspots and metrics from the live analysis, the git diff, the Problems and terminal snapshots', () => {
            assert.equal(mock.chats().length, sentBefore + 1, 'one request');
            assert.deepEqual(Object.keys(blocks).sort(), ['@diff', '@hotspots', `@metrics:${METRICS_FILE}`, '@problems', '@terminal'].sort(), JSON.stringify(Object.keys(blocks)));
            assert.match(blocks['@hotspots'], /loans\.py|reports\.py/, blocks['@hotspots'].slice(0, 400));
            assert.match(blocks[`@metrics:${METRICS_FILE}`], /backend\/services\/loans\.py \(Python\):.*maxComplexity=11/, blocks[`@metrics:${METRICS_FILE}`].slice(0, 400));
            assert.match(blocks['@diff'], /edited for the diff/, blocks['@diff'].slice(0, 400));
            assert.match(blocks['@diff'], /dates\.py/);
            assert.match(blocks['@problems'], /overdue_loans|report_section/, blocks['@problems'].slice(0, 400));
            assert.match(blocks['@terminal'], new RegExp(TERMINAL_MARK), blocks['@terminal'].slice(-400));
            assert.doesNotMatch(blocks['@terminal'], /\x1b\[/, 'escape sequences cleaned');
            assert.match(userText, /Summarize this context and look at @diff, please\./);
            assert.doesNotMatch(Object.values(blocks).join('\n'), /\(unavailable:/);
            return Object.fromEntries(Object.entries(blocks).map(([label, body]) => [label, `${body.length} chars: ${body.slice(0, 90).replace(/\n/g, ' ')}`]));
        }, { issues: [522] });
        await evidence.check('All the context together stays within the message\'s context budget (120,000 characters)', () => {
            const total = Object.values(blocks).reduce((sum, body) => sum + body.length, 0);
            assert.ok(total <= CONTEXT_BUDGET_CHARS, `${total}`);
            return { totalContextChars: total, budget: CONTEXT_BUDGET_CHARS, terminalOutputShownBeforeSend: terminalShown };
        }, { issues: [522] });
        await evidence.check('The transcript keeps the person\'s own text and shows the mentions as labels on the message', () => {
            for (const label of ['@hotspots', '@problems', '@terminal', `@metrics:${METRICS_FILE}`, '@diff']) { assert.ok(userLabels.includes(label), `${label} not in ${userLabels}`); }
            assert.doesNotMatch(userLabels, /<context/);
            return userLabels;
        }, { issues: [522] });

        // ---- Images: the local agent does not accept them --------------------------------------------
        await closeToasts(ide);
        const pasted = await ide.exec(async (sel) => {
            const canvas = document.createElement('canvas');
            canvas.width = 40; canvas.height = 30;
            const g = canvas.getContext('2d'); g.fillStyle = '#3366aa'; g.fillRect(0, 0, 40, 30);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
            const file = new File([blob], 'screenshot.png', { type: 'image/png' });
            const data = new DataTransfer();
            data.items.add(file);
            const input = document.querySelector(sel);
            input.focus();
            const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
            const carried = event.clipboardData?.files?.length ?? 0;
            input.dispatchEvent(event);
            return { carried, prevented: event.defaultPrevented };
        }, COMPOSER);
        await sleep(800);
        const afterPaste = await ide.exec(() => ({
            imageChips: document.querySelectorAll('[data-testid="af-chat"] .chat-chip.is-image').length,
            status: document.querySelector('.status-message')?.textContent ?? '',
        }));
        await evidence.shot(ide.page(), 'image-refused', 'An image pasted into the local agent\'s composer: no chip, the status bar says the agent does not accept images', { issues: [522] });
        await evidence.check('Pasting an image into a chat whose agent does not advertise promptCapabilities.image attaches nothing and says "This agent does not accept images."', () => {
            assert.equal(pasted.carried, 1, `the synthetic paste carried no file: ${JSON.stringify(pasted)}`);
            assert.equal(afterPaste.imageChips, 0);
            assert.match(afterPaste.status, /This agent does not accept images\./, afterPaste.status);
            return { pasted, afterPaste };
        }, { issues: [522] });
        const sentBeforeImage = mock.chats().length;
        const apiRefusal = await ide.exec(async (id) => {
            try {
                await window.codexr.agentSessions.prompt(id, 'Look at this picture', [{ kind: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', name: 'pixel.png' }]);
                return { refused: false, id };
            } catch (error) {
                return { refused: true, id, message: String(error?.message ?? error) };
            }
        }, sessionId);
        await sleep(1000);
        await evidence.check('The main process refuses a message with an image for that agent too (nothing reaches the model)', () => {
            assert.equal(apiRefusal.refused, true, JSON.stringify(apiRefusal));
            assert.match(apiRefusal.message, /does not accept images/);
            assert.equal(mock.chats().length, sentBeforeImage, 'a request reached the model');
            return apiRefusal.message;
        }, { issues: [522] });

        // ---- Strings, core and unit tests --------------------------------------------------------------
        await evidence.check('The mention and image strings exist in English and Spanish', () => {
            const en = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.en.ts'), 'utf8');
            const es = fs.readFileSync(path.join(REPO_ROOT, 'apps/ide/src/shared/i18n/messages.es.ts'), 'utf8');
            const keys = ['chat.mention.hotspots', 'chat.mention.problems', 'chat.mention.diff', 'chat.mention.terminal', 'chat.mention.metrics', 'chat.mention.metricsFile', 'chat.image.unsupported', 'chat.image.type', 'chat.image.size', 'chat.image.tooMany', 'chat.image.unreadable', 'chat.image.alt'];
            for (const key of keys) { assert.ok(en.includes(`'${key}'`), `en ${key}`); assert.ok(es.includes(`'${key}'`), `es ${key}`); }
            return keys.length;
        }, { issues: [522] });
        await evidence.check('Mention parsing, the context formatter, the size cap and the image checks are a pure host-neutral core module; their unit tests pass in the IDE and the extension', async () => {
            await assertHostNeutral(['apps/vscode-extension/src/core/agent-prompts/contextMentions.ts']);
            return runUnitTests(['apps/ide/test/promptContext.test.ts', 'apps/vscode-extension/test/agent_prompts/contextMentions.test.cjs']);
        }, { issues: [522] });
    },
};
