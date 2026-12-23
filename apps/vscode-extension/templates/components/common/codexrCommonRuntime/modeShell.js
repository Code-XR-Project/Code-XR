// == codexrCommonRuntime.js | modeShell (assembled per manifest.json; see COMPONENTS.md) ==
  // What the analysis modes do around their own scene: waiting for the
  // controller panel, and (createAnalysisModeShell) everything a mode with a
  // dataset of its own repeats.

  /**
   * True when a view can be registered in the controller panel now. When the
   * panel is still being built, `retry` runs once as soon as it exists
   * (event-driven; asked for once per `refs`).
   */
  function controllerPanelReady(refs, retry) {
    const mapping = root.CodeXRMappingUiRuntime;
    if (!mapping.isPanelReady || mapping.isPanelReady()) { return true; }
    if (!refs.panelMountQueued) {
      refs.panelMountQueued = true;
      mapping.whenPanelReady?.(function () {
        refs.panelMountQueued = false;
        retry();
      });
    }
    return false;
  }
