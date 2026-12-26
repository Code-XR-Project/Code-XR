// Helpers for the IDE agent-chat scenarios (batch `agentchat`): a person's
// steps in the Chats column, driven through the real IDE window with a local
// OpenAI-compatible mock model (fixtures/mockModel.mjs) standing in for the
// AI account the acceptance environment does not have.
import { IdeDriver } from './ideDriver.mjs';
import { DemoProject, scratchDir } from './project.mjs';
import { startMockModel } from '../fixtures/mockModel.mjs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Clicks the first visible element matching `selector` (in the page, as a click event). */
export async function clickEl(ide, selector, what = selector) {
    const ok = await ide.exec((sel) => {
        const node = [...document.querySelectorAll(sel)].find((candidate) => candidate.offsetParent !== null || candidate.getClientRects().length > 0);
        if (!node) { return false; }
        node.scrollIntoView({ block: 'center' });
        node.click();
        return true;
    }, selector);
    if (!ok) { throw new Error(`nothing visible to click: ${what}`); }
}

/** Sets an input/select/textarea value as typing would (input + change events). */
export async function fill(ide, selector, value) {
    const ok = await ide.exec((sel, text) => {
        const node = document.querySelector(sel);
        if (!node) { return false; }
        node.focus();
        node.value = text;
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }, selector, value);
    if (!ok) { throw new Error(`no field ${selector}`); }
}

/** Real key presses, one after the other, into the focused element (WebDriver actions). */
export async function pressKeys(ide, ...names) {
    const map = { Enter: '\uE007', Escape: '\uE00C', Tab: '\uE004', ArrowDown: '\uE015', ArrowUp: '\uE013', Home: '\uE011', End: '\uE010', Backspace: '\uE003', Shift: '\uE008', Control: '\uE009' };
    const actions = [];
    for (const name of names) {
        const value = map[name] ?? name;
        actions.push({ type: 'keyDown', value }, { type: 'keyUp', value });
    }
    await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'key', id: 'kbd', actions }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
}

/** Types text with real key events into the focused element. */
export async function typeText(ide, text) {
    await pressKeys(ide, ...[...text]);
}

/** The visible data-testids (what a scenario author lists while writing checks). */
export function visibleTestIds(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid]')].filter((node) => node.offsetParent).map((node) => node.dataset.testid));
}

/**
 * "Add local model" in the Agents section, filled as a person does: server
 * "Other OpenAI-compatible server", the mock's address, "List models" to see
 * it answer, the model, a name, "Add". Resolves once the agent is offered
 * next to New chat. Returns the agent's ref (acp:local-xxxxxxxx).
 */
export async function addLocalModel(ide, mock, { name = 'Mock coder', server = 'custom' } = {}) {
    await clickEl(ide, '[data-testid="af-add-local"]', 'Add local model');
    await ide.waitFor(() => !!document.querySelector('[data-testid="af-local-form"]'), { what: 'the local model form' });
    await fill(ide, '[data-testid="af-local-server"]', server);
    await fill(ide, '[data-testid="af-local-url"]', mock.url);
    await clickEl(ide, '[data-testid="af-local-list"]', 'List models');
    await ide.waitFor(() => /model/.test(document.querySelector('.af-local-status')?.textContent || ''), { what: 'the model list answer' });
    await fill(ide, '[data-testid="af-local-model"]', mock.model);
    await fill(ide, '[data-testid="af-local-name"]', name);
    await clickEl(ide, '[data-testid="af-local-save"]', 'Add');
    return ide.waitFor((wanted) => {
        const option = [...document.querySelectorAll('[data-testid="af-new-agent"] option')].find((entry) => entry.textContent.trim() === wanted);
        return option ? option.value : null;
    }, { args: [name], timeout: 20000, what: `"${name}" next to New chat` });
}

