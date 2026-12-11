'use strict';

/**
 * Code Forecast health timeline (#654, docs/forecast/README.md "Health
 * timeline"): the Knowledge layer and the storm count replayed window by
 * window from the forecast's own mining, on synthetic histories
 * (deterministic), the trend sentence and the anomalies placed on windows.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'forecast', ...parts));

const { buildHealthTimeline, healthTrend, healthTrendSentence, healthWindowAt, placeAnomalies, windowEndIndex } = out('forecastHealth.js');
const { mineForecastHistory } = out('forecastMiner.js');
const { buildForecastDataset } = out('forecastBuilder.js');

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
 * 150 commits: a warm-up of 15, then 9 windows of 15. Ann owns a.ts and b.ts
 * and makes her last commit at 58 (window 2); Bob owns c.ts and d.ts; Cat
 * shares e.ts with Bob and makes the fixes.
 */
function teamHistory() {
    return Array.from({ length: 150 }, (_, i) => {
        if (i < 60 && i % 2 === 0) { return commit(i, ANN, ['src/a.ts', 'src/b.ts']); }
        if (i % 3 === 0) { return commit(i, CAT, ['src/e.ts'], i % 9 === 0 ? `Fix bug ${i}` : `Work ${i}`); }
        return commit(i, BOB, i % 2 ? ['src/c.ts', 'src/d.ts'] : ['src/e.ts', 'src/c.ts']);
    });
}

