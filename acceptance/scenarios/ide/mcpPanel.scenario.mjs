// #709 / #710: the MCP panel in the real IDE window. Seeds a profile with four
// servers (a real stdio server written here, a remote one, one whose command is
// missing, one turned off), then: the cards, Test connection with its result,
// a tool switch, the error strip and the log, the catalog and a catalog detail,
// the Import JSON preview and the custom form with an environment variable row.
//
// The panel is mounted in the Agents side bar today; the Connectors page (#708)
// mounts the same element full width. To show the wide layout before #708
// lands, the scenario also re-parents the panel into a full-width overlay over
// the editor area (the same element, its listeners intact).
//
// Screenshots: CODEXR_MCP_SHOTS=<dir> also copies them there, named <theme>-<w>-<step>.png.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { launchIsolated, skipLaunchAnimation, sleep } from '../../lib/overnightHelpers.mjs';
import { closeToasts, setWindowSize } from '../../lib/agentchatHelpers.mjs';

const FAKE_SERVER = `
const readline = require('node:readline');
process.stderr.write('docs-search 0.3.1 starting on stdio\\n');
process.stderr.write('index loaded: 1,284 pages\\n');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const tools = [
  { name: 'search_docs', description: 'Full-text search over the project documentation, ranked by relevance.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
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

function seed(profile, serverFile) {
    const dir = path.join(profile, 'agents');
    fs.mkdirSync(dir, { recursive: true });
    const servers = [
        {
            id: 'srv-docs', name: 'Docs search', slug: 'docs-search', transport: 'stdio', command: process.execPath, args: [serverFile], url: '', enabled: true,
            tools: [], envNames: ['DOCS_API_KEY'], disabledTools: [],
        },
        {
            id: 'srv-github', name: 'GitHub', slug: 'github', transport: 'http', command: '', args: [], url: 'https://api.githubcopilot.com/mcp/', enabled: true, catalogId: 'github',
            tools: [tool('search_code', 'Search code across GitHub repositories.'), tool('list_issues', 'List issues of a repository, with filters.'), tool('create_issue', 'Open a new issue.'), tool('create_pull_request', 'Open a pull request from a branch.'), tool('merge_pull_request', 'Merge a pull request.'), tool('get_file_contents', 'Read a file or a folder listing.')],
            envNames: [], disabledTools: ['merge_pull_request', 'create_pull_request'], serverInfo: 'github-mcp-server 0.20.1',
        },
        {
            id: 'srv-pg', name: 'Postgres', slug: 'postgres', transport: 'stdio', command: 'uvx-not-installed', args: ['postgres-mcp', '--access-mode=restricted'], url: '', enabled: true, catalogId: 'postgres',
            tools: [], envNames: ['DATABASE_URI'], disabledTools: [],
        },
        {
            id: 'srv-memory', name: 'Memory', slug: 'memory', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], url: '', enabled: false, catalogId: 'memory',
            tools: [tool('create_entities', 'Create entities in the knowledge graph.'), tool('read_graph', 'Read the whole graph.')], envNames: [], disabledTools: [],
        },
    ];
    fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ servers }, null, 2));
}

const IMPORT_JSON = `{
  // Claude Desktop
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "brave-search": { "command": "npx", "args": ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"], "env": { "BRAVE_API_KEY": "BSA-not-a-real-key" } },
    "github": { "url": "https://api.githubcopilot.com/mcp/" },
    "legacy": { "type": "sse", "url": "https://example.com/sse" },
    "notion": { "command": "npx", "args": ["-y", "@notionhq/notion-mcp-server"], "env": { "NOTION_TOKEN": "\${input:notion}" } },
    "preload": { "command": "node", "args": ["server.js"], "env": { "NODE_OPTIONS": "--require ./evil.js" } }
  }
}`;

export default {
    id: 'ide-mcp-panel',
    title: 'IDE: the MCP panel (catalog, import, env secrets, tool switches, test, log)',
    layer: 'ide',
    issues: [709, 710],
    manual: [],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const extra = process.env.CODEXR_MCP_SHOTS || null;
        const themes = (process.env.CODEXR_MCP_THEMES || 'dark,light').split(',');
        for (const theme of themes) {
            const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-mcp-'));
            const serverFile = path.join(work, 'docs-search-server.cjs');
            fs.writeFileSync(serverFile, FAKE_SERVER);
            const profile = path.join(work, 'profile');
            seed(profile, serverFile);
            const settings = { 'workbench.colorTheme': theme, 'workbench.welcomeTour': false, 'workbench.startupAnimation': false };
            fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings, null, 2));
            const { ide } = await launchIsolated({ profile, settings });
            const shot = async (width, step, caption) => {
                await sleep(500);
                const file = path.join(work, `${theme}-${width}-${step}.png`);
                await ide.screenshot(file);
                evidence.addShot(file, `${theme}-${width}-${step}`, caption);
                if (extra) {
                    fs.mkdirSync(extra, { recursive: true });
                    fs.copyFileSync(file, path.join(extra, `${theme}-${width}-${step}.png`));
                }
            };
            const click = (selector) => ide.exec((sel) => {
                const node = [...document.querySelectorAll(sel)].find((candidate) => candidate.getClientRects().length > 0);
                node?.scrollIntoView({ block: 'nearest' });
                node?.click();
                return Boolean(node);
            }, selector);
            const menu = async (serverId, item) => {
                assert.ok(await click(`[data-mcp-id="${serverId}"] [data-action="mcp-more"]`), 'the overflow menu button');
                await sleep(200);
                assert.ok(await click(`[data-testid="${item}"]`), item);
            };
            try {
                await skipLaunchAnimation(ide).catch(() => {});
                await ide.trustFolder().catch(() => {});
                await closeToasts(ide).catch(() => {});

                // ---- Narrow: the Agents side bar.
                await setWindowSize(ide, 1280, 860);
                await ide.exec(() => document.querySelector('button[data-view="chats"]')?.click());
                await sleep(500);
                await ide.exec(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Open'); b?.click(); });
                await ide.waitFor(() => document.querySelectorAll('[data-testid="mcp-panel"] [data-mcp-id]').length === 4, { timeout: 20000, what: 'the four seeded MCP servers' });
                await evidence.check(`${theme}: the panel lists the seeded servers with status words and tool counts`, async () => {
                    const cards = await ide.exec(() => [...document.querySelectorAll('[data-mcp-id]')].map((card) => ({
                        name: card.querySelector('.mcp-card-name')?.textContent,
                        status: card.querySelector('.mcp-status')?.textContent,
                        count: card.querySelector('.mcp-count')?.textContent,
                        tile: card.querySelector('.mcp-tile')?.textContent,
                    })));
                    assert.deepEqual(cards.map((card) => card.name), ['Docs search', 'GitHub', 'Postgres', 'Memory']);
                    assert.equal(cards[1].count, '6 tools · 2 off');
                    assert.equal(cards[1].tile, 'GH');
                    assert.equal(cards[3].status, 'Off');
                    return cards;
                });
                await ide.exec(() => document.querySelector('[data-testid="mcp-panel"]')?.scrollIntoView({ block: 'start' }));
                await shot(1280, '01-sidebar', 'The MCP panel in the Agents side bar (narrow layout)');

                // ---- Wide: the same element, full width over the editor area.
                await setWindowSize(ide, 1600, 1000);
                await ide.exec(() => {
                    const panel = document.querySelector('[data-testid="mcp-panel"]');
                    const host = document.createElement('div');
                    host.id = 'mcp-wide-host';
                    const bar = document.querySelector('.activity-bar, nav[aria-label]');
                    const left = bar ? bar.getBoundingClientRect().right : 48;
                    Object.assign(host.style, { position: 'fixed', top: '0', bottom: '22px', left: `${left}px`, right: '0', overflow: 'auto', background: 'var(--editor)', zIndex: '50', padding: '40px 0' });
                    const column = document.createElement('div');
                    Object.assign(column.style, { maxWidth: '1040px', margin: '0 auto', padding: '0 40px' });
                    host.append(column);
                    column.append(panel);
                    document.body.append(host);
                });
                await shot(1600, '02-installed', 'Installed servers, full width');

                await menu('srv-docs', 'mcp-menu-test');
                await ide.waitFor(() => Boolean(document.querySelector('[data-mcp-id="srv-docs"] [data-testid="mcp-test-result"]')), { timeout: 20000, what: 'the test result' });
                await evidence.check(`${theme}: Test connection shows the tools found and the time taken`, async () => {
                    const text = await ide.exec(() => document.querySelector('[data-mcp-id="srv-docs"] [data-testid="mcp-test-result"]')?.textContent ?? '');
                    assert.match(text, /Connected in \d+ ms, 4 tools/);
                    const live = await ide.exec(() => document.querySelector('[data-testid="mcp-panel"] [data-testid="mcp-live"]')?.textContent ?? '');
                    assert.match(live, /connected in \d+ ms/, 'announced once through the panel live region');
                    return `${text} | live: ${live}`;
                }, { issues: [710] });
                await click('[data-mcp-id="srv-docs"] [data-action="mcp-tools"]');
                await sleep(200);
                // Keyboard path: the switch keeps the focus through both redraws (busy, then saved).
                await ide.exec(() => {
                    const toggle = document.querySelector('[data-mcp-id="srv-docs"] [data-tool="rebuild_index"] .ui-switch');
                    toggle.focus();
                    toggle.click();
                });
                await ide.waitFor(() => document.querySelector('[data-mcp-id="srv-docs"] [data-tool="rebuild_index"]')?.dataset.enabled === 'false', { what: 'the tool switch' });
                await evidence.check(`${theme}: a keyboard toggle keeps the focus on the same switch after the redraw`, async () => {
                    const focused = await ide.exec(() => document.activeElement?.closest('[data-tool]')?.dataset.tool ?? document.activeElement?.tagName);
                    assert.equal(focused, 'rebuild_index');
                    return focused;
                }, { issues: [710] });
                await evidence.check(`${theme}: a tool turned off is listed as off and counted`, async () => {
                    const count = await ide.exec(() => document.querySelector('[data-mcp-id="srv-docs"] .mcp-count')?.textContent ?? '');
                    assert.equal(count, '4 tools · 1 off');
                    const tools = await ide.exec(() => window.codexr.agents.tools().then((list) => list.map((item) => item.name)));
                    assert.ok(tools.includes('mcp__docs-search__search_docs'));
                    assert.ok(!tools.includes('mcp__docs-search__rebuild_index'), 'not offered to agents');
                    return count;
                }, { issues: [710] });
                await click('[data-mcp-id="srv-github"] [data-action="mcp-tools"]');
                await shot(1600, '03-test-and-tools', 'Test connection result, and the tools of two servers with their switches');

                await click('[data-mcp-id="srv-github"] [data-action="mcp-tools"]');
                await click('[data-mcp-id="srv-docs"] [data-action="mcp-tools"]');
                await menu('srv-pg', 'mcp-menu-test');
                await ide.waitFor(() => Boolean(document.querySelector('[data-mcp-id="srv-pg"] [data-testid="mcp-error-strip"]')), { timeout: 20000, what: 'the error strip' });
                await click('[data-mcp-id="srv-pg"] [data-action="mcp-view-log"]');
                await ide.waitFor(() => /Failed/.test(document.querySelector('[data-mcp-id="srv-pg"] [data-testid="mcp-log"]')?.textContent ?? ''), { what: 'the log' });
                await menu('srv-docs', 'mcp-menu-log');
                await ide.waitFor(() => /index loaded/.test(document.querySelector('[data-mcp-id="srv-docs"] [data-testid="mcp-log"]')?.textContent ?? ''), { what: 'the stderr log' });
                await evidence.check(`${theme}: a failing server shows its first error line, and the log keeps stderr`, async () => {
                    const strip = await ide.exec(() => document.querySelector('[data-mcp-id="srv-pg"] [data-testid="mcp-error-strip"]')?.textContent ?? '');
                    assert.match(strip, /Could not start uvx-not-installed/);
                    const role = await ide.exec(() => document.querySelector('[data-mcp-id="srv-pg"] [data-testid="mcp-error-strip"]')?.getAttribute('role'));
                    assert.equal(role, null, 'no alert re-created on every redraw');
                    const log = await ide.exec(() => document.querySelector('[data-mcp-id="srv-docs"] [data-testid="mcp-log"]')?.textContent ?? '');
                    assert.match(log, /docs-search 0\.3\.1 starting on stdio/);
                    assert.match(log, /\(env: DOCS_API_KEY\)/);
                    return strip;
                }, { issues: [710] });
                await shot(1600, '04-error-and-log', 'Error strip with Retry and View log, and the server logs');

                // Catalog.
                await click('[data-mode="catalog"]');
                await ide.waitFor(() => document.querySelectorAll('[data-catalog-id]').length >= 15, { what: 'the catalog' });
                await ide.exec(() => document.getElementById('mcp-wide-host')?.scrollTo(0, 0));
                await shot(1600, '05-catalog', 'The catalog: search, categories, cards with monograms');
                await click('[data-category="data"]');
                await sleep(200);
                await click('[data-catalog-id="postgres"]');
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="mcp-catalog-detail"]')), { what: 'the detail' });
                await shot(1600, '06-catalog-detail', 'A catalog entry: what it needs, what will run, the secret field');
                await evidence.check(`${theme}: the catalog detail asks for the secret in a masked field`, async () => {
                    const type = await ide.exec(() => document.querySelector('[data-testid="mcp-input-DATABASE_URI"]')?.getAttribute('type'));
                    assert.equal(type, 'password');
                }, { issues: [709] });

                // Import JSON.
                await click('[data-action="import-mcp-json"]');
                await ide.exec((json) => {
                    const area = document.querySelector('[data-testid="mcp-import-text"]');
                    area.value = json;
                    area.dispatchEvent(new Event('input', { bubbles: true }));
                }, IMPORT_JSON);
                await ide.waitFor(() => document.querySelectorAll('[data-testid="mcp-import-preview"] li').length === 6, { what: 'the import preview' });
                await evidence.check(`${theme}: the import preview flags duplicates and what it cannot import, and shows no secret`, async () => {
                    const rows = await ide.exec(() => [...document.querySelectorAll('[data-testid="mcp-import-preview"] li')].map((row) => ({ key: row.dataset.key, importable: row.dataset.importable, text: row.textContent })));
                    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
                    assert.equal(byKey.github.importable, 'false');
                    assert.match(byKey.github.text, /Already added as GitHub/);
                    assert.equal(byKey.legacy.importable, 'false');
                    assert.equal(byKey['brave-search'].importable, 'true');
                    assert.equal(byKey.preload.importable, 'false', 'the preview refuses what the import would refuse');
                    assert.match(byKey.preload.text, /NODE_OPTIONS cannot be set/);
                    assert.ok(!rows.some((row) => row.text.includes('BSA-not-a-real-key')));
                    return rows.map((row) => `${row.key}: ${row.importable}`);
                }, { issues: [709] });
                await ide.exec(() => document.getElementById('mcp-wide-host')?.scrollTo(0, 0));
                await shot(1600, '07-import', 'Import JSON: preview with checkboxes, duplicates and problems explained');

                // Custom form.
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
                });
                await shot(1600, '08-custom-form', 'Add custom: command, arguments and a masked environment variable');

                // Narrow again, back in the side bar width.
                await setWindowSize(ide, 900, 860);
                await ide.exec(() => {
                    const host = document.getElementById('mcp-wide-host');
                    const column = host?.firstElementChild;
                    if (column) { column.style.maxWidth = '320px'; column.style.margin = '0'; column.style.padding = '0 12px'; }
                });
                await click('[data-action="cancel"]');
                await click('[data-mcp-id="srv-docs"] [data-action="mcp-tools"]');
                await shot(900, '09-narrow-320', 'The same panel at 320px: cards stack their status under the name');
                await click('[data-mode="catalog"]');
                await shot(900, '10-narrow-catalog', 'The catalog at 320px');
            } finally {
                await ide.close();
            }
        }
    },
};