/** Picks the agent next to New chat and opens a new chat with it; resolves with the chat's session id once the composer shows. */
export async function newChat(ide, agentRef) {
    const before = await ide.exec(() => [...document.querySelectorAll('[data-testid="af-session"]')].map((node) => node.dataset.session));
    await fill(ide, '[data-testid="af-new-agent"]', agentRef);
    await clickEl(ide, '[data-testid="af-new-chat"]', 'New chat');
    await ide.waitFor(() => !!document.querySelector('[data-testid="af-chat"] [data-testid="af-input"]'), { timeout: 60000, what: 'the chat composer' });
    // The agent process starts per chat; wait until the composer can send.
    await ide.waitFor(() => {
        const status = document.querySelector('[data-testid="af-chat-status"]');
        return status && !/starting|connecting/i.test(status.textContent || '');
    }, { timeout: 60000, what: 'the agent to be ready' }).catch(() => undefined);
    const sessionId = await ide.waitFor((known) => [...document.querySelectorAll('[data-testid="af-session"]')].map((node) => node.dataset.session).find((id) => !known.includes(id)) || null, { args: [before], timeout: 20000, what: 'the new chat in the list' });
    return sessionId;
}

/** Types a message in the composer with real keys and sends it with Enter. */
export async function sendPrompt(ide, text) {
    await ide.exec(() => { document.querySelector('[data-testid="af-chat"] [data-testid="af-input"]').focus(); return true; });
    await fill(ide, '[data-testid="af-chat"] [data-testid="af-input"]', text);
    await pressKeys(ide, 'Enter');
    await sleep(700);
    // The native scene webview can take the keyboard focus when it appears; then the Send button does it.
    const left = await ide.exec(() => document.querySelector('[data-testid="af-chat"] [data-testid="af-input"]').value);
    if (left === text) { await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-send"]', 'Send'); }
}

/** The transcript as a person reads it: role + text per entry. */
export function transcript(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="af-transcript"] [data-testid]')]
        .filter((node) => ['af-user', 'af-assistant', 'af-tool', 'af-permission'].includes(node.dataset.testid))
        .map((node) => ({ kind: node.dataset.testid, text: (node.innerText || node.textContent || '').trim().slice(0, 600), status: node.dataset.status || null, toolKind: node.dataset.kind || null })));
}

/** Waits until the chat's turn ended (no Stop button / status idle) and `predicate` on the transcript holds. */
export async function waitForAssistant(ide, pattern, { timeout = 60000 } = {}) {
    return ide.waitFor((source) => {
        const nodes = [...document.querySelectorAll('[data-testid="af-transcript"] [data-testid="af-assistant"]')];
        const hit = nodes.find((node) => new RegExp(source).test(node.innerText || ''));
        return hit ? hit.innerText.trim() : null;
    }, { args: [pattern.source], timeout, what: `an assistant reply matching ${pattern}` });
}

/** Answers the visible permission request with the option whose label matches. */
export async function answerPermission(ide, label = /^Allow/i) {
    // Only the answers: "Open full diff" of a card that is just being answered is a button too.
    const open = '[data-testid="af-permission"]:not(.is-resolved) .af-permission-actions button:not(:disabled)';
    await ide.waitFor((sel) => !!document.querySelector(sel), { args: [open], timeout: 30000, what: 'a permission request' });
    const clicked = await ide.exec((source, sel) => {
        const button = [...document.querySelectorAll(sel)].find((node) => new RegExp(source, 'i').test(node.textContent.trim()));
        if (!button) { return [...document.querySelectorAll(sel)].map((node) => node.textContent.trim()); }
        button.click();
        return true;
    }, label.source, open);
    if (clicked !== true) { throw new Error(`no permission option ${label}; offered: ${JSON.stringify(clicked)}`); }
}

/**
 * One IDE window on a fresh demo lab with a mock model added through the UI,
 * shared by the scenarios of a run under `key`. The mock's script starts
 * empty: scenarios `mock.push(...)` the turns they need before each prompt.
 */
export function ideWithMockModel(context, { key, trusted = true, settings, name = 'Mock coder' } = {}) {
    return context.shared(key, async () => {
        const project = new DemoProject(scratchDir('agentchat'));
        const mock = await startMockModel({ script: [] });
        // The guided tour and the launch animation would cover the window on their own (the animation plays over the first automatic analysis, which can land mid-scenario); scenarios that check them pass their own settings.
        const ide = await IdeDriver.launch({ folder: project.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, ...settings } });
        try {
            if (trusted) { await ide.trustFolder(); }
            const agentRef = await addLocalModel(ide, mock, { name });
            return { project, mock, ide, agentRef, close: async () => { await ide.close(); await mock.close(); } };
        } catch (error) {
            await ide.close();
            await mock.close();
            throw error;
        }
    });
}

