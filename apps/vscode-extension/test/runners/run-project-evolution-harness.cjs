const assert = require('node:assert/strict');
const { readFlight, waitForFlightEnd, assertFramed, assertHandBack } = require('../helpers/cameraFlightHarness.cjs');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launchHarnessChromium, VENDOR } = require('../helpers/harnessBrowser.cjs');
const { emulateHeadset, exitHeadset, headsetStats } = require('../helpers/headsetEmulation.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const harnessPath = path.join(projectRoot, 'test', 'manual', 'project-evolution-playback-harness.html');
const outputRoot = path.join(projectRoot, 'output', 'project-evolution-harness');
const revisionRoot = path.join(outputRoot, 'evolution', 'revision-1');
const screenshotRoot = path.join(outputRoot, 'screenshots');
const healthFixturePath = path.join(outputRoot, 'health-forecast.json');

// Frames must differ in SHAPE and in SIZE, the way real revisions do: a
// handful of hand-written files never exercised Babia's incremental redraw,
// which is why this harness missed a chart that decayed frame after frame.
// Frame 2 triples the tree and deepens it (plus a vendored monster); frame 3
// collapses it into different packages again.
function generateFrame(fileCount, lineScale, maxDepth, packagePrefix) {
  const rows = [];
  for (let index = 0; index < fileCount; index += 1) {
    const depth = 1 + (index % maxDepth);
    const segments = [];
    for (let level = 0; level < depth; level += 1) {
      segments.push(`${packagePrefix}${(index + level) % 6}`);
    }
    segments.push(`module_${index}.py`);
    rows.push(file(
      segments.join('/'),
      1 + (index % 10),
      Math.round((40 + ((index * 37) % 320)) * lineScale),
      1 + (index % 8),
    ));
  }
  return rows;
}

const framePayloads = [
  generateFrame(40, 1, 2, 'pkg'),
  generateFrame(120, 4, 4, 'pkg').concat([file('vendor/bundle/legacy.js', 60, 4200, 38)]),
  generateFrame(25, 2, 2, 'core'),
];

function file(filePath, functionCount, totalLines, complexity) {
  const fileName = filePath.split('/').pop();
  return {
    fileName,
    filePath,
    relativePath: filePath,
    language: fileName.endsWith('.py') ? 'Python' : 'Markdown',
    functionCount,
    totalLines,
    codeLines: Math.max(1, totalLines - 8),
    commentLines: 4,
    blankLines: 4,
    cyclomaticComplexityNumber: complexity,
    maxComplexity: complexity,
    fileSizeBytes: totalLines * 64,
  };
}

function writeFixtureFiles() {
  fs.rmSync(outputRoot, { recursive: true, force: true });
  fs.mkdirSync(revisionRoot, { recursive: true });
  fs.mkdirSync(screenshotRoot, { recursive: true });
  framePayloads.forEach((payload, index) => {
    fs.writeFileSync(
      path.join(revisionRoot, `data${index + 1}.json`),
      `${JSON.stringify(payload, null, 2)}\n`,
      'utf8',
    );
  });
  fs.writeFileSync(
    path.join(revisionRoot, 'manifest.json'),
    `${JSON.stringify({
      revision: 1,
      frames: framePayloads.map((payload, index) => ({
        index,
        url: `/output/project-evolution-harness/evolution/revision-1/data${index + 1}.json`,
        itemCount: payload.length,
      })),
    }, null, 2)}\n`,
    'utf8',
  );
}

// #622: a second movie, written by the REAL writeEvolutionRevision so its
// manifest carries the anomalies the host detector finds. Eight frames of a
// steady project; frame 6 (index 5) plants a spike: one file grows by 1,800
// lines and three large files appear.
const ANOMALY_FRAME = 5;
const GROWN_FILE = 'pkg3/pkg4/pkg5/pkg0/module_3.py';

function loadArtifactsModule() {
  const ts = require('typescript');
  const previous = require.extensions['.ts'];
  require.extensions['.ts'] = function compile(module, filename) {
    module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: filename,
    }).outputText, filename);
  };
  try {
    return require(path.join(projectRoot, 'src', 'core', 'history', 'projectEvolutionArtifacts.ts'));
  } finally {
    if (previous) { require.extensions['.ts'] = previous; } else { delete require.extensions['.ts']; }
  }
}

