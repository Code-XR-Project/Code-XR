const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const runtimeSource = readAssembledRuntime('xr-chart-mapping-ui', 'xrChartMappingUiRuntime.js');

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

function loadRuntime() {
    const sandbox = {
        console: {
            log() {},
            warn() {},
            error() {},
        },
        module: { exports: {} },
        exports: {},
        setTimeout() {
            return 1;
        },
        clearTimeout() {},
    };

    sandbox.globalThis = sandbox;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'xrChartMappingUiRuntime.js' });
    return sandbox.module.exports;
}

function createFakeElement(tagName, notifyMutation) {
    const element = {
        tagName,
        children: [],
        parentNode: null,
        attributes: {},
        textContent: '',
        classList: {
            values: new Set(),
            add(value) {
                this.values.add(value);
            },
            remove(value) {
                this.values.delete(value);
            },
            contains(value) {
                return this.values.has(value);
            },
        },
        appendChild(child) {
            this.children.push(child);
            child.parentNode = this;
            notifyMutation(this);
        },
        removeChild(child) {
            this.children = this.children.filter((candidate) => candidate !== child);
            child.parentNode = null;
            notifyMutation(this);
        },
        remove() {
            if (this.parentNode) {
                this.parentNode.removeChild(this);
            }
        },
        setAttribute(name, value) {
            this.attributes[name] = value;
            if (name === 'class') {
                this.classList.values = new Set(String(value).split(/\s+/).filter(Boolean));
            }
        },
        getAttribute(name) {
            return this.attributes[name];
        },
        removeAttribute(name) {
            delete this.attributes[name];
        },
        listeners: {},
        addEventListener(type, listener) {
            this.listeners[type] = listener;
        },
        querySelectorAll(selector) {
            const results = [];
            function visit(node) {
                node.children.forEach((child) => {
                    if (selector === '[data-codexr-interactive="true"]' && child.attributes['data-codexr-interactive'] === 'true') {
                        results.push(child);
                    }
                    visit(child);
                });
            }
            visit(this);
            return results;
        },
    };
    Object.defineProperty(element, 'firstChild', {
        get() {
            return this.children[0] || null;
        },
    });
    return element;
}

function loadRuntimeWithFakeDom(configOverride = {}, globals = {}) {
    const observers = new Map();
    const elements = new Map();
    function notifyMutation(target) {
        let current = target;
        while (current) {
            (observers.get(current) || []).forEach((observer) => observer.callback());
            current = current.parentNode;
        }
    }
    function element(tagName, id) {
        const node = createFakeElement(tagName, notifyMutation);
        if (id) {
            node.setAttribute('id', id);
            elements.set(id, node);
        }
        return node;
    }
    const scene = element('a-scene', 'scene');
    const configScript = element('script', 'codexr-tooling-config-xr-mapping-ui');
    configScript.textContent = JSON.stringify({
        sceneSelector: '#scene',
        chartId: 'boats',
        chartEntityId: 'chart',
        dimensions: [],
        ...configOverride,
    });
    const document = {
        readyState: 'complete',
        createElement(tagName) {
            return element(tagName);
        },
        getElementById(id) {
            return elements.get(id) || null;
        },
        querySelector(selector) {
            if (selector === '#scene') {
                return scene;
            }
            return null;
        },
        querySelectorAll() {
            return [];
        },
    };
    const sandbox = {
        console: {
            log() {},
            warn() {},
            error() {},
        },
        document,
        module: { exports: {} },
        exports: {},
        setTimeout() {
            return 1;
        },
        clearTimeout() {},
        MutationObserver: class MutationObserver {
            constructor(callback) {
                this.callback = callback;
            }
            observe(target) {
                if (!observers.has(target)) {
                    observers.set(target, []);
                }
                observers.get(target).push(this);
            }
            disconnect() {}
        },
        ...globals,
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'xrChartMappingUiRuntime.js' });
    return { runtime: sandbox.module.exports, document };
}

function createChartEntityForSwitchTest(initialAttributes = {}) {
    const chart = createFakeElement('a-entity', () => {});
    const nativeSetAttribute = chart.setAttribute.bind(chart);
    const nativeGetAttribute = chart.getAttribute.bind(chart);
    chart.attributeWrites = [];
    chart.setAttribute = function setAttribute(name, value) {
        this.attributeWrites.push({ name, value });
        nativeSetAttribute(name, value);
    };
    chart.getRawAttribute = function getRawAttribute(name) {
        return nativeGetAttribute(name);
    };
    chart.getAttribute = function getAttribute(name) {
        const value = nativeGetAttribute(name);
        if (!name.startsWith('babia-') || typeof value !== 'string') {
            return value;
        }
        return Object.fromEntries(
            value.split(/;\s*/).filter(Boolean).map((entry) => {
                const separator = entry.indexOf(':');
                const key = separator === -1 ? entry.trim() : entry.slice(0, separator).trim();
                const raw = separator === -1 ? '' : entry.slice(separator + 1).trim();
                if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
                    return [key, Number(raw)];
                }
                if (raw === 'true' || raw === 'false') {
                    return [key, raw === 'true'];
                }
                return [key, raw];
            }),
        );
    };
    Object.entries(initialAttributes).forEach(([name, value]) => {
        chart.setAttribute(name, value);
    });
    return chart;
}

test('mapping UI runtime only exposes session invalid-option helpers for chart rollback handling', () => {
    const runtime = loadRuntime();

    assert.ok(runtime.__testing);
    assert.equal(typeof runtime.__testing.getInvalidOptionReason, 'function');
    assert.equal(typeof runtime.__testing.buildChartComponentUpdate, 'function');
    assert.equal('validateValueRule' in runtime.__testing, false);
    assert.equal('validateCylsGeometry' in runtime.__testing, false);
    assert.equal('validateCylsMapGeometry' in runtime.__testing, false);
    assert.equal('precheckDimensionSelection' in runtime.__testing, false);
});

