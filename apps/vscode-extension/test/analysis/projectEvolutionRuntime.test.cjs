const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const runtimeSource = readAssembledRuntime('project-evolution', 'projectEvolutionRuntime.js');

function loadRuntime(config = null, mappingUi = undefined) {
    const document = {
        readyState: 'loading',
        addEventListener() {},
        getElementById(id) {
            if (id === 'codexr-tooling-config-xr-mapping-ui' && config) {
                return { textContent: JSON.stringify(config) };
            }
            return null;
        },
    };
    const sandbox = {
        window: null,
        document,
        console,
        Date: { now: () => 123456789 },
        setTimeout() {
            return 1;
        },
        clearTimeout() {},
        encodeURIComponent,
    };
    sandbox.window = sandbox;
    sandbox.CodeXRMappingUiRuntime = mappingUi;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'projectEvolutionRuntime.js' });
    return sandbox.CodeXRProjectEvolutionRuntime;
}

test('project evolution owns one declarative datasource and a direct tree-chart root', () => {
    assert.doesNotMatch(runtimeSource, /function createEvolutionFrameRoot\(frame\)/);
    assert.doesNotMatch(runtimeSource, /id: 'codexrProjectEvolutionFrameRoot'/);
    assert.doesNotMatch(runtimeSource, /codexrProjectEvolutionPlaybackRoot/);
    assert.doesNotMatch(runtimeSource, /releaseEvolutionFrameSurface/);
    assert.doesNotMatch(runtimeSource, /codexrProjectEvolutionChartSurface/);
    assert.doesNotMatch(runtimeSource, /function buildEvolutionChartSurface/);
    assert.doesNotMatch(runtimeSource, /evolutionCharts\.js/);
    assert.doesNotMatch(runtimeSource, /bridgeAndPlayback\.js/);
    assert.match(runtimeSource, /function ensureEvolutionRoot\(frame\)/);
    assert.match(runtimeSource, /id: 'codexrProjectEvolutionRoot'/);
    assert.match(runtimeSource, /function ensureDeclarativeEvolutionPipeline\(frame, frameUrl, viewGeneration\)/);
    assert.match(runtimeSource, /releaseChartEntity\?\.\(refs\.evolutionChart\)/);
    assert.match(runtimeSource, /function ensureEvolutionDataSource\(frameUrl\)/);
    assert.match(runtimeSource, /EVOLUTION_DATA_ID = 'codexrProjectEvolutionData'/);
    assert.match(runtimeSource, /scene\.appendChild\(refs\.evolutionDataSource\)/);
    assert.match(runtimeSource, /function ensureEvolutionTreeBuilder\(rootEl\)/);
    assert.match(runtimeSource, /EVOLUTION_TREE_ID = 'codexrProjectEvolutionTree'/);
    assert.match(runtimeSource, /buildDeclarativeTreeEntity\?\.\(\{/);
    assert.match(runtimeSource, /rootEl\.insertBefore\?\.\(refs\.evolutionTreeBuilder, rootEl\.firstChild \|\| null\)/);
    assert.match(runtimeSource, /EVOLUTION_CHART_ID = 'codexrProjectEvolutionChart'/);
    assert.match(runtimeSource, /buildDeclarativeChartEntity\?\.\(/);
    assert.match(runtimeSource, /rootEl\.appendChild\(nextChart\)/);
    assert.match(runtimeSource, /function refreshEvolutionDataSource\(frameUrl\)/);
    assert.match(runtimeSource, /serializeEvolutionComponentData\(\{ url: frameUrl \}\)/);
    assert.doesNotMatch(runtimeSource, /setAttribute\('babia-queryjson', 'url'/);
    assert.doesNotMatch(runtimeSource, /setAttribute\(pipeline\.componentName, data\)/);
    assert.doesNotMatch(runtimeSource, /emit\('data-loaded'/);
    assert.match(runtimeSource, /function waitForComponent\(element, componentName, timeoutMs\)/);
    assert.match(runtimeSource, /await waitForComponent\(dataSource, 'babia-queryjson', PIPELINE_COMPONENT_TIMEOUT_MS\)/);
    assert.match(runtimeSource, /await waitForComponent\(treeBuilder, EVOLUTION_TREE_COMPONENT, PIPELINE_COMPONENT_TIMEOUT_MS\)/);
    assert.match(runtimeSource, /await waitForComponent\(chart, componentName, PIPELINE_COMPONENT_TIMEOUT_MS\)/);
    assert.match(runtimeSource, /var PIPELINE_COMPONENT_TIMEOUT_MS = 4000/);
    // LIFECYCLE-4: a half-built pipeline is torn down whole, never left as a
    // root without a chart.
    assert.equal((runtimeSource.match(/return failEvolutionPipeline\(/g) || []).length, 3);
    assert.match(runtimeSource, /function failEvolutionPipeline\(message, viewGeneration\) \{[\s\S]{0,200}releaseEvolutionVisualization\(\);/);
    assert.match(runtimeSource, /configureDeclarativeChartEntity\?\.\(/);
    // The git-ref-picker runtime is presentation chrome: every describeSource
    // use goes through the guarded helper, so a missing picker can no longer
    // throw inside play() and freeze the movie with `playing` stuck on.
    assert.match(runtimeSource, /function describeSourceSafe\(source\)/);
    assert.doesNotMatch(runtimeSource, /root\.CodeXRGitRefPickerRuntime\.describeSource\(/);
    // Shared boats tree contract (generator-injected config): the movie splits
    // the same filePath the normal analysis splits — the service rebuilds it
    // against the ORIGINAL target so temp copies never shape the quarters.
    assert.match(runtimeSource, /function evolutionTreeField\(targetType\)/);
    assert.match(runtimeSource, /getChartBaseConfig\?\.\(\)\?\.treeFields/);
    assert.match(runtimeSource, /treeFields\?\.directory \|\| 'filePath'/);
    assert.doesNotMatch(runtimeSource, /targetType === 'directory' \? 'filePath'/);
    assert.match(runtimeSource, /function applyBridgeFrameToChart\(frame, appliedBridgeUrl\)/);
    assert.match(runtimeSource, /return isHierarchicalBoatsChart\(chartId\) \? EVOLUTION_TREE_ID : EVOLUTION_DATA_ID/);
    assert.match(runtimeSource, /beginEvolutionDataTransition\('project-evolution-frame'\)/);
    assert.match(runtimeSource, /finishEvolutionDataTransition\('project-evolution-frame'\)/);
    assert.match(runtimeSource, /waitForEvolutionChartAnimation/);
    assert.doesNotMatch(runtimeSource, /scheduleFrameRenormalization/);
    assert.match(runtimeSource, /project-evolution-apply-frame/);
    assert.match(runtimeSource, /project-evolution-frame-applied/);
    assert.match(runtimeSource, /requestId: requestId/);
    assert.match(runtimeSource, /project-evolution-frame-apply-superseded/);
    assert.match(runtimeSource, /Project evolution frame could not be applied/);
});

test('project evolution namespaces stable boats identities away from other analyses', () => {
    const runtime = loadRuntime();
    const payload = [
        {
            name: 'repo',
            uid: 'repo',
            children: [{
                name: 'src',
                uid: 'repo/src',
                children: [
                    { name: 'a.js', uid: 'repo/src/a.js', totalLines: 10 },
                    { name: 'b.js', uid: 'repo/src/b.js', totalLines: 20 },
                ],
            }],
        },
    ];
    const first = runtime.__testing.namespaceEvolutionTreeNodes(payload, 'project-evolution');
    const second = runtime.__testing.namespaceEvolutionTreeNodes(payload, 'project-evolution');
    const collectUids = (nodes) => nodes.flatMap((node) => [
        node.uid,
        ...collectUids(Array.isArray(node.children) ? node.children : []),
    ]);

    const firstUids = collectUids(first);
    assert.deepEqual(firstUids, collectUids(second));
    assert.equal(firstUids.length, 4);
    assert.ok(firstUids.every((uid) => uid.startsWith('project-evolution:')));
    assert.doesNotMatch(runtimeSource, /function buildEvolutionVisualPayload/);
    assert.doesNotMatch(runtimeSource, /fetch\(frame\.url\)/);
    assert.doesNotMatch(runtimeSource, /data\.data = JSON\.stringify/);
    assert.match(runtimeSource, /buffer\.__codexrEvolutionNamespace = MODE/);
});

test('project evolution frame URL is the frame\'s own file, cache-busted (EVO-5)', () => {
    const runtime = loadRuntime();

    const url = runtime.__testing.frameUrlWithCache({
        index: 3,
        url: '/evolution/revision-3/data4.json',
    }, '/evolution/revision-3/data.json');

    assert.match(url, /^\/evolution\/revision-3\/data4\.json\?/);
    assert.match(url, /revision=/);
    assert.match(url, /frame=4/);
    assert.match(url, /t=123456789/);
});

test('project evolution merges chart defaults with live mappings for the active chart', () => {
    const runtime = loadRuntime({
        chartId: 'boats',
        defaultMappingsByChart: {
            boats: { area: 'functionCount', height: 'totalLines', color: 'cyclomaticComplexityNumber' },
        },
    });

    const mapping = runtime.__testing.getActiveMappingForChart('boats');

    assert.deepEqual(JSON.parse(JSON.stringify(mapping)), {
        area: 'functionCount',
        height: 'totalLines',
        color: 'cyclomaticComplexityNumber',
    });
});

test('project evolution treats only the two cities as hierarchical charts', () => {
    const runtime = loadRuntime();

    assert.equal(runtime.__testing.isHierarchicalBoatsChart('boats', 'babia-boats'), true);
    assert.equal(runtime.__testing.isHierarchicalBoatsChart('city'), true);
    assert.equal(runtime.__testing.isHierarchicalBoatsChart('', 'codexr-code-city'), true);
    assert.equal(runtime.__testing.isHierarchicalBoatsChart('bars', 'babia-bars'), false);
    assert.equal(runtime.__testing.isHierarchicalBoatsChart('codexr-boats', 'codexr-boats'), false);
    assert.equal(runtime.__testing.isHierarchicalBoatsChart('bars', 'babia-bars'), false);
});

// Fake entity good enough for buildEvolutionChart: attribute bag + the
// getAttributeNames/getAttribute pair it copies decoration through.
function createSceneChart(attributes) {
    const bag = Object.assign({}, attributes);
    return {
        getAttributeNames() { return Object.keys(bag); },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(bag, name) ? bag[name] : null; },
        setAttribute(name, value) { bag[name] = value; },
        hasAttribute(name) { return Object.prototype.hasOwnProperty.call(bag, name); },
    };
}

function loadRuntimeWithSceneChart(sceneChart, config) {
    const created = [];
    const document = {
        readyState: 'loading',
        addEventListener() {},
        getElementById(id) {
            if (id === 'codexr-tooling-config-xr-mapping-ui' && config) {
                return { textContent: JSON.stringify(config) };
            }
            return null;
        },
        querySelector() { return sceneChart; },
        querySelectorAll() { return [sceneChart]; },
        createElement() {
            const element = createSceneChart({});
            created.push(element);
            return element;
        },
    };
    const sandbox = {
        window: null,
        document,
        console,
        Date: { now: () => 123456789 },
        setTimeout() { return 1; },
        clearTimeout() {},
        encodeURIComponent,
        // The canonical presentation profile, reached exactly as the runtime
        // reaches it in a real scene.
        CodeXRMappingUiRuntime: {
            getChartPresentation(chartId) {
                return {
                    rotation: chartId === 'pie' || chartId === 'donut' ? '90 0 0' : '0 0 0',
                    initialScale: chartId === 'boats' ? '0.01 0.05 0.01' : '1.5 1.5 1.5',
                };
            },
            buildDeclarativeChartEntity(options) {
                const chart = createSceneChart({});
                const componentByChart = {
                    boats: 'babia-boats',
                    donut: 'babia-doughnut',
                };
                chart.setAttribute('id', options.entityId);
                chart.setAttribute('data-codexr-active-chart-id', options.chartId);
                chart.setAttribute(
                    componentByChart[options.chartId],
                    `from: ${options.sourceId}`,
                );
                const presentation = this.getChartPresentation(options.chartId);
                chart.setAttribute('rotation', presentation.rotation);
                chart.setAttribute('scale', presentation.initialScale);
                return chart;
            },
        },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'projectEvolutionRuntime.js' });
    return { runtime: sandbox.CodeXRProjectEvolutionRuntime, created };
}

test('the movie chart is built declaratively without reading the parked scene chart', () => {
    // The scene had been switched to donut: rotated 90°, wearing
    // babia-doughnut. The movie borrows DECORATION from it, and borrowing
    // those two turned the boats movie into a rotated doughnut.
    const sceneChart = createSceneChart({
        'babia-doughnut': { from: 'data', key: 'fileName', size: 'functionCount' },
        'data-codexr-active-chart-id': 'donut',
        rotation: '90 0 0',
        'babia-queryjson': 'url: ./data.json',
    });
    const { runtime } = loadRuntimeWithSceneChart(sceneChart, { chartId: 'donut' });

    const movieChart = runtime.__testing.buildEvolutionChart('boats');

    assert.ok(movieChart);
    assert.equal(movieChart.getAttribute('rotation'), '0 0 0', 'boats stands upright in the movie');
    assert.equal(movieChart.getAttribute('babia-doughnut'), null, 'no foreign chart component rides along');
    assert.equal(movieChart.getAttribute('data-codexr-project-evolution-chart-id'), 'boats');
    // Decoration still travels — that is the whole point of the style source.
    assert.equal(movieChart.getAttribute('babia-boats'), 'from: codexrProjectEvolutionTree');
    assert.equal(movieChart.getAttribute('scale'), '0.01 0.05 0.01');

    // And a movie that IS circular gets the profile rotation, not a default.
    const circular = runtime.__testing.buildEvolutionChart('donut');
    assert.equal(circular.getAttribute('rotation'), '90 0 0');
    assert.equal(circular.getAttribute('babia-boats'), null);
    assert.equal(circular.getAttribute('babia-doughnut'), 'from: codexrProjectEvolutionData');
    assert.doesNotMatch(runtimeSource, /getChartStyleSource/);
});

test('the city is the identity chart of the movie whatever the scene was generated with', () => {
    // A pie scene used to open the movie as a pie. The movie resolves its own
    // default from the available charts, and only falls back to the scene's
    // chart when the scene has no city template at all.
    const pieScene = loadRuntime({
        chartId: 'pie',
        availableCharts: [{ id: 'pie' }, { id: 'bars' }, { id: 'boats' }, { id: 'city' }],
    });
    assert.equal(pieScene.__testing.getDefaultChartId(), 'city');

    // The other city, chosen for the scene, is a city too.
    const boatsScene = loadRuntime({ chartId: 'boats', availableCharts: [{ id: 'boats' }, { id: 'city' }] });
    assert.equal(boatsScene.__testing.getDefaultChartId(), 'boats');
    assert.equal(boatsScene.__testing.getActiveChartId(), 'boats', 'the movie opens with it');

    const citylessScene = loadRuntime({
        chartId: 'bars',
        availableCharts: [{ id: 'pie' }, { id: 'bars' }],
    });
    assert.equal(citylessScene.__testing.getDefaultChartId(), 'bars');
});

test('frames rely on Babia morphing without mutating its internal state', () => {
    assert.doesNotMatch(runtimeSource, /resetChartRedrawState/);
    assert.match(runtimeSource, /function captureEvolutionChartTransition/);
    assert.match(runtimeSource, /component\.figures !== previousTransition\.figures/);
    assert.match(runtimeSource, /component\.figures_old !== previousTransition\.figuresOld/);
    assert.doesNotMatch(runtimeSource, /component\.figures\s*=/);
    assert.doesNotMatch(runtimeSource, /component\.figures_old\s*=/);
    assert.match(runtimeSource, /var pipeline = await ensureDeclarativeEvolutionPipeline\(/);
    assert.match(runtimeSource, /var refreshGeneration = pipeline\.dataSourceCreated/);
    assert.match(runtimeSource, /await waitForEvolutionChartAnimation/);
    assert.doesNotMatch(
        runtimeSource,
        /function applyBridgeFrameToChart[\s\S]*?releaseEvolutionChart\(\)/,
    );
});

test('suggested auto order tolerates never-loaded references (dependency-start regression)', () => {
    const runtime = loadRuntime();

    // references stays null until the server answers. stop() renders during
    // deactivate/disposeView, so this path runs for a mode that was never
    // opened — a throw here used to reject the whole selection transition
    // and silently kill the dependency-graph start handshake.
    assert.deepEqual(JSON.parse(JSON.stringify(runtime.__testing.getSuggestedAutoOrderById())), {});
});

// ── Self-contained exports: play from the pre-generated frame files ─────────

function loadRuntimeWithClient(clientStub) {
    const document = {
        readyState: 'loading',
        addEventListener() {},
        getElementById() { return null; },
    };
    const sandbox = {
        window: null,
        document,
        console,
        Date: { now: () => 123456789 },
        setTimeout() { return 1; },
        clearTimeout() {},
        encodeURIComponent,
        CodeXRCollaborationRuntime: {
            getClient() { return clientStub; },
        },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'projectEvolutionRuntime.js' });
    return sandbox.CodeXRProjectEvolutionRuntime;
}

test('every frame plays from its own file, online and offline (EVO-5)', () => {
    const frame = { index: 3, url: '/evolution/revision-3/data4.json' };
    const appliedBridgeUrl = '/evolution/revision-3/data.json';

    // Online: the frame's own immutable file wins over the old shared bridge,
    // which raced between players seeking at once.
    const online = loadRuntimeWithClient({ isOfflineExport: () => false, sendMessage: () => true });
    const onlineUrl = online.__testing.frameUrlWithCache(frame, appliedBridgeUrl);
    assert.match(onlineUrl, /^\/evolution\/revision-3\/data4\.json\?/);
    // A 1.2.0 movie whose frames carry no url still falls back to the bridge.
    const legacyUrl = online.__testing.frameUrlWithCache({ index: 3 }, appliedBridgeUrl);
    assert.match(legacyUrl, /^\/evolution\/revision-3\/data\.json\?/);

    // Offline: the same call must point at the frame's own pre-generated file,
    // because no server exists to swap the bridge content.
    const offline = loadRuntimeWithClient({ isOfflineExport: () => true, sendMessage: () => true });
    const offlineUrl = offline.__testing.frameUrlWithCache(frame, appliedBridgeUrl);
    assert.match(offlineUrl, /^\/evolution\/revision-3\/data4\.json\?/);
    assert.match(offlineUrl, /frame=4/);
});

test('offline export never sends playback or lifecycle messages to a server', () => {
    // requestBridgeFrame resolves immediately (empty bridge URL) before any
    // sendMessage: no timeout, no pending apply.
    assert.match(runtimeSource, /isOfflineExport\?\.\(\)[\s\S]{0,220}bridgeUrl: ''/);
    const offlineResolve = runtimeSource.indexOf("bridgeUrl: ''");
    const applyFrameSend = runtimeSource.indexOf("'project-evolution-apply-frame'");
    assert.ok(offlineResolve > -1 && applyFrameSend > -1 && offlineResolve < applyFrameSend,
        'the offline resolution must run before the frame-apply send');

    // References, generation and clearing are server work: offline they turn
    // into plain notices instead of dead requests (Clear would even wipe the
    // exported replay through its local fallback).
    assert.match(runtimeSource, /play, pause and seek work here/);
    assert.match(runtimeSource, /a new movie needs the live Code-XR session/);
    assert.match(runtimeSource, /replay-only: it cannot be cleared or regenerated here/);
    const clearGuard = runtimeSource.indexOf('replay-only: it cannot be cleared or regenerated here');
    const clearSend = runtimeSource.indexOf("'project-evolution-clear'");
    assert.ok(clearGuard > -1 && clearSend > -1 && clearGuard < clearSend,
        'the offline guard must run before the clear request');
});

// ── Passive-entity contract: mode data must never steal the table ───────────
// The authoritative `analysis-view` entity (or an explicit user action) is the
// only thing allowed to change the active mode. A movie snapshot arriving
// while the user is in another mode is stored, nothing more — the hijack this
// pins down is exactly what made exported copies (and room-snapshot replays)
// land on project evolution regardless of the mode the user left active.

function loadRuntimeForModeContract(activeMode) {
    const transitions = [];
    const sent = [];
    const document = {
        readyState: 'loading',
        addEventListener() {},
        getElementById() { return null; },
    };
    const sandbox = {
        window: null,
        document,
        console,
        Date: { now: () => 123456789 },
        setTimeout() { return 1; },
        clearTimeout() {},
        encodeURIComponent,
        CodeXRCollaborationRuntime: {
            getClient() {
                return {
                    sendMessage(type, payload) { sent.push([type, payload]); return true; },
                };
            },
        },
        CodeXRAnalysisModeRuntime: {
            getState() { return { mode: activeMode, transitioning: false, requestedMode: null }; },
            changeAnalysis(mode, options) {
                transitions.push([mode, options?.reason]);
                return Promise.resolve(true);
            },
        },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'projectEvolutionRuntime.js' });
    return { runtime: sandbox.CodeXRProjectEvolutionRuntime, transitions, sent };
}

test('a movie snapshot received while in ANOTHER mode is stored passively', () => {
    const { runtime, transitions, sent } = loadRuntimeForModeContract('single');

    runtime.__testing.applySharedState({
        entityKind: 'project-evolution',
        entityId: 'main',
        mode: 'project-evolution',
        result: { revision: 1, frames: [{ index: 0, url: '/evolution/revision-1/data1.json' }] },
    });

    assert.deepEqual(transitions, [], 'no transition may fire from a passive snapshot');
    assert.equal(sent.some(([type]) => type === 'analysis-mode-activate'), false,
        'a passive snapshot must not push the room into evolution mode either');
    assert.equal(runtime.getState().result.revision, 1, 'the result must still be stored for later activation');
});

test('a movie snapshot received while ALREADY in evolution reroutes to the movie view', () => {
    const { runtime, transitions } = loadRuntimeForModeContract('project-evolution');

    runtime.__testing.applySharedState({
        entityKind: 'project-evolution',
        entityId: 'main',
        mode: 'project-evolution',
        result: { revision: 2, frames: [{ index: 0, url: '/evolution/revision-2/data1.json' }] },
    });

    assert.equal(transitions.length, 1, 'the requester (already in evolution) must land on the movie');
    assert.deepEqual(transitions[0], ['project-evolution', 'project-evolution-ready']);
});

// == Offline movie generation from exported git payloads ==

function buildOfflineGitDataFixture() {
    const day = 24 * 60 * 60;
    const commit = function (n, extras) {
        return Object.assign({
            id: 'commit:c' + n,
            kind: 'gitRef',
            refType: 'commit',
            commitSha: 'sha' + n,
            label: 'c' + n,
            date: '',
            timestamp: 1600000000 + n * day,
            revisionType: 'commit',
            payloadUrl: './git-revisions/sha' + n + '.json',
            itemCount: n + 1,
        }, extras || {});
    };
    const sources = [{
        id: 'working-copy', kind: 'workingCopy', label: 'Working copy',
        payloadUrl: './git-revisions/working-copy.json', itemCount: 9,
    }];
    for (let n = 0; n < 10; n += 1) {
        sources.push(commit(n, n === 5 ? { revisionType: 'merge' } : {}));
    }
    return {
        references: {
            targetRelativePath: '', workingTreeDirty: false, activeBranch: 'main', pageSize: 5, sources,
        },
        timelineSourceIds: sources
            .filter((source) => source.kind === 'gitRef')
            .map((source) => source.id)
            .concat(['working-copy']),
        suggestedSourceIds: ['commit:c0', 'commit:c5', 'working-copy'],
        maxFrames: 3,
        workingCopyPayloadUrl: './git-revisions/working-copy.json',
        analyzedRevisionCount: 11,
    };
}

function loadRuntimeWithOfflineGitData(gitData) {
    const pickerApi = require(path.join(
        projectRoot, 'templates', 'components', 'common', 'codexrGitRefPickerRuntime.js',
    ));
    const document = {
        readyState: 'loading',
        addEventListener() {},
        getElementById() { return null; },
    };
    const sandbox = {
        window: null,
        document,
        console,
        Date: { now: () => 123456789 },
        setTimeout() { return 1; },
        clearTimeout() {},
        encodeURIComponent,
        CodeXRGitRefPickerRuntime: pickerApi,
        CodeXRCollaborationRuntime: {
            getClient() {
                return {
                    isOfflineExport: () => true,
                    getOfflineExportManifest: () => ({ kind: 'codexr-export', gitData }),
                    sendMessage: () => false,
                };
            },
        },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'projectEvolutionRuntime.js' });
    return sandbox.CodeXRProjectEvolutionRuntime;
}

test('offline auto movies use the shipped suggestion at the default frame budget', () => {
    const gitData = buildOfflineGitDataFixture();
    const runtime = loadRuntimeWithOfflineGitData(gitData);

    const frames = runtime.__testing.buildOfflineFrames(gitData, 'auto', { maxFrames: 3 });
    assert.deepEqual(frames.map((frame) => frame.source.id), ['commit:c0', 'commit:c5', 'working-copy']);
    assert.deepEqual(frames.map((frame) => frame.index), [0, 1, 2]);
    assert.equal(frames[2].url, './git-revisions/working-copy.json');
    assert.equal(frames[0].itemCount, 1);

    const resampled = runtime.__testing.buildOfflineFrames(gitData, 'auto', { maxFrames: 5 });
    assert.equal(resampled.length, 5);
    assert.equal(resampled[0].source.id, 'commit:c0');
    assert.equal(resampled[resampled.length - 1].source.id, 'working-copy');
    assert.ok(
        resampled.some((frame) => frame.source.id === 'commit:c5'),
        'the merge milestone should be picked',
    );
});

test('offline range slices the timeline inclusively; manual keeps chronological order', () => {
    const gitData = buildOfflineGitDataFixture();
    const runtime = loadRuntimeWithOfflineGitData(gitData);

    const range = runtime.__testing.buildOfflineFrames(gitData, 'range', {
        maxFrames: 96, startSourceId: 'commit:c2', endSourceId: 'commit:c4',
    });
    assert.deepEqual(range.map((frame) => frame.source.id), ['commit:c2', 'commit:c3', 'commit:c4']);

    const manual = runtime.__testing.buildOfflineFrames(gitData, 'manual', {
        maxFrames: 96, sourceIds: ['commit:c7', 'commit:c1', 'working-copy'],
    });
    assert.deepEqual(manual.map((frame) => frame.source.id), ['commit:c1', 'commit:c7', 'working-copy']);
    assert.deepEqual(manual.map((frame) => frame.url), [
        './git-revisions/sha1.json', './git-revisions/sha7.json', './git-revisions/working-copy.json',
    ]);
});

test('offline movies discard zero-item sources and compact their frame indices', () => {
    const gitData = buildOfflineGitDataFixture();
    const empty = gitData.references.sources.find((source) => source.id === 'commit:c5');
    empty.itemCount = 0;
    const runtime = loadRuntimeWithOfflineGitData(gitData);

    const frames = runtime.__testing.buildOfflineFrames(gitData, 'manual', {
        maxFrames: 96,
        sourceIds: ['commit:c1', 'commit:c5', 'commit:c7'],
    });
    assert.deepEqual(frames.map((frame) => frame.source.id), ['commit:c1', 'commit:c7']);
    assert.deepEqual(frames.map((frame) => frame.index), [0, 1]);
    const references = runtime.__testing.synthesizeOfflineEvolutionReferences(gitData);
    assert.equal(references.sources.some((source) => source.id === 'commit:c5'), false);
});

test('offline generation is wired through the panel, and the no-git replay path survives', () => {
    assert.match(runtimeSource, /synthesizeOfflineEvolutionReferences\(offlineGitData\)/);
    assert.match(runtimeSource, /startOfflineTimeline\(\)/);
    assert.match(runtimeSource, /exported revisions \(Auto, Range or Manual\)/);
    assert.match(runtimeSource, /replays the movie generated before export/);
    assert.match(runtimeSource, /replay-only: it cannot be cleared or regenerated here/);
});

test('S10: progress only grows, Play at the end restarts, replays keep the frame, picks past the limit are refused', () => {
    // EVO-14: the bar shows revisions FINISHED and never goes back.
    assert.match(runtimeSource, /state\.generationCompleted = Math\.min\(count, Math\.max\(state\.generationCompleted \|\| 0, reported\)\)/);
    assert.match(runtimeSource, /'Analyzed ' \+ done \+ ' \/ ' \+ count \+ ' revisions'/);
    assert.doesNotMatch(runtimeSource, /'Generating frame ' \+/);
    // EVO-15: Play on the last frame starts over; a speed change never
    // restarts the chain under a seek; a replay of the same movie keeps the
    // frame instead of jumping to frame 1.
    assert.match(runtimeSource, /if \(state\.frameIndex >= state\.result\.frames\.length - 1\) \{\s*var generation = state\.playbackGeneration;\s*void seek\(0\)/);
    assert.match(runtimeSource, /if \(state\.playing && !state\.seekInFlight\) \{/);
    assert.match(runtimeSource, /state\.seekInFlight \+= 1;[\s\S]{0,120}finally \{\s*state\.seekInFlight = Math\.max\(0, state\.seekInFlight - 1\);/);
    assert.match(runtimeSource, /if \(!sameMovie\) \{\s*state\.frameIndex = 0;/);
    assert.match(runtimeSource, /return seek\(state\.frameIndex\);/);
    // EVO-1: a shared movie arriving ends the "generating" state too.
    assert.match(runtimeSource, /state\.jobRunning = false;\s*state\.generating = false;\s*renderGenerationProgress\(\{ state: 'idle' \}\);\s*\/\/ A replay/);
    // EVO-13: the limit is said when the user picks past it.
    assert.match(runtimeSource, /'A manual movie has at most ' \+ limit \+ ' frames\. Remove one to add another\.'/);
});

test('S10: a frame applied by another participant loads that frame\'s own file', () => {
    assert.match(runtimeSource, /applyBridgeFrameToChart\(frames\[state\.frameIndex\], payload\.frameUrl \|\| payload\.bridgeUrl, viewGeneration\)/);
    assert.match(runtimeSource, /applied\.frameUrl \|\| applied\.bridgeUrl,/);
});

// == Anomaly markers (#622) ==

test('the runtime draws the host anomalies and never detects its own', () => {
    // One algorithm, on the host: the runtime has no statistics of its own.
    assert.doesNotMatch(runtimeSource, /robustScale|median|zScore/);
    assert.match(runtimeSource, /Array\.isArray\(state\.result\?\.anomalies\)/);
});

test('anomalies off the movie or of an unknown kind are ignored; jumps report the ends', async () => {
    const { runtime } = loadRuntimeForModeContract('single');
    const frames = [0, 1, 2, 3, 4].map((index) => ({ index, url: `/evolution/revision-1/data${index + 1}.json` }));
    runtime.__testing.applySharedState({
        entityKind: 'project-evolution',
        entityId: 'main',
        mode: 'project-evolution',
        result: {
            revision: 1,
            frames,
            anomalies: [
                { frameIndex: 3, kind: 'churn-burst', severity: 9, files: ['/r/a.ts'], explanation: '+900 LOC' },
                { frameIndex: 3, kind: 'complexity-spike', severity: 4, files: ['/r/a.ts'], explanation: 'CC +40' },
                { frameIndex: 1, kind: 'mass-delete', severity: 5, files: [], explanation: '12 files deleted' },
                { frameIndex: 9, kind: 'churn-burst', severity: 5, files: [], explanation: 'off the movie' },
                { frameIndex: 2, kind: 'made-up', severity: 5, files: [], explanation: 'unknown kind' },
            ],
        },
    });
    const anomalies = runtime.getAnomalyState();
    assert.equal(anomalies.count, 3);
    assert.deepEqual(anomalies.frames, [1, 3]);
    assert.deepEqual(anomalies.atFrame, [], 'frame 1 of the movie (index 0) carries none');
    assert.equal(await runtime.previousAnomaly(), false);
    assert.match(runtime.getState().status, /No earlier anomaly/);
});

test('the sparkline bars stop under their "Files per frame" label instead of running through it', () => {
    // The label sits over the first bar; at a 0.32 maximum the bars of a
    // steady project reached y 0.2 and the label was drawn across frame 1.
    const label = runtimeSource.match(/smallText\('Files per frame', \(-TIMELINE_WIDTH \/ 2\) \+ ' (-?[\d.]+) /);
    const tallest = runtimeSource.match(/var maxHeight = ([\d.]+);/);
    assert.ok(label && tallest, 'the sparkline label and bar maximum are where this test reads them');
    const baseY = Number(runtimeSource.match(/\+ ' ' \+ \((-[\d.]+) \+ \(height \/ 2\)\)/)?.[1]);
    assert.ok(Number.isFinite(baseY), 'the bar base is where this test reads it');
    assert.ok(baseY + Number(tallest[1]) <= Number(label[1]) - 0.06,
        `tallest bar top ${baseY + Number(tallest[1])} clears the label at ${label[1]}`);
});

// MOD-7: a click on the timeline strip without an intersection point (a
// synthetic click, or one routed by keyboard/voice) has no x to seek to. It
// used to read as x = 0 and jump to the middle frame.
test('a timeline click without an intersection point seeks nowhere', () => {
    const { timelineClickFrame } = loadRuntime().__testing;
    // A strip whose local frame equals the world frame.
    const strip = { object3D: { worldToLocal: (point) => point } };
    const at = (x) => ({ detail: { intersection: { point: { x, y: 0, z: 0, clone() { return { x: this.x, y: this.y, z: this.z }; } } } } });
    assert.equal(timelineClickFrame({}, strip, 5.4, 10), null);
    assert.equal(timelineClickFrame({ detail: {} }, strip, 5.4, 10), null);
    assert.equal(timelineClickFrame({ detail: { intersection: null } }, strip, 5.4, 10), null);
    assert.equal(timelineClickFrame(at(0), { object3D: null }, 5.4, 10), null);
    assert.equal(timelineClickFrame(at(0), strip, 5.4, 0), null, 'no movie, nothing to seek');
    // Real pointer clicks still map left edge -> first frame, right edge -> last.
    assert.equal(timelineClickFrame(at(-2.7), strip, 5.4, 10), 0);
    assert.equal(timelineClickFrame(at(0), strip, 5.4, 11), 5);
    assert.equal(timelineClickFrame(at(2.7), strip, 5.4, 10), 9);
    assert.equal(timelineClickFrame(at(99), strip, 5.4, 10), 9, 'clamped past the edge');
});

test('timeline ticks sit on real frames, on the cursor\'s scale, above 40 frames too', () => {
    const { timelineTickFrames } = loadRuntime().__testing;
    assert.deepEqual(Array.from(timelineTickFrames(5, 40)), [0, 1, 2, 3, 4]);
    assert.deepEqual(Array.from(timelineTickFrames(0, 40)), []);
    const ticks = Array.from(timelineTickFrames(100, 40));
    assert.equal(ticks.length, 40);
    assert.equal(ticks[0], 0);
    assert.equal(ticks[39], 99, 'the last tick is the last frame');
    for (let index = 1; index < ticks.length; index += 1) {
        assert.ok(ticks[index] > ticks[index - 1], 'strictly increasing frames');
    }
    // The cursor of frame 99 (ratio 99/99) lands on the last tick; capped
    // even spacing used to put tick k at k/39 while frame k sat at k/99.
    assert.equal(ticks[39] / 99, 1);
});

test('pausing or leaving the movie clears the playback countdown from the status line', () => {
    const { stop, setStatus, getStatus } = loadRuntime().__testing;
    setStatus('Next frame in 1s...', 'info');
    stop();
    assert.equal(getStatus(), '');
    setStatus('Waiting for chart animation to settle...', 'info');
    stop();
    assert.equal(getStatus(), '');
    // Anything else on the line is the user's to read and stays.
    setStatus('Project evolution finished.', 'info');
    stop();
    assert.equal(getStatus(), 'Project evolution finished.');
});

/** The runtime with a room and no chart, and what it sent. */
function runtimeInARoom({ framesLand = false, ...extra } = {}) {
    const handlers = {};
    const sent = [];
    const sandbox = {
        document: { readyState: 'loading', addEventListener() {}, getElementById: () => null },
        console, setTimeout, clearTimeout,
        noChart: async () => null,
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: 'project-evolution' }), changeAnalysis: async () => true, register: () => () => {} },
        CodeXRCollaborationRuntime: {
            getClient: () => ({
                onMessage(type, handler) { handlers[type] = handler; },
                registerEntityRuntime(runtime) { handlers.entity = runtime; },
                createSharedPlayback(options) { handlers.movie = options; return { acted() {}, retry() {}, dispose() {} }; },
                sendMessage(type, payload) { sent.push({ type, payload }); return true; },
            }),
        },
    };
    Object.assign(sandbox, extra);
    sandbox.window = sandbox;
    vm.runInNewContext(runtimeSource
        .replace('async function applyBridgeFrameToChart(frame, appliedBridgeUrl) {', (line) => (framesLand ? `${line} return true;` : line))
        .replace('autoInit: autoInit,', 'autoInit: autoInit, connect: registerCollaboration, inner: state,')
        .replaceAll('var pipeline = await ensureDeclarativeEvolutionPipeline(', 'var pipeline = await noChart('), sandbox, { filename: 'projectEvolutionRuntime.js' });
    const runtime = sandbox.CodeXRProjectEvolutionRuntime;
    runtime.connect();
    handlers.entity.applySharedState({
        entityKind: 'project-evolution',
        result: { revision: 1, frames: [0, 1, 2, 3, 4, 5].map((index) => ({ index })) },
    });
    return { runtime, handlers, sent };
}

test('#1475 a page that stops driving the movie keeps no countdown of its own on the panel', () => {
    const { runtime, handlers } = runtimeInARoom();
    Object.assign(runtime.inner, { playing: true, follows: false, appliedFrameIndex: 0 });
    runtime.__testing.setStatus('Next frame in 9s...', 'info');
    handlers.movie.apply({ value: { playing: true, speed: 1, frameIndex: 0, settled: true } }, {});
    assert.deepEqual([runtime.inner.follows, runtime.getState().status], [true, '']);
});

test('two people move the movie at the same time: the last frame the server gave stays (#1177)', async () => {
    const { runtime, handlers, sent } = runtimeInARoom();
    const seeking = runtime.seek(5);
    const mine = sent.find((message) => message.type === 'project-evolution-apply-frame').payload;
    assert.equal(mine.frameIndex, 5);
    handlers['project-evolution-frame-applied']({ payload: { revision: 1, frameIndex: 0, requestId: 'somebody-else' } });
    assert.equal(runtime.getState().frameIndex, 0);
    handlers['project-evolution-frame-applied']({ payload: { revision: 1, frameIndex: 5, requestId: mine.requestId } });
    await seeking;
    assert.equal(runtime.getState().frameIndex, 5);
});

test('who joins a paused movie goes to its frame, once their own first frame is there (#1177)', () => {
    const { runtime, handlers } = runtimeInARoom();
    const paused = { value: { playing: false, speed: 1, frameIndex: 2, settled: false } };
    const late = { late: true };
    runtime.inner.seekInFlight = 1;
    assert.equal(handlers.movie.apply(paused, late), false, 'not on the table yet');
    assert.equal(runtime.getState().frameIndex, 0, 'the frame on its way is not called off');
    runtime.inner.appliedFrameIndex = 0;
    assert.equal(handlers.movie.apply(paused, late), false, 'tried again later');
    runtime.inner.seekInFlight = 0;
    assert.equal(handlers.movie.apply(paused, late), true);
    assert.equal(runtime.getState().frameIndex, 2);
});

test('a movie left on its way to another frame does not come back with that frame\'s chart', async () => {
    const mode = { mode: 'project-evolution' };
    let lifecycle;
    const asked = [];
    const buffer = { data: ['commit 5'] };
    const element = (id) => ({
        id, isConnected: true, setAttribute() {}, getAttribute: () => null, querySelector: () => null, appendChild() {},
        components: { 'babia-queryjson': { notiBuffer: buffer }, 'babia-pie': {} }, children: [],
    });
    const sandbox = {
        document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelector: () => element('scene'), createElement: () => element('') },
        console, setTimeout, clearTimeout,
        CodeXRCommonRuntime: { nextSceneFrame: async () => true, createEntity: () => element(''), createText: () => element(''), setNodeVisible() {} },
        CodeXRAnalysisModeRuntime: {
            getState: () => mode,
            register(id, hooks) { lifecycle = hooks; return () => {}; },
        },
        CodeXRMappingUiRuntime: { setDeclarativeAttribute(_el, _name, value) { asked.push(/data(\d)/.exec(value)[1]); } },
    };
    sandbox.window = sandbox;
    const chart = element('codexrProjectEvolutionChart');
    sandbox.pipeline = async () => ({ chartId: 'pie', componentName: 'babia-pie', chart, dataSourceCreated: false });
    vm.runInNewContext(runtimeSource
        .replace('autoInit: autoInit,', 'autoInit: autoInit, inner: state, refs: refs,')
        .replaceAll('var pipeline = await ensureDeclarativeEvolutionPipeline(', 'var pipeline = await root.pipeline('), sandbox, { filename: 'projectEvolutionRuntime.js' });
    const runtime = sandbox.CodeXRProjectEvolutionRuntime;
    Object.assign(runtime.refs, {
        evolutionRoot: element('root'), evolutionDataSource: element('data'), evolutionTreeBuilder: element('tree'), evolutionChart: chart,
    });
    const until = async (done) => { for (let i = 0; i < 200 && !done(); i += 1) { await new Promise((resolve) => setTimeout(resolve, 10)); } assert.ok(done()); };
    runtime.inner.result = { revision: 1, frames: [1, 2, 3, 4, 5].map((n, index) => ({ index, url: `/evolution/revision-1/data${n}.json` })) };
    Object.assign(runtime.inner, { frameIndex: 4, appliedFrameIndex: 4, appliedResultRevision: 1 });

    // To commit 1, whose rows arrive; back to 5, and to another analysis before that one does.
    const toOne = runtime.seek(0);
    await until(() => asked.length === 1);
    buffer.data = ['commit 1'];
    runtime.seek(4);
    mode.mode = 'single';
    lifecycle.deactivate();
    await toOne;

    mode.mode = 'project-evolution';
    const back = lifecycle.activate({});
    assert.equal(runtime.getState().frameIndex, 4, 'the title says commit 5');
    await until(() => asked.at(-1) === '5');
    buffer.data = ['commit 5'];
    assert.equal(await back, true);

    // Left at rest, it comes back as it was, with nothing asked for again.
    const before = asked.length;
    mode.mode = 'single';
    lifecycle.deactivate();
    mode.mode = 'project-evolution';
    assert.equal(await lifecycle.activate({}), true);
    assert.equal(asked.length, before);
});

test('a movie that could not be generated leaves the one before it on the table', async () => {
    const { runtime, handlers, sent } = runtimeInARoom();
    const shown = [];
    runtime.inner.result.frames.forEach((frame) => { Object.defineProperty(frame, 'url', { get() { shown.push(frame.index); return `/data${frame.index}.json`; } }); });
    runtime.inner.frameIndex = 3;
    runtime.start();
    shown.length = 0;
    handlers['project-evolution-error']({ payload: { code: 'project-evolution-failed', message: 'It failed.' } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(shown.includes(3), 'the frame the title names is drawn again');
    assert.equal(runtime.getState().status, 'It failed.');
    // "Busy" is of somebody else's movie, which is on its way.
    shown.length = 0;
    handlers['project-evolution-error']({ payload: { code: 'project-evolution-busy', message: 'Busy.' } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(shown, []);
    assert.equal(sent.filter((message) => message.type === 'project-evolution-apply-frame').length, 1, 'nobody else is moved');
});

test('Generate works before the list of revisions has arrived', () => {
    const { runtime, sent } = runtimeInARoom();
    assert.equal(runtime.inner.references, null);
    runtime.start();
    assert.equal(sent.at(-1).type, 'project-evolution-start');
    assert.equal(sent.at(-1).payload.maxFrames, 24);
});

test('a frame somebody else asked for is titled with its own commit', async () => {
    const plates = [];
    const node = () => ({ setAttribute() {}, appendChild() {} });
    const { runtime, handlers } = runtimeInARoom({
        framesLand: true,
        document: { readyState: 'loading', addEventListener() {}, getElementById: () => null, querySelector: node, body: node() },
        CodeXRCommonRuntime: { createEntity: node, createText: node, setNodeVisible() {}, compactText: String },
        CodeXRGitRefPickerRuntime: {
            createSourceNameplate(source) { plates.push(source.index); return node(); },
            setSourceNameplate(_plate, source) { plates.push(source.index); },
        },
    });
    for (const frameIndex of [4, 1]) {
        handlers['project-evolution-frame-applied']({ payload: { revision: 1, frameIndex, requestId: 'somebody-else' } });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(runtime.getState().frameIndex, frameIndex);
    }
    assert.deepEqual(plates, [4, 1]);
});

test('the axis of a movie is named by the field that was chosen for it', () => {
    const runtime = loadRuntime({
        chartId: 'bars',
        defaultMappingsByChart: { bars: { x_axis: 'fileName', height: 'totalLines' } },
    }, {
        getState: () => ({
            mappingContextId: 'project-evolution',
            chartId: 'bars',
            selectedByDimension: { x_axis: 'language', height: 'functionCount' },
        }),
    });

    const mapping = runtime.__testing.getActiveMappingForChart('bars');

    assert.deepEqual(JSON.parse(JSON.stringify(mapping)), { x_axis: 'language', height: 'functionCount', index: 'language' });
});
