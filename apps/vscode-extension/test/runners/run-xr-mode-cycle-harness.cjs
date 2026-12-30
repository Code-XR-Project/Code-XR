const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startStaticServer } = require('../helpers/staticHttpServer.cjs');
const { buildAssembledRuntimes } = require('../manual/buildAssembledRuntimes.cjs');
const { launchHarnessChromium } = require('../helpers/harnessBrowser.cjs');
const { waitForFlightEnd, assertFramed, assertHandBack } = require('../helpers/cameraFlightHarness.cjs');
const { emulateHeadset, exitHeadset, headsetStats } = require('../helpers/headsetEmulation.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const harnessPath = path.join(projectRoot, 'test', 'manual', 'xr-mode-cycle-harness.html');
// Served over HTTP (projectRoot at '/'): from file:// Chromium blocks fetch(),
// so the modes' datasets never loaded and a load failure went unnoticed.
let staticServer = null;
async function harnessUrl() {
  staticServer ||= await startStaticServer(projectRoot);
  return staticServer.url(path.relative(projectRoot, harnessPath));
}
async function closeStaticServer() {
  if (staticServer) { await staticServer.close(); staticServer = null; }
}
buildAssembledRuntimes();
const html = fs.readFileSync(harnessPath, 'utf8');

// Static contract: the harness bundles the whole controller stack.
assert.match(html, /codexr-tooling-config-xr-mapping-ui/);
assert.match(html, /assembled\/xrChartMappingUiRuntime\.js/);
assert.match(html, /assembled\/analysisModeRuntime\.js/);
assert.match(html, /assembled\/historicalComparisonRuntime\.js/);
assert.match(html, /assembled\/dependencyGraphRuntime\.js/);

async function runPlaywrightIfAvailable() {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    console.log('[xr-mode-harness] Playwright is not installed; static harness validation passed.');
    return;
  }

  // Close the browser even when an assertion fails: leaked pages keep the
  // process alive forever, turning a red run into a silent hang.
  const browser = await launchHarnessChromium(chromium);
  try {
    await runScenario(browser);
    await runComparisonScenarios(browser);
    await runDependencyScenarios(browser);
    await runHeadsetScenarios(browser);
  } finally {
    await browser.close();
    await closeStaticServer();
  }
  console.log('[xr-mode-harness] controller mode-cycle validation passed.');
}

// The controller is the single access point to every analysis surface: this
// scenario walks the real user path — open the analysis selector from the
// panel's header button, enter each analysis mode, and come back — asserting
// the controller view/mode state at every step.
async function runScenario(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(await harnessUrl(), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#scene', { timeout: 10000 });
  await page.evaluate(() => new Promise((resolve) => {
    const scene = document.getElementById('scene');
    if (scene.hasLoaded) { resolve(); return; }
    scene.addEventListener('loaded', () => resolve(), { once: true });
  }));

  function controllerState() {
    return {
      panelView: window.CodeXRMappingUiRuntime.getActivePanelView(),
      mode: window.CodeXRAnalysisModeRuntime.getState().mode,
      optionCount: document.querySelectorAll('[data-codexr-mode-option]').length,
    };
  }

  async function waitForState(expected, label) {
    const deadline = Date.now() + 8000;
    let state = null;
    while (Date.now() < deadline) {
      state = await page.evaluate(controllerState);
      if ((!expected.panelView || state.panelView === expected.panelView)
        && (!expected.mode || state.mode === expected.mode)) {
        return state;
      }
      await page.waitForTimeout(150);
    }
    assert.fail(`${label}: controller stayed in ${JSON.stringify(state)}, expected ${JSON.stringify(expected)}`);
  }

  async function clickEntity(selector, label) {
    const clicked = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) { return false; }
      el.dispatchEvent(new Event('click', { bubbles: false }));
      return true;
    }, selector);
    assert.equal(clicked, true, `${label}: entity ${selector} not found`);
  }

  // 1. The analysis-selector header button must exist — a capped registration
  //    retry used to silently drop it, leaving no way to switch analyses.
  await page.waitForFunction(
    () => !!document.querySelector('#codexrMappingUiView-visualization-mode'),
    { timeout: 8000 },
  );
  await waitForState({ panelView: 'mapping' }, 'initial state');

  // 2. Header button opens the analysis selector with its mode options.
  await clickEntity('#codexrMappingUiView-visualization-mode', 'open selector');
  const selection = await waitForState({ panelView: 'visualization-mode', mode: 'selection' }, 'open selector');
  // Normal analysis + historical comparison + dependency graph + project
  // evolution.
  assert.ok(selection.optionCount >= 4, `expected >=4 analysis options, saw ${selection.optionCount}`);

  // 3. Enter each analysis from the selector, returning via the same button.
  //    Project evolution is entered with NO movie generated — the cold path
  //    that used to throw inside activate() and bounce back to the selector.
  const journeys = [
    ['dependency-graph', { panelView: 'dependency-graph', mode: 'dependency-graph' }],
    ['historical-compare', { panelView: 'historical-selection', mode: 'historical-compare' }],
    ['project-evolution', { panelView: 'project-evolution', mode: 'project-evolution' }],
    ['single', { panelView: 'mapping', mode: 'single' }],
  ];
  for (const [optionId, expected] of journeys) {
    if ((await page.evaluate(controllerState)).panelView !== 'visualization-mode') {
      await clickEntity('#codexrMappingUiView-visualization-mode', `reopen selector before ${optionId}`);
      await waitForState({ panelView: 'visualization-mode', mode: 'selection' }, `reopen selector before ${optionId}`);
    }
    await clickEntity(`[data-codexr-mode-option="${optionId}"]`, `select ${optionId}`);
    await waitForState(expected, `enter ${optionId}`);
  }

  // 4. Back in normal analysis, the Field Mapping view is interactive again:
  //    switching the chart type through the controller works.
  const chartSwitch = await page.evaluate(() => {
    const runtime = window.CodeXRMappingUiRuntime;
    const before = runtime.getState().chartId;
    runtime.openMappingTab('chart');
    const buttons = [...document.querySelectorAll('.codexr-mapping-ui-chart-option')];
    const other = buttons.find((el) => el.getAttribute('data-codexr-chart-id') !== before);
    if (!other) { return { before, after: before, clicked: false }; }
    other.dispatchEvent(new Event('click', { bubbles: false }));
    return { before, after: runtime.getState().chartId, clicked: true };
  });
  if (chartSwitch.clicked) {
    assert.notEqual(chartSwitch.after, chartSwitch.before, 'chart selector click must switch the active chart');
  }
}

