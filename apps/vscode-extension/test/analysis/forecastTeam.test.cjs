'use strict';

/**
 * Team ghosts (#1008, TG1 #1009, TG3 #1011): the team history the forecast
 * writes next to its dataset (src/core/forecast/forecastTeam.ts), on a
 * synthetic history: renames followed to the city's paths, deleted and
 * out-of-scope files dropped, the Knowledge layer's author indices kept,
 * births, areas, the newcomer tour's stops in both languages, and the
 * anonymous mode leaving no name behind.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'forecast', ...parts));

const { buildTeamHistory, finalPaths, areaKeys, anonymiseTeam, pseudonymOf } = out('forecastTeam.js');
const { TEAM_LIMITS, teamFileName, teamAuthorNamesOf } = out('forecastTeamModels.js');
const { TEAM_TEXT } = out('forecastTeamText.js');
const { buildForecastDataset } = out('forecastBuilder.js');
const { ForecastService } = out('forecastService.js');

const ANN = ['ann@x.org', 'Ann Lee'];
const BOB = ['bob@x.org', 'Bob Diaz'];
const CAT = ['cat@x.org', 'Cat Moss'];
const DAN = ['dan@x.org', 'Dan Ruiz'];
const DAY = 86_400;
const T0 = 1_600_000_000;

function change(file, previousPath) {
    return { path: file, ...(previousPath ? { previousPath } : {}), added: 4, deleted: 1, binary: false };
}

function commit(i, who, files, options = {}) {
    return {
        hash: `c${String(i).padStart(7, '0')}`, time: T0 + i * DAY, author: who[0], name: who[1], subject: options.subject || `Work ${i}`,
        files, deleted: options.deleted || [],
    };
}

/**
 * 160 commits in `app/` (the analysed folder) of a bigger repository. Ann
 * founds src/ and leaves after day 60; Bob owns lib/; Cat shares src/e.ts
 * with Bob; Dan only touches docs outside the city. old.ts is renamed to
 * src/f.ts at commit 100; src/gone.ts is deleted at 120; other/x.ts is out
 * of scope.
 */
function history() {
    return Array.from({ length: 160 }, (_, i) => {
        if (i === 0) { return commit(i, ANN, [change('app/src/a.ts'), change('app/src/b.ts'), change('app/old.ts'), change('app/src/gone.ts')], { subject: 'Initial import' }); }
        if (i === 100) { return commit(i, CAT, [change('app/src/f.ts', 'app/old.ts')], { subject: 'Move old into src' }); }
        if (i === 120) { return commit(i, BOB, [change('app/src/gone.ts')], { subject: 'Remove gone', deleted: ['app/src/gone.ts'] }); }
        if (i % 11 === 0) { return commit(i, DAN, [change('README.md'), change('other/x.ts')]); }
        if (i < 60 && i % 2 === 0) { return commit(i, ANN, [change('app/src/a.ts'), change('app/src/b.ts'), change('app/old.ts')]); }
        if (i % 3 === 0) { return commit(i, CAT, [change('app/src/e.ts'), change(i > 100 ? 'app/src/f.ts' : 'app/old.ts')], { subject: i % 9 === 0 ? 'Fix crash in e' : `Work ${i}` }); }
        return commit(i, BOB, i % 2 ? [change('app/lib/c.ts'), change('app/lib/d.ts')] : [change('app/src/e.ts'), change('app/lib/c.ts')]);
    });
}

function tracked() {
    return new Set(['app/src/a.ts', 'app/src/b.ts', 'app/src/e.ts', 'app/src/f.ts', 'app/lib/c.ts', 'app/lib/d.ts', 'README.md', 'other/x.ts']);
}

function build(options = {}) {
    const commits = history();
    const dataset = buildForecastDataset({ commits, rootName: 'app', scopePrefix: 'app', trackedFiles: tracked(), now: 5 });
    const team = buildTeamHistory({ commits, dataset, scopePrefix: 'app', now: 7, ...options });
    return { commits, dataset, team };
}

