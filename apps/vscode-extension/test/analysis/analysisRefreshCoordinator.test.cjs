const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getFileStatSnapshot } = require('../../out/core/analysis/watchers/directorySnapshot.js');

const {
  AnalysisRefreshCoordinator,
} = require('../../out/core/analysis/refresh/analysisRefreshCoordinator.js');

const flush = () => new Promise(resolve => setTimeout(resolve, 10));

test('refresh coordinator runs background modes on every change even while another mode is active', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = { single: [], dependency: [] };
  coordinator.registerHandler('bg', 'single', async batch => { calls.single.push(batch); });
  coordinator.registerHandler('bg', 'dependency-graph', async batch => { calls.dependency.push(batch); });
  coordinator.changeActiveMode('bg', 'single');
  // LivePanel marks its dependency graph as a background mode.
  coordinator.setBackgroundRefresh('bg', 'dependency-graph', true);

  coordinator.publishChanges('bg', { changedFiles: ['a.ts'], addedFiles: [], removedFiles: [] });
  await flush();

  assert.equal(calls.single.length, 1, 'the active mode runs');
  assert.equal(calls.dependency.length, 1, 'the background mode also runs while inactive');
  assert.deepEqual(calls.dependency[0].changedFiles, ['a.ts']);

  // Disabling the background mode stops future off-view runs.
  coordinator.setBackgroundRefresh('bg', 'dependency-graph', false);
  coordinator.publishChanges('bg', { changedFiles: ['b.ts'], addedFiles: [], removedFiles: [] });
  await flush();

  assert.equal(calls.dependency.length, 1, 'no further background runs after disabling');
});

test('refresh coordinator only runs the active analysis mode', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = { single: [], dependency: [] };
  coordinator.registerHandler('session', 'single', async batch => calls.single.push(batch));
  coordinator.registerHandler('session', 'dependency-graph', async batch => calls.dependency.push(batch));

  coordinator.changeActiveMode('session', 'dependency-graph');
  coordinator.publishChanges('session', {
    changedFiles: ['changed.ts'],
    addedFiles: [],
    removedFiles: [],
  });
  await flush();

  assert.equal(calls.single.length, 0);
  assert.equal(calls.dependency.length, 1);
  assert.deepEqual(calls.dependency[0].changedFiles, ['changed.ts']);
});

test('refresh coordinator catches a stale mode up once on entry', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = [];
  coordinator.registerHandler('session', 'single', async batch => calls.push(batch));
  coordinator.changeActiveMode('session', 'dependency-graph');

  coordinator.publishChanges('session', {
    changedFiles: ['first.ts'],
    addedFiles: ['added.ts'],
    removedFiles: [],
  });
  coordinator.publishChanges('session', {
    changedFiles: ['first.ts', 'added.ts'],
    addedFiles: [],
    removedFiles: ['temporary.ts'],
  });
  coordinator.changeActiveMode('session', 'single');
  await flush();

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].changedFiles.sort(), ['first.ts']);
  assert.deepEqual(calls[0].addedFiles, ['added.ts']);
  assert.deepEqual(calls[0].removedFiles, ['temporary.ts']);
  assert.equal(calls[0].sourceRevision, 2);
});

test('a file that came and went is taken out by every mode: another one may have put it in the data they share', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const data = new Set(['a.ts']);
  const refresh = async ({ changedFiles, addedFiles, removedFiles }) => {
    [...changedFiles, ...addedFiles].forEach(file => data.add(file));
    removedFiles.forEach(file => data.delete(file));
  };
  coordinator.registerHandler('session', 'single', refresh);
  coordinator.registerHandler('session', 'historical-compare', refresh);
  const change = async (changes) => {
    coordinator.publishChanges('session', { changedFiles: [], addedFiles: [], removedFiles: [], ...changes });
    await flush();
  };
  for (const [first, last] of [['single', 'historical-compare'], ['historical-compare', 'single']]) {
    coordinator.changeActiveMode('session', first);
    await change({ addedFiles: ['branch.ts'] });
    assert.deepEqual([...data], ['a.ts', 'branch.ts']);
    coordinator.changeActiveMode('session', 'dependency-graph');
    await change({ removedFiles: ['branch.ts'] });
    coordinator.changeActiveMode('session', last);
    await flush();
    assert.deepEqual([...data], ['a.ts'], `${first}, then ${last}`);
  }
});