// HIST-3 / HIST-12 / LIFECYCLE-8: a historical comparison in the wrapped
// layout the real template generates. Each side must keep reading ITS revision
// across every chart switch (Bars <-> Boats, Boats <-> flat), the clones must
// never be adopted by the Normal analysis, and leaving and re-entering the
// mode must bring the comparison back visible and settled.
// Markers the comparison sets on its own clones (never copied).
const DERIVED_CLONE_MARKERS = ['data-codexr-active-chart-id', 'data-codexr-chart-containment',
  'data-codexr-comparison-target-type'];
const COMPARISON_CHART_COMPONENTS = ['babia-bars', 'babia-barsmap', 'babia-cyls', 'babia-cylsmap',
  'babia-pie', 'babia-doughnut', 'babia-bubbles', 'babia-boats'];

function comparisonState(componentNames) {
  const isShown = (element) => {
    for (let node = element; node && node.object3D; node = node.parentNode) {
      if (!node.object3D.visible) { return false; }
    }
    return !!element;
  };
  const side = (id) => {
    const element = document.getElementById(id);
    if (!element) { return null; }
    const component = componentNames.filter((name) => element.hasAttribute(name));
    const data = component.length === 1 ? (element.getAttribute(component[0]) || {}) : {};
    let namespaces = [];
    if (data.data) {
      try {
        const collect = (nodes) => nodes.flatMap((node) => [String(node.uid || '').split(':')[0], ...collect(node.children || [])]);
        namespaces = [...new Set(collect(JSON.parse(data.data)))];
      } catch { namespaces = ['<unparseable>']; }
    }
    return {
      component,
      from: data.from || '',
      namespaces,
      parent: element.parentNode?.id || '',
      markers: element.getAttributeNames().filter((name) => name.startsWith('data-codexr-')).sort(),
      shown: isShown(element),
    };
  };
  const mode = window.CodeXRAnalysisModeRuntime.getState();
  return {
    mode: mode.mode,
    transitioning: !!mode.transitioning,
    status: window.CodeXRHistoricalComparisonRuntime.getState().status || '',
    chartId: window.CodeXRMappingUiRuntime.getState().chartId,
    left: side('codexrComparisonChartLeft'),
    right: side('codexrComparisonChartRight'),
    normalShown: isShown(document.getElementById('normalChart')),
    // Comparison nodes the Normal analysis would treat as its own: a normal
    // root marker on them or an ancestor (LIFECYCLE-8).
    adoptedByNormal: [...document.querySelectorAll('[id^="codexrComparison"]')]
      .filter((node) => node.closest('[data-codexr-normal-root="true"], [data-codexr-analysis-mode="single"]'))
      .map((node) => node.id),
  };
}

// True when each side reads its own revision under `component`.
function sidesReadOwnRevision(state, component) {
  const flatSource = { left: /^(codexrChartDataSlice__)?codexrComparisonDataLeft$/, right: /^(codexrChartDataSlice__)?codexrComparisonDataRight$/ };
  return ['left', 'right'].every((key) => {
    const side = state[key];
    if (!side || side.component.length !== 1 || side.component[0] !== component) { return false; }
    if (component === 'babia-boats') {
      return side.from === '' && side.namespaces.length === 1 && side.namespaces[0] === `codexr-${key}`;
    }
    return flatSource[key].test(side.from) && side.namespaces.length === 0;
  });
}