test('renames map an old path to where it ends up; a deletion hides the path from older commits', () => {
    const commits = [
        { hash: 'a', time: 1, author: 'a', subject: 's', files: [change('x.ts'), change('y.ts')], deleted: [] },
        { hash: 'b', time: 2, author: 'a', subject: 's', files: [change('z.ts', 'x.ts')], deleted: [] },
        { hash: 'c', time: 3, author: 'a', subject: 's', files: [change('w/z.ts', 'z.ts'), change('y.ts')], deleted: ['y.ts'] },
        { hash: 'd', time: 4, author: 'a', subject: 's', files: [change('y.ts')], deleted: [] },
    ];
    const finals = finalPaths(commits);
    assert.deepEqual(finals[0][0], 'w/z.ts', 'two renames followed');
    assert.equal(finals[1][0], 'w/z.ts');
    assert.ok(finals[0][1].startsWith('\u0000'), 'y.ts before its deletion is a file that no longer exists');
    assert.equal(finals[3][0], 'y.ts', 'a file re-created later at the same path is a new file');
});

test('areas: top-level folders, the dominant one split a level deeper', () => {
    assert.deepEqual(areaKeys(['a/x.ts', 'b/y.ts', 'c.ts']), ['a', 'b', '']);
    const keys = areaKeys(['src/core/a.ts', 'src/core/b.ts', 'src/ui/c.ts', 'src/ui/d.ts', 'docs/e.md']);
    assert.deepEqual(keys, ['src/core', 'src/core', 'src/ui', 'src/ui', 'docs']);
    assert.deepEqual(areaKeys(['src/a.ts', 'src/b.ts']), ['src', 'src'], 'nothing to split into');
});

test('the team history: city paths, replay events, births, authors on the Knowledge indices', () => {
    const { dataset, team } = build();
    assert.equal(dataset.status, 'ready');
    assert.deepEqual(team.files, dataset.files.map((file) => file.path), 'the dataset order');
    assert.ok(!team.files.includes('src/gone.ts') && !team.files.includes('old.ts'));
    const f = team.files.indexOf('src/f.ts');
    assert.ok(f >= 0, 'the renamed file is drawn under its new path');
    assert.equal(team.born[f], T0 * 1000, 'its birth is old.ts\'s: the rename carries the history');
    const ann = team.authors.findIndex((author) => author.name === 'Ann Lee');
    assert.equal(team.creator[team.files.indexOf('src/a.ts')], ann);
    // Knowledge indices first and identical.
    dataset.knowledge.authors.forEach((author, index) => {
        assert.equal(team.authors[index].name, author.name);
        assert.equal(team.authors[index].knowledge, index);
        assert.equal(team.authors[index].initials, author.initials);
    });
    assert.equal(team.authors.some((author) => author.name === 'Dan Ruiz'), false, 'Dan never touched a city file: the city never sees him');
    assert.ok(team.authors.every((author) => author.knowledge >= 0 || author.events > 0 || team.creator.includes(team.authors.indexOf(author))));
    // Dan only touched files the city does not draw: every one of his commits is skipped.
    assert.ok(team.skipped >= 14);
    assert.ok(team.events.every((event, i, list) => i === 0 || list[i - 1].t <= event.t), 'oldest first');
    assert.ok(team.events.every((event) => event.f.length >= 1 && event.f.every((index) => index >= 0 && index < team.files.length)));
    assert.ok(team.events.some((event) => event.fix === 1), 'fix commits flagged');
    assert.equal(team.events[0].s, 'Initial import');
    assert.equal(team.authors[ann].active, false, 'Ann left');
    assert.ok(team.authors.some((author) => author.active));
    assert.equal(JSON.stringify(team).includes('@x.org'), false, 'no email');
    assert.deepEqual(buildTeamHistory({ commits: history(), dataset, scopePrefix: 'app', now: 7 }), team, 'deterministic');
});

test('events are capped to the newest; births still come from the whole history', () => {
    const { dataset, commits } = build();
    const team = buildTeamHistory({ commits, dataset, scopePrefix: 'app', now: 7, maxEvents: 10 });
    assert.equal(team.events.length, 10);
    assert.equal(team.events[team.events.length - 1].t, commits[commits.length - 1].time * 1000);
    assert.equal(team.born[team.files.indexOf('src/a.ts')], T0 * 1000);
    assert.equal(TEAM_LIMITS.filesPerEvent, 12);
});