test('refresh coordinator queues one combined rerun while a job is active', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = [];
  let releaseFirst;
  coordinator.registerHandler('session', 'single', batch => {
    calls.push(batch);
    if (calls.length === 1) {
      return new Promise(resolve => { releaseFirst = resolve; });
    }
    return Promise.resolve();
  });

  coordinator.publishChanges('session', {
    changedFiles: ['first.ts'],
    addedFiles: [],
    removedFiles: [],
  });
  await flush();
  coordinator.publishChanges('session', {
    changedFiles: ['second.ts'],
    addedFiles: [],
    removedFiles: [],
  });
  coordinator.publishChanges('session', {
    changedFiles: ['third.ts'],
    addedFiles: [],
    removedFiles: [],
  });
  releaseFirst();
  await flush();

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].changedFiles.sort(), ['second.ts', 'third.ts']);
});

test('refresh coordinator retains changes while an immutable mode is disabled', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = [];
  coordinator.registerHandler('session', 'historical-compare', async batch => calls.push(batch));
  coordinator.setRefreshEnabled('session', 'historical-compare', false);
  coordinator.changeActiveMode('session', 'historical-compare');
  coordinator.publishChanges('session', {
    changedFiles: ['live.ts'],
    addedFiles: [],
    removedFiles: [],
  });
  await flush();
  assert.equal(calls.length, 0);

  coordinator.setRefreshEnabled('session', 'historical-compare', true);
  await flush();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].changedFiles, ['live.ts']);
});

test('selection keeps every analysis renderer idle', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = [];
  coordinator.registerHandler('session', 'single', async batch => calls.push(batch));
  coordinator.changeActiveMode('session', 'selection');
  coordinator.publishChanges('session', {
    changedFiles: ['pending.ts'],
    addedFiles: [],
    removedFiles: [],
  });
  await flush();

  assert.equal(calls.length, 0);
  assert.equal(coordinator.getViewState('session').status, 'selecting');
  assert.equal(coordinator.getViewState('session').controllerView, 'visualization-menu');
});

test('activating a mode resumes its snapshot without forcing a refresh', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = [];
  coordinator.registerHandler('session', 'single', async batch => calls.push(batch));
  coordinator.changeActiveMode('session', 'selection');
  coordinator.changeActiveMode('session', 'single');
  await flush();

  assert.equal(calls.length, 0);
  const readyState = coordinator.getViewState('session');
  assert.equal(readyState.status, 'ready');
  assert.equal(readyState.hasUsableSnapshot, true);
  assert.equal(readyState.controllerView, 'single.mapping');
});

test('refresh coordinator publishes controller views for mode shells and ready mapping views', () => {
  const coordinator = new AnalysisRefreshCoordinator();

  coordinator.changeActiveMode('session', 'historical-compare');
  let state = coordinator.getViewState('session');
  assert.equal(state.mode, 'historical-compare');
  assert.equal(state.controllerView, 'historical.selection');
  assert.equal(state.hasUsableSnapshot, false);

  coordinator.setSnapshotAvailable('session', 'historical-compare', true);
  coordinator.changeActiveMode('session', 'historical-compare', 'historical.mapping');
  state = coordinator.getViewState('session');
  assert.equal(state.mode, 'historical-compare');
  assert.equal(state.controllerView, 'historical.mapping');
  assert.equal(state.hasUsableSnapshot, true);

  coordinator.changeActiveMode('session', 'project-evolution');
  state = coordinator.getViewState('session');
  assert.equal(state.mode, 'project-evolution');
  assert.equal(state.controllerView, 'project-evolution');
});

