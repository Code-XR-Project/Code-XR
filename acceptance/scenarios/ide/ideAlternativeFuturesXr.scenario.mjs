// #1006 (epic #997): the `futures` analysis mode of the XR scene on a REAL
// futures session. The session is produced by the real FuturesController in
// the real IDE (its board, its worktrees, its measure; the scripted ACP agent
// of acceptance/lib/futuresAgent.mjs as Claude Code, see
// ide-alternative-futures). The scene is the IDE's own analysis server opened
// in Chromium (the native scene pane is captured black under Xvfb), switched
// to `futures` by the board's "Open in XR". The cities and plaques are checked
// against the stored session and git; then the future is adopted from the
// scene's controller view (the two presses of its Adopt button, on this
// machine), and the merge, the clean-up and the IDE board's view of it are
// checked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ideLayerUnavailable } from './ideSession.mjs';
import { closeToasts, realClick, sleep } from '../../lib/agentchatHelpers.mjs';
import { launchChromium } from '../../lib/scenePage.mjs';
import {
    agentBranches, git, launchFuturesIde, numstat, readBoard, startFuturesFromBoard, storedSessions, waitCardsSettled, worktrees,
} from '../../lib/futuresHelpers.mjs';

/** The scene's futures view, as the runtime holds it (dataset + plaque texts + panel rows). */
function sceneView(page) {
    return page.evaluate(() => {
        const runtime = window.CodeXRFuturesRuntime;
        const view = runtime.__testing.getView();
        const valueOf = (node) => node.getAttribute('value') ?? node.getAttribute('text')?.value ?? '';
        const plaques = [...document.querySelectorAll('[data-codexr-futures-plaque]')].map((node) => ({
            id: node.getAttribute('data-codexr-futures-plaque'),
            texts: [...node.querySelectorAll('a-text')].map(valueOf),
            badge: node.querySelector('[data-codexr-futures-badge]')?.getAttribute('data-codexr-futures-badge') ?? '',
        }));
        const buttons = [...document.querySelectorAll('.codexr-futures-button')].map((node) => ({ label: valueOf(node.querySelector('a-text')), visible: node.object3D?.visible !== false }));
        return {
            state: runtime.getState(),
            mode: window.CodeXRAnalysisModeRuntime?.getState?.().mode ?? null,
            session: view?.dataset.session ?? null,
            paths: view?.dataset.paths ?? [],
            cities: (view?.dataset.cities ?? []).map((city) => ({
                id: city.id, kind: city.kind, label: city.label, status: city.status, suggested: city.suggested, adoptable: city.adoptable,
                plaque: city.plaque, row: city.row,
                buildings: city.buildings.map((building, index) => (building ? { path: view.dataset.paths[index], state: building.state, tone: building.tone, color: building.color, ghost: building.ghost } : null)).filter(Boolean),
            })),
            plaques,
            buttons,
        };
    });
}

/** A laser / mouse click on the controller panel's button labelled `label` (A-Frame emits `click` on the entity the cursor hits). */
function pressPanelButton(page, label) {
    return page.evaluate((wanted) => {
        const node = [...document.querySelectorAll('.codexr-futures-button')].find((candidate) => (candidate.querySelector('a-text')?.getAttribute('value') ?? '') === wanted);
        if (!node) { return false; }
        node.emit('click', { intersection: null }, false);
        return true;
    }, label);
}

/** Flies the desktop camera to the controller panel (the bounds of its buttons), as Focus does for a city. */
function lookAtPanel(page) {
    return page.evaluate(() => {
        const THREE = window.AFRAME.THREE;
        const box = new THREE.Box3();
        document.querySelectorAll('.codexr-futures-button').forEach((node) => { if (node.object3D) { box.expandByObject(node.object3D); } });
        if (box.isEmpty()) { return null; }
        return window.CodeXRCommonRuntime.flyCameraTo({ minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z }, { label: 'Alternative futures panel', elevation: 0.35, margin: 1.05, minDistance: 0.6 });
    });
}