async function writeAnomalyFixture() {
  const base = generateFrame(40, 1, 4, 'pkg');
  assert.ok(base.some((row) => row.filePath === GROWN_FILE), 'the grown file exists in the fixture');
  const valid = [];
  for (let index = 0; index < 8; index += 1) {
    let rows = base.map((row, position) => {
      const steady = position % 9 === index % 9 ? 6 : 0;
      const grown = row.filePath === GROWN_FILE && index >= ANOMALY_FRAME ? 1800 : 0;
      return file(row.filePath, row.functionCount + (grown ? 30 : 0), row.totalLines + (index * 2) + steady + grown, row.cyclomaticComplexityNumber + (grown ? 6 : 0));
    });
    if (index >= ANOMALY_FRAME) {
      rows = rows.concat([0, 1, 2].map((n) => file(`pkg1/generated/schema_${n}.py`, 12, 900 + n * 50, 5)));
    }
    valid.push({
      payload: { payload: rows, missingTarget: false, warnings: [] },
      source: {
        id: `a${index}`, kind: 'gitRef', refType: 'commit', refName: `a${index}`, commitSha: `anomaly${index}`,
        label: `a${index}`, description: `2024-0${index + 1}-01 Anomaly fixture ${index + 1}`, live: false,
        revisionType: 'commit', parentCount: 1,
      },
    });
  }
  const directory = path.join(outputRoot, 'evolution', 'revision-2');
  const result = await loadArtifactsModule().writeEvolutionRevision(2, directory, valid, []);
  const manifest = {
    ...result,
    frames: result.frames.map((frame) => ({ ...frame, url: `/output/project-evolution-harness${frame.url}` })),
  };
  fs.writeFileSync(path.join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

// EVO-5: each frame is loaded from its own immutable dataN.json; there is no
// shared data.json bridge left to read back.
function assertFrameLoaded(metrics, frameNumber, message) {
  assert.match(JSON.stringify(metrics.dataUrl), new RegExp(`/data${frameNumber}\\.json\\?`), message);
  assert.equal(fs.existsSync(path.join(revisionRoot, 'data.json')), false, 'no bridge file is ever written');
}

function contentType(filePath) {
  if (filePath.endsWith('.html')) { return 'text/html; charset=utf-8'; }
  if (filePath.endsWith('.js')) { return 'text/javascript; charset=utf-8'; }
  if (filePath.endsWith('.json')) { return 'application/json; charset=utf-8'; }
  if (filePath.endsWith('.svg')) { return 'image/svg+xml'; }
  if (filePath.endsWith('.png')) { return 'image/png'; }
  return 'application/octet-stream';
}

function createServer() {
  return http.createServer((request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    if (requestUrl.pathname === '/__project_evolution_apply_frame') {
      const frameIndex = Number(requestUrl.searchParams.get('frameIndex') || 0);
      const revision = Number(requestUrl.searchParams.get('revision') || 1) === 2 ? 2 : 1;
      const sourcePath = path.join(outputRoot, 'evolution', `revision-${revision}`, `data${frameIndex + 1}.json`);
      if (!Number.isInteger(frameIndex) || frameIndex < 0 || !fs.existsSync(sourcePath)) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'invalid-frame' }));
        return;
      }
      // Like ProjectEvolutionService.resolveFrame: validate, copy nothing.
      const frameUrl = `/output/project-evolution-harness/evolution/revision-${revision}/data${frameIndex + 1}.json`;
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ revision, frameIndex, frameUrl, bridgeUrl: frameUrl }));
      return;
    }

    // #654: the forecast the HUD's health strip reads (ForecastService's stable copy).
    if (requestUrl.pathname === '/forecast/forecast.json') {
      const forecastFile = process.env.EVOLUTION_HEALTH_DATASET || healthFixturePath;
      const found = fs.existsSync(forecastFile);
      response.writeHead(found ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(found ? fs.readFileSync(forecastFile) : '{}');
      return;
    }

    let filePath = path.normalize(path.join(projectRoot, decodeURIComponent(requestUrl.pathname)));
    if (requestUrl.pathname === '/') {
      filePath = harnessPath;
    }
    if (!filePath.startsWith(projectRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }
    response.writeHead(200, {
      'content-type': contentType(filePath),
      'cache-control': filePath.endsWith('.json') || filePath.endsWith('.js') || filePath.endsWith('.html')
        ? 'no-store'
        : 'public, max-age=60',
    });
    fs.createReadStream(filePath).pipe(response);
  });
}

