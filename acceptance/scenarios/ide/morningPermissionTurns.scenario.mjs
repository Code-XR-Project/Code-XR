// #948 (M8): the permission card of a file edit shows the diff and the
// Code-XR metric impact before Allow; #952 (M12): each finished turn opens
// with a "Worked for" header that folds its steps. A scripted ACP agent
// (acceptance/lib/morningPermissionAgent.mjs, saved as a custom agent through
// the IDE's own consent dialog) asks permission for an edit that raises
// complexity, then works through a long turn. Everything on the IDE's side
// (permission card, backend run, diff tab, transcript) is the real product.
import assert from 'node:assert/strict';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import {
    CRASH_HOOK, assertUnitTests, clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady,
} from '../../lib/overnightHelpers.mjs';

const AGENT = path.join(path.dirname(CRASH_HOOK), 'morningPermissionAgent.mjs');

async function send(ide, text) {
    await ide.exec((value) => {
        const input = document.querySelector('[data-testid="af-input"]');
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-testid="af-send"]').click();
        return true;
    }, text);
}

/** Closes the toasts (Python set-up progress and the like) so the shots show the chat. */
async function clearToasts(ide) {
    await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));
    await sleep(300);
}

async function setTheme(ide, theme) {
    await ide.exec((value) => window.codexr.settings.update('user', 'workbench.colorTheme', value), theme);
    await ide.waitFor((value) => document.documentElement.dataset.theme === value || document.documentElement.classList.contains(`theme-${value}`) || getComputedStyle(document.documentElement).colorScheme.includes(value), { timeout: 5000, what: `the ${theme} theme`, args: [theme] }).catch(() => undefined);
    await sleep(400);
    await clearToasts(ide);
}

