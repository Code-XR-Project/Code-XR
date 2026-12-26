const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// #1006 the XR `futures` mode: the pure scene builder, the service that
// writes the datasets and watches the session file, the room bridge and the
// host wiring. The sample session (three futures over a small shop project)
// is test/manual/futures/sampleSession.cjs.
const scene = require('../../out/core/futures/futuresScene.js');
const service = require('../../out/core/futures/futuresSceneService.js');
const { FuturesBridge, FUTURES_LOCAL_ONLY_MESSAGE } = require('../../out/core/server/analysis/futuresBridge.js');
const wiring = require('../../out/core/server/analysis/futuresHostWiring.js');
const sample = require('../manual/futures/sampleSession.cjs');

const { buildFuturesScene, resolveFuturesBuilding, FUTURES_COLORS } = scene;

function readySession() {
    return sample.session([sample.future(0), sample.future(1), sample.future(2)]);
}

function buildingOf(dataset, cityId, filePath) {
    return resolveFuturesBuilding(dataset, cityId, dataset.paths.indexOf(filePath));
}

test('one ground plan for every city: a lot per path of the union, inside the unit square, no overlaps', () => {
    const dataset = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session: readySession() });
    assert.equal(dataset.cities.length, 4);
    assert.deepEqual(dataset.cities.map((city) => city.id), ['base', 'A', 'B', 'C']);
    // The union: the 23 base files plus the two files added by B and C.
    assert.equal(dataset.paths.length, 25);
    assert.ok(dataset.paths.includes('src/discounts.ts') && dataset.paths.includes('test/discount.test.ts'));
    assert.equal(dataset.lots.length, dataset.paths.length);
    for (const city of dataset.cities) {
        assert.equal(city.buildings.length, dataset.paths.length, `${city.id} is aligned with the shared paths`);
    }
    const eps = 1e-9;
    dataset.lots.forEach((lot, i) => {
        assert.ok(lot.w > 0 && lot.d > 0);
        assert.ok(lot.x - lot.w / 2 >= -0.5 - eps && lot.x + lot.w / 2 <= 0.5 + eps, `lot ${i} inside in x`);
        assert.ok(lot.z - lot.d / 2 >= -0.5 - eps && lot.z + lot.d / 2 <= 0.5 + eps, `lot ${i} inside in z`);
        dataset.lots.slice(i + 1).forEach((other, j) => {
            const overlapX = Math.min(lot.x + lot.w / 2, other.x + other.w / 2) - Math.max(lot.x - lot.w / 2, other.x - other.w / 2);
            const overlapZ = Math.min(lot.z + lot.d / 2, other.z + other.d / 2) - Math.max(lot.z - lot.d / 2, other.z - other.d / 2);
            assert.ok(overlapX <= eps || overlapZ <= eps, `lots ${i} and ${i + j + 1} overlap`);
        });
    });
    assert.ok(dataset.districts.some((district) => district.path === 'src/api'), 'folders become districts');
});

test('a file keeps its lot whatever the futures do: the layout depends on the union only', () => {
    const full = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session: readySession() });
    const pending = buildFuturesScene({
        rootName: 'shop', baseFiles: sample.baseFiles,
        session: sample.session([sample.future(0, { status: 'running', report: null }), sample.future(1), sample.future(2)]),
    });
    for (const filePath of ['src/cart.ts', 'src/pricing.ts', 'src/discounts.ts']) {
        assert.deepEqual(pending.lots[pending.paths.indexOf(filePath)], full.lots[full.paths.indexOf(filePath)], filePath);
    }
    // The base city leaves the lot of a file added by a future empty.
    assert.equal(buildingOf(full, 'base', 'src/discounts.ts'), null);
    assert.equal(buildingOf(full, 'A', 'src/discounts.ts'), null);
    assert.ok(buildingOf(full, 'B', 'src/discounts.ts'));
});

