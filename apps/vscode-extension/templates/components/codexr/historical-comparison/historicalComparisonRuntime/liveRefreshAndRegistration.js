// == historicalComparisonRuntime.js | liveRefreshAndRegistration (assembled per manifest.json; see COMPONENTS.md) ==
  // The scene's next frame. A headset stops firing window.requestAnimationFrame
  // while an immersive session presents, so waiting on it left "Loading
  // comparison datasets..." up forever in VR; the common helper uses the XR
  // session's frame loop there (and never hangs).
  function nextFrame() {
    var common = root.CodeXRCommonRuntime;
    if (typeof common?.nextSceneFrame === 'function') {
      return common.nextSceneFrame(root.document?.querySelector?.('a-scene') || null);
    }
    return new Promise(function (resolve) { setTimeout(resolve, 16); });
  }

  function canRefreshLiveSide(result, previousResult) {
    if (!previousResult || !refs.comparisonRoot) {
      return false;
    }
    var sameSources = previousResult.left.source.id === result.left.source.id
      && previousResult.right.source.id === result.right.source.id;
    var liveSide = result.left.source.kind === 'workingCopy' ? 'left'
      : result.right.source.kind === 'workingCopy' ? 'right'
        : '';
    return sameSources
      && drillTargetOf(previousResult) === drillTargetOf(result)
      && !!liveSide
      && previousResult[liveSide].itemCount > 0
      && result[liveSide].itemCount > 0;
  }

  async function refreshLiveSide(result, datasets) {
    var liveSide = result.left.source.kind === 'workingCopy' ? 'left' : 'right';
    var dataset = result[liveSide];
    state.payloads[liveSide] = normalizePayload(datasets[liveSide === 'left' ? 0 : 1]);
    var chart = getDocument().getElementById(
      liveSide === 'left' ? 'codexrComparisonChartLeft' : 'codexrComparisonChartRight'
    );
    var componentName = getChartComponentName(chart);
    // The side's producer is refreshed whatever chart is showing: a boats
    // side reads an inline tree, but a later switch to a flat chart reads the
    // producer, which must not still hold the previous revision (HIST-3).
    var dataEntity = getDocument().getElementById(comparisonDataSourceId(liveSide));
    if (!dataEntity && !isHierarchicalBoatsComponent(componentName)) {
      throw new Error('The live comparison data source is unavailable.');
    }
    dataEntity?.setAttribute('babia-queryjson', 'url: ' + dataset.url + '?revision=' + result.revision);
    if (isHierarchicalBoatsComponent(componentName)) {
      var chartData = Object.assign({}, chart.getAttribute(componentName) || {});
      delete chartData.from;
      chartData.data = serializeInlineBabiaData(buildComparisonSideTree(liveSide));
      if (componentName !== CITY_COMPONENT) { chartData.field = 'uid'; }
      setDeclarativeBabiaComponent(chart, componentName, chartData);
    }
    setText(liveSide === 'left' ? refs.leftLabel : refs.rightLabel, buildSideNameplateText(dataset.source), 2.6, liveSide === 'left' ? '#67e8f9' : '#6ee7b7');
    updateMappingCompanion();
    state.result = result;
    refs.renderedRevision = result.revision;
    refs.renderedResult = result;
    await nextFrame();
    // Targeted renormalization: only the refreshed live chart. Renormalizing
    // every chart reset the untouched immutable side to its 'rebuilding'
    // containment state, waiting for a Babia build event that never comes —
    // the chart vanished behind "The chart is still rebuilding its geometry".
    root.CodeXRAnalysisTableRuntime?.renormalizeCharts?.(
      [liveSide === 'left' ? 'codexrComparisonChartLeft' : 'codexrComparisonChartRight'],
      'historical-comparison-live-refresh'
    );
  }

  function normalizePayload(payload) {
    return Array.isArray(payload) ? payload : [];
  }

  var LINE_RATIO = /^(comment|code|blank)Ratio$/;
  var HISTORY_METRIC = /^(heat|recentCommits|recentLines)$/;
  var MEAN_METRIC = /^average|^cyclomaticComplexityNumber$|Density$|^maintainabilityIndex$|^halsteadDifficulty$/;

  // The order of the files changes the last digits of a sum: the same files must give the same value.
  function settled(value) {
    return Number(value.toFixed(9));
  }

  // One value for a metric over all the rows of a side: counts add up, but an
  // average, a ratio or a maximum does not. The browser twin of combineMetric
  // in src/core/analysis/utils/combinedMetric.ts; a test runs both on the same rows.
  function combineMetric(payload, metric) {
    var isHeat = metric === 'heat';
    var weightField = LINE_RATIO.test(metric) ? 'totalLines' : 'functionCount';
    var found = normalizePayload(payload).filter(function (entry) {
      return Number.isFinite(entry && entry[metric]);
    }).map(function (entry) {
      return {
        value: entry[metric],
        weight: !isHeat && Number.isFinite(entry[weightField]) ? entry[weightField] : 1
      };
    });
    var measured = found.filter(function (row) { return row.weight > 0; });
    if (/^max/.test(metric)) {
      return found.reduce(function (max, row) { return Math.max(max, row.value); }, found.length ? -Infinity : 0);
    }
    if (/^min/.test(metric)) {
      return measured.reduce(function (min, row) { return Math.min(min, row.value); }, measured.length ? Infinity : 0);
    }
    if (isHeat || LINE_RATIO.test(metric) || MEAN_METRIC.test(metric)) {
      var total = measured.reduce(function (sum, row) { return sum + row.weight; }, 0);
      return total > 0
        ? settled(measured.reduce(function (sum, row) { return sum + row.value * row.weight; }, 0) / total)
        : 0;
    }
    return settled(found.reduce(function (sum, row) { return sum + row.value; }, 0));
  }

  function getMappedMetricDeltas(mapping, payloads) {
    var fields = Object.keys(mapping || {}).map(function (key) {
      return String(mapping[key] || '');
    }).filter(Boolean);
    return Array.from(new Set(fields)).map(function (metric) {
      var left = combineMetric(payloads?.left, metric);
      var right = combineMetric(payloads?.right, metric);
      return { metric: metric, left: left, right: right, delta: right - left };
    }).filter(function (metric) {
      // Only the working copy has it: 0 beside its value is no change (isComparable
      // in src/core/history/historicalEntryChanges.ts).
      if (HISTORY_METRIC.test(metric.metric) && payloads?.left?.length && payloads?.right?.length) {
        return metric.left !== 0 && metric.right !== 0;
      }
      return metric.left !== 0 || metric.right !== 0;
    });
  }

  function handleMappingConfirmed(event) {
    // The comparison table always mirrors what the user maps to the chart axes:
    // a changed axis metric re-computes its left/right/delta here.
    state.selectedMapping = Object.assign({}, event?.detail?.selectedByDimension || {});
    updateMappingCompanion();
  }

  // Hands the scene back to the normal charts (raycast + mapping targets)
  // without touching the comparison geometry.
  function releaseSceneToNormal(keepSchema) {
    if (!keepSchema) { syncDrillSchema(false); }
    var config = getConfig();
    var original = restoreOriginalChart() || getTemplateChart(config);
    restoreRaycastInteraction(original);
    if (keepSchema) { leaveControllerWithoutCharts(); } else { restoreOriginalChartMapping(config); }
  }

  /** `keepSchema`: another file is drawn next, with the chart the person chose. */
  function disposeComparisonGeometry(clearResult, keepSchema) {
    state.drawGeneration += 1;
    // Babia leaves a removed chart component subscribed to its data producer,
    // so a discarded comparison chart repaints itself on the next push. Release
    // both before dropping the root.
    (Array.isArray(refs.comparisonChartIds) ? refs.comparisonChartIds : []).forEach(function (chartId) {
      var chart = getDocument()?.getElementById?.(chartId);
      if (chart) {
        root.CodeXRMappingUiRuntime?.releaseChartEntity?.(chart);
      }
    });
    if (refs.comparisonRoot?.parentNode) {
      refs.comparisonRoot.parentNode.removeChild(refs.comparisonRoot);
    }
    refs.comparisonRoot = null;
    refs.comparisonChartIds = null;
    refs.renderedRevision = null;
    refs.renderedResult = null;
    releaseSceneToNormal(keepSchema);
    if (clearResult !== false) {
      state.result = null;
      state.payloads = { left: [], right: [] };
    }
  }

  // Leaving the mode with a live comparison: SAVE it. The root stays mounted
  // (the surface preserve pass hides it with its own interaction bookkeeping)
  // and only the scene is handed back to normal; restoreComparisonScene brings
  // everything back as left, with no rebuild (and no visible teardown).
  function parkComparisonGeometry() {
    root.CodeXRAnalysisSurfaceRuntime?.preserveModeRoots?.('historical-compare');
    releaseSceneToNormal();
  }

  function releaseComparisonOnLeave() {
    state.loadGeneration += 1;
    state.drawGeneration += 1;
    if (state.result && refs.comparisonRoot?.isConnected && !state.schemaOverridden) {
      parkComparisonGeometry();
      return;
    }
    // The functions of a file go with the controller that draws them: they
    // are read and drawn again on the way back.
    if (state.schemaOverridden) { state.payloads = { left: [], right: [] }; }
    disposeComparisonGeometry(false);
  }

  function registerCollaboration() {
    var client = getClient();
    if (!client) {
      return;
    }
    state.disposables.push(client.onMessage?.('historical-comparison-references', handleReferences));
    state.disposables.push(client.onMessage?.('historical-comparison-progress', handleProgress));
    state.disposables.push(client.onMessage?.('historical-comparison-error', handleError));
    state.disposables.push(client.onMessage?.('historical-comparison-cancelled', handleCancelled));
    state.disposables.push(client.onRefused?.(['historical-comparison-cancel'], function (reason) { setStatus(reason, 'error'); }));
    client.registerEntityRuntime?.({
      entityKind: ENTITY_KIND,
      entityId: ENTITY_ID,
      applySharedState: applySharedState,
      publishInitialSharedState: function () {}
    });
  }

  function mountPanelView() {
    if (buildPanel()) {
      return;
    }
    // Event-driven: the controller calls back once its panel exists (a capped
    // retry here used to silently drop the view on slow scenes).
    root.CodeXRMappingUiRuntime?.whenPanelReady?.(function () {
      buildPanel();
    });
  }

  function autoInit() {
    if (state.initialized || !getDocument()) {
      return;
    }
    state.initialized = true;
    state.unregisterLifecycle = root.CodeXRAnalysisModeRuntime?.register?.('historical-compare', {
      mappingContextId: 'historical-comparison',
      activate: function (activation) {
        // An activation the switcher already abandoned (the user picked
        // another analysis while it waited) must not route the panel or
        // request references over the mode that replaced it.
        if (activation?.token?.isCurrent && !activation.token.isCurrent()) {
          return false;
        }
        // The switcher aborts this signal when the user picks another mode
        // (or the activation times out); a load failure rejects so it lands
        // on the selector with its reason (LIFECYCLE-1/3/5).
        var loadOptions = { signal: activation?.signal || null, rethrow: true };
        if (state.result) {
          // Comparison geometry still mounted (preserved on leave, or a
          // duplicate activation): restore it in place — no renderComparison,
          // no re-park/stabilization wait, the scene comes back as left.
          if (refs.comparisonRoot?.isConnected) {
            restoreComparisonScene();
            if (state.result.revision !== refs.renderedRevision) {
              // The live side moved while the mode was parked (the entity
              // update only stored state.result): re-sync the charts now.
              return applySharedState({
                entityKind: ENTITY_KIND,
                entityId: ENTITY_ID,
                mode: 'historical-compare',
                result: state.result
              }, loadOptions);
            }
            closePanel();
            return true;
          }
          if (state.payloads.left.length || state.payloads.right.length) {
            return renderComparison(
              state.result,
              state.payloads.left,
              state.payloads.right
            ).then(function (drawn) {
              if (drawn) { closePanel(); }
            });
          }
          return applySharedState({
            entityKind: ENTITY_KIND,
            entityId: ENTITY_ID,
            mode: 'historical-compare',
            result: state.result
          }, loadOptions);
        }
        showHistoricalSelectionPanel();
        return true;
      },
      // Leaving historical SAVES a live comparison (root preserved-and-hidden,
      // result + payloads kept) so returning restores it as left; with none,
      // the geometry is disposed and re-entry shows the source selector.
      // Determinism comes from resolveControllerView below: every route
      // (local + authoritative echo) agrees on historical.mapping when a
      // comparison exists, historical.selection otherwise.
      deactivate: function () {
        releaseComparisonOnLeave();
      },
      // Authoritative default view for this mode: with a live comparison the
      // controller restores it (mapping); otherwise it shows the source
      // selector. getDefaultControllerViewForMode consults this so the local
      // transition and the server echo can never disagree on the view.
      resolveControllerView: function () {
        return state.result ? 'historical.mapping' : 'historical.selection';
      }
    }) || null;
    registerHistoricalModeOption();
    mountPanelView();
    state.selectedMapping = Object.assign(
      {},
      root.CodeXRMappingUiRuntime?.getState?.().lastKnownGoodMapping || {}
    );
    getDocument().addEventListener('codexr-mapping-confirmed', handleMappingConfirmed);
    state.disposables.push(function () {
      getDocument()?.removeEventListener('codexr-mapping-confirmed', handleMappingConfirmed);
    });
    void configureAvailability();
    registerCollaboration();
  }

  var runtime = {
    autoInit: autoInit,
    open: openPanel,
    close: closePanel,
    activate: enterHistoricalSelection,
    deactivate: function () {
      return root.CodeXRAnalysisModeRuntime?.deactivate?.('historical-compare');
    },
    disposeView: function () {
      releaseComparisonOnLeave();
    },
    applySharedState: applySharedState,
    getState: function () {
      return {
        panelVisible: state.panelVisible,
        selected: Object.assign({}, state.selected),
        result: state.result,
        status: state.status
      };
    },
    destroy: function () {
      state.disposables.forEach(function (dispose) { dispose?.(); });
      state.disposables = [];
      disposeComparisonGeometry();
      state.unregisterModeOption?.();
      state.unregisterModeOption = null;
      state.unregisterLifecycle?.();
      state.unregisterLifecycle = null;
      state.unregisterPanelView?.();
      state.unregisterPanelView = null;
      state.unregisterMappingCompanion?.();
      state.unregisterMappingCompanion = null;
      refs.panel = null;
      refs.companionRoot = null;
      state.initialized = false;
    },
    __testing: {
      // The comparison of one file or folder (drilledComparison.js).
      drilled: { state: state, syncDrillSchema: syncDrillSchema, comparisonTemplate: comparisonTemplate, drillTargetOf: drillTargetOf },
      buildComparisonBoatsTree: buildComparisonBoatsTree,
      serializeInlineBabiaData: serializeInlineBabiaData,
      selectHistoricalMode: selectHistoricalMode,
      // The comparison clones take a whitelist from the scene chart, so what
      // they must NOT take (orientation, a foreign chart component, the
      // data-codexr-* ownership markers) is asserted by running the builder.
      createChartFromTemplate: createChartFromTemplate,
      // Where each side reads from under every chart type (HIST-3).
      createComparisonChartSource: createComparisonChartSource,
      setPayloadsForTests: function (payloads) {
        state.payloads = {
          left: normalizePayload(payloads && payloads.left),
          right: normalizePayload(payloads && payloads.right)
        };
      },
      // Each side reads its own row-budgeted slice (CHARTS-9).
      resolveComparisonSliceSource: resolveComparisonSliceSource,
      // The offline delta port is asserted by CALLING it over payload pairs,
      // not by reading its source.
      buildOfflineDelta: buildOfflineDelta,
      getMappedMetricDeltas: getMappedMetricDeltas,
      formatMetricValue: formatMetricValue,
      synthesizeOfflineHistoricalReferences: synthesizeOfflineHistoricalReferences,
      showSourceSelection: showSourceSelection,
      startComparison: startComparison,
      state: state
    }
  };

  if (getDocument()) {
    if (getDocument().readyState === 'loading') {
      getDocument().addEventListener('DOMContentLoaded', autoInit, { once: true });
    } else {
      autoInit();
    }
  }
  root.CodeXRHistoricalComparisonRuntime = runtime;
})(typeof window !== 'undefined' ? window : this);
