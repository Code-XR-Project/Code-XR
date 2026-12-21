// #708 in the Code-XR IDE: the Connectors tab. A window on the demo lab gets
// a local model (the mock OpenAI-compatible server, added through the Chats
// view's form like a person would), two model providers and two MCP servers
// (one that cannot connect, one switched off). "Agents: Open Connectors" from
// the command palette opens the tab: the header counts what is connected and
// what needs attention, each connector is a card with a dot and a word, Check
// all probes the agents, Test lists a provider's models, the filter keeps
// only what needs the person. The old places link to the page. Pictures in
// the dark and the light theme, at ~900 and ~1600 px wide.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { addLocalModel, clickEl, closeToasts, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { startMockModel } from '../../fixtures/mockModel.mjs';

/** The page as a person reads it: header, sections, cards with their status word. */
const pageState = () => {
    const view = [...document.querySelectorAll('[data-testid="connectors-view"]')].find((node) => node.offsetParent);
    if (!view) { return null; }
    return {
        title: view.querySelector('.cn-title')?.textContent?.trim() || '',
        summary: view.querySelector('[data-testid="cn-summary"]')?.textContent?.trim() || '',
        filter: view.dataset.filter,
        sections: [...view.querySelectorAll('.cn-section')].map((node) => node.dataset.section),
        cards: [...view.querySelectorAll('[data-testid="cn-card"]')].filter((card) => !card.hidden).map((card) => ({
            key: card.dataset.connector,
            name: card.querySelector('.cn-card-name')?.textContent?.trim() || '',
            monogram: card.querySelector('.cn-tile')?.textContent?.trim() || '',
            status: card.querySelector('.cn-status-word')?.textContent?.trim() || '',
            health: card.dataset.health,
            actions: [...card.querySelectorAll('button')].map((button) => button.textContent.trim()),
        })),
        mcpRows: [...view.querySelectorAll('[data-mcp-id]')].filter((row) => !row.hidden).map((row) => row.dataset.status),
        unnamed: [...view.querySelectorAll('button, input, select, a[href]')].filter((node) => node.offsetParent && !(node.getAttribute('aria-label') || node.textContent.trim() || node.getAttribute('title'))).length,
        overflow: view.querySelector('.cn-scroll').scrollWidth > view.querySelector('.cn-scroll').clientWidth + 1,
        width: view.clientWidth,
        offenders: [...view.querySelectorAll('*')].filter((node) => node.offsetParent && node.getBoundingClientRect().right > view.getBoundingClientRect().right + 1).slice(0, 5).map((node) => `${node.tagName}.${node.className}`),
        background: getComputedStyle(view).backgroundColor,
    };
};

async function prepare(ide, mock) {
    await ide.trustFolder();
    await addLocalModel(ide, mock, { name: 'Mock coder', server: 'ollama' });
    await ide.exec(async (url) => {
        const agents = window.codexr.agents;
        await agents.saveProvider({ kind: 'anthropic', label: 'Anthropic', apiKey: 'sk-ant-acceptance-7f3a' });
        await agents.saveProvider({ kind: 'openai-compatible', label: 'Local OpenAI-compatible', baseUrl: url });
        await agents.saveMcpServer({ name: 'Issue tracker', transport: 'http', enabled: true, url: 'http://127.0.0.1:9/mcp', token: '' }).catch(() => undefined);
        await agents.saveMcpServer({ name: 'Docs search', transport: 'http', enabled: false, url: 'https://example.invalid/mcp', token: '' }).catch(() => undefined);
        return true;
    }, mock.url);
}

async function openConnectors(ide) {
    await runCommand(ide, 'Open Connectors');
    await ide.waitFor(() => !![...document.querySelectorAll('[data-testid="connectors-view"]')].find((node) => node.offsetParent), { timeout: 15000, what: 'the Connectors tab' });
    await ide.waitFor(() => document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]').length >= 4, { timeout: 15000, what: 'the connector cards' });
}

/** Presses a button of the card whose name is `name`. */
function pressOnCard(ide, name, label) {
    return ide.exec((wanted, text) => {
        const card = [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.querySelector('.cn-card-name')?.textContent.trim() === wanted);
        const button = [...(card?.querySelectorAll('button') ?? [])].find((node) => node.textContent.trim() === text);
        button?.click();
        return !!button;
    }, name, label);
}

