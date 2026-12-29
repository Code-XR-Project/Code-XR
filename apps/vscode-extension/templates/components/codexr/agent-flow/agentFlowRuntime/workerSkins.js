// == agentFlowRuntime.js | workerSkins (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Skins: the UFO dresses for what it is doing ------------------------------
  //
  // Hull and dome take the action's colour (the rim ring and the name tag keep
  // the agent's own colour, so several agents still read apart) and the saucer
  // wears an accessory: reading glasses on a read, a magnifying glass on a
  // search, a hard hat on a write, a rotating beacon on a run, thought orbs
  // while thinking, an hourglass while waiting, two antennas on a delegate.

  var SKIN_KINDS = ['read', 'search', 'write', 'execute', 'think', 'wait', 'delegate', 'control', 'mcp'];

  /**
   * The skin of a step: { kind, color }; idle is the agent's own colour.
   * `controlling`: a delegate whose sub-agents are still docked or out wears
   * the control outfit (headset and a turning radar dish).
   */
  function skinFor(v, worker, step, controlling) {
    if (!step) { return { kind: 'idle', color: worker.color }; }
    if (controlling && step.kind === 'delegate') { return { kind: 'control', color: kindColor('delegate') }; }
    var kind = step.kind;
    if (kind === 'execute') { return { kind: 'execute', color: step.failed ? COLORS.executeFailed : COLORS.executeOk }; }
    if (kind === 'write') {
      // Writing a new file: the same green as its foundation and scaffold.
      // Decided from the step itself (no earlier write to the file), so the
      // live skin and a trail rebuilt after a seek agree.
      var created = (step.files || []).some(function (fileIndex) {
        if (!v.files[fileIndex]?.created) { return false; }
        var shares = v.timeline?.writePlan?.[fileIndex]?.shares || {};
        return !Object.keys(shares).some(function (key) { return Number(key) < step.index; });
      });
      return { kind: 'write', color: created ? COLORS.created : COLORS.write };
    }
    if (kind === 'mcp') { return { kind: 'mcp', color: step.failed ? COLORS.failed : COLORS.mcp }; }
    if (kind === 'read' || kind === 'search' || kind === 'think' || kind === 'wait' || kind === 'delegate') {
      return { kind: kind, color: kindColor(kind, step.failed && kind !== 'wait') };
    }
    return { kind: 'think', color: COLORS.think };
  }

  function skinMaterial(v, color, options) {
    var T = three();
    return track(v, new T.MeshStandardMaterial(Object.assign({ color: color, roughness: 0.45, metalness: 0.2, flatShading: true }, options || {})));
  }

  /** Builds an accessory once per worker and kind; returns { group, tick }. */
  function buildOutfit(v, kind) {
    var T = three();
    var group = new T.Group();
    var tick = null;
    var dark = skinMaterial(v, '#0f172a', { metalness: 0.6, roughness: 0.3 });
    if (kind === 'read') {
      // Round reading glasses across the front of the dome.
      var lens = track(v, new T.MeshBasicMaterial({ color: '#e0f2fe', transparent: true, opacity: 0.45, depthWrite: false }));
      var rim = new T.TorusGeometry(0.0052, 0.0011, 6, 18);
      var disc = new T.CircleGeometry(0.0052, 18);
      [-1, 1].forEach(function (side) {
        var frame = new T.Mesh(track(v, rim), dark);
        frame.position.set(side * 0.0062, 0.0105, 0.0128);
        var glassDisc = new T.Mesh(track(v, disc), lens);
        glassDisc.position.copy(frame.position);
        glassDisc.position.z += 0.0002;
        var arm = new T.Mesh(track(v, new T.BoxGeometry(0.0012, 0.0012, 0.009)), dark);
        arm.position.set(side * 0.0112, 0.0105, 0.0085);
        group.add(frame, glassDisc, arm);
      });
      var bridge = new T.Mesh(track(v, new T.BoxGeometry(0.0028, 0.0011, 0.0011)), dark);
      bridge.position.set(0, 0.0112, 0.0128);
      group.add(bridge);
    } else if (kind === 'search') {
      // A magnifying glass held out to the side, sweeping.
      var holder = new T.Group();
      var ring = new T.Mesh(track(v, new T.TorusGeometry(0.0085, 0.0016, 8, 24)), skinMaterial(v, '#e2e8f0', { metalness: 0.7, roughness: 0.25 }));
      var glassFace = new T.Mesh(track(v, new T.CircleGeometry(0.0085, 24)), track(v, new T.MeshBasicMaterial({ color: '#ede9fe', transparent: true, opacity: 0.4, side: T.DoubleSide, forceSinglePass: true, depthWrite: false })));
      var handle = new T.Mesh(track(v, new T.CylinderGeometry(0.0014, 0.0018, 0.014, 8)), dark);
      handle.position.y = -0.0155;
      holder.add(ring, glassFace, handle);
      holder.position.set(0.04, 0.006, 0.004);
      holder.rotation.z = -0.5;
      group.add(holder);
      tick = function (timeMs) { holder.rotation.y = state.motion ? Math.sin(timeMs / 380) * 0.7 : 0; };
    } else if (kind === 'write') {
      // A construction hard hat on the dome.
      var hat = skinMaterial(v, '#facc15', { roughness: 0.35 });
      var crown = new T.Mesh(track(v, new T.SphereGeometry(0.0158, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)), hat);
      crown.position.y = 0.0075;
      var brim = new T.Mesh(track(v, new T.CylinderGeometry(0.0205, 0.0205, 0.0016, 24)), hat);
      brim.position.set(0, 0.0078, 0.002);
      var ridge = new T.Mesh(track(v, new T.BoxGeometry(0.0026, 0.0035, 0.03)), hat);
      ridge.position.y = 0.0222;
      group.add(crown, brim, ridge);
    } else if (kind === 'execute') {
      // A rotating beacon light on top: the test is running.
      var base = new T.Mesh(track(v, new T.CylinderGeometry(0.0045, 0.0055, 0.004, 12)), dark);
      base.position.y = 0.0205;
      var bulbMaterial = track(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9 }));
      var bulb = new T.Mesh(track(v, new T.SphereGeometry(0.0042, 12, 8)), bulbMaterial);
      bulb.position.y = 0.0255;
      var flare = new T.Mesh(track(v, new T.ConeGeometry(0.009, 0.03, 10, 1, true)), track(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending })));
      flare.rotation.z = Math.PI / 2;
      flare.position.set(0.015, 0, 0);
      var spinner = new T.Group();
      spinner.position.y = 0.0255;
      spinner.add(flare);
      group.add(base, bulb, spinner);
      group.userData.tint = [bulbMaterial, flare.material];
      tick = function (timeMs) { spinner.rotation.y = state.motion ? timeMs / 160 : 0.6; };
    } else if (kind === 'think') {
      // Thought orbs circling the dome.
      var orbs = new T.Group();
      var orbMaterial = track(v, new T.MeshBasicMaterial({ color: '#f8fafc' }));
      [0.0028, 0.0036, 0.0046].forEach(function (radius, i) {
        var orb = new T.Mesh(track(v, new T.SphereGeometry(radius, 10, 8)), orbMaterial);
        var angle = (i / 3) * Math.PI * 2;
        orb.position.set(Math.cos(angle) * 0.022, 0.016 + i * 0.003, Math.sin(angle) * 0.022);
        orbs.add(orb);
      });
      group.add(orbs);
      tick = function (timeMs) { orbs.rotation.y = state.motion ? timeMs / 900 : 0; };
    } else if (kind === 'wait') {
      // An hourglass on top, turning over every few seconds.
      var sand = skinMaterial(v, '#fde68a', { emissive: '#b45309', emissiveIntensity: 0.4 });
      var frameMaterial = skinMaterial(v, '#78350f', { roughness: 0.6 });
      var glassGroup = new T.Group();
      var top = new T.Mesh(track(v, new T.ConeGeometry(0.0062, 0.0075, 12)), sand);
      top.rotation.x = Math.PI;
      top.position.y = 0.0038;
      var bottom = new T.Mesh(track(v, new T.ConeGeometry(0.0062, 0.0075, 12)), sand);
      bottom.position.y = -0.0038;
      var capA = new T.Mesh(track(v, new T.CylinderGeometry(0.0075, 0.0075, 0.0015, 12)), frameMaterial);
      capA.position.y = 0.0083;
      var capB = capA.clone();
      capB.position.y = -0.0083;
      glassGroup.add(top, bottom, capA, capB);
      glassGroup.position.y = 0.034;
      glassGroup.scale.setScalar(1.4);
      group.add(glassGroup);
      tick = function (timeMs) {
        if (!state.motion) { glassGroup.rotation.z = 0; return; }
        var phase = (timeMs / 2600) % 1;
        glassGroup.rotation.z = phase > 0.8 ? Math.PI * easeInOutCubic((phase - 0.8) / 0.2) : 0;
      };
    } else if (kind === 'delegate') {
      // Two antennas with blinking tips: calling a helper in.
      var tipMaterial = track(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 1 }));
      [-1, 1].forEach(function (side) {
        var mast = new T.Mesh(track(v, new T.CylinderGeometry(0.0008, 0.0008, 0.02, 6)), dark);
        mast.position.set(side * 0.006, 0.024, 0);
        mast.rotation.z = -side * 0.35;
        var tip = new T.Mesh(track(v, new T.SphereGeometry(0.0026, 8, 6)), tipMaterial);
        tip.position.set(side * 0.0095, 0.0335, 0);
        group.add(mast, tip);
      });
      tick = function (timeMs) { tipMaterial.opacity = state.motion ? 0.45 + 0.55 * Math.abs(Math.sin(timeMs / 220)) : 1; };
    } else if (kind === 'control') {
      // A headset over the dome with a boom mic, and a radar dish turning on top.
      var band = new T.Mesh(track(v, new T.TorusGeometry(0.0155, 0.0014, 6, 24, Math.PI)), dark);
      band.position.y = 0.0075;
      var cups = skinMaterial(v, '#e2e8f0', { metalness: 0.5, roughness: 0.3 });
      [-1, 1].forEach(function (side) {
        var cup = new T.Mesh(track(v, new T.CylinderGeometry(0.0045, 0.0045, 0.003, 12)), cups);
        cup.rotation.z = Math.PI / 2;
        cup.position.set(side * 0.0158, 0.0078, 0);
        group.add(cup);
      });
      var boom = new T.Mesh(track(v, new T.CylinderGeometry(0.0007, 0.0007, 0.012, 6)), dark);
      boom.rotation.x = Math.PI / 2;
      boom.rotation.y = 0.5;
      boom.position.set(0.0135, 0.0055, 0.006);
      var dishPivot = new T.Group();
      dishPivot.position.y = 0.0235;
      var mast2 = new T.Mesh(track(v, new T.CylinderGeometry(0.0009, 0.0009, 0.008, 6)), dark);
      mast2.position.y = -0.004;
      var dish = new T.Mesh(track(v, new T.SphereGeometry(0.0075, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2.6)), skinMaterial(v, '#f8fafc', { side: T.DoubleSide, metalness: 0.4, roughness: 0.3 }));
      dish.rotation.x = -Math.PI / 2.4;
      dishPivot.add(mast2, dish);
      group.add(band, boom, dishPivot);
      tick = function (timeMs) { dishPivot.rotation.y = state.motion ? timeMs / 500 : 0.8; };
    } else if (kind === 'mcp') {
      // A satellite dish aimed at the server's planet (mcpSky.js aims it).
      tick = buildMcpOutfit(v, group, dark);
    }
    group.name = 'agentFlowSkin-' + kind;
    return { group: group, tick: tick };
  }

  /** The colour of the action a step does (its skin colour): rings, trail. */
  function actionColor(v, step) {
    return step ? skinFor(v, { color: actorColor(step.actor) }, step).color : null;
  }

  /** Dresses a worker for a step (or idle): action colour plus accessory. */
  function setWorkerSkin(v, worker, step, controlling) {
    var skin = skinFor(v, worker, step, controlling);
    var key = skin.kind + ':' + skin.color;
    if (worker.skin.key === key) { return; }
    var T = three();
    worker.skin.key = key;
    worker.skin.kind = skin.kind;
    worker.skin.from = new T.Color(worker.skin.color);
    worker.skin.color = skin.color;
    worker.skin.t = state.motion && worker.group.visible ? 0 : 1;
    Object.keys(worker.skin.outfits).forEach(function (kind) { worker.skin.outfits[kind].group.visible = false; });
    if (skin.kind !== 'idle') {
      var outfit = worker.skin.outfits[skin.kind];
      if (!outfit) {
        outfit = buildOutfit(v, skin.kind);
        worker.skin.outfits[skin.kind] = outfit;
        worker.body.add(outfit.group);
      }
      outfit.group.visible = true;
      (outfit.group.userData.tint || []).forEach(function (material) { material.color.set(skin.color); });
      outfit.pop = worker.skin.t;
    }
    worker.beamColor = skin.color;
    paintSkin(worker);
  }

  /** Blends hull and dome from the previous action colour to the current one. */
  function paintSkin(worker) {
    var T = three();
    var target = new T.Color(worker.skin.color);
    var colour = worker.skin.from ? worker.skin.from.clone().lerp(target, easeInOutCubic(worker.skin.t)) : target;
    var hex = '#' + colour.getHexString();
    worker.materials.paint.color.set(mixHex(hex, '#cbd5e1', 0.3));
    worker.materials.glass.color.set(mixHex(hex, '#ffffff', 0.55));
    worker.materials.glass.emissive.set(hex);
    worker.materials.under.color.set(mixHex(hex, '#ffffff', 0.25));
    // The rim ring, its lamps and the glow follow the action too; the agent
    // keeps its own colour on the name tag's stripe.
    worker.materials.ring.color.set(hex);
    worker.materials.lamp.color.set(mixHex(hex, '#ffffff', 0.4));
    worker.materials.glow.color.set(hex);
  }

  function tickSkin(worker, dt, timeMs) {
    var skin = worker.skin;
    if (skin.t < 1) {
      skin.t = Math.min(1, skin.t + dt / 320);
      paintSkin(worker);
    }
    var outfit = skin.kind && skin.kind !== 'idle' ? skin.outfits[skin.kind] : null;
    if (!outfit) { return; }
    if (outfit.pop < 1) {
      outfit.pop = Math.min(1, outfit.pop + dt / 360);
      outfit.group.scale.setScalar(Math.max(0.01, easeOutBack(outfit.pop)));
    } else {
      outfit.group.scale.setScalar(1);
    }
    outfit.tick?.(timeMs);
  }

  /**
   * Monitoring on the fly: a worker that works on while its sub-agents are
   * out keeps its action outfit and adds a watch kit on the back of the hull,
   * a mast with a turning radar dish, and a radar ring sweeping out from
   * under the saucer. The radio links and report packets already follow its
   * UFO (airfield.js), so it is seen watching them wherever it works.
   */
  function buildMonitorKit(v, worker) {
    var T = three();
    var color = kindColor('delegate');
    var kit = new T.Group();
    kit.name = 'agentFlowMonitorKit';
    var dark = skinMaterial(v, '#1e293b', { metalness: 0.6, roughness: 0.4 });
    var mast = new T.Mesh(track(v, new T.CylinderGeometry(0.0009, 0.0009, 0.018, 6)), dark);
    mast.position.set(0, 0.012, -0.022);
    var pivot = new T.Group();
    pivot.position.set(0, 0.022, -0.022);
    var dish = new T.Mesh(track(v, new T.SphereGeometry(0.0068, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2.6)), skinMaterial(v, '#f8fafc', { side: T.DoubleSide, metalness: 0.4, roughness: 0.3 }));
    dish.rotation.x = -Math.PI / 2.4;
    var lamp = new T.Mesh(track(v, new T.SphereGeometry(0.0022, 8, 6)), track(v, new T.MeshBasicMaterial({ color: color, transparent: true })));
    lamp.position.y = 0.004;
    pivot.add(dish, lamp);
    var sweepMaterial = track(v, new T.MeshBasicMaterial({ color: color, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending }));
    var sweep = new T.Mesh(track(v, new T.TorusGeometry(0.04, 0.0012, 6, 40)), sweepMaterial);
    sweep.rotation.x = Math.PI / 2;
    sweep.position.y = -0.004;
    kit.add(mast, pivot, sweep);
    kit.visible = false;
    worker.body.add(kit);
    return { group: kit, pivot: pivot, lamp: lamp, sweep: sweep, phase: 0 };
  }

  function setWorkerMonitor(v, worker, monitoring) {
    worker.monitoring = !!monitoring;
    if (!worker.monitoring && !worker.monitor) { return; }
    worker.monitor = worker.monitor || buildMonitorKit(v, worker);
    worker.monitor.group.visible = worker.monitoring;
  }

  function tickMonitor(worker, dt, timeMs) {
    var kit = worker.monitor;
    if (!kit || !kit.group.visible) { return; }
    kit.pivot.rotation.y = state.motion ? timeMs / 450 : 0.8;
    kit.lamp.material.opacity = state.motion ? 0.45 + 0.55 * Math.abs(Math.sin(timeMs / 260)) : 1;
    if (!state.motion) {
      kit.sweep.scale.setScalar(1.25);
      kit.sweep.material.opacity = 0.45;
      return;
    }
    kit.phase = (kit.phase + dt / 1500) % 1;
    kit.sweep.scale.setScalar(1 + kit.phase * 1.4);
    kit.sweep.material.opacity = 0.6 * (1 - kit.phase);
  }

  /** (Re)builds a worker's props when its current action changes. */
  function syncWorkerProps(v, worker, info) {
    var step = info.active ? info.step : null;
    var key = step ? step.index + ':' + step.status + ':' + (state.motion ? 1 : 0) + ':' + (info.controlling ? 'c' : '') + (placesOf(v) ? 's' : '') : 'idle';
    if (worker.propKey === key) { return; }
    clearWorkerProps(v, worker);
    worker.propKey = key;
    setWorkerSkin(v, worker, step, info.controlling);
    if (!step || !worker.group.visible) { return; }
    if (placesOf(v)) { buildStarProps(v, worker, step); } else {
      if (step.kind === 'read') { buildReadProps(v, worker, step); }
      if (step.kind === 'search') { buildSearchProps(v, worker, step); }
      if (step.kind === 'write') { buildWriteProps(v, worker, step); }
    }
    if (step.kind === 'think') { buildBadgeProp(v, worker, 'bubble', false); }
    if (step.kind === 'wait') { buildBadgeProp(v, worker, step.failed ? 'rejected' : 'wait', step.status === 'running' || !step.failed); }
  }

  function tickWorkerProps(v, worker, dt, timeMs, camera) {
    worker.props.forEach(function (prop) {
      prop.age += dt;
      prop.tick?.(prop, dt, timeMs, camera);
    });
  }