test('controller routing keeps the current owner epoch while a real mode change invalidates it', () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const evolution = coordinator.changeActiveMode(
    'session',
    'project-evolution',
    'project-evolution',
  );
  const routed = coordinator.changeActiveMode(
    'session',
    'project-evolution',
    'project-evolution.mapping',
  );

  assert.equal(routed.viewRevision, evolution.viewRevision);
  assert.equal(
    coordinator.updateActiveViewIfCurrent(
      'session',
      'project-evolution',
      evolution.viewRevision,
      'project-evolution.playback',
    )?.controllerView,
    'project-evolution.playback',
  );

  coordinator.changeActiveMode('session', 'single');
  assert.equal(
    coordinator.updateActiveViewIfCurrent(
      'session',
      'project-evolution',
      evolution.viewRevision,
      'project-evolution',
    ),
    null,
  );
  const reentered = coordinator.changeActiveMode('session', 'project-evolution');
  assert.notEqual(reentered.viewRevision, evolution.viewRevision);
});

test('an explicit refresh remains the only path that forces a full refresh', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const calls = [];
  coordinator.registerHandler('session', 'single', async batch => calls.push(batch));
  coordinator.requestRefresh('session', 'single');
  await flush();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].forceRefresh, true);
});

test('export-safe refresh waits for an already running dependency dataset', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  let release;
  let completed = false;
  coordinator.registerHandler('export-session', 'dependency-graph', () => new Promise(resolve => {
    release = resolve;
  }));
  coordinator.changeActiveMode('export-session', 'dependency-graph');
  coordinator.requestRefresh('export-session', 'dependency-graph');
  await flush();

  const waiting = coordinator.forceRefreshModeAndWait(
    'export-session',
    'dependency-graph',
    1000,
  ).then(state => {
    completed = true;
    return state;
  });
  await flush();
  assert.equal(completed, false, 'export must not copy while the dataset is still running');

  release();
  const state = await waiting;
  assert.equal(completed, true);
  assert.equal(state.modeRevision['dependency-graph'] >= 1, true);
  assert.equal(state.appliedRevision['dependency-graph'] >= state.sourceRevision, true);
});

test('export-safe refresh rejects when a mode has no registered producer', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  await assert.rejects(
    coordinator.forceRefreshModeAndWait('missing', 'dependency-graph', 50),
    /No refresh handler/,
  );
});

test('cached snapshots remain usable while an incremental update is running', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  let release;
  coordinator.registerHandler('session', 'single', () => new Promise(resolve => {
    release = resolve;
  }));

  coordinator.publishChanges('session', {
    changedFiles: ['changed.ts'],
    addedFiles: [],
    removedFiles: [],
  });
  await flush();

  const updating = coordinator.getViewState('session');
  assert.equal(updating.status, 'updating');
  assert.equal(updating.hasUsableSnapshot, true);

  release();
  await flush();
  assert.equal(coordinator.getViewState('session').status, 'ready');
});

test('an uncached mode reports loading until its first dataset succeeds', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  let release;
  coordinator.registerHandler('session', 'dependency-graph', () => new Promise(resolve => {
    release = resolve;
  }));
  coordinator.changeActiveMode('session', 'dependency-graph');
  coordinator.requestRefresh('session', 'dependency-graph');
  await flush();

  const loading = coordinator.getViewState('session');
  assert.equal(loading.status, 'loading');
  assert.equal(loading.hasUsableSnapshot, false);

  release();
  await flush();
  const ready = coordinator.getViewState('session');
  assert.equal(ready.status, 'ready');
  assert.equal(ready.hasUsableSnapshot, true);
});

const only = (changes) => ({ changedFiles: [], addedFiles: [], removedFiles: [], ...changes });

