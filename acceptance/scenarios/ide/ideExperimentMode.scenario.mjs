// #1027 #1026 #1029: experiment mode in the real Code-XR IDE window. A
// researcher opens it from the command palette, loads the example study,
// starts participant P01 in a group whose first block has no scene, and the
// participant goes through consent, four tasks and the questionnaires of that
// block. Checked on the way: nothing recorded and no REC before consent, REC
// in the status bar while recording, the Code-XR analysis refused (and logged)
// in the block without the scene, pause and resume, and the session file in
// the profile, read back into the same export the researcher gets.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable, ideOnDemoLab } from './ideSession.mjs';
import { fill, runCommand, sleep } from '../../lib/agentchatHelpers.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';

/** Answers from the example protocol's ground truth (a real analysis of the demo lab), one deliberately wrong. */
const ANSWERS = {
    A1: 'backend/services/reports.py',
    A2: 'backend/services/loans.py\nbackend/services/reports.py',
    A3: 'backend/utils/validation.py',
    A4: '3',
};

const click = (ide, testId) => ide.exec((id) => {
    const node = document.querySelector(`[data-testid="${id}"]`);
    if (!node || node.disabled) { return false; }
    node.click();
    return true;
}, testId).then((ok) => { if (!ok) { throw new Error(`cannot click ${testId}`); } });

const recIndicator = (ide) => ide.exec(() => {
    const node = document.querySelector('[data-testid="experiment-status"]');
    return node && !node.hidden && node.offsetParent ? node.textContent.trim() : null;
});

