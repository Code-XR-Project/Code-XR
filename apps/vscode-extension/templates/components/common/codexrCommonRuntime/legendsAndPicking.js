// == codexrCommonRuntime.js | legendsAndPicking (assembled per manifest.json; see COMPONENTS.md) ==
  // Non-overlapping grid slot for the Nth of `count` legend cards — a shared
  // primitive so any Code-XR legend surface can lay multiple cards out without
  // them overlapping (centered rows, wrapping upward into a grid). With
  // `maxRows` the grid grows sideways instead of past that many rows, so a
  // full stack never climbs through the ceiling (PANELS-7).
  function legendSlotPosition(index, count, options) {
    const opts = options || {};
    const total = Math.max(1, Number(count) || 1);
    const basePerRow = Math.max(1, Math.round(Number(opts.perRow) || 3));
    const maxRows = Math.round(Number(opts.maxRows) || 0);
    const perRow = maxRows > 0 ? Math.max(basePerRow, Math.ceil(total / maxRows)) : basePerRow;
    const cardWidth = Number(opts.cardWidth) || 2.8;
    const cardHeight = Number(opts.cardHeight) || 1.1;
    const gapX = opts.gapX != null ? Number(opts.gapX) : .3;
    const gapY = opts.gapY != null ? Number(opts.gapY) : .3;
    const originX = Number(opts.originX) || 0;
    const originY = Number(opts.originY) || 0;
    const z = opts.z != null ? Number(opts.z) : 0;
    const i = Math.max(0, Number(index) || 0);
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    const itemsInRow = Math.min(perRow, total - row * perRow);
    return {
      x: originX + (col - (itemsInRow - 1) / 2) * (cardWidth + gapX),
      y: originY + row * (cardHeight + gapY),
      z: z
    };
  }

  function faceCamera(entity, scene) {
    if (!entity || !entity.object3D || !root.THREE) {
      return false;
    }
    const camera = scene?.camera || entity.sceneEl?.camera;
    if (!camera || !camera.getWorldPosition) {
      return false;
    }
    const cameraPosition = new root.THREE.Vector3();
    camera.getWorldPosition(cameraPosition);
    entity.object3D.lookAt(cameraPosition);
    return true;
  }

  // Yaw-only billboard: rotates the entity around Y (in its parent's space) so
  // it faces the camera while staying upright. Rotating a GROUP of legend cards
  // this way keeps their relative layout rigid — they follow the user without
  // ever rotating into each other.
  let faceCameraYawScratch = null;

  function faceCameraYaw(entity, scene) {
    if (!entity || !entity.object3D || !root.THREE) {
      return false;
    }
    const camera = scene?.camera || entity.sceneEl?.camera;
    if (!camera || !camera.getWorldPosition) {
      return false;
    }
    // Scratch: dependency-graph legends call this every tick.
    const cameraPosition = faceCameraYawScratch || (faceCameraYawScratch = new root.THREE.Vector3());
    camera.getWorldPosition(cameraPosition);
    const parent = entity.object3D.parent;
    if (parent) {
      parent.updateWorldMatrix(true, false);
      parent.worldToLocal(cameraPosition);
    }
    const dx = cameraPosition.x - entity.object3D.position.x;
    const dz = cameraPosition.z - entity.object3D.position.z;
    entity.object3D.rotation.set(0, Math.atan2(dx, dz), 0);
    return true;
  }

  function attachPickHitbox(entity, options) {
    if (!entity || !root.THREE || typeof entity.setObject3D !== 'function') {
      return null;
    }
    const opts = options || {};
    const radius = Math.max(.001, Number(opts.radius) || .12);
    const height = Math.max(.001, Number(opts.height) || radius * 2);
    const geometry = opts.shape === 'box'
      ? new root.THREE.BoxGeometry(radius * 2, height, radius * 2)
      : new root.THREE.SphereGeometry(radius, 10, 8);
    const material = new root.THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
      visible: false
    });
    const mesh = new root.THREE.Mesh(geometry, material);
    if (opts.position && mesh.position) {
      mesh.position.set(Number(opts.position.x) || 0, Number(opts.position.y) || 0, Number(opts.position.z) || 0);
    }
    entity.setObject3D(opts.name || 'codexr-hitbox', mesh);
    if (entity.classList && opts.raycastClass) {
      entity.classList.add(opts.raycastClass);
    }
    entity.setAttribute?.('data-codexr-interactive', 'true');
    return mesh;
  }