test('mapping UI runtime relies on post-Babia validation and rollback instead of prechecking field values', () => {
    assert.match(runtimeSource, /function inspectChartStatus\(config\)/);
    assert.match(runtimeSource, /function evaluatePendingMapping\(config, token, result\)/);
    assert.match(runtimeSource, /runtime\.waitForChartsStable\(chartTargets/);
    assert.match(runtimeSource, /if \(result && result\.valid && result\.stabilized\) \{/);
    assert.match(runtimeSource, /mapping-ui-unstable-revert/);
    assert.match(runtimeSource, /mapping-reverted-unstable-containment/);
    assert.match(runtimeSource, /if \(result && result\.state === 'invalid'\) \{/);
    assert.match(runtimeSource, /invalidStatus\?\.message \|\| 'The selected mapping produced invalid chart geometry\.'/);
    assert.match(runtimeSource, /markInvalidOption\(pending\.dimensionId, pending\.fieldName, friendlyMessage\);/);
    assert.match(runtimeSource, /revertPendingMapping\(config, 'mapping-ui-revert'\)/);
    assert.match(runtimeSource, /resizeTrace\('mapping-confirmed'/);
    assert.match(runtimeSource, /resizeTrace\('mapping-selection-blocked'/);
    assert.doesNotMatch(runtimeSource, /keep stabilizing the chart in the background/);
    assert.doesNotMatch(runtimeSource, /precheckDimensionSelection/);
    assert.doesNotMatch(runtimeSource, /validateValueRule/);
    assert.doesNotMatch(runtimeSource, /validateCylsGeometry/);
    assert.doesNotMatch(runtimeSource, /validateCylsMapGeometry/);
});

test('mapping UI validates against dynamically resolved containment targets during Babia rebuilds', () => {
    assert.match(runtimeSource, /function isChartMappingEntity\(entity, componentName\)/);
    assert.match(runtimeSource, /hasEntityAttribute\(entity, 'codexr-chart-containment'\)/);
    assert.match(runtimeSource, /function isAnalysisRootEntity\(entity\)/);
    // Live components count as well as DOM attributes: an entity built at
    // runtime (the movie chart) has no DOM attribute, so chart resolution fell
    // through to the parked NORMAL chart and switches landed on the wrong one.
    assert.match(runtimeSource, /function hasEntityComponent\(entity, componentName\)/);
    assert.match(runtimeSource, /entity\.components && entity\.components\[componentName\]/);
    assert.match(runtimeSource, /hasEntityComponent\(entity, 'codexr-chart-containment'\)/);
    assert.match(runtimeSource, /return false;\s*\}\s*return !!\(componentName && \(hasEntityAttribute\(entity, componentName\) \|\| hasEntityComponent\(entity, componentName\)\)\);/);
    assert.match(runtimeSource, /function findFallbackChartEntity\(config, preferredId\)/);
    assert.match(runtimeSource, /function buildChartValidationTargets\(config\)/);
    assert.match(runtimeSource, /return function resolveChartTarget\(\) \{/);
    assert.match(runtimeSource, /return findFallbackChartEntity\(config, id\);/);
    assert.match(runtimeSource, /queryEntities\(scopes\[i\], '\[codexr-chart-containment\]'\)/);
    assert.match(runtimeSource, /hasEntityAttribute\(entity, componentName\)/);
    assert.match(runtimeSource, /var chartTargets = buildChartValidationTargets\(config\);/);
    assert.match(runtimeSource, /analysisTableRuntime\.getChartStatus\(resolveChartTarget\(\)\)/);
    assert.doesNotMatch(runtimeSource, /var chartIds = getChartEntities\(config\)\.map/);
});

test('mapping UI schedules containment bursts while waiting for a stable table fit', () => {
    assert.match(runtimeSource, /function scheduleContainmentValidationBursts\(reason\)/);
    assert.match(runtimeSource, /scheduleContainmentValidationBursts\('mapping-ui-validation'\)/);
    assert.match(runtimeSource, /\[650, 1300, 2200, 3600, 5200, 7600, 10500, 14000, 18000\]/);
    assert.match(runtimeSource, /timeoutMs: 26000/);
    assert.match(runtimeSource, /scheduleContainmentValidationBursts\('mapping-ui-revert'\)/);
    assert.match(runtimeSource, /scheduleContainmentValidationBursts\('mapping-ui-timeout-revert'\)/);
    assert.match(runtimeSource, /renormalizeAll\(\(reason \|\| 'mapping-ui-validation'\) \+ '-burst-'/);
    // The ladder stops once every chart reports a settled, valid fit instead of
    // re-measuring a stable scene for 18 seconds.
    assert.match(runtimeSource, /if \(chain\.cancelled\) \{\s*return;\s*\}/);
    assert.match(runtimeSource, /if \(settled\) \{\s*chain\.cancelled = true;/);
});

test('a chart type switch is validated and reverted when the new chart is invalid', () => {
    // The per-dimension pending-mapping flow never covered a chart TYPE switch:
    // an invalid chart stayed on screen under a "Chart changed to X" message.
    assert.match(runtimeSource, /function scheduleChartSwitchValidation\(config, chartId, previousChartId\)/);
    assert.match(runtimeSource, /scheduleChartSwitchValidation\(config, chartId, previousChartId\)/);
    assert.match(runtimeSource, /if \(!result \|\| result\.state !== 'invalid'\) \{\s*return;\s*\}/);
    assert.match(runtimeSource, /Code-XR restored the previous chart\./);
});

test('switching chart type unsubscribes the previous chart from its data producer', () => {
    // BabiaXR 1.3.4 declares no `remove()` on any chart component, so removing
    // one leaves its NotiBuffer callback registered: the next data push makes
    // the DELETED chart paint itself again over the new one. CodeXR
    // unsubscribes on the library's behalf, using its own API.
    assert.match(runtimeSource, /function releaseChartComponentSubscription\(chartEntity, componentName\)/);
    assert.match(runtimeSource, /buffer\.unregister\(component\.notiBufferId\)/);
    assert.match(runtimeSource, /component\.prodComponent = null/);
    assert.match(runtimeSource, /releaseChartComponentSubscription\(chartEntity, componentName\);\s*chartEntity\.removeAttribute\(componentName\);/);
    // Exposed so the movie and the comparison can release a chart they drop.
    assert.match(runtimeSource, /releaseChartEntity: releaseChartEntity/);
    // Second line of defence: children no live component claims are residue.
    assert.match(runtimeSource, /function sweepOrphanChartChildren\(chartEntity\)/);
    assert.match(runtimeSource, /\['chartEl', 'titleEl', 'legendEl'\]/);
    assert.match(runtimeSource, /scheduleOrphanChartSweep\(chartEntity\);/);

    // Functional: a component holding a producer handle is unsubscribed and its
    // handles cleared, so a later push cannot reach it.
    const runtime = loadRuntime();
    const unregistered = [];
    const chart = createChartEntityForSwitchTest({});
    chart.components = {
        'babia-bars': {
            prodComponent: { notiBuffer: { unregister(id) { unregistered.push(id); } } },
            notiBufferId: 7,
        },
    };
    runtime.releaseChartEntity(chart);
    assert.deepEqual([...unregistered], [7]);
    assert.equal(chart.components['babia-bars'].prodComponent, null);
    assert.equal(chart.components['babia-bars'].notiBufferId, undefined);
});

test('an incomplete published default is completed from the chart dimensions', () => {
    const runtime = loadRuntime();
    // Exactly the shape a scene generated before the contract fix produces:
    // barsmap declares x_axis/z_axis/height but the published defaults dropped
    // z_axis (no text field survived the strict pool). That missing axis is
    // what reached Babia and surfaced as "invalid axis".
    const config = {
        chartId: 'bars',
        dimensionsByChart: {
            barsmap: [
                { id: 'x_axis', currentField: 'fileName', fields: ['fileName', 'language'] },
                { id: 'z_axis', currentField: 'language', fields: ['language', 'fileName'] },
                { id: 'height', currentField: 'totalLines', fields: ['totalLines'] },
            ],
        },
        defaultMappingsByChart: {
            barsmap: { x_axis: 'fileName', height: 'totalLines' },
        },
    };

    const mapping = runtime.__testing.getDefaultMappingForChart(config, 'barsmap');
    // Spread into a host array: values built inside the vm context are not
    // reference-equal to host ones under deepStrictEqual.
    assert.deepEqual([...Object.keys(mapping)].sort(), ['height', 'x_axis', 'z_axis']);
    assert.equal(mapping.z_axis, 'language');
    // Published values win over the dimension's own current field.
    assert.equal(mapping.x_axis, 'fileName');

    // config.dimensions describes the APPLIED chart only: asking for another
    // chart must not hand back its axes.
    const withLooseDimensions = Object.assign({}, config, {
        dimensions: [{ id: 'key', currentField: 'fileName', fields: ['fileName'] }],
    });
    assert.equal(runtime.__testing.getDimensionsForChart(withLooseDimensions, 'pie').length, 0);
    assert.equal(runtime.__testing.getDimensionsForChart(withLooseDimensions, 'bars').length, 1);
});

test('a chart mapping always covers every dimension the chart declares', () => {
    // Partial mappings reached Babia as a missing axis — the "invalid axis"
    // failure. Defaults are completed, and stale axes from the previous chart
    // are dropped, in the single funnel every snapshot goes through.
    assert.match(runtimeSource, /function reconcileMappingForChart\(mapping, fallbackMapping, dimensions\)/);
    assert.match(runtimeSource, /var selected = reconcileMappingForChart\(snapshot\.selectedByDimension/);
    assert.match(runtimeSource, /getDimensionsForChart\(config, chartId\)\.forEach\(function \(dimension\) \{[\s\S]{0,400}published\[dimension\.id\] = field;/);
    // config.dimensions belongs to the applied chart only (selectChart rewrites
    // it), so it must not answer for a different chart.
    assert.match(runtimeSource, /if \(!chartId \|\| chartId === appliedChartId\)/);
});

test('mapping UI stores confirmed mappings per analysis context', () => {
    assert.doesNotMatch(runtimeSource, /'codexr-boats': 'codexr-boats'/);
    assert.match(runtimeSource, /boats: 'babia-boats'/);
    assert.match(runtimeSource, /activeMappingContextId: 'normal-analysis'/);
    assert.match(runtimeSource, /mappingProfiles: \{\}/);
    assert.match(runtimeSource, /function switchMappingContext\(contextId, options\)/);
    assert.match(runtimeSource, /saveActiveMappingProfile\(\);/);
    assert.match(runtimeSource, /state\.activeMappingContextId = nextContextId;/);
    assert.match(runtimeSource, /getMappingProfileKey\(nextContextId, getActiveChartId\(config\)\)/);
    assert.match(runtimeSource, /state\.mappingProfiles\[profileKey\] \|\| buildDefaultMappingSnapshot\(config\)/);
    assert.match(runtimeSource, /mappingContextId: state\.activeMappingContextId/);
    assert.match(runtimeSource, /switchMappingContext: switchMappingContext/);
    assert.match(runtimeSource, /getMappingContext: function \(\)/);
});

test('mapping UI exposes the Analysis Controller facade while preserving legacy mapping API', () => {
    assert.match(runtimeSource, /root\.CodeXRAnalysisControllerRuntime = runtime/);
    assert.match(runtimeSource, /CONTROLLER_PANEL_BY_VIEW = \{/);
    assert.match(runtimeSource, /'visualization-menu': 'visualization-mode'/);
    assert.match(runtimeSource, /'historical.mapping': 'mapping'/);
    assert.match(runtimeSource, /function showControllerView\(viewId, context\)/);
    assert.match(runtimeSource, /state\.activeControllerView = nextViewId;/);
    // Switching to the mapping profile already on screen is a no-op: otherwise
    // applyMappingRuntimeState → renderRows clears and rebuilds every panel
    // row, which is the visible controller flash when a mode entry applies its
    // state more than once.
    assert.match(runtimeSource, /getMappingProfileKey\(nextContextId, getActiveChartId\(config\)\) === state\.appliedMappingProfileKey/);
    assert.match(runtimeSource, /state\.appliedMappingProfileKey = getMappingProfileKey\(/);
    // One re-fit request per change, on the next frame. The extra 300 ms
    // "settled" pass was a second retry mechanism competing with the
    // containment component's own, and its only visible effect was a late
    // re-fit after the scene was already correct.
    assert.doesNotMatch(runtimeSource, /-settled/);
    assert.doesNotMatch(runtimeSource, /delayedRenormalizeTimer/);
    // applyMappingSnapshot already asks for the re-fit when it applies a
    // mapping; applyMappingRuntimeState must not ask a second time for the
    // same change (selectChart still asks — a chart swap is a real change).
    assert.match(runtimeSource, /renderRows\(config\);\s*\/\/ No re-fit request here/);
    // Panel title resolved from one place (generic-then-overwritten flickered).
    assert.match(runtimeSource, /function getMappingPanelTitle\(\)/);
    assert.doesNotMatch(runtimeSource, /setAttribute\('value', 'Code-XR Field Mapping'\)/);
    // Zombie modeMemory API removed (no callers existed).
    assert.doesNotMatch(runtimeSource, /getModeMemory|saveModeMemory/);
    assert.match(runtimeSource, /controllerView: state\.activeControllerView/);
});

test('boats runtime base comes from the injected chart-base config, with a faithful fallback', () => {
    // With no document at all the runtime must fall back to the canonical
    // values it mirrors from the generator.
    const fallbackRuntime = loadRuntime();
    const fallbackData = fallbackRuntime.buildRuntimeChartData('boats', {}, { area: 'functionCount' });
    assert.equal(typeof fallbackRuntime.buildRuntimeChartData, 'function');
    assert.equal(
        fallbackData.legend_text,
        '{name}\n{fheight} (height): {height}\n{farea} (area): {area}\n{fcolor} (color): {color}',
    );
    assert.equal(fallbackData.extra, 1);
    assert.equal(fallbackData.separation, 0.5);
    assert.equal(fallbackData.legend_lookat, '[camera]');
    assert.deepEqual(plain(fallbackRuntime.getChartBaseConfig().treeFields), {
        directory: 'filePath',
        file: 'treePath',
    });

    // The generator-injected JSON always wins over the fallback.
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        module: { exports: {} },
        exports: {},
        setTimeout() { return 1; },
        clearTimeout() {},
        document: {
            getElementById(id) {
                if (id !== 'codexr-chart-base-config') {
                    return null;
                }
                return {
                    textContent: JSON.stringify({
                        boats: { legend_text: '{name} only', extra: 2 },
                        treeFields: { directory: 'filePath', file: 'treePath' },
                    }),
                };
            },
        },
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'xrChartMappingUiRuntime.js' });
    const injectedRuntime = sandbox.module.exports;
    const injectedData = injectedRuntime.buildRuntimeChartData('boats', {}, { area: 'functionCount' });
    assert.equal(injectedData.legend_text, '{name} only');
    assert.equal(injectedData.extra, 2);
    // Keys the injected config does not override keep the canonical value.
    assert.equal(injectedData.separation, 0.5);

    // Drift guard: the runtime fallback must spell out the SAME construction
    // the generator publishes (chartPresentation.BOATS_BASE_COMPONENT_ATTRIBUTES).
    const chartPresentation = fs.readFileSync(
        path.join(projectRoot, 'src', 'core', 'charts', 'chartPresentation.ts'),
        'utf8',
    );
    for (const fragment of [
        'height_building_legend: -0.5',
        'legend_scale: 0.25',
        "legend_lookat: '[camera]'",
        'extra: 1',
        'separation: 0.5',
        'zone_elevation: 0.01',
        'height_quarter_legend_box: 0.01',
        'height_quarter_legend_title: 2.5',
    ]) {
        assert.ok(chartPresentation.includes(fragment), `chartPresentation must declare ${fragment}`);
        assert.ok(runtimeSource.includes(fragment), `runtime fallback must mirror ${fragment}`);
    }
});

test('runtime presentation fallback mirrors the generator profiles field by field', () => {
    // The compiled generator profile is the single source; the runtime carries
    // a fallback mirror for scenes generated before the config existed. Any
    // drift between the two is a bug.
    const { CHART_PRESENTATION_PROFILES } = require(path.join(
        projectRoot, 'out', 'core', 'charts', 'chartPresentation.js',
    ));
    const runtime = loadRuntime();
    for (const [chartId, profile] of Object.entries(CHART_PRESENTATION_PROFILES)) {
        const mirrored = plain(runtime.getChartPresentation(chartId));
        assert.deepEqual(
            mirrored,
            JSON.parse(JSON.stringify(profile)),
            `runtime presentation fallback for ${chartId} must equal the generator profile`,
        );
    }
});

test('shared declarative factories emit the same complete A-Frame contract used by Single', () => {
    const { runtime } = loadRuntimeWithFakeDom();
    const containmentProfile = {
        position: { x: 0, y: 1, z: -18 },
        containment: {
            enabled: true,
            targetWidth: 5.614,
            targetHeight: 1.8,
            targetDepth: 3.218,
        },
    };
    const tree = runtime.buildDeclarativeTreeEntity({
        entityId: 'codexrProjectEvolutionTree',
        sourceId: 'codexrProjectEvolutionData',
        field: 'filePath',
    });
    const chart = runtime.buildDeclarativeChartEntity({
        entityId: 'codexrProjectEvolutionChart',
        chartId: 'boats',
        sourceId: 'codexrProjectEvolutionTree',
        mapping: {
            area: 'functionCount',
            height: 'totalLines',
            color: 'cyclomaticComplexityNumber',
        },
        title: 'Project Evolution',
        containmentProfile,
    });

    assert.equal(
        tree.getAttribute('babia-treebuilder'),
        'field: filePath;\nsplit_by: /;\nfrom: codexrProjectEvolutionData',
    );
    const boats = chart.getAttribute('babia-boats');
    assert.equal(typeof boats, 'string');
    for (const fragment of [
        'from: codexrProjectEvolutionTree',
        'title: Project Evolution',
        'area: functionCount',
        'height: totalLines',
        'color: cyclomaticComplexityNumber',
        'legend: true',
        'axis_name: true',
        'separation: 0.5',
    ]) {
        assert.match(boats, new RegExp(fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    assert.equal(chart.getAttribute('position'), '0 1 -18');
    assert.equal(chart.getAttribute('rotation'), '0 0 0');
    assert.equal(chart.getAttribute('scale'), '0.01 0.05 0.01');
    assert.equal(chart.getAttribute('codexr-boats-layout-stability'), 'enabled: true');
    assert.match(chart.getAttribute('codexr-chart-containment'), /enabled: true/);
    assert.match(chart.getAttribute('codexr-chart-containment'), /targetWidth: 5\.614/);
    assert.notEqual(chart.getAttribute('babia-boats'), '');
    assert.notEqual(chart.getAttribute('codexr-chart-containment'), '');
});

test('mapping UI exposes live chart switching with chart-specific defaults', () => {
    const runtime = loadRuntime();
    const chartData = runtime.buildRuntimeChartData('boats', { from: 'data', palette: 'ubuntu' }, {
        area: 'functionCount',
        height: 'totalLines',
        color: 'language',
    });
    const barsData = runtime.buildRuntimeChartData('bars', { from: 'codexrComparisonLeft' }, {
        x_axis: 'fileName',
        height: 'totalLines',
    });

    assert.equal(typeof runtime.selectChart, 'function');
    assert.equal(chartData.from, 'tree');
    assert.equal(chartData.area, 'functionCount');
    assert.equal(barsData.from, 'codexrComparisonLeft');
    assert.equal(barsData.x_axis, 'fileName');
    assert.match(runtimeSource, /data-codexr-chart-id/);
    assert.match(runtimeSource, /function selectChart\(chartId, options\)/);
    assert.match(runtimeSource, /state\.mappingControlsLocked && !\(options && options\.forceWhenLocked === true\)/);
    assert.match(runtimeSource, /state\.activeMappingContextId === 'project-evolution'/);
    assert.match(runtimeSource, /var applyToEntities = requestedEntityApply && !delegatedEntityApply/);
    assert.match(runtimeSource, /chartId: getActiveChartId\(getConfig\(\)\)/);
});

test('mapping UI chart switch removes stale Babia-rendered children before creating the next chart', () => {
    const runtime = loadRuntime();
    const chart = createChartEntityForSwitchTest({
        'codexr-chart-containment': 'preset: table',
        'babia-bars': {
            from: 'data',
            x_axis: 'fileName',
            height: 'totalLines',
            color: 'cyclomaticComplexityNumber',
        },
    });
    const oldBar = createFakeElement('a-box', () => {});
    oldBar.setAttribute('data-babia-rendered-child', 'old-bar');
    const oldAxis = createFakeElement('a-entity', () => {});
    oldAxis.setAttribute('data-babia-rendered-child', 'old-axis');
    chart.appendChild(oldBar);
    chart.appendChild(oldAxis);

    const applied = runtime.__testing.applyChartTypeToEntity(
        chart,
        'bubbles',
        {
            x_axis: 'fileName',
            height: 'totalLines',
            radius: 'functionCount',
        },
    );

    assert.equal(applied, true);
    assert.equal(chart.children.length, 0);
    assert.equal(chart.getAttribute('babia-bars'), undefined);
    assert.equal(chart.getAttribute('babia-bubbles').x_axis, 'fileName');
    assert.equal(chart.getAttribute('babia-bubbles').radius, 'functionCount');
    assert.equal(chart.getAttribute('data-codexr-active-chart-id'), 'bubbles');
    assert.equal(chart.getAttribute('codexr-boats-layout-stability'), undefined);
    assert.equal(chart.getAttribute('codexr-chart-containment'), 'preset: table');
});

test('mapping UI installs the Boats layer contract and removes it on chart change', () => {
    const runtime = loadRuntime();
    const chart = createChartEntityForSwitchTest({
        'codexr-chart-containment': 'preset: table',
        'babia-bars': {
            from: 'data',
            x_axis: 'fileName',
            height: 'totalLines',
        },
    });

    assert.equal(runtime.__testing.applyChartTypeToEntity(chart, 'boats', {
        area: 'functionCount',
        height: 'totalLines',
        color: 'cyclomaticComplexityNumber',
    }), true);
    assert.equal(chart.getAttribute('codexr-boats-layout-stability'), 'enabled: true');
    assert.match(chart.getRawAttribute('babia-boats'), /zone_elevation: 0\.01/);
    assert.notEqual(chart.getRawAttribute('babia-boats'), '');
    const scaleWrite = chart.attributeWrites.findIndex((entry) => (
        entry.name === 'scale' && entry.value === '0.01 0.05 0.01'
    ));
    const boatsWrite = chart.attributeWrites.findIndex((entry) => entry.name === 'babia-boats');
    assert.ok(scaleWrite >= 0 && boatsWrite > scaleWrite, 'Boats must be installed after its initial scale');

    assert.equal(runtime.__testing.applyChartTypeToEntity(chart, 'bars', {
        x_axis: 'fileName',
        height: 'totalLines',
    }), true);
    assert.equal(chart.getAttribute('codexr-boats-layout-stability'), undefined);
});

test('mapping UI chart switch stands pie and donut upright and resets flat charts', () => {
    // Pie slices and doughnut toruses lie flat by construction; Babia's own
    // demos stand them with rotation 90 0 0. The switch applies the profile
    // rotation in BOTH directions: circular charts stand up, and a chart
    // switched away from them returns to 0 0 0.
    const runtime = loadRuntime();
    const donutChart = createChartEntityForSwitchTest({
        'codexr-chart-containment': 'preset: table',
        'babia-bars': {
            from: 'data',
            x_axis: 'fileName',
            height: 'totalLines',
        },
        rotation: '0 0 0',
    });
    const barsChart = createChartEntityForSwitchTest({
        'codexr-chart-containment': 'preset: table',
        'babia-pie': {
            from: 'data',
            key: 'fileName',
            size: 'totalLines',
        },
        rotation: '90 0 0',
    });

    assert.equal(runtime.__testing.applyChartTypeToEntity(donutChart, 'donut', {
        key: 'language',
        size: 'totalLines',
    }), true);
    assert.equal(runtime.__testing.applyChartTypeToEntity(barsChart, 'bars', {
        x_axis: 'fileName',
        height: 'totalLines',
    }), true);

    assert.equal(donutChart.getAttribute('rotation'), '90 0 0');
    assert.equal(donutChart.getAttribute('babia-bars'), undefined);
    assert.equal(donutChart.getAttribute('babia-doughnut').key, 'language');
    // Base attributes travel with the switch for every chart, not just boats.
    assert.equal(donutChart.getAttribute('babia-doughnut').titlePosition, '2.5 0 -3');
    assert.equal(barsChart.getAttribute('rotation'), '0 0 0');
    assert.equal(barsChart.getAttribute('babia-pie'), undefined);
    assert.equal(barsChart.getAttribute('babia-bars').x_axis, 'fileName');
});

test('applying a mapping converts an entity still wearing the previous chart', () => {
    // The selector can move without touching the entity — every mode change
    // does `selectChart(id, { applyToEntities: false })` so a mode can own its
    // own chart. Re-activating the normal analysis then re-applies the mapping,
    // and stamping the new component on top used to leave the entity half
    // converted: both babia components alive, the PREVIOUS chart's rotation
    // still on it (a boats arriving after a pie stayed rotated 90°) and a stale
    // chart-id marker, which also mis-routes the table's fit strategy.
    const runtime = loadRuntime();
    const chart = createChartEntityForSwitchTest({
        'codexr-chart-containment': 'preset: table',
        'babia-pie': { from: 'data', key: 'fileName', size: 'functionCount' },
        'data-codexr-active-chart-id': 'pie',
        rotation: '90 0 0',
    });

    runtime.__testing.setActiveChartIdForTests('boats');
    runtime.__testing.applyMappingToCharts([chart], 'babia-boats', {
        area: 'functionCount',
        height: 'totalLines',
        color: 'cyclomaticComplexityNumber',
    });

    assert.equal(chart.getAttribute('rotation'), '0 0 0', 'boats is not left standing on its side');
    assert.equal(chart.getAttribute('babia-pie'), undefined, 'the previous chart component is gone');
    assert.equal(chart.getAttribute('data-codexr-active-chart-id'), 'boats');
    assert.equal(chart.getAttribute('babia-boats').area, 'functionCount');
    // Reconciling means a full build, so the chart's base attributes come too.
    assert.equal(chart.getAttribute('babia-boats').extra, 1);

    // An entity already wearing the active chart keeps the cheap path: the
    // mapping is merged into the live component, nothing is rebuilt.
    const previousComponent = chart.getAttribute('babia-boats');
    runtime.__testing.applyMappingToCharts([chart], 'babia-boats', { height: 'codeLines' });
    assert.equal(chart.getAttribute('babia-boats').height, 'codeLines');
    assert.equal(chart.getAttribute('babia-boats').area, previousComponent.area);
});

test('bubbles chart switch always carries its normalization caps', () => {
    // babia-bubbles declares heightMax/radiusMax WITHOUT schema defaults:
    // losing them on a live switch rendered bubbles at raw metric scale
    // (a 12k-line file became a 12k-unit column).
    const runtime = loadRuntime();
    const chart = createChartEntityForSwitchTest({
        'codexr-chart-containment': 'preset: table',
        'babia-bars': { from: 'data', x_axis: 'fileName', height: 'totalLines' },
    });
    assert.equal(runtime.__testing.applyChartTypeToEntity(chart, 'bubbles', {
        x_axis: 'fileName',
        z_axis: 'cyclomaticComplexityNumber',
        height: 'totalLines',
        radius: 'functionCount',
    }), true);
    const bubbles = chart.getAttribute('babia-bubbles');
    assert.equal(bubbles.heightMax, 5);
    assert.equal(bubbles.radiusMax, 1.5);
});

test('orphan sweep never deletes a chart whose live component claims no root (boats)', () => {
    // babia-boats appends its figures DIRECTLY to the entity and exposes no
    // chartEl/titleEl/legendEl: the sweep cannot tell its children from
    // residue, and sweeping deleted the freshly built boats — the table
    // stayed empty until the next data push rebuilt it.
    const runtime = loadRuntime();
    const chart = createChartEntityForSwitchTest({ 'codexr-chart-containment': 'preset: table' });
    chart.components = { 'babia-boats': { /* no chartEl/titleEl/legendEl */ } };
    const figure = createFakeElement('a-entity', () => {});
    chart.appendChild(figure);

    assert.equal(runtime.__testing.sweepOrphanChartChildren(chart), 0);
    assert.equal(chart.children.length, 1);

    // With a root-claiming component (bars-style), unclaimed children are
    // still swept — the ghost-chart defence stays in force.
    const claimedRoot = createFakeElement('a-entity', () => {});
    const orphan = createFakeElement('a-entity', () => {});
    const barsChart = createChartEntityForSwitchTest({ 'codexr-chart-containment': 'preset: table' });
    barsChart.components = { 'babia-bars': { chartEl: claimedRoot } };
    barsChart.appendChild(claimedRoot);
    barsChart.appendChild(orphan);

    assert.equal(runtime.__testing.sweepOrphanChartChildren(barsChart), 1);
    assert.equal(barsChart.children.length, 1);
    assert.equal(barsChart.children[0], claimedRoot);
});

test('chart data slice ranks, filters and de-duplicates rows for budgeted charts', () => {
    const runtime = loadRuntime();
    const compute = runtime.__testing.computeChartDataSlice;
    const rows = [];
    for (let i = 0; i < 40; i += 1) {
        rows.push({ fileName: `file-${i}.js`, totalLines: 10 + i, functionCount: 1 + (i % 7) });
    }
    // Zero radius breaks babia-cylsmap (Math.max over `o != ''`-filtered radii
    // yields -Infinity axis lengths) — the numeric-positive rule filters it.
    rows.push({ fileName: 'zero-radius.js', totalLines: 9999, functionCount: 0 });
    // Duplicate labels collapse onto one babia element: only the highest
    // ranked duplicate may survive.
    rows.push({ fileName: 'file-39.js', totalLines: 5000, functionCount: 3 });

    const mapping = { x_axis: 'fileName', height: 'totalLines', radius: 'functionCount' };
    const slice = compute('cyls', rows, mapping);

    assert.equal(slice.length, 20, 'cyls row budget is 20');
    assert.equal(slice.some((row) => row.fileName === 'zero-radius.js'), false, 'zero radius rows are dropped');
    const top = slice[0];
    assert.equal(top.fileName, 'file-39.js');
    assert.equal(top.totalLines, 5000, 'the highest-ranked duplicate wins');
    const names = slice.map((row) => row.fileName);
    assert.equal(new Set(names).size, names.length, 'labels are unique after the slice');
    for (let i = 1; i < slice.length; i += 1) {
        assert.ok(slice[i - 1].totalLines >= slice[i].totalLines, 'slice is ordered by the height field, descending');
    }

    // Boats has no budget: the slice machinery leaves the dataset alone.
    assert.equal(compute('boats', rows, mapping).length, rows.length);
});

test('the panel says that a chart draws only its largest rows', () => {
    const height = { id: 'height', fields: ['totalLines'], currentField: 'totalLines', valueRule: 'numeric-finite' };
    const bars = [{ id: 'x_axis', fields: ['fileName'], currentField: 'fileName' }, height];
    const boats = [{ id: 'area', fields: ['totalLines'], currentField: 'totalLines' }];
    const noteOf = (count) => {
        const chart = createChartEntityForSwitchTest({ id: 'chart', 'babia-boats': 'from: tree; area: totalLines' });
        const { runtime, document } = loadRuntimeWithFakeDom({
            availableCharts: [{ id: 'boats', dimensions: boats }, { id: 'bars', dimensions: bars }],
            dimensionsByChart: { boats, bars }, dimensions: boats,
        });
        const data = document.createElement('a-entity');
        data.setAttribute('id', 'data');
        data.sceneEl = document.createElement('a-scene');
        const rows = Array.from({ length: count }, (_, index) => ({ fileName: `f${index}.py`, totalLines: index + 1 }));
        data.components = { 'babia-queryjson': { notiBuffer: { register(callback) { callback(rows); return 1; } } } };
        const slices = {};
        const find = document.getElementById;
        document.getElementById = (id) => ({ chart, data })[id] || slices[id] || find(id);
        // The slice the chart reads is live, as in a scene.
        const slice = document.createElement('a-entity');
        slice.components = { 'babia-queryjson': { notiBuffer: {} } };
        slices[runtime.__testing.getSliceEntityId('data')] = slice;
        assert.equal(runtime.__testing.getRowBudgetNote(), '', 'the boats draw every row');
        assert.equal(runtime.selectChart('bars'), true);
        return runtime.__testing.getRowBudgetNote();
    };
    assert.equal(noteOf(35), 'Only the 20 largest of 35 are drawn.');
    assert.equal(noteOf(20), '');
});

test('a chart that reaches its list a moment later says so too, as an opened folder does', () => {
    const bars = [
        { id: 'x_axis', fields: ['fileName'], currentField: 'fileName' },
        { id: 'height', fields: ['totalLines'], currentField: 'totalLines', valueRule: 'numeric-finite' },
    ];
    const chart = createChartEntityForSwitchTest({ id: 'chart', 'babia-bars': { from: 'folder', x_axis: 'fileName', height: 'totalLines' } });
    const { runtime, document } = loadRuntimeWithFakeDom({ chartId: 'bars', availableCharts: [{ id: 'bars', dimensions: bars }], dimensionsByChart: { bars }, dimensions: bars });
    const folder = document.createElement('a-entity');
    folder.sceneEl = document.createElement('a-scene');
    const rows = Array.from({ length: 35 }, (_, index) => ({ fileName: `f${index}.py`, totalLines: index + 1 }));
    folder.components = { 'babia-queryjson': { notiBuffer: { register(callback) { callback(rows); return 1; } } } };
    const slice = document.createElement('a-entity');
    slice.components = { 'babia-queryjson': { notiBuffer: {} } };
    const find = document.getElementById;
    document.getElementById = (id) => ({ chart, folder, [runtime.__testing.getSliceEntityId('folder')]: slice })[id] || find(id);

    runtime.__testing.syncActiveChartDataSlice();

    assert.match(JSON.stringify(chart.getAttribute('babia-bars')), /codexrChartDataSlice__folder/);
    const values = (node) => [node.getAttribute('value'), ...node.children.flatMap(values)];
    assert.ok(values(document.querySelector('#scene')).includes('Only the 20 largest of 35 are drawn.'));
});

test('a message about the chart leaves the panel when a field is picked before its time is over', () => {
    const bars = [
        { id: 'x_axis', fields: ['fileName'], currentField: 'fileName' },
        { id: 'height', fields: ['totalLines', 'functionCount'], currentField: 'totalLines', valueRule: 'numeric-finite' },
    ];
    const boats = [{ id: 'area', fields: ['totalLines'], currentField: 'totalLines' }];
    const chart = createChartEntityForSwitchTest({ id: 'chart', 'babia-boats': 'from: tree; area: totalLines' });
    const { runtime, document } = loadRuntimeWithFakeDom({
        availableCharts: [{ id: 'boats', dimensions: boats }, { id: 'bars', name: 'Bar Chart', dimensions: bars }],
        dimensionsByChart: { boats, bars }, dimensions: boats,
    });
    const find = document.getElementById;
    document.getElementById = (id) => (id === 'chart' ? chart : find(id));
    const all = (node) => [node, ...node.children.flatMap(all)];
    const panel = () => all(document.querySelector('#scene'));
    const says = () => panel().some((node) => node.getAttribute('value') === 'Chart changed to Bar Chart.');
    assert.equal(runtime.selectChart('bars'), true);
    assert.equal(says(), true);
    assert.equal(runtime.openMappingTab('height'), true);

    const options = panel().filter((node) => node.classList.contains('codexr-mapping-ui-option'));
    options.find((node) => node.children[0].getAttribute('value') === 'function Cnt').listeners.click();

    assert.equal(runtime.getState().selectedByDimension.height, 'functionCount');
    assert.equal(says(), false, 'its timer is gone, so nothing else would take it off');
});

test('a constructor or a toString is a row of the list like any other function', () => {
    const compute = loadRuntime().__testing.computeChartDataSlice;
    const rows = ['constructor', 'save', 'toString'].map((functionName, i) => ({ functionName, lineCount: 9 - i }));

    const slice = compute('bars', rows, { x_axis: 'functionName', height: 'lineCount' });

    assert.deepEqual(Array.from(slice, (row) => row.functionName), ['constructor', 'save', 'toString']);
});

test('a flat chart keeps the producer it reads instead of falling back to the main dataset (CHARTS-17)', () => {
    const runtime = loadRuntime();
    const mapping = { x_axis: 'fileName', height: 'totalLines' };
    // The evolution frames and a comparison side are their own producers:
    // building on them must never re-slice the MAIN dataset.
    assert.equal(runtime.buildRuntimeChartData('bars', { from: 'codexrProjectEvolutionData' }, mapping).from, 'codexrProjectEvolutionData');
    assert.equal(runtime.buildRuntimeChartData('bars', { from: 'codexrComparisonDataLeft' }, mapping).from, 'codexrComparisonDataLeft');
    // Leaving a tree chart still swaps the tree for the flat dataset.
    assert.equal(runtime.buildRuntimeChartData('bars', { from: 'tree' }, mapping).from, 'data');
    assert.equal(runtime.buildRuntimeChartData('bars', { from: 'codexrProjectEvolutionTree' }, mapping).from, 'data');
    assert.equal(typeof runtime.prepareChartDataSlice, 'function', 'producers can warm their slice before building on it');
});

// HIST-3: a chart owned by another runtime (a historical comparison side)
// declares its sources; a switch must follow them, not guess from `from`.
test('a chart switch follows the sources the entity declares for each chart type (HIST-3)', () => {
    const runtime = loadRuntime();
    const inlineTree = JSON.stringify([{ name: 'src', uid: 'codexr-left:src', children: [] }]);
    const chart = createChartEntityForSwitchTest({
        'codexr-chart-containment': 'preset: table',
        'babia-bars': { from: 'codexrComparisonDataLeft', x_axis: 'fileName', height: 'totalLines' },
    });
    const asked = [];
    chart.__codexrChartSource = (chartId) => {
        asked.push(chartId);
        return chartId === 'boats' ? { data: inlineTree, field: 'uid' } : { from: 'codexrComparisonDataLeft' };
    };

    // Bars -> Boats: the side's own inline tree, never the normal `tree`.
    assert.equal(runtime.__testing.applyChartTypeToEntity(chart, 'boats', {
        area: 'functionCount', height: 'totalLines', color: 'complexity',
    }), true);
    const boats = chart.getAttribute('babia-boats');
    assert.equal(boats.from, undefined);
    assert.equal(boats.field, 'uid');
    assert.deepEqual(JSON.parse(boats.data), JSON.parse(inlineTree));

    // Boats -> flat: back on the side's own producer, never the normal `data`
    // and with no inline rows left over.
    assert.equal(runtime.__testing.applyChartTypeToEntity(chart, 'cyls', {
        x_axis: 'fileName', height: 'totalLines', radius: 'complexity',
    }), true);
    const cyls = chart.getAttribute('babia-cyls');
    assert.equal(cyls.from, 'codexrComparisonDataLeft');
    assert.equal(cyls.data, undefined);
    assert.deepEqual(asked, ['boats', 'cyls']);

    // A provider that throws or answers nothing leaves the old behaviour.
    const plain = createChartEntityForSwitchTest({ 'babia-bars': { from: 'data', x_axis: 'fileName' } });
    plain.__codexrChartSource = () => { throw new Error('boom'); };
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
        runtime.__testing.applyChartTypeToEntity(plain, 'boats', { area: 'functionCount', height: 'totalLines' });
    } finally {
        console.warn = originalWarn;
    }
    assert.equal(plain.getAttribute('babia-boats').from, 'tree');
});

test('a chart whose default field is zero in every file opens on a field that has values', () => {
    // A folder of HTML, CSS or notes: lines, but not one function.
    const height = { id: 'height', fields: ['classCount', 'totalLines'], currentField: 'totalLines', valueRule: 'numeric-finite' };
    const cyls = [
        { id: 'x_axis', fields: ['fileName'], currentField: 'fileName' },
        height,
        { id: 'radius', fields: ['complexity', 'functionCount', 'totalLines'], currentField: 'complexity', valueRule: 'numeric-positive' },
    ];
    const boats = [{ id: 'area', fields: ['functionCount'], currentField: 'functionCount' }];
    const open = (rows) => {
        const chart = createChartEntityForSwitchTest({ id: 'chart', 'babia-boats': 'from: tree; area: functionCount' });
        const { runtime, document } = loadRuntimeWithFakeDom({
            availableCharts: [{ id: 'boats', dimensions: boats }, { id: 'cyls', dimensions: cyls }],
            dimensionsByChart: { boats, cyls },
            dimensions: boats,
        });
        const data = document.createElement('a-entity');
        data.setAttribute('id', 'data');
        data.sceneEl = document.createElement('a-scene');
        data.components = { 'babia-queryjson': { notiBuffer: { register(callback) { callback(rows); return 1; } } } };
        const find = document.getElementById;
        document.getElementById = (id) => ({ chart, data })[id] || find(id);
        return { changed: runtime.selectChart('cyls'), chart, runtime };
    };

    const lines = open([{ fileName: 'a.html', totalLines: 9, functionCount: 0, complexity: 0 }]);
    assert.equal(lines.changed, true);
    assert.equal(lines.chart.getAttribute('babia-cyls').radius, 'totalLines');
    assert.equal(lines.runtime.getState().selectedByDimension.radius, 'totalLines', 'the panel shows the field in use');

    const values = open([{ fileName: 'a.py', totalLines: 9, functionCount: 1, complexity: 2 }]);
    assert.equal(values.chart.getAttribute('babia-cyls').radius, 'complexity', 'the default stays when it has values');

    // Bars and cylinders divide by the tallest one: zero in every row drew bare axes and an error per frame.
    height.currentField = 'classCount';
    const flat = open([{ fileName: 'a.js', totalLines: 9, classCount: 0, functionCount: 1, complexity: 2 }]);
    assert.equal(flat.chart.getAttribute('babia-cyls').height, 'totalLines');
    assert.equal(flat.chart.getAttribute('babia-cyls').radius, 'complexity');
    const both = open([{ fileName: 'a.html', totalLines: 9, classCount: 0, functionCount: 0, complexity: 0 }]);
    assert.equal(both.chart.getAttribute('babia-cyls').height, 'totalLines');
    assert.equal(both.chart.getAttribute('babia-cyls').radius, 'totalLines');
    height.currentField = 'totalLines';

    // Nothing to draw at all: the chart on the table stays.
    const nothing = open([{ fileName: 'a.py', totalLines: 0, functionCount: 0, complexity: 0 }]);
    assert.equal(nothing.changed, false);
    assert.ok(nothing.chart.getAttribute('babia-boats'));
    assert.equal(nothing.runtime.getState().chartId, 'boats');
});

test('a metric that is zero in every row leaves no rows: a save or one revision of the movie can bring it to zero', () => {
    const compute = loadRuntime().__testing.computeChartDataSlice;
    const rows = [{ fileName: 'a.js', classCount: 0, functionCount: 1 }, { fileName: 'b.js', classCount: 0, functionCount: 2 }];
    for (const chartId of ['bars', 'barsmap', 'cyls', 'cylsmap', 'bubbles']) {
        const mapping = { x_axis: 'fileName', z_axis: 'fileName', height: 'classCount', radius: 'functionCount' };
        assert.equal(compute(chartId, rows, mapping).length, 0, chartId);
        assert.equal(compute(chartId, [...rows, { fileName: 'c.js', classCount: 1, functionCount: 1 }], mapping).length, 3, chartId);
    }
    // The numbers of a person's own file may be all below zero: they have a height.
    assert.equal(compute('bars', [{ city: 'Oslo', degrees: -3 }], { x_axis: 'city', height: 'degrees' }).length, 1);
});

test('a number written as a text is a number for the chart, and nothing is no number', () => {
    const compute = loadRuntime().__testing.computeChartDataSlice;
    const rows = [{ city: 'Oslo', people: '12', code: '007' }, { city: 'Bern', people: '9.50' }, { city: 'Rome', people: null }, { city: 'Kyiv', people: '' }];
    for (const [chartId, mapping] of [['pie', { key: 'city', size: 'people' }], ['bars', { x_axis: 'city', height: 'people' }]]) {
        assert.deepEqual(compute(chartId, rows, mapping).map(({ city, people }) => [city, people]), [['Oslo', 12], ['Bern', 9.5]], chartId);
    }
    assert.equal(compute('bars', rows, { x_axis: 'code', height: 'people' })[0].code, '007', 'a label stays as it is written');
    assert.equal(rows[0].people, '12', 'the rows of the source are not changed');
});

test('chart data slice de-duplicates composite keys without merging neighbouring labels', () => {
    const runtime = loadRuntime();
    const compute = runtime.__testing.computeChartDataSlice;
    // barsmap keys its elements by TWO dimensions (x_axis + z_axis). The key
    // joins both labels with a separator no label can contain, so pairs that
    // would collide under a printable or empty separator stay distinct.
    const mapping = { x_axis: 'folder', z_axis: 'fileName', height: 'totalLines' };
    const rows = [
        { folder: 'a', fileName: 'bc', totalLines: 40 },
        { folder: 'ab', fileName: 'c', totalLines: 30 },
        { folder: 'a|b', fileName: 'c', totalLines: 20 },
        { folder: 'a', fileName: 'b|c', totalLines: 10 },
        // The only genuine duplicate: same folder AND same file name.
        { folder: 'a', fileName: 'bc', totalLines: 5 },
    ];

    const slice = compute('barsmap', rows, mapping);

    assert.equal(slice.length, 4, 'only the genuine (folder, fileName) duplicate collapses');
    assert.deepEqual(
        slice.map((row) => `${row.folder}/${row.fileName}:${row.totalLines}`),
        ['a/bc:40', 'ab/c:30', 'a|b/c:20', 'a/b|c:10'],
        'the highest-ranked row of each key survives, in rank order'
    );
});

test('option labels keep one glyph size whatever the column count, so a short row (Windows, Glow) never outgrows its plate', () => {
    const t = loadRuntime().__testing;
    // A-Frame text advances width / wrap-count per glyph; the label is 1.9x the plate.
    const glyph = (cols) => {
        const width = t.getGridButtonWidth(cols);
        return (width * 1.9) / t.getOptionLabelWrapCount(width);
    };
    const threeColumns = glyph(3);
    assert.equal(t.getOptionLabelWrapCount(t.getGridButtonWidth(3)), 40, 'the three-column rows are unchanged');
    assert.ok(Math.abs(glyph(2) - threeColumns) < threeColumns * 0.03, `two columns: ${glyph(2)} vs ${threeColumns}`);
    assert.ok(Math.abs(glyph(1) - threeColumns) < threeColumns * 0.03, `one column: ${glyph(1)} vs ${threeColumns}`);
    assert.ok(glyph(4) <= threeColumns, 'four narrower columns may shrink, never grow');
});

const { chartTemplates } = require('../../out/core/charts/templateCharts');
const nodesOf = (node) => [node, ...node.children.flatMap(nodesOf)];
const withClass = (document, name) => nodesOf(document.querySelector('#scene')).filter((node) => node.classList.contains(name));
const CITY_FIELDS = Array.from({ length: 33 }, (_, index) => 'field' + index);

/** The controller with the real charts, every dimension with as many fields as a project has. */
function loadCityPanel() {
    const dimensionsByChart = Object.fromEntries(chartTemplates.map((chart) => [chart.id, chart.dimensions.map((dimension) => ({
        id: dimension.name, label: dimension.label, dataType: dimension.dataType,
        fields: dimension.dataType === 'ratio' ? CITY_FIELDS.slice(0, 5) : CITY_FIELDS, currentField: CITY_FIELDS[0],
    }))]));
    const loaded = loadRuntimeWithFakeDom({
        availableCharts: chartTemplates.map((chart) => ({ id: chart.id, name: chart.name, dimensions: dimensionsByChart[chart.id] })),
        dimensionsByChart, dimensions: dimensionsByChart.boats,
    });
    const background = nodesOf(loaded.document.querySelector('#scene')).find((node) => node.tagName === 'a-plane' && node.getAttribute('color') === '#0A1628');
    return { ...loaded, dimensionsByChart, height: () => background.getAttribute('height') };
}

test('every chart and every field of every dimension can be reached through the tabs (#1565)', () => {
    const { runtime, document, dimensionsByChart } = loadCityPanel();
    const tabs = () => withClass(document, 'codexr-mapping-ui-tab').map((node) => node.getAttribute('data-codexr-mapping-tab'));
    for (const chart of chartTemplates) {
        runtime.selectChart(chart.id, { applyToEntities: false });
        assert.deepEqual(tabs(), ['chart', ...chart.dimensions.map((dimension) => dimension.name)], chart.id);
        assert.equal(runtime.openMappingTab('chart'), true);
        assert.deepEqual(withClass(document, 'codexr-mapping-ui-chart-option').map((node) => node.getAttribute('data-codexr-chart-id')), chartTemplates.map(({ id }) => id));
        for (const dimension of dimensionsByChart[chart.id]) {
            withClass(document, 'codexr-mapping-ui-tab').find((node) => node.getAttribute('data-codexr-mapping-tab') === dimension.id).listeners.click();
            assert.deepEqual(withClass(document, 'codexr-mapping-ui-option').map((node) => node.getAttribute('data-codexr-field')), dimension.fields);
        }
    }
});

test('the panel keeps one reasonable size from tab to tab, with everything inside (#1565)', () => {
    const { runtime, document, dimensionsByChart, height } = loadCityPanel();
    const before = height();
    // 0.22 m per unit in a real scene.
    assert.ok(before * 0.22 < 1.3, `${before} units`);
    const scene = document.querySelector('#scene');
    for (const tab of ['chart', ...dimensionsByChart.boats.map(({ id }) => id)]) {
        runtime.openMappingTab(tab);
        assert.equal(height(), before, tab);
        const plates = nodesOf(scene).filter((node) => /codexr-mapping-ui-(tab|option|chart-option)$/.test(node.getAttribute('class') || ''));
        const boxes = plates.map((node) => {
            const [x, y] = node.getAttribute('position').split(' ').map(Number);
            const [rootX, rootY] = node.parentNode.getAttribute('position').split(' ').map(Number);
            return { x: x + rootX, y: y + rootY, w: node.getAttribute('width') / 2, h: node.getAttribute('height') / 2 };
        });
        boxes.forEach((box, index) => {
            assert.ok(Math.abs(box.x) + box.w < 3.1 && box.y + box.h < before / 2 && box.y - box.h > -before / 2, `${tab} ${index} is inside`);
            boxes.slice(index + 1).forEach((other) => {
                assert.ok(Math.abs(box.x - other.x) >= box.w + other.w - 1e-6 || Math.abs(box.y - other.y) >= box.h + other.h - 1e-6, `${tab}: two buttons overlap`);
            });
        });
    }
});

test('a lock while the movie plays leaves the tabs working and the options not', () => {
    const { runtime, document } = loadCityPanel();
    const live = (name) => withClass(document, name).some((node) => node.classList.contains('babiaxraycasterclass'));
    runtime.setMappingControlsEnabled(false, 'Playback running');
    withClass(document, 'codexr-mapping-ui-tab').at(-1).listeners.click();
    assert.deepEqual([live('codexr-mapping-ui-tab'), live('codexr-mapping-ui-option')], [true, false]);
    runtime.setMappingControlsEnabled(true);
    assert.equal(live('codexr-mapping-ui-option'), true);
    runtime.setVisible(false);
    assert.deepEqual([live('codexr-mapping-ui-tab'), live('codexr-mapping-ui-option')], [false, false]);
});

test('the panel is never over the table, wherever the person stands (#1564)', () => {
    const template = fs.readFileSync(path.resolve(__dirname, '../../templates/xr/file/xr-visualization.html'), 'utf8');
    const drawn = template.match(/codexr-analysis-table="mode: single; width: ([\d.]+); depth: ([\d.]+); anchorX: 0; anchorY: 1; anchorZ: (-\d+)"/);
    const processor = fs.readFileSync(path.resolve(__dirname, '../../src/core/charts/processing/templateProcessor.ts'), 'utf8');
    const known = processor.match(/table: \{ anchorX: 0, anchorY: [\d.]+, anchorZ: (-\d+), width: ([\d.]+), depth: ([\d.]+) \}/);
    assert.deepEqual([known[2], known[3], known[1]], [drawn[1], drawn[2], drawn[3]], 'the generator knows the table of the template');

    const clearOfTable = loadRuntime().__testing.clearOfTable;
    const table = { anchorX: 0, anchorZ: -18, width: Number(drawn[1]), depth: Number(drawn[2]) };
    const tilt = -28 * Math.PI / 180;
    const config = { panelScale: 0.22, panelRotation: '-28 -138 0', adaptiveCorner: { table } };
    for (const side of [1, -1]) {
        for (let step = 0; step < 72; step += 1) {
            for (const far of [2, 4.5, 8]) {
                const angle = step * 5 * Math.PI / 180;
                const person = { x: Math.sin(angle) * far * 1.4, y: 1.7, z: -18 + Math.cos(angle) * far };
                const at = clearOfTable(config, side, { x: side * 3.427, y: 1.24, z: -16.3 }, person);
                const yaw = Math.atan2(person.x - at.x, person.z - at.z);
                for (const u of [-3.1, 3.1]) {
                    // The sizes of a panel not drawn yet: its background has no height.
                    for (const v of [0, 0.9]) {
                        const x = at.x + 0.22 * (u * Math.cos(yaw) + v * Math.sin(tilt) * Math.sin(yaw));
                        assert.ok(side * x > table.width / 2 + 0.04, `side ${side}, person ${JSON.stringify(person)}: ${x}`);
                    }
                }
            }
        }
    }
});

test('mapping UI restores independent normal and historical mappings', () => {
    const { runtime } = loadRuntimeWithFakeDom({
        dimensions: [
            {
                id: 'area',
                label: 'Area',
                currentField: 'functionCount',
                fields: ['functionCount', 'fileSizeBytes', 'codeRatio'],
            },
            {
                id: 'height',
                label: 'Height',
                currentField: 'totalLines',
                fields: ['totalLines', 'commentLines'],
            },
            {
                id: 'color',
                label: 'Color',
                currentField: 'language',
                fields: ['language', 'cyclomaticComplexityNumber'],
            },
        ],
    });

    assert.equal(runtime.getMappingContext(), 'normal-analysis');
    assert.deepEqual(plain(runtime.getState().lastKnownGoodMapping), {
        area: 'functionCount',
        height: 'totalLines',
        color: 'language',
    });

    runtime.restoreState({
        selectedByDimension: {
            area: 'fileSizeBytes',
            height: 'totalLines',
            color: 'language',
        },
        lastKnownGoodMapping: {
            area: 'fileSizeBytes',
            height: 'totalLines',
            color: 'language',
        },
    });

    runtime.switchMappingContext('historical-comparison');
    assert.equal(runtime.getMappingContext(), 'historical-comparison');
    assert.deepEqual(plain(runtime.getState().lastKnownGoodMapping), {
        area: 'functionCount',
        height: 'totalLines',
        color: 'language',
    });

    runtime.restoreState({
        selectedByDimension: {
            area: 'codeRatio',
            height: 'commentLines',
            color: 'cyclomaticComplexityNumber',
        },
        lastKnownGoodMapping: {
            area: 'codeRatio',
            height: 'commentLines',
            color: 'cyclomaticComplexityNumber',
        },
    });

    runtime.switchMappingContext('normal-analysis');
    assert.deepEqual(plain(runtime.getState().lastKnownGoodMapping), {
        area: 'fileSizeBytes',
        height: 'totalLines',
        color: 'language',
    });

    runtime.switchMappingContext('historical-comparison');
    assert.deepEqual(plain(runtime.getState().lastKnownGoodMapping), {
        area: 'codeRatio',
        height: 'commentLines',
        color: 'cyclomaticComplexityNumber',
    });
});

test('mapping updates preserve each comparison chart datasource and chart-specific options', () => {
    const runtime = loadRuntime();
    const leftChart = {
        getAttribute(componentName) {
            assert.equal(componentName, 'babia-boats');
            return {
                from: 'codexrComparisonTreeLeft',
                area: 'functionCount',
                height: 'totalLines',
                color: 'cyclomaticComplexityNumber',
                legend: true,
            };
        },
    };
    const rightChart = {
        getAttribute() {
            return {
                from: 'codexrComparisonTreeRight',
                area: 'functionCount',
                height: 'totalLines',
                color: 'cyclomaticComplexityNumber',
                legend: false,
            };
        },
    };

    const mapping = {
        area: 'commentLines',
        height: 'maxFunctionParameters',
        color: 'cyclomaticComplexityNumber',
    };
    const leftUpdate = runtime.__testing.buildChartComponentUpdate(leftChart, 'babia-boats', mapping);
    const rightUpdate = runtime.__testing.buildChartComponentUpdate(rightChart, 'babia-boats', mapping);

    assert.deepEqual(
        JSON.parse(JSON.stringify(leftUpdate)),
        {
            from: 'codexrComparisonTreeLeft',
            area: 'commentLines',
            height: 'maxFunctionParameters',
            color: 'cyclomaticComplexityNumber',
            legend: true,
        },
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(rightUpdate)),
        {
            from: 'codexrComparisonTreeRight',
            area: 'commentLines',
            height: 'maxFunctionParameters',
            color: 'cyclomaticComplexityNumber',
            legend: false,
        },
    );

    assert.equal(runtime.__testing.isHierarchicalChart('codexr-boats'), false);
});

test('mapping UI disables raycast interaction for hidden views', () => {
    assert.match(runtimeSource, /function setEntityInteractionEnabled\(entity, enabled\)/);
    assert.match(runtimeSource, /function syncPanelViewInteraction\(viewId\)/);
    assert.match(runtimeSource, /state\.visible && state\.activePanelView === viewId/);
    assert.match(runtimeSource, /refs\.rowsRoot\.setAttribute\('visible', nextViewId === 'mapping'\)/);
    assert.match(runtimeSource, /refs\.tabsRoot\.setAttribute\('visible', nextViewId === 'mapping'\)/);
    assert.match(runtimeSource, /new root\.MutationObserver/);
    assert.match(runtimeSource, /observer\.observe\(content, \{ childList: true, subtree: true \}\)/);
    assert.match(runtimeSource, /querySelectorAll\('\[data-codexr-interactive="true"\]'\)/);
    assert.match(runtimeSource, /control\.classList\.remove\('babiaxraycasterclass'\)/);
    assert.match(runtimeSource, /syncPanelInteractions\(\)/);
    assert.match(runtimeSource, /data-codexr-interactive/);
});

test('mapping UI disables interactive controls added to hidden panel views after registration', () => {
    const { runtime, document } = loadRuntimeWithFakeDom();
    const content = document.createElement('a-entity');

    runtime.registerPanelView({
        id: 'visualization-mode',
        title: 'Visualization mode',
        content,
        headerButton: true,
    });

    const lateButton = document.createElement('a-plane');
    lateButton.setAttribute('class', 'babiaxraycasterclass codexr-analysis-mode-option');
    lateButton.setAttribute('data-codexr-interactive', 'true');
    content.appendChild(lateButton);

    assert.equal(runtime.getActivePanelView(), 'mapping');
    assert.equal(lateButton.classList.contains('babiaxraycasterclass'), false);

    runtime.showPanelView('visualization-mode');
    assert.equal(lateButton.classList.contains('babiaxraycasterclass'), true);

    runtime.showPanelView('mapping');
    assert.equal(lateButton.classList.contains('babiaxraycasterclass'), false);
});

// The fake document only indexes ids handed to createElement, and the runtime
// stamps the id afterwards — so header buttons are found by walking the scene.
function findEntityById(document, id) {
    const seen = new Set();
    const queue = [document.querySelector('#scene')].filter(Boolean);
    while (queue.length) {
        const node = queue.shift();
        if (!node || seen.has(node)) { continue; }
        seen.add(node);
        if (node.getAttribute && node.getAttribute('id') === id) { return node; }
        (node.children || []).forEach((child) => queue.push(child));
    }
    return null;
}

test('a header button carries a word, sizes its text and can mean something', () => {
    // The analysis selector used to be a 0.34 square with the letter 'V' — at
    // the panel's 0.2 world scale that is a ~7 cm plate holding a ~5 mm glyph
    // that says nothing about where it leads.
    const { runtime, document } = loadRuntimeWithFakeDom();

    runtime.registerPanelView({
        id: 'visualization-mode',
        title: 'Visualization mode',
        buttonLabel: 'Analyses',
        buttonWidth: 0.9,
        buttonColor: '#0e7490',
        content: document.createElement('a-entity'),
        headerButton: true,
    });
    const button = findEntityById(document, 'codexrMappingUiView-visualization-mode');

    assert.ok(button, 'the header button keeps its id — the mode harness clicks it');
    assert.equal(button.getAttribute('width'), 0.9);
    assert.equal(button.getAttribute('text').value, 'Analyses', 'the label is not truncated to one letter');
    // Text scales with the plate instead of the inherited width: 1.
    assert.equal(button.getAttribute('text').width, 0.9 * 1.9);
    assert.equal(button.getAttribute('material').color, '#0e7490');

    // A declared colour outranks the open/closed default, and can be changed
    // while the scene runs: that is how the button follows the active analysis.
    runtime.showPanelView('visualization-mode');
    assert.equal(button.getAttribute('material').color, '#0e7490', 'the declared colour survives opening the view');
    assert.equal(runtime.setPanelViewButtonColor('visualization-mode', '#7c3aed'), true);
    assert.equal(button.getAttribute('material').color, '#7c3aed');
    assert.equal(runtime.setPanelViewButtonColor('not-a-view', '#000000'), false);

    // Without a declared colour the button still reports whether its view is
    // open, so any future header button keeps the old behaviour.
    const { runtime: plainRuntime, document: plainDocument } = loadRuntimeWithFakeDom();
    plainRuntime.registerPanelView({
        id: 'plain-view',
        title: 'Plain view',
        content: plainDocument.createElement('a-entity'),
        headerButton: true,
    });
    const plainButton = findEntityById(plainDocument, 'codexrMappingUiView-plain-view');
    assert.equal(plainButton.getAttribute('width'), 0.34, 'the square plate stays the default');
    assert.equal(plainButton.getAttribute('text').value, 'Plain view', 'the title is the fallback label');
    assert.equal(plainButton.getAttribute('material').color, '#0e7490');
    plainRuntime.showPanelView('plain-view');
    assert.equal(plainButton.getAttribute('material').color, '#be123c');
});

test('header buttons are laid out by width, clear of the toggle and the title', () => {
    // The old layout stepped by a fixed 0.42 pitch, which only works while
    // every button is the same 0.34 square.
    const { runtime, document } = loadRuntimeWithFakeDom();
    runtime.registerPanelView({
        id: 'visualization-mode',
        title: 'Visualization mode',
        buttonLabel: 'Analyses',
        buttonWidth: 0.9,
        content: document.createElement('a-entity'),
        headerButton: true,
    });
    runtime.registerPanelView({
        id: 'second-view',
        title: 'Second',
        content: document.createElement('a-entity'),
        headerButton: true,
    });

    const readX = (id) => Number(String(findEntityById(document, id).getAttribute('position')).split(' ')[0]);
    const wide = readX('codexrMappingUiView-visualization-mode');
    const square = readX('codexrMappingUiView-second-view');
    const toggleLeft = 3.1 - 0.15 - 0.17;

    // Right edge of the wide button sits one gap left of the +/- toggle.
    assert.ok(Math.abs((wide + 0.45) - (toggleLeft - 0.08)) < 0.0001);
    // The square one follows it, still one gap apart, and neither reaches the
    // title backdrop (which ends at x = 1.35).
    assert.ok(Math.abs((square + 0.17) - (wide - 0.45 - 0.08)) < 0.0001);
    assert.ok((square - 0.17) > 1.35, 'header buttons never overlap the panel title');
});

function findEntity(document, predicate) {
    const queue = [document.querySelector('#scene')].filter(Boolean);
    const seen = new Set();
    while (queue.length) {
        const node = queue.shift();
        if (!node || seen.has(node)) { continue; }
        seen.add(node);
        if (predicate(node)) { return node; }
        (node.children || []).forEach((child) => queue.push(child));
    }
    return null;
}

test('the title backdrop follows the title and stays clear of the header buttons (night 11-dic)', () => {
    // The backdrop was a fixed 2.7 m: "Code-XR Field Mapping" measures 3.1 m and
    // "Field Mapping - Project evolution" 4.4 m, so both hung off the plate.
    const { runtime, document } = loadRuntimeWithFakeDom();
    runtime.registerPanelView({
        id: 'visualization-mode', title: 'Visualization mode', buttonLabel: 'Analyses', buttonWidth: 0.9,
        content: document.createElement('a-entity'), headerButton: true,
    });
    const view = (title) => {
        runtime.registerPanelView({ id: 'long-title', title, content: document.createElement('a-entity'), panelHeight: 6.45 });
        runtime.showPanelView('long-title');
    };
    const title = () => findEntity(document, (node) => node.tagName === 'a-text' && node.getAttribute('align') === 'center' && node.getAttribute('color') === '#eaf4ff');
    const backdrop = () => findEntity(document, (node) => node.tagName === 'a-plane' && node.getAttribute('color') === '#0b4f6c');
    const buttonLeft = () => {
        const button = findEntityById(document, 'codexrMappingUiView-visualization-mode');
        return Number(String(button.getAttribute('position')).split(' ')[0]) - 0.45;
    };

    view('Field Mapping - Project evolution');
    // Before the font loads the title is estimated at 0.15 m per character, at the text's current scale.
    const estimate = 'Field Mapping - Project evolution'.length * 0.15 * Number(title().getAttribute('width')) / 7;
    assert.equal(title().getAttribute('value'), 'Field Mapping - Project evolution');
    assert.ok(Number(backdrop().getAttribute('width')) > 2.7, 'the plate grows past its old fixed width');
    assert.ok(Number(backdrop().getAttribute('width')) >= estimate, `the backdrop (${backdrop().getAttribute('width')} m) covers the title (${estimate} m)`);
    assert.ok(Number(backdrop().getAttribute('width')) / 2 <= buttonLeft(), 'the backdrop ends before the header buttons');

    // A title too long for the header line is scaled down to fit instead of running under the buttons.
    view('A title so long that it could never fit on the header line of the panel');
    assert.ok(Number(title().getAttribute('width')) < 7, 'the long title is scaled down');
    assert.ok(Number(backdrop().getAttribute('width')) / 2 <= buttonLeft() + 1e-9);

    // A short title keeps the original plate and the full text size.
    view('Short');
    assert.equal(Number(backdrop().getAttribute('width')), 2.7);
    assert.equal(Number(title().getAttribute('width')), 7);
});

test('mapping UI emits confirmed mappings for local and collaborative updates', () => {
    assert.match(runtimeSource, /function notifyMappingConfirmed\(mapping\)/);
    assert.match(runtimeSource, /new root\.CustomEvent\('codexr-mapping-confirmed'/);
    assert.match(runtimeSource, /notifyMappingConfirmed\(state\.lastKnownGoodMapping\)/);
});

test('mapping UI runtime keeps the user-facing rollback message centered on Babia chart failures', () => {
    assert.match(runtimeSource, /function buildFriendlyInvalidMappingMessage\(config, dimensionId, fieldName, reason, includeRestoreLine\)/);
    assert.match(runtimeSource, /caused an invalid chart for/);
    assert.match(runtimeSource, /Code-XR restored the last valid mapping to keep the visualization stable\./);
    assert.match(runtimeSource, /Code-XR blocked this option because Babia failed the last time it was used\./);
    assert.match(runtimeSource, /Try another field for this axis\./);
    assert.match(runtimeSource, /setStatusMessage\(friendlyMessage, 'error', 4800\);/);
    assert.match(runtimeSource, /setStatusMessage\(invalidOptionReason, 'error', 3600\);/);
});

test('a field somebody else picks reaches this page, and only this page\'s own picks are shared (#1177)', () => {
    const facets = {};
    const client = {
        createSharedInteraction(options) {
            facets[options.facet] = { ...options, shared: [] };
            return {
                share: (value) => facets[options.facet].shared.push(['chart', value]),
                shareItem: (key, value) => facets[options.facet].shared.push([key, value]),
                retry() {},
            };
        },
    };
    const dimension = (id, fields) => ({
        id, label: id, defaultField: fields[0], currentField: fields[0], options: fields.map((field) => ({ value: field, label: field })),
    });
    const { runtime } = loadRuntimeWithFakeDom({
        dimensions: [dimension('height', ['totalLines', 'complexity']), dimension('area', ['functionCount', 'totalLines'])],
        currentMapping: { height: 'totalLines', area: 'functionCount' },
    }, { CodeXRCollaborationRuntime: { getClient: () => client } });
    runtime.autoInit?.();
    const facet = facets['mapping:classic'] || Object.values(facets)[0];
    assert.ok(facet, 'the mapping on the table is a shared facet');
    assert.equal(facet.context(), 'mapping');
    assert.ok(Object.keys(facet.items()).every((key) => key.startsWith('boats|')));
    assert.deepEqual(facet.shared, [], 'drawing the panel shares nothing');
});

test('#1430 coming back to an analysis puts on it the fields of the room, though this page took them before', () => {
    const later = [];
    const rooms = {};
    const client = {
        // As the real one: an entry it applied once is settled, and only reapply() puts it on the scene again.
        createSharedInteraction(options) {
            const room = rooms[options.facet] = { settled: true, entry: null };
            const run = () => { room.settled = options.apply(room.entry, {}) !== false; };
            return { share() {}, shareItem() {}, retry() { if (room.entry && !room.settled) { run(); } }, reapply() { if (room.entry) { run(); } } };
        },
    };
    const { runtime } = loadRuntimeWithFakeDom({
        dimensions: [{ id: 'height', label: 'height', defaultField: 'totalLines', currentField: 'totalLines', options: ['totalLines', 'complexity'].map((field) => ({ value: field, label: field })) }],
        currentMapping: { height: 'totalLines' },
    }, { CodeXRCollaborationRuntime: { getClient: () => client }, setTimeout: (run, ms) => { if (ms === 0) { later.push(run); } return 1; } });
    runtime.autoInit?.();
    const show = (contextId) => {
        runtime.switchMappingContext(contextId, { applyToEntities: false });
        later.splice(0).forEach((run) => run());
        return runtime.getState().selectedByDimension.height;
    };
    assert.equal(show('project-evolution'), 'totalLines');
    // Picked here and sent, but the analysis changed before this page had checked it.
    rooms['mapping:project-evolution'].entry = { items: { 'boats|height': 'complexity' } };
    assert.equal(show('normal-analysis'), 'totalLines');
    assert.equal(show('project-evolution'), 'complexity');
});
