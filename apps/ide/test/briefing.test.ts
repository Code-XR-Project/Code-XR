import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { BriefingPages, briefingCommandOf, briefingScriptHash, briefingSrcdoc, projectBriefingOf, workspaceFolderOf } from '../src/main/analysis/briefingService.ts';
import { buildContentSecurityPolicy } from '../src/main/security.ts';
import { BRIEFING_TAB_ID, briefingWorkspacePath, toBriefingTheme } from '../src/shared/briefing.ts';
import type { ProjectBriefing } from '@codexr/core/briefing/briefingModels';
import { briefingStrings } from '@codexr/core/briefing/briefingLocale';
import { briefingAgentPrompt, briefingGoThrough, briefingText } from '@codexr/core/briefing/briefingText';
import { en as MESSAGES_EN } from '../src/shared/i18n/messages.en.ts';
import { es as MESSAGES_ES } from '../src/shared/i18n/messages.es.ts';

// #646: the IDE's Project Briefing, on the shared core's fixture analysis
// (a forecast with knowledge, a dependency graph with smells, an evolution movie).
const FIXTURE = fileURLToPath(new URL('../../vscode-extension/test/ai_agents/fixtures/agent-context', import.meta.url));

async function fixtureBriefing(): Promise<ProjectBriefing> {
    const result = await projectBriefingOf(FIXTURE, null);
    assert.equal(result.ok, true);
    return (result as Extract<typeof result, { ok: true }>).briefing;
}

