// == agentFlowRuntime.js | highlightBoxes (assembled per manifest.json; see COMPONENTS.md) ==
  // #541 (O38): what "Show in scene" (analysis-table sceneHighlight.js) needs
  // from the city: the buildings it can outline (path and function floors)
  // and the world box of one building or of one of its floors. The matching
  // of the host's paths and the outlines themselves live in sceneHighlight.js;
  // this side only reads the city, it never paints it.

  /** The city's buildings: index, path relative to the analysed root, function floor names. */
  function highlightEntitiesOf(v) {
    if (!v?.files) { return []; }
    return v.files.map(function (file, index) {
      return {
        index: index,
        path: String(file?.path || ''),
        deleted: !!file?.deleted,
        functions: (file?.floors || []).map(function (floor, floorIndex) {
          return { name: String(floor?.name || ''), floor: floorIndex, gone: Number(floor?.diedStep) >= 0 };
        })
      };
    }).filter(function (entry) { return entry.path !== ''; });
  }

  /**
   * World box `{ min, max }` of building `index` (or of its floor `floor`
   * when that floor stands), or null when it stands nowhere (not built yet,
   * demolished). City-local coordinates go through the city's world matrix.
   */
  function highlightBoxOf(v, index, floor) {
    var T = three();
    var file = v?.files?.[index];
    if (!T || !file || !v.city) { return null; }
    var base = v.city.getBuildingBase(index);
    var foot = v.city.getFootprint(index);
    var height = placesOf(v) ? foot.w : Math.max(v.heights?.[index] || 0, v.heightAnims?.[index]?.to || 0);
    var y0 = base.y;
    // Opened by the accordion, it reaches higher than its height says.
    var y1 = height > 0 ? accordionTopY(v, index) ?? base.y + height : base.y;
    if (Number.isInteger(floor) && floor >= 0 && !placesOf(v)) {
      var rect = standingFloorRects(v, index).filter(function (entry) { return entry.floor === floor; })[0];
      if (!rect) { return null; }
      y0 = rect.y0;
      y1 = rect.y1;
    }
    if (!(y1 - y0 > 0.0005) || !(foot.w > 0) || !(foot.d > 0)) { return null; }
    var box = new T.Box3(
      new T.Vector3(base.x - foot.w / 2, y0, base.z - foot.d / 2),
      new T.Vector3(base.x + foot.w / 2, y1, base.z + foot.d / 2)
    );
    var object = v.cityEl?.object3D;
    if (object?.matrixWorld && typeof box.applyMatrix4 === 'function') {
      object.updateMatrixWorld?.(true);
      box.applyMatrix4(object.matrixWorld);
    }
    return { min: { x: box.min.x, y: box.min.y, z: box.min.z }, max: { x: box.max.x, y: box.max.y, z: box.max.z } };
  }
