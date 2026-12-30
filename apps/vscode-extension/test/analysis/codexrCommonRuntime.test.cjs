const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');
const runtimeSource = readAssembledRuntime('common', 'codexrCommonRuntime.js');
const componentsInventoryPath = path.join(projectRoot, 'templates', 'components', 'COMPONENTS.md');
const manualHarnessPath = path.join(projectRoot, 'test', 'manual', 'xr-mode-cycle-harness.html');

function createElement(tagName) {
    const attributes = {};
    const children = [];
    return {
        tagName,
        attributes,
        children,
        object3D: {
            lookedAt: null,
            lookAt(position) {
                this.lookedAt = position;
            },
        },
        classList: {
            values: new Set(),
            add(value) {
                this.values.add(value);
            },
        },
        setAttribute(name, value) {
            attributes[name] = value;
        },
        getAttribute(name) {
            return attributes[name];
        },
        appendChild(child) {
            children.push(child);
            child.parentNode = this;
        },
        removeChild(child) {
            const index = children.indexOf(child);
            if (index >= 0) {
                children.splice(index, 1);
            }
            child.parentNode = null;
        },
        setObject3D(name, object) {
            this.object3D[name] = object;
        },
    };
}

function loadRuntime() {
    const context = {
        module: { exports: {} },
        document: {
            createElement,
        },
        THREE: {
            Vector3: class Vector3 {
                constructor(x = 0, y = 0, z = 0) {
                    this.x = x;
                    this.y = y;
                    this.z = z;
                }
            },
            MeshBasicMaterial: class MeshBasicMaterial {
                constructor(options) {
                    this.options = options;
                }
            },
            Mesh: class Mesh {
                constructor(geometry, material) {
                    this.geometry = geometry;
                    this.material = material;
                    this.position = {
                        set(x, y, z) {
                            this.x = x;
                            this.y = y;
                            this.z = z;
                        },
                    };
                }
            },
            BoxGeometry: class BoxGeometry {},
            SphereGeometry: class SphereGeometry {},
        },
    };
    context.window = context;
    context.globalThis = context;
    vm.runInNewContext(runtimeSource, context, { filename: 'codexrCommonRuntime.js' });
    return context;
}

test('common runtime exposes reusable component helpers', () => {
    const context = loadRuntime();
    const runtime = context.CodeXRCommonRuntime;

    assert.equal(typeof runtime.createTooltip, 'function');
    assert.equal(typeof runtime.updateTooltip, 'function');
    assert.equal(typeof runtime.updateTooltipConnector, 'function');
    assert.equal(typeof runtime.hideTooltip, 'function');
    assert.equal(typeof runtime.faceCamera, 'function');
    assert.equal(typeof runtime.faceCameraYaw, 'function');
    assert.equal(typeof runtime.attachPickHitbox, 'function');
    assert.equal(typeof runtime.truncateText, 'function');
    assert.equal(typeof runtime.createEntity, 'function');
    assert.equal(typeof runtime.resolvePanelPlacement, 'function');
});

test('common tooltip creates the shared visual legend structure and updates content', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const tooltip = runtime.createTooltip({ accentColor: '#22d3ee' });

    assert.ok(tooltip.root);
    // border, background, left accent bar, header divider, title, subtitle, primary, secondary.
    assert.equal(tooltip.root.children.length, 8);
    assert.equal(tooltip.root.getAttribute('visible'), false);

    runtime.updateTooltip(tooltip, {
        title: 'Dependency node',
        subtitle: 'src/service.ts',
        primary: 'Fan-in 4 | Fan-out 6',
        secondary: 'TypeScript | exact',
    }, { x: 1, y: 2, z: 3 }, { width: 4.35, height: 1.78 });

    assert.equal(tooltip.root.getAttribute('visible'), true);
    assert.equal(tooltip.root.getAttribute('position'), '1 2 3');
    assert.equal(tooltip.background.getAttribute('width'), 4.35);
    assert.equal(tooltip.background.getAttribute('height'), 1.78);
    assert.ok(tooltip.root.getAttribute('animation__codexr_tooltip_in'));
    assert.equal(tooltip.title.getAttribute('value'), 'Dependency node');
    assert.equal(tooltip.primary.getAttribute('visible'), true);

    runtime.hideTooltip(tooltip);
    assert.equal(tooltip.root.getAttribute('visible'), false);
});

