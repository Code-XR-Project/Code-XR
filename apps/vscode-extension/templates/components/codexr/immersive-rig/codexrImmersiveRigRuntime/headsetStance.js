// == codexrImmersiveRigRuntime.js | headsetStance (assembled per manifest.json; see COMPONENTS.md) ==
  // ---- Where the person stands inside a headset ------------------------------
  //
  // Only for a real WebXR session. The session tells where the person's head
  // is in THEIR room, from an origin that is rarely under their feet and
  // rarely faces where they do. The rig is moved and turned so that their head
  // is on the scene's spot and what is in front of them is what the scene
  // opens on:
  //   - on the first pose of the session, and again when they recenter it;
  //   - somebody sitting (or on a device with no floor of its own) is lifted
  //     to a standing eye height, or the table hides what is on it. Standing
  //     up later takes the lift away: the height is their own again;
  //   - the floor is a floor: the sticks fly where the head looks, and looking
  //     down at the table while walking sank the person through it;
  //   - with nothing to walk with (bare hands, look and pinch), pressing the
  //     floor goes there. A ring shows the place under the pointer.
  const SEATED_EYE = 1.35;
  const STANDING_EYE = 1.6;
  /** Above this somebody lifted has stood up; more than SEATED_EYE, so that nodding changes nothing. */
  const STOOD_UP_EYE = 1.5;
  /** In AR the floor is the real one: only a device that knows no floor is lifted. */
  const NO_FLOOR_EYE = 0.5;
  const FLOOR_SELECTOR = '[data-codexr-room-part="floor"]';
  const WALL_MARGIN = 0.6;
  const TABLE_MARGIN = 0.7;

  /** The desktop heading of somebody who has looked round, on top of the rig's own. */
  function lookYaw(component) {
    return component.el.sceneEl?.camera?.el?.components?.['look-controls']?.yawObject?.rotation?.y || 0;
  }

  /** Where this entry puts the person ({ x, z, yaw }), or null to leave the rig as it is. */
  function entrySpot(component, inAR) {
    const data = component.data;
    if (inAR && data.arRecenter) {
      return { x: data.arX, z: data.arZ, yaw: 0 };
    }
    if (!component.el.sceneEl.xrSession) {
      return null;
    }
    const from = component.savedPose;
    const walked = Math.hypot(from.position.x - component.arrival.x, from.position.z - component.arrival.z) >= 0.01;
    const nearer = !walked && !inAR && Number.isFinite(data.vrZ);
    return {
      x: from.position.x,
      z: nearer ? Math.min(from.position.z, data.vrZ) : from.position.z,
      yaw: from.rotation.y + (walked ? lookYaw(component) : 0),
    };
  }

  /** The person's head in the axes of the rig, on this frame. */
  function headInRig(sceneEl) {
    const space = sceneEl.renderer?.xr?.getReferenceSpace?.();
    const pose = space && sceneEl.frame?.getViewerPose?.(space);
    if (!pose) {
      return null;
    }
    const at = pose.transform.position;
    const q = pose.transform.orientation;
    return { x: at.x, y: at.y, z: at.z, yaw: Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)) };
  }

  /** The rig's own place when a head at `head` must be over (x, z) with the rig turned `yaw`. */
  function rigUnder(head, x, z, yaw) {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    return { x: x - (head.x * cos + head.z * sin), z: z - (head.z * cos - head.x * sin) };
  }

  function headInScene(component, head) {
    const object3D = component.el.object3D;
    const under = rigUnder(head, 0, 0, object3D.rotation.y);
    return { x: object3D.position.x - under.x, z: object3D.position.z - under.z };
  }

  function beginStance(component, spot, inAR) {
    const object3D = component.el.object3D;
    const sceneEl = component.el.sceneEl;
    const stance = {
      inAR: inAR,
      // Where the head goes on the next pose; null once it is there.
      goal: spot || { x: object3D.position.x, z: object3D.position.z, yaw: object3D.rotation.y },
      // What is "in front" for this person, for when they recenter.
      heading: 0,
      lift: 0,
      head: null,
      space: sceneEl.renderer?.xr?.getReferenceSpace?.() || null,
      ring: null,
      climb: null,
    };
    stance.heading = stance.goal.yaw;
    component.stance = stance;
    stance.onReset = function () {
      const at = stance.head ? headInScene(component, stance.head) : object3D.position;
      stance.goal = { x: at.x, z: at.z, yaw: stance.heading };
    };
    stance.space?.addEventListener?.('reset', stance.onReset);
    stance.onClick = function (event) { goToFloor(component, event); };
    sceneEl.addEventListener('click', stance.onClick);
  }

  function endStance(component) {
    const stance = component.stance;
    if (!stance) {
      return;
    }
    component.stance = null;
    stance.space?.removeEventListener?.('reset', stance.onReset);
    component.el.sceneEl?.removeEventListener?.('click', stance.onClick);
    stance.climb?.panel.remove();
    if (stance.ring) {
      stance.ring.parent?.remove(stance.ring);
      stance.ring.geometry.dispose();
      stance.ring.material.dispose();
    }
  }

  function followStance(component) {
    const stance = component.stance;
    const object3D = component.el.object3D;
    const head = headInRig(component.el.sceneEl);
    if (!head) {
      return;
    }
    if (stance.goal) {
      const goal = stance.goal;
      stance.goal = null;
      const yaw = goal.yaw - head.yaw;
      const at = rigUnder(head, goal.x, goal.z, yaw);
      const flown = object3D.position.y - stance.lift;
      stance.lift = head.y < (stance.inAR ? NO_FLOOR_EYE : SEATED_EYE) ? STANDING_EYE - head.y : 0;
      object3D.rotation.set(0, yaw, 0);
      object3D.position.set(at.x, flown + stance.lift, at.z);
    }
    if (stance.lift && head.y > STOOD_UP_EYE) {
      object3D.position.y -= stance.lift;
      stance.lift = 0;
    }
    if (object3D.position.y < stance.lift) {
      object3D.position.y = stance.lift;
    }
    stance.head = head;
    showFloorRing(component);
  }

  /** The rig has just turned from `before`: the head stays where it was, and "in front" turns with it. */
  function keepHeadThroughTurn(component, before) {
    const stance = component.stance;
    const object3D = component.el.object3D;
    const after = object3D.rotation.y;
    stance.heading += after - before;
    if (!stance.head) {
      return;
    }
    const was = rigUnder(stance.head, 0, 0, before);
    const now = rigUnder(stance.head, 0, 0, after);
    object3D.position.x += now.x - was.x;
    object3D.position.z += now.z - was.z;
  }

  // ---- Walking with nothing to walk with ---------------------------------------

  function pointerPolicy(sceneEl) { return sceneEl.components?.['codexr-pointer-policy'] || null; }

  /** Whether this person moves by pressing the floor. */
  function walksByFloor(component) {
    const policy = pointerPolicy(component.el.sceneEl);
    return !!component.stance && !component.stance.inAR && !!policy?.canWalk && !policy.canWalk();
  }

  /** The point of the floor to stand on nearest to `point`: inside the walls and off the table. */
  function standingPoint(sceneEl, floor, point) {
    const THREE = root.AFRAME.THREE;
    const room = new THREE.Box3().setFromObject(floor.object3D);
    const at = {
      x: Math.min(room.max.x - WALL_MARGIN, Math.max(room.min.x + WALL_MARGIN, point.x)),
      z: Math.min(room.max.z - WALL_MARGIN, Math.max(room.min.z + WALL_MARGIN, point.z)),
    };
    const table = sceneEl.querySelector?.('[codexr-analysis-table]')?.components?.['codexr-analysis-table']?.data;
    if (table) {
      const halfWidth = table.width / 2 + TABLE_MARGIN;
      const halfDepth = table.depth / 2 + TABLE_MARGIN;
      const dx = at.x - table.anchorX;
      const dz = at.z - table.anchorZ;
      if (Math.abs(dx) < halfWidth && Math.abs(dz) < halfDepth) {
        // Out by the nearest side.
        if (halfWidth - Math.abs(dx) < halfDepth - Math.abs(dz)) {
          at.x = table.anchorX + (dx < 0 ? -halfWidth : halfWidth);
        } else {
          at.z = table.anchorZ + (dz < 0 ? -halfDepth : halfDepth);
        }
      }
    }
    return at;
  }

  function goToFloor(component, event) {
    const floor = event.target;
    const point = event.detail?.intersection?.point;
    if (!point || !floor?.matches?.(FLOOR_SELECTOR) || !component.stance?.head || !walksByFloor(component)) {
      return;
    }
    const object3D = component.el.object3D;
    const to = standingPoint(component.el.sceneEl, floor, point);
    const from = headInScene(component, component.stance.head);
    object3D.position.x += to.x - from.x;
    object3D.position.z += to.z - from.z;
    object3D.position.y = component.stance.lift;
  }

  function showFloorRing(component) {
    const stance = component.stance;
    const sceneEl = component.el.sceneEl;
    let at = null;
    if (walksByFloor(component)) {
      const policy = pointerPolicy(sceneEl);
      const name = policy.activePointerName();
      // The gaze pointer follows the head: between two pinches it is not where the person would go.
      const hit = name === 'gaze' && !policy.input.touching() ? null
        : policy.pointerEls[name]?.components?.raycaster?.intersections?.[0];
      const floor = hit?.object?.el;
      if (floor?.matches?.(FLOOR_SELECTOR)) {
        at = standingPoint(sceneEl, floor, hit.point);
        at.y = hit.point.y;
      }
    }
    if (!at) {
      if (stance.ring) { stance.ring.visible = false; }
      return;
    }
    if (!stance.ring) {
      const THREE = root.AFRAME.THREE;
      stance.ring = new THREE.Mesh(
        new THREE.RingGeometry(0.22, 0.3, 40).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.85, depthWrite: false }),
      );
      sceneEl.object3D.add(stance.ring);
    }
    stance.ring.position.set(at.x, at.y + 0.02, at.z);
    stance.ring.visible = true;
  }