async function listen(server, requestedPort = 0) {
  return new Promise((resolve) => {
    server.listen(requestedPort, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function validateBridge(port) {
  const applyUrl = `http://127.0.0.1:${port}/__project_evolution_apply_frame?revision=1&frameIndex=2`;
  const response = await fetch(applyUrl);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.frameUrl, '/output/project-evolution-harness/evolution/revision-1/data3.json');
  assert.equal(fs.existsSync(path.join(revisionRoot, 'data.json')), false);
}

async function runPlaywrightIfAvailable(port) {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    console.log('[project-evolution-harness] Playwright is not installed; bridge/static validation passed.');
    console.log(`[project-evolution-harness] Open ${pathToFileURL(harnessPath).toString()} or http://127.0.0.1:${port}/test/manual/project-evolution-playback-harness.html while this runner is active.`);
    return;
  }

  // Close the browser even when an assertion fails: leaked pages keep the
  // process alive forever, turning a red run into a silent hang.
  const browser = await launchHarnessChromium(chromium);
  try {
    fs.rmSync(healthFixturePath, { force: true });
    await runScenario(browser, port);
    await runAnomalyScenario(browser, port);
    await runHealthScenario(browser, port);
    await runHeadsetScenario(browser, port);
  } finally {
    await browser.close();
  }
}

async function runScenario(browser, port) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const url = `http://127.0.0.1:${port}/test/manual/project-evolution-playback-harness.html?bust=${Date.now()}`;
  const logs = [];
  page.on('console', (message) => {
    logs.push(`${message.type()}: ${message.text()}`);
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="evolution-harness-status"]', { timeout: 15000 });
  await page.waitForTimeout(4500);
  await page.screenshot({ path: path.join(screenshotRoot, 'frame-1.png') });
  // SwiftShader's fwidth() garbles A-Frame's MSDF text (boxes, doubled small
  // text, #660): launchHarnessChromium patches the shader on every headless
  // page (#671). Without it every screenshot's text is unreadable.
  assert.equal(
    await page.evaluate(() => /smoothstep\(-0\.06, 0\.06, sigDist\)/.test(window.AFRAME.shaders.msdf.Shader.prototype.fragmentShader)),
    true,
    'the harness browser patches the MSDF text shader for the software renderer',
  );
  let metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.hasQueryComponent, true);
  assert.equal(metrics.hasTreeComponent, true);
  assert.equal(metrics.hasChartComponent, true);
  assert.deepEqual(
    metrics.rootChildren,
    ['codexrProjectEvolutionTree', 'codexrProjectEvolutionChart'],
    'the Evolution root must contain only the declarative tree then chart',
  );
  assert.equal(metrics.dataParentTag, 'A-SCENE', 'the isolated datasource must live outside the root');
  assert.equal(metrics.treeParentId, 'codexrProjectEvolutionRoot');
  assert.equal(metrics.chartParentId, 'codexrProjectEvolutionRoot');
  assert.equal(metrics.hasLegacySurface, false);
  assert.match(metrics.dataHtml, /babia-queryjson="url: .*data1\.json/);
  assert.match(metrics.treeHtml, /babia-treebuilder="field: filePath/);
  assert.match(metrics.treeHtml, /from: codexrProjectEvolutionData/);
  assert.match(metrics.chartHtml, /babia-boats="[^"]*from: codexrProjectEvolutionTree/);
  assert.match(metrics.chartHtml, /area: functionCount/);
  assert.match(metrics.chartHtml, /codexr-boats-layout-stability="enabled: true"/);
  assert.match(metrics.chartHtml, /codexr-chart-containment="enabled: true/);
  assert.ok(metrics.chartChildren > 0, 'expected chart geometry after frame 1');
  assertFrameLoaded(metrics, 1, 'frame 1 is loaded from data1.json');

  const frameOneMeshes = metrics.chartMeshes;
  const frameOneNodeToken = metrics.chartNodeToken;
  const frameOneComponentToken = metrics.chartComponentToken;
  const frameOneDataToken = metrics.dataNodeToken;
  const frameOneTreeToken = metrics.treeNodeToken;
  const frameOneBoxIds = new Set(metrics.boxIds);
  const frameOneYScale = metrics.chartScale.y;
  const frameOneLayerGap = metrics.greenLayerGaps[0];
  const frameOneNormalizedLayerGap = metrics.normalizedGreenLayerGaps[0];
  const normalChartTransform = metrics.normalChartTransform;
  assert.ok(frameOneMeshes > 0, 'expected chart meshes after frame 1');
  assert.ok(frameOneNodeToken, 'expected a concrete chart instance for frame 1');
  assert.ok(frameOneComponentToken, 'expected a concrete Babia component instance for frame 1');
  assert.ok(frameOneLayerGap > 0, 'expected visible separation between Boats hierarchy layers');
  assert.ok(frameOneNormalizedLayerGap > 0, 'expected a finite hierarchy gap relative to scale.y');
  assert.ok(
    metrics.greenLayerLocalHeights.length > 0
      && metrics.greenLayerLocalHeights.every((height) => Math.abs(height - 0.2) <= 0.002),
    `frame 1 Boats bases must use the canonical local height 0.2: ${metrics.greenLayerLocalHeights.join(', ')}`,
  );
  assert.deepEqual(metrics.duplicateIds, [], 'frame 1 must not contain duplicate DOM ids');
  assert.deepEqual(metrics.boatsStyle, {
    separation: 0.5,
    zoneElevation: 0.01,
    quarterLegendBoxHeight: 0.01,
    quarterLegendTitleHeight: 2.5,
    legendScale: 0.25,
    buildingLegendHeight: -0.5,
  });

  await page.click('[data-testid="frame-2"]');
  await page.waitForTimeout(4500);
  await page.screenshot({ path: path.join(screenshotRoot, 'frame-2.png') });
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.runtime.frameIndex, 1);
  assert.ok(metrics.chartChildren > 0, 'expected chart geometry after frame 2');
  assert.equal(
    metrics.chartNodeToken,
    frameOneNodeToken,
    'frame 2 must reuse the exact chart object3D',
  );
  assert.equal(metrics.chartComponentToken, frameOneComponentToken, 'frame 2 must reuse the Babia component');
  assert.equal(metrics.dataNodeToken, frameOneDataToken, 'frame 2 must reuse the datasource');
  assert.equal(metrics.treeNodeToken, frameOneTreeToken, 'frame 2 must reuse the hierarchy producer');
  assert.deepEqual(metrics.rootChildren, ['codexrProjectEvolutionTree', 'codexrProjectEvolutionChart']);
  assert.deepEqual(metrics.duplicateIds, [], 'frame 2 must not contain duplicate DOM ids');
  assert.ok(
    metrics.boxIds.some((id) => frameOneBoxIds.has(id)),
    'stable Boats ids must retain at least one box entity between frames',
  );
  assert.ok(metrics.retainedLotCount > 0, 'Babia must keep the drawn lots across the frame transition');
  assert.equal(metrics.chartAnimating, false, 'the frame transition must finish before containment settles');
  assertFrameLoaded(metrics, 2, 'frame 2 is loaded from data2.json');
  assert.ok(
    metrics.chartScale.y >= frameOneYScale * 0.25
      && metrics.chartScale.y <= frameOneYScale * 4,
    `frame 2 containment must not collapse the Boats Y presentation (${frameOneYScale} vs ${metrics.chartScale.y})`,
  );
  assert.ok(
    metrics.greenLayerGaps.length > 0 && metrics.greenLayerGaps.every((gap) => gap > 0),
    `frame 2 hierarchy layers must remain visibly separated: ${metrics.greenLayerGaps.join(', ')}`,
  );
  assert.ok(
    metrics.greenLayerLocalHeights.length > 0
      && metrics.greenLayerLocalHeights.every((height) => Math.abs(height - 0.2) <= 0.002),
    `frame 2 Boats bases must retain local height 0.2: ${metrics.greenLayerLocalHeights.join(', ')}`,
  );
  assert.ok(
    metrics.normalizedGreenLayerGaps.length > 0
      && Math.abs(metrics.normalizedGreenLayerGaps[0] - frameOneNormalizedLayerGap)
        <= Math.max(0.002, frameOneNormalizedLayerGap * 0.01),
    `frame 2 layer gaps divided by scale.y must remain proportional: ${metrics.normalizedGreenLayerGaps.join(', ')}`,
  );
  assert.deepEqual(metrics.normalChartTransform, normalChartTransform);
  assert.deepEqual(metrics.boatsStyle, {
    separation: 0.5,
    zoneElevation: 0.01,
    quarterLegendBoxHeight: 0.01,
    quarterLegendTitleHeight: 2.5,
    legendScale: 0.25,
    buildingLegendHeight: -0.5,
  });
  // Frame 2 carries three times the files: the chart must actually grow.
  assert.ok(
    metrics.chartMeshes > frameOneMeshes,
    `expected frame 2 to add geometry (frame 1: ${frameOneMeshes}, frame 2: ${metrics.chartMeshes})`,
  );

  // The regression this harness missed for a long time: Babia's boats only
  // redraws from scratch while it has no previous figures, and otherwise
  // morphs — which loses geometry between revisions that are shaped
  // differently. Frame by frame the chart decayed and never recovered, so
  // returning to a frame must reproduce that frame exactly.
  await page.click('[data-testid="frame-3"]');
  await page.waitForTimeout(4500);
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.chartNodeToken, frameOneNodeToken, 'frame 3 must reuse the chart');
  assert.equal(metrics.chartComponentToken, frameOneComponentToken, 'frame 3 must reuse Babia');
  assert.equal(metrics.dataNodeToken, frameOneDataToken, 'frame 3 must reuse the datasource');
  assert.equal(metrics.treeNodeToken, frameOneTreeToken, 'frame 3 must reuse the tree');
  assert.deepEqual(metrics.rootChildren, ['codexrProjectEvolutionTree', 'codexrProjectEvolutionChart']);
  assert.deepEqual(metrics.duplicateIds, [], 'frame 3 must not contain duplicate DOM ids');
  assert.ok(
    metrics.greenLayerLocalHeights.length > 0
      && metrics.greenLayerLocalHeights.every((height) => Math.abs(height - 0.2) <= 0.002),
    `frame 3 Boats bases must retain local height 0.2: ${metrics.greenLayerLocalHeights.join(', ')}`,
  );
  assert.equal(metrics.boatsStyle.zoneElevation, 0.01);
  assertFrameLoaded(metrics, 3, 'frame 3 is loaded from data3.json');
  await page.click('[data-testid="frame-1"]');
  await page.waitForTimeout(4500);
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.runtime.frameIndex, 0);
  assert.equal(
    metrics.chartMeshes,
    frameOneMeshes,
    `returning to frame 1 must rebuild its geometry (was ${frameOneMeshes}, got ${metrics.chartMeshes})`,
  );
  assert.equal(metrics.chartNodeToken, frameOneNodeToken, 'seeking back must keep the chart identity');
  assert.equal(metrics.chartComponentToken, frameOneComponentToken, 'seeking back must keep Babia');
  assertFrameLoaded(metrics, 1, 'seeking back loads data1.json again');

  await page.click('[data-testid="frame-2"]');
  await page.waitForTimeout(4500);

  await page.click('[data-testid="play-movie"]');
  await page.waitForTimeout(15000);
  await page.screenshot({ path: path.join(screenshotRoot, 'finished.png') });
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.runtime.playing, false);
  assert.equal(metrics.runtime.frameIndex, 2);
  assert.ok(metrics.chartChildren > 0, 'expected final chart geometry');

  // Playback locks both UI and programmatic chart changes.
  await page.click('[data-testid="frame-1"]');
  await page.waitForTimeout(4500);
  const beforeLockedChange = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  await page.click('[data-testid="play-movie"]');
  await page.waitForTimeout(150);
  const lockedResult = await page.evaluate(() => ({
    changed: window.CodeXRProjectEvolutionHarness.changeChart('bars'),
    mapping: window.CodeXRProjectEvolutionHarness.mappingState(),
  }));
  assert.equal(lockedResult.changed, false, 'a programmatic chart change must be rejected during Play');
  assert.equal(lockedResult.mapping.chartId, 'boats');
  assert.equal(lockedResult.mapping.locked, true);
  await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.pause());
  await page.waitForTimeout(100);
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.chartNodeToken, beforeLockedChange.chartNodeToken);
  assert.equal(metrics.runtime.frameIndex, 0);

  // Paused chart selection replaces only the chart. It must not seek,
  // refresh the datasource, or load another frame file.
  const pausedDataUrl = JSON.stringify(metrics.dataUrl);
  const pausedDataToken = metrics.dataNodeToken;
  const pausedTreeToken = metrics.treeNodeToken;
  const pausedChartToken = metrics.chartNodeToken;
  const changed = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.changeChart('bars'));
  assert.equal(changed, true);
  await page.waitForTimeout(4500);
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.runtime.frameIndex, 0, 'changing chart while paused must not seek');
  assert.equal(metrics.chartType, 'bars');
  assert.notEqual(metrics.chartNodeToken, pausedChartToken, 'a chart-type change creates one new chart');
  assert.equal(metrics.dataNodeToken, pausedDataToken, 'the datasource survives a chart-type change');
  assert.equal(metrics.treeNodeToken, pausedTreeToken, 'the tree survives a chart-type change');
  assert.deepEqual(metrics.rootChildren, ['codexrProjectEvolutionTree', 'codexrProjectEvolutionChart']);
  assert.match(metrics.chartHtml, /babia-bars="[^"]*from: codexrChartDataSlice__codexrProjectEvolutionData/);
  assert.match(metrics.chartHtml, /x_axis: fileName/);
  assert.equal(JSON.stringify(metrics.dataUrl), pausedDataUrl, 'the datasource URL must not refresh');
  assert.deepEqual(metrics.normalChartTransform, normalChartTransform);
  assert.deepEqual(metrics.duplicateIds, []);
  await page.waitForFunction(
    () => window.CodeXRProjectEvolutionRuntime.getState().applyingMapping === false,
    null,
    { timeout: 15000 },
  );

  const barsChartToken = metrics.chartNodeToken;
  const barsComponentToken = metrics.chartComponentToken;
  await page.click('[data-testid="frame-2"]');
  await page.waitForFunction(
    () => {
      const state = window.CodeXRProjectEvolutionRuntime.getState();
      return state.frameIndex === 1 && state.appliedFrameIndex === 1;
    },
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(500);
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.chartType, 'bars');
  assert.equal(metrics.chartNodeToken, barsChartToken, 'the selected chart persists into later frames');
  assert.equal(metrics.chartComponentToken, barsComponentToken, 'the selected Babia instance persists');
  assert.deepEqual(metrics.rootChildren, ['codexrProjectEvolutionTree', 'codexrProjectEvolutionChart']);
  assertFrameLoaded(metrics, 2, 'later frames load their own file with the new chart');

  // Leaving parks the complete pipeline. Re-entry restores the exact entities
  // and frame without asking the server to apply it again.
  const beforeReentry = metrics;
  const requestsBeforeReentry = await page.evaluate(
    () => window.CodeXRProjectEvolutionHarness.frameRequestCount(),
  );
  await page.evaluate(async () => {
    await window.CodeXRProjectEvolutionHarness.switchMode('single');
    await window.CodeXRProjectEvolutionHarness.switchMode('project-evolution');
  });
  await page.waitForTimeout(500);
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.runtime.frameIndex, beforeReentry.runtime.frameIndex);
  assert.equal(metrics.chartNodeToken, beforeReentry.chartNodeToken);
  assert.equal(metrics.chartComponentToken, beforeReentry.chartComponentToken);
  assert.equal(metrics.dataNodeToken, beforeReentry.dataNodeToken);
  assert.equal(metrics.treeNodeToken, beforeReentry.treeNodeToken);
  assert.deepEqual(metrics.rootChildren, ['codexrProjectEvolutionTree', 'codexrProjectEvolutionChart']);
  assert.equal(
    await page.evaluate(() => window.CodeXRProjectEvolutionHarness.frameRequestCount()),
    requestsBeforeReentry,
    're-entry must not request the preserved frame again',
  );

  // If it was playing, the preserved movie resumes only after activation.
  await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.play());
  await page.waitForTimeout(120);
  await page.evaluate(async () => {
    await window.CodeXRProjectEvolutionHarness.switchMode('single');
    await window.CodeXRProjectEvolutionHarness.switchMode('project-evolution');
  });
  await page.waitForTimeout(250);
  metrics = await page.evaluate(() => window.CodeXRProjectEvolutionHarness.updateStatus());
  assert.equal(metrics.runtime.playing, true, 're-entry must restore the playback state');
  assert.equal(metrics.chartNodeToken, beforeReentry.chartNodeToken);
  await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.pause());

  // The same contract applies to Single without touching Evolution: refreshing
  // its producer after containment has changed scale.y must keep the local
  // hierarchy bases at 0.2 and leave zone_elevation public and declarative.
  await page.evaluate(async () => {
    await window.CodeXRProjectEvolutionHarness.switchMode('single');
  });
  await page.waitForTimeout(1500);
  const singleBeforeRefresh = await page.evaluate(
    () => window.CodeXRProjectEvolutionHarness.updateStatus(),
  );
  assert.ok(singleBeforeRefresh.normalGreenLayerLocalHeights.length > 0);
  assert.ok(singleBeforeRefresh.normalGreenLayerLocalHeights.every(
    (height) => Math.abs(height - 0.2) <= 0.002,
  ));
  await page.evaluate(() => window.CodeXRProjectEvolutionHarness.refreshSingle(1));
  await page.waitForTimeout(4500);
  const singleAfterRefresh = await page.evaluate(
    () => window.CodeXRProjectEvolutionHarness.updateStatus(),
  );
  assert.equal(
    singleAfterRefresh.normalChartComponentToken,
    singleBeforeRefresh.normalChartComponentToken,
    'Single refresh must reuse its Babia component',
  );
  assert.equal(singleAfterRefresh.normalBoatsStyle.zoneElevation, 0.01);
  assert.ok(
    singleAfterRefresh.normalGreenLayerLocalHeights.length > 0
      && singleAfterRefresh.normalGreenLayerLocalHeights.every(
        (height) => Math.abs(height - 0.2) <= 0.002,
      ),
    `Single Boats bases must remain at 0.2 after refresh: ${singleAfterRefresh.normalGreenLayerLocalHeights.join(', ')}`,
  );
  assert.ok(
    singleBeforeRefresh.normalNormalizedGreenLayerGaps.length > 0
      && singleAfterRefresh.normalNormalizedGreenLayerGaps.length > 0
      && Math.abs(
        singleAfterRefresh.normalNormalizedGreenLayerGaps[0]
          - singleBeforeRefresh.normalNormalizedGreenLayerGaps[0],
      ) <= Math.max(0.002, singleBeforeRefresh.normalNormalizedGreenLayerGaps[0] * 0.01),
    'Single layerGap / scale.y must remain constant within 1% after refresh',
  );

  // Reproduce the real regression reported from DevTools: switching away
  // from Boats and back used to install Babia while object3D.scale.y still
  // carried the previous contained chart scale. Its first synchronous layout
  // produced thin bases and serialized the component as babia-boats="".
  assert.equal(
    await page.evaluate(() => window.CodeXRProjectEvolutionHarness.switchSingleChart('bars')),
    true,
  );
  await page.waitForTimeout(1800);
  assert.equal(
    await page.evaluate(() => window.CodeXRProjectEvolutionHarness.switchSingleChart('boats')),
    true,
  );
  await page.waitForTimeout(4500);
  const singleAfterChartRoundTrip = await page.evaluate(
    () => window.CodeXRProjectEvolutionHarness.updateStatus(),
  );
  assert.match(singleAfterChartRoundTrip.normalChartHtml, /babia-boats="[^"]*from: tree/);
  assert.match(singleAfterChartRoundTrip.normalChartHtml, /zone_elevation: 0\.01/);
  assert.doesNotMatch(singleAfterChartRoundTrip.normalChartHtml, /babia-boats=""/);
  assert.ok(
    singleAfterChartRoundTrip.normalGreenLayerLocalHeights.length > 0
      && singleAfterChartRoundTrip.normalGreenLayerLocalHeights.every(
        (height) => Math.abs(height - 0.2) <= 0.002,
      ),
    `Single Boats bases must start at 0.2 after a chart round-trip: ${singleAfterChartRoundTrip.normalGreenLayerLocalHeights.join(', ')}`,
  );
  assert.equal(singleAfterChartRoundTrip.normalBoatsStyle.zoneElevation, 0.01);
  await page.evaluate(async () => {
    await window.CodeXRProjectEvolutionHarness.switchMode('project-evolution');
  });
  await page.waitForTimeout(500);

  fs.writeFileSync(path.join(outputRoot, 'browser-console.log'), `${logs.join('\n')}\n`, 'utf8');
  fs.writeFileSync(path.join(outputRoot, 'final-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  console.log(`[project-evolution-harness] screenshots: ${screenshotRoot}`);
}

// #622: the markers' data path end to end — host detection in the manifest,
// jumps between anomaly frames, and the highlight on the responsible
// buildings, which must appear on the anomaly frame and nowhere else.
/**
 * #654: a forecast whose health windows hold the harness movie's three
 * frames one each (2024-01-01, 02-01, 03-01), so the strip's highlight must
 * follow the playhead window by window.
 */
function writeHealthFixture() {
  const day = (iso) => Date.parse(`${iso}T12:00:00Z`);
  const bounds = [['2023-12-15', '2024-01-15'], ['2024-01-16', '2024-02-15'], ['2024-02-16', '2024-03-15']];
  const windows = bounds.map(([start, end], window) => ({
    window, startAt: day(start), endAt: day(end), endCommit: `w${window}`, files: 10 + window,
    truckFactor: [3, 2, 1][window], truckFactorClassic: 3, orphaned: [0, 2, 5][window], singleOwner: 4, singleOwnerShare: 0.4, storms: [null, 3, 6][window],
  }));
  const dataset = { schemaVersion: 1, status: 'ready', files: [], history: { windowSize: 20 }, health: { model: 'replay-v1', windows, trend: 'Truck factor went 3 -> 1 in the last 2 windows (worse)' } };
  fs.mkdirSync(outputRoot, { recursive: true });
  fs.writeFileSync(healthFixturePath, JSON.stringify(dataset));
  return dataset;
}

/** Copies a real movie over the harness's revision 2 (the only other revision its frame bridge serves); returns its manifest URL. */
function stageRealMovie(movieDir) {
  const target = path.join(outputRoot, 'evolution', 'revision-2');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(movieDir, 'manifest.json'), 'utf8'));
  manifest.revision = 2;
  manifest.frames.forEach((frame, index) => {
    fs.copyFileSync(path.join(movieDir, `data${index + 1}.json`), path.join(target, `data${index + 1}.json`));
    frame.url = `/output/project-evolution-harness/evolution/revision-2/data${index + 1}.json`;
  });
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest));
  return '/output/project-evolution-harness/evolution/revision-2/manifest.json';
}

