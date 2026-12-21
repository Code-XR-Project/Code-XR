// #855: the Connectors page in every state a person meets, for the round-2
// design review: populated (a ready local model, two providers, two MCP
// servers), empty (a fresh profile), loading (Check all in flight), an error
// (the agent list cannot be read), Spanish, and three widths (1600, 900 and
// the ~480 px editor column left when the side bar and the scene are open).
// The pictures are the deliverable; the checks are what each picture claims.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { addLocalModel, closeToasts, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { startMockModel } from '../../fixtures/mockModel.mjs';

const VIEW = '[data-testid="connectors-view"]';

async function openConnectors(ide) {
    await runCommand(ide, 'Open Connectors');
    await ide.waitFor((view) => !![...document.querySelectorAll(view)].find((node) => node.offsetParent), { timeout: 15000, what: 'the Connectors tab', args: [VIEW] });
    await sleep(600);
}

/** Clears toasts and, unless asked to keep it, the scene column and the dock, until they stay away. */
async function settle(ide, { keepScene = false } = {}) {
    for (let pass = 0; pass < 10; pass += 1) {
        const busy = await ide.exec((keep) => {
            const toasts = [...document.querySelectorAll('[data-testid="notification"]')].filter((node) => node.offsetParent);
            toasts.forEach((node) => node.querySelector('.notification-close')?.click());
            let scene = null;
            if (!keep) {
                scene = [...document.querySelectorAll('button[aria-label="Close the scene"]')].find((node) => node.offsetParent) ?? null;
                scene?.click();
                const hide = document.querySelector('[data-testid="af-dock-hide"]');
                if (hide?.offsetParent) { hide.click(); }
            }
            return toasts.length > 0 || !!scene;
        }, keepScene);
        await sleep(busy ? 1200 : 400);
        if (!busy && pass > 0) { break; }
    }
}

/** Scrolls the page's own scroller to a section (or the top), never the editor area. */
function scrollTo(ide, section) {
    return ide.exec((view, id) => {
        const root = [...document.querySelectorAll(view)].find((node) => node.offsetParent);
        const scroll = root?.querySelector('.cn-scroll');
        if (!scroll) { return false; }
        for (let node = scroll.parentElement; node && node !== document.body; node = node.parentElement) { node.scrollTop = 0; }
        const target = id ? root.querySelector(`[data-section="${id}"].cn-section`) : null;
        scroll.scrollTop = target ? scroll.scrollTop + target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12 : 0;
        return true;
    }, VIEW, section ?? null);
}

/**
 * What is wrong with the nav in a narrow tab (#855): a label cut inside its own entry, a second line
 * of entries, or an entry out of the nav's box on a side that does not fade to say the row scrolls.
 */
function clippedNav(ide) {
    return ide.exec((view) => {
        const root = [...document.querySelectorAll(view)].find((node) => node.offsetParent);
        const nav = root.querySelector('.cn-nav');
        if (!nav) { return ['no nav']; }
        const box = nav.getBoundingClientRect();
        const buttons = [...nav.querySelectorAll('button')];
        const problems = [];
        if (getComputedStyle(nav).flexDirection === 'row' && new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top))).size > 1) {
            problems.push('wraps');
        }
        for (const button of buttons) {
            const r = button.getBoundingClientRect();
            const name = button.textContent.trim();
            if (r.width === 0 || button.scrollWidth > button.clientWidth + 1) { problems.push(`cut: ${name}`); }
            if (r.right > box.right + 1 && !nav.classList.contains('has-more-end')) { problems.push(`hidden right, no fade: ${name}`); }
            if (r.left < box.left - 1 && !nav.classList.contains('has-more-start')) { problems.push(`hidden left, no fade: ${name}`); }
        }
        return problems;
    }, VIEW);
}

/** Focuses each nav entry in turn, as Tab does, and lists the ones left outside the visible part of the row. */
function navKeyboardReach(ide) {
    return ide.exec(async (view) => {
        const root = [...document.querySelectorAll(view)].find((node) => node.offsetParent);
        const nav = root.querySelector('.cn-nav');
        const hidden = [];
        for (const button of nav.querySelectorAll('button')) {
            button.focus();
            await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
            const box = nav.getBoundingClientRect();
            const r = button.getBoundingClientRect();
            if (r.left < box.left - 1 || r.right > box.right + 1) { hidden.push(button.textContent.trim()); }
        }
        const last = nav.querySelector('button:last-of-type');
        const state = { hidden, fadeStart: nav.classList.contains('has-more-start'), scrollbar: nav.offsetHeight - nav.clientHeight - parseFloat(getComputedStyle(nav).borderBottomWidth || '0'), last: last?.textContent.trim() };
        nav.querySelector('button')?.focus();
        return state;
    }, VIEW);
}