test('buildings: new files green, more complexity amber, less sky blue, untouched slate (Okabe-Ito)', () => {
    const dataset = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session: readySession() });
    const pricingA = buildingOf(dataset, 'A', 'src/pricing.ts');
    assert.deepEqual([pricingA.state, pricingA.tone, pricingA.color], ['modified', 'worse', FUTURES_COLORS.worse]);
    assert.deepEqual(pricingA.before, { loc: 140, complexity: 18 });
    assert.deepEqual(pricingA.after, { loc: 147, complexity: 19 }, 'the base metrics moved by the measured delta');
    const pricingB = buildingOf(dataset, 'B', 'src/pricing.ts');
    assert.deepEqual([pricingB.tone, pricingB.color], ['better', FUTURES_COLORS.better]);
    const added = buildingOf(dataset, 'B', 'src/discounts.ts');
    assert.deepEqual([added.state, added.tone, added.color, added.before], ['added', 'new', FUTURES_COLORS.added, null]);
    assert.deepEqual(added.after, { loc: 42, complexity: 5 });
    const testFile = buildingOf(dataset, 'C', 'test/discount.test.ts');
    assert.equal(testFile.state, 'added');
    const untouched = buildingOf(dataset, 'C', 'src/cart.ts');
    assert.deepEqual([untouched.state, untouched.color], ['unchanged', FUTURES_COLORS.unchanged]);
    assert.equal(buildingOf(dataset, 'base', 'src/cart.ts').color, FUTURES_COLORS.base);
    // The same file stands at the same height where it did not change.
    assert.equal(untouched.height, buildingOf(dataset, 'base', 'src/cart.ts').height);
    assert.ok(pricingA.height > buildingOf(dataset, 'base', 'src/pricing.ts').height, 'more complexity, a taller building');
    for (const city of dataset.cities) {
        for (const building of city.buildings.map((_, index) => resolveFuturesBuilding(dataset, city.id, index)).filter(Boolean)) {
            assert.ok(building.height >= 0 && building.height <= 1);
            assert.match(building.color, /^#[0-9a-fA-F]{6}$/);
        }
    }
});

test('a big growth is vermillion, a deleted file a ghost, a rename leaves a ghost at its old lot', () => {
    const { REPORTS } = sample;
    const big = JSON.parse(JSON.stringify(REPORTS.C));
    big.files[0].delta.complexity = 5;
    big.files.push({ path: 'src/util/dates.ts', oldPath: null, status: 'deleted', additions: 0, deletions: 46, binary: false, measure: 'measured', before: { complexity: 6, codeLines: 46, functions: 4 }, after: null, delta: { complexity: -6, codeLines: -46, functions: -4 }, tone: 'better' });
    big.files.push({ path: 'src/util/money2.ts', oldPath: 'src/util/money.ts', status: 'renamed', additions: 1, deletions: 1, binary: false, measure: 'measured', before: { complexity: 7, codeLines: 52, functions: 4 }, after: { complexity: 7, codeLines: 52, functions: 4 }, delta: { complexity: 0, codeLines: 0, functions: 0 }, tone: 'same' });
    const dataset = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session: sample.session([sample.future(0), sample.future(2, { report: big })]) });
    assert.equal(buildingOf(dataset, 'C', 'src/pricing.ts').color, FUTURES_COLORS.muchWorse);
    const deleted = buildingOf(dataset, 'C', 'src/util/dates.ts');
    assert.deepEqual([deleted.state, deleted.ghost, deleted.tone, deleted.after], ['deleted', true, 'gone', null]);
    assert.equal(deleted.height, buildingOf(dataset, 'base', 'src/util/dates.ts').height, 'a ghost stands at its base height');
    assert.equal(buildingOf(dataset, 'C', 'src/util/money.ts').ghost, true);
    const renamed = buildingOf(dataset, 'C', 'src/util/money2.ts');
    assert.deepEqual([renamed.state, renamed.oldPath, renamed.tone], ['renamed', 'src/util/money.ts', 'same']);
    assert.equal(buildingOf(dataset, 'A', 'src/util/money.ts').state, 'unchanged');
});

