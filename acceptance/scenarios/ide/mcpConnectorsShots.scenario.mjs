// #856: the MCP panel and the per-agent MCP picker where people meet them, in
// the Connectors tab. Seeds the four servers of ide-mcp-panel (a real stdio
// server, a remote one, one whose command is missing, one off), opens the tab
// and walks every state of the panel: installed, Test connection, tools, the
// error strip and the log, the catalog and an entry, Import JSON, the custom
// form, then a coding agent's "MCP servers" picker. A second window starts
// with no servers for the empty states. Light and dark, ~1600 and ~900 wide,
// English and Spanish.
//
// Env: CODEXR_MCP_SHOTS=<dir> copies the pictures there as mcp-<locale>-<theme>-<w>-<step>.png;
// CODEXR_MCP_THEMES (dark,light) and CODEXR_MCP_LOCALES (en,es) narrow the matrix.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, skipLaunchAnimation, sleep } from '../../lib/overnightHelpers.mjs';
import { closeToasts, runCommand, setWindowSize } from '../../lib/agentchatHelpers.mjs';

const FAKE_SERVER = `
const readline = require('node:readline');
process.stderr.write('docs-search 0.3.1 starting on stdio\\n');
process.stderr.write('index loaded: 1,284 pages\\n');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const tools = [
  { name: 'search_docs', description: 'Full-text search over the project documentation, ranked by relevance.', inputSchema: { type: 'object' } },
  { name: 'get_page', description: 'Returns one documentation page as Markdown.', inputSchema: { type: 'object' } },
  { name: 'list_sections', description: 'Lists the sections of the documentation tree.', inputSchema: { type: 'object' } },
  { name: 'rebuild_index', description: 'Rebuilds the search index from disk. Slow on large projects.', inputSchema: { type: 'object' } },
];
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'docs-search', version: '0.3.1' } } });
  else if (m.method === 'tools/list') send({ id: m.id, result: { tools } });
});
`;

const tool = (name, description) => ({ name, description, inputSchema: { type: 'object', properties: {} } });

function seed(profile, serverFile, empty) {
    const dir = path.join(profile, 'agents');
    fs.mkdirSync(dir, { recursive: true });
    const servers = empty ? [] : [
        { id: 'srv-docs', name: 'Docs search', slug: 'docs-search', transport: 'stdio', command: process.execPath, args: [serverFile], url: '', enabled: true, tools: [], envNames: ['DOCS_API_KEY'], disabledTools: [] },
        {
            id: 'srv-github', name: 'GitHub', slug: 'github', transport: 'http', command: '', args: [], url: 'https://api.githubcopilot.com/mcp/', enabled: true, catalogId: 'github',
            tools: [tool('search_code', 'Search code across GitHub repositories.'), tool('list_issues', 'List issues of a repository, with filters.'), tool('create_issue', 'Open a new issue.'), tool('create_pull_request', 'Open a pull request from a branch.'), tool('merge_pull_request', 'Merge a pull request.'), tool('get_file_contents', 'Read a file or a folder listing.')],
            envNames: [], disabledTools: ['merge_pull_request', 'create_pull_request'], serverInfo: 'github-mcp-server 0.20.1',
        },
        { id: 'srv-pg', name: 'Postgres', slug: 'postgres', transport: 'stdio', command: 'uvx-not-installed', args: ['postgres-mcp', '--access-mode=restricted'], url: '', enabled: true, catalogId: 'postgres', tools: [], envNames: ['DATABASE_URI'], disabledTools: [] },
        { id: 'srv-memory', name: 'Memory', slug: 'memory', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], url: '', enabled: false, catalogId: 'memory', tools: [tool('create_entities', 'Create entities in the knowledge graph.'), tool('read_graph', 'Read the whole graph.')], envNames: [], disabledTools: [] },
    ];
    fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ servers }, null, 2));
}

const IMPORT_JSON = `{
  // Claude Desktop
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "brave-search": { "command": "npx", "args": ["-y", "@brave/brave-search-mcp-server"], "env": { "BRAVE_API_KEY": "BSA-not-a-real-key" } },
    "github": { "url": "https://api.githubcopilot.com/mcp/" },
    "legacy": { "type": "sse", "url": "https://example.com/sse" },
    "preload": { "command": "node", "args": ["server.js"], "env": { "NODE_OPTIONS": "--require ./evil.js" } }
  }
}`;

/** Scrolls the Connectors page's own scroller so `selector` sits at its top. */
const scrollTo = (selector) => {
    const node = [...document.querySelectorAll(selector)].find((candidate) => candidate.getClientRects().length > 0);
    const scroll = node?.closest('.cn-scroll');
    if (!node || !scroll) { return false; }
    for (let parent = scroll.parentElement; parent && parent !== document.body; parent = parent.parentElement) { parent.scrollTop = 0; }
    scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
    return true;
};

