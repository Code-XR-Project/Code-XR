// #946 (M6): the Changes view compares the branch against a base. A demo lab
// gets a feature branch with 40 real commits (fixtures/extendDemoHistory:
// billing.py added, loans.py and the README changed), a mock-model chat makes
// one more edit, and in the chat's Changes tab "Compare against" switches from
// the chat's own changes to the default branch (main, the merge base) and to
// the last commit: every changed file with its diff, the source files with
// their complexity, LOC and function delta in the turn rail's colours, a
// total row, and the README with its diff but no metrics. Dark and light.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';
import { startMockModel } from '../../fixtures/mockModel.mjs';
import {
    addLocalModel, answerPermission, clickEl, closeToasts, fill, newChat, runUnitTests, sendPrompt, setWindowSize, sleep, waitForAssistant,
} from '../../lib/agentchatHelpers.mjs';
import { waitAnalysisReady } from '../../lib/overnightHelpers.mjs';

const EDITED = 'backend/utils/dates.py';

/** The demo lab on a feature branch 40 commits ahead of main. */
function branchLab(theme) {
    const lab = new DemoProject(scratchDir(`m6-branch-${theme}`));
    lab.git('checkout', '-q', '-b', 'feature/billing');
    extendDemoHistory(lab.root, { commits: 40 });
    return lab;
}

function compareState(ide) {
    return ide.exec(() => {
        const view = [...document.querySelectorAll('[data-testid="af-changes"]')].find((node) => node.getClientRects().length);
        if (!view) { return null; }
        const rows = [...view.querySelectorAll('.af-changes-row.is-compare')].map((row) => ({
            path: row.dataset.path,
            status: row.dataset.status,
            tone: row.dataset.tone,
            chips: [...row.querySelectorAll('.af-compare-chip')].map((chip) => ({ text: chip.textContent.trim(), tone: chip.dataset.tone, color: getComputedStyle(chip).color })),
            none: row.querySelector('.af-compare-none')?.textContent.trim() ?? null,
        }));
        const total = view.querySelector('[data-testid="af-changes-compare-total"]');
        return {
            picker: view.querySelector('[data-testid="af-changes-compare"]')?.value ?? null,
            options: [...view.querySelectorAll('[data-testid="af-changes-compare"] option')].map((option) => option.textContent.trim()),
            summary: view.querySelector('[data-testid="af-changes-summary"]')?.textContent.trim() ?? '',
            summaryTitle: view.querySelector('[data-testid="af-changes-summary"]')?.title ?? '',
            keepAllShown: !!view.querySelector('[data-testid="af-changes-keep-all"]')?.getClientRects().length,
            total: total ? [...total.querySelectorAll('.af-compare-chip')].map((chip) => chip.textContent.trim()) : null,
            rows,
            diffTitle: view.querySelector('.af-changes-diff-title')?.textContent.trim() ?? '',
            original: view.querySelector('[data-testid="af-changes-diff"] .editor.original')?.innerText.slice(0, 400) ?? '',
            modified: view.querySelector('[data-testid="af-changes-diff"] .editor.modified')?.innerText.slice(0, 400) ?? '',
        };
    });
}

async function pickBase(ide, value) {
    await fill(ide, '[data-testid="af-changes"] [data-testid="af-changes-compare"]', value);
    await ide.waitFor((wanted) => {
        const view = [...document.querySelectorAll('[data-testid="af-changes"]')].find((node) => node.getClientRects().length);
        const summary = view?.querySelector('[data-testid="af-changes-summary"]')?.textContent || '';
        return view?.querySelector('[data-testid="af-changes-compare"]')?.value === wanted && / · /.test(summary) && !/measuring|midiendo/i.test(summary);
    }, { args: [value], timeout: 90000, what: `the comparison against ${value}` });
    await sleep(600);
}