async function runComparisonScenarios(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(await harnessUrl(), { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded
    && window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'single'
    && window.CodeXRMappingUiRuntime?.isPanelReady?.(), null, { timeout: 30000 });

  const read = () => page.evaluate(comparisonState, COMPARISON_CHART_COMPONENTS);
  async function waitFor(predicateSource, argument, label) {
    try {
      await page.waitForFunction(
        ([source, componentNames, arg]) => {
          const predicate = new Function('state', 'arg', source);
          return predicate(window.__codexrComparisonState(componentNames), arg);
        },
        [predicateSource, COMPARISON_CHART_COMPONENTS, argument],
        { timeout: 20000, polling: 200 },
      );
    } catch {
      assert.fail(`${label}: comparison stayed at ${JSON.stringify(await read())}`);
    }
    return read();
  }
  await page.evaluate(`window.__codexrComparisonState = ${comparisonState.toString()};`);
  await page.evaluate(`window.__sidesReadOwnRevision = ${sidesReadOwnRevision.toString()};`);
  const settledOn = 'return state.mode === "historical-compare" && !state.transitioning'
    + ' && state.left && state.right && state.left.shown && state.right.shown'
    + ' && window.__sidesReadOwnRevision(state, arg);';

  // The chart itself carries the normal-root markers, the way the unwrapped
  // layout made the Normal analysis adopt copies of them (LIFECYCLE-8).
  await page.evaluate(() => {
    const chart = document.getElementById('normalChart');
    chart.setAttribute('data-codexr-normal-root', 'true');
    chart.setAttribute('data-codexr-analysis-mode', 'single');
    chart.setAttribute('data-codexr-harness-sentinel', 'scene-chart-only');
  });

  // 1. Enter: Compare from the harness client, like the panel's button.
  await page.evaluate(() => window.CodeXRHistoricalComparisonRuntime.__testing.selectHistoricalMode());
  await page.evaluate(() => window.CodeXRHarness.client.sendMessage('historical-comparison-start', {
    leftSourceId: 'working-copy', rightSourceId: 'commit-1',
  }));
  const entered = await waitFor(settledOn, 'babia-bars', 'enter the comparison on bars');
  for (const key of ['left', 'right']) {
    // Whitelist clone (HIST-12 / LIFECYCLE-8): the scene chart's ownership
    // markers (stamped on it below, as an unwrapped scene would carry them)
    // never travel; only the markers derived for the clone itself remain.
    const copied = entered[key].markers.filter((name) => !DERIVED_CLONE_MARKERS.includes(name));
    assert.deepEqual(copied, [], `${key} clone carries no copied data-codexr-* marker`);
    assert.equal(entered[key].parent, 'codexrHistoricalComparisonRoot');
  }
  assert.equal(entered.normalShown, false, 'the normal chart is parked under the comparison');

  // 2. Switch chart types through the controller: Bars -> Boats -> Bars ->
  //    Boats -> Cyls -> Pie. Each step must keep every side on its revision.
  const journey = [['boats', 'babia-boats'], ['bars', 'babia-bars'], ['boats', 'babia-boats'],
    ['cyls', 'babia-cyls'], ['pie', 'babia-pie']];
  for (const [chartId, component] of journey) {
    const switched = await page.evaluate((id) => window.CodeXRMappingUiRuntime.selectChart(id), chartId);
    assert.equal(switched, true, `switch to ${chartId} accepted`);
    await waitFor(settledOn, component, `switch to ${chartId}`);
  }

  // 3. Leave for the Normal analysis: the clones stay in the comparison root
  //    (hidden with it), are not adopted as normal roots, and the normal
  //    chart comes back.
  await page.evaluate(() => window.CodeXRHarness.client.sendMessage('analysis-mode-activate', { mode: 'single' }));
  const left = await waitFor('return state.mode === "single" && !state.transitioning && state.normalShown'
    + ' && !(state.left && state.left.shown) && !(state.right && state.right.shown);', null, 'leave to single');
  assert.deepEqual(left.adoptedByNormal, [], 'no comparison node is adopted by the Normal analysis');
  assert.equal(left.left.parent, 'codexrHistoricalComparisonRoot');

  // 4. Re-enter: the preserved comparison comes back visible and settled,
  //    wearing the chart the controller shows, each side still on its own
  //    revision. (The controller's chart type is shared across modes, so the
  //    comparison follows it back; what must never change is the data.)
  await page.evaluate(() => window.CodeXRHistoricalComparisonRuntime.__testing.selectHistoricalMode());
  const reentered = await waitFor('const components = { bars: "babia-bars", barsmap: "babia-barsmap", cyls: "babia-cyls",'
    + ' cylsmap: "babia-cylsmap", pie: "babia-pie", donut: "babia-doughnut", bubbles: "babia-bubbles", boats: "babia-boats" };'
    + ` ${settledOn.replace('return ', 'return state.status === "" && ').replace('(state, arg)', '(state, components[state.chartId])')}`,
  null, 're-enter the comparison');
  assert.equal(reentered.normalShown, false);
  assert.deepEqual(reentered.adoptedByNormal, []);

  // 5. And it still switches correctly after the round trip.
  await page.evaluate(() => window.CodeXRMappingUiRuntime.selectChart('boats'));
  await waitFor(settledOn, 'babia-boats', 'switch to boats after re-entry');
  await page.evaluate(() => window.CodeXRMappingUiRuntime.selectChart('bars'));
  await waitFor(settledOn, 'babia-bars', 'switch back to bars after re-entry');

  assert.deepEqual(errors, []);
  await page.close();
  console.log('[xr-mode-harness] historical comparison scenarios passed (enter, Bars/Boats/flat switches, leave, re-enter).');
}

// DEPGRAPH-12: the dependency graph against room states the S13 fixes were
// for. Each scenario opens a fresh page whose room entity starts from
// window.__DEP_STATE, like a participant joining at that moment.
const DEPENDENCY_SCOPE = './xr-mode-dependency-scope.json';
const BIG_DATASET = './__generated/big-dependency-data.json';
const SMELLS_DATASET = './xr-mode-dependency-smells.json';

function bigDependencyDataset(nodeCount = 900, edgeCount = 2400) {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: `file:m${index}.ts`, kind: 'file', label: `m${index}.ts`, relativePath: `m${index}.ts`,
    language: 'TypeScript', external: false,
    metrics: { totalLines: 10 + index, degree: 0, fanIn: 0, fanOut: 0, relationCount: 0, cycleSize: 0 },
  }));
  const edges = Array.from({ length: edgeCount }, (_, index) => {
    const source = index % nodeCount;
    const target = (index * 7 + 1) % nodeCount;
    return { id: `edge:${index}`, source: nodes[source].id, target: nodes[target === source ? (target + 1) % nodeCount : target].id,
      kind: 'import', confidence: 'exact', count: 1 };
  });
  return { schemaVersion: 2, revision: 1, sourceRevision: 1, targetType: 'directory', targetRelativePath: '', nodes, edges };
}

