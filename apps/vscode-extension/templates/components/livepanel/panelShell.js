/**
 * Shared LivePanel page shell utilities.
 *
 * One implementation for every LivePanel template (file and directory):
 *  - theme persistence and toggling (both panels share one stored preference,
 *    'codexrLivePanelTheme'; charts restyle via CSS variables, no re-render);
 *  - the live-channel connection status indicator (styles in panelShell.css);
 *  - transient notification toasts;
 *  - the DataTable registry (create once, update rows in place so live updates
 *    keep the user's search/sort state);
 *  - small shared formatters.
 *
 * Bundled by LivePanelParser ahead of each template's own script.
 */

// Theme management
function getStoredTheme() {
  try {
    return localStorage.getItem('codexrLivePanelTheme') || 'light';
  } catch (error) {
    console.warn('Failed to get stored theme:', error);
    return 'light';
  }
}

function setStoredTheme(theme) {
  try {
    localStorage.setItem('codexrLivePanelTheme', theme);
  } catch (error) {
    console.warn('Failed to store theme:', error);
  }
}

const THEME_ICON_SUN = '<svg viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>';
const THEME_ICON_MOON = '<svg viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';

// Inline SVG icons for the theme toggle. Using icons (not the words "Dark" /
// "Light") keeps the control compact and language-neutral; `stroke: currentColor`
// in the stylesheet colors them for whichever theme is active.
function applyTheme(theme) {
  document.body.setAttribute('data-theme', theme);
  const themeToggle = document.getElementById('theme-toggle');
  if (themeToggle) {
    // In dark mode, offer the sun (switch to light); in light mode, the moon.
    themeToggle.innerHTML = theme === 'dark' ? THEME_ICON_SUN : THEME_ICON_MOON;
    themeToggle.setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`);
  }
  // Charts read their colors from CSS variables (charts.css), so switching the
  // body[data-theme] attribute restyles every chart with no re-render.
}

function toggleTheme() {
  const currentTheme = document.body.getAttribute('data-theme') || 'light';
  const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
  applyTheme(newTheme);
  setStoredTheme(newTheme);
}

function showLiveStatus(status) {
  let statusElement = document.getElementById('live-status');
  if (!statusElement) {
    statusElement = document.createElement('div');
    statusElement.id = 'live-status';
    statusElement.className = 'live-status';
    document.body.appendChild(statusElement);
  }

  switch (status) {
    case 'connected':
      statusElement.textContent = 'Live Updates';
      statusElement.style.backgroundColor = '#10b981';
      statusElement.style.color = 'white';
      break;
    case 'error':
      statusElement.textContent = 'Disconnected';
      statusElement.style.backgroundColor = '#ef4444';
      statusElement.style.color = 'white';
      break;
  }
}

let liveStatusFlashTimer = null;

/**
 * Momentarily surface that fresh data arrived, then fall back to the steady
 * "Live Updates" indicator.
 */
function flashLiveStatus(message) {
  const statusElement = document.getElementById('live-status');
  if (!statusElement) {
    return;
  }
  statusElement.textContent = message;
  statusElement.style.backgroundColor = '#3b82f6';
  statusElement.style.color = 'white';
  if (liveStatusFlashTimer) {
    clearTimeout(liveStatusFlashTimer);
  }
  liveStatusFlashTimer = setTimeout(() => {
    liveStatusFlashTimer = null;
    showLiveStatus('connected');
  }, 2500);
}

/**
 * Connect a panel to its server's live channel (`/codexr-live`, shared runtime
 * `CodeXRLiveChannel` in templates/components/live/liveChannel.js, bundled
 * first) and dispatch every message type. Both LivePanel templates use this;
 * what differs per panel is passed in. The runtime reconnects with back-off
 * on its own; when a reconnect shows that messages were missed while the
 * panel was offline (or the server restarted), the panel reloads its data and
 * dependency summary and re-reads the comparison status (resync, which
 * generalises the HIST-13 fix).
 *
 * @param {Object} options
 * @param {string} options.label                Log prefix, e.g. 'FILE_ANALYSIS'.
 * @param {() => void} options.onAnalysisUpdated   The panel's data was re-analyzed.
 * @param {() => void} options.onDependencyUpdated The dependency dataset was rewritten.
 * @param {{handleLiveMessage: (message: Object) => void, syncStatus: () => void}} options.historicalPanel
 * @param {(...args: unknown[]) => void} [options.trace]  Verbose diagnostics (default: none).
 * @returns {{close: () => void}|null} also kept on `window.analysisLiveChannel`.
 */
function createLivePanelLiveChannel(options) {
  const label = options.label;
  const trace = typeof options.trace === 'function' ? options.trace : function () {};

  function handleMessage(data) {
    const messageType = data.type;
    trace(`${label}: Handling live message:`, messageType, data);

    switch (messageType) {
      case 'connected':
        showLiveStatus('connected');
        break;

      case 'analysis-updated':
        flashLiveStatus('New data received');
        options.onAnalysisUpdated();
        break;

      case 'dependency-updated':
        // The server recomputed the dependency dataset as part of re-analysis.
        flashLiveStatus('New data received');
        options.onDependencyUpdated();
        break;

      case 'historical-progress':
        // Comparison progress from the server (analyzing left/right versions).
        options.historicalPanel.handleLiveMessage(data);
        break;

      case 'historical-updated':
        // A comparison finished (or its working-copy side was re-analyzed).
        flashLiveStatus('New data received');
        options.historicalPanel.handleLiveMessage(data);
        break;

      default:
        console.log(`${label}: Unknown live message type:`, messageType);
    }
  }

  function handleStatus(status) {
    trace(`${label}: Live channel status:`, status);
    if (status === 'open') {
      showLiveStatus('connected');
    } else if (status === 'reconnecting' || status === 'disabled') {
      showLiveStatus('error');
    }
  }

  function handleResync() {
    trace(`${label}: Live channel resync: re-reading data, dependencies and comparison status`);
    flashLiveStatus('New data received');
    options.onAnalysisUpdated();
    options.onDependencyUpdated();
    options.historicalPanel.syncStatus();
  }

  // An exported copy has no server: its numbers are final, not "Disconnected".
  if (window.codexrOfflineExport) {
    return null;
  }

  trace(`${label}: Initializing the live channel...`);
  try {
    if (!window.CodeXRLiveChannel) {
      throw new Error('live channel runtime missing');
    }
    const channel = window.CodeXRLiveChannel.connect({
      onMessage: handleMessage,
      onStatus: handleStatus,
      onResync: handleResync,
    });
    window.analysisLiveChannel = channel;
    return channel;
  } catch (error) {
    console.error(`${label}: Failed to initialize the live channel:`, error);
    showLiveStatus('error');
    return null;
  }
}

/**
 * Show update notification
 */
function showUpdateNotification() {
  showNotification('Analysis updated! Refreshing data...', '#3b82f6', 3000);
}

/**
 * Show reload completion notification
 */
function showReloadNotification() {
  showNotification('Data refreshed successfully!', '#10b981', 2000);
}

/**
 * Show a temporary notification
 */
function showNotification(message, backgroundColor = '#3b82f6', duration = 3000) {
  const notification = document.createElement('div');
  notification.style.cssText = `
    position: fixed;
    top: 50px;
    right: 10px;
    background: ${backgroundColor};
    color: white;
    padding: 10px 15px;
    border-radius: 4px;
    font-size: 14px;
    z-index: 1001;
    font-family: inherit;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2);
    animation: slideIn 0.3s ease;
  `;
  notification.textContent = message;
  
  document.body.appendChild(notification);
  
  // Remove notification after specified duration
  setTimeout(() => {
    notification.remove();
  }, duration);
}

// ── Table registry ───────────────────────────────────────────────────────────
// Every list in this view is a shared DataTable. Instances are cached by mount
// id so live updates (data reloads, dependency refresh) re-render existing tables
// instead of rebuilding them and losing the user's current search/sort.
const dataTables = {};

function upsertDataTable(mountId, options, rows) {
  if (dataTables[mountId]) {
    dataTables[mountId].setRows(rows);
  } else {
    dataTables[mountId] = new DataTable(mountId, Object.assign({}, options, { rows: rows }));
  }
  return dataTables[mountId];
}

/**
 * Metric value as the panels display it. Metrics arrive from the backend
 * already rounded, but anything derived from them (a delta, an average) is a
 * raw float: `5.44 - 8.86` is `-3.419999999999999`, and printing that verbatim
 * is how the comparison table ended up showing sixteen decimals. Integers keep
 * their exact form; everything else is shown at the same precision the metrics
 * themselves use.
 */
function formatMetricValue(value, decimals = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return '0';
  }
  if (Number.isInteger(number)) {
    return String(number);
  }
  // Number() drops the trailing zeros toFixed() adds: 5.40 → "5.4".
  return String(Number(number.toFixed(decimals)));
}

function formatFileSize(bytes) {
  if (!bytes) {
    return '0 KB';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** The cyclomatic complexity ladder of both panels, with the classes each place paints a band with. */
const COMPLEXITY_BANDS = [
  { key: 'low', max: 5, rowClass: 'low-complexity', cellClass: 'simple', colorClass: 'codexr-status-good' },
  { key: 'medium', max: 10, rowClass: 'medium-complexity', cellClass: 'moderate', colorClass: 'codexr-status-warning' },
  { key: 'high', max: 20, rowClass: 'high-complexity', cellClass: 'complex', colorClass: 'codexr-status-serious' },
  { key: 'critical', max: Infinity, rowClass: 'critical-complexity', cellClass: 'critical', colorClass: 'codexr-status-critical' },
];

function complexityBand(ccn) {
  return COMPLEXITY_BANDS.find((band) => ccn <= band.max) || COMPLEXITY_BANDS[COMPLEXITY_BANDS.length - 1];
}

function formatRatio(value) {
  return `${((value || 0) * 100).toFixed(1)}%`;
}
