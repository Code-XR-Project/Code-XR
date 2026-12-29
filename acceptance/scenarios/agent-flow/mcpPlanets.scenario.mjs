// MCP servers as planets, replayed as an IDE chat (#601), the planet card
// (#604), two UFOs over one roof side by side (#609) and labels that move off
// whatever covers them (#611). The chat goes through the IDE's real ACP
// mapping and Agent Flow feed, seeded with the IDE's own `code-xr` server.
import assert from 'node:assert/strict';
import path from 'node:path';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { replayIdeChat, saveDataset } from '../../lib/agentFlowReplay.mjs';
import { SceneDriver } from '../../lib/scenePage.mjs';
import * as acp from '../../fixtures/sessions/acpWire.mjs';
import { mcpSession, SEEDED } from '../../fixtures/sessions/mcpSession.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sky(scene) {
    return scene.page.evaluate(() => {
        const t = window.CodeXRAgentFlowRuntime.__testing;
        const view = t.getView();
        const snap = t.mcpSkySnapshot();
        const plates = (view.mcpSky?.planets || []).map((planet) => planet.label.querySelectorAll('a-text')[1]?.getAttribute('value') ?? null);
        return { ...snap, plates };
    });
}

/** World-space positions of a UFO's saucer and its name tag. */
async function ufos(scene) {
    return scene.page.evaluate(() => {
        const view = window.CodeXRAgentFlowRuntime.__testing.getView();
        return (view.workers || []).map((worker) => worker && {
            actor: worker.actor,
            shown: !!worker.group.visible,
            at: worker.group.position.toArray(),
            tag: worker.tag?.object3D ? worker.tag.object3D.position.toArray() : null,
            crowded: !!worker.rest?.crowded,
        });
    });
}

async function placements(scene) {
    return scene.page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.labelPlacements());
}

