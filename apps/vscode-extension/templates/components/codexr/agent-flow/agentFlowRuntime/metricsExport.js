// == agentFlowRuntime.js | metricsExport (assembled per manifest.json; see COMPONENTS.md) ==
  // "Export metrics" (#1129, docs/agent-flow/process-metrics.md): the
  // controller's button, or the Share menu's on a desktop screen (#1128), asks the server for the open session's process metrics
  // (steps.csv, turns.csv, session.json, the whole report as JSON and a
  // codebook, zipped) and saves the ZIP. The server answers this machine's
  // viewers only (agentFlowBridge.ts). In the Code-XR IDE the scene pane hands
  // the file to the IDE, which asks where to save it; in a browser it is a
  // plain download.
  //   client -> server: agent-flow-metrics-request {}
  //   server -> client: agent-flow-metrics { fileName, base64, bytes, steps, turns }
  //                     (or agent-flow-error { message })

  var METRICS_EXPORT_MESSAGE = 'agent-flow-metrics';
  var METRICS_FILE_NAME = /^[A-Za-z0-9._-]{1,120}\.zip$/;

  /** The panel's one button (on the pager row, right side). */
  function buildMetricsExportButton(panel) {
    refs.metricsExportButton = panelButton('Export metrics', 2.05, PANEL.pagerY, 1.6, requestMetricsExport, BUTTON_IDLE, 1.6);
    panel.appendChild(refs.metricsExportButton.el);
    return refs.metricsExportButton;
  }

  function listenForMetricsExport(connection) {
    if (state.metricsExportListening || !connection?.onMessage) { return; }
    var off = connection.onMessage(METRICS_EXPORT_MESSAGE, handleMetricsExport);
    state.metricsExportListening = true;
    state.disposables.push(function () {
      state.metricsExportListening = false;
      if (typeof off === 'function') { off(); }
    });
  }

  function requestMetricsExport() {
    var connection = client();
    if (!state.dataset) {
      setStatus('Open an agent session first: there are no metrics to export yet.', true);
      return false;
    }
    if (state.localReplay) {
      setStatus('This is a replay file: close it to export the metrics of the open session.', true);
      return false;
    }
    if (!connection?.sendMessage || connection.isOfflineExport?.()) {
      setStatus('Exporting metrics needs the live Code-XR session on this computer.', true);
      return false;
    }
    listenForMetricsExport(connection);
    connection.sendMessage('agent-flow-metrics-request', {});
    setStatus('Preparing the metrics export...', false);
    return true;
  }

  function base64Bytes(base64) {
    var binary = root.atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) { bytes[i] = binary.charCodeAt(i); }
    return bytes;
  }

  /** A browser download of the ZIP (VS Code's scene and any browser on this computer). */
  function downloadMetricsArchive(fileName, base64) {
    var page = doc();
    if (!page?.createElement || typeof root.Blob !== 'function' || !root.URL?.createObjectURL || typeof root.atob !== 'function') { return false; }
    var url = root.URL.createObjectURL(new root.Blob([base64Bytes(base64)], { type: 'application/zip' }));
    var link = page.createElement('a');
    link.href = url;
    link.download = fileName;
    link.style.display = 'none';
    (page.body || page.documentElement).appendChild(link);
    link.click();
    link.remove();
    root.setTimeout?.(function () { root.URL.revokeObjectURL(url); }, 10000);
    return true;
  }

  function handleMetricsExport(message) {
    var payload = unwrapPayload(message);
    var fileName = typeof payload.fileName === 'string' ? payload.fileName : '';
    var base64 = typeof payload.base64 === 'string' ? payload.base64 : '';
    if (!METRICS_FILE_NAME.test(fileName) || !base64) {
      shareMetricsResult(false, 'The metrics export came back empty.');
      return false;
    }
    var bridge = root.CodeXRHostBridge;
    var saved;
    try {
      // The IDE's scene pane: the IDE shows a save dialog (a webview may drop downloads).
      if (typeof bridge?.saveFile === 'function') {
        bridge.saveFile({ name: fileName, data: base64 });
        saved = true;
      } else {
        saved = downloadMetricsArchive(fileName, base64);
      }
    } catch (error) {
      root.console?.warn?.('[CodeXR][AgentFlow] Saving the metrics failed:', error);
      saved = false;
    }
    var counts = Number(payload.steps) >= 0 ? ' (' + Number(payload.steps) + ' steps, ' + Number(payload.turns) + ' turns)' : '';
    // #1128: the Share group's status line says it too (it also sets the controller's status).
    shareMetricsResult(saved, saved ? 'Exported ' + fileName + counts : 'This view cannot save files. Open the scene in a browser to export.');
    return saved;
  }
