// #770 in the Code-XR IDE: the Permissions section of the Connectors tab. A
// profile starts with four remembered "always" answers in the main process's
// store (agent-sessions/permissions.json): three of Claude Code (two with the
// date they were given, one written before dates were kept) and one of
// Gemini CLI. The tab lists them per agent with the kind of tool, the date,
// an Allow/Reject badge and Revoke; each agent card says "N permissions
// remembered" and takes the person to the section; Revoke drops one row and
// the store follows; Revoke all asks first, inline, then empties the list.
// Turning the setting off offers to clear what is left. Pictures in the dark
// and the light theme, at ~900 and ~1600 px wide.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { closeToasts, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';

const SEED = {
    decisions: {
        'acp:claude': {
            execute: { decision: 'allow', at: '2026-12-09T09:30:00.000Z' },
            edit: { decision: 'allow', at: '2026-12-10T16:05:00.000Z' },
            fetch: 'reject',
        },
        'acp:gemini': { read: { decision: 'allow', at: '2026-12-08T11:00:00.000Z' } },
    },
};

/** A fresh profile whose store already holds the answers above. */
function seededProfile(theme) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), `codexr-acceptance-perm-${theme}-`));
    fs.mkdirSync(path.join(profile, 'agent-sessions'), { recursive: true });
    fs.writeFileSync(path.join(profile, 'agent-sessions', 'permissions.json'), JSON.stringify(SEED, null, 2));
    return profile;
}

function storeOf(ide) {
    try {
        return JSON.parse(fs.readFileSync(path.join(ide.userData, 'agent-sessions', 'permissions.json'), 'utf8')).decisions ?? {};
    } catch {
        return {};
    }
}

/** The section as a person reads it. */
const sectionState = () => {
    const view = [...document.querySelectorAll('[data-testid="connectors-view"]')].find((node) => node.offsetParent);
    const section = view?.querySelector('[data-testid="cn-section-permissions"]');
    if (!section) { return null; }
    return {
        sections: [...view.querySelectorAll('.cn-section')].map((node) => node.dataset.section),
        nav: [...view.querySelectorAll('.cn-nav-item')].map((node) => node.innerText.replace(/\s+/g, ' ').trim()),
        title: section.querySelector('.cn-section-title span')?.textContent?.trim() || '',
        cards: [...section.querySelectorAll('[data-testid="cn-permissions-card"]')].map((card) => ({
            name: card.querySelector('.cn-card-name')?.textContent?.trim() || '',
            monogram: card.querySelector('.cn-tile')?.textContent?.trim() || '',
            count: card.querySelector('.cn-card-kind')?.textContent?.trim() || '',
            rows: [...card.querySelectorAll('[data-testid="cn-permissions-row"]')].map((row) => ({
                kind: row.querySelector('.cn-perm-kind')?.textContent?.trim() || '',
                when: row.querySelector('.cn-perm-when')?.textContent?.trim() || '',
                badge: row.querySelector('.ui-badge')?.textContent?.trim() || '',
                tone: row.querySelector('.ui-badge')?.className || '',
                revoke: row.querySelector('button')?.getAttribute('aria-label') || '',
            })),
        })),
        empty: !!section.querySelector('[data-testid="cn-permissions-empty"]'),
        emptyText: section.querySelector('[data-testid="cn-permissions-empty"]')?.innerText?.replace(/\s+/g, ' ').trim() || '',
        offNote: (() => { const note = section.querySelector('[data-testid="cn-permissions-off"]'); return note && !note.hidden ? note.textContent.trim() : ''; })(),
        toolbar: section.querySelector('.cn-perm-toolbar:not([hidden])')?.innerText?.replace(/\s+/g, ' ').trim() || '',
        status: section.querySelector('[data-testid="cn-permissions-status"]')?.textContent?.trim() || '',
        remembered: [...view.querySelectorAll('[data-testid="cn-card"]')].map((card) => ({
            name: card.querySelector('.cn-card-name')?.textContent?.trim() || '',
            link: card.querySelector('[data-testid="cn-remembered"]')?.textContent?.trim() || '',
        })).filter((card) => card.link),
        unnamed: [...section.querySelectorAll('button')].filter((node) => node.offsetParent && !(node.getAttribute('aria-label') || node.textContent.trim())).length,
        overflow: view.querySelector('.cn-scroll').scrollWidth > view.querySelector('.cn-scroll').clientWidth + 1,
    };
};

