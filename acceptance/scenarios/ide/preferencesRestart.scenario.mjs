// #857: the user preferences survive a real restart of the IDE. A fresh
// profile is started, the preferences are changed through the settings API
// the Settings tab uses (accent, density, interface size, chat font size,
// send key, tool calls, a voice default), the window is closed, and the IDE is
// started again on the same profile and the same webview data. Then:
// everything is still in settings.json and in force; the early-paint cache
// (localStorage) holds the appearance and the chat size for the first frame;
// the built-in agents' chat follows the chat settings too (it did not before
// #857). Screenshots after the restart, dark and light.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, sleep } from '../../lib/overnightHelpers.mjs';
import { closeToasts, runCommand, setWindowSize } from '../../lib/agentchatHelpers.mjs';

const ISSUES = [857];

const CHANGES = {
    'workbench.accentColor': 'amber',
    'workbench.density': 'spacious',
    'workbench.interfaceSize': '110',
    'chat.fontSize': 16,
    'chat.sendKey': 'ctrlEnter',
    'chat.toolCalls': 'expanded',
    'voice.language': 'es',
};

function htmlState(ide) {
    return ide.exec(() => {
        const root = document.documentElement;
        let cache = null;
        let chatFont = null;
        try {
            cache = JSON.parse(localStorage.getItem('codexr.appearance') || 'null');
            chatFont = localStorage.getItem('codexr.chatFontSize');
        } catch { /* no storage */ }
        return {
            accent: root.getAttribute('data-accent'),
            density: root.getAttribute('data-density'),
            scale: root.style.getPropertyValue('--ui-scale'),
            chatFontVar: root.style.getPropertyValue('--chat-font-size'),
            cache,
            chatFontCache: chatFont,
        };
    });
}

/** Opens a chat of the built-in agents (Agents: New Chat) and reads its message box. */
async function builtinChat(ide) {
    await runCommand(ide, 'Agents: New Chat');
    await ide.waitFor(() => !!document.querySelector('[data-testid="agents-chat-input"]')?.offsetParent, { timeout: 15000, what: 'the built-in chat' });
    return ide.exec(() => {
        const input = document.querySelector('[data-testid="agents-chat-input"]');
        return { placeholder: input.placeholder, fontSize: parseFloat(getComputedStyle(input).fontSize) };
    });
}

/** Types "hi" and presses Enter in the built-in chat's box: with Ctrl+Enter to send, Enter must not send. */
async function enterDoesNotSend(ide) {
    return ide.exec(() => {
        const input = document.querySelector('[data-testid="agents-chat-input"]');
        input.value = 'hi';
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        input.dispatchEvent(event);
        return { value: input.value, prevented: event.defaultPrevented, items: document.querySelectorAll('[data-testid="agents-transcript"] .agents-message').length };
    });
}

export default {
    id: 'ide-preferences-restart',
    title: 'IDE: appearance, chat and voice preferences survive a restart; the built-in chat follows the chat settings',
    layer: 'ide',
    issues: ISSUES,
    manual: [
        { name: 'No flash of the blue 100 % workbench or of 13 px chat text on restart', why: 'a first-paint flash lasts one frame; the run checks the cache that prevents it' },
        { name: 'A new XR scene uses Voice: Language = Español', why: 'speaking to the scene needs a microphone; the payload is covered by unit tests' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why, { issues: ISSUES }); return; }
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-prefs-restart-'));
        const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-prefs-xdg-'));
        const base = { 'workbench.colorTheme': 'dark', 'workbench.welcomeTour': false, 'workbench.startupAnimation': false };

        // First run: the defaults, then the changes through the settings API.
        const first = await launchIsolated({ profile, xdg, settings: base });
        try {
            await evidence.check('first start: the defaults are in force (no accent, density or chat size written)', async () => {
                const state = await htmlState(first.ide);
                assert.equal(state.accent, null);
                assert.equal(state.density, null);
                assert.equal(state.chatFontVar, '');
                return state;
            }, { issues: ISSUES });
            await evidence.check('changing accent, density, size, chat font, send key, tool calls and a voice default applies at once', async () => {
                await first.ide.exec(async (changes) => {
                    for (const [key, value] of Object.entries(changes)) {
                        await window.codexr.settings.update('user', key, value);
                    }
                    return true;
                }, CHANGES);
                await first.ide.waitFor(() => document.documentElement.getAttribute('data-accent') === 'amber', { timeout: 10000, what: 'the amber accent' });
                const state = await htmlState(first.ide);
                assert.equal(state.density, 'spacious');
                assert.equal(state.scale, '1.1');
                assert.match(state.chatFontVar, /16px/);
                assert.equal(state.cache?.accent, 'amber');
                assert.equal(state.chatFontCache, '16');
                return state;
            }, { issues: ISSUES });
        } finally {
            await first.ide.close();
        }

        await evidence.check('the changes are in the profile\'s settings.json after the window closed', async () => {
            const stored = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
            for (const [key, value] of Object.entries(CHANGES)) {
                assert.deepEqual(stored[key], value, key);
            }
            return stored;
        }, { issues: ISSUES });

        // Second run: same profile, same webview data.
        for (const theme of ['dark', 'light']) {
            const settingsFile = path.join(profile, 'settings.json');
            const stored = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
            fs.writeFileSync(settingsFile, JSON.stringify({ ...stored, 'workbench.colorTheme': theme }, null, 2));
            const again = await launchIsolated({ profile, xdg });
            try {
                const { ide } = again;
                await setWindowSize(ide, 1600, 1000).catch(() => undefined);
                await evidence.check(`${theme}, after the restart: accent, density, size and chat size are in force, and the early-paint cache holds them`, async () => {
                    await ide.waitFor(() => document.documentElement.getAttribute('data-accent') === 'amber', { timeout: 15000, what: 'the amber accent' });
                    const state = await htmlState(ide);
                    assert.equal(state.density, 'spacious');
                    assert.equal(state.scale, '1.1');
                    assert.match(state.chatFontVar, /16px/);
                    assert.deepEqual({ accent: state.cache?.accent, density: state.cache?.density, scale: state.cache?.scale }, { accent: 'amber', density: 'spacious', scale: 1.1 });
                    assert.equal(state.chatFontCache, '16');
                    const effective = await ide.exec(() => window.codexr.settings.get().then((report) => report.effective));
                    for (const [key, value] of Object.entries(CHANGES)) {
                        assert.deepEqual(effective[key], value, key);
                    }
                    return state;
                }, { issues: ISSUES });
                if (theme === 'dark') {
                    await evidence.check('after the restart, the built-in agents\' chat uses the chat font size and Ctrl+Enter to send (Enter makes a new line)', async () => {
                        const chat = await builtinChat(ide);
                        assert.match(chat.placeholder, /Ctrl\+Enter to send, Enter for a new line/);
                        // 16 px at 110 %.
                        assert.ok(Math.abs(chat.fontSize - 17.6) < 0.6, `font size ${chat.fontSize}`);
                        const enter = await enterDoesNotSend(ide);
                        assert.equal(enter.prevented, false, 'Enter is left to the text box (a new line)');
                        assert.equal(enter.items, 0, 'nothing was sent');
                        return { ...chat, enter };
                    }, { issues: ISSUES });
                }
                await closeToasts(ide).catch(() => undefined);
                await sleep(600);
                await evidence.shot(ide.screenTarget(), `857-${theme}-after-restart`, `${theme}: after a restart, amber accent, spacious density, 110 %, chat at 16 px`, { issues: ISSUES });
            } finally {
                await again.ide.close();
            }
        }
    },
};