async function openDependencyPage(browser, depState) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/big-dependency-data\.json/, (route) => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(bigDependencyDataset()),
  }));
  await page.addInitScript((state) => {
    window.__DEP_STATE = state;
    const NativeWorker = window.Worker;
    window.__workers = { created: 0, terminated: 0 };
    window.Worker = function HarnessWorker(url, options) {
      const worker = new NativeWorker(url, options);
      window.__workers.created += 1;
      const terminate = worker.terminate.bind(worker);
      worker.terminate = () => { window.__workers.terminated += 1; terminate(); };
      return worker;
    };
  }, depState || {});
  await page.goto(await harnessUrl(), { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('scene')?.hasLoaded
    && window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'single'
    && window.CodeXRDependencyGraphRuntime?.getState?.().snapshot, null, { timeout: 30000 });
  return { page, errors };
}

async function enterDependencies(page, timeout = 30000) {
  await page.evaluate(() => window.CodeXRDependencyGraphRuntime.__testing.selectDependencyMode());
  try {
    await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'dependency-graph'
      && !window.CodeXRAnalysisModeRuntime.getState().transitioning, null, { timeout });
  } catch {
    const seen = await page.evaluate(() => ({
      mode: window.CodeXRAnalysisModeRuntime.getState(),
      status: window.CodeXRDependencyGraphRuntime.getState().status || null,
      texts: [...document.querySelectorAll('a-text')].map((t) => t.getAttribute('value')).filter((v) => /depend|could not|load|respond|fail/i.test(v || '')).slice(0, 6),
    }));
    assert.fail(`entering the dependency graph stalled: ${JSON.stringify(seen)}`);
  }
}

async function leaveDependencies(page) {
  await page.evaluate(() => window.CodeXRHarness.client.sendMessage('analysis-mode-activate', { mode: 'single' }));
  await page.waitForFunction(() => window.CodeXRAnalysisModeRuntime.getState().mode === 'single'
    && !window.CodeXRAnalysisModeRuntime.getState().transitioning, null, { timeout: 30000 });
}

function graphState() {
  const runtime = window.CodeXRDependencyGraphRuntime.getState();
  const component = document.getElementById('codexrDependencyGraph')?.components?.['codexr-dependency-graph'];
  const positions = Object.values(component?.nodes || {}).map((record) => record.el.object3D.position);
  return {
    targetType: runtime.dataset?.targetType || null,
    scope: runtime.snapshot?.scope || null,
    nodes: positions.length,
    outsideTable: positions.filter((p) => Math.abs(p.x) > 2.35 || Math.abs(p.z) > 1.175).length,
    budgetNotice: runtime.renderBudgetNotice || '',
  };
}