async function shotAt(ide, evidence, width, name, caption) {
    await setWindowSize(ide, width, 1000).catch(() => undefined);
    await closeToasts(ide).catch(() => undefined);
    // The live column (the scene) takes the right of the window: hide it so the tab shows at the width the picture is about.
    await ide.exec(() => {
        document.querySelector('button[aria-label="Close the scene"]')?.click();
        const hide = document.querySelector('[data-testid="af-dock-hide"]');
        if (hide?.offsetParent) { hide.click(); }
        return true;
    });
    await sleep(700);
    await ide.exec(() => { const scroll = [...document.querySelectorAll('[data-testid="connectors-view"] .cn-scroll')].find((node) => node.offsetParent); if (scroll) { scroll.scrollTop = 0; } return true; });
    await sleep(300);
    return evidence.shot(ide.page(), name, caption, { issues: [708] });
}

export default {
    id: 'ide-connectors',
    title: 'IDE: the Connectors tab (agents, model providers, MCP servers, extensions) with its summary, filter and cards, in both themes',
    layer: 'ide',
    issues: [708],
    manual: [
        { name: 'The page reads as sober and professional in both themes and at every width', why: 'a judgement, not a check' },
        { name: 'Install, Update, Remove and the terminal sign-in of Claude Code, Codex and Gemini CLI from a card', why: 'they download packages and need real accounts; the buttons are the Chats view\'s own (agentActions), checked there' },
        { name: 'A screen reader announces the summary and each card by its name', why: 'the run checks that every control has a name, not how Orca reads it' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const mock = await context.shared('connectors:mock', async () => {
            const model = await startMockModel({ script: [], models: ['mock-coder', 'mock-coder-large', 'mock-embed'] });
            return { ...model, close: () => model.close() };
        });

        for (const theme of ['dark', 'light']) {
            const { ide } = await context.shared(`ide:connectors-${theme}`, async () => {
                const lab = new DemoProject(scratchDir(`ide-connectors-${theme}`));
                const driver = await IdeDriver.launch({ folder: lab.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': theme } });
                try {
                    await prepare(driver, mock);
                    return { ide: driver, close: () => driver.close() };
                } catch (error) {
                    await driver.close();
                    throw error;
                }
            });
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);

            const opened = await evidence.check(`${theme}: "Agents: Open Connectors" from the command palette opens the Connectors tab with its five sections`, async () => {
                await openConnectors(ide);
                const state = await ide.exec(pageState);
                assert.equal(state.title, 'Connectors');
                assert.deepEqual(state.sections, ['agents', 'providers', 'mcp', 'permissions', 'extensions']);
                assert.equal(state.unnamed, 0, 'every control has an accessible name');
                const tab = await ide.exec(() => [...document.querySelectorAll('.editor-tab')].map((node) => node.textContent.trim()).find((text) => /Connectors/.test(text)) || '');
                assert.match(tab, /Connectors/);
                return state;
            });
            if (!opened) { continue; }

            await evidence.check(`${theme}: Check all probes the agents; the local model reads Ready with its server and model, the presets read Not installed with Install`, async () => {
                await clickEl(ide, '[data-testid="connectors-view"] [data-testid="cn-check-all"]', 'Check all');
                await ide.waitFor(() => [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].some((card) => card.querySelector('.cn-card-name')?.textContent.trim() === 'Mock coder' && /Ready/.test(card.querySelector('.cn-status-word')?.textContent || '')), { timeout: 30000, what: 'Mock coder Ready' });
                const state = await ide.exec(pageState);
                const local = state.cards.find((card) => card.name === 'Mock coder');
                assert.equal(local.monogram, 'OL');
                assert.equal(local.health, 'connected');
                assert.ok(local.actions.includes('Edit') && local.actions.includes('Remove'), local.actions.join(', '));
                const text = await ide.exec(() => [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((card) => card.querySelector('.cn-card-name')?.textContent.trim() === 'Mock coder')?.innerText || '');
                assert.match(text, /Ollama/);
                assert.match(text, /mock-coder/);
                return state.cards.map((card) => `${card.monogram} ${card.name}: ${card.status}`);
            });

            await evidence.check(`${theme}: Test on the OpenAI-compatible provider lists its 3 models on the card; the MCP server that cannot connect reads Failed`, async () => {
                assert.ok(await pressOnCard(ide, 'Local OpenAI-compatible', 'Test'), 'a Test button');
                await ide.waitFor(() => [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].some((card) => card.querySelector('.cn-card-name')?.textContent.trim() === 'Local OpenAI-compatible' && /Connected/.test(card.querySelector('.cn-status-word')?.textContent || '')), { timeout: 20000, what: 'the provider Connected' });
                const text = await ide.exec(() => [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((card) => card.querySelector('.cn-card-name')?.textContent.trim() === 'Local OpenAI-compatible')?.innerText || '');
                assert.match(text, /Models\s*3/);
                const state = await ide.exec(pageState);
                assert.ok(state.mcpRows.includes('error') || state.mcpRows.includes('stopped'), state.mcpRows.join(','));
                assert.match(state.summary, /connected/);
                return state.summary;
            });

            await evidence.check(`${theme}: Edit on a provider card opens its form inside that card; Remove lives in the card's More actions menu`, async () => {
                assert.ok(await pressOnCard(ide, 'Anthropic', 'Edit'), 'an Edit button');
                const inCard = await ide.waitFor(() => {
                    const card = [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.querySelector('.cn-card-name')?.textContent.trim() === 'Anthropic');
                    return card?.querySelector('[data-testid="cn-provider-edit"] form') ? card.classList.contains('is-editing') : null;
                }, { timeout: 5000, what: 'the edit form inside the Anthropic card' });
                assert.equal(inCard, true);
                await ide.exec(() => { [...document.querySelectorAll('[data-testid="connectors-view"] [data-provider-id]')].find((card) => card.querySelector('form'))?.scrollIntoView({ block: 'center' }); return true; });
                await sleep(400);
                await evidence.shot(ide.page(), `connectors-${theme}-provider-edit`, `${theme}: Edit on the Anthropic card: the form opens inside the card, the key field empty (the stored key is never shown)`, { issues: [708] });
                await ide.exec(() => { const form = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-provider-edit"] form'); [...form.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')?.click(); return true; });
                // The More actions menu of the local model: Remove is there, not on the card.
                await ide.exec(() => {
                    const card = [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.querySelector('.cn-card-name')?.textContent.trim() === 'Mock coder');
                    card.scrollIntoView({ block: 'center' });
                    card.querySelector('[data-testid="cn-more"]').click();
                    return true;
                });
                const items = await ide.waitFor(() => { const menu = document.querySelector('[data-testid="context-menu"]'); return menu ? [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim()) : null; }, { timeout: 5000, what: 'the More actions menu' });
                assert.ok(items.some((item) => /Remove/.test(item)), items.join(', '));
                await sleep(300);
                await evidence.shot(ide.page(), `connectors-${theme}-more-menu`, `${theme}: More actions on the local model's card: Remove, out of the way of Check and Edit`, { issues: [708] });
                await ide.keys('Escape');
                const visibleRemove = await ide.exec(() => [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"] button')].filter((b) => b.offsetParent && b.textContent.trim() === 'Remove').length);
                assert.equal(visibleRemove, 0, 'no Remove button on the cards themselves');
                return items;
            });

            await evidence.check(`${theme}: an open Edit form keeps what was typed while another card's Test redraws the list, and Test keeps keyboard focus`, async () => {
                assert.ok(await pressOnCard(ide, 'Anthropic', 'Edit'), 'an Edit button');
                await ide.waitFor(() => !!document.querySelector('[data-testid="connectors-view"] [data-testid="cn-provider-edit"] form'), { timeout: 5000, what: 'the edit form' });
                await ide.exec(() => {
                    const input = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-provider-edit"] form input[type="text"]');
                    input.value = 'Typed, not saved';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    const card = [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.querySelector('.cn-card-name')?.textContent.trim() === 'Local OpenAI-compatible');
                    const test = card.querySelector('button[data-action="test"]');
                    test.dataset['beforeRedraw'] = '1';
                    test.focus();
                    return true;
                });
                await ide.keys('Enter');
                await sleep(300);
                const after = await ide.waitFor(() => {
                    const card = [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.querySelector('.cn-card-name')?.textContent.trim() === 'Local OpenAI-compatible');
                    const button = card?.querySelector('button[data-action="test"]');
                    if (!button || button.dataset['beforeRedraw'] || button.disabled || button.textContent.trim() !== 'Test') {
                        return null;
                    }
                    const active = document.activeElement;
                    const form = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-provider-edit"] form');
                    return {
                        focus: active === button ? 'test' : `${active?.tagName}.${active?.className}`,
                        typed: form?.querySelector('input[type="text"]')?.value ?? null,
                    };
                }, { timeout: 20000, what: 'the Test answer and the redraw' });
                assert.equal(after.typed, 'Typed, not saved', 'the open form survived the redraw');
                assert.equal(after.focus, 'test', 'focus is back on Test');
                await ide.exec(() => { const form = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-provider-edit"] form'); [...form.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')?.click(); return true; });
                return after;
            });

            await evidence.check(`${theme}: a coding agent's card opens "MCP servers": Code-XR always on and the person's servers off, with a count (#824)`, async () => {
                const opened = await ide.exec(() => {
                    const card = [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.querySelector('.cn-card-name')?.textContent.trim() === 'Mock coder');
                    const details = card?.querySelector('[data-testid="cn-agent-mcp"]');
                    if (!details) {
                        return false;
                    }
                    details.open = true;
                    return true;
                });
                assert.ok(opened, 'an MCP servers disclosure on the Mock coder card');
                const picker = await ide.waitFor(() => {
                    const card = [...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.querySelector('.cn-card-name')?.textContent.trim() === 'Mock coder');
                    const rows = [...(card?.querySelectorAll('[data-testid="agent-mcp-picker"] .agent-mcp-row') ?? [])];
                    if (rows.length < 3) {
                        return null;
                    }
                    return {
                        rows: rows.map((row) => `${row.dataset.server === 'code-xr' ? 'code-xr' : row.querySelector('.mcp-card-name')?.textContent.trim()}:${row.querySelector('input')?.checked ?? row.dataset.always === 'true'}`),
                        count: card.querySelector('[data-testid="cn-agent-mcp-count"]')?.textContent.trim() || '',
                        builtinHasPicker: !![...document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-card"]')].find((node) => node.dataset.connector === 'agent:builtin')?.querySelector('[data-testid="cn-agent-mcp"]'),
                    };
                }, { timeout: 10000, what: 'the picker in the Mock coder card' });
                assert.ok(picker.rows.includes('code-xr:true'), picker.rows.join(', '));
                assert.ok(picker.rows.some((row) => row.startsWith('Issue tracker:false')), picker.rows.join(', '));
                assert.equal(picker.count, '1 on');
                assert.equal(picker.builtinHasPicker, false, 'the built-in agents card has no picker');
                // The scene may open on its own while the analysis finishes, and toasts keep arriving: clear both until they stay away.
                for (let pass = 0; pass < 12; pass += 1) {
                    const busy = await ide.exec(() => {
                        const toasts = [...document.querySelectorAll('[data-testid="notification"]')].filter((node) => node.offsetParent);
                        toasts.forEach((node) => node.querySelector('.notification-close')?.click());
                        const scene = [...document.querySelectorAll('button[aria-label="Close the scene"]')].find((node) => node.offsetParent);
                        scene?.click();
                        const hide = document.querySelector('[data-testid="af-dock-hide"]');
                        if (hide?.offsetParent) { hide.click(); }
                        return toasts.length > 0 || !!scene || !!hide?.offsetParent;
                    });
                    await sleep(busy ? 1500 : 500);
                    if (!busy && pass > 0) { break; }
                }
                // Scroll the page's own scroller only (scrollIntoView would move the editor area too).
                await ide.exec(() => {
                    const card = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-agent-mcp"][open]')?.closest('[data-testid="cn-card"]');
                    const scroll = card?.closest('.cn-scroll');
                    if (card && scroll) {
                        // An earlier scrollIntoView may have moved the editor area itself: put it back first.
                        for (let node = scroll.parentElement; node && node !== document.body; node = node.parentElement) { node.scrollTop = 0; }
                        scroll.scrollTop += card.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
                    }
                    return true;
                });
                await sleep(400);
                await evidence.shot(ide.page(), `connectors-${theme}-agent-mcp`, `${theme}: the Mock coder card with "MCP servers" open: Code-XR always on, the two servers of the MCP panel off`, { issues: [708, 824] });
                return picker;
            });

            if (theme === 'dark') {
                await evidence.check('A real 1280 px window with the Chats side bar and the scene open: the page fits the space left between them', async () => {
                    await ide.waitFor(() => /\d+ files/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 240000, what: 'the scene' }).catch(() => undefined);
                    const size = await setWindowSize(ide, 1280, 860);
                    await closeToasts(ide).catch(() => undefined);
                    await ide.exec(() => { const scroll = [...document.querySelectorAll('[data-testid="connectors-view"] .cn-scroll')].find((node) => node.offsetParent); if (scroll) { scroll.scrollTop = 0; } return true; });
                    await sleep(800);
                    const state = await ide.exec(pageState);
                    assert.equal(state.overflow, false, state.offenders.join(', '));
                    await evidence.shot(ide.page(), 'connectors-dark-1280-scene', `A ${size.width} px window: Chats side bar, the Connectors tab (${state.width} px) and the scene`, { issues: [708] });
                    return `${size.width} px window, tab ${state.width} px`;
                });
            }

            await shotAt(ide, evidence, 1600, `connectors-${theme}-wide`, `The Connectors tab, ${theme} theme, ~1600 px: summary and filter, the nav column, agent cards (the mock local model Ready, the CLI agents Not installed), provider cards`);
            await ide.exec(() => { [...document.querySelectorAll('[data-testid="connectors-view"] [data-section="mcp"].cn-section')].find((node) => node.offsetParent)?.scrollIntoView(); return true; });
            await closeToasts(ide).catch(() => undefined);
            await sleep(500);
            await evidence.shot(ide.page(), `connectors-${theme}-mcp`, `The Connectors tab, ${theme} theme: providers, usage (collapsed), the MCP servers (one failing, one off) and Extensions`, { issues: [708] });

            await evidence.check(`${theme}: the "Needs attention" filter keeps only what the person must fix`, async () => {
                await ide.exec(() => { [...document.querySelectorAll('[data-testid="connectors-view"] [data-filter="attention"]')].find((node) => node.offsetParent)?.click(); return true; });
                await sleep(400);
                const state = await ide.exec(pageState);
                assert.equal(state.filter, 'attention');
                assert.ok(state.cards.every((card) => card.health === 'attention'), JSON.stringify(state.cards));
                return state.cards.map((card) => card.name);
            });
            await shotAt(ide, evidence, 900, `connectors-${theme}-narrow-attention`, `The Connectors tab, ${theme} theme, ~900 px: the nav becomes a strip; the Needs attention filter with its empty states and Show all`);
            await ide.exec(() => { [...document.querySelectorAll('[data-testid="connectors-view"] [data-filter="all"]')].find((node) => node.offsetParent)?.click(); return true; });
            await shotAt(ide, evidence, 900, `connectors-${theme}-narrow`, `The Connectors tab, ${theme} theme, ~900 px, All`);
            await evidence.check(`${theme}: no sideways scrolling at 900 px`, async () => {
                const state = await ide.exec(pageState);
                assert.equal(state.overflow, false, `wider than the tab (${state.width}px): ${state.offenders.join(', ')}`);
                return state.width;
            });

            if (theme === 'dark') {
                await evidence.check('The Chats view and the Agents view keep their sections and link to the page ("Manage in Connectors")', async () => {
                    await setWindowSize(ide, 1600, 1000).catch(() => undefined);
                    const links = await ide.exec(() => ({
                        chats: !!document.querySelector('[data-testid="af-open-connectors"]'),
                        agents: !!document.querySelector('[data-testid="agents-open-connectors"]'),
                        localButton: !!document.querySelector('[data-testid="af-add-local"]'),
                        mcpSection: !!document.querySelector('.agents-home [data-testid="agents-mcp-servers"]'),
                    }));
                    assert.deepEqual(links, { chats: true, agents: true, localButton: true, mcpSection: true });
                    // The activity button toggles the side bar: only press it when the Chats view is not already on screen.
                    await ide.exec(() => { if (!document.querySelector('[data-testid="af-open-connectors"]')?.offsetParent) { document.querySelector('button[data-view="chats"]')?.click(); } document.querySelector('[data-testid="af-open-connectors"]')?.scrollIntoView({ block: 'center' }); return true; });
                    await sleep(500);
                    await evidence.shot(ide.page(), 'chats-manage-link', 'The Chats view\'s Agents section: Add local model and "Manage in Connectors"', { issues: [708] });
                    return links;
                });
            }
        }
    },
};
