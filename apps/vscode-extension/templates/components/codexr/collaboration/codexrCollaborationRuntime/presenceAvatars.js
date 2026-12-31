// == codexrCollaborationRuntime.js | presenceAvatars (assembled per manifest.json; see COMPONENTS.md) ==
    function getHeadEntity() {
      return getDocument()?.querySelector('#head') || getDocument()?.querySelector('[camera]') || null;
    }

    function getBodyEntity() {
      return getDocument()?.querySelector('#rig')
        || getDocument()?.querySelector('#cameraRig')
        || getHeadEntity();
    }

    function getPoseFromEntity(entity) {
      if (!entity?.object3D || !global.THREE) {
        return null;
      }
      const position = new global.THREE.Vector3();
      const quaternion = new global.THREE.Quaternion();
      entity.object3D.getWorldPosition(position);
      entity.object3D.getWorldQuaternion(quaternion);
      return {
        position: { x: position.x, y: position.y, z: position.z },
        rotation: serializeEulerDegreesFromQuaternion(quaternion, global.THREE),
      };
    }

    /** A bare hand, or a controller A-Frame does not know: codexr-pointer-policy moves it. */
    function isPointingHand(controller) {
      const input = getScene()?.components?.['codexr-pointer-policy']?.input;
      return !!input?.points && input.points(controller?.id === 'leftController' ? 'left' : 'right');
    }

    function isControllerPresent(controller) {
      const trackedControls = controller?.components?.['tracked-controls'];
      return trackedControls?.controllerPresent === true || !!trackedControls?.controller || isPointingHand(controller);
    }

    function getTrackedControllerPose(selector) {
      const controller = getDocument()?.querySelector(selector);
      if (!isImmersiveView() || !isControllerPresent(controller)) {
        return null;
      }
      return getPoseFromEntity(controller);
    }

    // The body is published where the EYES are: the avatar hangs its model
    // EYE_HEIGHT below that point. On a screen the camera sits at the rig
    // origin, so this is the rig position as before; in a real session the
    // rig is at floor level and the headset pose carries the height and every
    // physical step, so only the head's world position is right (RIG-3). The
    // rotation stays the rig's, and the field keeps its shape for older peers.
    function getBodyPose() {
      const body = getPoseFromEntity(getBodyEntity());
      const head = getHeadEntity();
      if (!body || !head?.object3D || !global.THREE) {
        return body;
      }
      const eye = head.object3D.getWorldPosition(new global.THREE.Vector3());
      body.position = { x: eye.x, y: eye.y, z: eye.z };
      return body;
    }

    // #1208: every page opens the scene on the same spot, so whoever joins would
    // stand inside the avatar of who is there, which fills their view. A guest
    // takes a free place beside it, once: a connection that comes back does not
    // move anybody. The person of this computer stays where the scene opens.
    const PLACES = [1.6, -1.6, 3.2, -3.2, 4.8, -4.8];
    const PLACE_ROOM = 1.2;
    /** Agent Flow opens nearer the table: somebody at either place, in line with this one, has it taken. */
    const PLACE_DEPTH = 3;
    /** How long a guest who has not walked yet still gives way (#1557). */
    const PLACE_SETTLE_MS = 15000;

    /** Where the scene opens, and what the rig says of who stands there (codexr-immersive-rig). */
    function arrivalRig() {
      const rig = getBodyEntity();
      return rig?.object3D?.position && rig !== getHeadEntity() && !isImmersiveView() ? rig : null;
    }

    function inPlace(other, place) {
      return Math.abs(other.x - place.x) < PLACE_ROOM && Math.abs(other.z - place.z) < PLACE_DEPTH;
    }

    function takeFreePlace(rig, others) {
      const at = rig.object3D.position;
      const taken = others.map(function (other) { return other.body.position; });
      const free = PLACES.find(function (x) {
        return !taken.some(function (other) { return inPlace(other, { x: shared.arrivalX + x, z: at.z }); });
      });
      const x = shared.arrivalX + (free ?? PLACES[others.length % PLACES.length]);
      if (!rig.components?.['codexr-immersive-rig']?.placeArrival?.({ x: x })) {
        at.x = x;
      }
      shared.placedX = x;
    }

    function withPlace(presenceStates) {
      return (Array.isArray(presenceStates) ? presenceStates : [])
        .filter(function (other) { return other?.peerId !== shared.peerId && other?.body?.position; });
    }

    function standAside(presenceStates) {
      const rig = arrivalRig();
      if (shared.stoodAside || shared.localView || !rig) {
        return;
      }
      shared.stoodAside = true;
      shared.arrivalX = rig.object3D.position.x;
      shared.placeUntil = Date.now() + PLACE_SETTLE_MS;
      takeFreePlace(rig, withPlace(presenceStates));
    }

    /**
     * #1557: guests who join at the same moment choose before they see each
     * other, and choose the same place. The one with the later id gives way,
     * while the scene has just opened and that person has not walked.
     */
    function giveWay(other) {
      const at = other?.body?.position;
      if (!at || !(Date.now() < shared.placeUntil) || String(other.peerId) > String(shared.peerId)) {
        return;
      }
      const rig = arrivalRig();
      const own = rig?.object3D.position;
      const settled = rig?.components?.['codexr-immersive-rig']?.atArrival?.() ?? own?.x === shared.placedX;
      if (own && settled && inPlace(at, own)) {
        takeFreePlace(rig, withPlace([...shared.remotePresence.values()]));
      }
    }

    // The laser the others see is the one this person sees: the world ray of
    // the controller whose raycaster is enabled (codexr-pointer-policy keeps
    // one at a time, and it may be the left hand), along the raycaster's own
    // origin and direction — laser-controls aims Touch controllers ~37 degrees
    // below the grip axis (RIG-4). Same transform as A-Frame's raycaster.
    function getControllerWorldRay(controller) {
      const THREE = global.THREE;
      const raycaster = controller.components?.raycaster;
      const data = raycaster?.data;
      if (raycaster && data?.enabled === false) {
        return null;
      }
      const object3D = controller.object3D;
      object3D.updateWorldMatrix?.(true, false);
      const localOrigin = data?.origin || { x: 0, y: 0, z: 0 };
      const localDirection = data?.direction || { x: 0, y: 0, z: -1 };
      let origin;
      let direction;
      if (data?.useWorldCoordinates) {
        origin = new THREE.Vector3(localOrigin.x, localOrigin.y, localOrigin.z);
        direction = new THREE.Vector3(localDirection.x, localDirection.y, localDirection.z).normalize();
      } else if (object3D.matrixWorld) {
        origin = new THREE.Vector3(localOrigin.x, localOrigin.y, localOrigin.z).applyMatrix4(object3D.matrixWorld);
        direction = new THREE.Vector3(localDirection.x, localDirection.y, localDirection.z)
          .transformDirection(object3D.matrixWorld);
      } else {
        origin = object3D.getWorldPosition(new THREE.Vector3());
        direction = new THREE.Vector3(0, 0, -1)
          .applyQuaternion(object3D.getWorldQuaternion(new THREE.Quaternion()))
          .normalize();
      }
      return {
        origin: { x: origin.x, y: origin.y, z: origin.z },
        direction: { x: direction.x, y: direction.y, z: direction.z },
        length: 8,
        visible: true,
      };
    }

    function getControllerRay() {
      if (!global.THREE || !isImmersiveView()) {
        return null;
      }
      for (const selector of ['#rightController', '#leftController']) {
        const controller = getDocument()?.querySelector(selector);
        if (!controller?.object3D || !isControllerPresent(controller)) {
          continue;
        }
        const ray = getControllerWorldRay(controller);
        if (ray) {
          return ray;
        }
      }
      return null;
    }

    function getDesktopRay() {
      if (!shared.localCursorState?.visible || !getScene()?.camera || !global.THREE) {
        return null;
      }
      const camera = getScene().camera;
      const origin = camera.getWorldPosition(new global.THREE.Vector3());
      const point = new global.THREE.Vector3(
        (shared.localCursorState.x * 2) - 1,
        -(shared.localCursorState.y * 2) + 1,
        0.5,
      ).unproject(camera);
      const direction = point.sub(origin).normalize();
      return {
        origin: { x: origin.x, y: origin.y, z: origin.z },
        direction: { x: direction.x, y: direction.y, z: direction.z },
        length: 8,
        visible: true,
      };
    }

    function buildPresenceState() {
      const participant = shared.participants.get(shared.peerId) || {};
      return {
        peerId: shared.peerId || '',
        displayName: participant.displayName || '',
        identityMode: participant.identityMode || shared.profile.identityMode,
        avatarId: participant.avatarId || shared.profile.avatarId,
        role: participant.role || 'guest',
        isPresenter: participant.isPresenter === true,
        head: getPoseFromEntity(getHeadEntity()),
        body: getBodyPose(),
        leftHand: getTrackedControllerPose('#leftController'),
        rightHand: getTrackedControllerPose('#rightController'),
        ray: getControllerRay() || getDesktopRay(),
        cursor: shared.config.cursorPresenceEnabled ? shared.localCursorState : null,
        viewport: shared.config.cursorPresenceEnabled
          ? { width: win.innerWidth || 0, height: win.innerHeight || 0 }
          : null,
        lastSeenAt: new Date().toISOString(),
      };
    }

    const PRESENCE_LOOP_MS = 50;
    const PRESENCE_KEEPALIVE_MS = 5000;

    function sendPresenceUpdate(force) {
      if (!shared.joinedRoom || !shared.config.presenceEnabled) {
        return;
      }
      const now = Date.now();
      if (!force && now - shared.lastPresenceSentAt < shared.config.presenceIntervalMs) {
        return;
      }
      // Of several views of the person on this machine (#352), only the one
      // they are using speaks for the avatar; two views sending their own
      // cameras made it jump between them (COLLAB-ROOM-7).
      if (!force && shared.localView && !isImmersiveView() && win.document?.hasFocus?.() === false) {
        return;
      }
      const presenceState = buildPresenceState();
      // lastSeenAt changes every call: left in, nothing was ever a duplicate
      // and every frame was sent (COLLAB-ROOM-8). An unchanged pose is still
      // repeated now and then so the others know this person is here.
      const { lastSeenAt: _lastSeenAt, ...pose } = presenceState;
      const signature = JSON.stringify(pose);
      if (!force && signature === shared.lastPresenceSignature && now - shared.lastPresenceSentAt < PRESENCE_KEEPALIVE_MS) {
        return;
      }
      shared.lastPresenceSentAt = now;
      shared.lastPresenceSignature = signature;
      send({ type: 'presence-update', roomId: shared.roomId, payload: presenceState });
    }

    function updatePresenceLoop() {
      if (!shared.config.presenceEnabled || shared.destroyed) {
        shared.presenceLoopActive = false;
        return;
      }
      syncSelfView();
      sendPresenceUpdate(false);
      // A timer, not requestAnimationFrame: the page's animation frames stop
      // in a background tab and, on some headsets, during an immersive
      // session, which froze the avatar of the very person in VR.
      win.setTimeout(updatePresenceLoop, PRESENCE_LOOP_MS);
    }

    function ensurePresenceLoop() {
      if (!shared.presenceLoopActive && shared.config.presenceEnabled) {
        shared.presenceLoopActive = true;
        updatePresenceLoop();
      }
    }

    function ensurePresenceRoot() {
      const scene = getScene();
      if (!scene) {
        return null;
      }
      if (shared.presenceRoot?.isConnected) {
        return shared.presenceRoot;
      }
      shared.presenceRoot = getDocument().createElement('a-entity');
      shared.presenceRoot.id = 'codexrRemotePresenceRoot';
      scene.appendChild(shared.presenceRoot);
      return shared.presenceRoot;
    }

    function ensureRemoteAvatar(peerId) {
      if (shared.remoteAvatars.has(peerId)) {
        return shared.remoteAvatars.get(peerId);
      }
      const root = ensurePresenceRoot();
      if (!root) {
        return null;
      }
      const participant = shared.participants.get(peerId) || {};
      const avatar = getDocument().createElement('a-entity');
      avatar.id = `codexr-avatar-${String(peerId).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
      avatar.setAttribute('codexr-avatar', {
        peerId,
        displayName: participant.displayName || peerId.slice(0, 6),
        avatarId: participant.avatarId || 'avatar-1',
      });
      root.appendChild(avatar);
      shared.remoteAvatars.set(peerId, avatar);
      return avatar;
    }

    function ensureRemoteRay(peerId) {
      if (shared.remoteRays.has(peerId)) {
        return shared.remoteRays.get(peerId);
      }
      const root = ensurePresenceRoot();
      if (!root) {
        return null;
      }
      const ray = getDocument().createElement('a-entity');
      ray.setAttribute('visible', false);
      root.appendChild(ray);
      shared.remoteRays.set(peerId, ray);
      return ray;
    }

    function applyRayState(peerId, rayState) {
      const ray = ensureRemoteRay(peerId);
      if (!ray || !rayState?.visible || !rayState.origin || !rayState.direction) {
        ray?.setAttribute('visible', false);
        return;
      }
      const length = clamp(Number(rayState.length || 8), 0.2, 20);
      const end = {
        x: rayState.origin.x + (rayState.direction.x * length),
        y: rayState.origin.y + (rayState.direction.y * length),
        z: rayState.origin.z + (rayState.direction.z * length),
      };
      const color = global.CodeXRAvatarRuntime?.getSkin(
        shared.participants.get(peerId)?.avatarId,
      )?.color || '#38bdf8';
      ray.setAttribute('line', `start: ${rayState.origin.x} ${rayState.origin.y} ${rayState.origin.z}; end: ${end.x} ${end.y} ${end.z}; color: ${color}; opacity: 0.72`);
      ray.setAttribute('visible', true);
    }

    function ensureCursorOverlayRoot() {
      if (!shared.config.cursorPresenceEnabled || !getDocument()?.body) {
        return null;
      }
      if (shared.cursorOverlayRoot?.isConnected) {
        return shared.cursorOverlayRoot;
      }
      const overlay = getDocument().createElement('div');
      overlay.id = 'codexrRemoteCursorOverlay';
      Object.assign(overlay.style, {
        position: 'fixed',
        inset: '0',
        pointerEvents: 'none',
        zIndex: '2147483646',
      });
      getDocument().body.appendChild(overlay);
      shared.cursorOverlayRoot = overlay;
      return overlay;
    }

    function ensureRemoteCursor(peerId) {
      if (shared.remoteCursors.has(peerId)) {
        return shared.remoteCursors.get(peerId);
      }
      const overlay = ensureCursorOverlayRoot();
      if (!overlay) {
        return null;
      }
      const rootEl = getDocument().createElement('div');
      const dot = getDocument().createElement('div');
      const label = getDocument().createElement('div');
      Object.assign(rootEl.style, {
        position: 'absolute',
        transform: 'translate(-50%, -50%)',
        display: 'none',
      });
      Object.assign(dot.style, {
        width: '14px',
        height: '14px',
        borderRadius: '999px',
        background: '#38bdf8',
        boxShadow: '0 0 0 2px rgba(15, 23, 42, 0.55)',
      });
      Object.assign(label.style, {
        marginTop: '4px',
        padding: '2px 6px',
        borderRadius: '999px',
        background: 'rgba(15, 23, 42, 0.86)',
        color: '#e2e8f0',
        font: '12px monospace',
        whiteSpace: 'nowrap',
      });
      rootEl.appendChild(dot);
      rootEl.appendChild(label);
      overlay.appendChild(rootEl);
      const cursor = { rootEl, labelEl: label };
      shared.remoteCursors.set(peerId, cursor);
      return cursor;
    }

    function applyPresenceState(presenceState) {
      if (!presenceState?.peerId) {
        return;
      }
      const participant = shared.participants.get(presenceState.peerId);
      const merged = { ...presenceState, ...(participant || {}) };
      shared.remotePresence.set(presenceState.peerId, merged);
      const avatar = ensureRemoteAvatar(presenceState.peerId);
      const avatarComponent = avatar?.components?.['codexr-avatar'];
      if (avatarComponent?.setPresenceState) {
        avatarComponent.setPresenceState(merged);
      } else {
        avatar?.addEventListener('componentinitialized', function onInitialized(event) {
          if (event.detail?.name !== 'codexr-avatar') {
            return;
          }
          avatar.removeEventListener('componentinitialized', onInitialized);
          avatar.components?.['codexr-avatar']?.setPresenceState?.(merged);
        });
      }
      applyRayState(presenceState.peerId, merged.ray);

      if (shared.config.cursorPresenceEnabled && merged.cursor) {
        const cursor = ensureRemoteCursor(presenceState.peerId);
        if (cursor) {
          cursor.labelEl.textContent = getPresenceLabel(merged);
          cursor.rootEl.style.display = merged.cursor.visible === false ? 'none' : 'block';
          cursor.rootEl.style.left = `${clamp(Number(merged.cursor.x || 0), 0, 1) * (win.innerWidth || 0)}px`;
          cursor.rootEl.style.top = `${clamp(Number(merged.cursor.y || 0), 0, 1) * (win.innerHeight || 0)}px`;
        }
      }
    }

    function removeRemotePresence(peerId) {
      shared.remotePresence.delete(peerId);
      [shared.remoteAvatars, shared.remoteRays].forEach(function (map) {
        const element = map.get(peerId);
        element?.parentElement?.removeChild(element);
        map.delete(peerId);
      });
      const cursor = shared.remoteCursors.get(peerId);
      cursor?.rootEl?.parentElement?.removeChild(cursor.rootEl);
      shared.remoteCursors.delete(peerId);
    }

    function clearRemotePresence() {
      Array.from(new Set([
        ...shared.remoteAvatars.keys(),
        ...shared.remoteCursors.keys(),
        ...shared.remoteRays.keys(),
      ])).forEach(removeRemotePresence);
    }

    function ensureCursorTracking() {
      if (shared.cursorTrackingAttached || !getDocument()) {
        return;
      }
      shared.cursorTrackingAttached = true;
      const updateCursor = function (clientX, clientY, visible) {
        shared.localCursorState = {
          x: clamp(clientX / Math.max(1, win.innerWidth || 1), 0, 1),
          y: clamp(clientY / Math.max(1, win.innerHeight || 1), 0, 1),
          visible: visible !== false,
        };
      };
      getDocument().addEventListener('mousemove', function (event) {
        updateCursor(event.clientX || 0, event.clientY || 0, true);
      });
      getDocument().addEventListener('mouseleave', function () {
        if (shared.localCursorState) {
          shared.localCursorState.visible = false;
        }
      });
      win.addEventListener?.('blur', function () {
        if (shared.localCursorState) {
          shared.localCursorState.visible = false;
        }
      });
      updateCursor(0, 0, false);
    }
