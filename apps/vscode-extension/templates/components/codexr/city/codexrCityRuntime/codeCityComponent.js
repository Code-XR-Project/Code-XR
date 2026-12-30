// == codexrCityRuntime.js | codeCityComponent (assembled per manifest.json; see COMPONENTS.md) ==
  // -- The city chart: the `codexr-code-city` component --------------------------
  // It takes the place of babia-boats: the same producer (`from`), the same
  // five fields and the same contract for whoever reads the chart (`boxes`,
  // `figures`, `interactions`, `animation`, `duration`, and per element `id`,
  // `babiaRawData` and `babiaFigure`), drawn with the shared city.
  //
  // A building has no mesh of its own: the walls, parapets, rooftops and plates
  // are InstancedMeshes. What the pointer, the cards and the other runtimes find
  // is one entity per building and per folder with an invisible box.
  //
  // The city is laid out in metres for the zone it stands in, so the table never
  // scales it (the chart's fit is 'self', chartFitProfiles.js).

  var CODE_CITY_COMPONENT = 'codexr-code-city';
  var CONTAINMENT_COMPONENT = 'codexr-chart-containment';
  // The share of its zone a city takes, and how tall its tallest building is.
  var CITY_FILL = { planar: 0.86, height: 0.34, minHeight: 0.02 };
  var PRODUCERS_WAIT_MS = 100;
  // Frames a replaced city outlives its successor's first one: with its last
  // material goes the program, and the new city would compile it again.
  var RETIRED_FRAMES = 3;

  // Cities drawn at one scale: name of the group -> { members, hues }.
  var scaleGroups = new Map();

  /** The box a chart has on its table, from its containment zone. */
  function cityBoxOf(zone) {
    var width = Number(zone?.targetWidth) > 0 ? zone.targetWidth * CITY_FILL.planar : CITY_BOX.width;
    var depth = Number(zone?.targetDepth) > 0 ? zone.targetDepth * CITY_FILL.planar : CITY_BOX.depth;
    var maxHeight = (Number(zone?.targetHeight) > 0 ? zone.targetHeight : 1.8) * CITY_FILL.height;
    return { width: width, depth: depth, maxHeight: maxHeight, minHeight: CITY_FILL.minHeight };
  }

  function sameBox(a, b) { return !!a && !!b && a.width === b.width && a.depth === b.depth && a.maxHeight === b.maxHeight; }

  /** The producer of an entity: the component of it that hands data to others. */
  function producerOf(id) {
    var components = (id && root.document?.getElementById?.(id)?.components) || {};
    var name = Object.keys(components).reverse().find(function (key) { return components[key]?.notiBuffer; });
    return name ? components[name] : null;
  }

  function parseRows(value) {
    if (typeof value !== 'string') { return value; }
    try { return JSON.parse(value); } catch { return []; }
  }

  function lerp(from, to, t) { return from + (to - from) * t; }

  function registerCodeCityComponent() {
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent || aframe.components?.[CODE_CITY_COMPONENT]) { return; }
    registerTextBatchComponent();
    aframe.registerComponent(CODE_CITY_COMPONENT, codeCityDefinition());
  }

  function codeCityDefinition() {
    return {
      schema: {
        data: { type: 'string' },
        from: { type: 'string' },
        area: { type: 'string' },
        height: { type: 'string' },
        color: { type: 'string' },
        windows: { type: 'string' },
        glow: { type: 'string' },
        // 0 hides the cards (another runtime shows its own).
        legend_scale: { type: 'number', default: 0.25 },
        // Cities with the same name here share their scales (the two sides of a comparison).
        scaleGroup: { type: 'string' }
      },

      visProperties: ['height', 'area', 'color', 'windows', 'glow'],
      duration: 2000,

      init: function () {
        this.boxes = new Map();
        this.figures = [];
        this.entitiesWithLegend = [];
        this.legendsActive = [];
        this.interactions = new CityInteractions(this);
        this.babiaMetadata = { id: 0 };
        this.animation = false;
        this.retired = [];
        this.hues = new Map();
        this.shared = { disposables: [] };
        this.zoneChanged = this.zoneChanged.bind(this);
        this.el.addEventListener('componentchanged', this.zoneChanged);
        this.el.addEventListener('componentinitialized', this.zoneChanged);
        this.watchBudget();
      },

      update: function (before) {
        if (this.data.scaleGroup !== before.scaleGroup) { this.joinGroup(before.scaleGroup); }
        if (this.data.data !== before.data || (!this.data.data && this.data.from !== before.from)) {
          this.unsubscribe();
          if (this.data.data) { this.processData(parseRows(this.data.data)); return; }
          this.waiting = !this.subscribe();
          if (this.waiting) { this.processData([]); }
          return;
        }
        var data = this.data;
        if (this.newData && this.visProperties.some(function (field) { return data[field] !== before[field]; })) {
          this.processData(this.newData);
        } else {
          this.interactions.update();
        }
      },

      /** False while the entity named by `from` has no producer yet. */
      subscribe: function () {
        var producer = producerOf(this.data.from);
        if (!producer) { return !this.data.from; }
        this.producer = producer;
        if (producer.notiBuffer.data === undefined && this.boxes.size) { this.processData([]); }
        this.subscription = producer.notiBuffer.register(this.processData.bind(this));
        return true;
      },

      unsubscribe: function () {
        this.producer?.notiBuffer.unregister(this.subscription);
        this.producer = null;
        this.waiting = false;
      },

      processData: function (tree) {
        this.newData = tree;
        this.babiaMetadata = { id: this.babiaMetadata.id + 1 };
        this.tree = flattenTree(tree);
        this.metrics = readMetrics(this.tree.buildings, this.data);
        this.domain = metricDomain(this.metrics);
        this.drawGroup();
      },

      // -- Scales ------------------------------------------------------------------

      leaveGroup: function (name) {
        var group = scaleGroups.get(name);
        group?.members.delete(this);
        if (group && !group.members.size) { scaleGroups.delete(name); }
      },

      group: function () { return scaleGroups.get(this.data.scaleGroup) || null; },

      joinGroup: function (before) {
        this.leaveGroup(before);
        if (!this.data.scaleGroup) { return; }
        if (!scaleGroups.has(this.data.scaleGroup)) { scaleGroups.set(this.data.scaleGroup, { members: new Set(), hues: new Map() }); }
        this.group().members.add(this);
      },

      /**
       * Draws this city, and the others of its group whose scale it moved: the
       * tallest building, the largest footprint and the reddest one are the
       * group's, and so is how many metres a unit of footprint takes.
       */
      drawGroup: function () {
        var self = this;
        var members = Array.from(this.group()?.members || [this]).filter(function (member) { return member.domain; });
        var domain = mergeDomains(members.map(function (member) { return member.domain; }));
        var limit = null;
        if (members.length > 1) {
          members.forEach(function (member) {
            var scale = planCity(member.tree.buildings, member.metrics, domain, cityBoxOf(member.zone()), null).scale;
            if (scale) { limit = limit ? { sx: Math.min(limit.sx, scale.sx), sz: Math.min(limit.sz, scale.sz) } : scale; }
          });
        }
        var scales = JSON.stringify([domain, limit]);
        members.forEach(function (member) {
          if (member !== self && member.scales === scales) { return; }
          member.scales = scales;
          member.draw(domain, limit);
        });
      },

      zone: function () { return this.el.components?.[CONTAINMENT_COMPONENT]?.data || null; },

      zoneChanged: function (event) {
        if (event.target !== this.el || event.detail?.name !== CONTAINMENT_COMPONENT || !this.city) { return; }
        if (!sameBox(cityBoxOf(this.zone()), this.city.box)) { this.drawGroup(); }
      },

      // -- Drawing -------------------------------------------------------------------

      draw: function (domain, limit) {
        var T = three();
        var box = cityBoxOf(this.zone());
        var before = this.city;
        var plan = planCity(this.tree.buildings, this.metrics, domain, box, limit);
        this.city = T ? this.buildCity(T, plan, box, domain) : null;
        this.syncLots(plan, domain);
        this.retire(before);
        if (this.city) {
          this.animation = this.startFrom(before);
          this.start_time = Date.now();
          this.step(this.animation ? 0 : 1);
        }
        this.interactions.update();
      },

      buildCity: function (T, plan, box, domain) {
        var c = {
          files: plan.files, districts: plan.districts, hues: this.group()?.hues || this.hues, outside: plan.files.map(function () { return false; }),
          plateHeight: plan.plateHeight, box: box,
          baseY: Float32Array.from(plan.files, function (file) { return file.y; }),
          heights: Float32Array.from(plan.files, function (file) { return file.h; }),
          group: new T.Group(), matrix: new T.Matrix4(), color: new T.Color(),
          facadeDetail: this.facadeDetail, disposables: []
        };
        c.group.name = 'codexrCodeCity';
        buildCityBuildings(c, 'metrics');
        metricsAttribute(T, c.buildings.geometry, this.metrics);
        this.metrics.forEach(function (metric, index) { c.buildings.setColorAt(index, c.color.set(metricColor(metric.color, domain))); });
        buildRooftops(c);
        buildPlates(c);
        c.group.add(c.buildings, c.plates);
        c.group.traverse(function (node) {
          if (!node.isInstancedMesh) { return; }
          track(c, node);
          // The boxes of the buildings answer to the pointer and to who measures the chart.
          node.raycast = function () {};
          node.userData.codexrNotMeasured = true;
        });
        c.names = createStreetNames(c, { 'data-codexr-role': 'city street title' });
        if (c.names) { this.el.appendChild(c.names); }
        this.el.object3D.add(c.group);
        return c;
      },

      /** One entity per building and per folder, kept by its id from one drawing to the next. */
      syncLots: function (plan, domain) {
        var self = this;
        var ids = new Set();
        var idOf = function (raw) {
          var base = 'boat-' + String(raw.uid ?? raw.name ?? 'lot');
          var id = base;
          for (var copy = 2; ids.has(id); copy += 1) { id = base + '--' + copy; }
          ids.add(id);
          return id;
        };
        var lots = [];
        if (this.tree.ground) { lots.push({ raw: this.tree.ground, plate: 0, color: DISTRICT.baseColor }); }
        plan.districts.forEach(function (district) {
          var folder = self.tree.folders.get(district.path);
          var station = DISTRICT.prefix + district.path;
          var plate = (self.city?.ground || []).findIndex(function (entry) { return entry.station === station; });
          if (folder) { lots.push({ raw: folder, plate: plate, color: self.city?.ground[plate]?.kerb }); }
        });
        this.tree.buildings.forEach(function (building, index) {
          lots.push({ raw: building.raw, building: index, color: metricColor(self.metrics[index].color, domain) });
        });
        this.lots = lots.map(function (lot) {
          var id = idOf(lot.raw);
          var file = lot.building === undefined ? null : plan.files[lot.building];
          var plate = file ? null : self.city?.ground[lot.plate];
          lot.el = self.lotElement(id);
          lot.el.babiaRawData = lot.raw;
          lot.el.babiaFigure = {
            id: id, rawData: lot.raw, name: String(lot.raw.name ?? lot.raw.uid ?? ''), color: lot.color,
            width: file ? file.w * FOOTPRINT_FILL : plate?.w, depth: file ? file.d * FOOTPRINT_FILL : plate?.d,
            height: file ? file.h : plan.plateHeight
          };
          if (!file) { lot.el.babiaFigure.children = lot.raw.children; }
          return lot;
        });
        this.boxes.forEach(function (el, id) {
          if (ids.has(id)) { return; }
          self.interactions.drop(el);
          self.boxes.delete(id);
          el.remove();
        });
        // A new list each time: the evolution movie waits for it to change.
        this.figures = this.lots.map(function (lot) { return lot.el.babiaFigure; });
      },

      lotElement: function (id) {
        var known = this.boxes.get(id);
        if (known) { return known; }
        var T = three();
        var el = common().createEntity('a-entity', { id: id, class: 'babiaxraycasterclass' });
        this.boxes.set(id, el);
        this.el.appendChild(el);
        if (T) {
          el.babiaMesh = new T.Mesh(this.boxGeometry(), this.boxMaterial());
          el.setObject3D('mesh', el.babiaMesh);
        }
        return el;
      },

      once: function (name, make) { return this.shared[name] || (this.shared[name] = track(this.shared, make(three()))); },
      boxGeometry: function () { return this.once('box', function (T) { return new T.BoxGeometry(1, 1, 1); }); },
      boxMaterial: function () { return this.once('unseen', function (T) { return new T.MeshBasicMaterial({ visible: false }); }); },
      outlineGeometry: function () { var box = this.boxGeometry(); return this.once('edges', function (T) { return new T.EdgesGeometry(box); }); },
      outlineMaterial: function () { return this.once('line', function (T) { return new T.LineBasicMaterial({ color: '#f8fafc' }); }); },

      // -- Moving from one dataset to the next -------------------------------------

      /** Remembers where every building and folder was; true when something has to move. */
      startFrom: function (before) {
        var last = this.last;
        var c = this.city;
        this.last = new Map();
        var moves = false;
        this.lots.forEach(function (lot) {
          var file = lot.building === undefined ? null : c.files[lot.building];
          var plate = file ? null : c.ground[lot.plate];
          var to = file
            ? { x: file.x, z: file.z, w: file.w, d: file.d, y: file.y, h: file.h }
            : { x: plate.x, z: plate.z, w: plate.w, d: plate.d, y: plate.y0, h: plate.y1 - plate.y0 };
          // A building that was not there rises from the ground.
          var from = last?.get(lot.el.id) || (file ? Object.assign({}, to, { h: 0 }) : to);
          lot.from = from;
          lot.to = to;
          this.last.set(lot.el.id, to);
          moves = moves || Object.keys(to).some(function (key) { return Math.abs(from[key] - to[key]) > 1e-5; });
        }, this);
        // The first city stands at once, as babia-boats' does.
        return !!(before && before.files.length && moves && this.duration > 0);
      },

      /** Draws the city `t` of the way (0 to 1) from the one before. */
      step: function (t) {
        var c = this.city;
        this.lots.forEach(function (lot) {
          var from = lot.from;
          var to = lot.to;
          var at = { x: lerp(from.x, to.x, t), z: lerp(from.z, to.z, t), w: lerp(from.w, to.w, t), d: lerp(from.d, to.d, t), y: lerp(from.y, to.y, t), h: lerp(from.h, to.h, t) };
          var fill = 1;
          if (lot.building !== undefined) {
            var index = lot.building;
            fill = FOOTPRINT_FILL;
            Object.assign(c.files[index], { x: at.x, z: at.z, w: at.w, d: at.d });
            c.baseY[index] = at.y;
            c.heights[index] = at.h;
            var shown = at.h > 0.0005;
            c.matrix.makeScale(shown ? at.w * fill : 0.00001, shown ? at.h : 0.00001, shown ? at.d * fill : 0.00001);
            c.matrix.setPosition(at.x, at.y, at.z);
            c.buildings.setMatrixAt(index, c.matrix);
            writeCityRoof(c, index, shown);
          } else {
            writePlate(c, c.plates, lot.plate, { x: at.x, z: at.z, w: at.w, d: at.d, y0: at.y, y1: at.y + at.h });
          }
          var mesh = lot.el.babiaMesh;
          if (mesh) {
            mesh.scale.set(at.w * fill, Math.max(0.0005, at.h), at.d * fill);
            mesh.position.set(at.x, at.y + at.h / 2, at.z);
          }
        });
        [c.buildings, c.roofs, c.plates].forEach(function (mesh) {
          mesh.instanceMatrix.needsUpdate = true;
          // three caches the bounds it culls with.
          mesh.boundingSphere = null;
          mesh.boundingBox = null;
        });
        flushRooftops(c);
        this.moveNames(t);
      },

      /** The street names ride on their terraces. */
      moveNames: function (t) {
        var c = this.city;
        if (!c.names) { return; }
        if (!c.nameLots) {
          var byStation = new Map(this.lots.filter(function (lot) { return lot.plate !== undefined; })
            .map(function (lot) { return [c.ground[lot.plate].station, lot]; }));
          c.nameLots = c.names.codexrStreetNames.map(function (name) { return { name: name, lot: byStation.get(name.station) }; });
        }
        c.nameLots.forEach(function (entry) {
          var from = entry.lot?.from;
          var to = entry.lot?.to;
          if (!to || !entry.name.node.object3D) { return; }
          var back = 1 - t;
          entry.name.node.object3D.position.set(
            entry.name.x + back * ((from.x - from.w / 2) - (to.x - to.w / 2)),
            entry.name.y + back * (from.y - to.y),
            entry.name.z + back * ((from.z + from.d / 2) - (to.z + to.d / 2)));
        });
      },

      retire: function (city) {
        if (!city) { return; }
        this.el.object3D.remove(city.group);
        city.names?.remove();
        this.retired.push({ city: city, frames: RETIRED_FRAMES });
      },

      tick: function (time) {
        if (this.waiting && !(time < this.nextLook)) {
          this.nextLook = time + PRODUCERS_WAIT_MS;
          this.waiting = !this.subscribe();
        }
        if (this.retired.length) {
          this.retired = this.retired.filter(function (entry) {
            entry.frames -= 1;
            if (entry.frames <= 0) { common().disposeTracked(entry.city); }
            return entry.frames > 0;
          });
        }
        if (this.animation) {
          var t = Math.min(1, (Date.now() - this.start_time) / this.duration);
          this.step(t);
          this.animation = t < 1;
        }
        if (this.interactions.labels.size) { this.interactions.update(); }
      },

      /** Rooms and brick on the facades, while the frame rate holds. */
      watchBudget: function () {
        var detail = { value: 1 };
        this.facadeDetail = detail;
        this.leaveBudget = root.CodeXRRenderBudgetRuntime?.subscribe?.(function (snapshot) {
          detail.value = snapshot?.quality === 'static' ? 0 : 1;
        });
      },

      play: function () { this.interactions.play(); },
      pause: function () { this.interactions.pause(); },

      remove: function () {
        this.interactions.dispose();
        this.unsubscribe();
        this.leaveGroup(this.data.scaleGroup);
        if (typeof this.leaveBudget === 'function') { this.leaveBudget(); }
        this.el.removeEventListener('componentchanged', this.zoneChanged);
        this.el.removeEventListener('componentinitialized', this.zoneChanged);
        this.boxes.forEach(function (el) { el.remove(); });
        this.boxes.clear();
        this.retire(this.city);
        this.city = null;
        this.retired.forEach(function (entry) { common().disposeTracked(entry.city); });
        this.retired = [];
        common().disposeTracked(this.shared);
      }
    };
  }
