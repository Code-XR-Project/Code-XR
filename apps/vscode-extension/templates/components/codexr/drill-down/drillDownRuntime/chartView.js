// == drillDownRuntime.js | chartView (assembled per manifest.json; see COMPONENTS.md) ==
  // The drilled chart: its own producer, tree builder and chart under one
  // root on the analysis surface, built with the controller's declarative
  // builders and fitted by the table containment like every other analysis.
  // The classic analysis is parked (hidden), never touched, so Home is
  // instant and its mapping state is exactly what it was.
  // The table's controller drives the drilled chart. When the drilled rows
  // have the session's own schema (a folder of a project, a file of a file
  // analysis) it keeps its charts and metrics. When they are of the other
  // kind (the functions of one file in a project) the server sends that
  // kind's schema and the controller switches to it, in a mapping context of
  // its own, until the table shows the session's kind again.

  function mappingRuntime() { return root.CodeXRMappingUiRuntime || null; }

  /** The schema the controller needs for this entity: null when its own fits. */
  function controllerSchemaFor(entityState) {
    if (!entityState || entityState.target?.kind === entityState.homeKind) { return null; }
    return entityState.controllerSchema || null;
  }

  /** Chart and mapping the drilled view is drawn with, and whether the controller drives it. */
  function drillChartSpec(entityState) {
    var fits = !!entityState && (entityState.target?.kind === entityState.homeKind || !!entityState.controllerSchema);
    var controller = fits ? mappingRuntime()?.getState?.() : null;
    var mapping = controller?.lastKnownGoodMapping || controller?.selectedByDimension;
    if (controller?.chartId && mapping && Object.keys(mapping).length) {
      return { chartId: String(controller.chartId), mapping: Object.assign({}, mapping), controllerDriven: true };
    }
    return {
      chartId: String(entityState?.chartId || 'city'),
      mapping: Object.assign({}, entityState?.mapping || {}),
      controllerDriven: false
    };
  }

  /** Points the controller at the drilled chart, with the schema of the rows on the table. */
  function claimController(entityState) {
    var runtime = mappingRuntime();
    runtime?.setChartEntityIds?.([CHART_ID], { renormalize: false });
    var schema = controllerSchemaFor(entityState);
    var key = schema ? 'drill-down:' + entityState.target.kind : '';
    if (key === state.schemaKey || typeof runtime?.setSchemaOverride !== 'function') { return; }
    if (runtime.setSchemaOverride(schema, { contextId: key }) !== false) { state.schemaKey = key; }
  }

  function releaseController() {
    if (state.schemaKey) { mappingRuntime()?.setSchemaOverride?.(null); }
    state.schemaKey = '';
  }

  /** A metric or chart change in the controller redraws the drilled chart. */
  function bindMappingChanges() {
    var document = doc();
    if (state.mappingBound || !document?.addEventListener) { return !!state.mappingBound || !document; }
    var onConfirmed = function () {
      // A mapping change rewrites the chart's attribute, legend_scale included.
      syncBabiaLegends();
      if (state.active && currentMode() === MODE && state.entity?.datasetUrl && state.entity.status !== 'loading') {
        renderView(state.entity);
      }
    };
    document.addEventListener('codexr-mapping-confirmed', onConfirmed);
    state.mappingBound = true;
    state.disposables.push(function () { document.removeEventListener('codexr-mapping-confirmed', onConfirmed); state.mappingBound = false; });
    return true;
  }

  function containmentProfile() {
    return root.CodeXRAnalysisTableRuntime?.getContainmentProfile?.(MODE)
      || root.CodeXRAnalysisTableRuntime?.getContainmentProfile?.('single')
      || null;
  }

  function serialize(data) {
    var serializer = root.CodeXRMappingUiRuntime?.serializeDeclarativeComponentData;
    if (typeof serializer === 'function') { return serializer(data); }
    return Object.keys(data || {}).filter(function (key) {
      return data[key] !== undefined && data[key] !== null && data[key] !== '';
    }).map(function (key) { return key + ': ' + String(data[key]).replace(/;/g, ','); }).join(';\n');
  }

  function setDeclarative(el, name, value) {
    var setter = root.CodeXRMappingUiRuntime?.setDeclarativeAttribute;
    if (typeof setter === 'function') { setter(el, name, value); } else { el.setAttribute(name, value); }
  }

  function parkClassic() {
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    if (surface?.setNormalVisible) { surface.setNormalVisible(false); return; }
    setNodeVisible(doc()?.getElementById?.('codexrNormalAnalysisRoot'), false);
  }

  function restoreClassic() {
    if (currentMode() !== 'single') { return; }
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    if (surface?.setNormalVisible) { surface.setNormalVisible(true); }
    else { setNodeVisible(doc()?.getElementById?.('codexrNormalAnalysisRoot'), true); }
  }

  function ensureViewRoot() {
    if (refs.viewRoot && refs.viewRoot.isConnected === false) { refs.viewRoot = null; }
    if (!refs.viewRoot) {
      refs.viewRoot = entity('a-entity', {
        id: ROOT_ID,
        'data-codexr-analysis-root': 'true',
        'data-codexr-analysis-mode': MODE,
        'data-codexr-role': 'drill-down root'
      });
    }
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    if (surface?.mountRoot) { surface.mountRoot(MODE, refs.viewRoot); }
    else if (refs.viewRoot.parentNode !== sceneEl()) { sceneEl()?.appendChild(refs.viewRoot); }
    setNodeVisible(refs.viewRoot, true);
    return refs.viewRoot;
  }

  function removeView() {
    state.buildGeneration += 1;
    state.viewKey = '';
    state.viewRevision = 0;
    refs.viewRoot?.parentNode?.removeChild?.(refs.viewRoot);
    refs.viewRoot = null;
    refs.data = null;
    refs.tree = null;
    refs.chart = null;
  }

  function namespaceNodes(nodes) {
    return (Array.isArray(nodes) ? nodes : []).map(function (node) {
      var copy = Object.assign({}, node);
      var rawUid = String(node?.uid || node?.name || '');
      copy.uid = rawUid.indexOf(UID_NAMESPACE + ':') === 0 ? rawUid : UID_NAMESPACE + ':' + rawUid;
      if (Array.isArray(node?.children)) { copy.children = namespaceNodes(node.children); }
      return copy;
    });
  }

  /** Prefixes the tree's uids once its buffer exists (Babia ids its boats entities after them). */
  function scopeTreeOutput(tree, generation, attempt) {
    if (generation !== state.buildGeneration || !tree) { return; }
    var buffer = tree.components?.['babia-treebuilder']?.notiBuffer;
    if (!buffer || typeof buffer.set !== 'function') {
      if ((attempt || 0) < 60) { root.setTimeout?.(function () { scopeTreeOutput(tree, generation, (attempt || 0) + 1); }, 25); }
      return;
    }
    if (buffer.__codexrDrillNamespace) { return; }
    var originalSet = buffer.set.bind(buffer);
    buffer.set = function (payload) { originalSet(namespaceNodes(payload)); };
    buffer.__codexrDrillNamespace = UID_NAMESPACE;
    if (buffer.data !== undefined) { buffer.data = namespaceNodes(buffer.data); }
  }

  function chartTitle(entityState) {
    var targetLabel = entityState.target?.relativePath || entityState.rootLabel || 'Drill-down';
    return (entityState.target?.kind === 'file' ? 'File: ' : 'Folder: ') + targetLabel;
  }

  function isHierarchical(chartId) {
    var mapping = root.CodeXRMappingUiRuntime;
    return typeof mapping?.isHierarchicalChart === 'function' ? mapping.isHierarchicalChart(chartId) : ['city', 'boats'].includes(chartId);
  }

  /**
   * Draws the entity's dataset. Same target and chart: only the producer's
   * url changes (Babia re-reads and the chart updates in place). Anything
   * else: the root is rebuilt from scratch.
   */
  function renderView(entityState) {
    if (!entityState?.datasetUrl) { return false; }
    claimController(entityState);
    var spec = Object.assign({ title: chartTitle(entityState) }, drillChartSpec(entityState));
    var key = [entityState.target?.kind, entityState.target?.relativePath, spec.chartId, entityState.treeField,
      JSON.stringify(spec.mapping)].join('|');
    if (refs.viewRoot && refs.viewRoot.isConnected !== false && state.viewKey === key && refs.data) {
      if (state.viewRevision !== entityState.revision) {
        state.viewRevision = entityState.revision;
        setDeclarative(refs.data, 'babia-queryjson', serialize({ url: entityState.datasetUrl }));
      }
      return true;
    }
    removeView();
    var viewRoot = ensureViewRoot();
    var builders = mappingRuntime();
    var chartId = spec.chartId;
    var generation = state.buildGeneration;
    state.viewKey = key;
    state.viewRevision = entityState.revision;

    refs.data = entity('a-entity', { id: DATA_ID, 'data-codexr-role': 'drill-down datasource' });
    setDeclarative(refs.data, 'babia-queryjson', serialize({ url: entityState.datasetUrl }));
    viewRoot.appendChild(refs.data);

    if (!isHierarchical(chartId)) { mountListedChart(spec, generation, 0); return true; }
    refs.tree = builders?.buildDeclarativeTreeEntity?.({
      entityId: TREE_ID, sourceId: DATA_ID, field: entityState.treeField || 'filePath', splitBy: '/'
    }) || null;
    if (refs.tree) {
      refs.tree.setAttribute('data-codexr-role', 'drill-down treebuilder');
      viewRoot.appendChild(refs.tree);
      scopeTreeOutput(refs.tree, generation, 0);
    }
    return mountChart(spec, refs.tree ? TREE_ID : DATA_ID);
  }

  function hasRows(source) { return !!source?.components?.['babia-queryjson']?.notiBuffer?.data; }

  /**
   * Flat charts read the list of the largest rows, like the classic analysis,
   * and wait for it: a chart begun without it drew every row of the folder,
   * was hidden, and came back seconds later with the right ones.
   */
  function mountListedChart(spec, generation, attempt) {
    if (generation !== state.buildGeneration) { return; }
    var prepare = mappingRuntime()?.prepareChartDataSlice;
    var slice = prepare?.(DATA_ID, spec.chartId, spec.mapping);
    if (prepare && !(hasRows(refs.data) && hasRows(slice)) && attempt < LIST_ATTEMPTS) {
      root.setTimeout?.(function () { mountListedChart(spec, generation, attempt + 1); }, 25);
      return;
    }
    if (!mountChart(spec, slice?.id || DATA_ID)) { return; }
    // Once it reads the list, the panel can say what the chart leaves out.
    refs.chart.addEventListener?.('loaded', function () {
      if (generation === state.buildGeneration) { prepare?.(DATA_ID, spec.chartId, spec.mapping); }
    });
  }

  function mountChart(spec, sourceId) {
    refs.chart = mappingRuntime()?.buildDeclarativeChartEntity?.({
      entityId: CHART_ID,
      chartId: spec.chartId,
      sourceId: sourceId,
      mapping: Object.assign({}, spec.mapping, { legend_scale: MUTED_LEGEND_SCALE }),
      title: spec.title,
      containmentProfile: containmentProfile(),
      role: 'drill-down chart',
      applyTransform: true,
      applyInitialScale: true
    }) || null;
    if (!refs.chart) {
      showError('This scene cannot draw a ' + spec.chartId + ' chart for the drill-down.');
      return false;
    }
    refs.viewRoot.appendChild(refs.chart);
    return true;
  }

  function showDrilledView() {
    if (!state.entity?.datasetUrl || !sceneReady()) { return false; }
    parkClassic();
    return renderView(state.entity);
  }
