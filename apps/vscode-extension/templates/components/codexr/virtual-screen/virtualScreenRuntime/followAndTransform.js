// == virtualScreenRuntime.js | followAndTransform (assembled per manifest.json; see COMPONENTS.md) ==
    function setAnchoredTransform() {
      if (!refs.root) {
        return;
      }
      placeRoot(refs.config.anchoredPosition, refs.config.anchoredRotation);
    }

    /**
     * Puts the screen somewhere, at once. A-Frame keeps an attribute for when the
     * entity has loaded, and until then answers 0 0 0 to whoever asks where it is:
     * the room kept those zeros for everybody (#1572).
     */
    function placeRoot(position, rotation) {
      const root = refs.root;
      if (position) {
        root?.setAttribute('position', formatVector(position));
      }
      if (rotation) {
        root?.setAttribute('rotation', formatVector(rotation));
      }
      if (!root?.object3D || root.hasLoaded) {
        return;
      }
      if (position) {
        root.object3D.position.set(position.x, position.y, position.z);
      }
      if (rotation) {
        // The order of the angles and the units are those of A-Frame's rotation component.
        const radians = Math.PI / 180;
        root.object3D.rotation.set(rotation.x * radians, rotation.y * radians, rotation.z * radians, 'YXZ');
      }
    }

    // ── Collision stops ──────────────────────────────────────────────────────
    // The screen behaves like a physical panel: look-at rotation and free
    // movement track the user without limits until any edge would touch the
    // room shell (walls, floor, ceiling) or another screen. There the motion
    // stops — a bumper, not a bounce — and resumes the moment the target pose
    // comes back inside. Bounds derive from the codexr-room entity; the
    // collisionBounds config overrides them (mocks, custom scenes).

    function getCollisionBounds() {
      if (refs.config.collisionEnabled === false) {
        return null;
      }
      // In AR the room is functionally gone (hidden, and its pieces drop
      // their raycast class): screens must move freely instead of bumping
      // into invisible walls. Checked live and BEFORE the cache so the
      // cached room bounds stay intact for when the session ends — desktop
      // and VR keep colliding exactly as before. An explicit collisionBounds
      // override still applies (it describes the caller's own space, not the
      // virtual room). Screen-vs-screen obstacles are untouched.
      if (getScene()?.is?.('ar-mode') && !refs.config.collisionBounds) {
        return null;
      }
      if (refs.collisionBoundsCache) {
        return refs.collisionBoundsCache;
      }
      const margin = refs.config.collisionMargin;
      const override = refs.config.collisionBounds;
      if (override?.min && override?.max) {
        refs.collisionBoundsCache = {
          minX: Number(override.min.x) + margin, maxX: Number(override.max.x) - margin,
          minY: Number(override.min.y) + margin, maxY: Number(override.max.y) - margin,
          minZ: Number(override.min.z) + margin, maxZ: Number(override.max.z) - margin,
        };
        return refs.collisionBoundsCache;
      }
      const roomEl = getDocument()?.querySelector('[codexr-room]');
      const room = roomEl?.components?.['codexr-room']?.data;
      if (!roomEl?.object3D || !room) {
        return null;
      }
      const center = roomEl.object3D.position;
      const wall = Math.max(0.05, Number(room.wallThickness) || 0.25);
      refs.collisionBoundsCache = {
        minX: center.x - (room.width / 2) + wall + margin,
        maxX: center.x + (room.width / 2) - wall - margin,
        minY: center.y + (Number(room.floorThickness) || 0.22) + margin,
        maxY: center.y + room.height - (Number(room.ceilingThickness) || 0.18) - margin,
        minZ: center.z - (room.depth / 2) + wall + margin,
        maxZ: center.z + (room.depth / 2) - wall - margin,
      };
      return refs.collisionBoundsCache;
    }

    // Other screens as thin oriented boxes; refreshed on a short interval —
    // they move rarely compared to the per-frame look-at loop.
    function getScreenObstacles() {
      if (refs.config.collisionEnabled === false) {
        return [];
      }
      const now = Date.now();
      if (refs.obstacleCache && (now - refs.obstacleCacheTime) < 250) {
        return refs.obstacleCache;
      }
      const obstacles = [];
      getDocument()?.querySelectorAll('[id^="codexrVirtualScreenRoot"]').forEach((el) => {
        if (el === refs.root || !el.object3D) {
          return;
        }
        const frame = el.querySelector('[id^="codexrVirtualScreenFrame"]');
        const width = Number(frame?.getAttribute('width')) || 0;
        const height = Number(frame?.getAttribute('height')) || 0;
        if (!width || !height) {
          return;
        }
        el.object3D.updateMatrixWorld(true);
        const center = new global.THREE.Vector3();
        const orientation = new global.THREE.Quaternion();
        el.object3D.getWorldPosition(center);
        el.object3D.getWorldQuaternion(orientation);
        const sides = el.__codexrSideExtents || { left: 0, right: 0 };
        const obstacle = orientedBox(centerWithSides(center, orientation, sides), orientation, (width + sides.left + sides.right) / 2, height / 2, 0.15);
        // Screens hide each other when stacked in view (PANELS-3).
        obstacle.occluder = true;
        obstacles.push(obstacle);
      });
      collectPanelObstacles(obstacles);
      refs.obstacleCache = obstacles;
      refs.obstacleCacheTime = now;
      return obstacles;
    }

    /** The centre of a screen and what its side panels reach past its edges. */
    function centerWithSides(center, quaternion, { left, right }) {
      return left || right ? center.add(new global.THREE.Vector3((right - left) / 2, 0, 0).applyQuaternion(quaternion)) : center;
    }

    // Sample grid of the screen plane (corners, edge midpoints, center) at a
    // candidate world transform and size.
    function collectScreenSamplePoints(worldPosition, worldQuaternion, width) {
      const effectiveWidth = Number(width) > 0 ? Number(width) : state.screenWidth;
      const w = effectiveWidth / 2;
      const h = (effectiveWidth / refs.config.aspectRatio) / 2;
      // The panels beside the screen (#1202, #1228) are part of it.
      const sides = sidePanelExtents(effectiveWidth);
      const points = [
        [-w, -h], [w, -h], [-w, h], [w, h],
        [0, -h], [0, h], [-w, 0], [w, 0], [0, 0],
        ...(sides.right ? [[w + sides.right, -h], [w + sides.right, 0], [w + sides.right, h]] : []),
        ...(sides.left ? [[-w - sides.left, -h], [-w - sides.left, 0], [-w - sides.left, h]] : []),
      ].map(([x, y]) => new global.THREE.Vector3(x, y, 0)
        .applyQuaternion(worldQuaternion)
        .add(worldPosition));
      // The points test the room shell (a box contains the panel when it
      // contains its corners); the box tests the obstacles.
      points.box = orientedBox(centerWithSides(worldPosition.clone(), worldQuaternion, sides), worldQuaternion, w + ((sides.left + sides.right) / 2), h, 0.02);
      return points;
    }

    function violatesCollision(samplePoints) {
      const bounds = getCollisionBounds();
      if (bounds) {
        for (const point of samplePoints) {
          if (point.x < bounds.minX || point.x > bounds.maxX
            || point.y < bounds.minY || point.y > bounds.maxY
            || point.z < bounds.minZ || point.z > bounds.maxZ) {
            return true;
          }
        }
      }
      if (!samplePoints.box) {
        return false;
      }
      for (const obstacle of getScreenObstacles()) {
        if (orientedBoxesOverlap(samplePoints.box, obstacle)) {
          return true;
        }
      }
      return false;
    }

    // Rotation bumper: apply as much of the target orientation as fits. Tries
    // the full look-at first, then shrinking slerp fractions toward it; when
    // nothing fits the screen simply holds its pose until the user moves back.
    function constrainOrientation(worldPosition, targetQuaternion) {
      if (!global.THREE || !targetQuaternion?.clone) {
        return targetQuaternion;
      }
      if (!violatesCollision(collectScreenSamplePoints(worldPosition, targetQuaternion))) {
        return targetQuaternion;
      }
      if (isCurrentPoseBlocked()) {
        return targetQuaternion;
      }
      const currentQuaternion = getWorldQuaternion(refs.root);
      if (!currentQuaternion?.clone) {
        return targetQuaternion;
      }
      for (const fraction of [0.5, 0.25, 0.1]) {
        const partial = currentQuaternion.clone().slerp(targetQuaternion, fraction);
        if (!violatesCollision(collectScreenSamplePoints(worldPosition, partial))) {
          return partial;
        }
      }
      return currentQuaternion;
    }

    // Movement bumper with wall sliding: the component of the motion into the
    // obstacle stops, the parallel components keep following the pointer.
    function constrainPosition(targetWorldPosition) {
      if (!global.THREE || !targetWorldPosition?.clone) {
        return targetWorldPosition;
      }
      const orientation = getWorldQuaternion(refs.root);
      if (!orientation?.clone) {
        return targetWorldPosition;
      }
      if (!violatesCollision(collectScreenSamplePoints(targetWorldPosition, orientation))) {
        return targetWorldPosition;
      }
      if (isCurrentPoseBlocked()) {
        return targetWorldPosition;
      }
      const current = getWorldPosition(refs.root);
      if (!current?.clone) {
        return targetWorldPosition;
      }
      const slid = current.clone();
      for (const axis of ['x', 'y', 'z']) {
        const attempt = slid.clone();
        attempt[axis] = targetWorldPosition[axis];
        if (!violatesCollision(collectScreenSamplePoints(attempt, orientation))) {
          slid.copy(attempt);
        }
      }
      return slid;
    }

    // The follow, face-camera and drag loops run on the scene's frames. A
    // headset stops firing window.requestAnimationFrame while an immersive
    // session presents (only the XR session's loop runs), which froze all
    // three in VR. Same rule as CodeXRCommonRuntime.requestSceneFrame, kept
    // locally because the DOM scene does not load common/ (COMPONENTS.md):
    // session frame, window frame and a 50 ms timer race, first one wins.
    // The fallback timer goes through the scene window's clock, like every
    // other timer of this runtime: a bare setTimeout bound to the host
    // global kept the face-camera loop alive after its screen was gone.
    function setFallback(callback, delay) {
      return (win.setTimeout || global.setTimeout).call(win, callback, delay);
    }
    function clearFallback(handle) {
      (win.clearTimeout || global.clearTimeout).call(win, handle);
    }

    function scheduleAnimationFrame(callback) {
      let done = false;
      let timer = null;
      const run = function (time) {
        if (done) { return; }
        done = true;
        if (timer !== null) { clearFallback(timer); }
        callback(time);
      };
      const session = getScene()?.xrSession;
      if (session && typeof session.requestAnimationFrame === 'function') {
        try { session.requestAnimationFrame(run); } catch (error) { /* session ended */ }
      }
      const windowFrame = win.requestAnimationFrame || global.requestAnimationFrame;
      if (typeof windowFrame === 'function') {
        windowFrame.call(win, run);
      }
      timer = setFallback(run, 50);
      return function () { done = true; if (timer !== null) { clearFallback(timer); } };
    }

    function enableFollow() {
      if (state.follow) {
        return;
      }
      const followTransform = captureFollowTransformFromCamera();
      if (!followTransform) {
        return;
      }
      state.followTransform = followTransform;
      state.followPeerId = getOwnPeerId();
      state.follow = true;
      updateLegendSide();
      layout();
      ensureFollowLoop();
      showChrome();
      updateStatus(state.currentSourceLabel || 'Virtual screen follows the user.');
    }

    function disableFollow() {
      if (!state.follow) {
        return;
      }
      state.follow = false;
      state.followPeerId = '';
      state.followTransform = null;
      updateLegendSide();
      layout();
      if (state.lookAtCameraEnabled) {
        ensureFaceCameraLoop();
      }
      showChrome();
      updateStatus(state.currentSourceLabel || 'Virtual screen anchored in the scene.');
    }

    function toggleFollow() {
      if (state.follow) {
        disableFollow();
      } else {
        enableFollow();
      }
      publishSharedScreenState();
    }

    function recenter() {
      if (!refs.root) {
        return;
      }
      if (state.followTransform) {
        state.followTransform = captureFollowTransformFromCamera();
        applyFollowTransform();
      } else {
        const scene = getScene();
        if (scene) {
          scene.appendChild(refs.root);
        }
        setAnchoredTransform();
        if (state.lookAtCameraEnabled) {
          applyFaceCameraOrientation();
        }
      }
      showChrome();
      updateStatus(state.currentSourceLabel || 'Virtual screen recentered.');
      publishSharedScreenState();
      publishSharedTransform(true);
    }

    function buildFrontOfUserFollowTransform() {
      if (!global.THREE) {
        console.log('[CodeXR][VirtualScreen] buildFrontOfUserFollowTransform failed: THREE unavailable', {
          screenId: getScreenId(),
        });
        return null;
      }
      const followOffset = refs.config.followOffset || DEFAULT_CONFIG.followOffset;
      const position = new global.THREE.Vector3(
        Number(followOffset.x) || 0,
        Number(followOffset.y) || 0,
        Number(followOffset.z) || 0,
      );
      console.log('[CodeXR][VirtualScreen] buildFrontOfUserFollowTransform', {
        screenId: getScreenId(),
        followOffset: {
          x: position.x,
          y: position.y,
          z: position.z,
        },
        followAnchorSelector: refs.config.followAnchorSelector,
      });
      return {
        position,
        distance: position.length(),
      };
    }

    function placeInFrontOfUser(options) {
      if (!refs.root) {
        console.log('[CodeXR][VirtualScreen] placeInFrontOfUser failed: root missing', {
          screenId: getScreenId(),
        });
        return false;
      }
      const followTransform = buildFrontOfUserFollowTransform();
      if (!followTransform) {
        console.log('[CodeXR][VirtualScreen] placeInFrontOfUser failed: follow transform missing', {
          screenId: getScreenId(),
        });
        return false;
      }
      state.follow = false;
      state.followPeerId = '';
      state.followTransform = followTransform;
      if (!applyFollowTransform({ resolveFreeSpot: true })) {
        console.log('[CodeXR][VirtualScreen] placeInFrontOfUser failed: applyFollowTransform returned false', {
          screenId: getScreenId(),
          followTransform: {
            position: {
              x: followTransform.position.x,
              y: followTransform.position.y,
              z: followTransform.position.z,
            },
            distance: followTransform.distance,
          },
          rootPosition: refs.root?.object3D?.position
            ? {
              x: refs.root.object3D.position.x,
              y: refs.root.object3D.position.y,
              z: refs.root.object3D.position.z,
            }
            : null,
        });
        return false;
      }
      if (state.lookAtCameraEnabled) {
        applyFaceCameraOrientation();
      }
      layout();
      refreshUi();
      if (options?.showChrome !== false) {
        showChrome();
      }
      if (options?.updateStatus !== false) {
        updateStatus(state.currentSourceLabel || 'Virtual screen moved in front of you.');
      }
      if (options?.publishState === true) {
        publishSharedScreenState();
      }
      if (options?.publishTransform === true) {
        publishSharedTransform(true);
      }
      const rootWorldPosition = getWorldPosition(refs.root);
      console.log('[CodeXR][VirtualScreen] placeInFrontOfUser success', {
        screenId: getScreenId(),
        rootLocalPosition: refs.root?.object3D?.position
          ? {
            x: refs.root.object3D.position.x,
            y: refs.root.object3D.position.y,
            z: refs.root.object3D.position.z,
          }
          : null,
        rootWorldPosition: rootWorldPosition?.clone
          ? {
            x: rootWorldPosition.x,
            y: rootWorldPosition.y,
            z: rootWorldPosition.z,
          }
          : null,
      });
      return true;
    }

    function adjustSize(direction) {
      const nextIndex = clamp(findClosestSizeIndex(state.screenWidth) + direction, 0, refs.config.sizeSteps.length - 1);
      state.sizeIndex = nextIndex;
      state.screenWidth = refs.config.sizeSteps[nextIndex];
      layout();
      refreshUi();
      showChrome();
      updateStatus(state.currentSourceLabel || 'Virtual screen size updated.');
      publishSharedScreenState();
    }

    function setScreenWidth(width, options) {
      const nextWidth = clamp(Number(width || state.screenWidth), refs.config.minWidth, refs.config.maxWidth);
      state.screenWidth = nextWidth;
      state.sizeIndex = findClosestSizeIndex(nextWidth);
      layout();
      refreshUi();
      if (!options?.silent) {
        showChrome();
        updateStatus(state.currentSourceLabel || 'Virtual screen size updated.');
        publishSharedScreenState();
      }
      return state.screenWidth;
    }

    function setDisplayName(name) {
      if (typeof name === 'string' && name.trim().length > 0) {
        state.displayName = name.trim();
        if (state.mode === 'idle') {
          updateStatus(name.trim());
        }
        publishSharedScreenState();
      }
    }

    /** How it is until somebody folds or opens it (#1560). Each page works it out, so nothing is told to the room. */
    function restAs(presentation) {
      refs.restingPresentation = presentation;
      if (state.presentationChosen) { return; }
      state.presentationMode = presentation;
      layout();
      refreshUi();
    }

    function minimize() {
      state.presentationChosen = true;
      state.presentationMode = 'minimized';
      refs.foldedByStop = false;
      layout();
      refreshUi();
      updateStatus(refs.config.labels.minimized);
      publishSharedScreenState();
    }

    function expand() {
      state.presentationChosen = true;
      state.presentationMode = 'expanded';
      refs.foldedByStop = false;
      layout();
      refreshUi();
      updateStatus(state.currentSourceLabel || refs.config.labels.idle);
      showChrome();
      publishSharedScreenState();
    }

    // Scratch objects for the per-frame follow / face-camera path, so a
    // screen facing the user allocates nothing per frame. Each slot has one
    // user inside one synchronous call; the getters below take an optional
    // `target` and return a fresh object without one, so callers that keep
    // the result are unaffected.
    let frameScratch = null;
    function getFrameScratch() {
      if (!frameScratch && global.THREE) {
        const THREE = global.THREE;
        frameScratch = {
          camera: new THREE.Vector3(),
          root: new THREE.Vector3(),
          desired: new THREE.Vector3(),
          cameraQuaternion: new THREE.Quaternion(),
          face: new THREE.Quaternion(),
          faceFinal: new THREE.Quaternion(),
          forward: new THREE.Vector3(),
          referenceUp: new THREE.Vector3(),
          right: new THREE.Vector3(),
          up: new THREE.Vector3(),
          basis: new THREE.Matrix4(),
          localPosition: new THREE.Vector3(),
          parentQuaternion: new THREE.Quaternion(),
          localQuaternion: new THREE.Quaternion(),
          legendCamera: new THREE.Vector3(),
          legendCameraQuaternion: new THREE.Quaternion(),
          legendRoot: new THREE.Vector3(),
        };
      }
      return frameScratch;
    }

    function getWorldPosition(entity, target) {
      if (!entity?.object3D || !global.THREE) {
        return null;
      }
      const vector = target || new global.THREE.Vector3();
      entity.object3D.getWorldPosition(vector);
      return vector;
    }

    function getCameraWorldPosition(target) {
      if (!global.THREE) {
        return null;
      }
      const scene = getScene();
      if (scene?.camera?.getWorldPosition) {
        const vector = target || new global.THREE.Vector3();
        scene.camera.getWorldPosition(vector);
        return vector;
      }
      const cameraEntity = getDocument()?.querySelector('a-camera, [camera]');
      return getWorldPosition(cameraEntity, target) || getWorldPosition(getFollowAnchor(), target);
    }

    function getWorldQuaternion(entity, target) {
      if (!entity?.object3D || !global.THREE) {
        return null;
      }
      const quaternion = target || new global.THREE.Quaternion();
      entity.object3D.getWorldQuaternion(quaternion);
      return quaternion;
    }

    function applyWorldTransform(entity, worldPosition, worldQuaternion) {
      if (!entity?.object3D?.parent || !global.THREE || !worldPosition?.clone || !worldQuaternion?.clone) {
        return false;
      }
      const parent = entity.object3D.parent;
      parent.updateMatrixWorld?.(true);
      const scratch = getFrameScratch();

      const localPosition = scratch.localPosition.copy(worldPosition);
      parent.worldToLocal(localPosition);

      const parentQuaternion = scratch.parentQuaternion;
      parent.getWorldQuaternion(parentQuaternion);
      const localQuaternion = scratch.localQuaternion.copy(parentQuaternion).invert().multiply(worldQuaternion);

      entity.object3D.position.copy(localPosition);
      entity.object3D.quaternion.copy(localQuaternion);
      return true;
    }

    function updateLegendSide() {
      const taken = { left: isSidePanelShown('left'), right: isSidePanelShown('right') };
      if (taken.left || taken.right) {
        // Where no panel is; over the screen when both edges have one (#1202, #1228).
        const free = !taken.right ? 'right' : !taken.left ? 'left' : 'above';
        const moved = state.legendSide !== free;
        state.legendSide = free;
        return moved;
      }
      if (!refs.root?.object3D || !global.THREE) {
        return false;
      }
      const scratch = getFrameScratch();
      const cameraWorldPosition = getCameraWorldPosition(scratch.legendCamera);
      const cameraWorldQuaternion = getCameraWorldQuaternion(scratch.legendCameraQuaternion);
      const rootWorldPosition = getWorldPosition(refs.root, scratch.legendRoot);
      if (!cameraWorldPosition?.clone || !cameraWorldQuaternion?.clone || !rootWorldPosition?.clone) {
        return false;
      }

      // In place: all three are scratch slots owned by this function.
      const screenInViewSpace = rootWorldPosition
        .sub(cameraWorldPosition)
        .applyQuaternion(cameraWorldQuaternion.invert());
      const legendSwitchThreshold = 0.28;
      const desiredSide = screenInViewSpace.x > legendSwitchThreshold
        ? 'left'
        : screenInViewSpace.x < -legendSwitchThreshold
          ? 'right'
          : state.legendSide;

      if (desiredSide === state.legendSide) {
        return false;
      }
      state.legendSide = desiredSide;
      return true;
    }

    function applyFaceCameraOrientation() {
      if (!refs.root?.object3D || !global.THREE) {
        return false;
      }
      const scratch = getFrameScratch();
      const cameraWorldPosition = getCameraWorldPosition(scratch.camera);
      const rootWorldPosition = getWorldPosition(refs.root, scratch.root);
      if (!cameraWorldPosition?.clone || !rootWorldPosition?.clone) {
        return false;
      }
      const targetWorldQuaternion = constrainOrientation(
        rootWorldPosition,
        computeFaceUserQuaternion(rootWorldPosition, cameraWorldPosition, scratch.face),
      );
      if (!targetWorldQuaternion?.clone) {
        return false;
      }
      const applied = applyWorldTransform(refs.root, rootWorldPosition, targetWorldQuaternion);
      if (applied && updateLegendSide()) {
        layout();
      }
      return applied;
    }

    function computeFaceUserQuaternion(screenWorldPosition, cameraWorldPosition, target) {
      if (!global.THREE || !screenWorldPosition?.clone || !cameraWorldPosition?.clone) {
        return null;
      }
      const scratch = getFrameScratch();

      const forward = scratch.forward.copy(cameraWorldPosition).sub(screenWorldPosition);
      if (forward.lengthSq() < 0.000001) {
        return getWorldQuaternion(refs.root, target);
      }
      forward.normalize();

      const referenceUp = scratch.referenceUp.set(0, 1, 0);
      const right = scratch.right.crossVectors(referenceUp, forward);
      if (right.lengthSq() < 0.000001) {
        right.crossVectors(referenceUp.set(1, 0, 0), forward);
      }
      if (right.lengthSq() < 0.000001) {
        right.crossVectors(referenceUp.set(0, 0, 1), forward);
      }
      right.normalize();

      const up = scratch.up.crossVectors(forward, right).normalize();
      const basis = scratch.basis.makeBasis(right, up, forward);
      return (target || new global.THREE.Quaternion()).setFromRotationMatrix(basis);
    }

    function captureFollowTransformFromCamera() {
      if (!refs.root?.object3D || !global.THREE) {
        return null;
      }
      const cameraWorldPosition = getCameraWorldPosition();
      const cameraWorldQuaternion = getCameraWorldQuaternion();
      const rootWorldPosition = getWorldPosition(refs.root);
      if (!cameraWorldPosition?.clone || !cameraWorldQuaternion?.clone || !rootWorldPosition?.clone) {
        return null;
      }

      const inverseCameraQuaternion = cameraWorldQuaternion.clone().invert();
      return {
        position: rootWorldPosition.clone().sub(cameraWorldPosition).applyQuaternion(inverseCameraQuaternion.clone()),
        distance: rootWorldPosition.distanceTo(cameraWorldPosition),
      };
    }

    function applyFollowTransform(options) {
      if (!state.followTransform?.position?.clone) {
        console.log('[CodeXR][VirtualScreen] applyFollowTransform failed: missing followTransform position', {
          screenId: getScreenId(),
        });
        return false;
      }
      const scratch = getFrameScratch();
      const cameraWorldPosition = getCameraWorldPosition(scratch.camera);
      const cameraWorldQuaternion = getCameraWorldQuaternion(scratch.cameraQuaternion);
      if (!cameraWorldPosition?.clone || !cameraWorldQuaternion?.clone) {
        console.log('[CodeXR][VirtualScreen] applyFollowTransform failed: camera transform unavailable', {
          screenId: getScreenId(),
          hasCameraWorldPosition: !!cameraWorldPosition?.clone,
          hasCameraWorldQuaternion: !!cameraWorldQuaternion?.clone,
          followAnchorSelector: refs.config.followAnchorSelector,
          followAnchorConnected: !!getFollowAnchor()?.isConnected,
          sceneHasCamera: !!getScene()?.camera,
        });
        return false;
      }

      const desiredWorldPosition = scratch.desired.copy(state.followTransform.position)
        .applyQuaternion(cameraWorldQuaternion)
        .add(cameraWorldPosition);
      // A placement looks for a free spot; following is a bumper like
      // dragging, so a followed screen no longer passes through walls,
      // screens, panels or the table (PANELS-3).
      const targetWorldPosition = options?.resolveFreeSpot === true
        ? findFreePlacement(
          desiredWorldPosition,
          computeFaceUserQuaternion(desiredWorldPosition, cameraWorldPosition),
          cameraWorldPosition,
        )
        : constrainPosition(desiredWorldPosition);
      const targetWorldQuaternion = computeFaceUserQuaternion(targetWorldPosition, cameraWorldPosition, scratch.faceFinal);
      const applied = applyWorldTransform(refs.root, targetWorldPosition, targetWorldQuaternion);
      if (applied && updateLegendSide()) {
        layout();
      }
      return applied;
    }

    /** The others see it move with the person it follows. */
    function publishFollowedTransform() {
      const { position, quaternion } = refs.root.object3D;
      const pose = [position.x, position.y, position.z, quaternion.x, quaternion.y, quaternion.z, quaternion.w]
        .map(function (value) { return Math.round(value * 500); }).join(' ');
      if (pose !== refs.publishedFollowPose) {
        refs.publishedFollowPose = pose;
        publishSharedTransform(false);
      }
    }

    function updateFollow() {
      if (!state.follow || !state.followTransform) {
        state.followLoopActive = false;
        return;
      }
      if (applyFollowTransform()) {
        publishFollowedTransform();
      }
      scheduleAnimationFrame(updateFollow);
    }

    function ensureFollowLoop() {
      if (state.followLoopActive) {
        return;
      }
      state.followLoopActive = true;
      scheduleAnimationFrame(updateFollow);
    }

    function updateFaceCamera() {
      if (state.follow || !state.lookAtCameraEnabled || !refs.root?.isConnected) {
        state.faceCameraLoopActive = false;
        return;
      }
      applyFaceCameraOrientation();
      scheduleAnimationFrame(updateFaceCamera);
    }

    function ensureFaceCameraLoop() {
      if (state.faceCameraLoopActive || !state.lookAtCameraEnabled) {
        return;
      }
      state.faceCameraLoopActive = true;
      scheduleAnimationFrame(updateFaceCamera);
    }