test('the rows of a tooltip can give long labels their share of the card', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const tooltip = runtime.createTooltip({ accentColor: '#22d3ee' });
    runtime.updateTooltip(tooltip, { title: 'a.ts', rows: [{ label: 'Cyclomatic density', value: '0.2' }] }, { x: 0, y: 0, z: 0 },
        { width: 2, rowLabelShare: 0.6, rowLabelLength: 20, rowValueLength: 8 });
    const [{ label, value }] = tooltip.rows;
    assert.equal(label.getAttribute('wrap-count'), 20);
    assert.equal(value.getAttribute('wrap-count'), 8);
    assert.ok(label.getAttribute('width') > value.getAttribute('width'));
});

test('common tooltip supports autosized label-value rows without breaking legacy fields', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const tooltip = runtime.createTooltip({ accentColor: '#22d3ee', width: 4.5 });

    runtime.updateTooltip(tooltip, {
        title: 'auth.ts',
        subtitle: 'src/services/auth.ts',
        rows: [
            { label: 'Type', value: 'Building' },
            { label: 'lineCount', value: '420' },
            { label: 'complexity', value: '9' },
            { label: 'Visual height', value: '1.150' },
        ],
    }, { x: 1, y: 2, z: 3 }, { width: 5.25, minHeight: 1.1 });

    assert.equal(tooltip.root.getAttribute('visible'), true);
    assert.ok(tooltip.background.getAttribute('height') >= 1.1);
    assert.ok(tooltip.rows.length >= 4);
    assert.equal(tooltip.rows[0].label.getAttribute('value'), 'Type');
    assert.equal(tooltip.rows[0].value.getAttribute('value'), 'Building');
    assert.equal(tooltip.primary.getAttribute('visible'), false);
    assert.equal(tooltip.secondary.getAttribute('visible'), false);

    runtime.updateTooltip(tooltip, {
        title: 'Fallback',
        primary: 'A',
        secondary: 'B',
    }, { x: 0, y: 0, z: 0 }, { width: 4.35, height: 1.2 });

    assert.equal(tooltip.primary.getAttribute('visible'), true);
    assert.equal(tooltip.secondary.getAttribute('visible'), true);
    assert.equal(tooltip.rows[0].label.getAttribute('visible'), false);
});

test('common tooltip supports compact pinned connectors to selected geometry', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const host = createElement('a-entity');
    const tooltip = runtime.createTooltip({ accentColor: '#22d3ee', width: 3.6 });
    host.appendChild(tooltip.root);

    runtime.updateTooltip(tooltip, {
        title: 'Pinned',
        subtitle: 'src/file.ts',
        rows: [
            { label: 'Type', value: 'Building' },
            { label: 'Lines', value: '42' },
        ],
    }, { x: 1, y: 2, z: 3 }, {
        width: 3.6,
        minHeight: .9,
        connectorTarget: { x: .25, y: .4, z: -.5 },
        connectorColor: '#86efac',
    });

    assert.equal(tooltip.root.getAttribute('visible'), true);
    assert.ok(tooltip.background.getAttribute('width') <= 3.6);
    assert.ok(tooltip.connectorRoot);
    assert.equal(tooltip.connectorRoot.getAttribute('visible'), true);
    assert.equal(tooltip.connectorMarker.getAttribute('position'), '0.25 0.445 -0.5');
    assert.match(tooltip.connectorLine.getAttribute('line').start, /1 /);
    assert.match(tooltip.connectorLine.getAttribute('line').end, /0\.25 0\.445 -0\.5/);

    runtime.hideTooltip(tooltip);
    assert.equal(tooltip.connectorRoot.getAttribute('visible'), false);
});

test('common tooltip reserves footer room for action buttons', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const tooltip = runtime.createTooltip({ accentColor: '#f59e0b', width: 3.55 });

    runtime.updateTooltip(tooltip, {
        title: 'folder',
        subtitle: 'src/tools',
        primary: 'Fan-in 2   Fan-out 4',
        secondary: 'Relations 12   Cycle 0   Lines 884',
    }, { x: 0, y: 1, z: 0 }, {
        width: 3.55,
        height: 1.52,
        footerReserve: .28,
    });

    const primaryY = Number(String(tooltip.primary.getAttribute('position')).split(' ')[1]);
    const secondaryY = Number(String(tooltip.secondary.getAttribute('position')).split(' ')[1]);
    assert.ok(primaryY > secondaryY);
    assert.ok(secondaryY > -0.42);
});

