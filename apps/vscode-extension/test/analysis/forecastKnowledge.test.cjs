'use strict';

/**
 * Code Forecast Knowledge layer (#640, docs/forecast/README.md "Knowledge
 * layer"): degree of authorship with recency, alias merging, orphaned files
 * and the truck factor, on synthetic histories (deterministic), and the
 * dataset fields the builder adds.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'forecast', ...parts));

const {
    degreeOfAuthorship, resolveAuthorIdentities, initialsOf, fileAuthorship, computeTruckFactor, buildForecastKnowledge, DOA_COEFFICIENTS,
} = out('forecastKnowledge.js');
const { mineForecastHistory, authorIdentity } = out('forecastMiner.js');
const { buildForecastDataset } = out('forecastBuilder.js');
const { parseForecastLog, forecastGitArgs } = out('forecastGitLog.js');

/** commit(i, who, files): who is [email, name]. */
function commit(i, who, files, subject = `Work ${i}`) {
    return {
        hash: `c${i}`, time: 1_700_000_000 + i * 3600, author: who[0], name: who[1], subject,
        files: files.map((file) => ({ path: file, added: 4, deleted: 1, binary: false })), deleted: [],
    };
}

const ANN = ['ann@x.org', 'Ann Lee'];
const BOB = ['bob@x.org', 'Bob Diaz'];
const CAT = ['cat@x.org', 'Cat Moss'];

/**
 * 150 commits, 9 windows of 15 after a warm-up of 15. Ann wrote a.ts and
 * b.ts and left after commit 59; Bob owns c.ts and d.ts and stays; Cat
 * shares e.ts with Bob, and also stays.
 */
function teamHistory() {
    return Array.from({ length: 150 }, (_, i) => {
        if (i < 60 && i % 2 === 0) { return commit(i, ANN, ['src/a.ts', 'src/b.ts']); }
        if (i % 3 === 0) { return commit(i, CAT, ['src/e.ts']); }
        return commit(i, BOB, i % 2 ? ['src/c.ts', 'src/d.ts'] : ['src/e.ts', 'src/c.ts']);
    });
}

test('degree of authorship: creating and changing a file raise it, the others\' changes lower it', () => {
    const c = DOA_COEFFICIENTS;
    assert.equal(degreeOfAuthorship(false, 0, 0), c.base);
    assert.ok(Math.abs(degreeOfAuthorship(true, 10, 0) - (c.base + c.firstAuthorship + 10 * c.deliveries)) < 1e-12);
    assert.ok(degreeOfAuthorship(false, 5, 20) < degreeOfAuthorship(false, 5, 2));
    assert.ok(degreeOfAuthorship(true, 0, 0) > degreeOfAuthorship(false, 3, 0), 'first authorship weighs more than a few changes');
});

test('recency: old commits weigh less, so a recent heavy author overtakes the creator', () => {
    const state = { creator: 'ann', touchIndex: [0, 1, 2, 3, 4, 95, 96, 97, 98, 99], touchWho: ['ann', 'ann', 'ann', 'ann', 'ann', 'bob', 'bob', 'bob', 'bob', 'bob'] };
    const groups = { ann: 0, bob: 1 };
    const flat = fileAuthorship(state, (who) => groups[who], () => 1, 0.75);
    assert.equal(flat[0].group, 0, 'without recency the creator with as many commits wins');
    const decayed = fileAuthorship(state, (who) => groups[who], (index) => Math.pow(2, -(99 - index) / 10), 0.75);
    assert.equal(decayed[0].group, 1, 'with a short half-life the recent author is the main owner');
    assert.ok(decayed[0].share > 0.9);
    assert.ok(Math.abs(decayed.reduce((sum, score) => sum + score.share, 0) - 1) < 1e-9, 'shares sum to 1');
    assert.equal(decayed[0].normalised, 1);
});

test('aliases: a shared name or personal email merges, a shared noreply address does not', () => {
    const commits = [
        commit(0, ['a@home.org', 'aMonteSl'], ['x.ts']),
        commit(1, ['a@uni.edu', 'aMonteSl'], ['x.ts']),
        commit(2, ['1+am@users.noreply.github.com', 'Adrián Montes'], ['x.ts']),
        commit(3, ['1+am@users.noreply.github.com', 'aMonteSl'], ['x.ts']),
        commit(4, ['noreply@bot.com', 'Claude'], ['x.ts']),
        commit(5, ['noreply@bot.com', 'Adrián Montes'], ['x.ts']),
    ];
    const identities = resolveAuthorIdentities(commits);
    const groupOf = (c) => identities.groupOf(authorIdentity(c));
    assert.equal(new Set(commits.slice(0, 4).map(groupOf)).size, 1, 'one person under three emails');
    assert.equal(groupOf(commits[5]), groupOf(commits[0]), 'the name links the noreply commit to its person');
    assert.notEqual(groupOf(commits[4]), groupOf(commits[0]), 'the bot keeps its own identity');
    assert.equal(identities.names[groupOf(commits[0])], 'Adrián Montes', 'the full name is shown over the handle');
});

test('initials: two words, camel-case handles, emails', () => {
    assert.equal(initialsOf('Ann Lee'), 'A.L.');
    assert.equal(initialsOf('Adrián Montes Linares'), 'A.M.');
    assert.equal(initialsOf('aMonteSl'), 'A.M.');
    assert.equal(initialsOf('Claude'), 'C.');
    assert.equal(initialsOf('j.doe@x.org'), 'J.D.');
    assert.equal(initialsOf('42'), '?');
});