/**
 * #654: the health strip in the playback HUD. While the movie plays, the
 * line names the window that holds the frame on show and the strip
 * highlights it, one bar per window and series. EVOLUTION_MOVIE_DIR (a
 * revision folder written by test/manual/buildEvolutionAnomalyShowcase.cjs)
 * and EVOLUTION_HEALTH_DATASET (a forecast.json) swap in real data for
 * screenshots; the window checks then only need a valid index.
 */
async function runHealthScenario(browser, port) {
  const synthetic = writeHealthFixture();
  const real = !!process.env.EVOLUTION_HEALTH_DATASET;
  const health = real ? JSON.parse(fs.readFileSync(process.env.EVOLUTION_HEALTH_DATASET, 'utf8')).health : synthetic.health;
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: real ? 2 : 1 });
  // The HUD's words need the A-Frame font, vendored for the harnesses.
  await page.route(/cdn\.aframe\.io\/fonts\/Roboto-msdf\.(json|png)/, (route) => route.fulfill({ path: path.join(VENDOR, 'fonts', route.request().url().endsWith('.png') ? 'Roboto-msdf.png' : 'Roboto-msdf.json') }));
  const manifest = process.env.EVOLUTION_MOVIE_DIR ? `&manifest=${encodeURIComponent(stageRealMovie(process.env.EVOLUTION_MOVIE_DIR))}` : '';
  await page.goto(`http://127.0.0.1:${port}/test/manual/project-evolution-playback-harness.html?bust=${Date.now()}${manifest}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.CodeXRProjectEvolutionRuntime?.getState?.().appliedFrameIndex === 0, null, { timeout: 30000 });
  await page.waitForTimeout(1200);
  const hud = () => page.evaluate(() => {
    const line = document.querySelector('[data-codexr-role="project-evolution health-line"]');
    const strip = document.querySelector('[data-codexr-role="project-evolution health-strip"]');
    const bars = (strip?.getAttribute('data-codexr-health-bars') || '').split(' ').filter(Boolean);
    const state = window.CodeXRProjectEvolutionRuntime.getState();
    return {
      line: line?.getAttribute('value') || '',
      window: Number(line?.getAttribute('data-codexr-health-window')),
      stripVisible: strip?.object3D?.visible === true,
      bars: bars.length,
      current: bars.filter((bar) => bar.endsWith('*')).length,
      frameIndex: state.frameIndex,
      frames: state.result?.frames?.length || 0,
    };
  });
  await page.evaluate(() => { window.CodeXRProjectEvolutionRuntime.setSpeed?.(0.5); return window.CodeXRProjectEvolutionRuntime.play(); });
  await page.waitForFunction(() => document.querySelector('[data-codexr-role="project-evolution health-strip"]')?.object3D?.visible === true, null, { timeout: 20000 });
  const seen = [];
  const total = (await hud()).frames;
  for (let frame = 0; frame < total; frame += 1) {
    await page.waitForFunction((index) => {
      const state = window.CodeXRProjectEvolutionRuntime.getState();
      return state.frameIndex >= index && state.appliedFrameIndex === state.frameIndex;
    }, frame, { timeout: 30000 });
    const state = await hud();
    if (seen.some((entry) => entry.frameIndex === state.frameIndex)) { continue; }
    seen.push(state);
    assert.equal(state.stripVisible, true, 'the strip shows while the movie plays');
    assert.equal(state.bars, health.windows.length * 3, 'one bar per window and series');
    assert.ok(state.window >= -1 && state.window < health.windows.length, `a valid window: ${state.window}`);
    assert.equal(state.current, state.window >= 0 ? 3 : 0, 'the window of the frame is highlighted in each row');
    if (!real) {
      assert.equal(state.window, state.frameIndex, `frame ${state.frameIndex + 1} lies in window ${state.frameIndex + 1}`);
      assert.match(state.line, new RegExp(`^Health, window ${state.frameIndex + 1} of 3\\. Truck factor went 3 -> 1`));
    }
    const shotAt = real ? Math.floor(total * 0.6) : 1;
    if (state.frameIndex === shotAt) {
      await page.screenshot({ path: path.join(screenshotRoot, real ? 'health-hud-real.png' : 'health-hud.png') });
    }
  }
  assert.ok(seen.length >= Math.min(total, 2), `the playhead moved: ${seen.map((entry) => entry.frameIndex).join(', ')}`);
  const windows = seen.map((entry) => entry.window);
  assert.deepEqual(windows, windows.slice().sort((a, b) => a - b), 'the highlighted window never runs backwards while the movie plays forward');
  console.log(`[project-evolution-harness] #654: frames ${seen.map((entry) => entry.frameIndex + 1).join(', ')} -> windows ${windows.map((w) => w + 1).join(', ')}`);
  await page.close();
}