test('legendSlotPosition lays legends out in a non-overlapping grid', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    assert.equal(typeof runtime.legendSlotPosition, 'function');

    const opts = { perRow: 2, cardWidth: 2.5, cardHeight: 1.85, gapX: 0.34, gapY: 0.3, originY: 3, z: 0.18 };
    const count = 5;
    const boxes = [];
    for (let i = 0; i < count; i++) {
        const p = runtime.legendSlotPosition(i, count, opts);
        assert.equal(p.z, 0.18);
        boxes.push({
            minX: p.x - opts.cardWidth / 2, maxX: p.x + opts.cardWidth / 2,
            minY: p.y - opts.cardHeight / 2, maxY: p.y + opts.cardHeight / 2,
        });
    }
    // No two slots overlap in both axes (cards are the full slot size).
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i]; const b = boxes[j];
            const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
            const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
            assert.ok(!(ox > 0.001 && oy > 0.001), `slots ${i} and ${j} overlap`);
        }
    }
    // Each row is centered on x = 0.
    const first = runtime.legendSlotPosition(0, 2, opts);
    const second = runtime.legendSlotPosition(1, 2, opts);
    assert.ok(Math.abs(first.x + second.x) < 1e-6);
});

test('legendSlotPosition with maxRows grows sideways instead of climbing (PANELS-7)', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const opts = { perRow: 2, maxRows: 2, cardWidth: 2.5, cardHeight: 1.85, gapX: 0.34, gapY: 0.3, originY: 0 };
    // The dependency graph's full stack: six pinned cards plus one hovered.
    for (const count of [1, 2, 3, 4, 5, 6, 7]) {
        const rows = new Set();
        const boxes = [];
        for (let i = 0; i < count; i++) {
            const p = runtime.legendSlotPosition(i, count, opts);
            rows.add(p.y);
            boxes.push({ x: p.x, y: p.y });
        }
        assert.ok(rows.size <= 2, `${count} cards use ${rows.size} rows`);
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const ox = opts.cardWidth - Math.abs(boxes[i].x - boxes[j].x);
                const oy = opts.cardHeight - Math.abs(boxes[i].y - boxes[j].y);
                assert.ok(!(ox > 0.001 && oy > 0.001), `${count} cards: slots ${i} and ${j} overlap`);
            }
        }
    }
    // Without maxRows the old behaviour is kept: six cards, three rows.
    const legacy = new Set([0, 1, 2, 3, 4, 5].map((i) => runtime.legendSlotPosition(i, 6, { ...opts, maxRows: 0 }).y));
    assert.equal(legacy.size, 3);
});

test('common faceCamera and hitbox helpers tolerate missing scene state', () => {
    const context = loadRuntime();
    const runtime = context.CodeXRCommonRuntime;
    const entity = createElement('a-entity');

    assert.equal(runtime.faceCamera(entity, null), false);
    assert.equal(runtime.faceCamera(entity, {
        camera: {
            getWorldPosition(position) {
                position.x = 4;
                position.y = 5;
                position.z = 6;
            },
        },
    }), true);
    assert.equal(entity.object3D.lookedAt.x, 4);
    assert.equal(entity.object3D.lookedAt.y, 5);
    assert.equal(entity.object3D.lookedAt.z, 6);

    const hitbox = runtime.attachPickHitbox(entity, {
        shape: 'box',
        radius: 0.2,
        height: 0.4,
        raycastClass: 'babiaxraycasterclass',
    });
    assert.ok(hitbox);
    assert.ok(entity.classList.values.has('babiaxraycasterclass'));
    assert.equal(entity.getAttribute('data-codexr-interactive'), 'true');
});

test('the assembled common runtime keeps the lint rules its single file had (its parts do not parse alone)', async () => {
    const { ESLint } = require('eslint');
    const eslint = new ESLint({ cwd: projectRoot });
    const [result] = await eslint.lintText(runtimeSource, { filePath: 'templates/components/common/codexrCommonRuntime.js' });
    assert.deepEqual(result.messages.map((message) => `${message.line}: ${message.message}`), []);
});

