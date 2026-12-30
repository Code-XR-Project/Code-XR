// == agentFlowRuntime.js | workerProps (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Per-worker action props (what the worker is doing right now) ------------

  function clearWorkerProps(v, worker) {
    worker.props.forEach(function (prop) {
      prop.object.parent?.remove(prop.object);
      disposeObject(prop.object);
    });
    worker.props = [];
    worker.propKey = '';
  }

  function addProp(v, worker, object, tick, parent) {
    if (!canSpawn(v)) { disposeObject(object); return null; }
    (parent || v.group).add(object);
    var prop = { object: object, tick: tick || null, age: 0 };
    worker.props.push(prop);
    return prop;
  }

  function bandGeometryOf(v) {
    return sharedGeometry(v, 'band', function () {
      var geometry = new (three().CylinderGeometry)(0.7071, 0.7071, 1, 4, 1, true);
      geometry.rotateY(Math.PI / 4);
      return geometry;
    });
  }

  function glowMaterial(color, opacity) {
    var T = three();
    return new T.MeshBasicMaterial({ color: color, transparent: true, opacity: opacity, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending });
  }

  /** Height of a file before and after one write step (for the new-floor stack). */
  function writeHeights(v, step, fileIndex) {
    var file = v.files[fileIndex];
    var plan = v.timeline.writePlan[fileIndex];
    if (!plan) { return null; }
    // The size after the latest earlier write (a delete in between brings it to zero).
    var previous = -1;
    Object.keys(plan.shares).forEach(function (key) {
      if (Number(key) < step.index) { previous = Math.max(previous, Number(key)); }
    });
    var before = file.created && previous < 0 ? 0 : heightAt(file, previous < 0 ? plan.baseLoc : writePlanLoc(plan, previous), step.seq - 1);
    var after = heightAt(file, writePlanLoc(plan, step.index), step.seq);
    return { before: before, after: after };
  }

  /**
   * The span a read scans, live: the opened accordion stack while it is out
   * (its first floor's foot to its top), else the folded building.
   */
  function readSpan(v, fileIndex) {
    var opened = accordionTop(v, fileIndex);
    var open = v.accordion;
    if (opened && open?.layout) {
      var eased = easeInOutCubic(Math.max(0, Math.min(1, open.t)));
      return { top: opened.y, bottom: v.baseY[fileIndex] + open.layout.lift * eased };
    }
    return { top: v.city.getBuildingTop(fileIndex).y, bottom: v.city.getBuildingBase(fileIndex).y };
  }

  function buildReadProps(v, worker, step) {
    var T = three();
    var fileIndex = step.files[0];
    if (fileIndex === undefined) { return; }
    var top = v.city.getBuildingTop(fileIndex);
    var base = v.city.getBuildingBase(fileIndex);
    var foot = v.city.getFootprint(fileIndex);
    var height = Math.max(0.03, top.y - base.y);
    // The UFO's beam (read colour) is the scanning cone. A bright band sweeps
    // down the building, top to base, with a soft wake above it: the part
    // already read. On an opened accordion it scans the opened stack (#594).
    // First pass paced to the step, then it keeps looping while the read lasts.
    var pace = effectPace();
    var firstPass = 900 * pace;
    var cycle = 1500 * pace;
    var sweep = new T.Mesh(bandGeometryOf(v), glowMaterial(COLORS.read, 0.95));
    sweep.scale.set(foot.w + 0.02, 0.006, foot.d + 0.02);
    sweep.position.set(top.x, top.y, top.z);
    var wake = new T.Mesh(unitBoxGeometry(v), glowMaterial(COLORS.read, 0));
    wake.position.set(top.x, top.y, top.z);
    var group = new T.Group();
    group.add(wake, sweep);
    addProp(v, worker, group, function (prop) {
      var span = readSpan(v, fileIndex);
      var tall = Math.max(0.01, span.top - span.bottom);
      var k = 0.5;
      var fade = 1;
      if (state.motion) {
        if (prop.age < firstPass) {
          k = easeInOutCubic(prop.age / firstPass);
        } else {
          var u = ((prop.age - firstPass) % cycle) / cycle;
          // Scan for 80 % of the cycle, then the wake fades before the next pass.
          k = u < 0.8 ? easeInOutCubic(u / 0.8) : 1;
          fade = u < 0.8 ? 1 : 1 - (u - 0.8) / 0.2;
        }
      }
      var y = span.top - tall * k;
      sweep.position.y = y;
      sweep.material.opacity = 0.95 * fade;
      var wakeH = Math.max(0.001, span.top - y);
      wake.scale.set(foot.w + 0.012, wakeH, foot.d + 0.012);
      wake.position.y = y + wakeH / 2;
      wake.material.opacity = 0.3 * fade;
    });
    if (accordionOwns(v, step, fileIndex)) { return; }
    if (Number(step.line) > 0) {
      var loc = Math.max(1, v.files[fileIndex].loc, Number(step.line));
      var share = Math.min(1, Math.max(0, Number(step.line) / loc));
      var band = new T.Mesh(bandGeometryOf(v), new T.MeshBasicMaterial({ color: '#a5f3fc', side: T.DoubleSide }));
      band.scale.set(foot.w + 0.016, Math.max(0.008, height * 0.06), foot.d + 0.016);
      band.position.set(top.x, top.y - height * share, top.z);
      addProp(v, worker, band, null);
    }
  }

  function buildSearchProps(v, worker, step) {
    var T = three();
    var origin = worker.rest || centroidOf(v, step.files);
    // Radar ripple across the table from under the worker.
    [0, 0.5].forEach(function (offset) {
      var ring = new T.Mesh(sharedRingGeometry(v), glowMaterial(COLORS.search, 0));
      ring.position.set(origin.x, 0.014, origin.z);
      addProp(v, worker, ring, function (prop) {
        var k = state.motion ? ((prop.age / 1600) + offset) % 1 : 0.6;
        ring.scale.setScalar(0.05 + 0.95 * k);
        ring.material.opacity = 0.8 * (1 - k);
      });
    });
    // Every match gets a beacon (#457): a tall beam with a bright bulb and a
    // glowing cap on its roof, so a search reads at a glance from across the
    // room. They stay lit, softly pulsing, for as long as the search lasts.
    step.files.slice(0, 24).forEach(function (fileIndex, order) {
      var top = v.city.getBuildingTop(fileIndex);
      var foot = v.city.getFootprint(fileIndex);
      var beacon = new T.Group();
      var cap = new T.Mesh(unitBoxGeometry(v), glowMaterial(COLORS.search, 0.55));
      cap.scale.set(foot.w + 0.03, 0.012, foot.d + 0.03);
      cap.position.y = 0.006;
      var beam = new T.Mesh(unitBoxGeometry(v), glowMaterial(COLORS.search, 0.9));
      beam.scale.set(0.014, 0.34, 0.014);
      beam.position.y = 0.17;
      var bulb = new T.Sprite(new T.SpriteMaterial({ map: glowTexture(v), color: COLORS.search, transparent: true, depthWrite: false, blending: T.AdditiveBlending }));
      bulb.scale.set(0.13, 0.13, 0.13);
      bulb.position.y = 0.35;
      beacon.add(cap, beam, bulb);
      beacon.position.set(top.x, top.y, top.z);
      var delay = order * 60;
      addProp(v, worker, beacon, function (prop) {
        if (!state.motion) { beacon.scale.set(1, 1, 1); return; }
        var t = Math.max(0, prop.age - delay);
        var rise = easeOutBack(Math.min(1, t / 320));
        var pulse = 0.75 + 0.25 * Math.sin(t / 260);
        beam.scale.y = 0.34 * Math.max(0.01, rise);
        beam.position.y = 0.17 * Math.max(0.01, rise);
        bulb.position.y = 0.35 * Math.max(0.01, rise);
        bulb.material.opacity = pulse;
        cap.material.opacity = 0.35 + 0.3 * pulse;
      });
    });
  }

  function buildWriteProps(v, worker, step) {
    var T = three();
    step.files.slice(0, 3).forEach(function (fileIndex) {
      // An opened building shows the write on its lit floor instead.
      if (accordionOwns(v, step, fileIndex)) { return; }
      var heights = writeHeights(v, step, fileIndex);
      if (!heights || heights.after <= heights.before + 0.004) { return; }
      var base = v.city.getBuildingBase(fileIndex);
      var foot = v.city.getFootprint(fileIndex);
      var grow = heights.after - heights.before;
      var floors = Math.max(1, Math.min(10, Math.round(grow / 0.016)));
      var pitch = grow / floors;
      var created = v.files[fileIndex].created && heights.before === 0;
      var color = created ? COLORS.created : COLORS.write;
      var stack = new T.Group();
      var material = new T.MeshStandardMaterial({ color: color, roughness: 0.5, flatShading: true, emissive: created ? '#14532d' : '#7c2d12', emissiveIntensity: 0.35, transparent: true, opacity: 1 });
      var slabs = [];
      for (var i = 0; i < floors; i += 1) {
        var slab = new T.Mesh(unitBoxGeometry(v), material);
        slab.scale.set(foot.w + 0.008, pitch * 0.78, foot.d + 0.008);
        slab.position.set(0, heights.before + pitch * (i + 0.5), 0);
        slab.userData.rest = heights.before + pitch * (i + 0.5);
        slab.userData.landed = !state.motion;
        slab.visible = !state.motion;
        stack.add(slab);
        slabs.push(slab);
      }
      stack.position.set(base.x, base.y, base.z);
      // New floors are lowered from above, one after another, and land with a
      // small puff (#594): delivered by the crane rather than scaled in place.
      var pace = effectPace();
      var stagger = 110 * pace;
      var drop = 300 * pace;
      var fall = 0.09 + Math.min(0.12, grow * 0.5);
      addProp(v, worker, stack, function (prop) {
        slabs.forEach(function (slab, i) {
          var rest = slab.userData.rest;
          if (!state.motion) { slab.visible = true; slab.position.y = rest; return; }
          var u = (prop.age - i * stagger) / drop;
          slab.visible = u > 0;
          if (u <= 0) { return; }
          var t = Math.min(1, u);
          slab.position.y = rest + fall * (1 - t * t);
          if (t >= 1 && !slab.userData.landed) {
            slab.userData.landed = true;
            var radius = Math.max(foot.w, foot.d) * 0.62;
            pulseRing(v, { x: base.x, y: base.y + rest - pitch * 0.39, z: base.z }, color, radius, radius * 1.5, 260 * pace);
          }
        });
      });
    });
  }

  function buildBadgeProp(v, worker, kind, pulse) {
    var T = three();
    var sprite = new T.Sprite(new T.SpriteMaterial({ map: badgeTexture(v, kind), transparent: true, depthWrite: false }));
    var size = kind === 'bubble' ? 0.075 : 0.07;
    sprite.scale.set(size, kind === 'bubble' ? size * 0.75 : size, 1);
    // Beside the saucer, above its rim and below the legend layer.
    sprite.position.set(0, 0.09, 0);
    // A post holding the "!" sign up, like a placard.
    var holder = new T.Group();
    holder.add(sprite);
    if (kind !== 'bubble') {
      var post = new T.Mesh(unitBoxGeometry(v), new T.MeshBasicMaterial({ color: '#94a3b8' }));
      post.scale.set(0.003, 0.07, 0.003);
      post.position.set(0, 0.045, 0);
      holder.add(post);
    }
    addProp(v, worker, holder, function (prop, dt, timeMs) {
      var p = worker.group.position;
      holder.position.set(p.x + 0.05 * worker.scale, p.y, p.z);
      holder.scale.setScalar(worker.scale * 0.8);
      if (!state.motion) { return; }
      if (pulse) {
        var k = 1 + 0.18 * Math.abs(Math.sin(timeMs / 260));
        sprite.scale.set(size * k, size * k, 1);
      } else {
        sprite.position.y = 0.09 + Math.sin(timeMs / 400) * 0.006;
      }
    });
  }
