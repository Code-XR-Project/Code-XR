// == historicalComparisonRuntime.js | drilledComparison (assembled per manifest.json; see COMPONENTS.md) ==
  // The comparison can be opened on one of its files or folders
  // (drillDownRuntime.js has the cards and the bar, historyDrillService.ts the
  // data): the result of the room is then the same two versions of that target.
  var DRILL_CONTEXT = 'historical-comparison:file';

  function drillTargetOf(result) {
    return result?.drill ? String(result.drill.kind) + ':' + String(result.drill.relativePath) : '';
  }

  /**
   * The rows of a file are functions, with charts and fields of their own: the
   * controller has them while they are on the table and never after.
   */
  function syncDrillSchema(onTable) {
    var runtime = root.CodeXRMappingUiRuntime;
    var schema = onTable ? state.result?.drill?.controllerSchema || null : null;
    if (!!schema === state.schemaOverridden || typeof runtime?.setSchemaOverride !== 'function') { return; }
    if (schema) { leaveControllerWithoutCharts(); }
    if (runtime.setSchemaOverride(schema, { contextId: DRILL_CONTEXT }) !== false) { state.schemaOverridden = !!schema; }
  }

  /** What the room chose for a file waits for the charts of the file: it is not for the chart of the normal analysis. */
  function leaveControllerWithoutCharts() {
    root.CodeXRMappingUiRuntime?.setChartEntityIds?.([], { renormalize: false });
  }

  /**
   * What the two charts are modelled on: the scene's chart, or for the
   * functions of a file, which that chart cannot draw, the controller's own
   * choice, read through the same three calls.
   */
  function comparisonTemplate(original) {
    if (!state.schemaOverridden) { return original; }
    var runtime = root.CodeXRMappingUiRuntime;
    var chosen = runtime.getState();
    var componentName = CHART_COMPONENT_NAMES.find(function (name) { return CHART_ID_BY_COMPONENT[name] === chosen.chartId; });
    var attributes = { 'data-codexr-active-chart-id': chosen.chartId };
    attributes[componentName] = runtime.buildDeclarativeChartComponentData({
      chartId: chosen.chartId,
      sourceId: comparisonDataSourceId('left'),
      mapping: Object.assign({}, getLiveMapping()),
      title: String(state.result.drill.relativePath || '')
    });
    if (runtime.getChartPresentation?.(chosen.chartId)?.preserveRelativeHierarchyLayers === true) {
      attributes['codexr-boats-layout-stability'] = 'enabled: true';
    }
    return {
      getAttribute: function (name) { return Object.hasOwn(attributes, name) ? attributes[name] : null; },
      hasAttribute: function (name) { return Object.hasOwn(attributes, name); },
      getAttributeNames: function () { return Object.keys(attributes); }
    };
  }
