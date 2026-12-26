// == xrChartMappingUiRuntime.js | pendingValidation (assembled per manifest.json; see COMPONENTS.md) ==
  /** The mapping on the table is a good one: kept, and told to the analysis that draws it. */
  function confirmMapping() {
    clearPendingValidationTimers();
    state.pendingMapping = null;
    state.lastKnownGoodMapping = cloneMapping(state.selectedByDimension);
    saveActiveMappingProfile();
    notifyMappingConfirmed(state.lastKnownGoodMapping);
  }

  /** Puts back the field the pick replaced, for everyone: the room saw the pick when it was made. */
  function revertPendingMapping(config, reason) {
    var pending = state.pendingMapping;
    var mapping = cloneMapping(state.selectedByDimension);
    mapping[pending.dimensionId] = pending.previousField;
    clearPendingValidationTimers();
    state.pendingMapping = null;
    applyMappingSnapshot(config, mapping, reason);
    shareField(pending.dimensionId);
    renderRows(config);
  }

  function evaluatePendingMapping(config, token, result) {
    if (!state.pendingMapping || state.pendingMapping.token !== token) {
      return;
    }
    var pending = state.pendingMapping;

    if (result && result.valid && result.stabilized) {
      clearInvalidOption(pending.dimensionId, pending.fieldName);
      confirmMapping();
      resizeTrace('mapping-confirmed', { token: token, selectedByDimension: state.lastKnownGoodMapping });
      renderRows(config);
      return;
    }

    if (result && result.valid && !result.stabilized) {
      revertPendingMapping(config, 'mapping-ui-unstable-revert');
      scheduleContainmentValidationBursts('mapping-ui-revert');
      setStatusMessage(
        'The chart did not stabilize inside the table after changing this metric. Code-XR restored the previous mapping.',
        'error',
        4800
      );
      resizeTrace('mapping-reverted-unstable-containment', {
        token: token,
        reason: result.reason || result.state || 'not-stabilized'
      });
      return;
    }

    if (result && result.state === 'invalid') {
      var invalidStatus = (result.statuses || []).find(function (status) {
        return status && status.valid === false && status.ready === true;
      });
      var reason = invalidStatus?.message || 'The selected mapping produced invalid chart geometry.';
      var friendlyMessage = buildFriendlyInvalidMappingMessage(config, pending.dimensionId, pending.fieldName, reason, true);
      markInvalidOption(pending.dimensionId, pending.fieldName, friendlyMessage);
      revertPendingMapping(config, 'mapping-ui-revert');
      setStatusMessage(friendlyMessage, 'error', 4800);
      resizeTrace('mapping-reverted-invalid-babia-frame', { token: token, reason: reason });
      return;
    }

    revertPendingMapping(config, 'mapping-ui-timeout-revert');
    scheduleContainmentValidationBursts('mapping-ui-timeout-revert');
    setStatusMessage(
      'The chart did not finish rebuilding. Code-XR restored the previous mapping; you can try this field again.',
      'error',
      4800
    );
  }

  function schedulePendingMappingValidation(config, token) {
    clearPendingValidationTimers();
    var runtime = root.CodeXRAnalysisTableRuntime;
    var chartTargets = buildChartValidationTargets(config);
    requestChartContainmentRenormalize('mapping-ui-validation-start');
    scheduleContainmentValidationBursts('mapping-ui-validation');
    if (!runtime || typeof runtime.waitForChartsStable !== 'function') {
      var timer = setTimeout(function () {
        var status = inspectChartStatus(config);
        evaluatePendingMapping(config, token, {
          state: status && status.valid ? 'stabilized' : 'invalid',
          valid: !!(status && status.valid),
          stabilized: !!(status && status.valid),
          statuses: status ? [status] : []
        });
      }, 1200);
      state.pendingValidationTimers.push(timer);
      return;
    }

    runtime.waitForChartsStable(chartTargets, {
      timeoutMs: 26000,
      pollMs: 120,
      stablePasses: 2
    }).then(function (result) {
      evaluatePendingMapping(config, token, result);
    });
  }

  // Safety net for a chart TYPE switch. The per-dimension pending-mapping flow
  // above never covered it, so a chart that came out geometrically invalid just
  // stayed broken on screen while the panel said "Chart changed to X". Reverts
  // ONLY on genuinely invalid geometry — a slow chart is not a failure, so
  // timeouts are left alone (unlike the per-dimension flow, which is reverting a
  // single field the user can retry).
  function scheduleChartSwitchValidation(config, chartId, previousChartId) {
    var runtime = root.CodeXRAnalysisTableRuntime;
    if (!runtime || typeof runtime.waitForChartsStable !== 'function' || !previousChartId || previousChartId === chartId) {
      return;
    }
    state.chartSwitchToken = (state.chartSwitchToken || 0) + 1;
    var token = state.chartSwitchToken;
    runtime.waitForChartsStable(buildChartValidationTargets(config), {
      timeoutMs: 26000,
      pollMs: 120,
      stablePasses: 2
    }).then(function (result) {
      // A newer switch (or a mode change) supersedes this check.
      if (token !== state.chartSwitchToken || getActiveChartId(getConfig()) !== chartId) {
        return;
      }
      if (!result || result.state !== 'invalid') {
        return;
      }
      var invalidStatus = (result.statuses || []).find(function (status) {
        return status && status.valid === false && status.ready === true;
      });
      resizeTrace('chart-switch-reverted-invalid', {
        chartId: chartId,
        previousChartId: previousChartId,
        reason: invalidStatus?.reason || 'invalid-chart-state'
      });
      if (selectChartByPerson(previousChartId)) {
        setStatusMessage(
          (invalidStatus?.message || 'That chart produced invalid geometry.')
            + ' Code-XR restored the previous chart.',
          'error',
          4800
        );
      }
    });
  }

  // Re-fit ladder for the seconds after a mapping/chart change, while Babia is
  // still building geometry. It stops as soon as every chart reports a settled,
  // valid fit: the full 18 s ladder kept re-measuring an already stable scene,
  // and each rung landed inside the previous rung's 650 ms transition.
  function scheduleContainmentValidationBursts(reason) {
    var analysisTableRuntime = root.CodeXRAnalysisTableRuntime;
    if (!analysisTableRuntime || typeof analysisTableRuntime.renormalizeAll !== 'function') {
      return;
    }
    if (state.containmentBurstChain) {
      state.containmentBurstChain.cancelled = true;
    }
    var chain = { cancelled: false };
    state.containmentBurstChain = chain;
    [650, 1300, 2200, 3600, 5200, 7600, 10500, 14000, 18000].forEach(function (delayMs, index) {
      var timer = setTimeout(function () {
        if (chain.cancelled) {
          return;
        }
        analysisTableRuntime.renormalizeAll((reason || 'mapping-ui-validation') + '-burst-' + (index + 1));
        var diagnostic = analysisTableRuntime.getActiveContainmentDiagnostics?.();
        var settled = !!diagnostic
          && diagnostic.level === 'ok'
          && (diagnostic.statuses || []).length > 0
          && (diagnostic.statuses || []).every(function (status) {
            return status && status.ready === true && status.valid !== false;
          });
        if (settled) {
          chain.cancelled = true;
        }
      }, delayMs);
      state.pendingValidationTimers.push(timer);
    });
  }

  function resizeTrace(label, payload) {
    if (payload !== undefined) {
      console.log('[Re-size] ' + label, payload);
      return;
    }
    console.log('[Re-size] ' + label);
  }

  // One re-fit request, on the next frame. Waiting for Babia to finish building
  // the geometry is the containment component's job (markWaitingGeometry +
  // scheduleRetry + its stabilization loop); the extra 300 ms "settled" pass
  // this used to schedule was a second, competing retry mechanism whose only
  // visible effect was a late re-fit — the flash after the scene was already
  // correct.
  function requestChartContainmentRenormalize(reason) {
    var analysisTableRuntime = root.CodeXRAnalysisTableRuntime;
    if (!analysisTableRuntime || typeof analysisTableRuntime.renormalizeAll !== 'function') {
      return;
    }

    requestPanelSceneFrame(function () {
      analysisTableRuntime.renormalizeAll(reason || 'mapping-ui-change');
    });
  }