async function waitForGraph(page, predicate, label, argument) {
  try {
    await page.waitForFunction(predicate, argument, { timeout: 20000, polling: 200 });
  } catch {
    assert.fail(`${label}: graph stayed at ${JSON.stringify(await page.evaluate(graphState))}`);
  }
  return page.evaluate(graphState);
}

const hasNodes = () => {
  const component = document.getElementById('codexrDependencyGraph')?.components?.['codexr-dependency-graph'];
  return Object.keys(component?.nodes || {}).length > 0;
};

async function runDependencyScenarios(browser) {
  // 1. Drill into a file and back in one session, then reload with the room
  //    entity that left behind: the late joiner sees the same view (DEPGRAPH-4).
  let { page, errors } = await openDependencyPage(browser, {});
  await enterDependencies(page);
  await waitForGraph(page, hasNodes, 'project graph');
  await page.evaluate(() => window.CodeXRDependencyGraphRuntime.openFile('src/analysis.ts'));
  const inFile = await waitForGraph(page, () => window.CodeXRDependencyGraphRuntime.getState().dataset?.targetType === 'file'
    && document.getElementById('codexrDependencyGraph')?.components?.['codexr-dependency-graph']
    && Object.keys(document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph'].nodes || {}).length > 0, 'drill into a file');
  assert.equal(inFile.scope.kind, 'file');
  const requests = await page.evaluate(() => window.CodeXRHarness.sent.map(([type]) => type));
  assert.ok(requests.includes('dependency-file-scope-request'), 'opening a file asks the server (DEPGRAPH-8)');
  const roomEntity = await page.evaluate(() => JSON.parse(JSON.stringify(window.CodeXRHarness.dependencyState)));
  assert.equal(roomEntity.fileDatasetUrl, DEPENDENCY_SCOPE);
  assert.deepEqual(errors, []);
  await page.close();

  ({ page, errors } = await openDependencyPage(browser, roomEntity));
  await enterDependencies(page);
  const lateJoiner = await waitForGraph(page, () => window.CodeXRDependencyGraphRuntime.getState().dataset?.targetType === 'file'
    && Object.keys(document.getElementById('codexrDependencyGraph')?.components?.['codexr-dependency-graph']?.nodes || {}).length > 0,
  'late joiner in file scope');
  assert.equal(lateJoiner.scope.relativePath, 'src/analysis.ts');
  assert.deepEqual(errors, []);
  await page.close();

  // 2. A project past the render budget keeps the best-connected nodes, says
  //    so, and stays on the table (DEPGRAPH-5).
  ({ page, errors } = await openDependencyPage(browser, { datasetUrl: BIG_DATASET, projectDatasetUrl: BIG_DATASET }));
  await enterDependencies(page);
  const budgeted = await waitForGraph(page, () => window.CodeXRDependencyGraphRuntime.getState().renderBudgetNotice
    && Object.keys(document.getElementById('codexrDependencyGraph')?.components?.['codexr-dependency-graph']?.nodes || {}).length > 0,
  'budgeted graph');
  assert.ok(budgeted.nodes <= 601, `at most 600 nodes plus "N more", saw ${budgeted.nodes}`);
  assert.match(budgeted.budgetNotice, /Showing 600 of 900 nodes/);
  assert.equal(budgeted.outsideTable, 0, 'every node stays on the table');
  assert.deepEqual(errors, []);

  // MOD-6/PRF-5: once every node has reached its highlight, the per-tick ease
  // writes no material at all (it rewrote three properties per node per frame).
  const highlightWrites = await page.evaluate(async () => {
    const component = document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph'];
    const frames = (count) => new Promise((resolve) => {
      let left = count;
      const step = () => { left -= 1; if (left <= 0) { resolve(); } else { window.requestAnimationFrame(step); } };
      window.requestAnimationFrame(step);
    });
    const records = Object.values(component.nodes);
    let writes = 0;
    const originals = records.map((record) => {
      const original = record.el.setAttribute;
      record.el.setAttribute = function (name) { if (name === 'material') { writes += 1; } return original.apply(this, arguments); };
      return original;
    });
    const settle = async () => {
      for (let wait = 0; wait < 400 && component.transition; wait += 1) { await frames(1); }
      // The ease converges in well under 60 calls; run them here, not on the clock.
      for (let i = 0; i < 80; i += 1) { component.updateHighlightTransition(); }
      await frames(2);
    };
    const measure = async () => {
      writes = 0;
      const started = performance.now();
      for (let i = 0; i < 60; i += 1) { component.updateHighlightTransition(); }
      const msPerCall = (performance.now() - started) / 60;
      await frames(6);
      return { writes, msPerCall: Math.round(msPerCall * 1000) / 1000 };
    };
    try {
      await settle();
      const idle = await measure();
      const id = records[0].data.id;
      component.togglePinnedSelection({ type: 'node', id });
      await settle();
      const dimmed = records.filter((record) => Number(record.el.getAttribute('material').opacity) === 0.18).length;
      const lit = Number(component.nodes[id].el.getAttribute('material').opacity);
      const selected = await measure();
      component.togglePinnedSelection({ type: 'node', id });
      await settle();
      const restored = records.filter((record) => Number(record.el.getAttribute('material').opacity) !== 1).length;
      return { nodes: records.length, idle, selected, dimmed, lit, restored };
    } finally {
      records.forEach((record, index) => { record.el.setAttribute = originals[index]; });
    }
  });
  console.log(`[xr-mode-harness] highlight ease at ${highlightWrites.nodes} nodes: ${JSON.stringify(highlightWrites)}`);
  assert.equal(highlightWrites.idle.writes, 0, `a settled graph writes no node material: ${JSON.stringify(highlightWrites)}`);
  assert.equal(highlightWrites.selected.writes, 0, `a settled selection writes no node material: ${JSON.stringify(highlightWrites)}`);
  assert.ok(highlightWrites.dimmed > 0, 'a pinned node still dims the unrelated ones to 0.18');
  assert.equal(highlightWrites.lit, 1, 'and keeps itself at full opacity');
  assert.equal(highlightWrites.restored, 0, 'unpinning brings every node back to full opacity');

  // 3. Entering and leaving three times does not leak layout workers (DEPGRAPH-6).
  for (let cycle = 0; cycle < 3; cycle += 1) {
    await leaveDependencies(page);
    await enterDependencies(page);
    await waitForGraph(page, hasNodes, `cycle ${cycle}`);
  }
  const workers = await page.evaluate(() => window.__workers);
  assert.ok(workers.created - workers.terminated <= 1, `live workers after 3 cycles: ${JSON.stringify(workers)}`);
  await page.close();

  // 4. Entering while a refresh is still running attaches to it and draws the
  //    graph when it lands, instead of an error (DEPGRAPH-7).
  ({ page, errors } = await openDependencyPage(browser, { status: 'analyzing', message: 'Updating changed dependency sources...' }));
  await enterDependencies(page);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.CodeXRAnalysisModeRuntime.getState().mode), 'dependency-graph');
  await page.evaluate(() => {
    Object.assign(window.CodeXRHarness.dependencyState, { status: 'ready', message: 'Harness dependency graph ready.', revision: 2 });
    window.CodeXRHarness.apply('dependency-graph', Object.assign({}, window.CodeXRHarness.dependencyState));
  });
  await waitForGraph(page, hasNodes, 'graph after the running refresh finished');
  assert.deepEqual(errors, []);
  await page.close();
  // 5. Architecture smells overlay (#624): the toggle draws cycle edges with
  //    moving pulses, hub/cycle rings and amber SDP edges from the report the
  //    host shipped in the dataset; the list hovers and focuses.
  ({ page, errors } = await openDependencyPage(browser, { datasetUrl: SMELLS_DATASET, projectDatasetUrl: SMELLS_DATASET }));
  await enterDependencies(page);
  await waitForGraph(page, hasNodes, 'smells graph');
  await page.evaluate(() => document.querySelector('[data-codexr-smells-toggle]').dispatchEvent(new Event('click')));
  const debug = () => document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph'].getDebugSnapshot().smells;
  await page.waitForFunction((fn) => {
    const smells = new Function(`return (${fn})()`)();
    return smells.enabled && smells.cycleEdges > 0 && smells.rings > 0;
  }, debug.toString(), { timeout: 10000 });
  const first = await page.evaluate(debug);
  assert.ok(first.sdpEdges >= 1, `an amber SDP edge between two folders: ${JSON.stringify(first)}`);
  // #789: the board stands clear of the table; its lower half used to go
  // through the table top and hide the footer that explains a smell.
  const clearance = await page.evaluate(() => {
    const THREE = window.AFRAME.THREE;
    const bounds = (element) => {
      const box = new THREE.Box3();
      element.object3D.updateMatrixWorld(true);
      element.object3D.traverse((node) => {
        if (!node.isMesh || !node.geometry) { return; }
        for (let up = node; up; up = up.parent) { if (!up.visible) { return; } }
        node.geometry.computeBoundingBox();
        box.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
      });
      return box;
    };
    const board = bounds(document.querySelector('[data-codexr-smells-board]'));
    const table = bounds(document.getElementById('codexrAnalysisTable'));
    return { intersects: board.intersectsBox(table), board: board.max.x, table: table.min.x };
  });
  assert.equal(clearance.intersects, false, `the smells board does not go through the table: ${JSON.stringify(clearance)}`);
  // The overlay rebuilds on every render-budget refresh (every few seconds).
  // It must keep its materials: a disposed ShaderMaterial drops its shader
  // cache entry, so each rebuild linked the pulse program again on screen (#660).
  const reused = await page.evaluate(() => {
    const component = document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph'];
    const before = [component.smellOverlay.cycle, component.smellOverlay.glow, component.smellOverlay.rings];
    component.refreshVisualBudget();
    const after = [component.smellOverlay.cycle, component.smellOverlay.glow, component.smellOverlay.rings];
    return { rebuilt: after.every((mesh, i) => mesh !== before[i]), sameMaterials: after.every((mesh, i) => mesh.material === before[i].material) };
  });
  assert.deepEqual(reused, { rebuilt: true, sameMaterials: true }, 'a budget refresh rebuilds the overlay meshes but keeps their materials');
  // And no shader program is linked again by a refresh (#668): edge batches,
  // focus edges, flow points, axes and the smells board are recreated, but
  // their old materials are disposed a second later, after the new ones have
  // taken over the programs. (Program ids only grow.)
  const lastProgram = () => page.evaluate(() => Math.max(...document.getElementById('scene').renderer.info.programs.map((p) => p.id)));
  await page.waitForTimeout(1500);
  const programBefore = await lastProgram();
  for (let refresh = 0; refresh < 2; refresh += 1) {
    await page.evaluate(() => document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph'].refreshVisualBudget());
    await page.waitForTimeout(1500);
  }
  assert.equal(await lastProgram(), programBefore, 'two budget refreshes link no shader program');
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-codexr-smells-board] [data-smell-id]')]
    .map((row) => row.getAttribute('data-smell-id')));
  assert.deepEqual(rows, ['cycle:1', 'cycle:2', 'hub:file:util/log.ts', 'sdp:file:core/model.ts|file:util/format.ts'],
    'the board lists the host ranking unchanged');
  await page.waitForTimeout(400);
  assert.notEqual((await page.evaluate(debug)).pulseClock, first.pulseClock, 'cycle pulses travel');
  const footer = await page.evaluate(() => {
    document.querySelector('[data-smell-id="hub:file:util/log.ts"]').dispatchEvent(new Event('mouseenter'));
    return [...document.querySelectorAll('[data-codexr-smells-board] a-text')].map((t) => t.getAttribute('value')).pop();
  });
  assert.match(footer, /modules depend on log\.ts/, 'hovering a row explains the smell');
  // log.ts is folded into the util/ box at the root: focusing opens the folder and pins it.
  const flightsBefore = await page.evaluate(() => window.CodeXRCommonRuntime.getCameraFlightState().flights);
  await page.evaluate(() => document.querySelector('[data-smell-id="hub:file:util/log.ts"]').dispatchEvent(new Event('click')));
  await waitForGraph(page, () => {
    const component = document.getElementById('codexrDependencyGraph')?.components?.['codexr-dependency-graph'];
    return window.CodeXRDependencyGraphRuntime.getState().snapshot?.scope?.relativePath === 'util'
      && (component?.pinnedSelections || []).some((pin) => pin.id === 'file:util/log.ts');
  }, 'focus opens util and pins log.ts');
  const focused = await page.evaluate(debug);
  assert.equal(focused.focusId, 'hub:file:util/log.ts');
  assert.equal(focused.cycleEdges, 0, 'a focus shows only its own smell');
  // #635: and the desktop camera flies there, framing the smell's modules.
  const smellFlight = await waitForFlightEnd(page, flightsBefore, 15000);
  assertFramed(smellFlight, 'smells list row');
  assert.match(smellFlight.label, /log\.ts/);
  const logCentre = await page.evaluate(() => {
    const el = document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph'].nodes['file:util/log.ts'].el;
    const box = new window.AFRAME.THREE.Box3().setFromObject(el.object3D);
    const c = box.getCenter(new window.AFRAME.THREE.Vector3());
    return { x: c.x, y: c.y, z: c.z };
  });
  assert.ok(Math.hypot(smellFlight.target.x - logCentre.x, smellFlight.target.y - logCentre.y, smellFlight.target.z - logCentre.z) < 0.05,
    'a hub smell frames its hub module');
  await assertHandBack(page, () => page.evaluate(() => window.CodeXRSceneReveal.focus('util/format.ts')), 'reveal focus');
  // Night 11-dic: a flight of the graph must not outlive the graph. Leaving
  // the mode mid-flight ends it where the camera is, instead of landing on a
  // node the next analysis does not draw.
  const before = await page.evaluate(() => window.CodeXRCommonRuntime.getCameraFlightState().flights);
  await page.evaluate(() => {
    const el = document.getElementById('codexrDependencyGraph').components['codexr-dependency-graph'].nodes['file:util/log.ts'].el;
    window.CodeXRCommonRuntime.flyCameraToObjects([el], { label: 'harness: slow graph flight', ms: 8000, reduced: false });
  });
  await page.waitForFunction((n) => {
    const flight = window.CodeXRCommonRuntime.getCameraFlightState();
    return flight.flights > n && flight.active && flight.t > 0.02;
  }, before, { timeout: 10000 });
  await leaveDependencies(page);
  const ended = await page.evaluate(() => window.CodeXRCommonRuntime.getCameraFlightState());
  assert.equal(ended.active, false, 'leaving the mode ends its camera flight');
  assert.equal(ended.reason, 'cancelled');
  assert.ok(ended.t < 0.9, `the flight did not run to its end (t ${ended.t})`);
  const rigAt = () => page.evaluate(() => { const p = document.getElementById('rig').object3D.position; return [p.x, p.y, p.z]; });
  const stopped = await rigAt();
  await page.waitForTimeout(600);
  assert.deepEqual(await rigAt(), stopped, 'the camera stays where the flight was left');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('[xr-mode-harness] dependency graph scenarios passed (drill-down + late joiner, budget, workers, busy re-entry, smells overlay, flight ends with the mode).');
}

