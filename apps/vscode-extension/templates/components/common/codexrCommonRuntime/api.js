// == codexrCommonRuntime.js | api (assembled per manifest.json; see COMPONENTS.md) ==
  const api = {
    createLabelPlacer: createLabelPlacer,
    solveLabelPlacements: solveLabelPlacements,
    createLabelSolve: createLabelSolve,
    // Object legends (#1140): the hover/click card of a building, district or station.
    OBJECT_LEGEND: OBJECT_LEGEND,
    objectLegendHome: objectLegendHome,
    labelRayHit: labelRayHit,
    drawOverScene: drawOverScene,
    buttonOnRay: buttonOnRay,
    labelViewFromProjection: labelViewFromProjection,
    resolvePanelPlacement: resolvePanelPlacement,
    createTooltip: createTooltip,
    updateTooltip: updateTooltip,
    updateTooltipConnector: updateTooltipConnector,
    hideTooltip: hideTooltip,
    legendSlotPosition: legendSlotPosition,
    faceCamera: faceCamera,
    faceCameraYaw: faceCameraYaw,
    attachPickHitbox: attachPickHitbox,
    truncateText: truncateText,
    createEntity: createEntity,
    sceneText: sceneText,
    setNodeVisible: setNodeVisible,
    pressable: pressable,
    // A panel drawn in one canvas: the conversation with the AI (#1202) and the people (#1228).
    canvasPanel: canvasPanel,
    createCanvasPanel: createCanvasPanel,
    openTextBox: openTextBox,
    closeTextBox: closeTextBox,
    isHostComputerPage: isHostComputerPage,
    hostRoute: hostRoute,
    askHost: askHost,
    canOpenInEditor: canOpenInEditor,
    openInEditor: openInEditor,
    reportSceneSelection: reportSceneSelection,
    readQueryJsonUrl: readQueryJsonUrl,
    collectConfiguredIds: collectConfiguredIds,
    uniqueElements: uniqueElements,
    getNormalChartRoots: getNormalChartRoots,
    createText: createText,
    panelButton: panelButton,
    buildInfoCard: buildInfoCard,
    fillInfoCard: fillInfoCard,
    buildTableHint: buildTableHint,
    firstUnderPointer: firstUnderPointer,
    crossedRibbons: crossedRibbons,
    trackResource: trackResource,
    disposeTracked: disposeTracked,
    isEditableTarget: isEditableTarget,
    prefersReducedMotion: prefersReducedMotion,
    onReducedMotionChange: onReducedMotionChange,
    embeddedScenePreferences: embeddedScenePreferences,
    onScenePreferencesChange: onScenePreferencesChange,
    setHostReducedMotion: setHostReducedMotion,
    watchViewerTakeover: watchViewerTakeover,
    rerootBoatsTree: rerootBoatsTree,
    CITY_CHART_COMPONENTS: CITY_CHART_COMPONENTS,
    isCityChartComponent: isCityChartComponent,
    cityChartNameOf: cityChartNameOf,
    cityChartOf: cityChartOf,
    // Camera flight (#635): the shared desktop mover and the one-shot "fly to".
    cameraFlightEase: cameraFlightEase,
    cameraFlightMs: cameraFlightMs,
    frameBoundsPose: frameBoundsPose,
    boundsFromBox: boundsFromBox,
    worldBoundsOf: worldBoundsOf,
    isImmersiveScene: isImmersiveScene,
    // Frames that also run in a headset (window rAF stops while presenting).
    presentingXrSession: presentingXrSession,
    requestSceneFrame: requestSceneFrame,
    nextSceneFrame: nextSceneFrame,
    cameraRig: cameraRig,
    createCameraMover: createCameraMover,
    flyCameraTo: flyCameraTo,
    flyCameraToObjects: flyCameraToObjects,
    readCameraPose: readCameraPose,
    createPanelDucker: createPanelDucker,
    flyCameraToPose: flyCameraToPose,
    readRigPose: readRigPose,
    restoreRigPose: restoreRigPose,
    /** Ends a flight: 'cancelled' (voice "reset view"), or 'followed' when another local view (#352) took the camera. */
    cancelCameraFlight: function (reason) { return endCameraFlight(reason === 'followed' ? 'followed' : 'cancelled'); },
    getCameraFlightState: getCameraFlightState,
    // Health timeline (#654).
    healthStripModel: healthStripModel,
    healthWindowAt: healthWindowAt,
    createHealthStrip: createHealthStrip,
    // The analysis modes' shell.
    controllerPanelReady: controllerPanelReady,
    loadModeDataset: loadModeDataset,
    createAnalysisModeShell: createAnalysisModeShell
  };

  root.CodeXRCommonRuntime = root.CodeXRCommonRuntime || api;
  // #934: in a scene page, the host's reduced motion is read (and mirrored on <html>) and followed from the start.
  if (root.CodeXRCommonRuntime === api && doc()?.documentElement && doc()?.getElementById) {
    motionState.last = prefersReducedMotion();
    registerScenePreferencesMessage(0);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