export default {
    id: 'ide-morning-permission-turns',
    title: 'IDE: a permission card shows the pending edit\'s diff and metric impact; finished turns fold under a "Worked for" header',
    layer: 'ide',
    issues: [948, 952],
    manual: [
        { name: 'The same with Claude Code (its Edit and Write permission requests) on Windows and macOS', why: 'no agent account here and the run covers Linux only; the scripted ACP agent goes through the same IDE path', issues: [948] },
        { name: 'Screen reader reading of the turn header (expanded / collapsed) and of the impact line', why: 'needs a screen reader', issues: [948, 952] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await ide.exec(() => document.querySelectorAll('.notification-close').forEach((button) => button.click()));

            await ide.exec((node, script) => {
                window.__acceptanceAgent = null;
                window.codexr.agentSessions.saveCustomAgent({ name: 'Scripted agent', command: node, args: [script], description: 'Acceptance: asks permission for an edit, then a long turn' })
                    .then((agent) => { window.__acceptanceAgent = agent; }, (error) => { window.__acceptanceAgent = { error: String(error) }; });
                return true;
            }, process.execPath, AGENT);
            let dialog;
            for (let i = 0; i < 40 && !(dialog = dialogWindows(ide).find((window) => window.name === 'Add coding agent')); i += 1) { await sleep(250); }
            assert.ok(dialog, 'no consent dialog');
            clickInWindow(ide, dialog.id, 0.25, 16);
            const agent = await ide.waitFor(() => window.__acceptanceAgent, { timeout: 10000, what: 'the saved agent' });
            assert.ok(agent.ref, JSON.stringify(agent));
            await ide.exec((ref) => window.codexr.agentSessions.create(ref), agent.ref);
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-session"]')), { timeout: 10000, what: 'the chat in the list' });
            await ide.exec(() => document.querySelector('[data-testid="af-session"]').click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-input"]')?.offsetParent), { timeout: 10000, what: 'the chat composer' });

            // ---- #948: the permission card ----
            await send(ide, 'Add an overdue fee (permission)');
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-permission-preview"]')), { timeout: 90000, what: 'the permission card with its preview' });
            await evidence.check('The card shows the edit\'s diff at once, with "+N more lines", and the buttons are enabled while the metrics are measured', async () => {
                const card = await ide.exec(() => {
                    const node = document.querySelector('[data-testid="af-permission"]');
                    return {
                        diff: node.querySelector('[data-testid="af-permission-diff"]').innerText,
                        buttons: [...node.querySelectorAll('.af-permission-actions button')].map((button) => [button.textContent, button.disabled]),
                    };
                });
                assert.match(card.diff, /\+ def overdue_fee\(days, member\):/);
                assert.match(card.diff, /\+\d+ more lines/);
                assert.deepEqual(card.buttons.map(([, disabled]) => disabled), [false, false, false]);
                return card;
            }, { issues: [948] });
            const impact = await evidence.check('Under the diff, the metric impact: complexity up (worse colour), lines and functions, and overdue_fee named past the limit of 10', async () => {
                const text = await ide.waitFor(() => {
                    const node = document.querySelector('[data-testid="af-permission-impact"]');
                    return node && node.getAttribute('aria-busy') !== 'true' ? node.innerText : null;
                }, { timeout: 60000, interval: 500, what: 'the metric impact' });
                assert.match(text, /Complexity \+14 \(27 to 41\)/);
                assert.match(text, /Lines of code \+\d+/);
                assert.match(text, /Functions \+1/);
                assert.match(text, /Past the complexity limit of 10: overdue_fee \(0 to 14\)/);
                const tone = await ide.exec(() => document.querySelector('.af-permission-figure').dataset.tone);
                assert.equal(tone, 'worse');
                return text;
            }, { issues: [948] });
            await ide.exec(() => document.querySelector('[data-testid="af-permission"]').scrollIntoView({ block: 'center' }));
            if (impact) {
                await clearToasts(ide);
                await evidence.shot(ide.page(), 'permission-impact-dark', 'Dark: the permission card of an Edit, with its diff, "+N more lines", Open full diff and the metric impact', { issues: [948] });
                await setTheme(ide, 'light');
                await clearToasts(ide);
                await evidence.shot(ide.page(), 'permission-impact-light', 'Light: the same card', { issues: [948] });
                await setTheme(ide, 'dark');
            }
            await evidence.check('"Open full diff" opens the whole file before and after the edit in the editor\'s diff view', async () => {
                await ide.exec(() => document.querySelector('[data-testid="af-permission-open-diff"]').click());
                await ide.waitFor(() => Boolean(document.querySelector('[data-testid="compare-view"] .monaco-diff-editor')), { timeout: 15000, what: 'the diff tab' });
                await sleep(1200);
                return ide.exec(() => [...document.querySelectorAll('.tab')].map((tab) => tab.textContent.trim()).filter((text) => /pending edit/.test(text)));
            }, { issues: [948] });
            await clearToasts(ide);
                await evidence.shot(ide.page(), 'permission-full-diff', 'Open full diff: loans.py now and after the pending edit, side by side', { issues: [948] });
            // Back to the chat and allow.
            await ide.exec(() => document.querySelector('[data-testid="af-session"]').click());
            await ide.waitFor(() => Boolean(document.querySelector('[data-testid="af-permission"] .af-permission-actions button')), { timeout: 10000, what: 'the card again' });
            await ide.exec(() => document.querySelector('[data-testid="af-permission"] .af-permission-actions button[data-kind="allow_once"]').click());
            await ide.waitFor(() => document.querySelectorAll('.af-turn-end').length >= 1, { timeout: 30000, what: 'the end of the first turn' });
            await evidence.check('Allowed, the edit lands on disk', async () => {
                const text = await import('node:fs').then((fs) => fs.readFileSync(path.join(project.root, 'backend', 'services', 'loans.py'), 'utf8'));
                assert.match(text, /def overdue_fee/);
                return 'loans.py has overdue_fee';
            }, { issues: [948] });

            // ---- #952: the Worked-for header ----
            await send(ide, 'Document the validation helpers (long)');
            await ide.waitFor(() => document.querySelectorAll('.af-turn-end').length >= 2, { timeout: 60000, what: 'the end of the long turn' });
            const collapsed = await evidence.check('The finished long turn opens with "Worked for … · 11 steps · 1 file", collapsed by default, its final message visible', async () => {
                const state = await ide.exec(() => {
                    const headers = [...document.querySelectorAll('[data-testid="af-turn-header"]')];
                    const last = headers.at(-1);
                    const assistants = [...document.querySelectorAll('[data-testid="af-assistant"]')];
                    return {
                        headers: headers.map((header) => [header.innerText.trim(), header.getAttribute('aria-expanded')]),
                        foldedTools: [...document.querySelectorAll('[data-testid="af-tool"]')].filter((node) => node.classList.contains('is-turn-folded')).length,
                        finalVisible: Boolean(assistants.at(-1)?.offsetParent),
                        finalText: assistants.at(-1)?.innerText.slice(0, 60),
                        focusable: last?.tagName === 'BUTTON',
                    };
                });
                const [text, expanded] = state.headers.at(-1);
                assert.match(text, /^Worked for \d+s · 11 steps · 1 file$/);
                assert.equal(expanded, 'false');
                assert.ok(state.foldedTools >= 11, JSON.stringify(state));
                assert.equal(state.finalVisible, true);
                assert.match(state.finalText, /I documented/);
                assert.equal(state.focusable, true);
                return state;
            }, { issues: [952] });
            await ide.exec(() => { const headers = document.querySelectorAll('[data-testid="af-turn-header"]'); headers[headers.length - 1].scrollIntoView({ block: 'start' }); });
            if (collapsed) {
                await clearToasts(ide);
                await evidence.shot(ide.page(), 'turns-collapsed-dark', 'Dark: two finished turns, each one line ("Worked for …") above the agent\'s final message', { issues: [952] });
            }
            await evidence.check('Clicking the header (keyboard: Enter) expands the steps; aria-expanded follows', async () => {
                await ide.exec(() => { const headers = document.querySelectorAll('[data-testid="af-turn-header"]'); const last = headers[headers.length - 1]; last.focus(); last.click(); });
                const after = await ide.exec(() => {
                    const headers = document.querySelectorAll('[data-testid="af-turn-header"]');
                    return { expanded: headers[headers.length - 1].getAttribute('aria-expanded'), visibleTools: [...document.querySelectorAll('[data-testid="af-tool"]')].filter((node) => node.offsetParent).length };
                });
                assert.equal(after.expanded, 'true');
                assert.ok(after.visibleTools >= 11, JSON.stringify(after));
                return after;
            }, { issues: [952] });
            await ide.exec(() => { const headers = document.querySelectorAll('[data-testid="af-turn-header"]'); headers[headers.length - 1].scrollIntoView({ block: 'start' }); });
            await clearToasts(ide);
                await evidence.shot(ide.page(), 'turn-expanded-dark', 'Dark: the long turn expanded under its header (thinking, reads, search, write, command)', { issues: [952] });
            await setTheme(ide, 'light');
            await clearToasts(ide);
                await evidence.shot(ide.page(), 'turn-expanded-light', 'Light: the same, expanded', { issues: [952] });
            await ide.exec(() => { const headers = document.querySelectorAll('[data-testid="af-turn-header"]'); headers[headers.length - 1].click(); headers[headers.length - 1].scrollIntoView({ block: 'start' }); });
            await sleep(300);
            await clearToasts(ide);
                await evidence.shot(ide.page(), 'turns-collapsed-light', 'Light: folded again', { issues: [952] });
            await evidence.check('Turning "Collapse finished turns" off opens the turns the person did not fold', async () => {
                await ide.exec(() => window.codexr.settings.update('user', 'chat.collapseFinishedTurns', false));
                return ide.waitFor(() => {
                    const first = document.querySelector('[data-testid="af-turn-header"]');
                    return first?.getAttribute('aria-expanded') === 'true' ? first.innerText.trim() : null;
                }, { timeout: 5000, what: 'the first turn open' });
            }, { issues: [952] });
            await evidence.check('Turn summary, impact model and pending-edit resolution are unit-tested', () => assertUnitTests(['permissionPreview']));
        } finally {
            await ide.close();
        }
    },
};
