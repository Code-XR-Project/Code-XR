
    // Debug mode - set to true to trace live reload in the browser console.
    // Same convention as the LivePanel scripts (DEBUG_MODE + debugLog), with
    // page-unique names: this is a classic script sharing the page's global scope.
    const LIVE_RELOAD_DEBUG_MODE = false;

    function liveReloadDebugLog(...args) {
      if (LIVE_RELOAD_DEBUG_MODE) {
        console.log(...args);
      }
    }

    function hasOfflineExportMarker() {
      try {
        const node = document.getElementById('codexr-tooling-config-virtual-screen');
        const config = JSON.parse(node && node.textContent ? node.textContent : '{}');
        return config.offlineExport === true;
      } catch (_error) {
        return false;
      }
    }

    const liveReloadDisabled = hasOfflineExportMarker();
    // The live channel (CodeXRLiveChannel, templates/components/live/liveChannel.js,
    // bundled ahead of this script): one WebSocket to /codexr-live that
    // reconnects with back-off and reports missed updates (onResync).
    let liveChannel = null;

    if (liveReloadDisabled) {
      liveReloadDebugLog(' Offline export detected: live reload disabled.');
    } else {
      liveReloadDebugLog(' Setting up the live channel for unified live reload...');
      // Defensive compatibility for copies produced before the synchronous
      // marker existed. Current exports never open the channel in the first
      // place; older ones still close it as soon as their manifest is found.
      fetch('./codexr-export-manifest.json', { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : null))
        .then((manifest) => {
          if (manifest && manifest.kind === 'codexr-export') {
            liveReloadDebugLog(' Offline export detected: live reload disabled.');
            stopLiveReload();
          }
        })
        .catch(() => {});
    }
    const CHART_COMPONENT_TYPES = [
      'babia-bars',
      'babia-barsmap',
      'babia-boats',
      'babia-cyls',
      'babia-cylsmap',
      'babia-pie',
      'babia-doughnut',
      'babia-bubbles'
    ];

    function getNormalRefreshRuntime() {
      return window.CodeXRNormalAnalysisRefreshRuntime || {
        begin: function () { return Date.now(); },
        complete: function () {}
      };
    }

    async function completeNormalRefresh(generation, reason, chartEntities) {
      const chartIds = (chartEntities || [])
        .map(chart => chart && chart.id)
        .filter(Boolean);
      if (chartIds.length && window.CodeXRAnalysisTableRuntime?.waitForChartsStable) {
        await window.CodeXRAnalysisTableRuntime.waitForChartsStable(chartIds, {
          timeoutMs: 8000,
          pollMs: 100,
          stablePasses: 2
        });
      }
      getNormalRefreshRuntime().complete(generation);
      document.dispatchEvent(new CustomEvent('codexr-normal-analysis-refreshed', {
        detail: { generation: generation, reason: reason }
      }));
    }

    function getChartEntities() {
      const unique = new Set();
      CHART_COMPONENT_TYPES.forEach(type => {
        document.querySelectorAll('[' + type + ']').forEach(chartEntity => unique.add(chartEntity));
      });
      return Array.from(unique);
    }

    function hasBoatsChart(chartEntities) {
      return chartEntities.some(chartEntity => chartEntity && chartEntity.hasAttribute && (
        chartEntity.hasAttribute('babia-boats')
      ));
    }

    function restoreXrUiState(mappingUiRuntime, mappingUiState, chartDebugRuntime, chartDebugState) {
      // Re-applies the mapping on screen to the rebuilt charts. It reads the
      // mapping NOW, not the copy taken when the update arrived: a remap made
      // in between (or one still being validated) used to be silently
      // reverted to the mapping of a moment ago (CHARTS-12).
      const pendingRemap = mappingUiRuntime
        && typeof mappingUiRuntime.hasPendingMapping === 'function'
        && mappingUiRuntime.hasPendingMapping();
      const currentState = mappingUiRuntime && typeof mappingUiRuntime.getState === 'function'
        ? mappingUiRuntime.getState()
        : mappingUiState;
      if (!pendingRemap && mappingUiRuntime && currentState && typeof mappingUiRuntime.restoreState === 'function') {
        mappingUiRuntime.restoreState(currentState);
      }
      if (chartDebugRuntime && chartDebugState && typeof chartDebugRuntime.restoreState === 'function') {
        chartDebugRuntime.restoreState(chartDebugState);
      }
    }

    function renormalizeChartContainment(reason, mappingUiRuntime) {
      const analysisTableRuntime = window.CodeXRAnalysisTableRuntime;
      if (analysisTableRuntime && typeof analysisTableRuntime.renormalizeAll === 'function') {
        const updated = analysisTableRuntime.renormalizeAll(reason);
        if (updated > 0) {
          liveReloadDebugLog('[CodeXR] Re-normalized chart containment:', updated);
        }
      }

      if (mappingUiRuntime && typeof mappingUiRuntime.refreshAdaptivePlacement === 'function') {
        mappingUiRuntime.refreshAdaptivePlacement();
      }
    }

    // Live-reload connection state, readable by the scene and by tests:
    // 'connecting' | 'open' | 'reconnecting' | 'disabled'.
    function setLiveReloadStatus(status) {
      window.__CODEXR_LIVE_RELOAD_STATUS__ = status;
      try {
        document.dispatchEvent(new CustomEvent('codexr-live-reload-status', { detail: { status: status } }));
      } catch (_error) {
        // CustomEvent is missing only in non-browser hosts.
      }
    }

    function stopLiveReload() {
      if (liveChannel) {
        liveChannel.close();
        liveChannel = null;
      }
      setLiveReloadStatus('disabled');
    }

    function handleLiveMessage(message) {
      switch (message.type) {
        case 'analysis-updated':
        case 'dataRefresh':
          refreshScene(message.type);
          break;
        default:
          liveReloadDebugLog(' Live message ignored:', message.type);
      }
    }

    // Opens the live channel and binds every handler to it. Reconnects,
    // back-off and the half-open watchdog belong to the shared runtime; a
    // reconnect that missed an update refreshes the data once (resync).
    function connectLiveReload() {
      if (!window.CodeXRLiveChannel) {
        console.warn('[CodeXR] live channel runtime missing; live reload disabled');
        setLiveReloadStatus('disabled');
        return null;
      }
      liveChannel = window.CodeXRLiveChannel.connect({
        onMessage: handleLiveMessage,
        onStatus: setLiveReloadStatus,
        onResync: function () {
          liveReloadDebugLog(' Live channel resync after a reconnect');
          refreshScene('dataRefresh');
        }
      });
      return liveChannel;
    }

    // --- Data-source cache busting -------------------------------------
    // A babia-queryjson value is either the parsed object ({ url, ... }) or,
    // before A-Frame initialised the component, the raw declaration string
    // ("url: ./data.json; ..."). Both forms are read the same way, and any
    // "url:" prefix that leaked into the url itself is stripped, which also
    // heals a value already corrupted to "url: url: ./data.json".
    function readQueryJsonUrl(value) {
      let raw = '';
      if (typeof value === 'string') {
        const match = /(?:^|;)\s*url\s*:\s*([^;]*)/.exec(value);
        raw = match ? match[1] : '';
      } else if (value && typeof value.url === 'string') {
        raw = value.url;
      }
      raw = raw.trim();
      while (/^url\s*:/i.test(raw)) {
        raw = raw.replace(/^url\s*:\s*/i, '');
      }
      return raw.trim();
    }

    // Sets one query parameter and keeps every other one (comparison sources
    // carry ?revision=, which the old split('?')[0] dropped).
    function withQueryParam(url, key, value) {
      const hashIndex = url.indexOf('#');
      const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
      const withoutHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
      const queryIndex = withoutHash.indexOf('?');
      const base = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
      const params = new URLSearchParams(queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '');
      params.set(key, String(value));
      return base + '?' + params.toString() + hash;
    }

    function isDerivedDataSource(dataEntity) {
      // The row-budgeted chart slices hold inline data fed by their producer;
      // they have no URL of their own to refresh.
      const id = dataEntity && dataEntity.id ? String(dataEntity.id) : '';
      return id.indexOf('codexrChartDataSlice__') === 0;
    }

    // Cache-busts one data source. Returns false when the entity has no URL
    // to refresh (inline data, chart slices), so it is left untouched.
    function bustDataSource(dataEntity, timestamp) {
      if (!dataEntity || typeof dataEntity.getAttribute !== 'function' || isDerivedDataSource(dataEntity)) {
        return false;
      }
      const queryjson = dataEntity.getAttribute('babia-queryjson');
      if (!queryjson) {
        return false;
      }
      const currentUrl = readQueryJsonUrl(queryjson);
      if (!currentUrl) {
        return false;
      }
      const nextUrl = withQueryParam(currentUrl, 't', timestamp);
      if (typeof queryjson === 'string') {
        const rest = queryjson.split(';')
          .map(part => part.trim())
          .filter(part => part && !/^url\s*:/i.test(part));
        dataEntity.setAttribute('babia-queryjson', ['url: ' + nextUrl].concat(rest).join('; '));
      } else {
        dataEntity.setAttribute('babia-queryjson', Object.assign({}, queryjson, { url: nextUrl }));
      }
      return true;
    }

    // The two messages that refresh the scene. After a re-analysis
    // ('analysis-updated') the charts are told that their data was loaded and get
    // back the mapping and the debug state a rebuild loses; 'dataRefresh' only
    // reads the same sources again.
    const SCENE_REFRESHES = {
      'analysis-updated': {
        dataSelector: '#data, [babia-queryjson]',
        settleMs: 260,
        rebuildsCharts: true,
        noDataWarning: ' No data entities found for refresh'
      },
      dataRefresh: {
        dataSelector: '[babia-queryjson]',
        settleMs: 240,
        rebuildsCharts: false,
        noDataWarning: ' No babia-queryjson data entities found for refresh'
      }
    };

    function refreshScene(reason) {
      const refresh = SCENE_REFRESHES[reason];
      const dataEntities = document.querySelectorAll(refresh.dataSelector);
      const chartEntities = getChartEntities();
      const refreshGeneration = getNormalRefreshRuntime().begin(reason);
      if (dataEntities.length === 0) {
        console.warn(refresh.noDataWarning);
        void completeNormalRefresh(refreshGeneration, reason + '-no-data', refresh.rebuildsCharts ? chartEntities : []);
        return;
      }

      const mappingUiRuntime = window.CodeXRMappingUiRuntime;
      const mappingUiState = mappingUiRuntime?.getState?.() ?? null;
      const chartDebugRuntime = window.CodeXRChartDebug;
      const chartDebugState = chartDebugRuntime?.getState?.() ?? null;
      const timestamp = Date.now();
      liveReloadDebugLog(' Refreshing ' + dataEntities.length + ' data entities');
      dataEntities.forEach(dataEntity => {
        if (bustDataSource(dataEntity, timestamp) && refresh.rebuildsCharts) {
          setTimeout(() => dataEntity.emit('data-loaded', {}), 100);
        }
      });

      // Babia rebuilds from the refreshed sources first; the charts are only
      // normalized again once that has settled.
      const settle = (settledReason) => {
        if (refresh.rebuildsCharts) {
          restoreXrUiState(mappingUiRuntime, mappingUiState, chartDebugRuntime, chartDebugState);
        }
        renormalizeChartContainment(settledReason, mappingUiRuntime);
      };
      setTimeout(() => settle(reason), refresh.settleMs);
      if (hasBoatsChart(chartEntities)) {
        setTimeout(() => {
          settle(reason + '-boats-settled');
          void completeNormalRefresh(refreshGeneration, reason + '-boats-settled', chartEntities);
        }, 900);
      } else {
        setTimeout(() => void completeNormalRefresh(refreshGeneration, reason, chartEntities), 300);
      }
    }

    if (liveReloadDisabled) {
      setLiveReloadStatus('disabled');
    } else {
      connectLiveReload();
    }
