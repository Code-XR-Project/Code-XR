// == agentFlowRuntime.js | cityScene (assembled per manifest.json; see COMPONENTS.md) ==
  // The `codexr-city` A-Frame component: the agent city chart.
  // City layout and look modeled on babia-boats from BabiaXR
  // (aframe-babia-components, GPL-3.0): folders are nested, elevated plates
  // ("quarters"), files are buildings standing on their deepest plate.
  //
  // The city itself (ground, districts, facades, parapets, rooftops) is the
  // shared one every analysis draws (city/codexrCityRuntime, sharedCity.js);
  // here are the parts only a replayed session needs. One InstancedMesh for
  // every building (per-instance colour and height), one for the plates, one
  // for roof tints. Buildings and plates live on a child entity that alone
  // carries the raycaster class
  // (hover legends); roofs, scaffolds and foundations are decoration.
  //
  // Everything else on the table (workers, effects, overlays) goes through the
  // API a city returns (createCity) and the component exposes:
  //   getBuildingTop(i) -> {x, y, z}   getFootprint(i)
  //   setBuildingHeight(i, h, animate) setBuildingColor(i, hex)
  //   addScaffold(i, options) / removeScaffold(i)   setRoofTint(i, hex|null)
  //   demolish(i)   raise(i, h)   setFoundation(i, on)   setHazard(i, kind|null)
  //   setFadeTarget(i, alpha)  (see-through: a faded building moves from the
  //   opaque mesh to the ghost layer, see seeThrough.js)
  // Instanced buildings have no entity of their own: an intersection carries the
  // index as instanceId.

  var CITY_COMPONENT = 'codexr-city';
  var HAZARD_CAP = 80;

  var NO_KEYS = [];

  /** True when `object` has an own enumerable key, without building the key list. */
  function hasOwnKeys(object) {
    for (var key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) { return true; }
    }
    return false;
  }

  /**
   * Disposes what an object owns (geometries and materials not marked shared)
   * and drops them from its owner's tracked list: an object rebuilt on every
   * refresh (workers, hangar, floors, timeline) must not leak a copy each time (#465).
   */
  function releaseObject(owner, object) {
    if (!object) { return; }
    var gone = new Set();
    object.traverse?.(function (node) {
      (Array.isArray(node.material) ? node.material : [node.material]).forEach(function (material) {
        if (material && !material.userData?.shared) { gone.add(material); }
      });
      // A Sprite shares one geometry with every other sprite in three: never dispose it.
      if (node.geometry && !node.isSprite && !node.geometry.userData?.shared) { gone.add(node.geometry); }
      // Its matrices and colours are buffers of its own.
      if (node.isInstancedMesh) { gone.add(node); }
    });
    gone.forEach(function (resource) { try { resource.dispose?.(); } catch { /* already gone */ } });
    if (owner?.disposables) { owner.disposables = owner.disposables.filter(function (resource) { return !gone.has(resource); }); }
  }

  function disposeTracked(owner) { common().disposeTracked(owner); }

  function buildBuildings(c) {
    var count = Math.max(1, c.files.length);
    c.facadeDetail = { value: state.facadeDetail === false ? 0 : 1 };
    // The look, the walls and the parapets are the shared city's (cityBuildings.js).
    buildCityBuildings(c);
    var mesh = c.buildings;
    mesh.name = 'agentFlowBuildings';
    c.roofs.name = 'agentFlowRoofs';
    c.files.forEach(function (file, index) {
      if (Number.isFinite(file.baseY)) {
        c.baseY[index] = file.baseY;
      } else {
        c.baseY[index] = (c.outside[index] ? 1 : containingDepth(file, c.districts)) * PLATE_STEP;
      }
    });
    buildGhostLayer(c, count);
    buildRooftops(c);
    var el = entity('a-entity', {
      id: 'codexrAgentFlowBuildings',
      class: RAYCAST_CLASS,
      'data-codexr-interactive': 'true',
      'data-codexr-role': 'agent-flow buildings'
    });
    var attach = function () { el.setObject3D('mesh', mesh); };
    c.el.appendChild(el);
    if (el.hasLoaded || typeof el.setObject3D === 'function') { attach(); } else { el.addEventListener('loaded', attach, { once: true }); }
    c.buildingsEl = el;
  }

  function writeBuildingMatrix(c, index) {
    var file = c.files[index];
    var height = c.heights[index];
    var shown = height > 0.0005;
    var sink = c.demolitions[index];
    var w = file.w * FOOTPRINT_FILL;
    var d = file.d * FOOTPRINT_FILL;
    if (sink && shown) {
      // Crumbling: the block shrinks, leans and shakes while it sinks.
      var k = 1 - sink.t * 0.15;
      c.matrix.makeRotationZ(sink.lean * sink.t);
      c.matrix.scale(c.scratch.set(w * k, height, d * k));
      c.matrix.setPosition(file.x + Math.sin(sink.t * 60) * 0.004 * (1 - sink.t), c.baseY[index], file.z);
    } else {
      // A building with function floors is drawn by its floors (cityFloors.js); its own block hides.
      // A ghosted one is drawn whole by the ghost layer, floors or not.
      var ghosted = c.fade[index] < FADE_OPAQUE;
      var solid = shown && (ghosted || !drawnByFloors(c, index));
      c.matrix.makeScale(solid ? w : 0.00001, solid ? height : 0.00001, solid ? d : 0.00001);
      c.matrix.setPosition(file.x, c.baseY[index], file.z);
    }
    if (c.fade[index] < FADE_OPAQUE) {
      c.buildings.setMatrixAt(index, c.zero);
      c.ghosts.setMatrixAt(index, c.matrix);
    } else {
      c.buildings.setMatrixAt(index, c.matrix);
      c.ghosts.setMatrixAt(index, c.zero);
    }
    c.ghostsDirty = true;
    writeFloors(c, index);
    writeRoofMatrix(c, index);
  }

  function writeRoofMatrix(c, index) {
    var height = c.heights[index];
    var shown = height > 0.0005 && !c.hiddenRoofs?.[index] && !c.demolitions[index] && c.fade[index] >= FADE_OPAQUE;
    writeCityRoof(c, index, shown);
    c.roofsDirty = true;
  }

  function markBuildingsDirty(c) {
    c.buildings.instanceMatrix.needsUpdate = true;
    // three caches the bounds the raycaster tests first.
    c.buildings.boundingSphere = null;
    c.buildings.boundingBox = null;
    flushRoofs(c);
    flushGhosts(c);
  }

  function flushRoofs(c) {
    if (!c.roofsDirty) { return; }
    c.roofsDirty = false;
    c.roofs.instanceMatrix.needsUpdate = true;
    if (c.roofs.instanceColor) { c.roofs.instanceColor.needsUpdate = true; }
    c.roofs.boundingSphere = null;
    flushRooftops(c);
  }

  /** A refreshed dataset: more or fewer functions may change how a tower steps in. */
  function refreshLooks(c) {
    c.looks = c.files.map(buildingLook);
    c.looks.forEach(function (look, index) {
      writeFacade(c.facades, index, look, 0, 3, c.facades.array[index * 4 + 3]);
      writeFacade(c.ghostFacades, index, look, 0, 3, c.ghostFacades.array[index * 4 + 3]);
      writeFacade(c.roofFacades, index, look, 0, 0, 0);
    });
  }

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutBack(t) { var s = 1.4; return 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2); }