export default {
    id: 'ide-mcp-connectors-shots',
    title: 'IDE: the MCP panel and the agent MCP picker inside the Connectors tab, every state, both themes, two widths, English and Spanish',
    layer: 'ide',
    issues: [856],
    manual: [{ name: 'The panel reads as sober and professional next to Claude Desktop, Cursor and Zed', why: 'a judgement, not a check' }],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const extra = process.env.CODEXR_MCP_SHOTS || null;
        const themes = (process.env.CODEXR_MCP_THEMES || 'dark,light').split(',');
        const locales = (process.env.CODEXR_MCP_LOCALES || 'en,es').split(',');
        const runs = [];
        for (const locale of locales) {
            for (const theme of themes) { runs.push({ locale, theme, empty: false }); }
        }
        runs.push({ locale: locales[0], theme: themes[0], empty: true });
        for (const { locale, theme, empty } of runs) {
            const tag = `${locale}-${theme}`;
            const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-mcp-cn-'));
            const serverFile = path.join(work, 'docs-search-server.cjs');
            fs.writeFileSync(serverFile, FAKE_SERVER);
            const profile = path.join(work, 'profile');
            seed(profile, serverFile, empty);
            const settings = { 'workbench.colorTheme': theme, 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, locale };
            fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings, null, 2));
            const { ide } = await launchIsolated({ profile, settings });
            const quiet = async () => {
                for (let pass = 0; pass < 6; pass += 1) {
                    const busy = await ide.exec(() => {
                        const toasts = [...document.querySelectorAll('[data-testid="notification"]')].filter((node) => node.offsetParent);
                        toasts.forEach((node) => node.querySelector('.notification-close')?.click());
                        const scene = [...document.querySelectorAll('button[aria-label="Close the scene"], button[aria-label="Cerrar la escena"]')].find((node) => node.offsetParent);
                        scene?.click();
                        const hide = document.querySelector('[data-testid="af-dock-hide"]');
                        if (hide?.offsetParent) { hide.click(); }
                        return toasts.length > 0 || !!scene;
                    });
                    await sleep(busy ? 800 : 200);
                    if (!busy) { break; }
                }
            };
            const shot = async (width, step, caption) => {
                await quiet();
                await sleep(450);
                const name = `mcp-${tag}-${width}-${step}`;
                const file = path.join(work, `${name}.png`);
                await ide.screenshot(file);
                evidence.addShot(file, name, caption);
                if (extra) {
                    fs.mkdirSync(extra, { recursive: true });
                    fs.copyFileSync(file, path.join(extra, `${name}.png`));
                }
            };
            const click = (selector) => ide.exec((sel) => {
                const node = [...document.querySelectorAll(sel)].find((candidate) => candidate.getClientRects().length > 0);
                node?.click();
                return Boolean(node);
            }, selector);
            const at = async (selector) => { await quiet(); return ide.exec(scrollTo, selector); };
            const menu = async (serverId, item) => {
                assert.ok(await click(`[data-mcp-id="${serverId}"] [data-action="mcp-more"]`), 'the overflow menu button');
                await sleep(200);
                assert.ok(await click(`[data-testid="${item}"]`), item);
            };
            try {
                await skipLaunchAnimation(ide).catch(() => {});
                await closeToasts(ide).catch(() => {});
                await setWindowSize(ide, 1600, 1000);
                await runCommand(ide, locale === 'es' ? 'Abrir Conectores' : 'Open Connectors');
                await ide.waitFor(() => !![...document.querySelectorAll('[data-testid="connectors-view"]')].find((node) => node.offsetParent), { timeout: 15000, what: 'the Connectors tab' });
                await quiet();
                if (empty) {
                    await ide.waitFor(() => !!document.querySelector('[data-testid="connectors-view"] [data-testid="mcp-panel"] .ui-empty, [data-testid="connectors-view"] [data-testid="mcp-panel"] [data-testid="mcp-empty"]'), { timeout: 15000, what: 'the empty panel' }).catch(() => undefined);
                    await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                    await shot(1600, '20-empty', 'No servers yet: the empty state of the panel');
                    await ide.exec(() => { const details = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-agent-mcp"]'); if (details) { details.open = true; } return !!details; });
                    await sleep(800);
                    await at('[data-testid="connectors-view"] [data-testid="cn-agent-mcp"][open]');
                    await shot(1600, '21-picker-empty', 'A coding agent with no servers of the person: the picker with Code-XR only');
                    await setWindowSize(ide, 900, 900);
                    await quiet();
                    await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                    await shot(900, '22-empty-narrow', 'The empty state at ~900 px');
                    continue;
                }
                await ide.waitFor(() => document.querySelectorAll('[data-testid="connectors-view"] [data-mcp-id]').length === 4, { timeout: 20000, what: 'the four seeded servers' });
                await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                await shot(1600, '01-installed', 'Installed servers in the Connectors tab');

                await menu('srv-docs', 'mcp-menu-test');
                await ide.waitFor(() => Boolean(document.querySelector('[data-mcp-id="srv-docs"] [data-testid="mcp-test-result"]')), { timeout: 20000, what: 'the test result' });
                await click('[data-mcp-id="srv-docs"] [data-action="mcp-tools"]');
                await sleep(200);
                await click('[data-mcp-id="srv-github"] [data-action="mcp-tools"]');
                await at('[data-mcp-id="srv-docs"]');
                await shot(1600, '02-test-and-tools', 'Test connection result, and the tools of two servers with their switches');

                await click('[data-mcp-id="srv-github"] [data-action="mcp-tools"]');
                await click('[data-mcp-id="srv-docs"] [data-action="mcp-tools"]');
                await menu('srv-pg', 'mcp-menu-test');
                await ide.waitFor(() => Boolean(document.querySelector('[data-mcp-id="srv-pg"] [data-testid="mcp-error-strip"]')), { timeout: 20000, what: 'the error strip' });
                await click('[data-mcp-id="srv-pg"] [data-action="mcp-view-log"]');
                await ide.waitFor(() => !!document.querySelector('[data-mcp-id="srv-pg"] [data-testid="mcp-log"]'), { what: 'the log' });
                await sleep(400);
                await at('[data-mcp-id="srv-github"]');
                await shot(1600, '03-error-and-log', 'A server that cannot start: the error strip, Retry and its log');
                await click('[data-mcp-id="srv-pg"] [data-action="mcp-view-log"]');

                await click('[data-testid="connectors-view"] [data-mode="catalog"]');
                await ide.waitFor(() => document.querySelectorAll('[data-catalog-id]').length >= 15, { what: 'the catalog' });
                await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                await shot(1600, '04-catalog', 'The catalog: search, categories, cards');
                await click('[data-category="data"]');
                await sleep(200);
                await click('[data-catalog-id="postgres"]');
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="mcp-catalog-detail"]')), { what: 'the detail' });
                await at('[data-testid="mcp-catalog-detail"]');
                await shot(1600, '05-catalog-detail', 'A catalog entry: what it needs, what will run, the secret field');

                await click('[data-action="import-mcp-json"]');
                await ide.exec((json) => {
                    const area = document.querySelector('[data-testid="mcp-import-text"]');
                    area.value = json;
                    area.dispatchEvent(new Event('input', { bubbles: true }));
                    return true;
                }, IMPORT_JSON);
                await ide.waitFor(() => document.querySelectorAll('[data-testid="mcp-import-preview"] li').length === 5, { what: 'the import preview' });
                await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                await shot(1600, '06-import', 'Import JSON: the preview');

                await click('[data-action="cancel"]');
                await click('[data-action="add-mcp-server"]');
                await click('[data-action="add-env"]');
                await ide.exec(() => {
                    const set = (sel, value) => { const n = document.querySelector(sel); n.value = value; n.dispatchEvent(new Event('input', { bubbles: true })); };
                    set('[data-testid="mcp-name"]', 'Sentry');
                    set('[data-testid="mcp-command"]', 'npx');
                    set('[data-testid="mcp-args"]', '@sentry/mcp-server@latest');
                    const rows = document.querySelectorAll('.mcp-env-row input');
                    rows[0].value = 'SENTRY_ACCESS_TOKEN';
                    rows[1].value = 'sntryu_example';
                    return true;
                });
                await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                await shot(1600, '07-custom-form', 'Add custom: command, arguments and a masked environment variable');
                // A save with a bad name shows the form's error.
                await ide.exec(() => { const n = document.querySelector('[data-testid="mcp-name"]'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; });
                await click('[data-action="save-mcp-server"]');
                await sleep(400);
                await shot(1600, '08-form-error', 'The custom form refusing an empty name');
                await click('[data-action="cancel"]');

                await ide.exec(() => { const details = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-agent-mcp"]'); if (details) { details.open = true; } return !!details; });
                await ide.waitFor(() => document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-agent-mcp"][open] .agent-mcp-row').length >= 4, { timeout: 10000, what: 'the picker rows' }).catch(() => undefined);
                await quiet();
                await at('[data-testid="connectors-view"] [data-testid="cn-agent-mcp"][open]');
                await shot(1600, '09-agent-picker', 'A coding agent card with "MCP servers" open');

                await setWindowSize(ide, 900, 900);
                await quiet();
                await at('[data-testid="connectors-view"] [data-testid="cn-agent-mcp"][open]');
                await shot(900, '10-agent-picker-narrow', 'The picker at ~900 px');
                await click('[data-testid="connectors-view"] [data-mode="installed"]');
                await click('[data-mcp-id="srv-docs"] [data-action="mcp-tools"]');
                await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                await shot(900, '11-installed-narrow', 'Installed servers at ~900 px');
                await click('[data-testid="connectors-view"] [data-mode="catalog"]');
                await at('[data-testid="connectors-view"] [data-section="mcp"].cn-section');
                await shot(900, '12-catalog-narrow', 'The catalog at ~900 px');
                await evidence.check(`${tag}: no sideways scrolling in the Connectors tab at ~900 px`, async () => {
                    const over = await ide.exec(() => { const s = [...document.querySelectorAll('[data-testid="connectors-view"] .cn-scroll')].find((n) => n.offsetParent); return s.scrollWidth > s.clientWidth + 1; });
                    assert.equal(over, false);
                });
            } finally {
                await ide.close();
            }
        }
    },
};
