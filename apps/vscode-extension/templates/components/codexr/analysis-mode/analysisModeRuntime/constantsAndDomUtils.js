// == analysisModeRuntime.js | constantsAndDomUtils (assembled per manifest.json; see COMPONENTS.md) ==
(function registerCodeXRAnalysisModeRuntime(root) {
  'use strict';

  var VALID_MODES = new Set(['selection', 'single', 'historical-compare', 'project-evolution', 'dependency-graph', 'agent-flow', 'drill-down', 'forecast', 'futures']);
  // #1113/#1119: features paused to focus on Agent Flow (analyses and the
  // other features, such as talking to the buildings). Their runtimes still
  // load, but the menu never lists a paused analysis, no transition enters it
  // and the other runtimes ask isModePaused(id). Browser mirror of
  // PAUSED_FEATURES in src/core/analysis/launch/pausedFeatures.ts
  // (test/analysis/pausedFeatures.test.cjs keeps the two equal).
  var PAUSED_MODES = new Set(['forecast', 'futures', 'briefing', 'fileRisk', 'buildingTalk']);
  function isModePaused(mode) {
    return PAUSED_MODES.has(String(mode || ''));
  }
  var MODE_PANEL_VIEW_BY_ID = {
    selection: 'visualization-mode',
    single: 'mapping',
    'historical-compare': 'mapping',
    'dependency-graph': 'dependency-graph',
    'project-evolution': 'project-evolution',
    'agent-flow': 'agent-flow',
    'drill-down': 'mapping',
    forecast: 'forecast',
    futures: 'futures'
  };
  // The header button that opens this selector is painted with the colour of
  // the analysis you are in — the same hexes that already tint the table
  // (MODE_THEME_BY_ID in the analysis-table runtime) and the selector's own
  // option plates. `selection` is the neutral one: while the selector is open
  // you are, precisely, between analyses.
  var MODE_ACCENT_BY_ID = {
    selection: '#64748b',
    single: '#0e7490',
    'historical-compare': '#be123c',
    'dependency-graph': '#7c3aed',
    'project-evolution': '#f59e0b',
    'agent-flow': '#10b981',
    'drill-down': '#0ea5e9',
    forecast: '#38bdf8',
    futures: '#e879f9'
  };
  var MODE_CONTROLLER_VIEW_BY_ID = {
    selection: 'visualization-menu',
    single: 'single.mapping',
    'historical-compare': 'historical.selection',
    'dependency-graph': 'dependency.settings',
    'project-evolution': 'project-evolution',
    'agent-flow': 'agent-flow',
    // Drilled, the table keeps the analysis controller (metrics + chart).
    'drill-down': 'single.mapping',
    forecast: 'forecast',
    futures: 'futures'
  };
  var PANEL_VIEW_BY_CONTROLLER_VIEW = {
    'visualization-menu': 'visualization-mode',
    'single.mapping': 'mapping',
    'dependency.settings': 'dependency-graph',
    'historical.selection': 'historical-selection',
    'historical.mapping': 'mapping',
    'project-evolution': 'project-evolution',
    'project-evolution.selection': 'project-evolution',
    'project-evolution.playback': 'project-evolution',
    'project-evolution.mapping': 'mapping',
    'agent-flow': 'agent-flow',
    forecast: 'forecast',
    futures: 'futures'
  };
  var RAYCAST_CLASS = 'babiaxraycasterclass';
  // The analysis selector's column (panel units), measured from the panel's
  // top edge. bottomPadding keeps the tooltip under the last option (0.71
  // below its centre when the option is disabled) inside the panel.
  var SELECTOR_LAYOUT = { minHeight: 3.35, headlineFromTop: 0.5, firstOptionFromTop: 1.13, optionStep: 0.62, bottomPadding: 0.85 };
  var SUSPENDED_INTERACTIVE_ATTR = 'data-codexr-suspended-interactive';
  var SUSPENDED_RAYCAST_ATTR = 'data-codexr-suspended-raycast-class';
  var lifecycles = {};
  var state = {
    mode: 'single',
    activeLifecycleMode: 'single',
    requestedMode: 'single',
    transitioning: false,
    pendingTransitionMode: null,
    generation: 0,
    transition: Promise.resolve(),
    modeSnapshots: {},
    lastAuthoritativeViewRevision: 0,
    collaborationRegistered: false,
    pendingNormalRefresh: null,
    lastNormalModeRevision: 0,
    modeOptions: [],
    unregisterPanelView: null,
    selectionPanelView: 'visualization-mode',
    controllerView: 'single.mapping',
    panelRoot: null,
    openingSelectorFromPanel: false,
    // The activation in flight ({ mode, generation, abort }): a newer intent
    // aborts it instead of queueing behind it (LIFECYCLE-1).
    activation: null,
    // The last activation that failed ({ mode, message, at }), shown on the
    // selector until the next successful one (LIFECYCLE-3).
    lastError: null,
    // The room's echo of a mode that just failed here is not re-run.
    suppressEcho: null,
    // A progress line a mode reports while it opens, shown on the selector.
    selectorStatus: null
  };
  // A mode's activate may take this long before it is treated as failed; a
  // lifecycle can declare its own activateTimeoutMs (project evolution does).
  var DEFAULT_ACTIVATE_TIMEOUT_MS = 45000;
  // captureState/restoreState/deactivate are cleanup steps: one that hangs
  // must not hold the switcher.
  var LIFECYCLE_HOOK_TIMEOUT_MS = 8000;
  // How long the room's echo of a mode that failed here is ignored.
  var FAILED_MODE_ECHO_WINDOW_MS = 5000;

  function debugLog() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[CodeXR.Debug]:');
    root.console?.log?.apply?.(root.console, args);
  }

  function removeAttribute(element, name) {
    if (!element || !name) { return; }
    if (typeof element.removeAttribute === 'function') {
      element.removeAttribute(name);
    } else if (element.attributes && Object.prototype.hasOwnProperty.call(element.attributes, name)) {
      delete element.attributes[name];
    }
  }

  function getClassTokens(element) {
    var value = String(element.getAttribute?.('class') || element.className || '').trim();
    return value ? value.split(/\s+/).filter(Boolean) : [];
  }

  function setClassTokens(element, tokens) {
    if (!element.setAttribute) { return; }
    var value = Array.from(new Set(tokens || [])).filter(Boolean).join(' ');
    element.setAttribute('class', value);
  }

  function setRaycastClass(element, enabled) {
    if (!element) { return; }
    var tokens = getClassTokens(element);
    var hasToken = tokens.includes(RAYCAST_CLASS);
    if (enabled && !hasToken) {
      tokens.push(RAYCAST_CLASS);
      setClassTokens(element, tokens);
      element.classList?.add?.(RAYCAST_CLASS);
    } else if (!enabled && hasToken) {
      setClassTokens(element, tokens.filter(function (token) { return token !== RAYCAST_CLASS; }));
      element.classList?.remove?.(RAYCAST_CLASS);
    } else if (!enabled) {
      element.classList?.remove?.(RAYCAST_CLASS);
    }
  }

  function walkElementTree(element, callback) {
    if (!element || typeof callback !== 'function') { return; }
    callback(element);
    Array.from(element.children || []).forEach(function (child) {
      walkElementTree(child, callback);
    });
  }

  function clearElementRuntimeOverlays(element) {
    var components = element.components || {};
    Object.keys(components).forEach(function (key) {
      var component = components[key];
      if (typeof component.clearTooltips === 'function') {
        component.clearTooltips({ reason: 'analysis-mode-hidden' });
      } else if (typeof component.hideTooltip === 'function') {
        component.hideTooltip({ reason: 'analysis-mode-hidden' });
      }
    });
  }

  function setElementTreeInteractive(element, enabled) {
    walkElementTree(element, function (node) {
      if (!enabled) {
        clearElementRuntimeOverlays(node);
      }
      var interactive = node.getAttribute?.('data-codexr-interactive');
      var raycastTokens = getClassTokens(node);
      var hasRaycastClass = raycastTokens.includes(RAYCAST_CLASS)
        || !!node.classList?.contains?.(RAYCAST_CLASS);
      if (!enabled) {
        if (interactive != null && node.getAttribute?.(SUSPENDED_INTERACTIVE_ATTR) == null) {
          node.setAttribute?.(SUSPENDED_INTERACTIVE_ATTR, String(interactive));
          node.setAttribute?.('data-codexr-interactive', 'false');
        }
        if (hasRaycastClass && node.getAttribute?.(SUSPENDED_RAYCAST_ATTR) == null) {
          node.setAttribute?.(SUSPENDED_RAYCAST_ATTR, 'true');
          setRaycastClass(node, false);
        }
        return;
      }
      var storedInteractive = node.getAttribute?.(SUSPENDED_INTERACTIVE_ATTR);
      if (storedInteractive != null) {
        node.setAttribute?.('data-codexr-interactive', storedInteractive);
        removeAttribute(node, SUSPENDED_INTERACTIVE_ATTR);
      }
      if (node.getAttribute?.(SUSPENDED_RAYCAST_ATTR) === 'true') {
        setRaycastClass(node, true);
        removeAttribute(node, SUSPENDED_RAYCAST_ATTR);
      }
    });
  }

  // The descendants the surface itself switched off. Hiding a root hides its
  // whole tree, and showing it again only brings back what the hide switched
  // off: a part the runtime hid on purpose (a hint, a hidden card, an unlit
  // marker) stays hidden, and showing a root that is already shown (a runtime
  // calling mountRoot on every render) changes nothing.
  var surfaceHiddenObjects = typeof WeakSet === 'function' ? new WeakSet() : null;

  function setElementTreeVisible(element, visible) {
    if (!element) { return; }
    if (!visible) {
      setElementTreeInteractive(element, false);
    }
    element.setAttribute?.('visible', !!visible);
    var rootObject = element.object3D;
    if (rootObject) {
      rootObject.visible = !!visible;
      rootObject.traverse?.(function (object) {
        if (object === rootObject) { return; }
        if (!visible) {
          if (object.visible !== false) { surfaceHiddenObjects?.add(object); }
          object.visible = false;
          return;
        }
        if (!surfaceHiddenObjects || surfaceHiddenObjects.has(object)) {
          object.visible = true;
          surfaceHiddenObjects?.delete(object);
        }
      });
    }
    if (visible) {
      setElementTreeInteractive(element, true);
    }
  }

  function setElementSelfVisible(element, visible) {
    if (!element) { return; }
    element.setAttribute?.('visible', !!visible);
    if (element.object3D) {
      element.object3D.visible = !!visible;
    }
  }

  function removeElement(element) {
    if (!element) { return; }
    element.components?.['codexr-dependency-graph']?.disposeView?.();
    if (element.parentNode) {
      element.parentNode.removeChild(element);
      return;
    }
    element.remove?.();
  }