test('a change that arrives while a background mode runs is refreshed too', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const seen = [];
  let finish;
  coordinator.registerHandler('bg-late', 'dependency-graph', (batch) => {
    seen.push(batch.changedFiles);
    return new Promise((resolve) => { finish = resolve; });
  });
  coordinator.setBackgroundRefresh('bg-late', 'dependency-graph', true);
  coordinator.publishChanges('bg-late', only({ changedFiles: ['a.ts'] }));
  await flush();
  coordinator.publishChanges('bg-late', only({ changedFiles: ['b.ts'] }));
  finish();
  await flush();
  assert.deepEqual(seen, [['a.ts'], ['b.ts']]);
  finish();
});

test('changes that arrive during a run that fails get their own run; the failed one is not repeated by itself', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const seen = [];
  const outcomes = [];
  coordinator.registerHandler('late', 'single', (batch) => {
    seen.push(batch.changedFiles);
    return new Promise((resolve, reject) => outcomes.push({ resolve, reject }));
  });
  coordinator.publishChanges('late', only({ changedFiles: ['a.ts'] }));
  coordinator.publishChanges('late', only({ changedFiles: ['b.ts'] }));
  outcomes[0].reject(new Error('half saved'));
  await flush();
  assert.deepEqual(seen, [['a.ts'], ['b.ts', 'a.ts'].sort()]);
  outcomes[1].reject(new Error('again'));
  await flush();
  assert.equal(seen.length, 2);
});

test('after a failed run, a file deleted before it and written again during it is still refreshed', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const batches = [];
  let fail;
  coordinator.registerHandler('order', 'single', (batch) => {
    batches.push(batch);
    return batches.length === 1 ? new Promise((_, reject) => { fail = reject; }) : Promise.resolve();
  });
  coordinator.publishChanges('order', only({ removedFiles: ['a.ts'] }));
  coordinator.publishChanges('order', only({ addedFiles: ['a.ts'] }));
  fail(new Error('backend'));
  await flush();
  assert.deepEqual(batches[1].changedFiles, ['a.ts']);
});

test('the view is not told again when the data of another mode is there', () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const told = [];
  coordinator.changeActiveMode('session', 'single');
  coordinator.onStateChanged('session', ({ mode, hasUsableSnapshot }) => told.push([mode, hasUsableSnapshot]));
  coordinator.setSnapshotAvailable('session', 'dependency-graph', true);
  coordinator.changeActiveMode('session', 'dependency-graph');
  assert.deepEqual(told, [['dependency-graph', true]], 'straight to the new one');
  coordinator.setSnapshotAvailable('session', 'dependency-graph', false);
  assert.deepEqual(told.at(-1), ['dependency-graph', false], 'the one on show is told');
});

test('an export of a mode that is not on show ends when its data comes', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  coordinator.registerHandler('session', 'dependency-graph', async () => {});
  coordinator.changeActiveMode('session', 'single');
  const exported = coordinator.forceRefreshModeAndWait('session', 'dependency-graph', 2000);
  await flush();
  coordinator.setSnapshotAvailable('session', 'dependency-graph', true);
  assert.equal((await exported).mode, 'single');
});

test('who asks for the data of a mode waits for the run that is making it', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const finish = [];
  coordinator.registerHandler('wait', 'single', () => new Promise(resolve => finish.push(resolve)));
  coordinator.changeActiveMode('wait', 'single');
  coordinator.publishChanges('wait', { changedFiles: ['a.ts'], addedFiles: [], removedFiles: [] });
  coordinator.changeActiveMode('wait', 'project-evolution');
  coordinator.publishChanges('wait', { changedFiles: ['b.ts'], addedFiles: [], removedFiles: [] });
  let done = false;
  const asked = coordinator.refreshMode('wait', 'single').then(() => { done = true; });
  await flush();
  assert.equal(done, false, 'a.ts is still being measured');
  finish[0]();
  await flush();
  assert.equal(finish.length, 2, 'b.ts gets its run, with another mode on show');
  assert.equal(done, false);
  finish[1]();
  await asked;
  assert.deepEqual(coordinator.getUnappliedFiles('wait', 'single'), []);
});