export default {
    id: 'ide-alternative-futures-xr',
    title: 'XR scene: the futures mode shows a real futures session as cities with plaques, and Adopt from the scene\'s controller merges the future',
    layer: 'ide',
    issues: [1006],
    manual: [
        { name: 'The futures cities, plaques, hover card and controller panel on a headset (laser, hand tracking, legibility at arm\'s length)', why: 'no WebXR headset in the acceptance environment' },
        { name: 'The futures mode inside the IDE\'s native scene pane (WebKitGTK) and in VS Code\'s scene', why: 'the native pane is captured black under Xvfb; the same server\'s scene is checked in Chromium' },
        { name: 'Adopt refused for a remote peer of a shared room', why: 'needs a second machine; the local-only rule is unit-tested (futuresScene.test.cjs)' },
        { name: 'The Focus flight and colours read well', why: 'motion and taste are judged by eye' },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project } = await launchFuturesIde();
        const root = project.root;
        let browser = null;
        try {
            const baseHead = git(root, 'rev-parse', 'HEAD');
            const baseBranch = git(root, 'symbolic-ref', '--short', 'HEAD');
            const ready = await evidence.check('A real futures session: three futures started from the IDE board reach Ready (the real FuturesController, its worktrees and measure)', async () => {
                await ide.waitFor(() => window.codexr.futures.state().then((value) => value.availability.ok), { timeout: 60000, interval: 1000, what: 'futures available' });
                await startFuturesFromBoard(ide);
                return waitCardsSettled(ide);
            }, { issues: [1006] });
            if (!ready) { return; }
            const stored = storedSessions(root)[0];
            const expected = Object.fromEntries(stored.futures.map((future) => [future.id, numstat(root, stored.baseCommit, future.commit)]));

            const address = await ide.exec(() => document.querySelector('[data-testid="scene-local-address"]')?.textContent?.trim());
            assert.match(address ?? '', /^https?:\/\/(localhost|127\.0\.0\.1):\d+/, `scene address: ${address}`);
            browser = await launchChromium();
            const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
            await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.querySelector('a-scene')?.hasLoaded && window.CodeXRAnalysisModeRuntime?.getState?.().mode && window.CodeXRFuturesRuntime, undefined, { timeout: 120000 });
            await page.waitForTimeout(2500);

            const switched = await evidence.check('The scene offers the futures mode, and the board\'s "Open in XR" switches it there', async () => {
                const modes = await ide.exec(() => window.codexr.codexr.sceneModes());
                assert.ok(modes.modes.some((mode) => mode.id === 'futures'), `modes: ${modes.modes.map((mode) => mode.id).join(', ')}`);
                await realClick(ide, '[data-testid="fx-open-xr"]');
                await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'futures', undefined, { timeout: 60000 });
                await page.waitForFunction(() => window.CodeXRFuturesRuntime.getState().entity?.status === 'ready' && window.CodeXRFuturesRuntime.getState().buildings > 0, undefined, { timeout: 120000 });
                return { modes: modes.modes.map((mode) => mode.id), status: await ide.exec(() => document.querySelector('[data-testid="status-text"], .status-text')?.textContent ?? null) };
            }, { issues: [1006] });
            if (!switched) { return; }
            await page.evaluate(() => window.CodeXRFuturesRuntime.focusOverview?.());
            await page.waitForTimeout(3500);
            const view = await sceneView(page);

            await evidence.check('The scene shows the stored session: the base city and one city per future (A, B, C), the same session id and task', () => {
                assert.equal(view.mode, 'futures');
                assert.equal(view.session.id, stored.id);
                assert.equal(view.session.task, stored.task);
                assert.equal(view.session.baseCommit.slice(0, 7), stored.baseCommit.slice(0, 7));
                assert.deepEqual(view.state.cities, ['base', 'A', 'B', 'C']);
                assert.deepEqual(view.cities.map((city) => city.status), ['base', 'ready', 'ready', 'ready']);
                assert.equal(view.state.meshes, 4);
                return { session: view.session.id, cities: view.state.cities, files: view.state.files, buildings: view.state.buildings };
            }, { issues: [1006] });

            await evidence.check('One ground plan: every file of the project stands in the base city, and each future\'s new files only in that future (B: backend/utils/isbn.py, C: tests/test_validation_edges.py), coloured "new"', () => {
                const tracked = git(root, 'ls-files').split('\n').filter(Boolean);
                const base = view.cities.find((city) => city.id === 'base');
                const basePaths = new Set(base.buildings.map((building) => building.path));
                const missing = tracked.filter((file) => view.paths.includes(file) && !basePaths.has(file));
                assert.deepEqual(missing, []);
                const added = { B: 'backend/utils/isbn.py', C: 'tests/test_validation_edges.py' };
                for (const [id, file] of Object.entries(added)) {
                    assert.ok(view.paths.includes(file), `${file} not in the ground plan`);
                    assert.ok(!basePaths.has(file), `${file} stands in the base city`);
                    const building = view.cities.find((city) => city.id === id).buildings.find((entry) => entry.path === file);
                    assert.equal(building?.state, 'added', `${id} ${file}: ${JSON.stringify(building)}`);
                    assert.equal(building.color.toLowerCase(), '#009e73');
                    const other = view.cities.find((city) => city.id === 'A').buildings.find((entry) => entry.path === file);
                    assert.equal(other, undefined, `${file} stands in city A`);
                }
                const editedA = view.cities.find((city) => city.id === 'A').buildings.find((entry) => entry.path === 'backend/utils/validation.py');
                assert.equal(editedA.state, 'modified');
                assert.equal(editedA.color.toLowerCase(), '#e69f00', 'A raised the complexity of validation.py: amber');
                return { paths: view.paths.length, added, editedA };
            }, { issues: [1006] });

            await evidence.check('A plaque per city: "Base", "A · Minimal change"..., the +/- lines git counts, tests pass / fail, and SUGGESTED on A only', () => {
                const plaque = (id) => view.plaques.find((entry) => entry.id === id);
                assert.deepEqual(view.plaques.map((entry) => entry.id), ['base', 'A', 'B', 'C']);
                assert.match(plaque('base').texts[0], /^Base/);
                for (const future of stored.futures) {
                    const city = view.cities.find((entry) => entry.id === future.id);
                    const texts = plaque(future.id).texts.join(' | ');
                    assert.ok(texts.includes(`${future.id} · ${future.strategy.label}`) || texts.includes(`${future.id} - ${future.strategy.label}`) || texts.includes(future.strategy.label), texts);
                    assert.equal(city.row.additions, expected[future.id].additions, `${future.id} additions`);
                    assert.equal(city.row.deletions, expected[future.id].deletions, `${future.id} deletions`);
                    assert.equal(city.row.filesChanged, expected[future.id].files.length, `${future.id} files`);
                    assert.match(texts, new RegExp(`\\+${expected[future.id].additions} ?/ ?-${expected[future.id].deletions} lines`), `${future.id} plaque lacks the lines`);
                    assert.match(texts, new RegExp(`${expected[future.id].files.length} files? changed`), `${future.id} plaque lacks the file count`);
                }
                assert.deepEqual(view.cities.map((city) => city.plaque.tests), ['none', 'pass', 'fail', 'pass']);
                assert.deepEqual(view.plaques.map((entry) => entry.badge), ['', 'SUGGESTED', '', '']);
                return Object.fromEntries(view.plaques.map((entry) => [entry.id, entry.texts.join(' | ')]));
            }, { issues: [1006] });

            await evidence.shot(page, 'xr-futures-overview', 'The futures mode on the real session: the base city and futures A, B, C side by side, each with its plaque (SUGGESTED on A)', { issues: [1006] });
            await closeToasts(ide).catch(() => undefined);
            await evidence.shot(ide.screenTarget(), 'ide-window-futures-mode', 'The IDE window after "Open in XR" on the board: the board on the left, its own scene pane switched to the futures mode on the right', { issues: [1006] });
            await page.evaluate(() => window.CodeXRFuturesRuntime.focusCity('B'));
            await page.waitForTimeout(3500);
            await evidence.shot(page, 'xr-futures-city-b', 'Focus on city B: its new module (green) beside the edited validation.py, its plaque with the failing tests', { issues: [1006] });

            await evidence.check('The controller view lists the futures with Adopt A, Adopt B, Adopt C (all ready, none running)', () => {
                const labels = view.buttons.map((button) => button.label);
                for (const id of ['A', 'B', 'C']) { assert.ok(labels.includes(`Adopt ${id}`), JSON.stringify(labels)); }
                assert.ok(view.cities.filter((city) => city.kind === 'future').every((city) => city.adoptable));
                return labels;
            }, { issues: [1006] });

            const adopted = await evidence.check('Adopt from the scene\'s controller (this machine): the first press arms "Confirm A?", the second merges, and the scene says so', async () => {
                await lookAtPanel(page);
                await page.waitForTimeout(3000);
                assert.equal(await pressPanelButton(page, 'Adopt A'), true);
                const armed = await page.evaluate(() => window.CodeXRFuturesRuntime.getState().confirm);
                assert.deepEqual(armed, { action: 'adopt', id: 'A' });
                assert.equal(git(root, 'rev-parse', 'HEAD'), baseHead, 'the first press merged already');
                await page.waitForTimeout(300);
                await evidence.shot(page, 'xr-futures-panel-confirm', 'The scene\'s controller view: one row per city with its numbers, the best per criterion, the suggestion; the first press on Adopt A turned it into "Confirm A?"', { issues: [1006] });
                // The arming lasts 4 s; a slow screenshot may outlast it, and then the person presses Adopt A again.
                if (!(await page.evaluate(() => window.CodeXRFuturesRuntime.getState().confirm))) {
                    assert.equal(await pressPanelButton(page, 'Adopt A'), true);
                }
                assert.equal(await pressPanelButton(page, 'Confirm A?'), true, JSON.stringify((await sceneView(page)).buttons.map((button) => button.label)));
                await page.waitForFunction(() => /Adopted future A/.test(window.CodeXRFuturesRuntime.getState().status || ''), undefined, { timeout: 60000 });
                return page.evaluate(() => window.CodeXRFuturesRuntime.getState().status);
            }, { issues: [1006] });
            if (!adopted) { return; }

            await evidence.check('The merge happened: main has a merge commit with A\'s edit, nothing of B or C; every worktree and codexr/agent/... branch is gone', () => {
                assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), baseBranch);
                assert.notEqual(git(root, 'rev-parse', 'HEAD'), baseHead);
                const futureA = stored.futures.find((future) => future.id === 'A');
                assert.equal(git(root, 'merge-base', '--is-ancestor', futureA.commit, 'HEAD'), '');
                assert.match(git(root, 'log', '-1', '--format=%s'), /^Adopt alternative future A/);
                assert.match(project.read('backend/utils/validation.py'), /if raw is None:/);
                assert.ok(!fs.existsSync(project.abs('backend/utils/isbn.py')));
                assert.ok(!fs.existsSync(project.abs('tests/test_validation_edges.py')));
                assert.equal(git(root, 'status', '--porcelain'), '');
                assert.deepEqual(worktrees(root).map((entry) => entry.branch), [baseBranch]);
                assert.deepEqual(agentBranches(root), []);
                assert.deepEqual(stored.futures.filter((future) => fs.existsSync(future.worktreePath)).map((future) => future.worktreePath), []);
                return { head: git(root, 'log', '-1', '--format=%h %s') };
            }, { issues: [1006] });

            await page.waitForTimeout(2500);
            await evidence.check('The scene shows the outcome: the session adopted, ADOPTED on A\'s plaque; pressing Adopt B now changes nothing and says why', async () => {
                await page.waitForFunction(() => window.CodeXRFuturesRuntime.__testing.getView()?.dataset.session?.status === 'adopted', undefined, { timeout: 30000 });
                const after = await sceneView(page);
                assert.equal(after.session.adoptedFutureId, 'A');
                assert.equal(after.plaques.find((entry) => entry.id === 'A').badge, 'ADOPTED');
                assert.ok(after.cities.filter((city) => city.kind === 'future').every((city) => !city.adoptable));
                const head = git(root, 'rev-parse', 'HEAD');
                assert.equal(await pressPanelButton(page, 'Adopt B'), true);
                const status = await page.evaluate(() => window.CodeXRFuturesRuntime.getState());
                assert.match(status.status, /cannot be adopted now/);
                assert.equal(status.statusError, true);
                await page.waitForTimeout(1000);
                assert.equal(git(root, 'rev-parse', 'HEAD'), head);
                return { plaques: after.plaques.map((entry) => `${entry.id}: ${entry.badge || '-'}`), adoptB: status.status };
            }, { issues: [1006] });
            await page.evaluate(() => window.CodeXRFuturesRuntime.focusCity('A'));
            await page.waitForTimeout(3500);
            await evidence.shot(page, 'xr-futures-adopted', 'After Adopt A from the scene: B\'s and C\'s plaques read discarded (the ADOPTED badge on A is asserted by the check above; this framing cuts A\'s plaque off)', { issues: [1006] });

            await evidence.check('The IDE board picks the adoption made in XR up from the session file: "Future A adopted", and the futures\' chats become read-only', async () => {
                const status = await ide.waitFor(() => {
                    const text = document.querySelector('[data-testid="fx-session-status"]')?.textContent.trim();
                    return text === 'Future A adopted' ? text : null;
                }, { timeout: 30000, what: 'the board to show the adoption' });
                const board = await readBoard(ide);
                assert.deepEqual(Object.fromEntries(board.cards.map((card) => [card.id, card.status])), { A: 'adopted', B: 'discarded', C: 'discarded' });
                const state = await ide.exec(() => window.codexr.futures.state());
                for (const future of state.session.futures) {
                    await ide.waitFor((id) => window.codexr.agentSessions.get(id).then((chat) => chat.worktree?.removed === true), { args: [future.chatId], timeout: 15000, what: `chat ${future.id} read-only` });
                }
                return status;
            }, { issues: [1006] });
            await closeToasts(ide).catch(() => undefined);
            await sleep(300);
            await evidence.shot(ide.page(), 'ide-board-after-xr-adopt', 'The IDE board after the adoption made in the XR scene', { issues: [1006] });
        } finally {
            await browser?.close().catch(() => undefined);
            await ide.close();
        }
    },
};