test('truck factor: greedy removal of the top authors until more than half of the files are orphaned', () => {
    // 6 files: author 0 alone on 3, 0+1 on 1, 1 alone on 1, 2 alone on 1.
    const files = [[0], [0], [0], [0, 1], [1], [2]];
    assert.deepEqual(computeTruckFactor(files, [0, 1, 2]), { value: 2, authors: [0, 1], orphanedShare: 5 / 6 });
    // Removing author 0 orphans 3 of 6 (50%): not more than half yet.
    assert.equal(computeTruckFactor([[0], [0], [0], [1], [1], [2]], [0, 1, 2]).value, 2);
    assert.equal(computeTruckFactor([[0], [0], [0], [0], [1], [2]], [0, 1, 2]).value, 1);
    // Authors already gone count before anyone is removed; past 50% the factor is 0.
    assert.deepEqual(computeTruckFactor(files, [1, 2], new Set([0])), { value: 1, authors: [1], orphanedShare: 5 / 6 });
    assert.equal(computeTruckFactor([[0], [0], [1]], [1], new Set([0])).value, 0);
    assert.equal(computeTruckFactor([], [0]).value, 0);
});

test('the team history: owners, the departed author\'s orphaned files, single owners, the truck factor', () => {
    const commits = teamHistory();
    const mining = mineForecastHistory(commits);
    const rows = mining.snapshots[mining.windows - 1];
    assert.deepEqual(rows.map((row) => row.path), ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts']);
    const { knowledge, files } = buildForecastKnowledge({ commits, plan: mining, files: rows.map((row) => row.state) });
    const byPath = Object.fromEntries(rows.map((row, i) => [row.path, files[i]]));
    const name = (index) => knowledge.authors[index].name;
    assert.deepEqual(knowledge.authors.map((author) => [author.name, author.initials, author.active]),
        [['Bob Diaz', 'B.D.', true], ['Ann Lee', 'A.L.', false], ['Cat Moss', 'C.M.', true]]);
    assert.equal(name(byPath['src/a.ts'].main), 'Ann Lee');
    assert.equal(byPath['src/a.ts'].orphaned, true, 'Ann left: nobody active knows a.ts');
    assert.equal(byPath['src/b.ts'].orphaned, true);
    assert.equal(name(byPath['src/c.ts'].main), 'Bob Diaz');
    assert.equal(byPath['src/c.ts'].activeOwners, 1, 'only Bob knows c.ts');
    assert.equal(byPath['src/c.ts'].orphaned, false);
    assert.equal(knowledge.orphaned, 2);
    assert.equal(knowledge.singleOwner, files.filter((file) => file.activeOwners === 1).length);
    for (const file of files) {
        assert.ok(file.owners.length >= 1 && file.owners.length <= 4);
        assert.equal(file.owners[0].doa, 1);
        assert.ok(file.owners.every((owner) => owner.share >= 0 && owner.share <= 1));
    }
    // 2 of 5 files are orphaned already; removing Bob orphans c.ts and d.ts too (4 of 5).
    assert.equal(knowledge.truckFactor.value, 1);
    assert.deepEqual(knowledge.truckFactor.authors.map(name), ['Bob Diaz']);
    assert.equal(knowledge.truckFactor.orphanedShare, 0.8);
    assert.equal(knowledge.truckFactor.classic.value, 2, 'everyone present: Bob and Ann');
    assert.equal(knowledge.inactiveWindows, 3);
    assert.equal(knowledge.activeSince, commits[15 + 6 * 15].time * 1000, 'the last 3 windows start at commit 105');
});

test('inactive windows decide who is active: a longer span brings the departed author back', () => {
    const commits = teamHistory();
    const mining = mineForecastHistory(commits);
    const rows = mining.snapshots[mining.windows - 1];
    const { knowledge } = buildForecastKnowledge({ commits, plan: mining, files: rows.map((row) => row.state), options: { inactiveWindows: 8 } });
    assert.equal(knowledge.orphaned, 0);
    assert.ok(knowledge.authors.every((author) => author.active));
    assert.equal(knowledge.truckFactor.value, knowledge.truckFactor.classic.value);
});

test('the dataset carries the layer, deterministic, and skips it on request', () => {
    const commits = teamHistory();
    const dataset = buildForecastDataset({ commits, rootName: 'team', now: 5 });
    assert.equal(dataset.status, 'ready');
    assert.equal(dataset.schemaVersion, 1, 'the schema stays compatible: fields are only added');
    assert.equal(dataset.knowledge.files, dataset.files.length);
    assert.ok(dataset.files.every((file) => file.knowledge && file.knowledge.main >= 0 && file.knowledge.main < dataset.knowledge.authors.length));
    assert.equal(JSON.stringify(dataset).includes('@x.org'), false, 'no email reaches the dataset');
    assert.deepEqual(buildForecastDataset({ commits, rootName: 'team', now: 5 }), dataset, 'deterministic');
    const without = buildForecastDataset({ commits, rootName: 'team', now: 5, knowledge: false });
    assert.equal(without.knowledge, undefined);
    assert.equal(without.files[0].knowledge, undefined);
    assert.deepEqual(without.files.map((file) => file.pFix), dataset.files.map((file) => file.pFix), 'the forecast itself is untouched');
});

test('the log carries the author name last; older four-field logs still parse', () => {
    assert.ok(forecastGitArgs(10).some((arg) => arg.startsWith('--format=') && arg.endsWith('%an')));
    const [named, bare] = parseForecastLog(['\x1ea\x1f1\x1fAnn@X\x1fFix it\x1fAnn Lee', '\x1eb\x1f2\x1fbob@x\x1fWork'].join('\n'));
    assert.equal(named.name, 'Ann Lee');
    assert.equal(named.subject, 'Fix it');
    assert.equal('name' in bare, false);
    assert.equal(bare.subject, 'Work');
});