// #707 (VR review, frameloop): a standalone headset fires no window
// animation frames while an immersive session presents; only the session's
// loop runs (test/helpers/headsetEmulation.cjs). Playback waited on the
// window's frames between pipeline steps, so seeking and playing froze for
// the whole session.
async function runHeadsetScenario(browser, port) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/test/manual/project-evolution-playback-harness.html?bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.CodeXRProjectEvolutionRuntime?.getState?.().appliedFrameIndex === 0, null, { timeout: 30000 });
  await page.waitForTimeout(800);
  await emulateHeadset(page);
  const applied = (index) => page.waitForFunction((target) => {
    const state = window.CodeXRProjectEvolutionRuntime.getState();
    return state.frameIndex === target && state.appliedFrameIndex === target;
  }, index, { timeout: 20000 }).then(() => true, () => false);
  // Not awaited: a frozen seek must fail the check, not hang the runner.
  await page.evaluate(() => { void window.CodeXRProjectEvolutionRuntime.seek(2); });
  const seeked = await applied(2);
  const state = await page.evaluate(() => {
    const s = window.CodeXRProjectEvolutionRuntime.getState();
    return { frameIndex: s.frameIndex, appliedFrameIndex: s.appliedFrameIndex, status: s.status };
  });
  assert.equal(seeked, true, `in a headset a seek is applied: ${JSON.stringify(state)}`);
  // Not awaited: a frozen seek must fail the check, not hang the runner.
  await page.evaluate(() => { void window.CodeXRProjectEvolutionRuntime.seek(0); });
  assert.equal(await applied(0), true, 'and seeking back too');
  const stats = await headsetStats(page);
  assert.ok(stats.sessionFrames > 0 && stats.windowRequests >= 0, JSON.stringify(stats));
  await exitHeadset(page);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('[project-evolution-harness] headset: seek applies with window frames stopped.');
}

