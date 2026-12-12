// Talk to the buildings (epic #994) in the Code-XR IDE, as a person does it.
// The IDE opens the demo lab with a few hundred commits and analyses it.
// "Code-XR: Ask This File..." from the command palette opens the Ask tab of
// the open file (#1005); a suggestion chip and a typed question are answered
// locally from the file's dossier (#995, #996): who wrote it (checked against
// `git log --follow` of the lab), why it is complex (checked against the
// backend's functions mode on the file: the most complex function is named).
// Then the same file is asked in the IDE's scene, opened in Chromium on the
// same local server (#1000): the speech bubble answers in Spanish with the
// same authors. Nothing goes to an AI: the tab's "Use my AI" stays off.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { ideLayerUnavailable } from './ideSession.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import { clickEl, closeToasts, fill, openFile, runCommand, setWindowSize, sleep } from '../../lib/agentchatHelpers.mjs';
import { extendDemoHistory } from '../../fixtures/extendDemoHistory.mjs';

const FILE = 'backend/services/loans.py';

/** The file's authors from Git itself, most commits first (what the answer must agree with). */
function authorsOf(root, file) {
    const names = execFileSync('git', ['log', '--follow', '--no-merges', '--format=%an', '--', file], { cwd: root, encoding: 'utf8' })
        .split('\n').filter(Boolean);
    const counts = new Map();
    for (const name of names) { counts.set(name, (counts.get(name) ?? 0) + 1); }
    return { commits: names.length, ranked: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name) };
}

/** The file's most complex function, from the backend's functions mode on the file. */
function topFunctionOf(lab, file) {
    const [measured] = lab.functions([file]);
    const functions = (measured?.functions ?? []).slice().sort((a, b) => b.complexity - a.complexity);
    return functions[0]?.functionName ?? null;
}

const tabState = () => {
    const view = [...document.querySelectorAll('[data-testid="ask-file-view"]')].find((node) => node.offsetParent);
    if (!view) { return null; }
    return {
        label: view.getAttribute('aria-label'),
        chips: [...view.querySelectorAll('[data-testid="ask-file-chip"]')].map((chip) => chip.textContent.trim()),
        ai: view.querySelector('[data-testid="ask-file-ai"]')?.checked ?? null,
        entries: [...view.querySelectorAll('[data-testid="ask-file-entry"]')].map((entry) => ({
            question: entry.querySelector('.ask-file-question')?.textContent?.trim() || '',
            answer: entry.querySelector('.ask-file-answer')?.textContent?.trim() || '',
            pending: !!entry.querySelector('.ask-file-answer.is-pending'),
            error: !!entry.querySelector('.ask-file-answer.is-error'),
            source: entry.querySelector('.ask-file-source')?.textContent?.trim() || '',
            cited: [...entry.querySelectorAll('details[open] .ask-file-fact-id')].map((node) => node.textContent.trim()),
        })),
    };
};

async function waitForAnswers(ide, count) {
    await ide.waitFor((wanted) => {
        const view = [...document.querySelectorAll('[data-testid="ask-file-view"]')].find((node) => node.offsetParent);
        const entries = view ? [...view.querySelectorAll('[data-testid="ask-file-entry"]')] : [];
        return entries.length >= wanted && !entries.some((entry) => entry.querySelector('.ask-file-answer.is-pending'));
    }, { args: [count], timeout: 30000, what: `${count} answers in the Ask tab` });
    return ide.exec(tabState);
}

