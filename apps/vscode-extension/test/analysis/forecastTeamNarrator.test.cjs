'use strict';

/**
 * Team ghosts, TG4 (#1012): the optional AI narrator of the newcomer tour
 * (src/core/forecast/forecastTeamNarrator.ts). Every rewrite is checked
 * against its stop's facts before it replaces the script; the server writer
 * (core/server/analysis/forecastTeamNarration.ts) and the wiring only run
 * when the `team.aiNarrator` preference is on. The AI is a fake here.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', ...parts));
const { narrationProblems, narrateTeamTour, buildTeamNarratorPrompt, TEAM_NARRATOR_SYSTEM } = out('forecast', 'forecastTeamNarrator.js');
const { teamFileName } = out('forecast', 'forecastTeamModels.js');
const { writeTeamNarration } = out('server', 'analysis', 'forecastTeamNarration.js');
const { wireForecast } = out('server', 'analysis', 'forecastHostWiring.js');

const sample = () => JSON.parse(fs.readFileSync(path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-team.json'), 'utf8'));
const stopOf = (team, id) => team.tour.stops.find((stop) => stop.id === id);

function answering(byId) {
    const asked = [];
    const ask = async (request) => {
        asked.push(request);
        const stops = JSON.parse(request.prompt.split('\n').at(-1)).map((stop) => ({ id: stop.id, narration: byId(stop) }));
        return { ok: true, text: JSON.stringify({ stops }), provider: 'fake-ai' };
    };
    return { ask, asked };
}

test('a narration that only restates the stop\'s facts is grounded', () => {
    const team = sample();
    const area = stopOf(team, 'area:apps/vscode-extension/src');
    assert.deepEqual(narrationProblems('Here lives src: 153 files, 91 commits lately. {@0} and {@1} know it best.', area), []);
    const origins = stopOf(team, 'origins');
    assert.deepEqual(narrationProblems('{@0} began in November 2026; look at eslint.config.mjs and vsix-listing.mjs, still here.', origins), []);
});

test('an invented number, file or person is caught and the stop keeps the script', () => {
    const team = sample();
    const area = stopOf(team, 'area:apps/vscode-extension/src');
    assert.ok(narrationProblems('src has 300 files.', area).some((problem) => problem.startsWith('number 300')));
    assert.ok(narrationProblems('Start from main.ts and ask {@0}.', area).some((problem) => problem.startsWith('file main.ts')));
    assert.ok(narrationProblems('Ask {@5}, the expert.', area).some((problem) => problem.includes('{@5}')));
    assert.ok(narrationProblems('Ask {@Ann}.', area).includes('broken person token'));
    assert.deepEqual(narrationProblems('   ', area), ['empty']);
    assert.ok(narrationProblems('word '.repeat(120), area).includes('too long'));
});

test('the prompt carries the stops\' facts and person tokens, never a name', () => {
    const team = sample();
    const prompt = buildTeamNarratorPrompt(team.tour.stops, 'es', team.rootName);
    assert.match(prompt, /Spanish/);
    assert.match(prompt, /\{@0\}/);
    for (const author of team.authors) {
        if (author.name.length > 2) { assert.ok(!prompt.includes(author.name), `no name in the prompt: ${author.name}`); }
    }
    assert.match(TEAM_NARRATOR_SYSTEM, /ONLY the facts/);
});

test('narrateTeamTour keeps grounded rewrites, rejects the rest and marks the tour as AI-narrated', async () => {
    const team = sample();
    const { ask, asked } = answering((stop) => (stop.id === 'intro' ? 'Welcome! It has 9999 commits.' : `${stop.title}. ${stop.narration}`));
    const result = await narrateTeamTour(team, ask);
    assert.equal(asked.length, 1, 'one call for the whole tour');
    assert.equal(result.rejected, 1);
    assert.equal(result.accepted, team.tour.stops.length - 1);
    assert.equal(result.team.tour.narrator, 'ai');
    assert.equal(result.team.tour.model, 'fake-ai');
    assert.deepEqual(result.team.tour.rejected, ['intro']);
    assert.equal(stopOf(result.team, 'intro').narration, stopOf(team, 'intro').narration, 'the hallucinated stop keeps the script');
    assert.equal(result.team.events.length, team.events.length, 'the history itself is untouched');
    assert.equal(team.tour.narrator, 'script', 'the scripted history is not mutated');
});

test('narrateTeamTour gives nothing back when the AI fails or answers garbage', async () => {
    const team = sample();
    assert.equal((await narrateTeamTour(team, async () => ({ ok: false, reason: 'unavailable', detail: 'no AI' }))).team, null);
    assert.equal((await narrateTeamTour(team, async () => ({ ok: true, text: 'sorry', provider: 'x' }))).team, null);
    assert.equal((await narrateTeamTour(team, async () => { throw new Error('boom'); })).team, null);
    const allBad = answering(() => 'There are 12345 files.');
    assert.equal((await narrateTeamTour(team, allBad.ask)).team, null);
});

test('writeTeamNarration writes the .ai twins next to the scripted history', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-narrator-'));
    try {
        const folder = path.join(root, 'forecast');
        fs.mkdirSync(folder);
        const team = sample();
        fs.writeFileSync(path.join(folder, teamFileName(4, 'en')), JSON.stringify(team));
        fs.writeFileSync(path.join(folder, teamFileName(4, 'es')), JSON.stringify({ ...team, tour: { ...team.tour, locale: 'es' } }));
        const { ask } = answering((stop) => stop.narration);
        assert.equal(await writeTeamNarration(root, 4, ask), '/forecast/team-4.ai.json');
        const en = JSON.parse(fs.readFileSync(path.join(folder, 'team-4.ai.json'), 'utf8'));
        const es = JSON.parse(fs.readFileSync(path.join(folder, 'team-4.ai.es.json'), 'utf8'));
        assert.equal(en.tour.narrator, 'ai');
        assert.equal(es.tour.locale, 'es');
        assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'team-4.json'), 'utf8')).tour.narrator, 'script', 'the script stays');
        assert.equal(await writeTeamNarration(root, 9, ask), null, 'no history, no narration');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('wireForecast narrates once per revision, and only with the preference on', async () => {
    for (const enabled of [false, true]) {
        const published = [];
        const asked = [];
        const disposables = [];
        const slot = wireForecast({
            enabled: true, sessionId: `s-narrator-${enabled}`, staticRoot: '/tmp/x', target: { targetType: 'directory', targetPath: '/p' },
            publish: (entity) => published.push(entity), disposables,
            writeBriefing: async () => null,
            aiNarrator: () => enabled,
            writeNarration: async (staticRoot, revision) => { asked.push(revision); return `/forecast/team-${revision}.ai.json`; },
        });
        const service = slot.service;
        service.setEntity({ status: 'ready', revision: 1, datasetUrl: '/forecast/forecast-1.json', teamUrl: '/forecast/team-1.json' });
        await new Promise((resolve) => setImmediate(resolve));
        if (enabled) {
            assert.deepEqual(asked, [1], 'one narration for the revision');
            assert.equal(published.at(-1).teamUrl, '/forecast/team-1.ai.json');
        } else {
            assert.deepEqual(asked, [], 'off by default');
            assert.equal(published.at(-1).teamUrl, '/forecast/team-1.json');
        }
        disposables.forEach((dispose) => dispose());
        service.dispose();
    }
});
