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
  var CITY_FILL = { planar: 0.86, shared: 0.94, height: 0.34, minHeight: 0.02 };
  var PRODUCERS_WAIT_MS = 100;
  // Frames a replaced city outlives its successor's first one: with its last
  // material goes the program, and the new city would compile it again.
  var RETIRED_FRAMES = 3;

  // Cities drawn at one scale: name of the group -> { members, hues }.
  var scaleGroups = new Map();

  /** The box a chart has on its table, from its containment zone. */
  function cityBoxOf(zone, planar) {
    var share = planar || CITY_FILL.planar;
    var width = Number(zone?.targetWidth) > 0 ? zone.targetWidth * share : CITY_BOX.width;
    var depth = Number(zone?.targetDepth) > 0 ? zone.targetDepth * share : CITY_BOX.depth;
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

  function registerCodeCityComponent() {
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent || aframe.components?.[CODE_CITY_COMPONENT]) { return; }
    registerTextBatchComponent();
    aframe.registerComponent(CODE_CITY_COMPONENT, codeCityDefinition());
  }

  function codeCityDefinition() {
    return Object.assign({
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
        var shared = members.length > 1;
        var plans = members.map(function (member) { return planCity(member.tree.buildings, member.metrics, domain, member.box(), !!member.data.scaleGroup); });
        var unit = Math.min.apply(null, plans.map(unitSide));
        var most = Math.max.apply(null, plans.flatMap(function (plan) { return plan.weights; }));
        var scales = JSON.stringify([domain, unit]);
        members.forEach(function (member, index) {
          if (member !== self && member.scales === scales) { return; }
          member.scales = scales;
          if (shared) { shareFootprints(plans[index], unit, most); }
          member.draw(domain, plans[index]);
        });
      },

      zone: function () { return this.el.components?.[CONTAINMENT_COMPONENT]?.data || null; },

      /** Half a table is not much: a city that shares it takes more of its zone. */
      box: function () { return cityBoxOf(this.zone(), this.data.scaleGroup ? CITY_FILL.shared : CITY_FILL.planar); },

      zoneChanged: function (event) {
        if (event.target !== this.el || event.detail?.name !== CONTAINMENT_COMPONENT || !this.city) { return; }
        if (!sameBox(this.box(), this.city.box)) { this.drawGroup(); }
      },

      // -- Drawing -------------------------------------------------------------------

      draw: function (domain, plan) {
        var T = three();
        var box = this.box();
        var before = this.city;
        // On a table of another size, what is on screen may stand outside it.
        var seen = before && sameBox(before.box, box) ? this.onScreen() : new Map();
        var ids = this.lotIds(plan);
        var leaving = Array.from(seen).filter(function (entry) { return !ids.known.has(entry[0]); }).map(function (entry) { return entry[1]; });
        this.city = T ? this.buildCity(T, plan, box, leaving) : null;
        this.syncLots(plan, domain, ids);
        this.retire(before);
        if (this.city) { this.startFrom(seen, leaving); }
        this.interactions.update();
      },

      buildCity: function (T, plan, box, leaving) {
        var c = {
          files: plan.files, districts: plan.districts, hues: this.group()?.hues || this.hues, outside: plan.files.map(function () { return false; }),
          plateHeight: plan.plateHeight, box: box,
          baseY: Float32Array.from(plan.files, function (file) { return file.y; }),
          heights: Float32Array.from(plan.files, function (file) { return file.h; }),
          group: new T.Group(), matrix: new T.Matrix4(), color: new T.Color(),
          facadeDetail: this.facadeDetail, disposables: []
        };
        c.group.name = 'codexrCodeCity';
        buildPlates(c, leaving.filter(function (lot) { return lot.kerb; }).map(leavingPlate));
        // The names are written on the new plan, without what is on its way out.
        c.names = createStreetNames(c, { 'data-codexr-role': 'city street title' });
        this.addLeaving(c, leaving);
        buildCityBuildings(c, 'metrics');
        c.data = metricsAttribute(T, c.buildings.geometry, this.metrics.concat(leaving.filter(function (lot) { return !lot.kerb; }).map(function (lot) { return lot.look; })));
        buildRooftops(c);
        c.group.add(c.buildings, c.plates);
        c.group.traverse(function (node) {
          if (!node.isInstancedMesh) { return; }
          track(c, node);
          // The boxes of the buildings answer to the pointer and to who measures the chart.
          node.raycast = function () {};
          node.userData.codexrNotMeasured = true;
        });
        if (c.names) { this.el.appendChild(c.names); }
        this.el.object3D.add(c.group);
        return c;
      },

      /** The id of every building and folder of a plan; the same row has the same one in the next drawing. */
      lotIds: function (plan) {
        var known = new Set();
        var idOf = function (raw) {
          var base = 'boat-' + String(raw.uid ?? raw.name ?? 'lot');
          var id = base;
          for (var copy = 2; known.has(id); copy += 1) { id = base + '--' + copy; }
          known.add(id);
          return id;
        };
        var folders = this.tree.folders;
        return {
          known: known,
          ground: this.tree.ground ? idOf(this.tree.ground) : null,
          districts: plan.districts.map(function (district) { return folders.has(district.path) ? idOf(folders.get(district.path)) : null; }),
          buildings: this.tree.buildings.map(function (building) { return idOf(building.raw); })
        };
      },

      /** One entity per building and per folder, kept by its id from one drawing to the next. */
      syncLots: function (plan, domain, ids) {
        var self = this;
        var lots = [];
        if (this.tree.ground) { lots.push({ id: ids.ground, raw: this.tree.ground, plate: 0, color: DISTRICT.baseColor }); }
        plan.districts.forEach(function (district, index) {
          var station = DISTRICT.prefix + district.path;
          var plate = (self.city?.ground || []).findIndex(function (entry) { return entry.station === station; });
          if (ids.districts[index]) { lots.push({ id: ids.districts[index], raw: self.tree.folders.get(district.path), plate: plate, color: self.city?.ground[plate]?.kerb }); }
        });
        this.tree.buildings.forEach(function (building, index) {
          lots.push({ id: ids.buildings[index], raw: building.raw, building: index, color: metricColor(self.metrics[index].color, domain) });
        });
        this.lots = lots.map(function (lot) {
          var id = lot.id;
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
          if (ids.known.has(id)) { return; }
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
          // The change starts with its first frame: building the city takes a moment.
          this.start_time = this.start_time ?? Date.now();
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
    }, codeCityMotion);
  }