export default {
    id: 'agent-flow-mcp-planets',
    title: 'Agent Flow: MCP servers as planets, the planet card, UFOs sharing a roof and labels that move off what covers them',
    layer: 'agent-flow',
    issues: [601, 604, 609, 611],
    manual: [
        { name: 'The eight planet models (no Earth, plus the Moon) look right', why: 'the issue asks for Adrián\'s review of the models: taste', issues: [601] },
        { name: 'A real Claude Code session in the VS Code extension (transcript source) shows the planets the same way', why: 'this run drives the IDE\'s ACP feed; the transcript path is covered by unit tests only', issues: [601] },
        { name: 'No visible frame drop on Quest while labels are checked and eased', why: 'needs a headset; software GL here runs at a few frames a second', issues: [611] },
        { name: 'Moves are eased, no jitter while the camera moves', why: 'motion is judged by eye', issues: [611] },
    ],
    async run({ evidence, ...context }) {
        const project = new DemoProject(scratchDir('mcp-planets'));
        const fixture = mcpSession(project);
        const replay = await replayIdeChat(project, fixture.entries, { mcpServers: SEEDED, chatId: '0f8c1f3e-5b8a-4c39-9a51-acce97a2c601', title: 'MCP demo' });
        const datasetFile = saveDataset(replay.dataset, path.join(context.out, '_data', 'mcp-dataset.json'));
        const scene = await SceneDriver.open({ datasetFile, toolIds: replay.toolIds, sessionLabel: 'MCP demo' });
        try {
            const { dataset } = replay;
            const step = (id) => scene.stepOf(id);
            const { expected } = fixture;

            // ---- #601: data through the IDE's feed
            await evidence.check('The IDE chat yields one MCP server per server used, in first-seen order: the IDE\'s own code-xr from the start, github and claude-in-chrome at their first call', () => {
                const servers = dataset.mcpServers.map((server) => ({ name: server.name, since: server.since, calls: server.calls }));
                assert.deepEqual(servers.map((server) => server.name), expected.servers);
                assert.equal(servers[0].since, 0, 'code-xr is loaded from the start');
                assert.equal(servers[1].since, step(expected.firstCall.github).seq);
                assert.equal(servers[2].since, step(expected.firstCall['claude-in-chrome']).seq);
                assert.deepEqual(Object.fromEntries(servers.map((server) => [server.name, server.calls])), expected.calls);
                return servers;
            }, { issues: [601] });
            await evidence.check('Every `mcp__<server>__<tool>` call becomes an MCP step on its server, by the agent that made it', () => {
                const calls = ['mcp-status', 'mcp-issue', 'web-navigate', 'mcp-hotspots', 'mcp-pr'].map((id) => {
                    const s = step(id);
                    return { id, kind: s.kind, server: dataset.mcpServers[s.mcp]?.name, actor: s.actor };
                });
                assert.ok(calls.every((call) => call.kind === 'mcp'), JSON.stringify(calls));
                assert.deepEqual(calls.map((call) => call.server), ['code-xr', 'github', 'claude-in-chrome', 'code-xr', 'github']);
                assert.deepEqual(calls.map((call) => call.actor > 0), [false, false, true, false, false], 'only the navigate call is the sub-agent\'s');
                return calls;
            }, { issues: [601] });

            // ---- #601: the sky at the first GitHub call (main agent)
            const issue = step('mcp-issue');
            await scene.stepInto(issue.seq);
            let s = await sky(scene);
            let graph = await scene.graph();
            await evidence.check('At the first GitHub call: three planets (Jupiter, Saturn, Mars), each with its server name; claude-in-chrome not risen yet', () => {
                assert.deepEqual(s.planets.map((p) => p.name), expected.servers);
                assert.deepEqual(s.planets.map((p) => p.body), ['jupiter', 'saturn', 'mars']);
                assert.deepEqual(s.plates, ['code-xr', 'github', 'claude-in-chrome']);
                assert.deepEqual(s.planets.map((p) => p.shown), [true, true, false]);
                return s.planets;
            }, { issues: [601] });
            await evidence.check('The main UFO wears the mcp skin and is linked to the GitHub planet', () => {
                assert.deepEqual(s.links, [{ actor: 0, planet: 1 }]);
                assert.equal(graph.sceneWorkers[0].skin, 'mcp');
                return { links: s.links, skin: graph.sceneWorkers[0].skin };
            }, { issues: [601] });
            await scene.camera('overview');
            await evidence.shot(scene.page, 'planets-overview', 'Overview: the code-xr and github planets above the city, the main UFO linked to github', { issues: [601] });
            const github = s.planets[1].at;
            await scene.lookAtLocal({ x: github[0] - 0.2, y: github[1] - 0.15, z: github[2] + 0.4 }, { x: 0.35, y: 0.12, z: 1.5 });
            await evidence.shot(scene.page, 'main-calls-github', 'The main UFO in its magenta mcp skin linked to the github planet (Saturn)', { issues: [601] });

            // ---- #601: the sub-agent's call
            const nav = step('web-navigate');
            await scene.stepInto(nav.seq);
            s = await sky(scene);
            graph = await scene.graph();
            await evidence.check('The sub-agent\'s browser call raises the claude-in-chrome planet and links the sub-agent\'s UFO to it', () => {
                assert.equal(s.planets[2].shown, true);
                assert.ok(s.links.some((link) => link.actor === nav.actor && link.planet === 2), JSON.stringify(s.links));
                assert.equal(graph.sceneWorkers[nav.actor].skin, 'mcp');
                return s.links;
            }, { issues: [601] });
            await scene.camera('overview');
            await evidence.shot(scene.page, 'subagent-calls-chrome', 'The sub-agent linked to the claude-in-chrome planet (Mars)', { issues: [601] });
            await scene.seek(issue.seq - 1);
            s = await sky(scene);
            await evidence.check('Seeking back before the browser call hides its planet again', () => {
                assert.deepEqual(s.planets.map((p) => p.shown), [true, false, false]);
            }, { issues: [601] });

            // ---- #601: play and seek give the same picture
            const pr = step('mcp-pr');
            await scene.stepInto(pr.seq);
            const played = await sky(scene);
            await scene.seek(0);
            await scene.seek(pr.seq);
            const sought = await sky(scene);
            await evidence.check('Playing into the PR call and seeking straight to it give the same sky (planets, links)', () => {
                assert.deepEqual(sought.planets.map((p) => [p.name, p.shown, p.linked]), played.planets.map((p) => [p.name, p.shown, p.linked]));
                assert.deepEqual(sought.links, played.links);
                return played.links;
            }, { issues: [601] });

            // ---- #604: the planet card
            await scene.camera('overview');
            await sleep(600);
            await scene.click(await scene.screenOfStation('planet:1'));
            let legends = await scene.legends();
            const card = await scene.page.evaluate(() => {
                const t = window.CodeXRAgentFlowRuntime.__testing;
                return t.planetCardModel(t.getView(), 'planet:1', true);
            });
            await evidence.check('Clicking the github planet pins its card: name, "Pinned - MCP server on Saturn - calling now", Calls 2 of 2', () => {
                assert.equal(legends.pinned?.station, 'planet:1', JSON.stringify(legends.pinned));
                assert.equal(legends.pinned.shown, true);
                assert.equal(card.title, 'github');
                assert.equal(card.subtitle, 'Pinned - MCP server on Saturn - calling now');
                assert.deepEqual(card.rows.find((row) => row.label === 'Calls'), { label: 'Calls', value: '2 of 2' });
                assert.ok(legends.pinned.text.some((text) => /2 of 2/.test(text)), legends.pinned.text.join(' | '));
                return { subtitle: card.subtitle, text: legends.pinned.text };
            }, { issues: [604] });
            const cardPlace = await scene.page.evaluate(() => {
                const t = window.CodeXRAgentFlowRuntime.__testing;
                const view = t.getView();
                const planet = view.mcpSky.planets[1];
                const card = view.legends.pinned.wrap.object3D.position;
                return { card: card.toArray(), planet: [planet.spot.x, planet.spot.y, planet.spot.z], legendBand: t.legendAltitude(view) };
            });
            await evidence.check('The card stands over its own planet (above its name plate), not down in the legend band in front of the other planets', () => {
                const [cx, cy, cz] = cardPlace.card;
                const [px, py, pz] = cardPlace.planet;
                assert.ok(Math.hypot(cx - px, cz - pz) < 0.25, `card ${cardPlace.card} vs planet ${cardPlace.planet}`);
                assert.ok(cy > py, 'above the planet');
                return cardPlace;
            }, { issues: [604] });
            await scene.lookAtLocal({ x: github[0], y: github[1] + 0.1, z: github[2] }, { x: 0.3, y: 0.15, z: 1.6 });
            await evidence.shot(scene.page, 'planet-card', 'The github planet\'s card pinned over its name plate', { issues: [604] });

            // Hover a building while the planet card is pinned: the two cards must not cover each other.
            await scene.camera('overview');
            await sleep(600);
            const reports = scene.fileIndex('backend/services/reports.py');
            await scene.hover(await scene.screenOfFile(reports));
            // On a slow machine the card can take longer than the fixed wait of hover(); the check below says so if it never comes.
            await scene.page.waitForFunction(() => window.CodeXRAgentFlowRuntime.__testing.getView().hoverFile >= 0, undefined, { polling: 100, timeout: 8000 }).catch(() => {});
            await sleep(200);
            legends = await scene.legends();
            await sleep(800);
            const both = await placements(scene);
            await evidence.check('With the planet card pinned and a building hovered, both cards show and neither overlaps another label on screen', () => {
                assert.equal(legends.pinned?.station, 'planet:1');
                assert.equal(legends.hover?.shown, true, JSON.stringify(legends.hover));
                const cards = both.filter((entry) => entry.id === 'legend:pinned' || entry.id === 'legend:hover');
                assert.equal(cards.length, 2, JSON.stringify(both));
                assert.ok(cards.every((entry) => entry.overlaps === 0), JSON.stringify(cards));
                return cards;
            }, { issues: [604, 611] });
            await evidence.shot(scene.page, 'planet-card-and-hover', 'Planet card pinned and a building card on hover: side by side, not on top of each other', { issues: [604] });
            await scene.page.mouse.move(5, 5);
            await sleep(500);
            await scene.camera('overview');
            await scene.click(await scene.screenOfStation('planet:1'));
            await scene.page.mouse.move(5, 5);
            await sleep(500);
            legends = await scene.legends();
            await evidence.check('Clicking the planet again unpins its card', () => {
                assert.ok(!legends.pinned?.shown, JSON.stringify(legends.pinned));
            }, { issues: [604] });

            // ---- #604: a live session refreshes the totals
            const ctx = { newId: (() => { let n = 1000; return () => `n${++n}`; })() };
            for (const entry of [...acp.user('Also comment on the issue.'), ...acp.mcp('mcp-comment', 'github', 'add_issue_comment', { issue_number: 12 }, 'Commented'), ...acp.turnEnd()]) {
                if (entry.acp) { for (const event of replay.modules.mapSessionUpdate(entry.acp, ctx)) { replay.feed.onEvent(replay.info, event); } }
                else if (entry.event) { replay.feed.onEvent(replay.info, { ...entry.event, at: new Date().toISOString() }); }
            }
            const live = replay.service.rebuildNow();
            await scene.applyDataset(live);
            await scene.page.waitForFunction((n) => window.CodeXRAgentFlowRuntime.getState().steps === n, live.steps.length, { timeout: 20000 });
            await scene.seek(pr.seq);
            const liveCard = await scene.page.evaluate(() => {
                const t = window.CodeXRAgentFlowRuntime.__testing;
                return t.planetCardModel(t.getView(), 'planet:1', false);
            });
            await evidence.check('After a live append with a third GitHub call, the card at the PR step reads "Calls 2 of 3" (total refreshed, never below the calls shown)', () => {
                assert.deepEqual(liveCard.rows.find((row) => row.label === 'Calls'), { label: 'Calls', value: '2 of 3' });
                return liveCard.rows;
            }, { issues: [604] });

            // ---- #609: two UFOs over one roof
            const readApi = step('read-api');
            const webRead = step('web-read-api');
            await evidence.check('The main agent and the sub-agent read the same file (web/src/api.ts) back to back', () => {
                assert.deepEqual(readApi.files, webRead.files);
                assert.notEqual(readApi.actor, webRead.actor);
            }, { issues: [609] });
            await scene.stepInto(readApi.seq);
            await sleep(600);
            const crowd = (await ufos(scene)).filter((u) => u && u.shown);
            const pair = crowd.filter((u) => u.actor === readApi.actor || u.actor === webRead.actor);
            const gap = await scene.page.evaluate(() => window.CodeXRAgentFlowRuntime.__testing.CROWD_GAP);
            await evidence.check('The two UFOs over web/src/api.ts sit side by side a saucer\'s gap apart at one altitude (within 1 cm), not on top of each other', () => {
                assert.equal(pair.length, 2, JSON.stringify(crowd));
                assert.ok(pair.every((u) => u.crowded), 'both are in a crowd');
                const [a, b] = pair;
                const across = Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2]);
                assert.ok(Math.abs(across - gap) < 0.01, `ground distance ${across.toFixed(3)} vs gap ${gap}`);
                // Within 1 cm of table space (a saucer is ~10 cm wide): one row, not a staircase.
                assert.ok(Math.abs(a.at[1] - b.at[1]) < 0.01, `altitudes ${a.at[1]} / ${b.at[1]}`);
                return { across: Number(across.toFixed(3)), altitudes: [a.at[1], b.at[1]].map((y) => Number(y.toFixed(3))) };
            }, { issues: [609] });
            await evidence.check('Their name tags alternate: one above its saucer, the other below, so they do not cover each other', () => {
                const sides = pair.map((u) => Math.sign(u.tag[1] - u.at[1]));
                assert.deepEqual([...sides].sort(), [-1, 1], JSON.stringify(pair));
                return pair.map((u) => ({ actor: u.actor, tagAbove: u.tag[1] > u.at[1] }));
            }, { issues: [609] });
            const api = scene.fileIndex('web/src/api.ts');
            await scene.lookAtFile(api, { x: 0.7, y: 0.35, z: 0.9 }, 0.25);
            await sleep(1200);
            const tags = (await placements(scene)).filter((entry) => entry.id.startsWith('ufo-tag:'));
            await evidence.check('Seen close up, no UFO name tag overlaps another label on screen', () => {
                assert.ok(tags.length >= 2, JSON.stringify(tags));
                assert.ok(tags.every((entry) => entry.overlaps === 0), JSON.stringify(tags));
                return tags;
            }, { issues: [609, 611] });
            await evidence.shot(scene.page, 'ufos-side-by-side', 'Main UFO and sub-agent over web/src/api.ts: side by side, tags above and below', { issues: [609] });
            await scene.camera('overview');
            await sleep(1200);
            const overviewTags = (await placements(scene)).filter((entry) => entry.id.startsWith('ufo-tag:') || entry.id === 'step-label');
            // Not asserted: the placer only offers 'near' spots to a UFO tag, and whether a small
            // overlap seen from far away is acceptable is a judgement (reported on #611, 9-dic).
            evidence.note(`Overview label placements (UFO tags and step label): ${JSON.stringify(overviewTags)}`);
            if (overviewTags.some((entry) => entry.overlaps > 0)) {
                evidence.needsHuman('From the overview, a UFO name tag is still reported as overlapping another label after the placer moved it (see the overview screenshot)', 'with only "near" spots for UFO tags it may be the best placement; whether it reads well from far away is a judgement', { issues: [611] });
            }
            await evidence.shot(scene.page, 'ufos-overview', 'The same moment from the overview', { issues: [609, 611] });

            // ---- #609: the row keeps its altitude while the building under it opens as an accordion (#412)
            const webReports = step('web-read-reports');
            const editFn = step('edit-reports-fn');
            await scene.stepInto(webReports.seq);
            await scene.stepInto(editFn.seq);
            await sleep(600);
            const over = (await ufos(scene)).filter((u) => u && u.shown && (u.actor === editFn.actor || u.actor === webReports.actor));
            const accordion = (await scene.graph()).accordion;
            await evidence.check('While the main agent edits reports.py (accordion open) and the sub-agent reads it, the two UFOs stay side by side, a saucer\'s gap apart, at one altitude (within 1 cm) above the opened stack', () => {
                assert.ok(accordion && accordion.t === 1, `accordion ${JSON.stringify(accordion)}`);
                assert.equal(over.length, 2, JSON.stringify(over));
                const [a, b] = over;
                assert.ok(a.crowded && b.crowded, 'both in a crowd');
                assert.ok(Math.abs(Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2]) - gap) < 0.01, 'a saucer gap apart');
                // Within 1 cm of table space (a saucer is ~10 cm wide): one row, not a staircase.
                assert.ok(Math.abs(a.at[1] - b.at[1]) < 0.01, `altitudes ${a.at[1]} / ${b.at[1]}`);
                assert.ok(Math.min(a.at[1], b.at[1]) > accordion.top, 'above the opened stack');
                return { accordionTop: Number(accordion.top.toFixed(3)), altitudes: over.map((u) => Number(u.at[1].toFixed(3))) };
            }, { issues: [609] });
            await scene.lookAtFile(scene.fileIndex('backend/services/reports.py'), { x: 1.0, y: 0.7, z: 1.3 }, 0.35);
            await evidence.shot(scene.page, 'ufos-over-accordion', 'Both UFOs side by side above reports.py opened as an accordion', { issues: [609] });

            // ---- #611: a label whose home is covered moves to a clear spot and comes back
            await scene.seek(pr.seq);
            await scene.camera('overview');
            await sleep(1200);
            const plateId = 'planet-plate:1';
            const plateOf = async () => (await placements(scene)).find((entry) => entry.id === plateId) || null;
            const home = await plateOf();
            await evidence.check('The planet name plates are registered with the shared label placer and sit at home when nothing covers them', () => {
                assert.ok(home, 'plate registered');
                assert.equal(home.dx, 0); assert.equal(home.dy, 0); assert.equal(home.clear, true);
                return home;
            }, { issues: [611] });
            await scene.page.evaluate(() => {
                const T = window.AFRAME.THREE;
                const view = window.CodeXRAgentFlowRuntime.__testing.getView();
                const plate = view.mcpSky.planets[1].label.object3D;
                const camera = document.querySelector('a-scene').camera;
                const eye = camera.getWorldPosition(new T.Vector3());
                const at = plate.getWorldPosition(new T.Vector3());
                const wall = new T.Mesh(new T.BoxGeometry(0.2, 0.07, 0.01), new T.MeshBasicMaterial({ color: 0xff00ff }));
                wall.position.copy(eye.clone().lerp(at, 0.5));
                wall.lookAt(eye);
                wall.name = 'acceptanceWall';
                view.rootEl.object3D.add(wall);
                view.rootEl.object3D.worldToLocal(wall.position);
                view.placer.refresh();
            });
            const moved = await scene.page.waitForFunction((id) => {
                const entry = window.CodeXRAgentFlowRuntime.__testing.labelPlacements().find((e) => e.id === id);
                return entry && (entry.dx !== 0 || entry.dy !== 0) && entry.clear ? entry : null;
            }, plateId, { timeout: 20000 }).then((handle) => handle.jsonValue()).catch(() => null);
            await evidence.check('Put something between the eye and the github plate: the plate moves to a nearby spot where it is fully visible', () => {
                assert.ok(moved, 'the plate did not move to a clear spot');
                return moved;
            }, { issues: [611] });
            await evidence.shot(scene.page, 'plate-moved', 'A magenta wall in front of the github name plate: the plate moved beside it', { issues: [611] });
            await scene.page.evaluate(() => {
                const view = window.CodeXRAgentFlowRuntime.__testing.getView();
                view.rootEl.object3D.remove(view.rootEl.object3D.getObjectByName('acceptanceWall'));
                view.placer.refresh();
            });
            const back = await scene.page.waitForFunction((id) => {
                const entry = window.CodeXRAgentFlowRuntime.__testing.labelPlacements().find((e) => e.id === id);
                return entry && entry.dx === 0 && entry.dy === 0 ? entry : null;
            }, plateId, { timeout: 20000 }).then((handle) => handle.jsonValue()).catch(() => null);
            await evidence.check('Take it away: the plate goes back home', () => {
                assert.ok(back, 'the plate did not return home');
                return back;
            }, { issues: [611] });
            const all = await placements(scene);
            await evidence.check('Across the scene, every label other than the UFO tags (step label, cards, planet plates) is clear of the others on screen', () => {
                const others = all.filter((entry) => !entry.id.startsWith('ufo-tag:'));
                assert.ok(others.every((entry) => entry.overlaps === 0), JSON.stringify(others.filter((entry) => entry.overlaps)));
                return others.map((entry) => entry.id);
            }, { issues: [611] });
            await evidence.check('No errors in the page while the planets, links and labels run', () => {
                const errors = scene.errors().filter((line) => !/GL Driver|GPU stall/.test(line));
                assert.deepEqual(errors, []);
            }, { issues: [601, 604, 609, 611] });
        } finally {
            await scene.close();
            replay.service.dispose();
            replay.feed.dispose();
        }
    },
};
