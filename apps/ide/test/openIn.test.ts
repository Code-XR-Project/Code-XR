import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openTargets, usableOpenTargets, type OpenTargetEnvironment } from '@codexr/core/chat-sync/openTargets';
import { openInEntries, type OpenInContext } from '../src/renderer/agentFirst/openInModel.ts';
import { detectLinkApps } from '../src/main/agentSessions/openInEnvironment.ts';
import { setLocale, t } from '../src/shared/i18n/i18n.ts';
import type { OpenInTargetView } from '../src/shared/agentSession.ts';

const ready: OpenInContext = { hasSession: true, busy: false, canRunTerminal: true, canOpenLinks: true, claudeAi: 'ready' };

function views(tool: 'claude' | 'codex' | 'gemini', environment: OpenTargetEnvironment = {}): OpenInTargetView[] {
    return usableOpenTargets(openTargets(tool, 'SESSION'), environment).map((target) => ({ id: target.id, label: target.label, kind: target.kind, why: target.why }));
}

describe('Open in (chat header)', () => {
    it('#984: lists only the apps that can open the chat, with no "not possible" entries', () => {
        setLocale('en');
        const claude = openInEntries(views('claude'), ready, (key) => t(key));
        assert.deepEqual(claude.map((entry) => [entry.label, entry.action, entry.enabled]), [
            ['Claude Code (terminal)', 'terminal', true],
            ['Claude Code for VS Code', 'link', true],
            ['claude.ai and the Claude app', 'share', true],
        ]);
        assert.deepEqual(openInEntries(views('codex'), ready, (key) => t(key)).map((entry) => entry.action), ['terminal', 'link']);
        assert.deepEqual(openInEntries(views('gemini'), ready, (key) => t(key)).map((entry) => [entry.label, entry.action]), [['Gemini CLI (terminal)', 'terminal']]);
        // Missing apps and CLIs are left out by main.
        assert.deepEqual(openInEntries(views('claude', { apps: { 'claude-vscode': false } }), ready, (key) => t(key)).map((entry) => entry.id), ['claude-cli', 'claude-web']);
        assert.deepEqual(openInEntries(views('codex', { cli: { codex: false }, apps: { 'codex-app': false } }), ready, (key) => t(key)), []);
    });

    it('waits for a session and for the turn to end before it lets another app take the chat', () => {
        setLocale('en');
        const before = openInEntries(views('claude'), { ...ready, hasSession: false }, (key) => t(key));
        assert.deepEqual(before.map((entry) => entry.enabled), [false, false, false]);
        const busy = openInEntries(views('codex'), { ...ready, busy: true }, (key) => t(key));
        assert.deepEqual(busy.map((entry) => entry.enabled), [false, false]);
        const noTerminal = openInEntries(views('gemini'), { ...ready, canRunTerminal: false }, (key) => t(key));
        assert.equal(noTerminal[0]!.enabled, false);
    });

    it('#984: claude.ai follows the chat: left out without Remote Control, one line to sign in, or open once shared', () => {
        setLocale('en');
        const web = (context: Partial<OpenInContext>, environment: OpenTargetEnvironment = {}) => openInEntries(views('claude', environment), { ...ready, ...context }, (key) => t(key)).find((entry) => entry.id === 'claude-web');
        assert.equal(web({ claudeAi: 'none' }), undefined);
        assert.equal(web({}, { claudeAi: 'off' }), undefined, 'Never in the settings');
        assert.equal(web({ canOpenLinks: false }), undefined);
        const signIn = web({ claudeAi: 'sign-in' });
        assert.deepEqual([signIn?.action, signIn?.enabled], ['sign-in', false]);
        assert.match(signIn?.label ?? '', /sign in with a claude\.ai account/);
        assert.equal(web({}, { claudeAi: 'sign-in' })?.action, 'sign-in');
        const shared = web({ claudeAi: 'shared', busy: true });
        assert.deepEqual([shared?.action, shared?.enabled, shared?.label], ['open-shared', true, 'claude.ai (shared)']);
    });

    it('is translated', () => {
        setLocale('es');
        const codex = openInEntries(views('codex'), ready, (key) => t(key));
        assert.equal(codex[1]!.label, 'App de Codex');
        assert.equal(openInEntries(views('claude'), { ...ready, claudeAi: 'sign-in' }, (key) => t(key))[2]!.label, 'claude.ai: inicia sesión con una cuenta de claude.ai');
        setLocale('en');
    });
});

describe('Open in: apps found on this computer (#984)', () => {
    const home = '/home/ada';
    it('finds Claude Code for VS Code in any VS Code-like editor\'s extensions folder', async () => {
        const list = (dir: string): Promise<string[]> => Promise.resolve(dir.includes('.cursor') ? ['anthropic.claude-code-2.1.30-linux-x64', 'ms-python.python-1'] : []);
        assert.deepEqual(await detectLinkApps({ home, platform: 'linux', list, run: () => Promise.resolve('') }), { 'claude-vscode': true, 'codex-app': false });
        assert.deepEqual(await detectLinkApps({ home, platform: 'linux', list: () => Promise.resolve([]), run: () => Promise.resolve('codex.desktop\n') }), { 'claude-vscode': false, 'codex-app': true });
    });

    it('finds the Codex app by its bundle on macOS and by its codex: link handler on Windows', async () => {
        const none = (): Promise<string[]> => Promise.resolve([]);
        assert.equal((await detectLinkApps({ home, platform: 'darwin', list: none, exists: (file) => Promise.resolve(file === '/Applications/Codex.app') }))['codex-app'], true);
        assert.equal((await detectLinkApps({ home, platform: 'darwin', list: none, exists: () => Promise.resolve(false) }))['codex-app'], false);
        const asked: string[][] = [];
        const win = await detectLinkApps({ home, platform: 'win32', list: none, run: (_command, args) => {
            asked.push([...args]);
            return Promise.resolve(args[1] === 'HKCR\\codex' ? 'URL Protocol REG_SZ' : null);
        } });
        assert.equal(win['codex-app'], true);
        assert.deepEqual(asked.map((args) => args[1]), ['HKCU\\Software\\Classes\\codex', 'HKCR\\codex']);
        assert.equal((await detectLinkApps({ home, platform: 'win32', list: none, run: () => Promise.resolve(null) }))['codex-app'], false);
    });
});