test('components inventory documents common runtime and load-order rules', () => {
    const inventory = fs.readFileSync(componentsInventoryPath, 'utf8');

    assert.match(inventory, /common\/codexrCommonRuntime\.js/);
    assert.match(inventory, /CodeXRCommonRuntime/);
    assert.match(inventory, /dependency-graph\/dependencyGraphRuntime\.js/);
    assert.match(inventory, /Recommended Load Order/);
    assert.ok(inventory.indexOf('common/codexrCommonRuntime.js') < inventory.indexOf('codexr/dependency-graph/dependencyGraphRuntime.js'));
    assert.match(inventory, /logic that is useful to more than one component/);
});

test('manual XR mode harness loads common runtime before component runtimes that consume it', () => {
    const harness = fs.readFileSync(manualHarnessPath, 'utf8');

    assert.ok(harness.includes('assembled/codexrCommonRuntime.js'));
    assert.ok(harness.indexOf('assembled/codexrCommonRuntime.js') < harness.indexOf('xrChartMappingUiRuntime.js'));
    assert.ok(harness.indexOf('assembled/codexrCommonRuntime.js') < harness.indexOf('historicalComparisonRuntime.js'));
    assert.ok(harness.indexOf('assembled/codexrCommonRuntime.js') < harness.indexOf('dependencyGraphRuntime.js'));
});

// XR epic, story S1 (audit PANELS-1 and PANELS-4). A-Frame 1.7.1 draws
// transparent objects in DOM order, not by distance, so a card whose surfaces
// skip the depth test is painted over by every screen behind it; and a card
// the pointer ray cannot hit lets clicks fall through to the screen behind it.
test('tooltip cards are depth-tested, opaque and absorb the pointer ray', () => {
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const host = createElement('a-entity');
    const tooltip = runtime.createTooltip({ accentColor: '#22d3ee', width: 3.6 });
    host.appendChild(tooltip.root);
    runtime.updateTooltip(tooltip, { title: 'dependentium', rows: [{ label: 'Fan-in', value: '46' }] },
        { x: 0, y: 0, z: 0 }, { connectorTarget: { x: 0, y: -1, z: 0 } });

    for (const name of ['border', 'background', 'accent', 'divider', 'connectorMarker']) {
        assert.doesNotMatch(String(tooltip[name].getAttribute('material')), /depthTest\s*:\s*false/, name);
    }
    const background = String(tooltip.background.getAttribute('material'));
    assert.doesNotMatch(background, /opacity/);
    assert.doesNotMatch(background, /transparent\s*:\s*true/);
    assert.equal(tooltip.background.getAttribute('class'), 'babiaxraycasterclass');
    assert.equal(runtime.createTooltip({ raycastClass: '' }).background.getAttribute('class'), '');
});

test('shared panel placement: same obstacles as the screens, occlusion, room clamp (PANELS-3/9, #103)', () => {
    // The registry the non-screen panels go through looks for exactly what
    // the screens' placementRegistry looks for.
    assert.match(runtimeSource, /querySelectorAll\?\.\('\[id\^="codexrVirtualScreenRoot"\]'\)/);
    assert.match(runtimeSource, /querySelectorAll\?\.\('\[data-codexr-panel-obstacle\]'\)/);
    assert.match(runtimeSource, /'#codexr-analysis-table-geometry'/);
    assert.match(runtimeSource, /PANEL_TABLE_CHART_HEADROOM = 2\.2/);
    const screenRegistry = fs.readFileSync(path.join(projectRoot, 'templates', 'components', 'codexr', 'virtual-screen',
        'virtualScreenRuntime', 'placementRegistry.js'), 'utf8');
    assert.match(screenRegistry, /DEFAULT_TABLE_CHART_HEADROOM = 2\.2/);
    // Hidden children (closed menus, idle video planes) do not count.
    assert.match(runtimeSource, /traverseVisible/);
    // Nothing free keeps the target, clamped into the room.
    assert.match(runtimeSource, /return result\(start, false\)/);
    assert.match(runtimeSource, /const start = clampBoxIntoRoom\(/);
    // Without THREE (DOM-only pages, node) the target comes back untouched.
    const runtime = loadRuntime().CodeXRCommonRuntime;
    const placed = runtime.resolvePanelPlacement(null, { x: 1, y: 2, z: 3 }, {});
    assert.deepEqual({ ...placed }, { x: 1, y: 2, z: 3, free: false });
    // Behaviour in the real scene: npm run test:xr-panel-placement-harness.
});
