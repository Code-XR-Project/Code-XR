// == agentFlowRuntime.js | cityDistricts (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Districts: one terrace per folder (docs/agent-flow/districts.md, #1545) --
  // A parent folder is the ground its subfolders stand on, one step higher
  // each. BabiaXR's code city tells districts apart by that height alone; here
  // height says how deep a folder is and hue says which branch of the tree it
  // is in ("Tree Colors", Tennekes and de Jonge, IEEE TVCG 2014): the colour
  // circle is shared out among the top folders, each part among their
  // subfolders, and so on. The ground stays muted, since the bright colours on
  // the buildings tell what the agent did. A bright kerb closes each terrace
  // and the folder's name runs along its front, as a street name.
  //
  // Pointing at the ground shows the folder's card and lights its boundary;
  // a click pins both. A district is a station of the shared legends
  // ('district:<path>'), so its card, its place and its pin in the room are
  // theirs (legendCards.js, legendLayout.js, sharedTable.js).

  var DISTRICT = {
    prefix: 'district:',
    // The strip of files the analysis does not cover: not a folder, so not a path either.
    outside: 'district::outside',
    kerb: 0.0055,
    // Part of its slice of the circle a branch hands down: the rest keeps cousins apart.
    keepHue: 0.75,
    firstHue: 205,
    baseColor: '#172131',
    outsideColor: '#2f2a3d',
    // Metres above the ground that the lit boundary reaches.
    glowHeight: 0.13,
    // The pointer crosses the ground between two buildings all the time: it has to rest on it.
    dwellMs: 220,
    nameCap: 90,
    nameMax: 0.052,
    nameMin: 0.011,
    dragPx: 6
  };

  function isDistrictStation(station) { return typeof station === 'string' && station.indexOf(DISTRICT.prefix) === 0; }

  // -- Colour ------------------------------------------------------------------

  /** OKLCH to hex: equal lightness looks equally light in every hue, which HSL does not give. */
  function oklchHex(lightness, chroma, hue) {
    var angle = hue * Math.PI / 180;
    var a = chroma * Math.cos(angle);
    var b = chroma * Math.sin(angle);
    var l = Math.pow(lightness + 0.3963377774 * a + 0.2158037573 * b, 3);
    var m = Math.pow(lightness - 0.1055613458 * a - 0.0638541728 * b, 3);
    var s = Math.pow(lightness - 0.0894841775 * a - 1.2914855480 * b, 3);
    var channel = function (value) {
      var v = Math.max(0, Math.min(1, value));
      return hexByte(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
    };
    return '#' + channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)
      + channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)
      + channel(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
  }

  /** Lighter with every level, so the eye climbs from the dark base up; `kerb`, `name` and `glow` are the same hue, brighter. */
  function districtPalette(hue, depth) {
    var level = Math.min(5, Math.max(0, (Number(depth) || 1) - 1));
    var light = 0.33 + 0.055 * level;
    return {
      ground: oklchHex(light, 0.06, hue),
      kerb: oklchHex(Math.min(0.82, light + 0.27), 0.11, hue),
      name: oklchHex(0.93, 0.045, hue),
      glow: oklchHex(0.84, 0.13, hue)
    };
  }

  function inFolder(path, folder) { return path.length > folder.length && path.charAt(folder.length) === '/' && path.indexOf(folder) === 0; }

  /** Neighbours in the list get distant slices: every child is moved about 0.4 of the way round. */
  function spreadOrder(items) {
    var n = items.length;
    if (n < 4) { return items; }
    var step = Math.round(n * 0.4);
    var gcd = function (a, b) { return b ? gcd(b, a % b) : a; };
    while (gcd(n, step) !== 1) { step += 1; }
    return items.map(function (_, i) { return items[(i * step) % n]; });
  }

  /**
   * The folder tree of the districts: one node per district, same order, with
   * its parent (-1 at the top), its name below that parent and its hue.
   */
  function districtTree(districts) {
    var nodes = districts.map(function (district, index) {
      return { index: index, district: district, path: district.path, parent: -1, children: [], size: 1, hue: DISTRICT.firstHue };
    });
    var byPath = new Map(nodes.map(function (node) { return [node.path, node]; }));
    var top = [];
    nodes.forEach(function (node) {
      // A chain of single folders is one district: the nearest ancestor that has one is the parent.
      for (var cut = node.path.lastIndexOf('/'); cut > 0 && node.parent < 0; cut = node.path.lastIndexOf('/', cut - 1)) {
        var above = byPath.get(node.path.slice(0, cut));
        if (above) { node.parent = above.index; }
      }
      (node.parent >= 0 ? nodes[node.parent].children : top).push(node);
      node.name = node.parent >= 0 ? node.path.slice(nodes[node.parent].path.length + 1) : node.path;
    });
    var measure = function (node) {
      node.size = node.children.reduce(function (sum, child) { return sum + measure(child); }, 1);
      return node.size;
    };
    var share = function (children, from, span) {
      var total = children.reduce(function (sum, child) { return sum + child.size; }, 0);
      var sorted = children.slice().sort(function (a, b) { return a.path < b.path ? -1 : 1; });
      var at = from;
      spreadOrder(sorted).forEach(function (child) {
        var slice = span * child.size / total;
        child.hue = (at + slice / 2) % 360;
        // An only child keeps the whole slice: there is no sibling to stay away from.
        var kept = children.length > 1 ? slice * DISTRICT.keepHue : slice;
        share(child.children, at + (slice - kept) / 2, kept);
        at += slice;
      });
    };
    top.forEach(measure);
    share(top, DISTRICT.firstHue - 180 / Math.max(1, top.length), 360);
    return nodes;
  }

  // -- The terraces --------------------------------------------------------------

  /** Everything the ground is made of: { x, z, w, d, y0, y1, color, kerb, station }, the base first. */
  function groundPlates(c, tree) {
    var step = c.plateHeight;
    var base = Math.min(step, 0.014);
    var plates = [{ x: 0, z: 0, w: CITY.width + 0.06, d: CITY.depth + 0.06, y0: -base, y1: 0, color: DISTRICT.baseColor, kerb: '#3b4a63', station: null }];
    tree.slice().sort(function (a, b) { return a.district.depth - b.district.depth; }).forEach(function (node) {
      var district = node.district;
      var palette = districtPalette(node.hue, district.depth);
      // Explicit y: the plate spans [y, y + plateHeight]; else the top of a
      // depth-d terrace is at d * plateHeight.
      var y0 = Number.isFinite(district.y) ? district.y : (district.depth - 1) * step;
      plates.push({ x: district.x, z: district.z, w: district.w, d: district.d, y0: y0, y1: y0 + step, color: palette.ground, kerb: palette.kerb, station: DISTRICT.prefix + district.path });
    });
    var strip = outsideStripRect(c.files, c.outside, c.districts);
    if (strip) {
      plates.push({ x: strip.x, z: strip.z, w: strip.w, d: strip.d, y0: 0, y1: step, color: DISTRICT.outsideColor, kerb: '#8b7fb0', station: DISTRICT.outside });
    }
    return plates;
  }

  /** The kerb: a line of constant width in metres along the top edges, averaged over the pixel so it does not shimmer. */
  function patchGroundMaterial(material) {
    material.onBeforeCompile = function (shader) {
      shader.vertexShader = 'attribute vec3 codexrKerb;\nflat varying vec3 vCxKerb;\nvarying vec4 vCxGround;\nvarying float vCxTop;\n'
        + shader.vertexShader.replace('#include <begin_vertex>', [
          '#include <begin_vertex>',
          '  vec2 cxSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz));',
          '  vCxKerb = codexrKerb;',
          '  vCxGround = vec4(position.xz * cxSize, cxSize * 0.5);',
          '  vCxTop = normal.y;'
        ].join('\n'));
      shader.fragmentShader = 'flat varying vec3 vCxKerb;\nvarying vec4 vCxGround;\nvarying float vCxTop;\n'
        + shader.fragmentShader.replace('#include <color_fragment>', [
          '#include <color_fragment>',
          '  if (vCxTop > 0.5) {',
          '    vec2 cxIn = vCxGround.zw - abs(vCxGround.xy);',
          '    vec2 cxPx = max(fwidth(vCxGround.xy), vec2(1e-5));',
          '    vec2 cxLine = clamp((' + DISTRICT.kerb.toFixed(4) + ' - cxIn) / cxPx + 0.5, 0.0, 1.0);',
          // Thinner than a pixel, a line keeps its share of it.
          '    cxLine *= min(vec2(1.0), ' + DISTRICT.kerb.toFixed(4) + ' / cxPx + 0.35);',
          '    diffuseColor.rgb = mix(diffuseColor.rgb, vCxKerb, max(cxLine.x, cxLine.y));',
          '  } else {',
          '    diffuseColor.rgb = mix(diffuseColor.rgb, vCxKerb, 0.42);',
          '  }'
        ].join('\n'));
    };
    material.customProgramCacheKey = function () { return 'codexr-ground'; };
    return material;
  }

  function buildPlates(c) {
    var T = three();
    c.districtTree = districtTree(c.districts);
    var plates = groundPlates(c, c.districtTree);
    var geometry = track(c, new T.BoxGeometry(1, 1, 1));
    geometry.translate(0, 0.5, 0);
    var kerbs = new Float32Array(plates.length * 3);
    var material = track(c, patchGroundMaterial(new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0.02, flatShading: true })));
    var mesh = new T.InstancedMesh(geometry, material, plates.length);
    plates.forEach(function (plate, index) {
      c.matrix.makeScale(Math.max(0.001, plate.w), Math.max(0.0005, plate.y1 - plate.y0), Math.max(0.001, plate.d));
      c.matrix.setPosition(plate.x, plate.y0, plate.z);
      mesh.setMatrixAt(index, c.matrix);
      mesh.setColorAt(index, c.color.set(plate.color));
      c.color.set(plate.kerb);
      kerbs[index * 3] = c.color.r;
      kerbs[index * 3 + 1] = c.color.g;
      kerbs[index * 3 + 2] = c.color.b;
    });
    geometry.setAttribute('codexrKerb', new T.InstancedBufferAttribute(kerbs, 3));
    mesh.name = 'agentFlowPlates';
    mesh.userData.stations = plates.map(function (plate) { return plate.station; });
    c.plates = mesh;
    c.ground = plates;
  }

  /** The ground answers to the pointer: like the stations, it hangs from the buildings' entity, so a building in front of it wins. */
  function attachPlates(c) {
    var attach = function () { c.buildingsEl.setObject3D('ground', c.plates); };
    if (c.buildingsEl.hasLoaded || typeof c.buildingsEl.setObject3D === 'function') { attach(); } else { c.buildingsEl.addEventListener('loaded', attach, { once: true }); }
  }

  // -- Street names ----------------------------------------------------------------

  function insidePlate(plate, item) {
    return Math.abs(item.x - plate.x) <= plate.w / 2 + 1e-4 && Math.abs(item.z - plate.z) <= plate.d / 2 + 1e-4;
  }

  /** The free ground between a plate's front edge and whatever stands nearest to it. */
  function frontStripOf(plate, items) {
    var edge = plate.z + plate.d / 2;
    return items.reduce(function (free, item) {
      return insidePlate(plate, item) ? Math.min(free, edge - (item.z + item.d / 2)) : free;
    }, plate.d);
  }

  /** What fits of a folder's name in `max` letters: all of it, its last folder, or that one cut. */
  function nameThatFits(name, max) {
    if (name.length <= max) { return name; }
    var last = name.split('/').pop();
    if (last.length <= max) { return last; }
    return max >= 5 ? last.slice(0, max - 2) + '..' : '';
  }

  /** The names to write and where: { value, x, y, z, height, color }. */
  function streetNames(c) {
    var names = [];
    c.ground.forEach(function (plate) {
      if (!plate.station) { return; }
      var node = c.districtTree.find(function (entry) { return DISTRICT.prefix + entry.path === plate.station; });
      var children = node ? node.children.map(function (child) { return child.district; }) : [];
      var free = frontStripOf(plate, c.files.concat(children)) - DISTRICT.kerb;
      var height = Math.min(DISTRICT.nameMax, free * 0.62);
      if (height < DISTRICT.nameMin) { return; }
      var margin = 0.018;
      var value = nameThatFits(node ? node.name : 'outside the analysis', Math.floor((plate.w - margin * 2) / (height * NAME_LETTER)));
      if (!value) { return; }
      names.push({
        value: value, height: height, area: plate.w * plate.d,
        x: plate.x - plate.w / 2 + margin, y: plate.y1 + 0.0015, z: plate.z + plate.d / 2 - DISTRICT.kerb - free / 2,
        color: node ? districtPalette(node.hue, node.district.depth).name : '#d6cff0'
      });
    });
    return names.sort(function (a, b) { return b.area - a.area; }).slice(0, DISTRICT.nameCap);
  }

  // Width of a letter over the height of a capital, in the scene's font.
  var NAME_LETTER = 0.8;

  function buildStreetNames(c) {
    var names = streetNames(c);
    if (!names.length) { return; }
    // One draw call for all of them (textBatch.js), and nothing the label placer has to go round.
    var el = entity('a-entity', { id: 'codexrAgentFlowStreetNames', 'codexr-text-batch': '', 'data-codexr-role': 'agent-flow street names' });
    if (el.object3D) { el.object3D.userData.codexrLabelIgnore = true; }
    names.forEach(function (name) {
      var wrap = name.value.length + 2;
      var node = text(name.value, name.x + ' ' + name.y + ' ' + name.z, wrap * name.height * NAME_LETTER, name.color, 'left', wrap);
      node.setAttribute('rotation', '-90 0 0');
      el.appendChild(node);
    });
    c.el.appendChild(el);
    c.streetNamesEl = el;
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
