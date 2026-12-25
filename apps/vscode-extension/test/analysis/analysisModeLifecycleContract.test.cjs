// The in-scene mode lifecycle contract (epic #72, story S7): a mode that
// hangs, fails or is overtaken by a newer pick must always leave the switcher
// usable, say why on the selector, and keep the room in step.
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const quietConsole = { error() {}, warn() {}, log() {}, table() {} };
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

function createFakeElement(tagName) {
  const element = {
    tagName,
    attributes: {},
    children: [],
    listeners: {},
    parentNode: null,
    get firstChild() { return this.children[0] || null; },
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name]; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) {
      this.children = this.children.filter(candidate => candidate !== child);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); },
  };
  return element;
}

/** Boots the runtime with a document, a controller panel and a room client. */
function bootRuntime(options = {}) {
  const sent = [];
  const entityRuntimes = [];
  let panelView = null;
  const panelHeights = [];
  const context = {
    setTimeout,
    clearTimeout,
    Date,
    console: options.console || quietConsole,
    document: {
      createElement: createFakeElement,
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    },
    CodeXRMappingUiRuntime: {
      isPanelReady() { return true; },
      registerPanelView(view) { panelView = view; return () => {}; },
      setPanelViewHeight(id, height) { if (id === 'visualization-mode') { panelHeights.push(height); } return true; },
      setPanelViewButtonColor() {},
      setChartEntityIds() {},
    },
    CodeXRCollaborationRuntime: {
      getClient() {
        return {
          sendMessage(type, payload) { sent.push({ type, payload }); },
          registerEntityRuntime(runtime) { entityRuntimes.push(runtime); },
        };
      },
    },
  };
  installCommonRuntime(context);
  vm.runInNewContext(readAssembledRuntime('analysis-mode', 'analysisModeRuntime.js'), context);
  const runtime = context.CodeXRAnalysisModeRuntime;
  return {
    runtime,
    context,
    sent,
    get panelView() { return panelView; },
    panelHeights,
    analysisView: () => entityRuntimes.find(candidate => candidate.entityKind === 'analysis-view'),
    headline() {
      const text = panelView?.content?.children?.find(child => child.attributes['data-codexr-mode-selector-status']);
      return text ? { value: text.attributes.value, tone: text.attributes['data-codexr-mode-selector-status'] } : null;
    },
    optionLabels() {
      return (panelView?.content?.children || [])
        .filter(child => child.attributes['data-codexr-mode-option'])
        .map(child => child.children[0].attributes.value);
    },
  };
}

/** The classic analysis with one chart, a controller with its own state and a room. */
function bootClassicScene() {
  const chart = createFakeElement('a-entity');
  chart.id = 'chart';
  const triple = (value) => ({ x: value, y: value, z: value, set(x, y, z) { Object.assign(this, { x, y, z }); } });
  chart.object3D = { position: triple(0), rotation: triple(0), scale: triple(1), updateMatrixWorld() {} };
  chart.attributes['babia-queryjson'] = { url: 'data.json' };
  const restored = [];
  const controller = { chartId: 'boats', lastKnownGoodMapping: { area: 'totalLines' } };
  const table = { setMode: (mode) => mode, stable: Promise.resolve({ valid: true }), waitForChartsStable: () => table.stable, renormalizeCharts() {} };
  const booted = bootRuntime();
  Object.assign(booted.context, { CodeXRAnalysisTableRuntime: table });
  Object.assign(booted.context.CodeXRMappingUiRuntime, {
    getState: () => ({ ...controller }),
    selectChart(id) { controller.chartId = id; },
    restoreState(snapshot, options) { restored.push([booted.runtime.getState().mode, snapshot.chartId, options?.applyToEntities !== false]); },
  });
  booted.context.document.getElementById = (id) => ({
    chart, 'codexr-tooling-config-xr-mapping-ui': { textContent: JSON.stringify({ chartEntityIds: ['chart'], normalDataEntityIds: ['chart'] }) },
  })[id] || null;
  const saved = (revision) => booted.analysisView().applySharedState({ entityKind: 'analysis-view', mode: 'single', status: 'ready', modeRevision: { single: revision } });
  return { ...booted, chart, controller, table, restored, saved };
}

test('leaving the classic analysis just after a save does not give its fields to the next one', async () => {
  const { runtime, restored, saved } = bootClassicScene();
  runtime.register('historical-compare', { activate: () => true, deactivate() {} });
  saved(1);
  await tick(20);
  await runtime.changeAnalysis('historical-compare');
  await tick(520);
  assert.deepEqual(restored.filter(([, , applied]) => applied), [], 'nothing is applied over the comparison');
});

