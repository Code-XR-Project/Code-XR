// == codexrCityRuntime.js | codeCityMotion (assembled per manifest.json; see COMPONENTS.md) ==
  // -- The city chart: moving from one dataset to the next -----------------------
  // The methods of `codexr-code-city` that animate a change. Each building and
  // folder is a lot: `from` is where it was on the screen when the data changed
  // (nothing when it is new), `to` where the new city has it (nothing when it is
  // gone) and `at` where it is now. cityTransition.js says how it gets there.

  // The buildings whose own numbers changed light up before anything moves,
  // unless they are so many that it would say nothing.
  var CHANGED = { least: 3, share: 0.15, glow: 0.6 };

  function sameMetric(a, b) {
    return ['area', 'height', 'color', 'windows', 'glow'].every(function (key) { return a[key] === b[key]; });
  }

  function sameLook(a, b) {
    return a.windows === b.windows && Math.abs(a.glow - b.glow) < 1e-4
      && Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 1e-3;
  }

  function roofOf(c, index) { return JSON.stringify((c.rooftopItems[index] || []).map(function (item) { return [item.kind, item.x, item.z]; })); }

  /** A terrace on its way out, as groundPlates gives them. */
  function leavingPlate(lot) {
    var at = lot.at;
    return { x: at.x, z: at.z, w: at.w, d: at.d, y0: at.y, y1: at.y + at.h, color: lot.color, kerb: lot.kerb, station: null };
  }

  var codeCityMotion = {
    /** What the reader sees now, by id: a change starts from here, also in the middle of another. */
    onScreen: function () {
      var c = this.city;
      var seen = new Map();
      this.lots.concat(this.leaving).forEach(function (lot) {
        // The ground of the whole city (plate 0) is always there.
        if (lot.plate === 0 || !(lot.at.h > 0.0005)) { return; }
        var plate = lot.plate === undefined ? null : c.ground[lot.plate];
        seen.set(lot.id, Object.assign({ id: lot.id, at: lot.at }, plate
          ? { color: plate.color, kerb: plate.kerb }
          : { look: lot.now, metric: lot.metric, name: c.files[lot.building].name, path: c.files[lot.building].path, roof: roofOf(c, lot.building), roofScale: c.rooftopScales[lot.building] }));
      });
      return seen;
    },

    /** The buildings on their way out, drawn after the ones of the plan. */
    addLeaving: function (c, leaving) {
      var gone = leaving.filter(function (lot) { return !lot.kerb; });
      var first = c.files.length;
      var grown = function (list) { var longer = new Float32Array(first + gone.length); longer.set(list); return longer; };
      var plates = c.ground.length - (leaving.length - gone.length);
      c.files = c.files.concat(gone.map(function (lot) { return Object.assign({ path: lot.path, name: lot.name }, lot.at); }));
      c.baseY = grown(c.baseY);
      c.heights = grown(c.heights);
      c.rooftopScales = new Float32Array(c.files.length).fill(1);
      this.leaving = leaving.map(function (lot) {
        var place = lot.kerb ? { plate: plates++ } : { building: first++, look: lot.look, wasLook: lot.look, now: Object.assign({}, lot.look) };
        return Object.assign({ id: lot.id, from: lot.at, to: null }, place);
      });
    },

    /** Gives every lot its two ends and draws the first moment, or the last one when nothing has to move. */
    startFrom: function (seen, leaving) {
      var self = this;
      var c = this.city;
      var changed = [];
      var moves = leaving.length > 0;
      this.lots.forEach(function (lot) {
        var before = seen.get(lot.id);
        // A folder can become a file of the same name, and the other way round.
        if (before && !!before.kerb !== (lot.plate !== undefined)) { before = null; }
        lot.to = self.placeOf(lot);
        lot.from = lot.plate === 0 ? lot.to : before?.at || null;
        lot.still = !!lot.from && samePlace(lot.from, lot.to);
        if (lot.building !== undefined) {
          self.dressLot(lot, before);
          lot.still = lot.still && sameLook(lot.look, lot.wasLook) && !lot.roofGrows;
          if (before?.metric && !sameMetric(before.metric, lot.metric)) { changed.push(lot); }
        }
        moves = moves || !lot.still;
      });
      if (changed.length <= Math.max(CHANGED.least, c.files.length * CHANGED.share)) {
        changed.forEach(function (lot) { lot.changed = true; lot.still = false; });
        moves = moves || changed.length > 0;
      }
      // The first city stands at once, as babia-boats' does; and every one for who asks for less motion.
      this.animation = !!(seen.size && moves && this.duration > 0 && !common().prefersReducedMotion?.());
      this.start_time = null;
      this.step(this.animation ? 0 : 1, true);
    },

    placeOf: function (lot) {
      var c = this.city;
      if (lot.building !== undefined) {
        var file = c.files[lot.building];
        return { x: file.x, z: file.z, w: file.w, d: file.d, y: file.y, h: file.h };
      }
      var plate = c.ground[lot.plate];
      return { x: plate.x, z: plate.z, w: plate.w, d: plate.d, y: plate.y0, h: plate.y1 - plate.y0 };
    },

    /** How a building is painted at both ends: its colour, its windows and its glow. */
    dressLot: function (lot, before) {
      var metric = this.metrics[lot.building];
      var color = this.city.color.set(lot.color);
      lot.metric = metric;
      lot.look = { r: color.r, g: color.g, b: color.b, windows: metric.windows, glow: metric.glow };
      lot.wasLook = before?.look || lot.look;
      lot.now = Object.assign({}, lot.look);
      // What stands on its roof is chosen by its size: new things grow at the end.
      lot.roofGrows = !before || before.roof !== roofOf(this.city, lot.building) || before.roofScale < 1;
    },

    /** Draws the city `t` of the way (0 to 1) from the one before; `all`: also what does not move. */
    step: function (t, all) {
      var self = this;
      var c = this.city;
      this.lots.concat(this.leaving).forEach(function (lot) {
        if (lot.still && !all) { return; }
        var ground = lot.plate !== undefined;
        lot.at = transitionAt(lot.from, lot.to, t, ground);
        var shown = lot.at.h > 0.0005;
        if (ground) { self.placeGround(lot, shown); } else { self.placeBuilding(lot, t, shown); }
        var mesh = lot.el?.babiaMesh;
        if (mesh) {
          var fill = ground ? 1 : FOOTPRINT_FILL;
          mesh.scale.set(Math.max(0.0005, lot.at.w * fill), Math.max(0.0005, lot.at.h), Math.max(0.0005, lot.at.d * fill));
          mesh.position.set(lot.at.x, lot.at.y + lot.at.h / 2, lot.at.z);
        }
      });
      [c.buildings, c.roofs, c.plates].forEach(function (mesh) {
        mesh.instanceMatrix.needsUpdate = true;
        // three caches the bounds it culls with.
        mesh.boundingSphere = null;
        mesh.boundingBox = null;
      });
      if (c.buildings.instanceColor) { c.buildings.instanceColor.needsUpdate = true; }
      c.data.needsUpdate = true;
      flushRooftops(c);
      this.moveNames();
    },

    placeGround: function (lot, shown) {
      var c = this.city;
      if (!shown) { c.plates.setMatrixAt(lot.plate, c.zero); return; }
      writePlate(c, c.plates, lot.plate, { x: lot.at.x, z: lot.at.z, w: lot.at.w, d: lot.at.d, y0: lot.at.y, y1: lot.at.y + lot.at.h });
    },

    placeBuilding: function (lot, t, shown) {
      var c = this.city;
      var index = lot.building;
      var at = lot.at;
      Object.assign(c.files[index], { x: at.x, z: at.z, w: at.w, d: at.d });
      c.baseY[index] = at.y;
      c.heights[index] = at.h;
      if (shown) {
        c.matrix.makeScale(at.w * FOOTPRINT_FILL, at.h, at.d * FOOTPRINT_FILL);
        c.matrix.setPosition(at.x, at.y, at.z);
      }
      c.buildings.setMatrixAt(index, shown ? c.matrix : c.zero);
      c.rooftopScales[index] = lot.roofGrows ? phaseAt('roof', t) : 1;
      writeCityRoof(c, index, shown);
      this.paintBuilding(lot, t);
    },

    paintBuilding: function (lot, t) {
      var c = this.city;
      var k = phaseAt('move', t);
      var now = lot.now;
      ['r', 'g', 'b', 'glow'].forEach(function (key) { now[key] = lerp(lot.wasLook[key], lot.look[key], k); });
      // A number of windows between two would redraw the whole wall at every frame.
      now.windows = (k < 0.5 ? lot.wasLook : lot.look).windows;
      var lit = lot.changed ? CHANGED.glow * Math.sin(Math.PI * phaseAt('pulse', t)) : 0;
      c.buildings.setColorAt(lot.building, c.color.setRGB(lerp(now.r, 1, lit), lerp(now.g, 1, lit), lerp(now.b, 1, lit)));
      c.data.setXY(lot.building, now.windows, now.glow + lit / 2);
    },

    /** The street names ride on their terraces; the one of a new folder grows with it. */
    moveNames: function () {
      var c = this.city;
      if (!c.names) { return; }
      if (!c.nameLots) {
        var byStation = new Map(this.lots.filter(function (lot) { return lot.plate !== undefined; })
          .map(function (lot) { return [c.ground[lot.plate].station, lot]; }));
        c.nameLots = c.names.codexrStreetNames.map(function (name) { return { name: name, lot: byStation.get(name.station) }; });
      }
      c.nameLots.forEach(function (entry) {
        var node = entry.name.node.object3D;
        if (!entry.lot || !node) { return; }
        var at = entry.lot.at;
        var to = entry.lot.to;
        node.position.set(
          entry.name.x + (at.x - at.w / 2) - (to.x - to.w / 2),
          entry.name.y + (at.y + at.h) - (to.y + to.h),
          entry.name.z + (at.z + at.d / 2) - (to.z + to.d / 2));
        node.scale.setScalar(entry.lot.from ? 1 : Math.max(0.0001, at.w / to.w));
      });
    }
  };