// #707 (VR review, frameloop): a standalone headset fires no window
// animation frames while an immersive session presents; only the session's
// loop runs (test/helpers/headsetEmulation.cjs). Runtimes that waited on the
// window's frames froze there: the dependency graph left every node of a new
// layout at scale 0, and the historical comparison stayed on "Loading
// comparison datasets..." for the whole session.
async function runHeadsetScenarios(browser) {
  // 1. Dependency graph entered inside the headset: the layout transition
  //    completes and every node reaches full size.
  const { page, errors } = await openDependencyPage(browser, {});
  await emulateHeadset(page);
  await enterDependencies(page);
  const transitionDone = () => {
    const el = document.getElementById('codexrDependencyGraph');
    const component = el?.components?.['codexr-dependency-graph'];
    const nodes = Object.values(component?.nodes || {});
    return nodes.length > 0 && !component.transition && !el.hasAttribute('data-codexr-transition-progress')
      && nodes.every((record) => Math.abs(record.el.object3D.scale.x - 1) < 1e-6);
  };
  try {
    await page.waitForFunction(transitionDone, null, { timeout: 20000, polling: 200 });
  } catch {
    const seen = await page.evaluate(() => {
      const el = document.getElementById('codexrDependencyGraph');
      const component = el?.components?.['codexr-dependency-graph'];
      return {
        progress: el?.getAttribute('data-codexr-transition-progress'),
        scales: Object.values(component?.nodes || {}).slice(0, 5).map((record) => record.el.object3D.scale.x),
      };
    });
    assert.fail(`in a headset the dependency layout transition never finished: ${JSON.stringify(seen)}`);
  }
  const stats = await headsetStats(page);
  assert.ok(stats.sessionFrames > 0, `the session loop drove the scene: ${JSON.stringify(stats)}`);
  assert.ok(stats.windowRequests > 0, `window frames were requested and (faithfully) never answered: ${JSON.stringify(stats)}`);
  await exitHeadset(page);
  assert.deepEqual(errors, []);
  await page.close();

  // 2. Historical comparison started inside the headset: both charts build.
  const comparison = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const comparisonErrors = [];
  comparison.on('pageerror', (error) => comparisonErrors.push(error.message));
  await comparison.goto(await harnessUrl(), { waitUntil: 'domcontentloaded' });
  await comparison.waitForFunction(() => document.getElementById('scene')?.hasLoaded
    && window.CodeXRAnalysisModeRuntime?.getState?.().mode === 'single'
    && window.CodeXRMappingUiRuntime?.isPanelReady?.(), null, { timeout: 30000 });
  await comparison.evaluate(`window.__codexrComparisonState = ${comparisonState.toString()};`);
  await comparison.evaluate(`window.__sidesReadOwnRevision = ${sidesReadOwnRevision.toString()};`);
  await emulateHeadset(comparison);
  await comparison.evaluate(() => window.CodeXRHistoricalComparisonRuntime.__testing.selectHistoricalMode());
  await comparison.evaluate(() => window.CodeXRHarness.client.sendMessage('historical-comparison-start', {
    leftSourceId: 'working-copy', rightSourceId: 'commit-1',
  }));
  try {
    await comparison.waitForFunction((componentNames) => {
      const state = window.__codexrComparisonState(componentNames);
      return state.mode === 'historical-compare' && !state.transitioning
        && state.left && state.right && state.left.shown && state.right.shown
        && window.__sidesReadOwnRevision(state, 'babia-bars');
    }, COMPARISON_CHART_COMPONENTS, { timeout: 20000, polling: 200 });
  } catch {
    const seen = await comparison.evaluate((names) => window.__codexrComparisonState(names), COMPARISON_CHART_COMPONENTS);
    assert.fail(`in a headset the comparison never built: ${JSON.stringify(seen)}`);
  }
  assert.ok((await headsetStats(comparison)).sessionFrames > 0);
  await exitHeadset(comparison);
  assert.deepEqual(comparisonErrors, []);
  await comparison.close();
  console.log('[xr-mode-harness] headset scenarios passed (window frames stopped: dependency transition completes, comparison builds).');
}

runPlaywrightIfAvailable().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