async function runAnomalyScenario(browser, port) {
  const manifest = await writeAnomalyFixture();
  const kinds = manifest.anomalies.map((anomaly) => anomaly.kind);
  assert.ok(manifest.anomalies.length > 0 && manifest.anomalies.every((anomaly) => anomaly.frameIndex === ANOMALY_FRAME),
    `the planted spike is the only anomaly: ${JSON.stringify(manifest.anomalies)}`);
  assert.ok(kinds.includes('file-growth') && kinds.includes('file-count-jump'), `planted kinds found: ${kinds.join(', ')}`);

  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const manifestUrl = '/output/project-evolution-harness/evolution/revision-2/manifest.json';
  await page.goto(`http://127.0.0.1:${port}/test/manual/project-evolution-playback-harness.html?manifest=${encodeURIComponent(manifestUrl)}&bust=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const state = window.CodeXRProjectEvolutionRuntime?.getState?.();
    return state?.result?.revision === 2 && state.appliedFrameIndex === 0;
  }, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const anomalyState = () => page.evaluate(() => {
    const chart = document.getElementById('codexrProjectEvolutionChart');
    let beacons = 0;
    let outlines = 0;
    chart?.object3D?.traverse((node) => {
      if (node.name === 'codexr-anomaly-beacon') { beacons += 1; }
      if (node.name === 'codexr-anomaly-outline') { outlines += 1; }
    });
    const runtime = window.CodeXRProjectEvolutionRuntime;
    return { ...runtime.getAnomalyState(), beacons, outlines, frameIndex: runtime.getState().frameIndex, status: runtime.getState().status };
  });
  const waitForApplied = (frameIndex) => page.waitForFunction((index) => {
    const state = window.CodeXRProjectEvolutionRuntime.getState();
    return state.frameIndex === index && state.appliedFrameIndex === index;
  }, frameIndex, { timeout: 20000 });

  let state = await anomalyState();
  assert.equal(state.count, manifest.anomalies.length);
  assert.deepEqual(state.frames, [ANOMALY_FRAME]);
  assert.deepEqual(state.highlightedFiles, [], 'frame 1 has no anomaly, so nothing is highlighted');
  assert.equal(state.beacons, 0);

  assert.equal(await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.nextAnomaly()), true);
  await waitForApplied(ANOMALY_FRAME);
  await page.waitForTimeout(800);
  state = await anomalyState();
  assert.ok(state.atFrame.includes('file-growth'));
  assert.ok(state.highlightedFiles.includes(GROWN_FILE), `the grown file is highlighted: ${state.highlightedFiles.join(', ')}`);
  assert.ok(state.highlightedFiles.some((name) => name.startsWith('pkg1/generated/')), 'the new files are highlighted');
  assert.equal(state.beacons, state.highlightedFiles.length, 'one beacon per highlighted building');
  assert.equal(state.outlines, state.highlightedFiles.length, 'one outline per highlighted building');
  await page.screenshot({ path: path.join(screenshotRoot, 'anomaly-frame.png') });

  assert.equal(await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.nextAnomaly()), false);
  assert.match((await anomalyState()).status, /No later anomaly/);

  await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.seek(7));
  await waitForApplied(7);
  state = await anomalyState();
  assert.deepEqual(state.highlightedFiles, [], 'leaving the anomaly frame removes the highlight');
  assert.equal(state.beacons + state.outlines, 0);

  assert.equal(await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.previousAnomaly()), true);
  await waitForApplied(ANOMALY_FRAME);
  await page.waitForTimeout(800);
  state = await anomalyState();
  assert.ok(state.highlightedFiles.includes(GROWN_FILE), 'jumping back restores the highlight');
  assert.match(state.status, new RegExp(`^F${ANOMALY_FRAME + 1} `), 'the jump describes the anomaly on the status line');

  // #635: a row of the anomaly list jumps to the frame and flies the desktop
  // camera to the responsible buildings (the centroid of their boxes).
  await page.evaluate(() => window.CodeXRProjectEvolutionRuntime.seek(7));
  await waitForApplied(7);
  // #757: the description belonged to that frame and goes with it.
  assert.doesNotMatch((await anomalyState()).status, new RegExp(`^F${ANOMALY_FRAME + 1} `), 'no anomaly text under another frame');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(screenshotRoot, 'anomaly-fly-before.png') });
  const flightsBefore = (await readFlight(page)).flights;
  // The row's click handler is focusAnomaly(row's anomaly); this page runs
  // without the controller panel, so the first row is picked by its rank.
  await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('[data-codexr-role="project-evolution anomaly-row"]'))
      .find((el) => String(el.getAttribute('visible')) !== 'false');
    if (row) { row.emit('click'); } else { void window.CodeXRProjectEvolutionRuntime.focusAnomaly(0); }
  });
  await waitForApplied(ANOMALY_FRAME);
  const landed = await waitForFlightEnd(page, flightsBefore, 15000);
  assertFramed(landed, 'anomaly list row');
  state = await anomalyState();
  assert.equal(state.lastFlight.flown, true);
  assert.ok(state.lastFlight.files >= 2, `it frames every responsible building (${state.lastFlight.files})`);
  const centroid = await page.evaluate((files) => {
    const THREE = window.AFRAME.THREE;
    const box = new THREE.Box3();
    const wanted = new Set(files);
    const seen = new Set();
    document.getElementById('codexrProjectEvolutionChart').querySelectorAll('*').forEach((el) => {
      const file = el.babiaRawData?.filePath;
      const mesh = el.getObject3D?.('mesh');
      if (file && wanted.has(file) && mesh && !seen.has(file)) { seen.add(file); box.expandByObject(mesh); }
    });
    const c = box.getCenter(new THREE.Vector3());
    return { x: c.x, y: c.y, z: c.z };
  }, manifest.anomalies.flatMap((anomaly) => anomaly.files || []));
  assert.ok(Math.hypot(landed.target.x - centroid.x, landed.target.y - centroid.y, landed.target.z - centroid.z) < 0.05,
    'the flight aims at the centroid of the responsible buildings');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(screenshotRoot, 'anomaly-fly-after.png') });
  await assertHandBack(page, () => page.evaluate((file) => window.CodeXRProjectEvolutionRuntime.flyToFiles([file]), GROWN_FILE), 'evolution flyToFiles');
  await page.close();
}

async function main() {
  const serveOnly = process.argv.includes('--serve');
  const portArg = process.argv.find((arg) => arg.startsWith('--port='));
  const requestedPort = portArg ? Number(portArg.slice('--port='.length)) || 0 : 0;
  require('../manual/buildAssembledRuntimes.cjs').buildAssembledRuntimes();
  assert.match(fs.readFileSync(harnessPath, 'utf8'), /CodeXRProjectEvolutionHarness/);
  assert.match(fs.readFileSync(harnessPath, 'utf8'), /project-evolution-apply-frame/);
  writeFixtureFiles();
  const server = createServer();
  const port = await listen(server, requestedPort);
  const harnessUrl = `http://127.0.0.1:${port}/test/manual/project-evolution-playback-harness.html?bust=${Date.now()}`;
  fs.writeFileSync(path.join(outputRoot, 'server-url.txt'), `${harnessUrl}\n`, 'utf8');
  try {
    await validateBridge(port);
    if (serveOnly) {
      console.log(`[project-evolution-harness] serving ${harnessUrl}`);
      await new Promise((resolve) => {
        process.on('SIGINT', resolve);
        process.on('SIGTERM', resolve);
      });
      return;
    }
    await runPlaywrightIfAvailable(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
