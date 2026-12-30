// == agentFlowRuntime.js | cityDistricts (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Districts: one terrace per folder (docs/agent-flow/districts.md, #1545) --
  // The ground, its colours and the street names are the shared city's
  // (city/codexrCityRuntime/cityGround.js).
  //
  // Pointing at the ground shows the folder's card and lights its boundary;
  // a click pins both. A district is a station of the shared legends
  // ('district:<path>'), so its card, its place and its pin in the room are
  // theirs (legendCards.js, legendLayout.js, sharedTable.js).

  var DISTRICT = Object.assign({
    // Metres above the ground that the lit boundary reaches.
    glowHeight: 0.13,
    // The pointer crosses the ground between two buildings all the time: it has to rest on it.
    dwellMs: 220,
    dragPx: 6
  }, CITY_DISTRICT);

  function isDistrictStation(station) { return typeof station === 'string' && station.indexOf(DISTRICT.prefix) === 0; }

  /** The ground answers to the pointer: like the stations, it hangs from the buildings' entity, so a building in front of it wins. */
  function attachPlates(c) {
    c.plates.name = 'agentFlowPlates';
    var attach = function () { c.buildingsEl.setObject3D('ground', c.plates); };
    if (c.buildingsEl.hasLoaded || typeof c.buildingsEl.setObject3D === 'function') { attach(); } else { c.buildingsEl.addEventListener('loaded', attach, { once: true }); }
  }

  function buildStreetNames(c) {
    c.streetNamesEl = createStreetNames(c, { id: 'codexrAgentFlowStreetNames', 'data-codexr-role': 'agent-flow street names' });
    if (c.streetNamesEl) { c.el.appendChild(c.streetNamesEl); }
  }

  // -- Pointing at a district --------------------------------------------------------

  /** The ground plate a station stands for, or null. */
  function districtPlate(v, station) {
    return isDistrictStation(station) && (v?.city?.state?.ground || []).find(function (plate) { return plate.station === station; }) || null;
  }

  /** The files of a district, subfolders included. */
  function districtFiles(v, station) {
    var path = station.slice(DISTRICT.prefix.length);
    var indexes = [];
    v.files.forEach(function (file, index) {
      if (station === DISTRICT.outside ? v.outside[index] : (!v.outside[index] && inFolder(file.path, path))) { indexes.push(index); }
    });
    return indexes;
  }

  /** Where the leader lands: the middle of the front kerb, beside the name. */
  function districtAnchor(v, station) {
    var plate = districtPlate(v, station);
    return plate ? { x: plate.x, y: plate.y1, z: plate.z + plate.d / 2 } : { x: 0, y: 0, z: 0 };
  }

  /** Where the card stands: over the middle of the district, above its highest roof. */
  function districtRoof(v, station) {
    var plate = districtPlate(v, station);
    if (!plate) { return null; }
    var top = districtFiles(v, station).reduce(function (max, index) { return Math.max(max, roofPoint(v, index).y); }, plate.y1);
    return { x: plate.x, y: top, z: plate.z };
  }

  /** The numbers of a district at the playhead. */
  function districtTotals(v, station) {
    var totals = { files: 0, loc: 0, reads: 0, writes: 0, touched: 0 };
    districtFiles(v, station).forEach(function (index) {
      var fileState = v.cityState?.files[index];
      if (!fileState || !fileState.visible || fileState.deleted) { return; }
      totals.files += 1;
      totals.loc += historicLoc(v.files[index], fileState) || 0;
      totals.reads += fileState.touches.reads;
      totals.writes += fileState.touches.writes;
      if (fileState.touches.reads + fileState.touches.writes > 0) { totals.touched += 1; }
    });
    return totals;
  }

  /** The end of a path is what tells two folders apart: a long one loses its start. */
  function pathTail(path, max) { return path.length > max ? '..' + path.slice(2 - max) : path; }

  function districtCardModel(v, station, pinned) {
    var totals = districtTotals(v, station);
    var tree = v.city?.state?.districtTree || [];
    var node = tree.find(function (entry) { return DISTRICT.prefix + entry.path === station; });
    var rows = [
      { label: 'Files', value: String(totals.files) },
      { label: 'Lines', value: String(totals.loc) },
      { label: 'Reads', value: String(totals.reads) },
      { label: 'Writes', value: String(totals.writes) },
      { label: 'Touched', value: totals.touched + ' / ' + totals.files }
    ];
    if (!node) {
      return { title: 'Outside the analysis', subtitle: (pinned ? 'Pinned  ' : '') + 'files the analysis does not cover', accentColor: '#a78bfa', rows: rows };
    }
    var levels = tree.reduce(function (max, entry) { return Math.max(max, entry.district.depth); }, 1);
    var parent = node.parent >= 0 ? tree[node.parent].path.split('/').pop() : v.dataset.rootName || '(root)';
    return {
      title: node.name,
      subtitle: (pinned ? 'Pinned  ' : '') + pathTail(node.path, 40),
      accentColor: districtPalette(node.hue, node.district.depth).glow,
      rows: [
        { label: 'Level', value: node.district.depth + ' of ' + levels },
        { label: 'Inside', value: compact(parent, 16) },
        { label: 'Subfolders', value: String(node.size - 1) }
      ].concat(rows)
    };
  }

  /** A low wall of light round the district, fading upwards: seen between the buildings, where a line on the ground is not. */
  function glowGeometry(v) {
    if (v.districtGlowGeometry) { return v.districtGlowGeometry; }
    var T = three();
    var geometry = track(v, new T.CylinderGeometry(Math.SQRT1_2, Math.SQRT1_2, 1, 4, 1, true));
    geometry.rotateY(Math.PI / 4);
    geometry.translate(0, 0.5, 0);
    var position = geometry.attributes.position;
    var colors = [];
    for (var i = 0; i < position.count; i += 1) { colors.push(1, 1, 1, position.getY(i) > 0.5 ? 0 : 0.85); }
    geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 4));
    v.districtGlowGeometry = geometry;
    return geometry;
  }

  /** Lights the boundary of the district a legend shows ('hover' or 'pinned'), or puts it out. */
  function markDistrict(v, role, station) {
    var plate = districtPlate(v, station);
    var glows = v.districtGlows || (v.districtGlows = {});
    if (!plate) {
      if (glows[role]) { glows[role].visible = false; }
      return;
    }
    var T = three();
    if (!glows[role]) {
      glows[role] = new T.Mesh(glowGeometry(v), track(v, new T.MeshBasicMaterial({
        vertexColors: true, transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true
      })));
      glows[role].name = 'agentFlowDistrictGlow-' + role;
      glows[role].userData.codexrLabelIgnore = true;
      v.group.add(glows[role]);
    }
    var glow = glows[role];
    var pad = role === 'pinned' ? 0.004 : 0.002;
    glow.material.color.set(plate.station === DISTRICT.outside ? '#a78bfa' : plate.kerb);
    glow.position.set(plate.x, plate.y0, plate.z);
    glow.scale.set(plate.w + pad, DISTRICT.glowHeight, plate.d + pad);
    glow.visible = true;
  }

  /** The station under the pointer once it has rested on it: buildings and stations at once, the ground after a moment. */
  function restedStation(v, station, timeMs) {
    if (!isDistrictStation(station)) { v.groundRest = null; return station; }
    if (v.hoverStation === station) { return station; }
    if (v.groundRest?.station !== station) { v.groundRest = { station: station, at: timeMs }; }
    return timeMs - v.groundRest.at >= DISTRICT.dwellMs ? station : null;
  }

  /**
   * Whether the click now being handled ends a drag of the page: looking
   * round with the mouse starts and ends on the ground, and must not pin it.
   */
  function bindGroundDrag(v) {
    var press = null;
    var on = [
      ['pointerdown', function (event) { press = { x: event.clientX, y: event.clientY, moved: false }; }],
      ['pointermove', function (event) {
        if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > DISTRICT.dragPx) { press.moved = true; }
      }],
      // The cursor's click comes right after the release.
      ['pointerup', function () { var ended = press; setTimeout(function () { if (press === ended) { press = null; } }, 60); }]
    ];
    on.forEach(function (entry) { root.addEventListener?.(entry[0], entry[1], true); });
    v.draggedGround = function () { return !!press?.moved; };
    v.unbindGroundDrag = function () { on.forEach(function (entry) { root.removeEventListener?.(entry[0], entry[1], true); }); };
  }
