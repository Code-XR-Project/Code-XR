  // == xrChartMappingUiRuntime.js | chartDataSlice (assembled per manifest.json; see COMPONENTS.md) ==
  //
  // Top-N sliced datasource for row-budgeted charts.
  //
  // The bars/cyls families draw ONE element per data row keyed by the axis
  // label — Babia does not aggregate, and duplicate labels overwrite each
  // other — so a deep analysis (hundreds of rows) turns them into unreadable
  // walls that the table then shrinks to nothing. Charts whose presentation
  // profile declares a rowBudget therefore read from a CodeXR-maintained
  // babia-queryjson entity that carries only the top-N rows, ranked by the
  // field mapped to the profile's orderBy dimension. Boats has no budget (its
  // design is per-file) and keeps the full tree.
  //
  // The slice also honours dimension value rules BY VALUE: rows whose mapped
  // field violates numeric-positive are dropped (babia-cylsmap computes axis
  // lengths with Math.max over radii filtered by `o != ''`, which drops 0 and
  // yields -Infinity axes when any radius is 0 — the "invalid axes" rejection).
  //
  // One slice entity per underlying source (normal analysis: data; historical
  // duals: one per comparison producer). Each slice subscribes to its
  // producer's NotiBuffer, so re-analysis pushes and evolution frame swaps
  // flow through automatically.

  var CHART_DATA_SLICE_PREFIX = 'codexrChartDataSlice__';
  // sourceId -> { el, producer, notiBufferId, rows, lastChartId, lastMapping }
  var chartDataSlices = {};

  function getSliceEntityId(sourceId) {
    return CHART_DATA_SLICE_PREFIX + sourceId;
  }

  function getSourceIdFromSliceId(candidateId) {
    var value = String(candidateId || '');
    return value.indexOf(CHART_DATA_SLICE_PREFIX) === 0
      ? value.slice(CHART_DATA_SLICE_PREFIX.length)
      : null;
  }

  // Mirror of the value rules templateCharts declares per dimension, for
  // scenes whose injected config predates them (and for harnesses without a
  // config). The injected availableCharts always wins when present.
  var DIMENSION_VALUE_RULES_FALLBACK = {
    bars: { height: 'numeric-finite' },
    barsmap: { height: 'numeric-finite' },
    cyls: { height: 'numeric-finite', radius: 'numeric-positive' },
    cylsmap: { height: 'numeric-finite', radius: 'numeric-positive' },
    bubbles: { height: 'numeric-finite', radius: 'numeric-positive' },
    pie: { size: 'numeric-positive' },
    donut: { size: 'numeric-positive' }
  };

  function getChartDimensionDefs(config, chartId) {
    var charts = Array.isArray(config && config.availableCharts) ? config.availableCharts : [];
    for (var i = 0; i < charts.length; i += 1) {
      if (charts[i] && charts[i].id === chartId) {
        return Array.isArray(charts[i].dimensions) ? charts[i].dimensions : [];
      }
    }
    var fallbackRules = DIMENSION_VALUE_RULES_FALLBACK[chartId] || {};
    return Object.keys(fallbackRules).map(function (dimensionId) {
      return { id: dimensionId, valueRule: fallbackRules[dimensionId] };
    });
  }

  function computeChartDataSlice(chartId, rows, mappingSnapshot) {
    var profile = getChartPresentation(chartId);
    var budget = Number(profile.rowBudget);
    if (!Array.isArray(rows) || !isFinite(budget) || budget <= 0) {
      return Array.isArray(rows) ? rows : [];
    }
    var mapping = mappingSnapshot || {};
    var dimensionDefs = getChartDimensionDefs(getConfig(), chartId);

    var filtered = rows.filter(function (row) {
      if (!row || typeof row !== 'object') {
        return false;
      }
      for (var i = 0; i < dimensionDefs.length; i += 1) {
        var dimension = dimensionDefs[i];
        var field = dimension && mapping[dimension.id];
        if (!field || !dimension.valueRule) {
          continue;
        }
        // Nothing (null, an empty text) is no value, and not a zero.
        var value = row[field] === null || row[field] === '' ? NaN : Number(row[field]);
        if (dimension.valueRule === 'numeric-positive' && !(isFinite(value) && value > 0)) {
          return false;
        }
        if (dimension.valueRule === 'numeric-finite' && !isFinite(value)) {
          return false;
        }
      }
      return true;
    });

    var orderField = profile.orderBy ? mapping[profile.orderBy] : null;
    if (orderField) {
      // Stable rank by the mapped magnitude, largest first: the slice keeps
      // the rows the chart is most likely being asked about.
      filtered = filtered
        .map(function (row, index) { return { row: row, index: index }; })
        .sort(function (a, b) {
          var left = Number(a.row[orderField]);
          var right = Number(b.row[orderField]);
          var leftRank = isFinite(left) ? left : -Infinity;
          var rightRank = isFinite(right) ? right : -Infinity;
          if (leftRank !== rightRank) {
            return rightRank - leftRank;
          }
          return a.index - b.index;
        })
        .map(function (entry) { return entry.row; });
      // BabiaXR divides by the tallest one: over zeros (the classes of a project
      // that has none) it leaves bare axes and an error per frame. No rows at
      // all is what the table explains, also after a save or in one revision.
      if (filtered.length && Number(filtered[0][orderField]) === 0) {
        return [];
      }
    }

    // Babia keys chart elements by the label values of the keyBy dimensions
    // (babia-name): rows sharing a key collapse onto one element and the
    // later row silently overwrites the earlier one — three same-named
    // vendored files became one corrupted bar. Keep only the highest-ranked
    // row per distinct key combination.
    var keyFields = Array.isArray(profile.keyBy)
      ? profile.keyBy.map(function (dimensionId) { return mapping[dimensionId]; }).filter(Boolean)
      : [];
    if (keyFields.length) {
      // Without a prototype: a function can be called `constructor`.
      var seenKeys = Object.create(null);
      filtered = filtered.filter(function (row) {
        var key = keyFields.map(function (field) { return String(row[field]); }).join('\u0000');
        if (seenKeys[key]) {
          return false;
        }
        seenKeys[key] = true;
        return true;
      });
    }

    // A number written as a text ("12", as a sheet exports it) is one for
    // BabiaXR too: it adds the sizes of a pie, and texts are put one after another.
    var numberFields = dimensionDefs
      .map(function (dimension) { return dimension && dimension.valueRule && mapping[dimension.id]; })
      .filter(Boolean);
    return filtered.slice(0, budget).map(function (row) {
      var copy = Object.assign({}, row);
      numberFields.forEach(function (field) { copy[field] = Number(row[field]); });
      return copy;
    });
  }

  /** Whether the chart on the table would be empty with this mapping. */
  function leavesChartEmpty(config, mappingSnapshot) {
    var componentName = getChartComponentName(config);
    return getChartEntities(config).some(function (chartEntity) {
      var record = chartDataSlices[getSourceIdFromSliceId(chartEntity.getAttribute?.(componentName)?.from)];
      return !!record?.rows?.length
        && computeChartDataSlice(record.lastChartId, record.rows, mappingSnapshot).length === 0;
    });
  }

  /** Whether another chart would have no row to draw with this mapping, over the source it would read. */
  function opensEmpty(config, chartId, mappingSnapshot) {
    return getChartEntities(config).some(function (chartEntity) {
      var owned = resolveEntityOwnedChartSource(chartEntity, chartId);
      var sourceId = owned ? owned.from : getChartFromSource(chartId, readCurrentChartData(chartEntity));
      var record = sourceId ? ensureChartDataSlice(getSourceIdFromSliceId(sourceId) || sourceId) : null;
      return !!record?.rows?.length
        && computeChartDataSlice(chartId, record.rows, mappingSnapshot).length === 0;
    });
  }

  /**
   * The mapping a chart can open with: the given one, or the same with a size
   * that has values when it is zero in every row (a folder of HTML has lines,
   * not functions). Null when nothing can be drawn: BabiaXR throws half-way,
   * with the previous chart already gone.
   */
  function getDrawableMapping(config, chartId, mappingSnapshot) {
    if (!opensEmpty(config, chartId, mappingSnapshot)) {
      return mappingSnapshot;
    }
    var tallest = getChartPresentation(chartId).orderBy;
    var sizes = getChartDimensionDefs(config, chartId).filter(function (dimension) {
      return dimension && (dimension.valueRule === 'numeric-positive' || dimension.id === tallest);
    }).map(function (dimension) { return dimension.id; });
    // One size at a time first; both with one field when neither has values.
    var changes = sizes.map(function (id) { return [id]; }).concat(sizes.length > 1 ? [sizes] : []);
    for (var i = 0; i < changes.length; i += 1) {
      var firstId = changes[i][0];
      var options = getDimensionsForChart(config, chartId).find(function (dimension) {
        return dimension && dimension.id === firstId;
      });
      var fields = (options && options.fields) || [];
      for (var j = 0; j < fields.length; j += 1) {
        var candidate = cloneMapping(mappingSnapshot);
        changes[i].forEach(function (id) { candidate[id] = fields[j]; });
        if (!opensEmpty(config, chartId, candidate)) {
          return candidate;
        }
      }
    }
    return null;
  }

  function applyChartDataSliceRows(record) {
    if (!record || !record.el || !Array.isArray(record.rows) || !record.lastChartId) {
      return;
    }
    var sliceRows = computeChartDataSlice(record.lastChartId, record.rows, record.lastMapping);
    record.drawn = sliceRows.length;
    try {
      record.el.setAttribute('babia-queryjson', 'data', JSON.stringify(sliceRows));
    } catch (error) {
      console.warn('CODEXR_MAPPING_UI: could not update chart data slice', error);
    }
    updateStatusText();
  }

  /** What the chart on the table leaves out: bars of the 20 largest files look like the whole project. */
  function getRowBudgetNote() {
    var config = getConfig();
    var componentName = getChartComponentName(config);
    var records = componentName ? getChartEntities(config).map(function (chartEntity) {
      return chartDataSlices[getSourceIdFromSliceId(chartEntity.getAttribute?.(componentName)?.from)];
    }) : [];
    var cut = records.find(function (record) {
      return !!record && record.rows?.length > record.drawn
        && record.drawn === Number(getChartPresentation(record.lastChartId).rowBudget);
    });
    return cut ? 'Only the ' + cut.drawn + ' largest of ' + cut.rows.length + ' are drawn.' : '';
  }

  function ensureChartDataSlice(sourceId) {
    var document = getDoc();
    var producerEl = document ? document.getElementById(sourceId) : null;
    var producer = producerEl && producerEl.components && producerEl.components['babia-queryjson'];
    var existing = chartDataSlices[sourceId];
    if (existing) {
      // A producer that was removed and rebuilt under the same id (project
      // evolution re-entry) leaves the record subscribed to a dead buffer:
      // the slice would never see the new frames. Re-subscribe instead.
      // The same holds while the new one has not run its init yet (a second
      // drilled folder): the old slice left the page with the old producer, and
      // a chart pointed at it draws nothing.
      var replaced = !!producerEl && producerEl !== existing.producerEl;
      if (!replaced && (!producer || existing.producer === producer)) {
        return existing;
      }
      try {
        existing.producer?.notiBuffer?.unregister?.(existing.notiBufferId);
      } catch (_error) {
        // The old buffer is gone with its entity; nothing to unsubscribe.
      }
      delete chartDataSlices[sourceId];
    }
    if (!producer || !producer.notiBuffer) {
      // Not a queryjson producer (or not initialized yet): nothing to slice.
      return null;
    }
    var sliceEl = document.getElementById(getSliceEntityId(sourceId));
    if (!sliceEl) {
      sliceEl = document.createElement('a-entity');
      sliceEl.id = getSliceEntityId(sourceId);
      (producerEl.parentNode || producerEl.sceneEl || document.body).appendChild(sliceEl);
    }
    var record = {
      el: sliceEl,
      producer: producer,
      producerEl: producerEl,
      notiBufferId: undefined,
      rows: null,
      lastChartId: null,
      lastMapping: null
    };
    // NotiBuffer.register fires immediately when the producer already has
    // data, so `record.rows` is normally populated before this returns; later
    // pushes (re-analysis, evolution frames) recompute the slice in place.
    record.notiBufferId = producer.notiBuffer.register(function (rows) {
      record.rows = Array.isArray(rows) ? rows : [];
      applyChartDataSliceRows(record);
    });
    chartDataSlices[sourceId] = record;
    return record;
  }

  // A comparison opened with boats has no lists yet, and a list made in the same
  // moment as its chart comes too late: bars drew every file of both sides first
  // (a browser stopped for half a minute with 3,000 files). Ready before that.
  function warmOwnedChartDataSlices(chartEntityIds) {
    (chartEntityIds || []).forEach(function (id) {
      var owned = resolveEntityOwnedChartSource(getDoc()?.getElementById?.(id), 'bars');
      if (owned?.from) { ensureChartDataSlice(owned.from); }
    });
  }

  function updateChartDataSlice(sourceId, chartId, mappingSnapshot) {
    var record = ensureChartDataSlice(sourceId);
    if (!record) {
      return false;
    }
    record.lastChartId = chartId;
    record.lastMapping = Object.assign({}, mappingSnapshot || {});
    applyChartDataSliceRows(record);
    return true;
  }

  // Builds (or refreshes) the slice behind a producer for one chart and
  // returns the slice entity, so a caller that mounts its own producer can
  // wait for the slice's babia-queryjson before building the chart on it.
  // Without that wait the first build falls back to the raw source, which for
  // project evolution meant every frame rendered every row (CHARTS-8).
  function prepareChartDataSlice(sourceId, chartId, mappingSnapshot) {
    if (!sourceId || !getChartPresentation(chartId).rowBudget) {
      return null;
    }
    var underlyingSourceId = getSourceIdFromSliceId(sourceId) || sourceId;
    if (!updateChartDataSlice(underlyingSourceId, chartId, mappingSnapshot)) {
      return null;
    }
    return chartDataSlices[underlyingSourceId].el;
  }

  // Called while building a chart's component data: budgeted charts are
  // redirected to their source's slice entity; everything else (boats' tree,
  // unknown producers) keeps the original source untouched.
  function resolveChartDataSourceId(chartId, sourceId, mappingSnapshot) {
    var profile = getChartPresentation(chartId);
    if (!profile.rowBudget || !sourceId) {
      return sourceId;
    }
    var underlyingSourceId = getSourceIdFromSliceId(sourceId) || sourceId;
    if (!updateChartDataSlice(underlyingSourceId, chartId, mappingSnapshot)) {
      // Producer not ready yet (bootstrap): keep the raw source for now and
      // re-point once the slice can be built.
      scheduleChartDataSliceSync();
      return underlyingSourceId;
    }
    var record = chartDataSlices[underlyingSourceId];
    var sliceComponent = record.el.components && record.el.components['babia-queryjson'];
    if (!sliceComponent || !sliceComponent.notiBuffer) {
      // The slice entity was created this very tick: A-Frame registers the
      // component instance BEFORE running init(), so `components` may already
      // list babia-queryjson while its notiBuffer does not exist yet. Babia's
      // updateFunction silently skips registration in that window, leaving
      // the chart permanently data-less. Render from the raw source once and
      // re-point when the slice is genuinely live.
      scheduleChartDataSliceSync();
      return underlyingSourceId;
    }
    return getSliceEntityId(underlyingSourceId);
  }

  // Re-points the ACTIVE chart entities at their slice when they still read a
  // raw source that should be budgeted. Used at bootstrap (a generated scene's
  // initial chart carries `from: data` in its HTML) and whenever a slice
  // entity was not yet live at build time.
  function syncActiveChartDataSlice() {
    var config = getConfig();
    // Warm the main slice as soon as the producer is live, whatever chart is
    // active: a budgeted chart built against a slice that does not exist yet
    // falls back to the raw source once, and Babia's keyed element reuse then
    // keeps the raw build's positions when the slice lands.
    ensureChartDataSlice('data');
    var chartId = state.activeChartId || (config && config.chartId) || null;
    if (!chartId || !getChartPresentation(chartId).rowBudget) {
      return true;
    }
    var componentName = COMPONENT_BY_CHART[chartId];
    if (!componentName) {
      return true;
    }
    var mapping = Object.keys(state.selectedByDimension || {}).length
      ? state.selectedByDimension
      : ((config && config.defaultMappingsByChart && config.defaultMappingsByChart[chartId]) || {});
    var synced = true;
    getChartEntities(config).forEach(function (chartEntity) {
      var currentData = chartEntity && typeof chartEntity.getAttribute === 'function'
        ? chartEntity.getAttribute(componentName)
        : null;
      if (!currentData || typeof currentData !== 'object' || !currentData.from) {
        // A chart put on the table just now (a drilled folder): look again.
        synced = false;
        return;
      }
      var currentSource = String(currentData.from);
      var resolved = resolveChartDataSourceId(chartId, currentSource, mapping);
      if (getSourceIdFromSliceId(currentSource) && !getSourceIdFromSliceId(resolved)) {
        // Generated scenes start on the slice (an empty one until `data` has
        // rows). Falling back to the raw source here would bring back the
        // all-rows first build; keep the slice and try again shortly.
        synced = false;
        return;
      }
      if (resolved !== currentSource) {
        // It was drawn with every row. Babia finds its bars by name and takes out
        // one of each when the rows change: with a new 'from' alone, the other
        // functions called __init__ stayed on the table, far from the rest.
        applyChartTypeToEntity(chartEntity, chartId, mapping);
        // Only now it reads the list, and the panel can say what it leaves out.
        updateStatusText();
      } else if (!getSourceIdFromSliceId(currentSource)) {
        synced = false;
      }
    });
    return synced;
  }

  var chartDataSliceSyncTimer = null;
  var chartDataSliceSyncAttempts = 0;

  var chartDataSliceSyncing = false;

  function scheduleChartDataSliceSync() {
    // The limit is for one wait that does not end; each new chart has its own.
    if (!chartDataSliceSyncing) {
      chartDataSliceSyncAttempts = 0;
    }
    if (chartDataSliceSyncTimer || chartDataSliceSyncAttempts >= 25) {
      return;
    }
    chartDataSliceSyncTimer = root.setTimeout?.(function () {
      chartDataSliceSyncTimer = null;
      chartDataSliceSyncAttempts += 1;
      chartDataSliceSyncing = true;
      try {
        if (!syncActiveChartDataSlice()) {
          scheduleChartDataSliceSync();
        }
      } finally {
        chartDataSliceSyncing = false;
      }
    }, 400);
  }

  // Mapping changes ranked/filter fields: recompute the slice content behind
  // every chart entity that reads from one, keeping `from` untouched.
  function refreshChartDataSlicesForMapping(chartEntities, componentName, chartId, mappingSnapshot) {
    (chartEntities || []).forEach(function (chartEntity) {
      var currentData = chartEntity && componentName ? chartEntity.getAttribute(componentName) : null;
      var sourceId = currentData && typeof currentData === 'object'
        ? getSourceIdFromSliceId(currentData.from)
        : null;
      if (sourceId) {
        updateChartDataSlice(sourceId, chartId, mappingSnapshot);
      }
    });
  }