test('statuses: a future still running is drawn as the base in its pending colour, its plaque says what it does', () => {
    const session = sample.session([
        sample.future(0),
        sample.future(1, { status: 'measuring', report: null, tests: null, activity: 'Committing and measuring the result' }),
        sample.future(2, { status: 'failed', report: null, tests: null, error: 'usage limit reached' }),
    ], 'running');
    const dataset = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session });
    const [, a, b, c] = dataset.cities;
    assert.equal(a.measured, true);
    assert.deepEqual([b.status, b.measured, b.adoptable], ['measuring', false, false]);
    assert.equal(b.plaque.status, 'measuring');
    assert.deepEqual(b.plaque.lines, ['Committing and measuring the result']);
    assert.equal(c.plaque.lines[0], 'Error: usage limit reached');
    assert.ok(b.buildings.filter(Boolean).every((building) => building === 'pending'), 'not measured yet: the shorthand');
    const pending = b.buildings.map((_, index) => resolveFuturesBuilding(dataset, 'B', index)).filter(Boolean);
    assert.ok(pending.every((building) => building.state === 'pending' && building.color === FUTURES_COLORS.pending));
    assert.equal(pending.length, sample.baseFiles.length);
    assert.equal(dataset.suggestion, null, 'no suggestion with one ready future');
});

test('plaques and the suggestion come from the shared comparison', () => {
    const dataset = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session: readySession(), revision: 4 });
    assert.equal(dataset.status, 'ready');
    assert.equal(dataset.revision, 4);
    const a = dataset.cities[1];
    assert.equal(a.plaque.title, 'A · Minimal change');
    assert.deepEqual(a.plaque.lines, ['Complexity +1', 'LOC +7', '1 file changed', '+9 / -2 lines', 'Tests pass']);
    assert.equal(a.plaque.tests, 'pass');
    assert.equal(dataset.cities.filter((city) => city.suggested).length, 1);
    assert.equal(dataset.suggestion.futureId, dataset.cities.find((city) => city.suggested).id);
    assert.equal(dataset.cities[3].plaque.lines[0], 'Complexity +3 (tests +6)', 'test complexity is counted apart');
    assert.equal(dataset.criteria.length, 5);
    assert.equal(dataset.cities[0].plaque.title, 'Base');
    assert.match(dataset.cities[0].plaque.lines[1], /^Commit b7e3c1d9a2 on main$/);
    const failing = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session: sample.session([sample.future(0, { tests: { command: 'npm test', passed: false, exitCode: 1, durationMs: 1, outputTail: '' } }), sample.future(1)]) });
    assert.equal(failing.cities[1].plaque.tests, 'fail');
    assert.equal(failing.cities[1].plaque.lines.at(-1), 'Tests FAIL');
});

test('no session: the base city alone, with the message that says where futures start', () => {
    const dataset = buildFuturesScene({ rootName: 'shop', baseFiles: sample.baseFiles, session: null });
    assert.equal(dataset.status, 'none');
    assert.match(dataset.message, /Start Alternative futures from the IDE or VS Code/);
    assert.equal(dataset.cities.length, 1);
    assert.equal(dataset.session, null);
    assert.deepEqual(dataset.sessions, []);
});

test('report paths are mapped into the analysed folder; files outside it are left out', () => {
    const mapPath = service.scenePathMapper('/repo', '/repo/src');
    assert.equal(mapPath('src/pricing.ts'), 'pricing.ts');
    assert.equal(mapPath('test/discount.test.ts'), null);
    const baseFiles = sample.baseFiles.filter((file) => file.path.startsWith('src/')).map((file) => ({ ...file, path: file.path.slice(4) }));
    const dataset = buildFuturesScene({ rootName: 'src', baseFiles, session: readySession(), mapPath });
    assert.ok(dataset.paths.includes('discounts.ts'));
    assert.ok(!dataset.paths.some((entry) => entry.includes('discount.test')));
    assert.equal(buildingOf(dataset, 'A', 'pricing.ts').tone, 'worse');
});