test('a chart picked while the classic analysis reads a save stays', async () => {
  const { restored, controller, saved } = bootClassicScene();
  saved(1);
  await tick(20);
  controller.chartId = 'bars';
  await tick(520);
  assert.deepEqual(restored, [['single', 'bars', true]]);
});

test('a chart picked on coming back to the classic analysis is not laid down as the one before it', async () => {
  const { runtime, chart, controller, table } = bootClassicScene();
  runtime.register('project-evolution', { activate: () => true, deactivate() {} });
  chart.object3D.scale.set(2, 2, 2);
  await runtime.changeAnalysis('project-evolution');
  let ready;
  table.stable = new Promise((resolve) => { ready = resolve; });
  await runtime.changeAnalysis('single');
  assert.equal(chart.object3D.scale.x, 2, 'it comes back as it was left');
  controller.chartId = 'donut';
  chart.object3D.scale.set(0.6, 0.6, 0.6);
  chart.object3D.rotation.set(1.57, 0, 0);
  ready({ valid: true });
  await tick(20);
  assert.equal(chart.object3D.scale.x, 0.6);
  assert.equal(chart.object3D.rotation.x, 1.57);
});

test('a never-settling activate is abandoned when the user picks another mode', async () => {
  const { runtime } = bootRuntime();
  const roots = new Set();
  let releaseDependency;
  let seenSignal = null;
  runtime.register('dependency-graph', {
    activate(activation) {
      seenSignal = activation.signal;
      roots.add('dependency-graph');
      // A dataset fetch that never answers.
      return new Promise(resolve => { releaseDependency = resolve; });
    },
    deactivate() {
      roots.delete('dependency-graph');
      roots.delete('dependency-graph-late-root');
    },
  });
  runtime.register('single', {
    activate() { roots.add('single'); },
    deactivate() { roots.delete('single'); },
  });

  const dependency = runtime.changeAnalysis('dependency-graph', { reason: 'test' });
  await tick();
  assert.equal(runtime.getState().activation.mode, 'dependency-graph');

  // Picking Normal analysis no longer waits behind the hung activate.
  const normal = runtime.changeAnalysis('single', { reason: 'test' });
  assert.equal(seenSignal.aborted, true, 'the hung activation is told to stop');
  assert.equal(await dependency, false);
  assert.equal(await normal, true);
  assert.equal(runtime.getState().mode, 'single');
  assert.equal(runtime.getState().transitioning, false);
  assert.deepEqual(Array.from(roots), ['single']);

  // When the stale activate finally settles, what it mounted late is removed.
  roots.add('dependency-graph-late-root');
  releaseDependency();
  await tick(5);
  assert.deepEqual(Array.from(roots).filter(root => root.startsWith('dependency')), []);
});

test('an activate that times out lands on the selector with a visible error and a Retry option', async () => {
  const harness = bootRuntime();
  const { runtime, sent } = harness;
  runtime.registerModeOption({ id: 'dependency-graph', label: 'Dependency graph', onSelect() {} });
  let deactivated = 0;
  let signal = null;
  runtime.register('dependency-graph', {
    activateTimeoutMs: 20,
    activate(activation) { signal = activation.signal; return new Promise(() => {}); },
    deactivate() { deactivated += 1; },
  });
  runtime.register('selection', { activate() {} });

  assert.equal(await runtime.changeAnalysis('dependency-graph', { reason: 'local-analysis-mode-option' }), false);

  const state = runtime.getState();
  assert.equal(state.mode, 'selection');
  assert.equal(state.transitioning, false);
  assert.equal(state.lastError.mode, 'dependency-graph');
  assert.equal(state.lastError.code, 'timeout');
  assert.equal(signal.aborted, true, 'the timed-out activation is aborted');
  assert.ok(deactivated >= 1);
  // "Analyses" must not resume the mode that just failed.
  assert.equal(state.requestedMode, 'single');
  // The room is told to leave the failed mode.
  assert.deepEqual(sent.map(message => message.type), ['analysis-mode-selection']);
  // The selector says what happened, and the failed option reads "Retry".
  const headline = harness.headline();
  assert.equal(headline.tone, 'error');
  assert.match(headline.value, /^Could not open Dependency graph: Opening Dependency graph did not finish within 0 s\./);
  assert.ok(harness.optionLabels().includes('Retry: Dependency graph'));
});