test('#654 an author leaving drops the truck factor at the right window', () => {
    const commits = teamHistory();
    const health = buildHealthTimeline({ commits, mining: mineForecastHistory(commits) });
    assert.equal(health.model, 'replay-v1');
    assert.deepEqual(health.windows.map((point) => point.window), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    // Ann is active while her last commit (58, window 2) lies in the last 3
    // windows: up to window 4. At the end of window 5 she counts as gone.
    assert.deepEqual(health.windows.map((point) => point.truckFactor), [2, 2, 2, 2, 2, 1, 1, 1, 1]);
    assert.deepEqual(health.windows.map((point) => point.orphaned), [0, 0, 0, 0, 0, 2, 2, 2, 2], 'a.ts and b.ts lose their only active owner');
    assert.ok(health.windows.every((point) => point.truckFactorClassic === 2), 'everyone present: Bob and Ann, all along');
    assert.ok(health.windows.every((point) => point.files === 5));
    assert.ok(health.windows.every((point) => point.storms === null), 'no fix learner given: no storm count');
    assert.equal(health.windows[0].endCommit, 'c29');
    assert.equal(health.windows[0].startAt, commits[15].time * 1000);
    assert.equal(health.windows[8].endAt, commits[149].time * 1000);
});

test('#654 an earlier point never sees a later commit', () => {
    const commits = teamHistory();
    const mining = mineForecastHistory(commits);
    const full = buildHealthTimeline({ commits, mining });
    // The same history cut after window 4: its points must equal the first five of the full run.
    const cut = commits.slice(0, windowEndIndex(mining, commits.length, 4) + 1);
    const shorter = buildHealthTimeline({ commits: cut, mining: mineForecastHistory(cut, { windowSize: 15 }) });
    const strip = (point) => ({ truckFactor: point.truckFactor, orphaned: point.orphaned, singleOwner: point.singleOwner, files: point.files });
    assert.deepEqual(shorter.windows.map(strip), full.windows.slice(0, 5).map(strip));
});

test('#654 the dataset carries the timeline: deterministic, last point = the Knowledge layer, storms from the chosen model', () => {
    const commits = teamHistory();
    const dataset = buildForecastDataset({ commits, rootName: 'team', now: 5 });
    const { windows } = dataset.health;
    assert.equal(windows.length, dataset.history.windows);
    const last = windows.at(-1);
    assert.equal(last.truckFactor, dataset.knowledge.truckFactor.value);
    assert.equal(last.truckFactorClassic, dataset.knowledge.truckFactor.classic.value);
    assert.equal(last.orphaned, dataset.knowledge.orphaned);
    assert.equal(last.singleOwner, dataset.knowledge.singleOwner);
    assert.equal(last.storms, dataset.files.filter((file) => file.weather === 'storm').length, 'the last point counts the storms of today\'s city');
    assert.deepEqual(windows.slice(0, 2).map((point) => point.storms), [null, null], 'nothing to train on yet');
    assert.ok(windows.slice(2).every((point) => Number.isInteger(point.storms) && point.storms >= 0 && point.storms <= 10));
    assert.deepEqual(buildForecastDataset({ commits, rootName: 'team', now: 5 }).health, dataset.health, 'deterministic');
    assert.equal(buildForecastDataset({ commits, rootName: 'team', now: 5, knowledge: false }).health, undefined, 'skipped with the layer');
});

test('#654 trends: direction per metric, the headline sentence', () => {
    const health = { model: 'replay-v1', windows: [3, 3, 2, 2, 1, 1, 1].map((truckFactor, window) => ({ window, truckFactor, orphaned: window, singleOwner: 4, storms: window < 2 ? null : 5 })) };
    assert.deepEqual(healthTrend(health, 'truckFactor', 6), { metric: 'truckFactor', label: 'Truck factor', from: 3, to: 1, windows: 6, direction: 'worse' });
    assert.equal(healthTrend(health, 'orphaned', 3).direction, 'worse');
    assert.equal(healthTrend(health, 'singleOwner').direction, 'same');
    assert.equal(healthTrend(health, 'storms').windows, 4, 'only the known points count');
    assert.equal(healthTrendSentence(health), 'Truck factor went 3 -> 1 in the last 6 windows (worse)');
    const steady = { model: 'replay-v1', windows: [0, 1, 2].map((window) => ({ window, truckFactor: 2, orphaned: 0, singleOwner: 1, storms: null })) };
    assert.equal(healthTrendSentence(steady), 'Truck factor held at 2 over the last 2 windows');
    const growing = { model: 'replay-v1', windows: [0, 1, 2].map((window) => ({ window, truckFactor: 2, orphaned: [1, 1, 6][window], singleOwner: 1, storms: null })) };
    assert.equal(healthTrendSentence(growing), 'Orphaned files went 1 -> 6 in the last 2 windows (worse)');
    assert.equal(healthTrendSentence(null), null);
    assert.equal(healthTrendSentence({ model: 'replay-v1', windows: [steady.windows[0]] }), null, 'one point is no trend');
});

test('#654 anomalies land on the window that holds their frame', () => {
    const day = (iso) => Date.parse(`${iso}T12:00:00Z`);
    const health = {
        model: 'replay-v1',
        windows: [
            { window: 0, startAt: day('2026-01-01'), endAt: day('2026-01-31') },
            { window: 1, startAt: day('2026-02-01'), endAt: day('2026-02-28') },
        ],
    };
    assert.equal(healthWindowAt(health, day('2025-12-01')), -1, 'before the timeline');
    assert.equal(healthWindowAt(health, day('2026-02-10')), 1);
    assert.equal(healthWindowAt(health, day('2026-05-01')), 1, 'after the last window: the last');
    const movie = {
        frames: [{ date: '2025-12-01' }, { date: '2026-01-10' }, { source: { timestamp: day('2026-02-20') / 1000 } }],
        anomalies: [
            { frameIndex: 0, kind: 'churn-burst', level: 'strong', explanation: 'early' },
            { frameIndex: 1, kind: 'mass-delete', level: 'notable', explanation: 'cleanup' },
            { frameIndex: 2, kind: 'complexity-spike', level: 'extreme', explanation: 'spike' },
        ],
    };
    assert.deepEqual(placeAnomalies(health, movie).map((entry) => [entry.window, entry.kind]), [[0, 'mass-delete'], [1, 'complexity-spike']]);
    assert.deepEqual(placeAnomalies(null, movie), []);
    assert.deepEqual(placeAnomalies(health, null), []);
});