test('who asks for the data of a mode gets it also while its automatic refresh is off', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  const batches = [];
  coordinator.registerHandler('s1', 'historical-compare', async (batch) => { batches.push(batch.changedFiles); });
  coordinator.changeActiveMode('s1', 'historical-compare');
  // Two commits are on show: a save does not change them.
  coordinator.setRefreshEnabled('s1', 'historical-compare', false);
  coordinator.publishChanges('s1', { changedFiles: ['a.py'], addedFiles: [], removedFiles: [] });
  assert.deepEqual(batches, []);
  // The next comparison has the working copy.
  await coordinator.refreshMode('s1', 'historical-compare');
  assert.deepEqual(batches, [['a.py']]);
  coordinator.setRefreshEnabled('s1', 'historical-compare', true);
  assert.equal(batches.length, 1, 'nothing is left to refresh');
});

test('who waits for the data of a mode with a limit is told when a run hangs, instead of waiting for good', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  coordinator.registerHandler('s1', 'dependency-graph', () => new Promise(() => {}));
  coordinator.setBackgroundRefresh('s1', 'dependency-graph', true);
  coordinator.publishChanges('s1', { changedFiles: ['a.py'], addedFiles: [], removedFiles: [] });
  const alive = setTimeout(() => {}, 5000);
  await assert.rejects(coordinator.refreshMode('s1', 'dependency-graph', 20), /Timed out waiting for the dependency-graph data/);
  clearTimeout(alive);
  coordinator.registerHandler('s2', 'dependency-graph', async () => {});
  coordinator.publishChanges('s2', { changedFiles: ['a.py'], addedFiles: [], removedFiles: [] });
  await coordinator.refreshMode('s2', 'dependency-graph', 20);
});

test('who asks for new data with a limit is told also when the run that it starts hangs', async () => {
  const coordinator = new AnalysisRefreshCoordinator();
  coordinator.registerHandler('s1', 'dependency-graph', () => new Promise(() => {}));
  await assert.rejects(Promise.race([
    coordinator.forceRefreshModeAndWait('s1', 'dependency-graph', 20),
    new Promise((resolve) => { setTimeout(resolve, 2000); }),
  ]), /Timed out waiting for dependency-graph export data/);
});

test('the coordinator says which files a refresh of any mode may have misread since a moment', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-misread-')), 'a.ts');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  fs.writeFileSync(file, 'saved');
  const known = await getFileStatSnapshot(file);
  const coordinator = new AnalysisRefreshCoordinator();
  let finish;
  coordinator.registerHandler('s', 'dependency-graph', () => new Promise((resolve) => { finish = resolve; }));
  coordinator.changeActiveMode('s', 'dependency-graph');
  const misread = async (moment, name = file) => (await coordinator.filesReadSince('s', moment))(name, known);
  const saved = () => coordinator.publishChanges('s', { changedFiles: [file], addedFiles: [], removedFiles: [] });
  assert.equal(await misread(0), false);

  saved();
  const during = coordinator.now();
  assert.deepEqual([await misread(during), await misread(during, 'b.ts')], [true, false], 'while it runs nobody knows');
  finish();
  await flush();
  assert.equal(await misread(during), false, 'nobody touched it');

  saved();
  await flush();
  fs.writeFileSync(file, 'something else');
  finish();
  await flush();
  assert.equal(await misread(during), true);
  assert.equal(await misread(coordinator.now()), false, 'a listing after that one has told of it');

  void coordinator.forceRefreshMode('s', 'dependency-graph');
  assert.equal(await misread(during, 'b.ts'), true, 'one that is forced reads every file');
  finish();
});