/** Resizes the window until the Connectors tab is about `width` px wide. */
async function tabToWidth(ide, width) {
    const tab = (await overflowOf(ide)).width;
    const inner = await ide.exec(() => window.innerWidth);
    await setWindowSize(ide, Math.max(640, inner - (tab - width)), 900).catch(() => undefined);
}

function overflowOf(ide) {
    return ide.exec((view) => {
        const root = [...document.querySelectorAll(view)].find((node) => node.offsetParent);
        const scroll = root.querySelector('.cn-scroll');
        return { width: root.clientWidth, overflow: scroll.scrollWidth > scroll.clientWidth + 1 };
    }, VIEW);
}

async function populate(ide, mock) {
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

async function launch(name, settings) {
    const lab = new DemoProject(scratchDir(`ide-connectors-gallery-${name}`));
    return IdeDriver.launch({ folder: lab.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, ...settings } });
}

export default {
    id: 'ide-connectors-gallery',
    title: 'IDE: the Connectors page in every state (populated, empty, loading, error, Spanish) and width, dark and light',
    layer: 'ide',
    issues: [855],
    manual: [
        { name: 'The page reads as a professional product next to Cursor, Zed and Claude Desktop', why: 'a judgement, not a check' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const mock = await context.shared('connectors-gallery:mock', async () => {
            const model = await startMockModel({ script: [], models: ['mock-coder', 'mock-coder-large', 'mock-embed'] });
            return { ...model, close: () => model.close() };
        });
        const shot = (ide, name, caption) => evidence.shot(ide.page(), name, caption, { issues: [855] });

        // CODEXR_GALLERY_PARTS=es (or dark,light) re-shoots only some windows.
        const parts = (process.env.CODEXR_GALLERY_PARTS || 'dark,light,es').split(',');
        for (const theme of ['dark', 'light'].filter((name) => parts.includes(name))) {
            const ide = await launch(theme, { 'workbench.colorTheme': theme });
            try {
                await populate(ide, mock);
                await setWindowSize(ide, 1600, 1000).catch(() => undefined);
                await openConnectors(ide);

                // Loading: Check all while the probes run.
                await ide.exec((view) => { [...document.querySelectorAll(`${view} [data-testid="cn-check-all"]`)].find((node) => node.offsetParent)?.click(); return true; }, VIEW);
                await sleep(150);
                await shot(ide, `connectors-${theme}-loading`, `${theme}: Check all in flight`);
                await ide.waitFor((view) => ![...document.querySelectorAll(`${view} .cn-card[data-tone="busy"]`)].length, { timeout: 30000, what: 'the probes', args: [VIEW] }).catch(() => undefined);

                await settle(ide);
                await scrollTo(ide, null);
                await shot(ide, `connectors-${theme}-wide`, `${theme}, 1600 px: header, summary, filter, agents`);
                await scrollTo(ide, 'providers');
                await sleep(300);
                await shot(ide, `connectors-${theme}-wide-providers`, `${theme}, 1600 px: model providers`);
                await scrollTo(ide, 'permissions');
                await sleep(300);
                await shot(ide, `connectors-${theme}-wide-permissions`, `${theme}, 1600 px: permissions and extensions`);

                await setWindowSize(ide, 900, 1000).catch(() => undefined);
                await settle(ide);
                await scrollTo(ide, null);
                await evidence.check(`${theme}: no sideways scrolling at 900 px`, async () => {
                    const state = await overflowOf(ide);
                    assert.equal(state.overflow, false);
                    return `tab ${state.width} px`;
                });
                await shot(ide, `connectors-${theme}-narrow`, `${theme}, 900 px window`);

                // The editor column left between the side bar and the scene.
                await ide.waitFor(() => /\d+ files/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 240000, what: 'the scene' }).catch(() => undefined);
                await setWindowSize(ide, 1440, 900).catch(() => undefined);
                await ide.exec(() => { const chats = document.querySelector('button[data-view="chats"][aria-pressed="false"]'); chats?.click(); return true; }).catch(() => undefined);
                await settle(ide, { keepScene: true });
                // Bring the tab itself to ~460 px, the editor column the visual review measured beside the scene.
                await tabToWidth(ide, 460);
                await settle(ide, { keepScene: true });
                await scrollTo(ide, null);
                await evidence.check(`${theme}: the editor column beside the scene (~440-480 px) has no sideways scrolling and no clipped nav`, async () => {
                    const state = await overflowOf(ide);
                    assert.equal(state.overflow, false);
                    const clipped = await clippedNav(ide);
                    assert.deepEqual(clipped, []);
                    return `tab ${state.width} px`;
                });
                await evidence.check(`${theme}: in the narrow column the sections are one scrolling row; Tab reaches every entry in view, with no scrollbar`, async () => {
                    const reach = await navKeyboardReach(ide);
                    assert.deepEqual(reach.hidden, []);
                    assert.ok(reach.scrollbar <= 0, `a scrollbar of ${reach.scrollbar} px`);
                    return JSON.stringify(reach);
                });
                await shot(ide, `connectors-${theme}-column`, `${theme}: the Connectors tab in the editor column beside the scene`);
            } finally {
                await ide.close();
            }
        }

        // Spanish, and an empty profile: nothing added, then the agent list failing.
        if (!parts.includes('es')) { return; }
        const es = await launch('es-empty', { 'workbench.colorTheme': 'dark', locale: 'es' });
        try {
            await es.trustFolder('Confiar en la carpeta');
            await setWindowSize(es, 1600, 1000).catch(() => undefined);
            await runCommand(es, 'Conectores').catch(() => undefined);
            const found = await es.waitFor((view) => !![...document.querySelectorAll(view)].find((node) => node.offsetParent), { timeout: 8000, what: 'the Connectors tab', args: [VIEW] }).catch(() => false);
            if (!found) {
                await openConnectors(es);
            }
            await settle(es);
            await scrollTo(es, null);
            await shot(es, 'connectors-es-dark-empty', 'Spanish, dark, a fresh profile: no local model, no provider, no MCP server');
            await scrollTo(es, 'providers');
            await sleep(300);
            await shot(es, 'connectors-es-dark-empty-providers', 'Spanish, dark, empty providers and MCP servers');
            await setWindowSize(es, 900, 1000).catch(() => undefined);
            await settle(es);
            await scrollTo(es, null);
            await shot(es, 'connectors-es-dark-narrow', 'Spanish, dark, 900 px');
            await tabToWidth(es, 460);
            await settle(es);
            await scrollTo(es, null);
            await evidence.check('Spanish: a ~460 px tab has no sideways scrolling; the nav is one row, no entry cut, faded where it scrolls', async () => {
                const state = await overflowOf(es);
                assert.equal(state.overflow, false);
                assert.deepEqual(await clippedNav(es), []);
                return `tab ${state.width} px`;
            });
            await shot(es, 'connectors-es-dark-column', 'Spanish, dark, a ~460 px tab');

            // Error: the agent list cannot be read. window.codexr is frozen (#481), so the
            // IPC cannot be made to fail from the page: the view's own error markup is
            // staged in the agents slot instead, to review how it looks.
            await setWindowSize(es, 1600, 1000).catch(() => undefined);
            await es.exec((view) => {
                const root = [...document.querySelectorAll(view)].find((node) => node.offsetParent);
                const slot = root.querySelector('[data-section="agents"] .cn-notice-slot');
                root.querySelector('[data-testid="cn-agents"]')?.replaceChildren();
                const box = document.createElement('div');
                box.className = 'ui-empty cn-empty is-error';
                box.dataset.tone = 'crit';
                box.setAttribute('role', 'alert');
                const title = document.createElement('p');
                title.className = 'ui-empty-title';
                title.textContent = 'No se pudieron leer los conectores';
                const text = document.createElement('p');
                text.className = 'ui-empty-text';
                text.textContent = 'El proceso auxiliar no ha respondido.';
                const actions = document.createElement('div');
                actions.className = 'ui-empty-actions';
                const retry = document.createElement('button');
                retry.className = 'ui-button is-primary is-sm cn-action';
                retry.textContent = 'Reintentar';
                actions.append(retry);
                // The glyph tile the view draws since #855 (the same alert path as connectorsView.ts).
                const glyph = document.createElement('span');
                glyph.className = 'ui-empty-icon';
                glyph.setAttribute('aria-hidden', 'true');
                glyph.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path></svg>';
                box.append(glyph, title, text, actions);
                slot?.replaceChildren(box);
                return !!slot;
            }, VIEW);
            await sleep(800);
            await settle(es);
            await scrollTo(es, null);
            await shot(es, 'connectors-es-dark-error', 'Spanish, dark: the agent list cannot be read');
        } finally {
            await es.close();
        }
    },
};