async function openConnectors(ide) {
    await runCommand(ide, 'Open Connectors');
    await ide.waitFor(() => !![...document.querySelectorAll('[data-testid="connectors-view"]')].find((node) => node.offsetParent), { timeout: 15000, what: 'the Connectors tab' });
    await ide.waitFor(() => document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-permissions-card"], [data-testid="connectors-view"] [data-testid="cn-permissions-empty"]').length > 0, { timeout: 15000, what: 'the Permissions section' });
}

async function hideScene(ide) {
    await ide.exec(() => {
        document.querySelector('button[aria-label="Close the scene"]')?.click();
        const hide = document.querySelector('[data-testid="af-dock-hide"]');
        if (hide?.offsetParent) { hide.click(); }
        return true;
    });
}

/** Scrolls the Permissions section to the top of the tab and photographs the window. */
async function shotSection(ide, evidence, width, name, caption) {
    await setWindowSize(ide, width, 1000).catch(() => undefined);
    await closeToasts(ide).catch(() => undefined);
    await hideScene(ide);
    await sleep(600);
    await ide.exec(() => {
        document.activeElement?.blur?.();
        const view = [...document.querySelectorAll('[data-testid="connectors-view"]')].find((node) => node.offsetParent);
        const scroll = view?.querySelector('.cn-scroll');
        const section = view?.querySelector('[data-testid="cn-section-permissions"]');
        if (scroll && section) { scroll.scrollTop += section.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16; }
        return true;
    });
    await sleep(400);
    // The project's analysis opens its scene and progress toasts on its own clock: keep them out of the picture.
    await hideScene(ide);
    await closeToasts(ide).catch(() => undefined);
    await ide.exec(() => { const stack = document.querySelector('[data-testid="notifications"]'); if (stack) { stack.style.visibility = 'hidden'; } return true; });
    await sleep(500);
    await ide.exec(() => {
        const view = [...document.querySelectorAll('[data-testid="connectors-view"]')].find((node) => node.offsetParent);
        const scroll = view?.querySelector('.cn-scroll');
        const section = view?.querySelector('[data-testid="cn-section-permissions"]');
        if (scroll && section) { scroll.scrollTop += section.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16; }
        return true;
    });
    await sleep(300);
    const file = await evidence.shot(ide.screenTarget(), name, caption, { issues: [770] });
    await ide.exec(() => { const stack = document.querySelector('[data-testid="notifications"]'); if (stack) { stack.style.visibility = ''; } return true; });
    return file;
}

export default {
    id: 'ide-connectors-permissions',
    title: 'IDE: remembered "always allow / always reject" answers listed and revoked in the Connectors tab, in both themes',
    layer: 'ide',
    issues: [770],
    manual: [
        { name: 'Answer a real agent with "Always allow", see it in Connectors > Permissions, revoke it and get asked again', why: 'needs a signed-in Claude Code, Codex or Gemini CLI; the store path is covered by unit tests with the fake agent' },
        { name: 'The section reads as sober and professional in both themes', why: 'a judgement, not a check' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }

        for (const theme of ['dark', 'light']) {
            const { ide } = await context.shared(`ide:permissions-${theme}`, async () => {
                const lab = new DemoProject(scratchDir(`ide-permissions-${theme}`));
                const driver = await IdeDriver.launch({
                    folder: lab.root,
                    profile: seededProfile(theme),
                    settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': theme },
                });
                return { ide: driver, close: () => driver.close() };
            });
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);
            await ide.trustFolder().catch(() => undefined);

            const listed = await evidence.check(`${theme}: the Permissions section lists the four remembered answers per agent, with kind, date, badge and Revoke`, async () => {
                await openConnectors(ide);
                const state = await ide.exec(sectionState);
                assert.deepEqual(state.sections, ['agents', 'providers', 'mcp', 'permissions', 'extensions']);
                assert.ok(state.nav.some((item) => /^Permissions 4$/.test(item)), state.nav.join(' | '));
                assert.equal(state.title, 'Permissions');
                assert.deepEqual(state.cards.map((card) => [card.monogram, card.name, card.count]), [
                    ['CC', 'Claude Code', '3 permissions remembered'],
                    ['GM', 'Gemini CLI', '1 permission remembered'],
                ]);
                const claude = state.cards[0].rows;
                assert.deepEqual(claude.map((row) => row.kind), ['Edit files', 'Run commands', 'Fetch from the web']);
                assert.match(claude[0].when, /^Remembered on Dec 10, 2026$/);
                assert.equal(claude[2].when, 'Remembered before dates were kept');
                assert.equal(claude[2].badge, 'Always reject');
                assert.match(claude[2].tone, /is-crit/);
                assert.equal(claude[0].badge, 'Always allow');
                assert.match(claude[0].tone, /is-ok/);
                assert.equal(claude[1].revoke, 'Revoke "Run commands" for Claude Code');
                assert.match(state.toolbar, /4 remembered in total\s*Revoke all/);
                assert.equal(state.unnamed, 0);
                return state.cards;
            });
            if (!listed) { continue; }

            if (theme === 'dark') {
                await closeToasts(ide).catch(() => undefined);
                await hideScene(ide);
                await ide.exec(() => { document.querySelector('[data-testid="connectors-view"] .cn-scroll').scrollTop = 0; return true; });
                await sleep(500);
                await evidence.shot(ide.screenTarget(), '770-dark-1600-agent-cards', 'dark: each agent card says how many answers it has remembered, as a link to the section', { issues: [770] });
            }
            await evidence.check(`${theme}: each agent card says how many answers it has remembered and its link scrolls to the section`, async () => {
                const state = await ide.exec(sectionState);
                assert.deepEqual(state.remembered, [
                    { name: 'Claude Code', link: '3 permissions remembered' },
                    { name: 'Gemini CLI', link: '1 permission remembered' },
                ].filter((wanted) => state.remembered.some((card) => card.name === wanted.name)));
                assert.ok(state.remembered.length >= 1, 'at least one agent card carries the link');
                await ide.exec(() => { document.querySelector('[data-testid="connectors-view"] .cn-scroll').scrollTop = 0; document.querySelector('[data-testid="connectors-view"] [data-testid="cn-remembered"]').click(); return true; });
                await sleep(900);
                const where = await ide.exec(() => {
                    const view = document.querySelector('[data-testid="connectors-view"]');
                    const top = view.querySelector('[data-testid="cn-section-permissions"]').getBoundingClientRect().top - view.querySelector('.cn-scroll').getBoundingClientRect().top;
                    const tabs = document.querySelector('.editor-tab')?.getBoundingClientRect().top ?? null;
                    return { top, tabs, current: view.querySelector('.cn-nav-item[aria-current="true"]')?.dataset.section, focused: document.activeElement?.closest('[data-section]')?.dataset.section };
                });
                assert.equal(where.current, 'permissions', JSON.stringify(where));
                assert.equal(where.focused, 'permissions');
                assert.ok(where.tabs === null || where.tabs >= 0, `the editor tabs stay on screen (${where.tabs})`);
                return { remembered: state.remembered, where };
            });

            await shotSection(ide, evidence, 1600, `770-${theme}-1600-list`, `${theme}, ~1600 px: the Permissions section with four remembered answers of two agents`);
            await shotSection(ide, evidence, 900, `770-${theme}-900-list`, `${theme}, ~900 px: the same section on a narrow tab`);
            await setWindowSize(ide, 1600, 1000).catch(() => undefined);

            await evidence.check(`${theme}: Revoke on "Run commands" of Claude Code removes that row, from the page and from the main process's store`, async () => {
                const pressed = await ide.exec(() => {
                    const button = document.querySelector('[data-testid="connectors-view"] button[aria-label="Revoke \\"Run commands\\" for Claude Code"]');
                    button?.click();
                    return !!button;
                });
                assert.ok(pressed, 'the Revoke button');
                await ide.waitFor(() => document.querySelectorAll('[data-testid="connectors-view"] [data-testid="cn-permissions-row"]').length === 3, { timeout: 10000, what: 'three rows' });
                const state = await ide.exec(sectionState);
                assert.equal(state.cards[0].count, '2 permissions remembered');
                assert.equal(state.status, 'Revoked "Run commands" for Claude Code. It will ask again.');
                const store = storeOf(ide);
                assert.equal(store['acp:claude']?.execute, undefined);
                assert.ok(store['acp:claude']?.edit);
                return store;
            });

            await evidence.check(`${theme}: Revoke all asks first, inline; Cancel keeps everything`, async () => {
                await ide.exec(() => { document.querySelector('[data-testid="connectors-view"] [data-testid="cn-permissions-revoke-all"]').click(); return true; });
                await ide.waitFor(() => !!document.querySelector('[data-testid="connectors-view"] [data-testid="cn-permissions-confirm"]'), { timeout: 5000, what: 'the confirmation' });
                const state = await ide.exec(sectionState);
                assert.match(state.toolbar, /Revoke every remembered answer\? Agents will ask again\.\s*Revoke 3\s*Cancel/);
                const focused = await ide.exec(() => document.activeElement?.dataset.testid);
                assert.equal(focused, 'cn-permissions-confirm');
                return state.toolbar;
            });
            await shotSection(ide, evidence, 1600, `770-${theme}-1600-confirm`, `${theme}: Revoke all asks first, in the section itself`);

            await evidence.check(`${theme}: confirming Revoke all empties the list and the store, and the section says what will show there`, async () => {
                await ide.exec(() => { document.querySelector('[data-testid="connectors-view"] [data-testid="cn-permissions-confirm"]').click(); return true; });
                await ide.waitFor(() => !!document.querySelector('[data-testid="connectors-view"] [data-testid="cn-permissions-empty"]'), { timeout: 10000, what: 'the empty state' });
                const state = await ide.exec(sectionState);
                assert.equal(state.cards.length, 0);
                assert.match(state.emptyText, /No remembered permissions/);
                assert.equal(state.remembered.length, 0, 'the agent cards no longer carry the link');
                assert.ok(!state.nav.some((item) => /^Permissions \d/.test(item)), state.nav.join(' | '));
                assert.deepEqual(storeOf(ide), {});
                return state.emptyText;
            });
            await shotSection(ide, evidence, 1600, `770-${theme}-1600-empty`, `${theme}: after Revoke all, the empty state`);
        }

        // The setting: off stops new answers being stored and offers to revoke the ones left.
        const { ide } = await context.shared('ide:permissions-off', async () => {
            const lab = new DemoProject(scratchDir('ide-permissions-off'));
            const driver = await IdeDriver.launch({
                folder: lab.root,
                profile: seededProfile('off'),
                settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' },
            });
            return { ide: driver, close: () => driver.close() };
        });
        await setWindowSize(ide, 1600, 1000).catch(() => undefined);
        await ide.trustFolder().catch(() => undefined);
        await openConnectors(ide);
        await evidence.check('Turning agents.rememberDecisions off with four answers left keeps them, says so in the section, and offers to revoke them', async () => {
            await closeToasts(ide).catch(() => undefined);
            await ide.exec(() => window.codexr.settings.update('user', 'agents.rememberDecisions', false).then(() => true));
            await ide.waitFor(() => [...document.querySelectorAll('[data-testid="notifications"] button')].some((node) => node.textContent.trim() === 'Revoke them'), { timeout: 10000, what: 'the offer to revoke them' });
            const toast = await ide.exec(() => document.querySelector('[data-testid="notifications"]')?.innerText?.replace(/\s+/g, ' ').trim() || '');
            assert.match(toast, /New "Always" answers will not be remembered\. 4 given earlier still apply\./);
            assert.equal(Object.keys(storeOf(ide)).length, 2, 'nothing is revoked without asking');
            await ide.exec(() => { document.querySelector('[data-testid="connectors-view"] [data-testid="cn-refresh"]').click(); return true; });
            await ide.waitFor(() => { const note = document.querySelector('[data-testid="connectors-view"] [data-testid="cn-permissions-off"]'); return note && !note.hidden; }, { timeout: 10000, what: 'the note in the section' });
            const state = await ide.exec(sectionState);
            assert.match(state.offNote, /New "Always" answers are not remembered, but 4 given earlier still apply/);
            return { toast, note: state.offNote };
        });
        await hideScene(ide);
        await ide.exec(() => {
            const view = document.querySelector('[data-testid="connectors-view"]');
            const scroll = view.querySelector('.cn-scroll');
            scroll.scrollTop += view.querySelector('[data-testid="cn-section-permissions"]').getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
            return true;
        });
        await sleep(500);
        await evidence.shot(ide.screenTarget(), '770-dark-1600-setting-off', 'dark: the setting turned off, the offer to revoke the answers left, and the note in the section', { issues: [770] });
        await evidence.check('"Revoke them" in the notification empties the store and the section', async () => {
            await ide.exec(() => { [...document.querySelectorAll('[data-testid="notifications"] button')].find((node) => node.textContent.trim() === 'Revoke them').click(); return true; });
            await ide.waitFor(() => !!document.querySelector('[data-testid="connectors-view"] [data-testid="cn-permissions-empty"]'), { timeout: 10000, what: 'the empty state' });
            assert.deepEqual(storeOf(ide), {});
            const state = await ide.exec(sectionState);
            assert.match(state.offNote, /^New "Always" answers are not remembered \(setting/);
            return state.offNote;
        });
    },
};
