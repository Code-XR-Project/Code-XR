// == agentFlowRuntime.js | mcpSky (assembled per manifest.json; see COMPONENTS.md) ==
  // The MCP servers the agent had loaded, as planets in the sky behind the
  // city (docs/agent-flow/mcp-planets.md). A planet rises once its server is
  // loaded (dataset `since`); while a worker runs an `mcp` step its UFO flies
  // to a relay point under the planet, raises a satellite dish (the `mcp`
  // skin) and opens a telecommunication link: signal rings climb from the
  // dish to the planet, the planet answers with a pulse and data packets
  // fall back down. Which planets stand and which links are open is a pure
  // function of the playhead (syncMcpSky); the waves themselves are transient.

  var MCP_SKY = {
    // Behind the city's back edge (CITY.depth / 2 = 1.175), seen past the roofs.
    z: -1.55,
    // Half the name plate's height (planetNameplate): a pinned card stands just over it.
    plateHalf: 0.05,
    // How far the name plates stand in front of the planets' plane (toward the city).
    plateForward: 0.17,
    span: 4.3,
    // The radius of the largest body (Jupiter); the others scale by their spec.
    slot: 0.15,
    // Alternate planets sit a little higher and lower: a row reads as a sky, not a shelf.
    wave: 0.07,
    // Where a calling UFO hovers: under its planet, over the back of the city.
    relayZ: -0.82,
    relayRise: 0.08,
    relaySide: 0.32,
    rings: 4,
    packets: 3,
    linkPoints: 20
  };

  /** Table-local centre of the n-th of `count` planets. */
  function planetSpot(v, index, count) {
    var n = Math.max(1, count);
    var span = Math.min(MCP_SKY.span, 0.9 * (n - 1));
    var x = n === 1 ? 0 : -span / 2 + (span * index) / (n - 1);
    var y = planetAltitude(v) + (index % 2 ? -MCP_SKY.wave : MCP_SKY.wave) * (n > 1 ? 1 : 0);
    return { x: x, y: y, z: MCP_SKY.z };
  }

  /** Where a worker hovers while it calls the server `serverIndex` (table-local). */
  function mcpRelaySpot(v, serverIndex, actorIndex) {
    var servers = v.dataset?.mcpServers || [];
    if (!(serverIndex >= 0 && serverIndex < servers.length)) { return null; }
    var planet = planetSpot(v, serverIndex, servers.length);
    var slot = slotOffset(actorIndex);
    return {
      // Off to the planet's left: the link climbs diagonally and the step
      // label floating over the UFO does not cover it.
      x: planet.x - MCP_SKY.relaySide + slot.x * 2,
      y: cruiseAltitude(v, actorIndex) + MCP_SKY.relayRise,
      z: MCP_SKY.relayZ + slot.z * 2,
      ground: null,
      planet: serverIndex
    };
  }

  function buildMcpSky(v) {
    var servers = v.dataset?.mcpServers || [];
    v.mcpSky = null;
    if (!servers.length) { return; }
    var T = three();
    var group = new T.Group();
    group.name = 'agentFlowMcpSky';
    var hits = new T.Group();
    hits.name = 'agentFlowPlanetHits';
    var planets = servers.map(function (server, index) {
      var pick = planetForIndex(index);
      var model = buildPlanet(v, pick.body, MCP_SKY.slot, pick.variant);
      var spot = planetSpot(v, index, servers.length);
      model.group.position.set(spot.x, spot.y, spot.z);
      model.group.scale.setScalar(0.001);
      model.group.visible = false;
      group.add(model.group);
      // The pulse a planet answers a call with: a ring around it, facing the city.
      var halo = new T.Mesh(sharedRingGeometry(v), track(v, new T.MeshBasicMaterial({
        color: COLORS.mcp, transparent: true, opacity: 0, depthWrite: false, side: T.DoubleSide, blending: T.AdditiveBlending
      })));
      halo.position.copy(model.group.position);
      // The shared ring lies flat: stand it up to face the city.
      halo.rotation.x = Math.PI / 2;
      halo.visible = false;
      group.add(halo);
      // In front of every body (the largest is MCP_SKY.slot): a long name
      // wider than the gap between two planets would otherwise slip behind
      // its neighbour's sphere, a cover too thin for the placer's samples.
      var plateHome = { x: spot.x, y: spot.y + model.radius * 1.45 + 0.05, z: spot.z + MCP_SKY.plateForward };
      var label = planetNameplate(server, plateHome.x + ' ' + plateHome.y + ' ' + plateHome.z);
      setNodeVisible(label, false);
      v.rootEl.appendChild(label);
      var hit = new T.Mesh(sharedGeometry(v, 'planetHit', function () { return new T.SphereGeometry(1, 12, 8); }),
        track(v, new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false })));
      hit.name = 'agentFlowStation';
      hit.userData.station = 'planet:' + index;
      hit.scale.setScalar(Math.max(model.reach, MCP_SKY.slot * 0.8) * 1.1);
      hit.position.set(spot.x, spot.y, spot.z);
      hit.visible = false;
      hits.add(hit);
      return { server: server, model: model, spot: spot, halo: halo, label: label, plateHome: plateHome, hit: hit, shown: false, grow: 0, pulse: 0, linked: false };
    });
    v.group.add(group);
    var attach = function () { v.buildingsEl?.setObject3D?.('planets', hits); };
    if (v.buildingsEl?.hasLoaded || typeof v.buildingsEl?.setObject3D === 'function') { attach(); } else { v.buildingsEl?.addEventListener?.('loaded', attach, { once: true }); }
    v.mcpSky = { group: group, hits: hits, planets: planets, links: {}, signature: mcpSkySignature(v) };
  }

  /**
   * The name plate above a planet: which MCP server it is, on a dark card
   * with the MCP colour down its side, so it reads against any planet.
   */
  function planetNameplate(server, position) {
    var name = compact(server.label, 22);
    // a-text sizes glyphs by width / wrap-count: a fixed cell keeps every plate's type the same size.
    var cell = 0.034;
    var width = Math.max(0.24, 0.0205 * name.length + 0.12);
    var plate = entity('a-entity', { position: position, class: 'agentFlowPlanetName' });
    plate.appendChild(entity('a-plane', { width: width, height: 0.1, material: 'color: #1e293b; shader: flat; transparent: true; opacity: 0.92' }));
    plate.appendChild(entity('a-plane', { width: 0.014, height: 0.1, position: (-width / 2 + 0.007) + ' 0 0.001', material: 'color: ' + COLORS.mcp + '; shader: flat' }));
    plate.appendChild(text('MCP SERVER', (-width / 2 + 0.03) + ' 0.03 0.002', cell * 0.55 * 24, COLORS.mcp, 'left', 24));
    plate.appendChild(text(name, (-width / 2 + 0.03) + ' -0.014 0.002', cell * 24, '#f1f5f9', 'left', 24));
    plate.plateWidth = width;
    return plate;
  }

  /** What the sky was built from: a live update that changes it rebuilds it. */
  function mcpSkySignature(v) {
    return (v.dataset?.mcpServers || []).map(function (server) { return server.name + '@' + server.since; }).join('|')
      + '#' + Math.round(planetAltitude(v) * 1000);
  }

  function destroyMcpSky(v) {
    var sky = v?.mcpSky;
    if (!sky) { return; }
    Object.keys(sky.links).forEach(function (key) { dropMcpLink(sky, key); });
    sky.planets.forEach(function (planet, index) {
      forgetLabel(v, 'planet-plate:' + index);
      planet.label?.parentNode?.removeChild?.(planet.label);
    });
    v.buildingsEl?.removeObject3D?.('planets');
    v.group?.remove(sky.group);
    releaseObject(v, sky.group);
    v.mcpSky = null;
  }

  /** Rebuilds the sky when the servers (or the skyline they float over) changed. */
  function refreshMcpSky(v) {
    var servers = v.dataset?.mcpServers || [];
    if (!v.mcpSky && !servers.length) { return; }
    if (v.mcpSky && v.mcpSky.signature === mcpSkySignature(v)) {
      // Same servers, newer counts: a live session keeps calling them (#604).
      v.mcpSky.planets.forEach(function (planet, index) { planet.server = servers[index] || planet.server; });
      return;
    }
    destroyMcpSky(v);
    buildMcpSky(v);
  }

  /**
   * The sky at the playhead: a planet stands from its server's `since` step
   * on, and a worker whose current step calls a server is linked to its
   * planet (the link opens when it arrives at the relay point).
   */
  function syncMcpSky(v, workers) {
    var sky = v.mcpSky;
    if (!sky) { return; }
    var at = v.cityState?.stepIndex ?? -1;
    sky.planets.forEach(function (planet) {
      var shown = planet.server.since <= Math.max(0, at) || planet.server.since === 0;
      if (shown !== planet.shown) {
        planet.shown = shown;
        planet.grow = shown && state.motion ? 0 : (shown ? 1 : 0);
      }
      planet.hit.visible = shown;
      setNodeVisible(planet.label, shown);
    });
    var live = {};
    (workers || []).forEach(function (info) {
      var step = info.step;
      if (!info.present || !info.active || !step || step.kind !== 'mcp' || step.mcp === null || !sky.planets[step.mcp]) { return; }
      live[info.actor] = step.mcp;
    });
    Object.keys(sky.links).forEach(function (key) {
      if (live[key] !== sky.links[key].planet) { dropMcpLink(sky, key); }
    });
    Object.keys(live).forEach(function (key) {
      if (!sky.links[key]) { sky.links[key] = createMcpLink(v, Number(key), live[key]); }
    });
    sky.planets.forEach(function (planet, index) {
      planet.linked = Object.keys(sky.links).some(function (key) { return sky.links[key].planet === index; });
    });
  }

  function createMcpLink(v, actorIndex, planetIndex) {
    var T = three();
    var sky = v.mcpSky;
    var group = new T.Group();
    group.name = 'agentFlowMcpLink-' + actorIndex;
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(new Array(MCP_SKY.linkPoints * 3).fill(0), 3));
    var lineMaterial = new T.LineDashedMaterial({ color: COLORS.mcp, dashSize: 0.03, gapSize: 0.018, transparent: true, opacity: 0, depthWrite: false });
    var line = new T.Line(geometry, lineMaterial);
    line.frustumCulled = false;
    group.add(line);
    // Signal rings climbing to the planet: thin hoops that open up as they rise.
    var ringGeometry = sharedGeometry(v, 'mcpWave', function () { return new T.TorusGeometry(1, 0.1, 6, 32); });
    var rings = [];
    for (var i = 0; i < MCP_SKY.rings; i += 1) {
      var ring = new T.Mesh(ringGeometry, new T.MeshBasicMaterial({ color: COLORS.mcp, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending }));
      ring.frustumCulled = false;
      group.add(ring);
      rings.push(ring);
    }
    // The answer: small data cubes falling back down to the dish.
    var packetGeometry = sharedGeometry(v, 'mcpPacket', function () { return new T.BoxGeometry(0.014, 0.014, 0.014); });
    var packets = [];
    for (var p = 0; p < MCP_SKY.packets; p += 1) {
      var packet = new T.Mesh(packetGeometry, new T.MeshBasicMaterial({ color: '#f5d0fe', transparent: true, opacity: 0 }));
      packet.frustumCulled = false;
      group.add(packet);
      packets.push(packet);
    }
    sky.group.add(group);
    return { actor: actorIndex, planet: planetIndex, group: group, line: line, rings: rings, packets: packets, open: 0, curve: null, phase: 0 };
  }

  function dropMcpLink(sky, key) {
    var link = sky.links[key];
    if (!link) { return; }
    sky.group.remove(link.group);
    link.line.geometry.dispose();
    link.line.material.dispose();
    link.rings.forEach(function (ring) { ring.material.dispose(); });
    link.packets.forEach(function (packet) { packet.material.dispose(); });
    delete sky.links[key];
  }

  /** The link's arc: from the dish on the UFO, bowing up and back to the planet's near side. */
  function mcpLinkCurve(from, planet) {
    var to = { x: planet.spot.x, y: planet.spot.y - planet.model.radius * 0.6, z: planet.spot.z + planet.model.radius * 0.6 };
    var start = { x: from.x, y: from.y + 0.028, z: from.z };
    var control = { x: (start.x + to.x) / 2, y: Math.max(start.y, to.y) + 0.05, z: (start.z + to.z) / 2 + 0.12 };
    return { from: start, control: control, to: to };
  }

  function tickMcpSky(v, dt, timeMs, camera) {
    var sky = v.mcpSky;
    if (!sky) { return; }
    sky.planets.forEach(function (planet, index) {
      planet.model.tick(timeMs);
      var target = planet.shown ? 1 : 0;
      if (planet.grow !== target) {
        planet.grow = state.motion ? approach(planet.grow, target, dt / 700) : target;
      }
      var visible = planet.grow > 0.001;
      planet.model.group.visible = visible;
      // A linked planet leans in a little, answering.
      var answer = planet.linked && state.motion ? 1 + 0.04 * Math.sin(timeMs / 180) : 1;
      planet.model.group.scale.setScalar(Math.max(0.001, easeOutBack(planet.grow)) * answer);
      if (planet.label.object3D?.visible) {
        // Its home over the planet; the placer (#611) moves it off a planet or card in front.
        placeLabel(v, 'planet-plate:' + index, planet.label, {
          width: planet.label.plateWidth || 0.3, height: MCP_SKY.plateHalf * 2, priority: LABEL_PRIORITY.planetPlate
        }, planet.plateHome);
        faceYaw(planet.label, camera);
      }
      tickPlanetHalo(planet, dt, timeMs);
    });
    // for-in, not Object.keys: no key array per frame (same order for a plain object).
    for (var key in sky.links) {
      if (Object.prototype.hasOwnProperty.call(sky.links, key)) { tickMcpLink(v, sky.links[key], dt, timeMs); }
    }
  }

  /** The planet's answer: a ring that swells out of it while a call is open. */
  function tickPlanetHalo(planet, dt, timeMs) {
    var halo = planet.halo;
    if (!planet.linked || !planet.shown) {
      halo.visible = false;
      return;
    }
    halo.visible = true;
    var cycle = state.motion ? (timeMs % 1200) / 1200 : 0.5;
    var radius = planet.model.reach * (1.05 + cycle * 0.9);
    halo.scale.set(radius, radius, radius);
    halo.material.opacity = 0.75 * (1 - cycle);
  }

  function tickMcpLink(v, link, dt, timeMs) {
    var worker = v.workers?.[link.actor];
    var planet = v.mcpSky.planets[link.planet];
    if (!worker?.group.visible || !planet) { link.group.visible = false; return; }
    // The link opens once the UFO has reached its relay point, not mid-flight.
    var arrived = !worker.hop && !worker.route;
    link.open = approach(link.open, arrived ? 1 : 0, dt / (state.motion ? 260 : 1));
    link.group.visible = link.open > 0.01;
    if (!link.group.visible) { return; }
    var curve = mcpLinkCurve(worker.group.position, planet);
    link.curve = curve;
    var positions = link.line.geometry.attributes.position;
    for (var i = 0; i < MCP_SKY.linkPoints; i += 1) {
      var point = bezierPoint(curve.from, curve.control, curve.to, i / (MCP_SKY.linkPoints - 1));
      positions.setXYZ(i, point.x, point.y, point.z);
    }
    positions.needsUpdate = true;
    link.line.computeLineDistances();
    link.line.material.opacity = 0.95 * link.open;
    var T = three();
    var motion = state.motion;
    var ahead3 = mcpAimScratch || (mcpAimScratch = new T.Vector3());
    link.rings.forEach(function (ring, i) {
      // Upward: request waves, evenly spread, each widening as it travels.
      var t = motion ? ((timeMs / 1400) + i / link.rings.length) % 1 : (i + 0.5) / link.rings.length;
      var at = bezierPoint(curve.from, curve.control, curve.to, t);
      var ahead = bezierPoint(curve.from, curve.control, curve.to, Math.min(1, t + 0.02));
      ring.position.set(at.x, at.y, at.z);
      ring.lookAt(ring.parent.localToWorld(ahead3.set(ahead.x, ahead.y, ahead.z)));
      var size = 0.014 + t * 0.05;
      ring.scale.set(size, size, size);
      ring.material.opacity = link.open * 0.85 * Math.sin(Math.PI * t);
    });
    link.packets.forEach(function (packet, i) {
      // Downward: the server's answer, offset half a beat from the waves.
      var t = motion ? ((timeMs / 1100) + 0.5 + i / link.packets.length) % 1 : (i + 0.5) / link.packets.length;
      var at = bezierPoint(curve.to, curve.control, curve.from, t);
      packet.position.set(at.x, at.y, at.z);
      packet.rotation.set(timeMs / 300, timeMs / 410, 0);
      packet.material.opacity = link.open * Math.sin(Math.PI * t);
    });
    aimMcpDish(worker, planet);
  }

  /** Points the dish of the worker's `mcp` outfit at the planet it calls. */
  function aimMcpDish(worker, planet) {
    var outfit = worker.skin?.outfits?.mcp;
    var pivot = outfit?.group?.userData?.aim;
    if (!pivot || !outfit.group.visible) { return; }
    var T = three();
    var target = planet.model.group.getWorldPosition(mcpAimScratch || (mcpAimScratch = new T.Vector3()));
    pivot.lookAt(target);
  }

  // Scratch for the per-frame aims above (lookAt copies it): no Vector3 per ring per frame.
  var mcpAimScratch = null;

  /** The `mcp` skin: a satellite dish on a mast with a feed horn and a blinking tip. */
  function buildMcpOutfit(v, group, dark) {
    var T = three();
    var mast = new T.Mesh(track(v, new T.CylinderGeometry(0.0013, 0.0016, 0.018, 6)), dark);
    mast.position.y = 0.024;
    var pivot = new T.Group();
    pivot.position.y = 0.034;
    // The dish opens along +z, the axis lookAt turns onto the planet.
    var dish = new T.Mesh(track(v, new T.SphereGeometry(0.017, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2.8)), skinMaterial(v, '#f8fafc', { side: T.DoubleSide, metalness: 0.45, roughness: 0.3 }));
    dish.rotation.x = -Math.PI / 2;
    dish.position.z = 0.0135;
    var feedMaterial = track(v, new T.MeshBasicMaterial({ color: COLORS.mcp, transparent: true, opacity: 1 }));
    var feedArm = new T.Mesh(track(v, new T.CylinderGeometry(0.0008, 0.0008, 0.016, 5)), dark);
    feedArm.rotation.x = Math.PI / 2;
    feedArm.position.z = 0.008;
    var feed = new T.Mesh(track(v, new T.SphereGeometry(0.003, 8, 6)), feedMaterial);
    feed.position.z = 0.0165;
    pivot.add(dish, feedArm, feed);
    var hinge = new T.Mesh(track(v, new T.SphereGeometry(0.0022, 8, 6)), dark);
    hinge.position.y = 0.034;
    group.add(mast, hinge, pivot);
    group.userData.aim = pivot;
    group.userData.tint = [feedMaterial];
    // Until a link aims it, the dish looks up and back, where the planets are.
    pivot.rotation.x = -0.9;
    return function (timeMs) { feedMaterial.opacity = state.motion ? 0.5 + 0.5 * Math.abs(Math.sin(timeMs / 160)) : 1; };
  }

  // -- Legends of the planets -----------------------------------------------

  function isPlanetStation(station) { return typeof station === 'string' && station.indexOf('planet:') === 0; }

  function planetOfStation(v, station) {
    var index = Number(String(station).slice('planet:'.length));
    return v.mcpSky?.planets?.[index] || null;
  }

  function planetAnchor(v, station) {
    var planet = planetOfStation(v, station);
    if (!planet) { return { x: 0, y: planetAltitude(v), z: MCP_SKY.z }; }
    return { x: planet.spot.x, y: planet.spot.y - planet.model.reach, z: planet.spot.z };
  }

  /** Where a planet's card stands: just over its name plate (the card's bottom edge). */
  function planetCardSpot(v, station) {
    var planet = planetOfStation(v, station);
    if (!planet) { return null; }
    return { x: planet.spot.x, y: planet.spot.y + planet.model.radius * 1.45 + 0.05 + MCP_SKY.plateHalf + 0.04, z: planet.spot.z };
  }

  /** A planet's card: the server, its body, and its calls up to the playhead. */
  function planetCardModel(v, station, pinned) {
    var planet = planetOfStation(v, station);
    if (!planet) { return { title: 'MCP server', subtitle: '', accentColor: COLORS.mcp, rows: [] }; }
    var server = planet.server;
    var at = v.cityState?.stepIndex ?? -1;
    var calls = 0;
    var tools = [];
    var last = null;
    var callers = {};
    for (var i = 0; i <= at && i < v.timeline.count; i += 1) {
      var step = v.timeline.steps[i];
      if (step.kind !== 'mcp' || step.mcp !== server.index) { continue; }
      calls += 1;
      last = step;
      callers[step.actor] = true;
      if (step.mcpTool && tools.indexOf(step.mcpTool) < 0) { tools.push(step.mcpTool); }
    }
    var body = PLANET_SPECS[planet.model.body]?.label || planet.model.body;
    var parts = [pinned ? 'Pinned' : '', 'MCP server on ' + body, planet.linked ? 'calling now' : ''];
    return {
      title: compact(server.label, 30),
      subtitle: parts.filter(Boolean).join(' - '),
      accentColor: COLORS.mcp,
      rows: [
        // Up to the playhead, out of the whole session (never fewer than the timeline already shows).
        { label: 'Calls', value: calls + ' of ' + Math.max(calls, server.calls) },
        { label: 'Tools used', value: String(tools.length) },
        { label: 'Last tool', value: last ? compact(last.mcpTool || last.title, 16) : '-' },
        { label: 'Agents', value: String(Object.keys(callers).length) },
        { label: 'Loaded', value: server.since > 0 ? 'step ' + server.since : 'from the start' },
        { label: 'Server', value: compact(server.name, 16) }
      ]
    };
  }

  /** Test hook: the sky as plain data. */
  function mcpSkySnapshot(v) {
    var sky = v?.mcpSky;
    if (!sky) { return { planets: [], links: [] }; }
    return {
      planets: sky.planets.map(function (planet) {
        return { name: planet.server.name, body: planet.model.body, shown: planet.shown, linked: planet.linked, at: [round4(planet.spot.x), round4(planet.spot.y), round4(planet.spot.z)] };
      }),
      links: Object.keys(sky.links).map(function (key) { return { actor: Number(key), planet: sky.links[key].planet }; })
    };
  }