test('a failed activation is not retried by the room echo, and success clears the error', async () => {
  const harness = bootRuntime();
  const { runtime } = harness;
  let activations = 0;
  let fail = true;
  runtime.register('historical-compare', {
    activate() {
      activations += 1;
      if (fail) { throw new Error('comparison data could not be loaded (HTTP 500)'); }
    },
  });
  runtime.register('selection', { activate() {} });

  assert.equal(await runtime.changeAnalysis('historical-compare', { reason: 'local-analysis-mode-option' }), false);
  assert.equal(activations, 1);
  assert.match(harness.headline().value, /HTTP 500/);

  // The server's echo of the pick arrives after the failure.
  harness.analysisView().applySharedState({ mode: 'historical-compare', viewRevision: 3 });
  await tick(5);
  assert.equal(activations, 1, 'the echo did not re-run the failing activate');
  assert.equal(runtime.getState().mode, 'selection');

  // A deliberate retry runs, and a success clears the error.
  fail = false;
  assert.equal(await runtime.changeAnalysis('historical-compare', { reason: 'local-analysis-mode-option' }), true);
  assert.equal(activations, 2);
  assert.equal(runtime.getState().lastError, null);
  assert.equal(runtime.getState().requestedMode, 'historical-compare');
});

test('a failure caused by the room echo does not send the room back to the selector', async () => {
  const { runtime, sent, analysisView } = bootRuntime();
  runtime.register('project-evolution', { activate() { throw new Error('tree not available'); } });
  runtime.register('selection', { activate() {} });

  analysisView().applySharedState({ mode: 'project-evolution', viewRevision: 2 });
  await tick(5);
  assert.equal(runtime.getState().mode, 'selection');
  assert.equal(runtime.getState().lastError.mode, 'project-evolution');
  // Another participant chose it and it may work for them: this page only
  // reports its own failure.
  assert.deepEqual(sent, []);
});

test('picking an analysis while the selector is still opening keeps the pick (no late selection)', async () => {
  const { runtime, sent } = bootRuntime();
  let releaseSelection;
  runtime.register('selection', {
    activate() { return new Promise(resolve => { releaseSelection = resolve; }); },
  });
  runtime.register('dependency-graph', { activate() {} });

  const opening = runtime.openSelector();
  await tick();
  // The user picks Dependency graph before the selection transition lands.
  sent.push({ type: 'analysis-mode-activate', payload: { mode: 'dependency-graph' } });
  const pick = runtime.changeAnalysis('dependency-graph', { reason: 'local-analysis-mode-option' });
  releaseSelection();
  assert.equal(await opening, false);
  assert.equal(await pick, true);

  // The last word the server hears is the pick, not a stale "selection".
  assert.equal(sent.at(-1).type, 'analysis-mode-activate');
  assert.ok(!sent.some(message => message.type === 'analysis-mode-selection'));
  assert.equal(runtime.getState().mode, 'dependency-graph');
});

test('a hook that never settles cannot hold the switcher', async () => {
  const { runtime } = bootRuntime();
  runtime.__testing.setHookTimeoutMs(30);
  runtime.register('project-evolution', {
    activate() {},
    // A deactivate that hangs (a stuck animation wait, for one).
    deactivate() { return new Promise(() => {}); },
  });
  runtime.register('single', { activate() {} });
  assert.equal(await runtime.changeAnalysis('project-evolution'), true);
  const started = Date.now();
  assert.equal(await runtime.changeAnalysis('single'), true);
  assert.ok(Date.now() - started < 2000, 'the hung deactivate was abandoned after its timeout');
  assert.equal(runtime.getState().mode, 'single');
});

test('modes can report opening progress on the selector', () => {
  const harness = bootRuntime();
  harness.runtime.setSelectorStatus('Opening dependencies...');
  assert.deepEqual(harness.headline(), { value: 'Opening dependencies...', tone: 'info' });
  harness.runtime.setSelectorStatus('The dependency analysis did not respond.', 'error');
  assert.equal(harness.headline().tone, 'error');
  harness.runtime.setSelectorStatus('');
  assert.equal(harness.headline().value, 'Choose how the analysis table represents the data.');
});

