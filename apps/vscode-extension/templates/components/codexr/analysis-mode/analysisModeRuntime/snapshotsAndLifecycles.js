// == analysisModeRuntime.js | snapshotsAndLifecycles (assembled per manifest.json; see COMPONENTS.md) ==
  function getSnapshotModeRevision(snapshot, mode) {
    return Number(snapshot?.modeRevision?.[mode] || 0);
  }

  function getProducerId(componentData) {
    if (componentData && typeof componentData === 'object') {
      return componentData.from ? String(componentData.from) : '';
    }
    var match = String(componentData || '').match(/(?:^|;)\s*from\s*:\s*([^;]+)/);
    return match ? match[1].trim() : '';
  }

  function getNormalDataEntities(config) {
    var document = root.document;
    if (!document) { return []; }
    var queue = [];
    var visited = new Set();
    var dataEntities = [];
    root.CodeXRCommonRuntime.collectConfiguredIds(config, [
      'normalDataEntityIds',
      'dataEntityIds',
      'dataEntityId'
    ]).forEach(function (id) {
      var element = document.getElementById?.(id);
      if (element) { queue.push(element); }
    });
    getNormalVisualizationRoots().forEach(function (element) {
      queue.push(element);
      element.querySelectorAll?.('[babia-queryjson], [babia-treebuilder], [data-codexr-normal-visualization="true"]')
        ?.forEach(function (child) { queue.push(child); });
    });
    getNormalMappingTargetIds(config).forEach(function (id) {
      var element = document.getElementById?.(id);
      if (element) { queue.push(element); }
    });
    while (queue.length) {
      var element = queue.shift();
      if (!element || visited.has(element)) { continue; }
      visited.add(element);
      var queryData = element.getAttribute?.('babia-queryjson');
      if (queryData) {
        dataEntities.push(element);
      }
      var attributeNames = element.getAttributeNames?.() || [];
      var componentNames = Object.keys(element.components || {});
      Array.from(new Set(attributeNames.concat(componentNames)))
        .filter(function (name) {
          return name === 'babia-treebuilder'
            || (name.indexOf('babia-') === 0 && name !== 'babia-queryjson');
        })
        .forEach(function (name) {
          var producerId = getProducerId(
            element.getAttribute?.(name) || element.components?.[name]?.data
          );
          var producer = producerId ? document.getElementById?.(producerId) : null;
          if (producer) { queue.push(producer); }
        });
    }
    // Old generated scenes predate normalDataEntityIds but use this canonical
    // producer id. Keep the fallback scoped to that one entity, never to every
    // babia-queryjson in the document (which includes parked Evolution data).
    if (!dataEntities.length) {
      var canonical = document.getElementById?.('data');
      if (canonical?.getAttribute?.('babia-queryjson')) {
        dataEntities.push(canonical);
      }
    }
    return Array.from(new Set(dataEntities));
  }

  // The person has the classic analysis in front of them, and is not leaving it.
  function isClassicOnTable() {
    return state.mode === 'single' && state.activeLifecycleMode === 'single'
      && (!state.transitioning || state.pendingTransitionMode === 'single');
  }

  async function refreshNormalDataSources(modeRevision) {
    var doc = root.document;
    if (!doc || modeRevision <= state.lastNormalModeRevision) {
      return false;
    }
    var mappingRuntime = root.CodeXRMappingUiRuntime;
    var dataEntities = getNormalDataEntities(getConfig());
    var timestamp = Date.now();
    dataEntities.forEach(function (dataEntity) {
      var current = dataEntity.getAttribute?.('babia-queryjson');
      if (!current) {
        return;
      }
      var currentUrl = root.CodeXRCommonRuntime.readQueryJsonUrl(current);
      if (!currentUrl) {
        return;
      }
      var nextUrl = currentUrl.split('?')[0]
        + '?codexrModeRevision=' + modeRevision
        + '&t=' + timestamp;
      var declarativeUrl = 'url: ' + nextUrl;
      if (mappingRuntime && typeof mappingRuntime.setDeclarativeAttribute === 'function') {
        mappingRuntime.setDeclarativeAttribute(dataEntity, 'babia-queryjson', declarativeUrl);
      } else {
        dataEntity.setAttribute('babia-queryjson', declarativeUrl);
      }
    });
    await new Promise(function (resolve) {
      root.setTimeout?.(resolve, 450);
    });
    // The fields on screen NOW, not those of when the save arrived, and only
    // while they are this analysis': the controller of the next one is not to
    // be written, nor this chart drawn as the kind of that one.
    var mappingState = isClassicOnTable() && !mappingRuntime?.hasPendingMapping?.()
      ? mappingRuntime?.getState?.()
      : null;
    if (mappingState && mappingRuntime.restoreState) {
      mappingRuntime.restoreState(mappingState);
    }
    state.lastNormalModeRevision = modeRevision;
    return dataEntities.length > 0;
  }

  async function waitForNormalChartReady(config, activation) {
    var snapshot = activation?.context?.snapshot || null;
    var modeRevision = getSnapshotModeRevision(snapshot, 'single');
    var refreshedFromRevision = await refreshNormalDataSources(modeRevision);
    var pending = state.pendingNormalRefresh;
    var completedPendingRefresh = false;
    if (pending && !refreshedFromRevision) {
      var completion = await getNormalRefreshRuntime().waitForCompletionAfter(pending.baseline, 5000);
      completedPendingRefresh = !!completion?.completed;
    }
    var chartIds = getNormalMappingTargetIds(config);
    if (chartIds.length && root.CodeXRAnalysisTableRuntime?.waitForChartsStable) {
      await root.CodeXRAnalysisTableRuntime.waitForChartsStable(chartIds, {
        timeoutMs: 8000,
        pollMs: 100,
        stablePasses: 2
      });
    }
    state.pendingNormalRefresh = null;
    return refreshedFromRevision || completedPendingRefresh;
  }

  function registerBuiltInLifecycles() {
    register('selection', {
      mappingContextId: null,
      activate: async function (activation) {
        await clearVisualizationsForSelection(activation);
      }
    });
    register('single', {
      mappingContextId: 'normal-analysis',
      captureState: function () {
        var config = getConfig();
        var mappingState = root.CodeXRMappingUiRuntime?.getState?.();
        var chartIds = getNormalMappingTargetIds(config);
        return {
          chartId: mappingState?.chartId || root.CodeXRMappingUiRuntime?.getSceneChartId?.() || null,
          chartIds: chartIds,
          mappingState: mappingState || null,
          chartTransforms: captureChartTransforms(chartIds)
        };
      },
      restoreState: function (activation) {
        var saved = activation?.savedState;
        if (!saved) { return; }
        var mappingRuntime = root.CodeXRMappingUiRuntime;
        if (saved.chartId && mappingRuntime?.getState?.()?.chartId !== saved.chartId) {
          mappingRuntime.selectChart?.(saved.chartId, { applyToEntities: false });
        }
        mappingRuntime?.switchMappingContext?.('normal-analysis', {
          reason: 'normal-analysis-state-restore',
          applyToEntities: false
        });
        if (saved.mappingState) {
          mappingRuntime?.restoreState?.(saved.mappingState, { applyToEntities: false });
        }
        restoreChartTransforms(saved.chartTransforms);
      },
      // The authoritative analysis-view snapshot is this mode's data-refresh
      // path (waitForNormalChartReady reads its modeRevision), so a snapshot
      // echo must re-activate it. Modes with their own shared entity don't
      // declare this and are left alone by echoes.
      consumesSnapshot: true,
      activate: function (activation) {
        var config = getConfig();
        ensureAnalysisSurfaceRuntime().activateMode('single');
        var chartIds = activation?.savedState?.chartIds || getNormalMappingTargetIds(config);
        if (chartIds.length) {
          root.CodeXRMappingUiRuntime?.setChartEntityIds?.(chartIds, { renormalize: false });
        }
        restoreChartTransforms(activation?.savedState?.chartTransforms);
        void waitForNormalChartReady(config, activation).then(function (dataChanged) {
          if (state.mode !== 'single' && state.activeLifecycleMode !== 'single') {
            return;
          }
          setNormalVisualizationVisible(true);
          // The transforms are of the chart that was left: one picked since
          // stands and scales its own way.
          var chartId = root.CodeXRMappingUiRuntime?.getState?.()?.chartId;
          if (!activation?.savedState?.chartId || !chartId || chartId === activation.savedState.chartId) {
            restoreChartTransforms(activation?.savedState?.chartTransforms);
          }
          if (dataChanged && chartIds.length) {
            root.CodeXRAnalysisTableRuntime?.renormalizeCharts?.(
              chartIds,
              'normal-analysis-data-refreshed'
            );
          }
        }).catch(function (error) {
          // LIFECYCLE-12: a failed wait must still bring the chart back
          // rather than leave Normal analysis empty with an unhandled rejection.
          root.console?.warn?.('[CodeXR][AnalysisMode] Normal chart did not report ready:', error);
          if (state.mode === 'single' || state.activeLifecycleMode === 'single') {
            setNormalVisualizationVisible(true);
          }
        });
      },
      deactivate: function () {
        setNormalVisualizationVisible(false);
      }
    });
  }

  function registerCollaboration(attempt) {
    if (state.collaborationRegistered) { return; }
    var client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (!client?.registerEntityRuntime) {
      // Keep looking, slower after 3 s, instead of giving up: a page whose
      // collaboration client loads late used to ignore every mode change of
      // the room, silently (LIFECYCLE-11). No client after a minute means
      // this page has no room (a standalone scene).
      if (attempt === 30) {
        root.console?.warn?.('[CodeXR][AnalysisMode] Collaboration client not ready after 3 s; still waiting for it.');
      }
      if (attempt < 90) {
        root.setTimeout?.(function () { registerCollaboration(attempt + 1); }, attempt < 30 ? 100 : 1000)?.unref?.();
      } else {
        root.console?.info?.('[CodeXR][AnalysisMode] No collaboration client after ~1 min; mode changes are not shared (standalone scene).');
      }
      return;
    }
    state.collaborationRegistered = true;
    client.registerEntityRuntime({
      entityKind: 'analysis-view',
      entityId: 'main',
      applySharedState: function (snapshot, meta) {
        if (VALID_MODES.has(snapshot?.mode)) {
          var viewRevision = Number(snapshot?.viewRevision || 0);
          // A room snapshot (join or re-join) is the room's whole current
          // state: it resets the revision floor, so a server whose session
          // restarted at a lower revision is not ignored as "stale" forever.
          if (meta?.source === 'snapshot') {
            state.lastAuthoritativeViewRevision = 0;
          }
          if (
            viewRevision > 0
            && viewRevision < state.lastAuthoritativeViewRevision
          ) {
            debugLog('Ignored stale authoritative analysis view', {
              mode: snapshot.mode,
              viewRevision: viewRevision,
              lastApplied: state.lastAuthoritativeViewRevision
            });
            return;
          }
          if (viewRevision > 0) {
            state.lastAuthoritativeViewRevision = Math.max(
              state.lastAuthoritativeViewRevision,
              viewRevision
            );
          }
          if (snapshot.mode === 'single' && snapshot.status !== 'ready') {
            state.pendingNormalRefresh = {
              baseline: getNormalRefreshRuntime().getState().completedGeneration,
              sourceRevision: Number(snapshot.sourceRevision || 0)
            };
          }
          // The echo of a pick that just failed on this page: re-running it
          // would fail again (twice per click, before). The failure already
          // told the room to go back to the selector.
          if (
            state.suppressEcho
            && state.suppressEcho.mode === snapshot.mode
            && Date.now() < state.suppressEcho.until
          ) {
            debugLog('Ignored the echo of an analysis that just failed here', { mode: snapshot.mode });
            return;
          }
          state.requestedMode = snapshot.mode === 'selection' ? state.requestedMode : snapshot.mode;
          var visibleMode = snapshot.mode;
          // Echo dedupe: a transition toward this exact mode is already in
          // flight (the runtime that sent analysis-mode-activate also called
          // changeAnalysis directly). Queueing the echo behind it would repeat
          // the whole deactivate/activate cycle — the double park/rebuild
          // behind the entry flicker.
          if (state.transitioning && state.pendingTransitionMode === visibleMode) {
            return;
          }

          // View routing: the mode's own lifecycle resolver wins over the
          // snapshot's controllerView. The server-side view can be stale (its
          // historical-comparison entity persists after the client clears the
          // comparison locally), and trusting it stranded the panel on the
          // generic mapping with nothing rendered. The client's live state is
          // the routing authority; the snapshot view is only a fallback.
          var echoView = lifecycles[visibleMode]?.resolveControllerView?.()
            || snapshot.controllerView
            || getDefaultControllerViewForMode(visibleMode);
          void changeAnalysis(visibleMode, {
            reason: 'authoritative-analysis-view',
            snapshot: snapshot,
            controllerView: echoView,
            panelViewId: visibleMode === 'selection'
              ? state.selectionPanelView
              : getPanelViewForControllerView(echoView)
          });
        }
      },
      publishInitialSharedState: function () {}
    });
  }

  root.CodeXRAnalysisModeRuntime = {
    register: register,
    registerModeOption: registerModeOption,
    isModePaused: isModePaused,
    openSelector: openSelector,
    resumeRequestedMode: resumeRequestedMode,
    setSelectionPanel: function (viewId) {
      state.selectionPanelView = String(viewId || 'visualization-mode');
    },
    changeAnalysis: changeAnalysis,
    selectModeOption: selectModeOption,
    deactivate: deactivate,
    getState: function () {
      return {
        mode: state.mode,
        requestedMode: state.requestedMode,
        controllerView: state.controllerView,
        activeLifecycleMode: state.activeLifecycleMode,
        transitioning: state.transitioning,
        pendingTransitionMode: state.pendingTransitionMode,
        lastAuthoritativeViewRevision: state.lastAuthoritativeViewRevision,
        generation: state.generation,
        activation: state.activation
          ? { mode: state.activation.mode, generation: state.activation.generation, runningMs: Date.now() - state.activation.startedAt }
          : null,
        lastError: state.lastError ? Object.assign({}, state.lastError) : null,
        selectorStatus: state.selectorStatus ? Object.assign({}, state.selectorStatus) : null
      };
    },
    setSelectorStatus: setSelectorStatus,
    __testing: {
      clearVisualizationsForSelection: clearVisualizationsForSelection,
      removeResidualVisualRoots: removeResidualVisualRoots,
      setHookTimeoutMs: function (ms) {
        LIFECYCLE_HOOK_TIMEOUT_MS = Number(ms) > 0 ? Number(ms) : LIFECYCLE_HOOK_TIMEOUT_MS;
      },
      reset: function () {
        Object.keys(lifecycles).forEach(function (key) { delete lifecycles[key]; });
        state.mode = 'single';
        state.activeLifecycleMode = 'single';
        state.requestedMode = 'single';
        state.controllerView = 'single.mapping';
        state.transitioning = false;
        state.pendingTransitionMode = null;
        state.generation = 0;
        state.transition = Promise.resolve();
        state.modeSnapshots = {};
        state.lastAuthoritativeViewRevision = 0;
        state.collaborationRegistered = false;
        state.pendingNormalRefresh = null;
        state.lastNormalModeRevision = 0;
        state.modeOptions = [];
        state.selectionPanelView = 'visualization-mode';
        state.activation = null;
        state.lastError = null;
        state.suppressEcho = null;
        state.selectorStatus = null;
      }
    }
  };
  if (root.document) {
    // Each boot step is isolated: a failure in one (e.g. a config that is not
    // in the DOM yet) must never prevent the later steps from running — that
    // is how the analysis selector silently disappeared from the controller.
    [getNormalRefreshRuntime, ensureAnalysisSurfaceRuntime, registerBuiltInLifecycles,
      function () { mountModePanel(0); },
      function () { registerCollaboration(0); }].forEach(function (step) {
      try {
        step();
      } catch (error) {
        root.console?.warn?.('[CodeXR][AnalysisMode] boot step failed:', error);
      }
    });
  }
})(typeof window !== 'undefined' ? window : this);