async function selectRow(ide, file) {
    await ide.exec((wanted) => { [...document.querySelectorAll('.af-changes-row.is-compare')].find((row) => row.dataset.path === wanted)?.click(); return true; }, file);
    await ide.waitFor((wanted) => document.querySelector('[data-testid="af-changes"] .af-changes-diff-title')?.textContent.includes(wanted) && (document.querySelector('[data-testid="af-changes-diff"] .editor.modified')?.innerText.length ?? 0) > 20, { args: [file], timeout: 20000, what: `the diff of ${file}` });
    // Monaco computes the diff after the text shows: wait for its decorations before a screenshot.
    await ide.waitFor(() => !!document.querySelector('[data-testid="af-changes-diff"] .line-insert, [data-testid="af-changes-diff"] .line-delete, [data-testid="af-changes-diff"] .char-insert, [data-testid="af-changes-diff"] .char-delete'), { timeout: 10000, what: 'the diff decorations' }).catch(() => undefined);
    await sleep(800);
}

export default {
    id: 'ide-morning-branch-compare',
    title: 'IDE: Changes compares the branch against a base with a per-file metric delta',
    layer: 'ide',
    issues: [946],
    manual: [
        { name: 'The VS Code extension command "Code-XR: Compare Branch Metrics Against..." on a real repository', why: 'the IDE layer drives the IDE only; the command\'s table is the shared core\'s branchReportMarkdown, checked by the extension unit tests', issues: [946] },
        { name: 'Windows and macOS: paths with backslashes, a repository whose default branch is not main', why: 'the IDE layer runs on Linux; the default-branch rule is unit-tested', issues: [946] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }

        await evidence.check('The shared core (git, merge base, both versions measured, totals, Markdown table) passes its unit tests', () => runUnitTests(['apps/ide/test/changesCompare.test.ts']), { issues: [946] });

        for (const theme of ['dark', 'light']) {
            const lab = branchLab(theme);
            const mock = await startMockModel({ script: [] });
            const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-acceptance-xdg-'));
            const ide = await IdeDriver.launch({ folder: lab.root, env: { XDG_DATA_HOME: xdg }, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': theme } });
            try {
                await ide.trustFolder();
                await setWindowSize(ide, 1700, 1000);
                await waitAnalysisReady(ide).catch(() => undefined);
                const agentRef = await addLocalModel(ide, mock);
                const original = lab.read(EDITED);
                const oldDoc = '"""Date helpers."""';
                assert.ok(original.includes(oldDoc));
                mock.push(
                    { toolCalls: [{ name: 'edit_file', arguments: { path: EDITED, old_string: oldDoc, new_string: '"""Date helpers for the billing rework."""' } }] },
                    { text: 'Docstring updated.' },
                );
                await newChat(ide, agentRef);
                await sendPrompt(ide, 'Update the docstring of dates.py');
                await answerPermission(ide);
                await waitForAssistant(ide, /Docstring updated/);
                await closeToasts(ide);
                await ide.waitFor(() => [...document.querySelectorAll('[data-testid="af-chat"] [data-testid="af-chat-changes"]')].some((button) => button.offsetParent && !button.hidden), { timeout: 30000, what: 'the chat\'s Changes button' });
                // The scene is not part of this story: its pane closes so the Changes tab gets the width.
                const closed = await ide.exec(() => {
                    const button = document.elementFromPoint(window.innerWidth - 20, 18)?.closest('button');
                    const label = button?.getAttribute('aria-label') || button?.title || '';
                    if (/close/i.test(label)) { button.click(); }
                    return label;
                });
                evidence.note(`Scene pane button at the top right: ${closed || 'none'}`);
                await sleep(800);
                await clickEl(ide, '[data-testid="af-chat"] [data-testid="af-chat-changes"]', 'the Changes button');
                await ide.waitFor(() => [...document.querySelectorAll('[data-testid="af-changes"] [data-testid="af-changes-compare"] option')].some((option) => option.value === 'branch:main'), { timeout: 20000, what: 'main in Compare against' });

                const turn = await compareState(ide);
                await evidence.check(`${theme}: Compare against starts on the chat's own changes and offers the last commit and the default branch`, () => {
                    assert.equal(turn.picker, 'turn');
                    assert.deepEqual(turn.options.slice(0, 3), ['This chat\'s changes', 'Last commit', 'main (default)']);
                    assert.equal(turn.keepAllShown, true);
                    return turn.options;
                }, { issues: [946] });

                await pickBase(ide, 'branch:main');
                const branch = await compareState(ide);
                const byPath = Object.fromEntries(branch.rows.map((row) => [row.path, row]));
                await evidence.check(`${theme}: against main every file changed since the merge base is listed, read only, source files with CCN / LOC / Fn deltas and a total row`, () => {
                    assert.match(branch.summary, /^Merge base [0-9a-f]{7} · \d+ files/);
                    assert.match(branch.summaryTitle, /^Since main \(merge base [0-9a-f]{7}\)/);
                    assert.equal(branch.keepAllShown, false);
                    assert.ok(byPath['backend/services/billing.py'], JSON.stringify(Object.keys(byPath)));
                    assert.equal(byPath['backend/services/billing.py'].status, 'added');
                    assert.ok(byPath[EDITED], 'the uncommitted edit of the chat is part of the branch');
                    const loans = byPath['backend/services/loans.py'];
                    assert.equal(loans.status, 'modified');
                    assert.deepEqual(loans.chips.map((chip) => chip.text.split(' ')[0]), ['CCN', 'LOC', 'Fn']);
                    assert.ok(branch.total && branch.total.length === 3, JSON.stringify(branch.total));
                    return { total: branch.total, loans: loans.chips.map((chip) => chip.text), files: branch.rows.length };
                }, { issues: [946] });
                await evidence.check(`${theme}: complexity is coloured with the turn rail's tokens (worse red, better green), lines and counts stay neutral`, () => {
                    const chips = branch.rows.flatMap((row) => row.chips);
                    const worse = chips.find((chip) => chip.tone === 'worse');
                    const neutral = chips.find((chip) => chip.tone === 'neutral');
                    assert.ok(worse, 'some file raised its complexity');
                    assert.ok(neutral);
                    assert.notEqual(worse.color, neutral.color);
                    return { worse: worse.color, neutral: neutral.color };
                }, { issues: [946] });
                const readme = byPath['README.md'];
                await evidence.check(`${theme}: a file the analyser does not read (README.md) is listed with its diff and "no metrics"`, async () => {
                    assert.ok(readme, 'README.md changed on the branch');
                    assert.equal(readme.none, 'no metrics');
                    await selectRow(ide, 'README.md');
                    const shown = await compareState(ide);
                    assert.ok(shown.modified.length > 0);
                    return shown.diffTitle;
                }, { issues: [946] });
                await selectRow(ide, EDITED);
                const datesDiff = await compareState(ide);
                await evidence.check(`${theme}: selecting a measured file shows its diff against the merge base (the docstring as on main, and as the chat left it)`, () => {
                    assert.equal(datesDiff.diffTitle, EDITED);
                    assert.match(datesDiff.original, /Date\shelpers\./);
                    assert.match(datesDiff.modified, /Date\shelpers\sfor\sthe\sbilling\srework/);
                    return datesDiff.diffTitle;
                }, { issues: [946] });
                await evidence.shot(ide.page(), `branch-${theme}`, `${theme}: Changes compared against main: per-file CCN, LOC and function delta, the total row, and the diff of dates.py against the merge base`, { issues: [946] });

                await pickBase(ide, 'commit');
                await selectRow(ide, EDITED);
                const commit = await compareState(ide);
                await evidence.check(`${theme}: against the last commit only the uncommitted edit is listed`, () => {
                    assert.deepEqual(commit.rows.map((row) => row.path), [EDITED]);
                    assert.match(commit.summary, /^Last commit [0-9a-f]{7} · 1 file/);
                    return commit.rows[0].chips.map((chip) => chip.text);
                }, { issues: [946] });
                await evidence.shot(ide.page(), `commit-${theme}`, `${theme}: Changes compared against the last commit`, { issues: [946] });

                await fill(ide, '[data-testid="af-changes"] [data-testid="af-changes-compare"]', 'turn');
                await ide.waitFor(() => !!document.querySelector('[data-testid="af-changes-keep-all"]')?.getClientRects().length, { timeout: 20000, what: 'Keep all again' }).catch(() => undefined);
                const back = await compareState(ide);
                await evidence.check(`${theme}: back on the chat's changes, Keep all and Undo all return`, () => {
                    assert.equal(back.picker, 'turn');
                    assert.equal(back.keepAllShown, true);
                }, { issues: [946] });
            } finally {
                await ide.close();
                await mock.close();
            }
        }
    },
};