/** The task on screen, answered as a participant would: choice radio, else the text box; confidence 4. */
async function answerTask(ide) {
    const id = await ide.waitFor(() => document.querySelector('[data-testid^="experiment-task-"]')?.dataset.testid.replace('experiment-task-', ''), { timeout: 10000, what: 'a task' });
    const value = ANSWERS[id];
    assert.ok(value !== undefined, `unexpected task ${id}`);
    await ide.exec((text) => {
        const radio = [...document.querySelectorAll('input[name="xm-answer"]')].find((node) => node.value === text);
        if (radio) { radio.click(); return; }
        const field = document.querySelector('[data-testid="experiment-answer"]');
        field.focus();
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await ide.exec(() => document.querySelector('[data-testid="experiment-confidence-4"]')?.click());
    await click(ide, 'experiment-submit');
    await ide.waitFor((previous) => !document.querySelector(`[data-testid="experiment-task-${previous}"]`), { args: [id], timeout: 10000, what: `task ${id} to close` });
    return id;
}

/** Fills the questionnaire on screen (sliders and radios), then submits it. */
async function fillQuestionnaire(ide) {
    const id = await ide.waitFor(() => document.querySelector('[data-testid^="experiment-questionnaire-"]:not([data-testid="experiment-questionnaire-submit"])')?.dataset.testid, { timeout: 10000, what: 'a questionnaire' });
    await ide.exec(() => {
        document.querySelectorAll('.xp-panel input[type=range]').forEach((range, i) => {
            range.value = String(20 + 10 * i);
            range.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const names = [...new Set([...document.querySelectorAll('.xp-panel input[type=radio]')].map((node) => node.name))];
        for (const name of names) {
            const options = [...document.querySelectorAll(`.xp-panel input[type=radio][name="${name}"]`)];
            options[Math.min(3, options.length - 1)].click();
        }
    });
    await click(ide, 'experiment-questionnaire-submit');
    await ide.waitFor((previous) => !document.querySelector(`[data-testid="${previous}"]`), { args: [id], timeout: 10000, what: `${id} to close` });
    return id;
}

export default {
    id: 'ide-experiment-mode',
    title: 'IDE: experiment mode runs a consented study session, gates the scene per condition and keeps the data local',
    layer: 'ide',
    issues: [1027, 1026, 1029],
    manual: [
        { name: 'Agent prompts are counted (number and length, never the text) while a participant asks a real agent', why: 'needs a signed-in agent; covered by the IDE unit test on the wiring' },
        { name: 'Export data: the folder picker and the written files', why: 'a native dialog that WebDriver cannot drive; the scenario builds the same export from the session file' },
        { name: 'The panel on Windows (WebView2) and macOS', why: 'the run covers Linux WebKitGTK only' },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide } = await ideOnDemoLab(context, { key: 'ide:experiment', trusted: true });
        const sessionsDir = path.join(ide.userData, 'experiments', 'sessions');

        await evidence.check('"Open Experiment Mode" in the command palette opens the researcher\'s setup screen', async () => {
            await runCommand(ide, 'Open Experiment Mode');
            return ide.waitFor(() => !!document.querySelector('[data-testid="experiment-setup"]')?.offsetParent, { timeout: 10000, what: 'the setup screen' });
        });
        await click(ide, 'experiment-example-en');
        await ide.waitFor(() => !document.querySelector('[data-testid="experiment-start"]')?.disabled, { timeout: 10000, what: 'the example protocol' });

        await evidence.check('A name is refused as a participant id', async () => {
            await fill(ide, '[data-testid="experiment-participant"]', 'Ana');
            await click(ide, 'experiment-start');
            const error = await ide.waitFor(() => document.querySelector('[data-testid="experiment-participant-error"]')?.textContent || null, { timeout: 5000, what: 'the id error' });
            assert.match(error, /digit/);
            return error;
        });
        await evidence.check('Typing a valid code clears the error under it', async () => {
            await fill(ide, '[data-testid="experiment-participant"]', 'P01');
            const left = await ide.exec(() => document.querySelector('[data-testid="experiment-participant-error"]')?.textContent ?? '');
            assert.equal(left, '');
            return 'no error left under P01';
        });
        await ide.exec(() => {
            const select = document.querySelector('[data-testid="experiment-group"]');
            const option = [...select.options].find((o) => /^G3/.test(o.textContent));
            select.value = option.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await evidence.shot(ide.page(), 'setup', 'The setup screen: the example study loaded, participant P01 in group G3 (baseline first)');
        await click(ide, 'experiment-start');

        await evidence.check('Consent: "I agree" stays disabled until every statement is ticked, and nothing records before it', async () => {
            await ide.waitFor(() => !!document.querySelector('[data-testid="experiment-consent-agree"]'), { timeout: 10000, what: 'the consent screen' });
            assert.equal(await ide.exec(() => document.querySelector('[data-testid="experiment-consent-agree"]').disabled), true);
            assert.equal(await recIndicator(ide), null, 'no REC before consent');
            assert.equal(fs.existsSync(sessionsDir) ? fs.readdirSync(sessionsDir).filter((f) => f.endsWith('.session.json')).length : 0, 0, 'no file before consent');
            return true;
        });
        await evidence.shot(ide.page(), 'consent', 'The consent screen, before any statement is ticked');
        await ide.exec(() => document.querySelectorAll('[data-testid^="experiment-consent-"]').forEach((node) => { if (/consent-\d+$/.test(node.dataset.testid)) { node.click(); } }));
        await click(ide, 'experiment-consent-agree');

        await evidence.check('After consent, a red REC with the participant id shows in the status bar', async () => {
            const text = await ide.waitFor(() => {
                const node = document.querySelector('[data-testid="experiment-status"]');
                return node && !node.hidden ? node.textContent.trim() : null;
            }, { timeout: 10000, what: 'the REC indicator' });
            assert.match(text, /P01/);
            return text;
        });
        await click(ide, 'experiment-continue');
        await click(ide, 'experiment-continue');

        await evidence.check('In the block without the scene, the task says so and a Code-XR analysis is refused', async () => {
            await ide.waitFor(() => /switched off/i.test(document.querySelector('.xp-panel')?.innerText || ''), { timeout: 10000, what: 'the scene-off notice' });
            const outcome = await ide.exec(async (folder) => {
                try { await window.codexr.analysis.analyse('project-xr', folder); return 'ran'; } catch (error) { return String(error?.message || error); }
            }, ide.folder);
            assert.match(outcome, /switched off/i);
            return outcome;
        });
        await evidence.shot(ide.screenTarget(), 'task-scene-off', 'A task in the baseline block: the study panel docked bottom right, the notice, the REC item in the status bar');

        await evidence.check('Pause stops the clock and blocks answers; resume continues with the half-given answer still there', async () => {
            // The first task is a choice: pick one, so the pause has something to keep.
            await ide.exec(() => document.querySelector('[data-testid="experiment-answer-1"]')?.click());
            await click(ide, 'experiment-pause');
            await ide.waitFor(() => /paused/i.test(document.querySelector('.xp-panel')?.innerText || ''), { timeout: 5000, what: 'the paused notice' });
            const rec = await recIndicator(ide);
            assert.match(rec, /paused/i);
            await sleep(1500);
            await ide.exec(() => [...document.querySelectorAll('.xp-panel button')].find((b) => /resume/i.test(b.textContent))?.click());
            await ide.waitFor(() => !/paused/i.test(document.querySelector('[data-testid="experiment-status"]')?.textContent || ''), { timeout: 5000, what: 'the session to resume' });
            const kept = await ide.waitFor(() => document.querySelector('[data-testid="experiment-answer-1"]')?.checked || null, { timeout: 5000, what: 'the choice kept after resume' });
            assert.equal(kept, true);
            return `${rec}; choice kept after resume`;
        });

        const answered = [];
        for (let i = 0; i < 4; i += 1) { answered.push(await answerTask(ide)); }
        const questionnaires = [await fillQuestionnaire(ide)];
        await evidence.shot(ide.page(), 'questionnaire', 'The second questionnaire after the first block');
        questionnaires.push(await fillQuestionnaire(ide));

        const saved = await evidence.check('The session file is in the IDE profile, with the four tasks scored and the refused analysis as a violation', async () => {
            await sleep(500);
            const files = fs.readdirSync(sessionsDir).filter((f) => f.endsWith('.session.json'));
            assert.equal(files.length, 1);
            const session = JSON.parse(fs.readFileSync(path.join(sessionsDir, files[0]), 'utf8'));
            assert.equal(session.host, 'ide');
            assert.equal(session.participantId, 'P01');
            const tasks = answered.map((id) => session.tasks[id]);
            assert.ok(tasks.every((t) => t.status === 'answered'));
            assert.equal(tasks.filter((t) => t.correct === true).length, 3, 'three right, A4 deliberately wrong');
            assert.ok(tasks.reduce((n, t) => n + t.counters.violations, 0) >= 1, 'the refused analysis is logged');
            assert.ok(session.pausedTotalMs >= 1000, 'the pause is recorded');
            assert.equal(JSON.stringify(session).includes('Ana'), false, 'the refused name is stored nowhere');
            return { file: files[0], questionnaires: Object.keys(session.blocks[0].questionnaires) };
        });

        await evidence.check('The same export the researcher gets: tasks.csv has the four rows of the block', async () => {
            const { exportBundle } = await import(path.join(REPO_ROOT, 'packages', 'experiment-mode', 'src', 'export.js'));
            const session = JSON.parse(fs.readFileSync(path.join(sessionsDir, saved.file), 'utf8'));
            const bundle = exportBundle([session]);
            // One row per task: rows start with the study id (a list answer spans lines inside its quotes).
            const rows = bundle['tasks.csv'].split('\n').filter((line) => line.startsWith(`${session.protocol.id},`));
            assert.equal(rows.length, 4);
            fs.writeFileSync(path.join(evidence.dir, 'tasks.csv'), bundle['tasks.csv']);
            return `${rows.length} rows`;
        });

        await evidence.check('End session: REC disappears and the done screen shows', async () => {
            await click(ide, 'experiment-end');
            await click(ide, 'experiment-end-yes');
            await ide.waitFor(() => !!document.querySelector('[data-testid="experiment-done"]'), { timeout: 10000, what: 'the done screen' });
            await ide.waitFor(() => document.querySelector('[data-testid="experiment-status"]')?.hidden !== false, { timeout: 5000, what: 'REC to go' });
            return true;
        });
        await evidence.shot(ide.screenTarget(), 'done', 'The session ended early: done screen, no REC');
    },
};
