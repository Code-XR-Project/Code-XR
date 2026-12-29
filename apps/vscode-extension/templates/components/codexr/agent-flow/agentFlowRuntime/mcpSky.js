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

  // Only the servers the agent calls get a planet (#1112): with thirty
  // connectors loaded, a planet per server piled thirty bodies and plates
  // into one band. A planet now rises at its server's first call; the
  // servers that are loaded but not called (yet) fold into one small idle
  // cluster at the end of the row, with a single plate and a card that
  // lists them. Slots go to the servers called anywhere in the session, in
  // order of first call, so a planet keeps its place while the session plays.
  var MCP_ROW = {
    // Planets per row; more called servers wrap into a higher row behind.
    perRow: 7,
    rowRise: 0.42,
    rowBack: 0.3,
    // The idle cluster: a few small moons huddled together.
    idleBodies: [['moon', 0.5, 0, 0, 0], ['mercury', 0.4, 0.11, 0.05, -0.03], ['moon', 0.34, -0.1, 0.06, 0.04], ['mercury', 0.28, 0.03, -0.09, 0.05]],
    idleNames: 2
  };

  /** Table-local centre of the n-th of `count` slots (planets, then the idle cluster). */
  function planetSpot(v, index, count) {
    var n = Math.max(1, count);
    var row = Math.floor(index / MCP_ROW.perRow);
    var inRow = Math.min(MCP_ROW.perRow, n - row * MCP_ROW.perRow);
    var at = index - row * MCP_ROW.perRow;
    var span = Math.min(MCP_SKY.span, 0.9 * (inRow - 1));
    var x = inRow === 1 ? 0 : -span / 2 + (span * at) / (inRow - 1);
    var y = planetAltitude(v) + row * MCP_ROW.rowRise + (at % 2 ? -MCP_SKY.wave : MCP_SKY.wave) * (inRow > 1 ? 1 : 0);
    return { x: x, y: y, z: MCP_SKY.z - row * MCP_ROW.rowBack };
  }

  /** The step index of each server's first call in the timeline (-1: never called). */
  function mcpFirstCalls(v) {
    var servers = v.dataset?.mcpServers || [];
    var first = servers.map(function () { return -1; });
    var steps = v.timeline?.steps || [];
    for (var i = 0; i < steps.length; i += 1) {
      var step = steps[i];
      if (step && step.kind === 'mcp' && step.mcp !== null && step.mcp >= 0 && step.mcp < first.length && first[step.mcp] < 0) { first[step.mcp] = i; }
    }
    return first;
  }

  /** The servers that get a planet: called somewhere in the session, by first call. */
  function calledServerOrder(v, firstCalls) {
    var first = firstCalls || mcpFirstCalls(v);
    return first.map(function (step, index) { return { step: step, index: index }; })
      .filter(function (entry) { return entry.step >= 0; })
      .sort(function (a, b) { return a.step - b.step || a.index - b.index; })
      .map(function (entry) { return entry.index; });
  }

  /** Where a worker hovers while it calls the server `serverIndex` (table-local). */
  function mcpRelaySpot(v, serverIndex, actorIndex) {
    var servers = v.dataset?.mcpServers || [];
    if (!(serverIndex >= 0 && serverIndex < servers.length)) { return null; }
    var order = v.mcpSky ? v.mcpSky.order : calledServerOrder(v);
    var slot = order.indexOf(serverIndex);
    if (slot < 0) { return null; }
    var planet = planetSpot(v, slot, mcpSlotCount(order.length, servers.length));
    var offset = slotOffset(actorIndex);
    return {
      // Off to the planet's left: the link climbs diagonally and the step
      // label floating over the UFO does not cover it.
      x: planet.x - MCP_SKY.relaySide + offset.x * 2,
      y: cruiseAltitude(v, actorIndex) + MCP_SKY.relayRise,
      z: MCP_SKY.relayZ + offset.z * 2,
      ground: null,
      planet: serverIndex
    };
  }

  /** Slots in the row: one per called server, plus the idle cluster's. */
  function mcpSlotCount(called, loaded) { return called + (loaded > 0 ? 1 : 0); }

  function buildMcpSky(v) {
    var servers = v.dataset?.mcpServers || [];
    v.mcpSky = null;
    if (!servers.length) { return; }
    var T = three();
    var group = new T.Group();
    group.name = 'agentFlowMcpSky';
    var hits = new T.Group();
    hits.name = 'agentFlowPlanetHits';
    var firstCalls = mcpFirstCalls(v);
    var order = calledServerOrder(v, firstCalls);
    var slots = mcpSlotCount(order.length, servers.length);
    var byServer = {};
    var planets = order.map(function (serverIndex, slot) {
      var server = servers[serverIndex];
      var pick = planetForIndex(slot);
      var model = buildPlanet(v, pick.body, MCP_SKY.slot, pick.variant);
      var spot = planetSpot(v, slot, slots);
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
      var hit = planetHitMesh(v, 'planet:' + serverIndex, Math.max(model.reach, MCP_SKY.slot * 0.8) * 1.1, spot);
      hits.add(hit);
      var planet = { server: server, serverIndex: serverIndex, slot: slot, firstCall: firstCalls[serverIndex], model: model, spot: spot, halo: halo, label: label, plateHome: plateHome, hit: hit, shown: false, grow: 0, pulse: 0, linked: false };
      byServer[serverIndex] = planet;
      return planet;
    });
    var idle = buildIdleCluster(v, group, hits, planetSpot(v, order.length, slots), servers.length);
    v.group.add(group);
    var attach = function () { v.buildingsEl?.setObject3D?.('planets', hits); };
    if (v.buildingsEl?.hasLoaded || typeof v.buildingsEl?.setObject3D === 'function') { attach(); } else { v.buildingsEl?.addEventListener?.('loaded', attach, { once: true }); }
    v.mcpSky = { group: group, hits: hits, planets: planets, byServer: byServer, order: order, firstCalls: firstCalls, idle: idle, links: {}, signature: mcpSkySignature(v, order) };
  }

  /** The invisible sphere the pointer hovers and pins a planet (or the idle cluster) with. */
  function planetHitMesh(v, station, radius, spot) {
    var T = three();
    var hit = new T.Mesh(sharedGeometry(v, 'planetHit', function () { return new T.SphereGeometry(1, 12, 8); }),
      track(v, new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false })));
    hit.name = 'agentFlowStation';
    hit.userData.station = station;
    hit.scale.setScalar(radius);
    hit.position.set(spot.x, spot.y, spot.z);
    hit.visible = false;
    return hit;
  }

  /**
   * The servers loaded but not called (yet), as one huddle of small moons
   * with a single plate: "MCP SERVERS / 28 idle of 30".
   */
  function buildIdleCluster(v, group, hits, spot, loaded) {
    var T = three();
    var cluster = new T.Group();
    cluster.name = 'agentFlowMcpIdle';
    cluster.position.set(spot.x, spot.y, spot.z);
    var models = MCP_ROW.idleBodies.map(function (entry, i) {
      var model = buildPlanet(v, entry[0], MCP_SKY.slot * entry[1], i >> 1);
      model.group.position.set(entry[2], entry[3], entry[4]);
      cluster.add(model.group);
      return model;
    });
    cluster.scale.setScalar(0.001);
    cluster.visible = false;
    group.add(cluster);
    var plateHome = { x: spot.x, y: spot.y + MCP_SKY.slot * 1.05 + 0.05, z: spot.z + MCP_SKY.plateForward };
    var label = planetNameplate({ label: idleClusterText(loaded, loaded) }, plateHome.x + ' ' + plateHome.y + ' ' + plateHome.z, 'MCP SERVERS');
    setNodeVisible(label, false);
    v.rootEl.appendChild(label);
    var hit = planetHitMesh(v, 'planet:idle', MCP_SKY.slot * 1.2, spot);
    hits.add(hit);
    return { group: cluster, models: models, spot: spot, label: label, plateHome: plateHome, hit: hit, shown: false, grow: 0, count: -1, loaded: 0 };
  }

  function idleClusterText(idle, loaded) { return idle + ' idle of ' + loaded; }

  /** Which servers are loaded and not called yet at step `at`. */
  function idleServersAt(v, at) {
    var sky = v.mcpSky;
    var servers = v.dataset?.mcpServers || [];
    var first = sky?.firstCalls || mcpFirstCalls(v);
    return servers.filter(function (server, index) {
      var loaded = server.since <= Math.max(0, at);
      var called = first[index] >= 0 && first[index] <= at;
      return loaded && !called;
    });
  }

  /**
   * The name plate above a planet: which MCP server it is, on a dark card
   * with the MCP colour down its side, so it reads against any planet.
   */
  function planetNameplate(server, position, header) {
    var name = compact(server.label, 22);
    // a-text sizes glyphs by width / wrap-count: a fixed cell keeps every plate's type the same size.
    var cell = 0.034;
    var width = Math.max(0.24, 0.0205 * name.length + 0.12);
    var plate = entity('a-entity', { position: position, class: 'agentFlowPlanetName' });
    plate.appendChild(entity('a-plane', { width: width, height: 0.1, material: 'color: #1e293b; shader: flat; transparent: true; opacity: 0.92' }));
    plate.appendChild(entity('a-plane', { width: 0.014, height: 0.1, position: (-width / 2 + 0.007) + ' 0 0.001', material: 'color: ' + COLORS.mcp + '; shader: flat' }));
    plate.appendChild(text(header || 'MCP SERVER', (-width / 2 + 0.03) + ' 0.03 0.002', cell * 0.55 * 24, COLORS.mcp, 'left', 24));
    plate.appendChild(text(name, (-width / 2 + 0.03) + ' -0.014 0.002', cell * 24, '#f1f5f9', 'left', 24));
    plate.plateWidth = width;
    plate.nameText = plate.lastChild;
    return plate;
  }

  /** What the sky was built from: a live update that changes it rebuilds it. */
  function mcpSkySignature(v, order) {
    var servers = v.dataset?.mcpServers || [];
    var called = order || calledServerOrder(v);
    return servers.length + ':' + called.map(function (index) { return servers[index].name; }).join('|')
      + '#' + Math.round(planetAltitude(v) * 1000);
  }

  function destroyMcpSky(v) {
    var sky = v?.mcpSky;
    if (!sky) { return; }
    Object.keys(sky.links).forEach(function (key) { dropMcpLink(sky, key); });
    sky.planets.forEach(function (planet) {
      forgetLabel(v, 'planet-plate:' + planet.serverIndex);
      planet.label?.parentNode?.removeChild?.(planet.label);
    });
    if (sky.idle) {
      forgetLabel(v, 'planet-plate:idle');
      sky.idle.label?.parentNode?.removeChild?.(sky.idle.label);
    }
    // The boxes the pointer hits go with their planets: they stayed behind at every rebuild.
    var hits = v.buildingsEl?.getObject3D?.('planets');
    v.buildingsEl?.removeObject3D?.('planets');
    releaseObject(v, hits);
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
      v.mcpSky.planets.forEach(function (planet) { planet.server = servers[planet.serverIndex] || planet.server; });
      v.mcpSky.firstCalls = mcpFirstCalls(v);
      return;
    }
    // A live session called a new server: the planets already up stay up
    // rather than rising again from nothing (#1112).
    var grown = {};
    (v.mcpSky?.planets || []).forEach(function (planet) { grown[planet.server.name] = { shown: planet.shown, grow: planet.grow }; });
    var idleGrow = v.mcpSky?.idle ? { shown: v.mcpSky.idle.shown, grow: v.mcpSky.idle.grow } : null;
    destroyMcpSky(v);
    buildMcpSky(v);
    v.mcpSky?.planets.forEach(function (planet) {
      var was = grown[planet.server.name];
      if (was) { planet.shown = was.shown; planet.grow = was.grow; }
    });
    if (idleGrow && v.mcpSky?.idle) { v.mcpSky.idle.shown = idleGrow.shown; v.mcpSky.idle.grow = idleGrow.grow; }
  }

  /**
   * The sky at the playhead: a planet stands from its server's first call
   * on (#1112), the idle cluster while any loaded server has no call yet,
   * and a worker whose current step calls a server is linked to its planet
   * (the link opens when it arrives at the relay point).
   */
  function syncMcpSky(v, workers) {
    var sky = v.mcpSky;
    if (!sky) { return; }
    var at = v.cityState?.stepIndex ?? -1;
    var changed = false;
    sky.planets.forEach(function (planet) {
      var shown = planet.firstCall >= 0 && planet.firstCall <= at;
      if (shown !== planet.shown) {
        changed = true;
        planet.shown = shown;
        planet.grow = shown && state.motion ? 0 : (shown ? 1 : 0);
      }
      planet.hit.visible = shown;
      setNodeVisible(planet.label, shown);
    });
    var idleShown = !!sky.idle?.shown;
    syncIdleCluster(v, sky, at);
    // A planet that rises at the end of a hop brings its pinned card.
    if (changed || idleShown !== !!sky.idle?.shown) { refreshLegends(v); }
    var live = {};
    (workers || []).forEach(function (info) {
      var step = info.step;
      if (!info.present || !info.active || !step || step.kind !== 'mcp' || step.mcp === null || !sky.byServer[step.mcp]) { return; }
      live[info.actor] = step.mcp;
    });
    Object.keys(sky.links).forEach(function (key) {
      if (live[key] !== sky.links[key].planet) { dropMcpLink(sky, key); }
    });
    Object.keys(live).forEach(function (key) {
      if (!sky.links[key]) { sky.links[key] = createMcpLink(v, Number(key), live[key]); }
    });
    sky.planets.forEach(function (planet) {
      planet.linked = Object.keys(sky.links).some(function (key) { return sky.links[key].planet === planet.serverIndex; });
    });
  }

  function syncIdleCluster(v, sky, at) {
    var idle = sky.idle;
    if (!idle) { return; }
    var servers = idleServersAt(v, at);
    var loaded = (v.dataset?.mcpServers || []).filter(function (server) { return server.since <= Math.max(0, at); }).length;
    var shown = servers.length > 0;
    if (shown !== idle.shown) {
      idle.shown = shown;
      idle.grow = shown && state.motion ? 0 : (shown ? 1 : 0);
    }
    if (servers.length !== idle.count || loaded !== idle.loaded) {
      idle.count = servers.length;
      idle.loaded = loaded;
      setText(idle.label.nameText, idleClusterText(servers.length, loaded));
    }
    idle.hit.visible = shown;
    setNodeVisible(idle.label, shown);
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
    sky.planets.forEach(function (planet) {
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
        placeLabel(v, 'planet-plate:' + planet.serverIndex, planet.label, {
          width: planet.label.plateWidth || 0.3, height: MCP_SKY.plateHalf * 2, priority: LABEL_PRIORITY.planetPlate
        }, planet.plateHome);
        faceYaw(planet.label, camera);
      }
      tickPlanetHalo(planet, dt, timeMs);
    });
    tickIdleCluster(v, sky.idle, dt, timeMs, camera);
    // for-in, not Object.keys: no key array per frame (same order for a plain object).
    for (var key in sky.links) {
      if (Object.prototype.hasOwnProperty.call(sky.links, key)) { tickMcpLink(v, sky.links[key], dt, timeMs); }
    }
  }

  function tickIdleCluster(v, idle, dt, timeMs, camera) {
    if (!idle) { return; }
    var target = idle.shown ? 1 : 0;
    if (idle.grow !== target) {
      idle.grow = state.motion ? approach(idle.grow, target, dt / 700) : target;
    }
    idle.group.visible = idle.grow > 0.001;
    if (!idle.group.visible) { return; }
    idle.group.scale.setScalar(Math.max(0.001, easeOutBack(idle.grow)));
    // The huddle turns slowly, so it reads as bodies and not as a sticker.
    idle.group.rotation.y = state.motion ? timeMs / 9000 : 0;
    idle.models.forEach(function (model) { model.tick(timeMs); });
    if (idle.label.object3D?.visible) {
      placeLabel(v, 'planet-plate:idle', idle.label, {
        width: idle.label.plateWidth || 0.3, height: MCP_SKY.plateHalf * 2, priority: LABEL_PRIORITY.planetPlate
      }, idle.plateHome);
      faceYaw(idle.label, camera);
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
    var planet = v.mcpSky.byServer[link.planet];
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

  function isIdleStation(station) { return station === 'planet:idle'; }

  function planetOfStation(v, station) {
    var index = Number(String(station).slice('planet:'.length));
    return v.mcpSky?.byServer?.[index] || null;
  }

  /** True for a planet (or the idle group) that is not in the sky at the playhead: its card waits with it. */
  function planetAway(v, station) {
    if (!isPlanetStation(station)) { return false; }
    var body = isIdleStation(station) ? v.mcpSky?.idle : planetOfStation(v, station);
    return !body?.shown;
  }

  function planetAnchor(v, station) {
    var idle = isIdleStation(station) ? v.mcpSky?.idle : null;
    if (idle) { return { x: idle.spot.x, y: idle.spot.y - MCP_SKY.slot * 0.4, z: idle.spot.z }; }
    var planet = planetOfStation(v, station);
    if (!planet) { return { x: 0, y: planetAltitude(v), z: MCP_SKY.z }; }
    return { x: planet.spot.x, y: planet.spot.y - planet.model.reach, z: planet.spot.z };
  }

  /** Where a planet's card stands: just over its name plate (the card's bottom edge). */
  function planetCardSpot(v, station) {
    var idle = isIdleStation(station) ? v.mcpSky?.idle : null;
    if (idle) { return { x: idle.plateHome.x, y: idle.plateHome.y + MCP_SKY.plateHalf + 0.04, z: idle.spot.z }; }
    var planet = planetOfStation(v, station);
    if (!planet) { return null; }
    return { x: planet.spot.x, y: planet.spot.y + planet.model.radius * 1.45 + 0.05 + MCP_SKY.plateHalf + 0.04, z: planet.spot.z };
  }

  /** The idle cluster's card: how many servers are loaded, called and idle, and the first idle names. */
  function idleCardModel(v, pinned) {
    var at = v.cityState?.stepIndex ?? -1;
    var servers = v.dataset?.mcpServers || [];
    var idle = idleServersAt(v, at);
    var loaded = servers.filter(function (server) { return server.since <= Math.max(0, at); }).length;
    var rows = [
      { label: 'Loaded', value: String(loaded) },
      { label: 'Called so far', value: String(loaded - idle.length) },
      { label: 'Idle', value: String(idle.length) }
    ];
    idle.slice(0, MCP_ROW.idleNames).forEach(function (server, i) {
      rows.push({ label: i ? '' : 'Idle servers', value: compact(server.label, 18) });
    });
    if (idle.length > MCP_ROW.idleNames) { rows.push({ label: '', value: '+' + (idle.length - MCP_ROW.idleNames) + ' more' }); }
    return {
      title: 'MCP servers not called yet',
      subtitle: [pinned ? 'Pinned' : '', 'a planet rises at its first call'].filter(Boolean).join(' - '),
      accentColor: COLORS.mcp,
      rows: rows
    };
  }

  /** A planet's card: the server, its body, and its calls up to the playhead. */
  function planetCardModel(v, station, pinned) {
    if (isIdleStation(station)) { return idleCardModel(v, pinned); }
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
        { label: 'Loaded', value: server.since > 0 ? 'step ' + (server.since + 1) : 'from the start' },
        { label: 'Server', value: compact(server.name, 16) }
      ]
    };
  }

  /** Test hook: the sky as plain data. */
  function mcpSkySnapshot(v) {
    var sky = v?.mcpSky;
    if (!sky) { return { planets: [], links: [], idle: null }; }
    return {
      planets: sky.planets.map(function (planet) {
        return { name: planet.server.name, server: planet.serverIndex, body: planet.model.body, shown: planet.shown, linked: planet.linked, at: [round4(planet.spot.x), round4(planet.spot.y), round4(planet.spot.z)] };
      }),
      idle: sky.idle ? { shown: sky.idle.shown, count: sky.idle.count, loaded: sky.idle.loaded, at: [round4(sky.idle.spot.x), round4(sky.idle.spot.y), round4(sky.idle.spot.z)] } : null,
      links: Object.keys(sky.links).map(function (key) { return { actor: Number(key), planet: sky.links[key].planet }; })
    };
  }