test('a room snapshot after a server restart is applied even with a lower view revision', async () => {
  const { runtime, analysisView } = bootRuntime();
  const entered = [];
  runtime.register('dependency-graph', { activate() { entered.push('dependency-graph'); } });
  runtime.register('historical-compare', { activate() { entered.push('historical-compare'); } });
  analysisView().applySharedState({ mode: 'dependency-graph', viewRevision: 40 }, { source: 'room' });
  await tick(5);
  // A plain update older than what was applied is stale and ignored...
  analysisView().applySharedState({ mode: 'historical-compare', viewRevision: 3 }, { source: 'room' });
  await tick(5);
  assert.equal(runtime.getState().mode, 'dependency-graph');
  // ...but a fresh room snapshot (re-join to a restarted session) is the
  // room's whole state and resets the floor.
  analysisView().applySharedState({ mode: 'historical-compare', viewRevision: 3 }, { source: 'snapshot' });
  await tick(5);
  assert.equal(runtime.getState().mode, 'historical-compare');
  assert.equal(runtime.getState().lastAuthoritativeViewRevision, 3);
});

test('#1177 the room telling again the analysis on the table (a connection that came back) keeps the chart and fields it shows', async () => {
  const { runtime, analysisView } = bootRuntime();
  const saved = [];
  const restored = [];
  runtime.register('single', {
    consumesSnapshot: true,
    captureState: () => ({ chartId: 'boats' }),
    restoreState: ({ savedState }) => { restored.push(savedState?.chartId); },
    activate: ({ savedState }) => { saved.push(savedState?.chartId); },
    deactivate() {},
  });
  runtime.register('dependency-graph', { activate() {}, deactivate() {} });
  await runtime.changeAnalysis('single');
  await runtime.changeAnalysis('dependency-graph');
  await runtime.changeAnalysis('single');
  assert.deepEqual([restored, saved], [['boats'], [undefined, 'boats']], 'coming back restores what was left');
  analysisView().applySharedState({ mode: 'single', viewRevision: 3, status: 'ready' }, { source: 'snapshot' });
  await tick(20);
  assert.equal(saved.length, 3, 'the snapshot refreshes the analysis');
  assert.equal(saved[2], undefined, 'and brings nothing old back');
  assert.equal(restored.length, 1);
});

test('the selector panel grows with its options: none of them, nor a disabled one\'s tooltip, hangs below it', () => {
  const booted = bootRuntime();
  const { runtime } = booted;
  // #1113: forecast and futures are paused, so registering them adds nothing; drill-down stands in.
  [['dependency-graph', 'Dependency graph'], ['agent-flow', 'Agent flow'], ['forecast', 'Code forecast'], ['futures', 'Alternative futures'],
    ['drill-down', 'Drill-down'], ['historical-compare', 'Historical comparison'], ['project-evolution', 'Project evolution']]
    .forEach(([id, label]) => runtime.registerModeOption({ id, label, disabled: true, disabledReason: 'No Git repository.', onSelect() {} }));
  const height = booted.panelHeights.at(-1);
  assert.ok(height > 3.35, `six options need more than the old fixed 3.35 (got ${height})`);
  const children = booted.panelView.content.children;
  const options = children.filter(child => child.attributes['data-codexr-mode-option']);
  assert.equal(options.length, 6);
  assert.deepEqual(options.map(option => option.attributes['data-codexr-mode-option']).filter(id => id === 'forecast' || id === 'futures'), [], 'paused analyses are not listed');
  const y = (element) => Number(String(element.attributes.position).split(' ')[1]);
  for (const option of options) {
    const tooltip = option.children.find(child => child.attributes['data-codexr-mode-disabled-tooltip']);
    const lowest = y(option) + (tooltip ? y(tooltip) - 0.25 : -option.attributes.height / 2);
    assert.ok(lowest >= -height / 2, `${option.attributes['data-codexr-mode-option']} reaches ${lowest.toFixed(2)}, below the panel's ${(-height / 2).toFixed(2)}`);
  }
  const headline = children.find(child => child.attributes['data-codexr-mode-selector-status']);
  assert.ok(y(headline) < height / 2 && y(headline) > y(options[0]), 'the headline stays inside the top, above the first option');
});

test('a classic chart left before it was fitted to the table does not come back at its raw size', async () => {
  const { runtime, chart } = bootClassicScene();
  runtime.register('project-evolution', { activate: () => true, deactivate() {} });
  const containment = { normalized: false };
  chart.components = { 'codexr-chart-containment': containment };
  chart.object3D.scale.set(1.5, 1.5, 1.5);
  await runtime.changeAnalysis('project-evolution');
  containment.normalized = true;
  chart.object3D.scale.set(0.2, 0.2, 0.2);
  await runtime.changeAnalysis('single');
  await tick(20);
  assert.equal(chart.object3D.scale.x, 0.2);
});