test('the classic analysis rows: relative paths, LOC and the total complexity (average x functions)', () => {
    assert.deepEqual(service.baseFileOf({ relativePath: 'src/a.ts', codeLines: 10, cyclomaticComplexityNumber: 2.5, functionCount: 4 }, '/p'), { path: 'src/a.ts', loc: 10, complexity: 10 });
    assert.deepEqual(service.baseFileOf({ filePath: '/p/src/b.ts', totalLines: 7, maxComplexity: 3 }, '/p'), { path: 'src/b.ts', loc: 7, complexity: 3 });
    assert.equal(service.baseFileOf({ filePath: '/elsewhere/c.ts' }, '/p'), null);
    assert.equal(service.baseFileOf(null, '/p'), null);
});

// ---- the service ------------------------------------------------------------

function tempDir(prefix) {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function waitFor(predicate, timeoutMs = 3000) {
    const started = Date.now();
    return new Promise((resolve, reject) => {
        const poll = () => {
            if (predicate()) { resolve(); return; }
            if (Date.now() - started > timeoutMs) { reject(new Error('timed out')); return; }
            setTimeout(poll, 20);
        };
        poll();
    });
}

function setup() {
    const staticRoot = tempDir('codexr-futures-static-');
    const dir = path.join(tempDir('codexr-futures-git-'), 'codexr', 'futures');
    fs.writeFileSync(path.join(staticRoot, 'data.json'), fs.readFileSync(path.join(__dirname, '..', 'manual', 'futures', 'sample-data.json')));
    return { staticRoot, dir };
}

function writeSession(dir, session) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${session.id}.json`), JSON.stringify(session));
}

/**
 * Saves the session until the watcher has shown it. macOS starts delivering file events a moment after
 * fs.watch returns, so a single save right after it can go unseen.
 */
async function saveUntil(dir, session, predicate) {
    writeSession(dir, session);
    const again = setInterval(() => writeSession(dir, session), 500);
    try {
        await waitFor(predicate, 10000);
    } finally {
        clearInterval(again);
    }
}

test('the service writes the dataset, publishes the entity and follows the session file live', async () => {
    const { staticRoot, dir } = setup();
    const entities = [];
    const svc = new service.FuturesSceneService({ root: '/home/dev/shop', staticRoot, resolveDir: async () => dir, debounceMs: 20 });
    svc.onEntity((entity) => entities.push(entity));
    try {
        const none = await svc.start();
        assert.equal(none.status, 'none');
        assert.match(none.message, /Start Alternative futures/);
        assert.equal(typeof none.datasetUrl, 'string', 'the base city is still drawn');
        assert.equal(entities[0].status, 'loading');
        const running = sample.session([sample.future(0, { status: 'running', report: null, tests: null }), sample.future(1)], 'running');
        await saveUntil(dir, running, () => svc.getEntity().status === 'ready');
        assert.equal(svc.getEntity().sessionId, running.id);
        assert.equal(svc.getDataset().cities[1].status, 'running');
        await saveUntil(dir, sample.session([sample.future(0), sample.future(1)]), () => svc.getDataset().cities[1].status === 'ready');
        const entity = svc.getEntity();
        const written = JSON.parse(fs.readFileSync(path.join(staticRoot, entity.datasetUrl), 'utf8'));
        assert.equal(written.revision, entity.revision);
        assert.equal(written.cities[1].plaque.lines[0], 'Complexity +1');
        assert.ok(fs.existsSync(path.join(staticRoot, 'futures', 'futures.json')), 'the stable name for agents and exports');
        // A save that changes nothing drawn (only its time stamp) publishes nothing new.
        const saved = JSON.parse(fs.readFileSync(path.join(dir, `${svc.getEntity().sessionId}.json`), 'utf8'));
        const count = entities.length;
        writeSession(dir, { ...saved, updatedAt: saved.updatedAt + 1000 });
        await svc.refresh();
        assert.equal(svc.getEntity().revision, entity.revision, 'same scene, same revision');
        assert.equal(entities.length, count, 'nobody is told to fetch it again');
    } finally {
        svc.dispose();
    }
});

test('adopt and discard refuse while futures run, and go through the controller on the shown session', async () => {
    const { staticRoot, dir } = setup();
    const calls = [];
    const controller = {
        adopt: async (id) => { calls.push(['adopt', id]); return { strategy: 'merge', into: 'main', commit: 'abc', nothingToMerge: false }; },
        discard: async () => { calls.push(['discard']); },
    };
    const svc = new service.FuturesSceneService({ root: '/home/dev/shop', staticRoot, resolveDir: async () => dir, openController: (session, folder) => { calls.push(['open', session.id, folder]); return controller; } });
    try {
        await assert.rejects(svc.adopt('A'), /No alternative futures/);
        writeSession(dir, sample.session([sample.future(0), sample.future(1, { status: 'running' })], 'running'));
        await assert.rejects(svc.adopt('A'), /still running/);
        assert.equal(calls.length, 0);
        const ready = readySession();
        writeSession(dir, ready);
        assert.deepEqual(await svc.adopt('A'), { strategy: 'merge', into: 'main', commit: 'abc', nothingToMerge: false });
        await svc.discard();
        assert.deepEqual(calls, [['open', ready.id, dir], ['adopt', 'A'], ['open', ready.id, dir], ['discard']]);
        // Another session can be shown; a bad id is refused.
        const older = { ...readySession(), id: 'f1765000000000aaaa', createdAt: 1 };
        writeSession(dir, older);
        assert.equal((await svc.selectSession(older.id)).sessionId, older.id);
        assert.equal(svc.getDataset().sessions.length, 2);
        assert.equal((await svc.selectSession(null)).sessionId, ready.id);
        await assert.rejects(svc.selectSession('../etc'), /not a futures session id/);
    } finally {
        svc.dispose();
    }
});

test('outside a git repository the entity says so', async () => {
    const { staticRoot } = setup();
    const svc = new service.FuturesSceneService({ root: '/nowhere', staticRoot, resolveDir: async () => null });
    try {
        const entity = await svc.start();
        assert.equal(entity.status, 'none');
        assert.equal(entity.message, service.FUTURES_NO_GIT_MESSAGE);
    } finally {
        svc.dispose();
    }
});

// ---- the bridge and the wiring ------------------------------------------------

function fakeService() {
    const calls = [];
    let entity = { entityKind: 'futures', entityId: 'main', status: 'idle', revision: 0, datasetUrl: null, sessionId: 'f1' };
    return {
        calls,
        getEntity: () => ({ ...entity }),
        start: async () => { calls.push('start'); entity = { ...entity, status: 'ready', revision: 1, datasetUrl: '/futures/futures-1.json' }; return { ...entity }; },
        selectSession: async (id) => { calls.push(`select:${id}`); return { ...entity }; },
        adopt: async (id) => { calls.push(`adopt:${id}`); if (id === 'B') { throw new Error('merge conflict'); } return { into: 'main', commit: 'abc123', strategy: 'merge', nothingToMerge: false }; },
        discard: async () => { calls.push('discard'); },
    };
}

test('the bridge answers the state to anyone and lets only this machine adopt or discard', async () => {
    const svc = fakeService();
    const sent = [];
    const local = { send: (message) => sent.push(message), local: true, role: 'host' };
    const guest = { send: (message) => sent.push(message), local: false, role: 'host' };
    const bridge = new FuturesBridge(() => svc, () => 'unused');
    assert.equal(await bridge.handleMessage(local, { type: 'forecast-run', payload: {} }), false);
    assert.equal(await bridge.handleMessage(guest, { type: 'futures-state-request', payload: {} }), true);
    assert.equal(sent.at(-1).type, 'futures-state');
    assert.equal(sent.at(-1).payload.entity.datasetUrl, '/futures/futures-1.json');
    await bridge.handleMessage(guest, { type: 'futures-select', payload: { sessionId: 'f2' } });
    assert.equal(svc.calls.at(-1), 'select:f2');

    await bridge.handleMessage(guest, { type: 'futures-adopt', payload: { futureId: 'A' } });
    assert.deepEqual(sent.at(-1), { type: 'futures-error', payload: { message: FUTURES_LOCAL_ONLY_MESSAGE } }, 'even the room host, when remote');
    await bridge.handleMessage(guest, { type: 'futures-discard', payload: {} });
    assert.equal(sent.at(-1).type, 'futures-error');
    assert.ok(!svc.calls.some((call) => call.startsWith('adopt') || call === 'discard'));

    await bridge.handleMessage(local, { type: 'futures-adopt', payload: { futureId: 'A' } });
    assert.deepEqual(sent.at(-1), { type: 'futures-adopted', payload: { futureId: 'A', sessionId: 'f1', commit: 'abc123', into: 'main' } });
    await bridge.handleMessage(local, { type: 'futures-adopt', payload: { futureId: 'Z; rm -rf' } });
    assert.match(sent.at(-1).payload.message, /is not a future/);
    await bridge.handleMessage(local, { type: 'futures-adopt', payload: { futureId: 'B' } });
    assert.deepEqual(sent.at(-1), { type: 'futures-error', payload: { message: 'merge conflict' } });
    await bridge.handleMessage(local, { type: 'futures-discard', payload: {} });
    assert.deepEqual(sent.at(-1), { type: 'futures-discarded', payload: { sessionId: 'f1' } });

    const absent = new FuturesBridge(() => null, () => wiring.FUTURES_FILE_REASON);
    await absent.handleMessage(local, { type: 'futures-state-request' });
    assert.deepEqual(sent.at(-1), { type: 'futures-error', payload: { message: wiring.FUTURES_FILE_REASON } });
});

test('the host wiring gives a file analysis the reason, and a folder a service', () => {
    const disposables = [];
    const base = { enabled: true, sessionId: 's-futures', staticRoot: os.tmpdir(), publish: () => {}, disposables };
    assert.equal(wiring.wireFutures({ ...base, enabled: false, target: { targetType: 'directory', targetPath: '/p' } }), wiring.FUTURES_NOT_ATTACHED);
    const file = wiring.wireFutures({ ...base, target: { targetType: 'file', targetPath: '/p/a.ts' } });
    assert.deepEqual(wiring.futuresAvailability(file), { enabled: false, reason: wiring.FUTURES_FILE_REASON });
    const folder = wiring.wireFutures({ ...base, target: { targetType: 'directory', targetPath: '/p' } });
    assert.deepEqual(wiring.futuresAvailability(folder), { enabled: true, reason: null });
    assert.equal(disposables.length, 3);
    disposables.forEach((dispose) => dispose());
    assert.equal(wiring.releaseFutures(folder), wiring.FUTURES_NOT_ATTACHED);
});

test('#1006 performance: untouched files are a shorthand, so the dataset grows with the change, not with the project times the futures', () => {
    const big = Array.from({ length: 2000 }, (_, i) => ({ path: `src/d${i % 40}/f${i}.ts`, loc: 20 + (i * 37) % 400, complexity: 1 + (i * 13) % 60 }));
    const baseFiles = [...sample.baseFiles, ...big];
    const dataset = buildFuturesScene({ rootName: 'big', baseFiles, session: readySession() });
    const futureCity = dataset.cities.find((city) => city.id === 'A');
    assert.equal(futureCity.buildings.filter((building) => building === 'unchanged').length, baseFiles.length - 1, 'A touched one file');
    const untouched = resolveFuturesBuilding(dataset, 'A', dataset.paths.indexOf('src/d0/f0.ts'));
    const base = resolveFuturesBuilding(dataset, 'base', dataset.paths.indexOf('src/d0/f0.ts'));
    assert.deepEqual([untouched.state, untouched.color, untouched.height, untouched.after], ['unchanged', FUTURES_COLORS.unchanged, base.height, base.before]);
    const bytes = JSON.stringify(dataset).length;
    // About 2,000 files: the base city and the shared plan dominate; three futures add little.
    assert.ok(bytes < 700_000, `${bytes} bytes for 2,023 files and three futures`);
    assert.ok(dataset.lots.every((lot) => [lot.x, lot.z, lot.w, lot.d].every((value) => Math.round(value * 1e4) / 1e4 === value)), 'lots rounded to four decimals');
});