test('areas and who to ask', () => {
    const { team } = build();
    const src = team.areas.find((area) => area.path === 'src');
    const lib = team.areas.find((area) => area.path === 'lib');
    assert.ok(src && lib, JSON.stringify(team.areas.map((area) => area.path)));
    const bob = team.authors.findIndex((author) => author.name === 'Bob Diaz');
    assert.equal(lib.ask[0], bob, 'Bob is who to ask about lib/');
    assert.ok(src.ask.every((author) => team.authors[author].active), 'only active people are suggested');
    assert.ok(team.authors[bob].areas.includes('lib'));
});

test('the newcomer tour: stops in order, tokens instead of names, the facts they state', () => {
    const { team } = build();
    const kinds = team.tour.stops.map((stop) => stop.kind);
    assert.equal(kinds[0], 'intro');
    assert.deepEqual(kinds.filter((kind) => kind === 'area').length, 2);
    for (const kind of ['origins', 'hotspot', 'start', 'people']) { assert.ok(kinds.includes(kind), kind); }
    assert.equal(team.tour.narrator, 'script');
    const all = JSON.stringify(team.tour);
    assert.equal(/Ann Lee|Bob Diaz|Cat Moss/.test(all), false, 'people appear as {@n} tokens');
    const origins = team.tour.stops.find((stop) => stop.kind === 'origins');
    const ann = team.authors.findIndex((author) => author.name === 'Ann Lee');
    assert.equal(origins.guide, ann, 'the founder presents the origins');
    assert.ok(origins.narration.includes(`{@${ann}}`));
    assert.ok(origins.paths.includes('src/a.ts'));
    for (const stop of team.tour.stops) {
        assert.ok(stop.title && stop.narration, stop.id);
        assert.ok(stop.paths.every((p) => team.files.includes(p)), `${stop.id} frames city files only`);
        // Every number the narration states is a fact of the stop (what TG4 checks an AI against).
        for (const number of stop.narration.replace(/\{@\d+\}/g, '').match(/\d+/g) || []) { assert.ok(stop.facts.includes(number), `${stop.id}: ${number} in ${JSON.stringify(stop.facts)}`); }
        for (const tokenMatch of stop.narration.match(/\{@\d+\}/g) || []) { assert.ok(stop.people.includes(Number(tokenMatch.slice(2, -1))), `${stop.id}: ${tokenMatch}`); }
    }
    const intro = team.tour.stops[0];
    assert.ok(intro.rows[2].text.startsWith(`${team.tour.stops.length} stops`), intro.rows[2].text);
    const start = team.tour.stops.find((stop) => stop.kind === 'start');
    assert.ok(start.paths.every((p) => !/test/.test(p)));
});

test('the tour in Spanish has the same stops and translated words', () => {
    const { dataset, commits } = build();
    const en = buildTeamHistory({ commits, dataset, scopePrefix: 'app', now: 7, locale: 'en' });
    const es = buildTeamHistory({ commits, dataset, scopePrefix: 'app', now: 7, locale: 'es' });
    assert.deepEqual(es.tour.stops.map((stop) => stop.id), en.tour.stops.map((stop) => stop.id));
    assert.deepEqual(es.tour.stops.map((stop) => stop.paths), en.tour.stops.map((stop) => stop.paths));
    assert.equal(es.tour.locale, 'es');
    assert.ok(es.tour.stops[0].title.startsWith('Bienvenido a'));
    assert.ok(es.tour.stops.find((stop) => stop.kind === 'origins').subtitle.includes(' de '), 'Spanish dates');
});

test('both catalogues have the same keys and the same arities', () => {
    const walk = (a, b, where) => {
        assert.equal(typeof a, typeof b, where);
        if (typeof a === 'function') { assert.equal(a.length, b.length, where); return; }
        if (a && typeof a === 'object') {
            assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), where);
            for (const key of Object.keys(a)) { if (key !== 'locale') { walk(a[key], b[key], `${where}.${key}`); } }
        }
    };
    walk(TEAM_TEXT.en, TEAM_TEXT.es, 'TEAM_TEXT');
    assert.equal(TEAM_TEXT.es.months.length, 12);
});