/** Starts recording every text the chat's screen-reader status region speaks (window.__announced). */
export function recordAnnouncer(ide) {
    return ide.exec(() => {
        const region = document.querySelector('[data-testid="af-chat"] [data-testid="af-chat-announcer"]');
        window.__announced = [];
        window.__announcerObserver?.disconnect();
        window.__announcerObserver = new MutationObserver(() => {
            const text = region.textContent.trim();
            if (text) { window.__announced.push(text); }
        });
        window.__announcerObserver.observe(region, { childList: true, characterData: true, subtree: true });
        return !!region;
    });
}

export function announced(ide) {
    return ide.exec(() => window.__announced ?? []);
}

/** The open chat's status (idle, running, awaiting, error) as its header pill says. */
export function chatStatus(ide) {
    return ide.exec(() => document.querySelector('[data-testid="af-chat"] [data-testid="af-chat-status"]')?.dataset.status ?? null);
}

export function waitForStatus(ide, status, timeout = 30000) {
    return ide.waitFor((wanted) => document.querySelector('[data-testid="af-chat"] [data-testid="af-chat-status"]')?.dataset.status === wanted, { args: [status], timeout, what: `chat status ${status}` });
}

/** Resizes the IDE window (WebDriver window rect). */
export async function setWindowSize(ide, width, height) {
    await ide.request('POST', ide.session('/window/rect'), { width, height });
    await sleep(600);
    return ide.exec(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

/** Opens a file of the folder from the Explorer as a person does (activity bar, folders, the file), then shows the Chats again. */
export async function openFile(ide, relativePath, { backToChats = true } = {}) {
    // The activity button toggles the side bar: only press it when the Explorer is not already on screen.
    const shown = await ide.exec(() => !!document.querySelector('.side-pane[data-view="explorer"]')?.offsetParent);
    if (!shown) { await clickEl(ide, 'button[data-view="explorer"]', 'the Explorer'); }
    const parts = relativePath.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
        const target = parts.slice(0, i).join('/');
        await ide.waitFor((p) => !!document.querySelector(`.tree-row[data-path="${p}"]`), { args: [target], timeout: 15000, what: `${target} in the Explorer` });
        const expanded = await ide.exec((p) => document.querySelector(`.tree-row[data-path="${p}"]`).getAttribute('aria-expanded'), target);
        if (i < parts.length && expanded === 'true') { continue; }
        await clickEl(ide, `.tree-row[data-path="${target}"]`, target);
        if (i === parts.length) {
            await ide.exec((p) => { document.querySelector(`.tree-row[data-path="${p}"]`).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true; }, target);
        }
        await sleep(250);
    }
    await ide.waitFor((name) => [...document.querySelectorAll('[data-testid="editor-tabs"] *')].some((node) => node.textContent.trim() === name), { args: [parts.at(-1)], timeout: 15000, what: `the ${parts.at(-1)} tab` });
    if (backToChats) { await clickEl(ide, 'button[data-view="chats"]', 'the Chats'); }
}

/** The CodeLens lines Monaco shows in the visible editor. */
export function codeLenses(ide) {
    return ide.exec(() => [...document.querySelectorAll('.codelens-decoration')].filter((node) => node.offsetParent).map((node) => node.innerText.trim()));
}

/** Runs a command from the command palette (F1), typed as a person would. */
export async function runCommand(ide, title) {
    await ide.exec(() => { document.activeElement?.blur?.(); return true; });
    await ide.keys('F1');
    await ide.waitFor(() => !!document.querySelector('[data-testid="quick-input-field"]')?.offsetParent, { timeout: 5000, what: 'the command palette' });
    await fill(ide, '[data-testid="quick-input-field"]', `>${title}`);
    await sleep(500);
    await pressKeys(ide, 'Enter');
    await sleep(500);
}

/** The text in the open chat's composer. */
export function composerText(ide) {
    return ide.exec(() => [...document.querySelectorAll('[data-testid="af-chat"]')].find((node) => node.offsetParent)?.querySelector('[data-testid="af-input"]')?.value ?? null);
}

/**
 * Runs unit tests and returns their pass counts; throws with the output's tail when one fails.
 * IDE tests (apps/ide/test/*.ts) run from their TypeScript sources with the IDE's alias loader; the
 * extension's (*.test.cjs) need its compiled `out/` (npm run compile).
 */
export async function runUnitTests(files) {
    const { spawnSync } = await import('node:child_process');
    const { REPO_ROOT } = await import('./project.mjs');
    const results = {};
    for (const file of files) {
        const args = file.endsWith('.ts')
            ? ['--import', './apps/ide/scripts/testCoreAlias.mjs', '--test', '--test-reporter=tap', '--experimental-strip-types', '--no-warnings', file]
            : ['--test', '--test-reporter=tap', file];
        const run = spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8' });
        const pass = Number(/# pass (\d+)/.exec(run.stdout)?.[1] ?? 0);
        if (run.status !== 0 || pass === 0) { throw new Error(`${file}: exit ${run.status}\n${(run.stdout + run.stderr).slice(-1200)}`); }
        results[file] = pass;
    }
    return results;
}

/** Fails when a core module (shared with the VS Code extension) imports a host: vscode, the DOM, Electron/Tauri or Node built-ins. */
export async function assertHostNeutral(relativeFiles) {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { REPO_ROOT } = await import('./project.mjs');
    for (const file of relativeFiles) {
        const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
        const imports = [...text.matchAll(/^\s*import[^'"]*['"]([^'"]+)['"]/gm)].map((match) => match[1]);
        const bad = imports.filter((name) => /^(vscode|electron|@tauri-apps|node:|fs$|path$|child_process$)/.test(name));
        if (bad.length > 0) { throw new Error(`${file} imports ${bad.join(', ')}`); }
        if (/\b(document|window)\./.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))) { throw new Error(`${file} touches the DOM`); }
    }
    return relativeFiles;
}

/** A real mouse click (WebDriver pointer) at the centre of the first visible element matching `selector` and `text`. */
export async function realClick(ide, selector, { text, title, button = 0 } = {}) {
    const locate = (scroll) => ide.exec((sel, wantedText, wantedTitle, scrollFirst) => {
        const node = [...document.querySelectorAll(sel)].find((candidate) => candidate.getClientRects().length > 0
            && (wantedText === null || candidate.textContent.trim() === wantedText)
            && (wantedTitle === null || (candidate.title || '').includes(wantedTitle)));
        if (!node) { return null; }
        if (scrollFirst) { node.scrollIntoView({ block: 'nearest' }); }
        const rect = node.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    }, selector, text ?? null, title ?? null, scroll);
    // Aim only once the target holds still, as a person does: a scroll or a
    // re-render (Monaco redraws its lens zones asynchronously, #1086) can move
    // it between the read and the click, and the click lands on the line above.
    let box = await locate(true);
    for (let tries = 0; box && tries < 20; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const again = await locate(false);
        if (again && again.x === box.x && again.y === box.y) { break; }
        box = again;
    }
    if (!box) { throw new Error(`nothing to click: ${selector} ${text ?? ''} ${title ?? ''}`); }
    const at = { type: 'pointerMove', duration: 0, x: box.x, y: box.y, origin: 'viewport' };
    await ide.request('POST', ide.session('/actions'), { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [at, { type: 'pointerDown', button }, { type: 'pointerUp', button }] }] });
    await ide.request('DELETE', ide.session('/actions')).catch(() => {});
    return box;
}

/** Closes the toasts on screen (their X), so they cover nothing a real click aims at. */
export function closeToasts(ide) {
    return ide.exec(() => {
        const buttons = [...document.querySelectorAll('[data-testid="notification"] .notification-close')];
        buttons.forEach((button) => button.click());
        return buttons.length;
    });
}
