// == dependencyGraphRuntime.js | scalesAndControls (assembled per manifest.json; see COMPONENTS.md) ==
  function openDirectory(relativePath) {
    publishState({
      scope: { kind: 'directory', relativePath: normalizeRelativePath(relativePath) }
    });
  }

  function openFile(relativePath) {
    var normalized = normalizeRelativePath(relativePath);
    if (!normalized) { return; }
    // Extracting a file's symbols is a server-side analysis: an exported copy
    // can only drill into files whose dataset was cached before export.
    if (client()?.isOfflineExport?.()) {
      if (state.fileDatasets[normalized]) {
        publishState({ scope: { kind: 'file', relativePath: normalized } });
        return;
      }
      setStatus('File symbols are not part of this export: drilling into ' + normalized + ' needs the live Code-XR session.', true);
      return;
    }
    // Live: always ask the server. It answers from its content-hash cache, so
    // the room gets the file's dataset URL with the scope (DEPGRAPH-4) and an
    // edited file is never shown from a stale local copy (DEPGRAPH-8).
    setStatus('Loading symbols for ' + normalized + '...', false);
    client()?.sendMessage?.('dependency-file-scope-request', { relativePath: normalized });
  }

  function cycleValue(current, candidates, direction) {
    var index = candidates.indexOf(current);
    if (index < 0) { index = 0; }
    return candidates[(index + direction + candidates.length) % candidates.length];
  }

  function getMetricMaximum(nodes, metric) {
    return Math.max.apply(Math, (nodes || []).map(function (node) {
      var value = Number(node.metrics?.[metric] || 0);
      return Number.isFinite(value) ? value : 0;
    }).concat([0]));
  }

  // `integerOnly`: the metric only takes whole values (fan-in, fan-out,
  // degree, lines), so a tick never lands between two of them: its axis
  // read 0, 0.5, 1, 1.5 for counts that cannot be 1.5.
  function computeNiceScale(maximum, targetTicks, integerOnly) {
    var safeMaximum = Math.max(0, Number(maximum) || 0);
    if (safeMaximum === 0) {
      return { maximum: 1, step: 1, ticks: [0, 1] };
    }
    var roughStep = safeMaximum / Math.max(1, Number(targetTicks) || AXIS_TICK_COUNT);
    var magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
    var normalized = roughStep / magnitude;
    var niceFactor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
    var step = niceFactor * magnitude;
    if (integerOnly && step < 1) { step = 1; }
    var scaleMaximum = Math.ceil(safeMaximum / step) * step;
    var ticks = [];
    for (var value = 0; value <= scaleMaximum + step * .001; value += step) {
      ticks.push(Number(value.toFixed(10)));
    }
    return { maximum: scaleMaximum, step: step, ticks: ticks };
  }

  function formatAxisValue(value) {
    var numeric = Number(value || 0);
    if (Math.abs(numeric) >= 1000000) { return (numeric / 1000000).toFixed(1).replace(/\.0$/, '') + 'M'; }
    if (Math.abs(numeric) >= 1000) { return (numeric / 1000).toFixed(1).replace(/\.0$/, '') + 'k'; }
    if (Math.abs(numeric) >= 10 || Number.isInteger(numeric)) { return String(Math.round(numeric)); }
    return numeric.toFixed(1).replace(/\.0$/, '');
  }

  // Navigation portals (the parent folder, the other project files, the "N
  // more" node of the render budget) sum whole parts of the project, so their
  // fan-in/out dwarfs every real node: on a budgeted graph the "2400 more"
  // node set the axes alone and flattened the other 599 into one corner.
  // They are drawn clamped to the axes instead of sizing them.
  var SCALE_NEUTRAL_KINDS = { parent: true, 'internal-files': true, 'budget-rest': true };
  function isScaleNeutralNode(node) {
    return !!node && SCALE_NEUTRAL_KINDS[node.syntheticKind] === true;
  }

  /** True when every node's value of `metric` is a whole number. */
  function isIntegerMetric(nodes, metric) {
    return (nodes || []).every(function (node) {
      var value = Number(node.metrics?.[metric] || 0);
      return !Number.isFinite(value) || Number.isInteger(value);
    });
  }

  function buildMetricScales(nodes, mapping) {
    nodes = (nodes || []).filter(function (node) { return !isScaleNeutralNode(node); });
    function scaleFor(metric, ticks) {
      return computeNiceScale(getMetricMaximum(nodes, metric), ticks, isIntegerMetric(nodes, metric));
    }
    return {
      x: scaleFor(mapping?.x || 'fanOut', AXIS_TICK_COUNT),
      z: scaleFor(mapping?.z || 'fanIn', AXIS_TICK_COUNT),
      y: scaleFor(mapping?.height || 'fanIn', 5)
    };
  }

  function symbolVisual(node, layout) {
    var kind = node?.symbolKind;
    var colors = {
      module: '#14b8a6', function: '#38bdf8', method: '#22d3ee',
      class: '#f472b6', interface: '#c084fc', trait: '#a78bfa',
      struct: '#fb923c', record: '#fbbf24', enum: '#a3e635'
    };
    var shapes = {
      module: 'polyhedron', function: 'sphere', method: 'cylinder',
      class: 'pyramid', interface: 'diamond', trait: 'diamond',
      struct: 'box', record: 'box', enum: 'short-cylinder'
    };
    if (kind) {
      return { color: colors[kind] || COLORS.symbol, shape: shapes[kind] || 'sphere' };
    }
    if (node?.syntheticKind === 'parent') { return { color: COLORS.parent, shape: 'portal' }; }
    if (node?.syntheticKind === 'directory') { return { color: COLORS.directory, shape: 'box' }; }
    if (node?.syntheticKind === 'internal-files') { return { color: '#34d399', shape: 'portal' }; }
    if (node?.syntheticKind === 'budget-rest') { return { color: '#94a3b8', shape: 'portal' }; }
    if (node?.syntheticExternal) {
      return { color: '#fb923c', shape: layout === 'force-3d' ? 'sphere' : 'portal' };
    }
    return null;
  }

  function nodeGeometry(shape, radius) {
    var diameter = radius * 1.7;
    if (shape === 'box') {
      return 'primitive: box; width: ' + diameter + '; height: ' + diameter + '; depth: ' + diameter;
    }
    if (shape === 'portal') {
      return 'primitive: box; width: ' + (radius * 2.8) + '; height: ' + (radius * 1.8)
        + '; depth: ' + (radius * .6);
    }
    if (shape === 'cylinder') {
      return 'primitive: cylinder; radius: ' + (radius * .72) + '; height: ' + (radius * 2.1)
        + '; segmentsRadial: 16';
    }
    if (shape === 'short-cylinder') {
      return 'primitive: cylinder; radius: ' + radius + '; height: ' + (radius * .75)
        + '; segmentsRadial: 12';
    }
    if (shape === 'pyramid') {
      return 'primitive: cone; radiusBottom: ' + radius + '; radiusTop: 0; height: '
        + (radius * 2.2) + '; segmentsRadial: 4';
    }
    if (shape === 'diamond') {
      return 'primitive: octahedron; radius: ' + radius;
    }
    if (shape === 'polyhedron') {
      return 'primitive: dodecahedron; radius: ' + radius;
    }
    return 'primitive: sphere; radius: ' + radius + '; segmentsWidth: 18; segmentsHeight: 12';
  }

  // Type colour used as the legend accent (matches the node's own colour).
  function nodeAccentColor(node) {
    var visual = symbolVisual(node, 'force-3d');
    if (visual) { return visual.color; }
    if (node?.external || node?.syntheticExternal) { return '#fb923c'; }
    if (node?.syntheticKind === 'parent') { return COLORS.parent || '#64748b'; }
    if (node?.syntheticKind === 'directory' || node?.kind === 'group') { return COLORS.directory || '#38bdf8'; }
    return COLORS[node?.language] || '#38bdf8';
  }

  function nodeSubtitle(node) {
    if (node?.syntheticKind === 'parent') { return 'Parent directory'; }
    if (node?.syntheticKind === 'budget-rest') { return 'Not drawn: over the render budget'; }
    if (node?.syntheticKind === 'internal-files') { return 'Other project files'; }
    if (node?.syntheticKind === 'directory' || node?.kind === 'group') { return 'Directory'; }
    var bits = [];
    if (node?.symbolKind) { bits.push(String(node.symbolKind).toUpperCase()); }
    else if (node?.kind === 'file') { bits.push('FILE'); }
    if (node?.language) { bits.push(String(node.language)); }
    if (node?.lineStart) { bits.push('Line ' + node.lineStart); }
    else if (node?.relativePath) { bits.push(String(node.relativePath)); }
    return bits.join(' · ') || (node?.external ? 'External dependency' : 'Node');
  }

  function nodeDetailModel(node) {
    var metrics = node?.metrics || {};
    if (node?.syntheticExternal) {
      var summary = node.summary || {};
      var kindEntries = Object.keys(summary.relationKinds || {}).map(function (kind) {
        return { label: kind, value: String(summary.relationKinds[kind]) };
      });
      var kindsText = kindEntries.map(function (entry) {
        return entry.label + ' ' + entry.value;
      }).join('   ');
      return {
        title: 'External dependencies',
        subtitle: Number(summary.packageCount || 0) + ' hidden packages',
        accentColor: '#fb923c',
        rows: [
          { label: 'Packages', value: String(Number(summary.packageCount || 0)) },
          { label: 'Relations', value: String(Number(summary.relationCount || 0)) }
        ].concat(kindEntries.slice(0, 4)),
        primary: 'Relations ' + Number(summary.relationCount || 0)
          + (summary.topPackages?.length ? '   Top: ' + summary.topPackages.join(', ') : ''),
        secondary: kindsText || 'No external relation details'
      };
    }
    var fanIn = Number(metrics.fanIn || 0);
    var fanOut = Number(metrics.fanOut || 0);
    // Instability (Ce / (Ca + Ce)) — a standard dependency-health metric.
    var instability = (fanIn + fanOut) > 0 ? Math.round((fanOut / (fanIn + fanOut)) * 100) : 0;
    // A folder counts its files in a cycle; a file shows the size of the cycle
    // it belongs to (0 when none). See DEPENDENCY_GRAPH_XR.md, "Folder cards".
    var isGroup = node?.kind === 'group';
    var cycleLabel = isGroup ? 'In cycles' : 'Cycle size';
    var cycleValue = Number(metrics.cycleSize || 0);
    return {
      title: node?.label || node?.id || 'Unknown node',
      subtitle: nodeSubtitle(node),
      accentColor: nodeAccentColor(node),
      rows: (isGroup ? [{ label: 'Files', value: String(Number(metrics.files || 0)) }] : []).concat([
        { label: 'Fan-in', value: String(fanIn) },
        { label: 'Fan-out', value: String(fanOut) },
        { label: 'Degree', value: String(Number(metrics.degree || 0)) },
        { label: 'Relations', value: String(Number(metrics.relationCount || 0)) },
        { label: cycleLabel, value: String(cycleValue) },
        { label: 'Lines', value: String(Number(metrics.totalLines || 0)) },
        { label: 'Instab.', value: instability + '%' }
      ]),
      primary: 'Fan-in ' + fanIn
        + '   Fan-out ' + fanOut
        + '   Degree ' + Number(metrics.degree || 0),
      secondary: 'Relations ' + Number(metrics.relationCount || 0)
        + '   ' + cycleLabel + ' ' + cycleValue
        + '   Lines ' + Number(metrics.totalLines || 0)
    };
  }

  function edgeDetailModel(edge, nodes) {
    var accent = '#f59e0b';
    try { accent = edgeStyle(edge, 'relation-type').color || accent; } catch (_error) { /* keep default */ }
    return {
      title: String(edge?.kind || 'relation').toUpperCase(),
      subtitle: (nodes[edge?.source]?.data?.label || edge?.source || 'Unknown')
        + '  →  ' + (nodes[edge?.target]?.data?.label || edge?.target || 'Unknown'),
      accentColor: accent,
      rows: [
        { label: 'Confidence', value: String(edge?.confidence || 'unknown') },
        { label: 'Occurs', value: String(Number(edge?.occurrences || 1)) }
      ],
      primary: 'Confidence: ' + String(edge?.confidence || 'unknown'),
      secondary: 'Occurrences: ' + Number(edge?.occurrences || 1)
    };
  }

  function truncateText(value, maximumLength) {
    var normalized = String(value || '').replace(/\s+/g, ' ').trim();
    return normalized.length > maximumLength
      ? normalized.slice(0, Math.max(1, maximumLength - 3)) + '...'
      : normalized;
  }

  // All rows anchor to PANEL_ROWS (configAndStatus.js) — one place to re-space
  // the panel instead of magic Y literals scattered through the layout code.
  function rowPosition(x, y) {
    return x + ' ' + y + ' 0.02';
  }

  // Renders the active encoding's legend (from edgeEncodingLegend) into the
  // band under the flow row: colour marks at one row, labels beneath.
  function renderEdgeLegend(legend) {
    if (!refs.controls || !legend?.entries?.length) { return; }
    var pitch = legend.type === 'swatches' ? 0.74 : 0.78;
    var startX = -((legend.entries.length - 1) / 2) * pitch;
    legend.entries.forEach(function (entry, index) {
      var x = startX + (index * pitch);
      refs.controls.appendChild(entity('a-plane', {
        position: x + ' ' + PANEL_ROWS.legendMarks + ' 0.024',
        width: legend.type === 'swatches' ? 0.56 : 0.66,
        height: entry.barHeight || 0.07,
        material: 'color: ' + entry.color + '; opacity: .98; shader: flat'
      }));
      refs.controls.appendChild(text(entry.label, rowPosition(x, PANEL_ROWS.legendLabels), 0.72, '#cbd5e1', 'center', 9));
    });
  }

  /** What the panel says. The buttons read the rest from the state when pressed. */
  function controlsKey() {
    var snapshot = state.snapshot;
    return JSON.stringify([
      state.availability, state.unavailableReason, smellState.enabled,
      root.CodeXRRenderBudgetRuntime?.getSnapshot?.().quality,
      root.CodeXRDependencyVisualBudgetRuntime?.getSnapshot?.(),
      snapshot && [
        snapshot.scope, snapshot.layout, snapshot.showExternal, snapshot.mapping,
        snapshot.relationFilters, snapshot.edgeEncoding, snapshot.flowSize, snapshot.flowSpeed
      ]
    ]);
  }

  function renderControls() {
    if (!refs.controls) { return; }
    // A press that finds its button replaced between down and up is lost, and
    // the answer of the server to one press comes while the next is under way.
    var key = controlsKey();
    if (key === refs.controlsKey && refs.controls.firstChild) {
      if (state.snapshot) {
        setStatus(state.loadError || state.renderBudgetNotice || state.snapshot.message || '', !!state.loadError);
      }
      return;
    }
    refs.controlsKey = key;
    while (refs.controls.firstChild) { refs.controls.removeChild(refs.controls.firstChild); }
    if (!state.snapshot) {
      refs.controls.appendChild(text(
        state.availability === 'disabled'
          ? state.unavailableReason
          : 'Waiting for the dependency snapshot...',
        rowPosition(0, PANEL_ROWS.waitingText), 5.2, state.availability === 'disabled' ? '#fca5a5' : '#fde68a'
      ));
      refs.controls.appendChild(button(
        'Re-analyze', rowPosition(0, PANEL_ROWS.waitingButton), 1.7, reanalyze, '#b45309'
      ));
      return;
    }
    var scope = state.snapshot.scope || { kind: 'directory', relativePath: '' };
    refs.controls.appendChild(text(
      (scope.kind === 'file' ? 'File: ' : 'Folder: ')
        + (normalizeRelativePath(scope.relativePath) || '(project root)'),
      rowPosition(0, PANEL_ROWS.scope), 5.2, '#67e8f9'
    ));
    var layouts = ['force-3d', 'hierarchical', 'metric-space'];
    refs.controls.appendChild(cycleButton(
      'Layout: ' + state.snapshot.layout, rowPosition(0, PANEL_ROWS.layout), 4.9,
      function () { publishState({ layout: cycleValue(state.snapshot.layout, layouts, -1) }); },
      function () { publishState({ layout: cycleValue(state.snapshot.layout, layouts, 1) }); },
      '#6d28d9',
      'Layout controls how nodes are positioned: spatial, dependency levels or metric axes.'
    ));
    var normalizedScopePath = normalizeRelativePath(scope.relativePath);
    var parentPath = directoryName(normalizedScopePath);
    var navigationLabel = scope.kind === 'file'
      ? 'Back to: ' + (parentPath || 'root')
      : normalizedScopePath
        ? 'Up: ' + (parentPath || 'root')
        : 'Project root';
    refs.controls.appendChild(attachHelp(button(
      truncateText(navigationLabel, 26),
      rowPosition(-1.55, PANEL_ROWS.nav),
      2.75,
      normalizedScopePath ? function () { openDirectory(parentPath); } : null,
      normalizedScopePath ? '#0f766e' : '#475569'
    ), normalizedScopePath
      ? navigationLabel
      : 'The dependency graph is already showing the project root.'));
    refs.controls.appendChild(attachHelp(button(
      'Root',
      rowPosition(0.15, PANEL_ROWS.nav),
      0.55,
      normalizedScopePath ? function () { openDirectory(''); } : null,
      normalizedScopePath ? '#0369a1' : '#475569'
    ), 'Return directly to the project root.'));
    var externalValues = [false, true];
    refs.controls.appendChild(cycleButton(
      state.snapshot.showExternal ? 'External: shown' : 'External: hidden',
      rowPosition(1.75, PANEL_ROWS.nav), 2.05,
      function () { publishState({ showExternal: cycleValue(state.snapshot.showExternal, externalValues, -1) }); },
      function () { publishState({ showExternal: cycleValue(state.snapshot.showExternal, externalValues, 1) }); },
      '#7c3aed',
      'External dependencies are packages or modules resolved outside the analyzed project.'
    ));
    var numericMetrics = ['degree', 'fanIn', 'fanOut', 'totalLines', 'relationCount', 'cycleSize'];
    var mappingControls = state.snapshot.layout === 'metric-space'
      ? [
        { key: 'x', label: 'X', x: -2.2 },
        { key: 'z', label: 'Z', x: -1.1 },
        { key: 'size', label: 'Size', x: 0 },
        { key: 'height', label: 'Height', x: 1.1 },
        { key: 'color', label: 'Color', x: 2.2 }
      ]
      : [
        { key: 'size', label: 'Size', x: -1.9 },
        { key: 'height', label: 'Height', x: 0 },
        { key: 'color', label: 'Color', x: 1.9 }
      ];
    mappingControls.forEach(function (mappingControl) {
      var mappingHelp = mappingControl.key === 'color'
        ? 'Color selects the metric or language used to color each node.'
        : mappingControl.key === 'height'
          ? 'Height selects the metric used to raise nodes above the table.'
          : mappingControl.key === 'size'
            ? 'Size selects the metric used to scale each node.'
            : mappingControl.key.toUpperCase() + ' selects the metric used for this spatial axis.';
      function updateMapping(direction) {
        var candidates = mappingControl.key === 'color'
          ? ['language', 'degree', 'fanIn', 'fanOut', 'cycleSize']
          : numericMetrics;
        publishState({ mapping: { [mappingControl.key]: cycleValue(state.snapshot.mapping?.[mappingControl.key], candidates, direction) } });
      }
      refs.controls.appendChild(cycleButton(
        mappingControl.label + ': ' + state.snapshot.mapping?.[mappingControl.key],
        rowPosition(mappingControl.x, PANEL_ROWS.mapping),
        state.snapshot.layout === 'metric-space' ? 1.02 : 1.72,
        function () { updateMapping(-1); },
        function () { updateMapping(1); },
        '#5b21b6',
        mappingHelp
      ));
    });
    RELATIONS.forEach(function (relation, index) {
      var enabled = state.snapshot.relationFilters?.[relation] !== false;
      var toggleRelation = function () {
        publishState({ relationFilters: { [relation]: !enabled } });
      };
      var filterButton = cycleButton(
        (enabled ? 'ON ' : 'OFF ') + relation,
        rowPosition(
          -2.1 + ((index % 4) * 1.4),
          PANEL_ROWS.relationsBase - (Math.floor(index / 4) * PANEL_ROWS.relationsStep)
        ),
        1.25,
        toggleRelation,
        toggleRelation,
        enabled ? '#0f766e' : '#475569',
        RELATION_HELP[relation]
      );
      // The chip doubles as an always-visible legend: this relation's edge
      // colour, discoverable regardless of the active encoding.
      filterButton.appendChild(entity('a-plane', {
        position: '-0.57 0 0.02',
        width: 0.07,
        height: 0.3,
        material: 'color: ' + (RELATION_COLORS[relation] || '#67e8f9') + '; opacity: .98; shader: flat'
      }));
      refs.controls.appendChild(filterButton);
    });
    var currentEncoding = state.snapshot.edgeEncoding || 'relation-type';
    var encodingDef = EDGE_ENCODING_DEFS[currentEncoding] || EDGE_ENCODING_DEFS['relation-type'];
    refs.controls.appendChild(cycleButton(
      'Edges: ' + encodingDef.label, rowPosition(0, PANEL_ROWS.edges), 4.9,
      function () { publishState({ edgeEncoding: cycleValue(currentEncoding, EDGE_ENCODINGS, -1) }); },
      function () { publishState({ edgeEncoding: cycleValue(currentEncoding, EDGE_ENCODINGS, 1) }); },
      '#9a3412',
      encodingDef.help
    ));
    var flowQuality = root.CodeXRRenderBudgetRuntime?.getSnapshot?.().quality || 'full';
    var visualBudget = root.CodeXRDependencyVisualBudgetRuntime?.getSnapshot?.() || {
      override: 'auto', profile: 'sparse', effectiveProfile: 'sparse'
    };
    var detailOverrides = ['auto', 'full', 'focus'];
    refs.controls.appendChild(cycleButton(
      'Detail: ' + visualBudget.override,
      rowPosition(0, PANEL_ROWS.detail),
      4.9,
      function () {
        setDetailOverride(cycleValue(visualBudget.override, detailOverrides, -1));
      },
      function () {
        setDetailOverride(cycleValue(visualBudget.override, detailOverrides, 1));
      },
      '#334155',
      'Detail is local to this device. Auto adapts to density, Full increases contrast, and Focus emphasizes interactions.'
    ));
    // Flow-particle preferences — shared with the whole room (validated by the
    // analysis server), so every participant sees the same size and pace.
    var flowSizeIds = FLOW_SIZE_OPTIONS.map(function (option) { return option.id; });
    var flowSpeedIds = FLOW_SPEED_OPTIONS.map(function (option) { return option.id; });
    var currentFlowSize = flowSizeOption(state.snapshot.flowSize).id;
    var currentFlowSpeed = flowSpeedOption(state.snapshot.flowSpeed).id;
    refs.controls.appendChild(cycleButton(
      'Flow size: ' + flowSizeOption(currentFlowSize).label,
      rowPosition(-1.28, PANEL_ROWS.flow), 2.35,
      function () { publishState({ flowSize: cycleValue(currentFlowSize, flowSizeIds, -1) }); },
      function () { publishState({ flowSize: cycleValue(currentFlowSize, flowSizeIds, 1) }); },
      '#155e75',
      'Size of the particles travelling along the edges. Shared with the room.'
    ));
    refs.controls.appendChild(cycleButton(
      'Flow speed: ' + flowSpeedOption(currentFlowSpeed).label,
      rowPosition(1.28, PANEL_ROWS.flow), 2.35,
      function () { publishState({ flowSpeed: cycleValue(currentFlowSpeed, flowSpeedIds, -1) }); },
      function () { publishState({ flowSpeed: cycleValue(currentFlowSpeed, flowSpeedIds, 1) }); },
      '#155e75',
      'Pace of the particles travelling along the edges. Shared with the room.'
    ));
    // Per-mode edge legend: relation-kind swatches or the occurrence ramp,
    // rendered from the declarative model in edgeEncoding.js (one code path).
    renderEdgeLegend(edgeEncodingLegend(currentEncoding));
    refs.controls.appendChild(text(
      'Density: ' + visualBudget.profile + ' | Flow: ' + flowQuality + ' | Opacity = confidence',
      rowPosition(0, PANEL_ROWS.density), 5.8, '#fdba74', 'center', 64
    ));
    // Kept to a single line (high wrap-count) so it never overruns the buttons
    // below it; the panel is wide enough (background width 6.2) to stay legible.
    refs.controls.appendChild(text(
      'Shapes: sphere function | cylinder method | pyramid class | diamond interface | box folder',
      rowPosition(0, PANEL_ROWS.shapes), 5.9, '#ddd6fe', 'center', 92
    ));
    refs.controls.appendChild(button('Reset view', rowPosition(-1.85, PANEL_ROWS.actions), 1.55, resetView, '#475569'));
    var smellsToggle = attachHelp(button(
      smellState.enabled ? 'Smells: on' : 'Smells: off',
      rowPosition(0, PANEL_ROWS.actions), 1.8,
      function () { setSmellsEnabled(!smellState.enabled); shareSmells(); },
      smellState.enabled ? '#9f1239' : '#334155'
    ), 'Architecture smells: dependency cycles, hub modules and unstable dependencies, with a ranked list beside the table. Shared with everyone in the room.');
    smellsToggle.setAttribute('data-codexr-smells-toggle', 'true');
    refs.controls.appendChild(smellsToggle);
    refs.controls.appendChild(button('Re-analyze', rowPosition(1.85, PANEL_ROWS.actions), 1.55, reanalyze, '#b45309'));
    refs.controls.appendChild(text(
      'Hover nodes or edges for details. Click once to pin and again to release.',
      rowPosition(0, PANEL_ROWS.hover), 5.9, '#cbd5e1', 'center', 74
    ));
    var statusMessage = state.loadError || state.renderBudgetNotice || state.snapshot.message || '';
    refs.status = text(statusMessage, rowPosition(0, PANEL_ROWS.status), 5.6,
      state.loadError ? '#fca5a5' : '#fde68a', 'center', statusWrapCount(statusMessage));
    refs.controls.appendChild(refs.status);
  }

  function buildPanel() {
    if (refs.controls || !root.CodeXRMappingUiRuntime?.registerPanelView) { return; }
    if (!common().controllerPanelReady(refs, buildPanel)) { return; }
    refs.controls = entity('a-entity', { position: '0 0 0.04' });
    state.unregisterPanel = root.CodeXRMappingUiRuntime.registerPanelView({
      id: 'dependency-graph',
      title: 'Dependencies',
      headerButton: false,
      panelHeight: PANEL_ROWS.panelHeight,
      content: refs.controls,
      onShow: renderControls
    });
  }

  function createLayoutWorker() {
    var source = [
      'self.onmessage=function(event){',
      'var p=event.data,n=p.nodes||[],e=p.edges||[],layout=p.layout,w=p.width,d=p.depth,m=p.mapping||{},s=p.scales||{};',
      'var out={};',
      'if(layout==="hierarchical"){var incoming={};n.forEach(function(x){incoming[x.id]=0;});e.forEach(function(x){incoming[x.target]=(incoming[x.target]||0)+1;});',
      'var levels={};n.forEach(function(x){var l=Math.min(6,incoming[x.id]||0);(levels[l]||(levels[l]=[])).push(x);});',
      'Object.keys(levels).forEach(function(k){var a=levels[k];a.forEach(function(x,i){out[x.id]={x:-w/2+(Number(k)+.5)*(w/7),y:.12+(i%4)*.18,z:-d/2+((i+.5)/a.length)*d};});});',
      '}else if(layout==="metric-space"){var xMetric=m.x||"fanOut",zMetric=m.z||"fanIn",maxX=Math.max(1,Number(s.x&&s.x.maximum||1)),maxZ=Math.max(1,Number(s.z&&s.z.maximum||1));n.forEach(function(x){var mx=x.metrics||{};out[x.id]={x:-w/2+Math.min(1,Number(mx[xMetric]||0)/maxX)*w,y:.12,z:-d/2+Math.min(1,Number(mx[zMetric]||0)/maxZ)*d};});',
      // force-3d: a deterministic Fruchterman-Reingold pass over the table's
      // own width and depth, seeded on a sunflower spiral. It used to ignore the
      // edges and put every node past the 16th on one circle (DEPGRAPH-5).
      '}else{var N=n.length,pos={},hw=w*.46,hd=d*.46;',
      'n.forEach(function(x,i){var r=Math.sqrt((i+.5)/Math.max(1,N)),a=i*2.399963;pos[x.id]={x:Math.cos(a)*r*hw,z:Math.sin(a)*r*hd};});',
      'var links=e.filter(function(x){return pos[x.source]&&pos[x.target]&&x.source!==x.target;});',
      'var k=Math.sqrt(w*d/Math.max(1,N))*.6,iters=N>300?60:(N>1?150:0),t=Math.min(w,d)*.1;',
      'for(var it=0;it<iters;it++){var disp={};n.forEach(function(x){disp[x.id]={x:0,z:0};});',
      'for(var i=0;i<N;i++){var a=pos[n[i].id];for(var j=i+1;j<N;j++){var b=pos[n[j].id],dx=a.x-b.x,dz=a.z-b.z,dist=Math.max(.001,Math.sqrt(dx*dx+dz*dz)),f=k*k/dist/dist;dx*=f;dz*=f;disp[n[i].id].x+=dx;disp[n[i].id].z+=dz;disp[n[j].id].x-=dx;disp[n[j].id].z-=dz;}}',
      'links.forEach(function(l){var a=pos[l.source],b=pos[l.target],dx=a.x-b.x,dz=a.z-b.z,dist=Math.max(.001,Math.sqrt(dx*dx+dz*dz)),f=dist/k;dx*=f;dz*=f;disp[l.source].x-=dx;disp[l.source].z-=dz;disp[l.target].x+=dx;disp[l.target].z+=dz;});',
      'n.forEach(function(x){var q=pos[x.id],v=disp[x.id],len=Math.max(.001,Math.sqrt(v.x*v.x+v.z*v.z)),step=Math.min(len,t);q.x=Math.max(-hw,Math.min(hw,q.x+v.x/len*step));q.z=Math.max(-hd,Math.min(hd,q.z+v.z/len*step));});',
      't*=.97;}',
      'n.forEach(function(x,i){out[x.id]={x:pos[x.id].x,y:.12+(i%5)*.09,z:pos[x.id].z};});}',
      'self.postMessage({generation:p.generation,positions:out});};'
    ].join('');
    var url = root.URL.createObjectURL(new root.Blob([source], { type: 'application/javascript' }));
    try {
      return new root.Worker(url);
    } finally {
      // The worker has its script once constructed; the URL only leaked.
      root.URL.revokeObjectURL?.(url);
    }
  }