export default {
    id: 'ide-ask-file',
    title: 'IDE: Ask This File answers from the file\'s Git history and metrics, and the scene\'s building answers the same in Spanish',
    layer: 'ide',
    issues: [1005, 995, 996, 1000],
    manual: [
        { name: 'The answers read naturally in Spanish and English', why: 'a judgement of wording' },
        { name: 'Asking by voice and in a headset (Ask button, speech bubble, read aloud)', why: 'no microphone, speaker or headset in the container (#1002, #1000 in VR)' },
        { name: '"Use my AI" with a signed-in Claude Code', why: 'no AI account in the container (#998; the checks of its citations are unit-tested)' },
        { name: 'VS Code: the same command from the editor\'s context menu', why: 'the run drives the IDE; the VS Code command is covered by askFileCommand.test.cjs' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project: lab } = await context.shared('ide:ask-file', async () => {
            const demo = new DemoProject(scratchDir('ide-ask-file'));
            extendDemoHistory(demo.root, { commits: 300 });
            const driver = await IdeDriver.launch({ folder: demo.root, settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false, 'workbench.colorTheme': 'dark' } });
            try {
                await driver.trustFolder();
                return { project: demo, ide: driver, close: () => driver.close() };
            } catch (error) {
                await driver.close();
                throw error;
            }
        });
        await setWindowSize(ide, 1280, 1000).catch(() => undefined);
        const authors = authorsOf(lab.root, FILE);
        const topFunction = topFunctionOf(lab, FILE);
        evidence.note(`From the lab itself: ${FILE} has ${authors.commits} commits by ${authors.ranked.join(', ')}; its most complex function is ${topFunction}.`);

        const address = await evidence.check('The IDE analyses the folder and serves its scene on a local address', async () => {
            await ide.waitFor(() => /\d+ files/.test(document.querySelector('[data-testid="scene-files"]')?.textContent || ''), { timeout: 180000, what: 'the scene header' });
            return ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
        });
        assert.match(address || '', /^https?:\/\//, 'the scene address');

        await evidence.check('"Code-XR: Ask This File..." opens the Ask tab of the open file, with suggestions and the AI off', async () => {
            await closeToasts(ide).catch(() => undefined);
            await openFile(ide, FILE, { backToChats: false });
            await runCommand(ide, 'Ask This File');
            await ide.waitFor(() => !![...document.querySelectorAll('[data-testid="ask-file-view"]')].find((node) => node.offsetParent), { timeout: 15000, what: 'the Ask tab' });
            const state = await ide.exec(tabState);
            assert.match(state.label, /loans\.py/);
            assert.ok(state.chips.length >= 4, `suggestions: ${state.chips.join(' | ')}`);
            assert.equal(state.ai, false, 'the AI is off until the person turns it on');
            return state.chips;
        });

        await evidence.check('A suggestion chip ("Who knows you?") is answered with the authors Git has for the file', async () => {
            const chip = await ide.exec(() => {
                const view = [...document.querySelectorAll('[data-testid="ask-file-view"]')].find((node) => node.offsetParent);
                const chips = [...view.querySelectorAll('[data-testid="ask-file-chip"]')];
                const wanted = chips.find((node) => /wrote|knows/i.test(node.textContent)) ?? chips[0];
                wanted.setAttribute('data-acceptance-pick', 'yes');
                return wanted.textContent.trim();
            });
            await clickEl(ide, '[data-acceptance-pick="yes"]', chip);
            const state = await waitForAnswers(ide, 1);
            const [entry] = state.entries;
            assert.ok(!entry.error, entry.answer);
            assert.ok(entry.answer.includes(authors.ranked[0]), `the main author ${authors.ranked[0]} in "${entry.answer}"`);
            assert.ok(entry.cited.length > 0, 'the facts it rests on are listed');
            assert.match(entry.source, /Local answer/);
            return { question: entry.question, answer: entry.answer, cited: entry.cited };
        });

        await evidence.check('A typed question ("why are you so complex?") names the most complex function the backend measures', async () => {
            await fill(ide, '[data-testid="ask-file-view"] [data-testid="ask-file-input"]', 'why are you so complex?');
            await clickEl(ide, '[data-testid="ask-file-view"] [data-testid="ask-file-submit"]', 'Ask');
            const state = await waitForAnswers(ide, 2);
            const entry = state.entries[1];
            assert.ok(!entry.error, entry.answer);
            assert.ok(topFunction, 'the backend measured functions in the file');
            assert.ok(entry.answer.includes(topFunction), `${topFunction} in "${entry.answer}"`);
            return { answer: entry.answer, cited: entry.cited };
        });
        await closeToasts(ide).catch(() => undefined);
        await sleep(400);
        await evidence.shot(ide.page(), 'ide-ask-tab', `The Ask tab of ${FILE} in the IDE: two questions answered locally, each with the facts it rests on`);

        const browser = await launchChromium();
        try {
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && !!window.CodeXRDrillDownRuntime?.talk, undefined, { timeout: 90000 });
            await page.waitForFunction(() => !!document.querySelector('#chart [babia-name], #chart *'), undefined, { timeout: 90000 });
            await page.waitForTimeout(3000);

            await evidence.check('In the IDE\'s scene, the building answers "¿Quién te escribió?" in Spanish with the same main author', async () => {
                const started = await page.evaluate((file) => window.CodeXRDrillDownRuntime.talk.ask({ path: file, question: '¿Quién te escribió?', lang: 'es', source: 'typed' }), FILE);
                assert.notEqual(started?.ok, false, started?.message);
                await page.waitForFunction((file) => {
                    const bubble = window.CodeXRDrillDownRuntime.talk.getState().bubbles.find((item) => item.path === file);
                    return bubble && (bubble.answer || bubble.error) && !bubble.pendingAi;
                }, FILE, { timeout: 30000 });
                const bubble = await page.evaluate((file) => window.CodeXRDrillDownRuntime.talk.getState().bubbles.find((item) => item.path === file), FILE);
                assert.equal(bubble.error, '', bubble.error);
                assert.ok(bubble.answer.includes(authors.ranked[0]), `${authors.ranked[0]} in "${bubble.answer}"`);
                assert.match(bubble.answer, /\bme ha\b|\bpersonas\b|\bmí\b/, `a Spanish answer: "${bubble.answer}"`);
                assert.ok(bubble.cites.length > 0, 'the bubble cites facts');
                assert.equal(bubble.source, 'local');
                assert.ok(bubble.drawn, 'the bubble is drawn over the building');
                return { answer: bubble.answer, cites: bubble.cites };
            });
            await page.waitForTimeout(800);
            await evidence.shot(page, 'scene-bubble-es', `The IDE's scene in a browser: ${FILE}'s building answers "¿Quién te escribió?" in its speech bubble`);
        } finally {
            await browser.close();
        }
    },
};