describe('Project briefing in the IDE (#646)', () => {
    it('builds the shared briefing from a window\'s analysis, and says when there is none', async () => {
        const briefing = await fixtureBriefing();
        assert.ok(briefing.items.length > 0, 'ranked items');
        assert.ok(briefing.items.some((item) => item.path), 'file items');
        assert.deepEqual(await projectBriefingOf(null, null), { ok: false, reason: 'no-analysis' });
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-briefing-'));
        try {
            assert.deepEqual(await projectBriefingOf(empty, empty), { ok: false, reason: 'no-analysis' });
        } finally {
            fs.rmSync(empty, { recursive: true, force: true });
        }
    });

    it('maps item paths onto the open folder, and refuses what leaves it', () => {
        const root = path.resolve('/work/shop');
        assert.equal(workspaceFolderOf(root, root), '');
        assert.equal(workspaceFolderOf(root, path.join(root, 'backend')), 'backend');
        assert.equal(workspaceFolderOf(root, path.resolve('/elsewhere')), null);
        assert.equal(briefingWorkspacePath('', 'src/a.ts'), 'src/a.ts');
        assert.equal(briefingWorkspacePath('backend', './src/a.ts'), 'backend/src/a.ts');
        assert.equal(briefingWorkspacePath('', '../secret'), null);
        assert.equal(briefingWorkspacePath(null, 'src/a.ts'), null);
        assert.equal(briefingWorkspacePath('', undefined), null);
    });

    it('maps the page\'s actions onto the IDE, and drops anything else', async () => {
        const briefing = await fixtureBriefing();
        const file = briefing.items.find((item) => item.path)!;
        const action = (name: string, itemId?: string): unknown => ({ type: 'briefing-action', action: name, ...(itemId === undefined ? {} : { itemId }) });
        assert.deepEqual(briefingCommandOf(action('open', file.id), briefing, ''), { kind: 'open', path: file.path });
        assert.deepEqual(briefingCommandOf(action('xr', file.id), briefing, 'app'), { kind: 'xr', path: `app/${file.path}`, mode: file.xrMode });
        const forecastItem = briefing.items.find((item) => item.path && item.xrMode === 'forecast');
        if (forecastItem) {
            assert.equal((briefingCommandOf(action('xr', forecastItem.id), briefing, '') as { mode: string | null }).mode, 'forecast');
        }
        // #646: a cycle item opens the dependency graph, a history event the project evolution.
        const modal = briefing.items.filter((candidate) => candidate.path && (candidate.kind === 'cycle' || candidate.kind === 'event'));
        assert.ok(modal.some((item) => item.kind === 'cycle'), 'the fixture has a cycle item');
        for (const item of modal) {
            assert.equal((briefingCommandOf(action('xr', item.id), briefing, '') as { mode: string | null }).mode, item.kind === 'cycle' ? 'dependency-graph' : 'evolution');
        }
        const agent = briefingCommandOf(action('agent', file.id), briefing, '');
        assert.equal(agent?.kind, 'agent');
        assert.match((agent as { text: string }).text, new RegExp(file.path!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.match((briefingCommandOf(action('agent'), briefing, '') as { text: string }).text, /Go through this briefing with me/);
        assert.deepEqual(briefingCommandOf(action('copy'), briefing, ''), { kind: 'copy', text: briefingText(briefing), message: 'Code-XR: project briefing copied' });
        assert.deepEqual(briefingCommandOf(action('refresh'), briefing, ''), { kind: 'refresh' });
        // #646: Tour in XR, through the first item with a file of the open folder.
        const anchor = briefing.items.find((item) => item.path)!;
        assert.deepEqual(briefingCommandOf(action('tour'), briefing, 'app'), { kind: 'tour', path: `app/${anchor.path}` });
        assert.equal(briefingCommandOf(action('tour'), briefing, null), null, 'no file of the open folder: no tour');
        // Not an action, an unknown item, an item outside the open folder.
        assert.equal(briefingCommandOf({ type: 'other' }, briefing, ''), null);
        assert.equal(briefingCommandOf(action('open', 'nope'), briefing, ''), null);
        assert.equal(briefingCommandOf(action('open', file.id), briefing, null), null);
        assert.equal(briefingCommandOf('briefing-action', briefing, ''), null);
    });

    it('follows the IDE\'s display language, and copies English for agents (#646, N29)', async () => {
        const result = await projectBriefingOf(FIXTURE, null, 'es');
        assert.equal(result.ok, true);
        const { briefing, agentBriefing } = result as Extract<typeof result, { ok: true }>;
        assert.equal(briefing.locale, 'es');
        assert.equal(agentBriefing.locale, 'en');
        const action = (name: string, itemId?: string): unknown => ({ type: 'briefing-action', action: name, ...(itemId === undefined ? {} : { itemId }) });
        const copy = briefingCommandOf(action('copy'), briefing, '', agentBriefing);
        assert.deepEqual(copy, { kind: 'copy', text: briefingText(agentBriefing), message: briefingStrings('es').panel.copied });
        assert.equal((briefingCommandOf(action('agent'), briefing, '', agentBriefing) as { text: string }).text, `${briefingText(briefing)}\n\n${briefingGoThrough(briefing)}`);
        const file = briefing.items.find((item) => item.path)!;
        assert.equal((briefingCommandOf(action('agent', file.id), briefing, '', agentBriefing) as { text: string }).text, briefingAgentPrompt(file, briefing));

        const pages = new BriefingPages({ analysisDir: () => FIXTURE, workspaceRoot: () => null, locale: () => 'es-ES' });
        const page = await pages.page(1, { vars: {}, dark: true });
        assert.equal(page.ok, true);
        const shown = page as Extract<typeof page, { ok: true }>;
        assert.equal(shown.locale, 'es');
        assert.equal(shown.title, briefingStrings('es').panel.tabTitle);
        assert.match(shown.html, /<html lang="es">/);
        const english = await new BriefingPages({ analysisDir: () => FIXTURE, workspaceRoot: () => null }).page(1, { vars: {}, dark: true });
        assert.equal((english as { title: string }).title, briefingStrings('en').panel.tabTitle);
        assert.match((english as { html: string }).html, /<html lang="en">/);
    });

    it('the tab\'s first title is the shared catalogue\'s, before main answers', () => {
        assert.equal(MESSAGES_EN['briefing.tabTitle'], briefingStrings('en').panel.tabTitle);
        assert.equal(MESSAGES_ES['briefing.tabTitle'], briefingStrings('es').panel.tabTitle);
    });

    it('draws the shared page with the workbench\'s colours under the page\'s own nonce', async () => {
        const briefing = await fixtureBriefing();
        const html = briefingSrcdoc(briefing, { nonce: 'abc123', theme: { vars: { '--vscode-editor-background': '#101418', '--vscode-foreground': '#e0e6ee', '--not-a-vscode-var': 'red', '--vscode-evil': 'x}</style><script>' }, dark: true } });
        assert.match(html, /<style nonce="abc123">:root \{ color-scheme: dark; --vscode-editor-background: #101418; --vscode-foreground: #e0e6ee;/);
        assert.doesNotMatch(html, /--not-a-vscode-var/);
        assert.doesNotMatch(html, /x}<\/style><script>/, 'a value cannot close the style block');
        assert.match(html, /Content-Security-Policy/);
        assert.ok(html.indexOf('color-scheme: dark') < html.indexOf('</head>'));
        assert.match(briefingSrcdoc(briefing, { nonce: 'n', theme: { vars: {}, dark: false } }), /color-scheme: light;/);
        assert.deepEqual(toBriefingTheme({ vars: { '--vscode-foreground': '#fff', '--x': 'y', '--vscode-n': 3 }, dark: 'yes' }), { vars: { '--vscode-foreground': '#fff' }, dark: false });
        assert.deepEqual(toBriefingTheme(null), { vars: {}, dark: false });
        assert.match(BRIEFING_TAB_ID, /^[a-z][a-z0-9-]*:/, 'a scheme id, never a workspace path');
    });

    it('keeps each window\'s briefing, and answers its page\'s actions only about that briefing', async () => {
        let dir: string | null = FIXTURE;
        const pages = new BriefingPages({ analysisDir: () => dir, workspaceRoot: () => null });
        assert.equal(pages.action(1, { type: 'briefing-action', action: 'refresh' }), null, 'nothing shown yet');
        const page = await pages.page(1, { vars: {}, dark: true });
        assert.equal(page.ok, true);
        assert.match((page as { html: string }).html, /<style nonce="[0-9a-f]{32}">:root \{ color-scheme: dark;/);
        assert.deepEqual(pages.action(1, { type: 'briefing-action', action: 'refresh' }), { kind: 'refresh' });
        assert.equal(pages.action(2, { type: 'briefing-action', action: 'refresh' }), null, 'another window shows nothing');
        dir = null;
        assert.deepEqual(await pages.page(1, { vars: {}, dark: false }), { ok: false, reason: 'no-analysis' });
        assert.equal(pages.action(1, { type: 'briefing-action', action: 'refresh' }), null, 'the briefing went with the analysis');
    });

    it('the workbench CSP a srcdoc frame inherits allows exactly the page\'s one script, by hash', async () => {
        const briefing = await fixtureBriefing();
        const html = briefingSrcdoc(briefing, { nonce: 'n0', theme: { vars: {}, dark: true } });
        const scripts = [...html.matchAll(/<script nonce="n0">([\s\S]*?)<\/script>/g)].map((match) => match[1] ?? '');
        assert.equal(scripts.length, 1, 'one inline script');
        const hash = `'sha256-${createHash('sha256').update(scripts[0]!, 'utf8').digest('base64')}'`;
        assert.equal(briefingScriptHash(), hash, 'the hash is of the script the page carries');
        const csp = buildContentSecurityPolicy({ scriptHashes: [briefingScriptHash(), "'unsafe-inline'", 'https://evil.example'] });
        assert.match(csp, new RegExp(`script-src 'self' 'wasm-unsafe-eval' ${hash.replace(/[+/]/g, '\\$&')}(;|$)`), 'only sha256 sources pass');
        assert.doesNotMatch(csp, /unsafe-inline'[^;]*;\s*style-src|evil/);
    });
});
