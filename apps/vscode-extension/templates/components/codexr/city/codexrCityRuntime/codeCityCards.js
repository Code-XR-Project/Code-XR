// == codexrCityRuntime.js | codeCityCards (assembled per manifest.json; see COMPONENTS.md) ==
  // -- The city chart: what a building says of itself ----------------------------
  // Pointing at a building outlines it and shows its card; a click keeps the
  // card, on a folder too. The same surface as babia-boats' own interactions
  // (labels, togglePin, drop, update), because the room shares the clicked ones
  // through it (sharedInteractions.js) and the analyses with cards of their own
  // switch these off with `legend_scale` 0 (drill-down's inspectorCard.js).

  var CITY_CARD = { width: 2.3, scale: 1.5, rise: 0.05, letters: 36 };
  var CARD_FIELDS = [['height', 'height'], ['area', 'area'], ['color', 'color'], ['windows', 'windows'], ['glow', 'glow']];

  function cardValue(value) {
    if (value === undefined || value === null || value === '') { return '-'; }
    return typeof value === 'number' ? String(Math.round(value * 100) / 100) : String(value);
  }

  /** The card of a building or a folder: its name, where it is and its metrics. */
  function cityCardModel(lot, data) {
    var raw = lot.babiaRawData || {};
    var figure = lot.babiaFigure || {};
    if (isBranch(raw)) {
      return { title: figure.name, subtitle: 'folder', accentColor: figure.color, rows: [{ label: 'inside', value: String(raw.children.length) }] };
    }
    return {
      title: figure.name, subtitle: String(raw.relativePath || ''), accentColor: figure.color,
      rows: CARD_FIELDS.filter(function (field) { return hasField(data[field[0]]); }).map(function (field) {
        return { label: data[field[0]] + ' (' + field[1] + ')', value: cardValue(raw[data[field[0]]]) };
      })
    };
  }

  function CityInteractions(chart) {
    var self = this;
    this.chart = chart;
    this.labels = new Map();
    this.hovered = null;
    this.onEnter = function (event) { if (self.isLot(event.target) && !event.target.babiaFigure.children) { self.setHover(event.target); } };
    this.onLeave = function (event) { if (event.target === self.hovered) { self.setHover(null); } };
    this.onClick = function (event) { if (self.isLot(event.target)) { self.togglePin(event.target); } };
  }

  CityInteractions.prototype = {
    isLot: function (el) { return !!el?.id && this.chart.boxes.get(el.id) === el; },

    // The capture phase, as babia-boats does: what the room shares reads the pins after this.
    play: function () {
      var el = this.chart.el;
      el.addEventListener('mouseenter', this.onEnter, true);
      el.addEventListener('mouseleave', this.onLeave, true);
      el.addEventListener('click', this.onClick, true);
    },

    pause: function () {
      var el = this.chart.el;
      el.removeEventListener('mouseenter', this.onEnter, true);
      el.removeEventListener('mouseleave', this.onLeave, true);
      el.removeEventListener('click', this.onClick, true);
      this.setHover(null);
    },

    dispose: function () {
      this.pause();
      Array.from(this.labels.keys()).forEach(this.drop, this);
    },

    setHover: function (lot) {
      var before = this.hovered;
      if (before === lot) { return; }
      this.hovered = lot;
      if (before && !before.alreadyActive) { this.close(before); }
      if (lot) { this.open(lot); }
    },

    open: function (lot) {
      if (this.labels.has(lot)) { return this.labels.get(lot); }
      var label = { lot: lot, card: null, outline: null, figure: null };
      this.labels.set(lot, label);
      lot.legend = label;
      this.draw(label);
      this.place(label);
      return label;
    },

    close: function (lot) {
      var label = this.labels.get(lot);
      if (!label) { return; }
      this.labels.delete(lot);
      lot.legend = undefined;
      label.card?.holder.remove();
      if (label.outline) { this.chart.el.object3D.remove(label.outline); }
    },

    togglePin: function (lot) {
      if (lot.alreadyActive) { this.drop(lot); return; }
      lot.alreadyActive = true;
      var label = this.open(lot);
      this.chart.entitiesWithLegend.push({ entity: lot, label: label });
      this.chart.legendsActive.push(label);
    },

    drop: function (lot) {
      if (this.hovered === lot) { this.hovered = null; }
      if (lot.alreadyActive) {
        lot.alreadyActive = false;
        this.chart.entitiesWithLegend = this.chart.entitiesWithLegend.filter(function (entry) { return entry.entity !== lot; });
        this.chart.legendsActive = this.chart.legendsActive.filter(function (label) { return label.lot !== lot; });
      }
      this.close(lot);
    },

    /** Once per frame, and after a change of the data or the settings. */
    update: function () {
      var self = this;
      this.labels.forEach(function (label) {
        if (label.figure !== label.lot.babiaFigure || label.scale !== self.chart.data.legend_scale) { self.draw(label); }
        self.place(label);
      });
    },

    draw: function (label) {
      var T = three();
      var chart = this.chart;
      label.figure = label.lot.babiaFigure;
      label.scale = chart.data.legend_scale;
      if (!label.outline && T) {
        label.outline = new T.LineSegments(chart.outlineGeometry(), chart.outlineMaterial());
        label.outline.name = 'codexrCityLegendOutline';
        label.outline.raycast = function () {};
        chart.el.object3D.add(label.outline);
      }
      if (!(label.scale > 0)) {
        if (label.card) { label.card.holder.remove(); label.card = null; }
        return;
      }
      if (!label.card) {
        // Not a pick target: a card over a neighbour must not take its hover or its click.
        label.card = common().createTooltip({ width: CITY_CARD.width, raycastClass: '' });
        if (!label.card) { return; }
        label.card.holder = common().createEntity('a-entity', { 'data-codexr-role': 'city legend' });
        label.card.holder.appendChild(label.card.root);
        chart.el.appendChild(label.card.holder);
      }
      var model = cityCardModel(label.lot, chart.data);
      // The letters are as big as the longest name lets them be.
      var longest = model.rows.reduce(function (length, row) { return Math.max(length, row.label.length); }, 20);
      common().updateTooltip(label.card, model, '0 0 0', {
        columns: 1, width: CITY_CARD.width, rowLabelShare: 0.76, rowLabelLength: Math.min(CITY_CARD.letters, longest), rowValueLength: 10
      });
      label.card.holder.object3D?.scale.setScalar(label.scale * CITY_CARD.scale);
    },

    place: function (label) {
      var figure = label.lot.babiaMesh;
      if (!figure) { return; }
      if (label.outline) {
        label.outline.position.copy(figure.position);
        label.outline.scale.copy(figure.scale).multiplyScalar(1.004);
      }
      var holder = label.card?.holder;
      if (!holder?.object3D) { return; }
      var size = label.scale * CITY_CARD.scale;
      holder.object3D.position.set(figure.position.x, figure.position.y + figure.scale.y / 2 + CITY_CARD.rise + label.card.height * size / 2, figure.position.z);
      common().faceCameraYaw(holder, this.chart.el.sceneEl);
      common().drawOverScene(holder.object3D, common().OBJECT_LEGEND.renderOrder);
    }
  };
