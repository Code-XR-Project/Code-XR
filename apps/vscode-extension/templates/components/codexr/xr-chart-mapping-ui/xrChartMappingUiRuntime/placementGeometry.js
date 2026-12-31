// == xrChartMappingUiRuntime.js | placementGeometry (assembled per manifest.json; see COMPONENTS.md) ==
  function parsePosition(rawPosition) {
    var tokens = String(rawPosition || '0 0 0').trim().split(/\s+/);
    return {
      x: Number(tokens[0]) || 0,
      y: Number(tokens[1]) || 0,
      z: Number(tokens[2]) || 0
    };
  }

  function toPosition(position) {
    return position.x + ' ' + position.y + ' ' + position.z;
  }

  function parseRotation(rawRotation) {
    var tokens = String(rawRotation || '0 0 0').trim().split(/\s+/);
    return {
      x: Number(tokens[0]) || 0,
      y: Number(tokens[1]) || 0,
      z: Number(tokens[2]) || 0
    };
  }

  function getScene() {
    var document = getDoc();
    return document ? document.querySelector('a-scene') : null;
  }

  function getCollaborationClient() {
    var collaborationRuntime = root.CodeXRCollaborationRuntime;
    if (!collaborationRuntime || typeof collaborationRuntime.getClient !== 'function') {
      return null;
    }
    return collaborationRuntime.getClient(root);
  }

  function getCameraWorldPosition() {
    var scene = getScene();
    if (!scene || !root.THREE) {
      return null;
    }
    if (scene.camera && scene.camera.getWorldPosition) {
      var fromSceneCamera = new root.THREE.Vector3();
      scene.camera.getWorldPosition(fromSceneCamera);
      return fromSceneCamera;
    }
    var cameraEntity = getDoc().querySelector('a-camera, [camera]');
    if (!cameraEntity || !cameraEntity.object3D || !cameraEntity.object3D.getWorldPosition) {
      return null;
    }
    var fromEntity = new root.THREE.Vector3();
    cameraEntity.object3D.getWorldPosition(fromEntity);
    return fromEntity;
  }

  /** The table in the scene, whose size the generator's config only repeats. */
  function getTable(config) {
    var drawn = getDoc()?.querySelector?.('[codexr-analysis-table]')?.components?.['codexr-analysis-table']?.data;
    var table = config.adaptiveCorner.table || {};
    return drawn
      ? { anchorX: drawn.anchorX, anchorY: table.anchorY, anchorZ: drawn.anchorZ, width: drawn.width, depth: drawn.depth }
      : table;
  }

  /**
   * How far the panel, turned `yaw` (radians) at its fixed tilt, reaches from
   * its centre towards -x (`side` 1) or +x (`side` -1), in metres. Its title
   * and header plates stand above the background, up to PANEL_HEADER_HEIGHT.
   */
  function getPanelReach(config, side, yaw) {
    var scale = getPanelScale();
    var halfWidth = (Number(refs.panelBorder?.getAttribute('width')) || BASE_PANEL_WIDTH) * 0.5 * scale;
    var bottom = -(Number(refs.panelBorder?.getAttribute('height')) || 0) * 0.5 * scale;
    var top = -bottom + PANEL_HEADER_HEIGHT * scale;
    var lean = Math.sin(parseRotation(config.panelRotation).x * Math.PI / 180);
    var depth = side * Math.sin(yaw) * lean;
    return Math.abs(Math.cos(yaw)) * halfWidth + Math.max(-depth * bottom, -depth * top);
  }

  /** `x` moved out until no part of the panel at `position` is over the table (#1564). */
  function clearOfTable(config, side, position, cameraWorldPosition) {
    var table = getTable(config);
    var x = position.x;
    // The panel faces the person, so moving it turns it a little: twice settles it.
    for (var pass = 0; pass < 2; pass += 1) {
      var yaw = Math.atan2(cameraWorldPosition.x - x, cameraWorldPosition.z - position.z);
      var nearest = table.width * 0.5 + PANEL_TABLE_GAP + getPanelReach(config, side, yaw);
      x = table.anchorX + side * Math.max(side * (position.x - table.anchorX), nearest);
    }
    return { x: x, y: position.y, z: position.z };
  }

  /**
   * `y` raised until the lowest edge of the panel is above the tabletop, so
   * the table never hides part of it: a line between two points above the
   * tabletop, the eye (or a hand) and a button, does not cross it (#1588).
   */
  function clearOfTabletop(config, y) {
    var table = getDoc()?.querySelector?.('[codexr-analysis-table]')?.components?.['codexr-analysis-table']?.data;
    var height = Number(refs.panelBorder?.getAttribute('height')) || 0;
    if (!table || !isFinite(table.anchorY) || !height) { return y; }
    var tilt = parseRotation(config.panelRotation).x * Math.PI / 180;
    return Math.max(y, table.anchorY + height * 0.5 * getPanelScale() * Math.cos(tilt));
  }

  function buildAdaptiveCorners(config) {
    if (!config || !config.adaptiveCorner) {
      return [];
    }

    var table = getTable(config);
    var anchorX = Number(table.anchorX);
    var anchorY = Number(table.anchorY);
    var anchorZ = Number(table.anchorZ);
    var width = Number(table.width);
    var depth = Number(table.depth);

    if (!isFinite(anchorX) || !isFinite(anchorZ) || !isFinite(width) || !isFinite(depth) || width <= 0 || depth <= 0) {
      return [];
    }

    var safeAnchorY = isFinite(anchorY) ? anchorY : parsePosition(config.panelPosition).y;
    var marginX = Number(config.adaptiveCorner.marginX);
    var marginZ = Number(config.adaptiveCorner.marginZ);
    var dock = state.panelDock;
    var halfX = width * 0.5 + (isFinite(marginX) ? marginX : 0.45) + (dock?.out || 0);
    var halfZ = Math.max(0, depth * 0.5 + (isFinite(marginZ) ? marginZ : 0.45) - (dock?.back || 0));
    safeAnchorY += dock?.up || 0;

    return [
      { id: 'front-right', x: anchorX + halfX, y: safeAnchorY, z: anchorZ + halfZ },
      { id: 'front-left', x: anchorX - halfX, y: safeAnchorY, z: anchorZ + halfZ },
      { id: 'back-right', x: anchorX + halfX, y: safeAnchorY, z: anchorZ - halfZ },
      { id: 'back-left', x: anchorX - halfX, y: safeAnchorY, z: anchorZ - halfZ }
    ];
  }

  /**
   * Where an analysis wants the controller, from the table's corners: { out,
   * up, back } in metres (back: towards the middle of the side) and `scale`,
   * times its own size. null: at the corner, as always.
   */
  function setPanelDock(dock) {
    state.panelDock = dock || null;
    applyPanelDockScale();
  }

  function getPanelScale() {
    return (Number(getConfig()?.panelScale) || 0.2) * (state.panelDock?.scale || 1);
  }

  function applyPanelDockScale() {
    var scale = getPanelScale();
    refs.panel?.setAttribute('scale', scale + ' ' + scale + ' ' + scale);
  }

  function pickNearestCorner(config, cameraWorldPosition) {
    var corners = buildAdaptiveCorners(config);
    if (!cameraWorldPosition || corners.length === 0) {
      return null;
    }

    var current = null;
    var best = null;

    corners.forEach(function (corner) {
      var dx = corner.x - cameraWorldPosition.x;
      var dz = corner.z - cameraWorldPosition.z;
      var squaredDistance = dx * dx + dz * dz;
      if (corner.id === state.activeCornerId) {
        current = { corner: corner, squaredDistance: squaredDistance };
      }
      if (!best || squaredDistance < best.squaredDistance) {
        best = { corner: corner, squaredDistance: squaredDistance };
      }
    });

    if (!best) {
      return null;
    }

    if (!current) {
      return best.corner;
    }

    var now = Date.now();
    var threshold = Number(config.adaptiveCorner.switchThreshold);
    var effectiveThreshold = isFinite(threshold) ? threshold : ADAPTIVE_DEFAULTS.cornerSwitchThreshold;
    var thresholdSquared = effectiveThreshold * effectiveThreshold;
    var cooldownMs = Number(config.adaptiveCorner.switchCooldownMs);
    var effectiveCooldownMs = isFinite(cooldownMs) ? cooldownMs : ADAPTIVE_DEFAULTS.cornerSwitchCooldownMs;

    if (now - state.lastCornerSwitchAt < effectiveCooldownMs) {
      return current.corner;
    }

    if (best.corner.id !== current.corner.id && (current.squaredDistance - best.squaredDistance) > thresholdSquared) {
      state.lastCornerSwitchAt = now;
      return best.corner;
    }

    return current.corner;
  }

  function orientPanelToCamera(config, targetPosition, cameraWorldPosition) {
    if (!refs.panel || !targetPosition || !cameraWorldPosition) {
      return;
    }

    var dx = cameraWorldPosition.x - targetPosition.x;
    var dz = cameraWorldPosition.z - targetPosition.z;
    if (Math.abs(dx) < 0.000001 && Math.abs(dz) < 0.000001) {
      return;
    }

    var yawDeg = Math.atan2(dx, dz) * (180 / Math.PI);
    var currentRotation = parseRotation(config.panelRotation || '0 0 0');
    refs.panel.setAttribute('rotation', currentRotation.x + ' ' + yawDeg.toFixed(2) + ' ' + currentRotation.z);
  }

  function applyAdaptivePlacement(config) {
    if (!config || !config.adaptiveCorner || !refs.panel || !refs.panel.parentElement) {
      return;
    }

    var cameraWorldPosition = getCameraWorldPosition();
    if (!cameraWorldPosition) {
      return;
    }

    var corner = pickNearestCorner(config, cameraWorldPosition);
    if (!corner) {
      return;
    }

    state.activeCornerId = corner.id;

    var panelLift = Number(config.adaptiveCorner.panelLift);
    var forwardOffset = Number(config.adaptiveCorner.panelForwardOffset);
    var safeLift = isFinite(panelLift) ? panelLift : ADAPTIVE_DEFAULTS.panelLift;
    var safeForwardOffset = isFinite(forwardOffset) ? forwardOffset : ADAPTIVE_DEFAULTS.panelForwardOffset;

    var towardCameraX = cameraWorldPosition.x - corner.x;
    var towardCameraZ = cameraWorldPosition.z - corner.z;
    var magnitude = Math.sqrt(towardCameraX * towardCameraX + towardCameraZ * towardCameraZ) || 1;

    var targetPosition = {
      x: corner.x + (towardCameraX / magnitude) * safeForwardOffset,
      y: clearOfTabletop(config, corner.y + safeLift),
      z: corner.z + (towardCameraZ / magnitude) * safeForwardOffset
    };

    var side = corner.id.indexOf('left') >= 0 ? -1 : 1;
    targetPosition = clearOfTable(config, side, targetPosition, cameraWorldPosition);

    // The place is a preference: the shared placement registry keeps the
    // controller off screens and tagged panels and inside the room (PANELS-9).
    // The table is not an obstacle there: its box would push the panel to the
    // next free ring, metres away. Oriented first so the registry measures the
    // turned panel.
    orientPanelToCamera(config, targetPosition, cameraWorldPosition);
    var resolve = root.CodeXRCommonRuntime && root.CodeXRCommonRuntime.resolvePanelPlacement;
    var placed = resolve ? resolve(refs.panel, targetPosition, { avoidTable: false }) : null;
    var finalPosition = placed
      ? clearOfTable(config, side, { x: placed.x, y: placed.y, z: placed.z }, cameraWorldPosition)
      : targetPosition;

    refs.panel.setAttribute('position', toPosition(finalPosition));
    orientPanelToCamera(config, finalPosition, cameraWorldPosition);
  }

  function updateAdaptivePlacement() {
    var config = getConfig();
    if (!config || !config.adaptiveCorner || !refs.panel || !refs.panel.isConnected) {
      state.adaptiveLoopActive = false;
      return;
    }

    applyAdaptivePlacement(config);
    requestPanelSceneFrame(updateAdaptivePlacement);
  }

  // The scene's next frame, which also comes inside a headset: a standalone
  // headset stops firing window.requestAnimationFrame while an immersive
  // session presents, which froze the controller's corner placement and
  // delayed chart re-fits until exit-vr. The common runtime loads first in
  // every scene that carries this panel; a timer covers a page without it.
  function requestPanelSceneFrame(callback) {
    var common = root.CodeXRCommonRuntime;
    if (common && typeof common.requestSceneFrame === 'function') {
      return common.requestSceneFrame(getScene(), callback);
    }
    var timer = setTimeout(callback, 16);
    return function () { clearTimeout(timer); };
  }

  function ensureAdaptivePlacementLoop() {
    if (state.adaptiveLoopActive) {
      return;
    }
    state.adaptiveLoopActive = true;
    updateAdaptivePlacement();
  }