test('anonymous: no real name, initials or commit subject anywhere, in the team or the dataset', () => {
    const { dataset, commits } = build();
    const team = buildTeamHistory({ commits, dataset, scopePrefix: 'app', now: 7, authorNames: 'anonymous' });
    assert.equal(team.authorNames, 'anonymous');
    assert.ok(dataset.knowledge.authors.some((author) => author.name === 'Ann Lee'), 'the builder leaves the dataset alone');
    anonymiseTeam(dataset, null);
    const text = JSON.stringify({ team, dataset });
    for (const banned of ['Ann Lee', 'Bob Diaz', 'Cat Moss', 'A.L.', 'B.D.', 'C.M.', 'Initial import', 'Fix crash']) {
        assert.equal(text.includes(banned), false, banned);
    }
    assert.deepEqual(team.authors.map((author) => author.name), team.authors.map((_, i) => pseudonymOf(i).name));
    assert.equal(dataset.knowledge.authors[0].name, team.authors[0].name, 'one pseudonym per person in both');
    assert.equal(teamAuthorNamesOf('names'), 'names');
    assert.equal(teamAuthorNamesOf('whatever'), 'initials');
});

test('a dataset without a city has no team history', () => {
    const { commits } = build();
    const empty = buildForecastDataset({ commits: commits.slice(0, 5), rootName: 'app', now: 5 });
    assert.equal(buildTeamHistory({ commits: commits.slice(0, 5), dataset: empty, now: 7 }), null);
});

test('the service writes team-<rev>.json and its Spanish twin and names it in the entity; anonymous pseudonymises the dataset first', async () => {
    const commits = history();
    const log = commits.map((c) => [`\x1e${c.hash}\x1f${c.time}\x1f${c.author}\x1f${c.subject}\x1f${c.name}`,
        ...c.files.map((f) => `4\t1\t${f.previousPath ? `${f.previousPath} => ${f.path}` : f.path}`),
        ...c.deleted.map((d) => ` delete mode 100644 ${d}`)]).flat();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
    const staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'team-static-'));
    const git = {
        async lines(cwd, args, onLine) {
            if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') { onLine(path.dirname(root)); return; }
            if (args[0] === 'rev-parse') { onLine('c0000159'); return; }
            if (args.includes('ls-files')) { tracked().forEach((file) => onLine(file.replace(/^app\//, `${path.basename(root)}/`))); return; }
            if (args.includes('log')) { log.map((line) => line.replace(/(\t| )app\//g, `$1${path.basename(root)}/`).replace(/ => app\//, ` => ${path.basename(root)}/`)).forEach(onLine); }
        },
    };
    for (const authorNames of ['initials', 'anonymous']) {
        const service = new ForecastService({ root, staticRoot, git, now: () => 9, authorNames: () => authorNames });
        const entity = await service.run();
        assert.equal(entity.status, 'ready', entity.message);
        assert.equal(entity.teamUrl, `/forecast/${teamFileName(entity.revision)}`);
        const en = JSON.parse(fs.readFileSync(path.join(staticRoot, 'forecast', teamFileName(entity.revision)), 'utf8'));
        const es = JSON.parse(fs.readFileSync(path.join(staticRoot, 'forecast', teamFileName(entity.revision, 'es')), 'utf8'));
        assert.equal(en.tour.locale, 'en');
        assert.equal(es.tour.locale, 'es');
        assert.ok(en.files.includes('src/f.ts'), JSON.stringify(en.files));
        const written = fs.readFileSync(path.join(staticRoot, 'forecast', 'forecast.json'), 'utf8')
            + fs.readFileSync(path.join(staticRoot, 'forecast', teamFileName(entity.revision)), 'utf8');
        assert.equal(written.includes('Ann Lee'), authorNames !== 'anonymous', authorNames);
        assert.equal(service.getDataset().knowledge.authors[0].name.startsWith('Dev '), authorNames === 'anonymous');
        service.dispose();
    }
});
