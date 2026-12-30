// == xrChartMappingUiRuntime.js | sharedMapping (assembled per manifest.json; see COMPONENTS.md) ==
  // The chart and the fields a person picks are everyone's (#1177). Each
  // mapping context (classic, evolution, the functions of a file...) is one
  // shared facet: its value is the chart, its entries the field of each
  // dimension, `chart|dimension`. Two people changing two axes at the same
  // moment keep both changes, and who joins in another analysis finds the
  // mapping of this one when they come back to it.
  var sharedMappings = {};

  function sharedMappingItems() {
    var chartId = getActiveChartId(getConfig());
    var items = {};
    Object.keys(state.selectedByDimension).forEach(function (dimensionId) {
      items[chartId + '|' + dimensionId] = state.selectedByDimension[dimensionId];
    });
    return items;
  }

  function shareChart() {
    sharedMappings[state.activeMappingContextId]?.share(getActiveChartId(getConfig()));
  }

  function shareField(dimensionId) {
    sharedMappings[state.activeMappingContextId]?.shareItem(
      getActiveChartId(getConfig()) + '|' + dimensionId,
      state.selectedByDimension[dimensionId]
    );
  }

  /** The room's fields, by chart. */
  function fieldsByChart(items) {
    var byChart = {};
    Object.keys(items || {}).forEach(function (key) {
      var cut = key.indexOf('|');
      var chartId = key.slice(0, cut);
      byChart[chartId] = byChart[chartId] || {};
      byChart[chartId][key.slice(cut + 1)] = items[key];
    });
    return byChart;
  }

  /** The fields of a chart that is not on the table wait in its profile. */
  function keepFieldsForLater(config, contextId, chartId, fields) {
    var key = getMappingProfileKey(contextId, chartId);
    var profile = state.mappingProfiles[key] || { visible: state.visible, invalidOptionsByDimension: {} };
    var mapping = Object.assign({}, profile.lastKnownGoodMapping || getDefaultMappingForChart(config, chartId), fields);
    state.mappingProfiles[key] = Object.assign({}, profile, {
      selectedByDimension: mapping,
      lastKnownGoodMapping: cloneMapping(mapping)
    });
  }

  function applySharedFields(config, fields) {
    var changed = Object.keys(fields || {}).filter(function (dimensionId) {
      return state.selectedByDimension[dimensionId] !== fields[dimensionId];
    });
    if (!changed.length) {
      return true;
    }
    if (state.pendingMapping && changed.indexOf(state.pendingMapping.dimensionId) >= 0) {
      clearPendingValidationTimers();
      state.pendingMapping = null;
    }
    var mapping = Object.assign({}, state.selectedByDimension, fields);
    if (isDelegatedEntityApply()) {
      state.selectedByDimension = mapping;
    } else if (!applyMappingSnapshot(config, mapping, 'mapping-ui-room-sync')) {
      return false;
    }
    state.lastKnownGoodMapping = cloneMapping(mapping);
    if (state.pendingMapping) {
      // This page's own pick on another axis is still being checked.
      state.lastKnownGoodMapping[state.pendingMapping.dimensionId] = state.pendingMapping.previousField;
    }
    saveActiveMappingProfile();
    renderRows(config);
    notifyMappingConfirmed(state.lastKnownGoodMapping);
    return true;
  }

  function applySharedMapping(contextId, entry) {
    var config = getConfig();
    // Another person's change made while this page plays the movie lands when
    // playback pauses (COLLAB-SYNC-3): setMappingControlsEnabled asks again.
    // The one that comes while an analysis has no chart yet lands with its chart.
    if (!config || state.mappingControlsLocked || (!isDelegatedEntityApply() && !getChartEntities(config).length)) {
      return false;
    }
    var fields = fieldsByChart(entry.items);
    Object.keys(fields).forEach(function (id) {
      if (id !== getActiveChartId(config)) {
        keepFieldsForLater(config, contextId, id, fields[id]);
      }
    });
    if (entry.value && entry.value !== getActiveChartId(config)) {
      selectChart(entry.value, { fromRoom: true });
      return getActiveChartId(config) === entry.value;
    }
    return applySharedFields(config, fields[getActiveChartId(config)]);
  }

  /** The mapping context on the table is another one: what the room holds for it is applied. */
  function followSharedMapping() {
    var contextId = state.activeMappingContextId;
    var client = getCollaborationClient();
    if (!client || typeof client.createSharedInteraction !== 'function') {
      return;
    }
    sharedMappings[contextId] = sharedMappings[contextId] || client.createSharedInteraction({
      facet: 'mapping:' + contextId.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40),
      context: function () { return state.activeMappingContextId === contextId ? 'mapping' : null; },
      items: sharedMappingItems,
      apply: function (entry) { return applySharedMapping(contextId, entry); },
      describe: function () { return 'changed the chart or its axes'; }
    });
    // Not while the analysis is still being put on the table. All of it, also what this page took
    // before: a pick it was still checking when the analysis changed is not in its profile (#1430).
    setTimeout(sharedMappings[contextId].reapply, 0);
  }
