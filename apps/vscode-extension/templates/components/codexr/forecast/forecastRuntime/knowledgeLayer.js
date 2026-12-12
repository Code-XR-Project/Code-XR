// == forecastRuntime.js | knowledgeLayer (assembled per manifest.json; see COMPONENTS.md) ==
  // The Knowledge layer (#640): the same city, coloured by who knows each
  // file instead of by the weather. Main owners get a colour-blind-safe
  // palette (Okabe & Ito) in the order of files owned; orphaned files (no
  // owner active in the last windows) are desaturated under one instanced
  // "ghost" shell; a banner states the truck factor. The weather is hidden
  // and not ticked while this layer is shown. Authors appear as initials
  // unless the panel's Names toggle is on (names never leave the machine:
  // the dataset is local). One draw call more than the weather city.
  // The data comes from src/core/forecast/forecastKnowledge.ts.

  // #988 adds the Climate layer (climateLayer.js), #1010 the Team layer (teamLayer.js).
  var LAYERS = ['weather', 'knowledge', 'climate', 'team'];
  // Okabe & Ito, the order chosen so the first two owners never pair red with green.
  var OWNER_PALETTE = ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#CC79A7', '#0072B2', '#D55E00'];
  var OWNER_OTHER = '#7d8796';
  var GHOST = { color: '#dbe4f0', opacity: 0.26, grow: 1.14, lift: 0.012, tint: '#4a5566', tintMix: 0.8, swatch: '#66727f' };
  var DIM = { color: '#151d29', mix: 0.78 };
  var BANNER = { y: 1.2, width: 4.6, height: 0.5, reserve: 0.16 };
  var LEGEND_OWNERS = 5;

  function finiteIndex(value, length) {
    var number = Number(value);
    return Number.isInteger(number) && number >= 0 && number < length ? number : -1;
  }

  /** The dataset's knowledge block made safe to draw, or null (older datasets have none). */
  function normalizeKnowledge(raw, rawFiles, files) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.authors) || !raw.truckFactor) {
      files.forEach(function (file) { file.knowledge = null; });
      return null;
    }
    var authors = raw.authors.map(function (author, index) {
      var name = typeof author?.name === 'string' && author.name ? author.name : 'Author ' + (index + 1);
      return {
        name: name,
        initials: typeof author?.initials === 'string' && author.initials ? author.initials : name.slice(0, 2),
        active: author?.active !== false,
        commits: Math.max(0, finiteOr(author?.commits, 0)),
        files: Math.max(0, finiteOr(author?.files, 0)),
        owned: Math.max(0, finiteOr(author?.owned, 0)),
        lastCommitAt: Number.isFinite(Number(author?.lastCommitAt)) && author.lastCommitAt !== null ? Number(author.lastCommitAt) : null
      };
    });
    var byPath = {};
    (rawFiles || []).forEach(function (file) { if (file && typeof file.path === 'string') { byPath[file.path] = file.knowledge; } });
    files.forEach(function (file) {
      var entry = byPath[file.path];
      var main = finiteIndex(entry?.main, authors.length);
      file.knowledge = entry && main >= 0 ? {
        main: main,
        orphaned: entry.orphaned === true,
        activeOwners: Math.max(0, finiteOr(entry.activeOwners, 0)),
        owners: (Array.isArray(entry.owners) ? entry.owners : []).filter(function (owner) {
          return finiteIndex(owner?.author, authors.length) >= 0;
        }).map(function (owner) {
          return {
            author: Number(owner.author),
            share: Math.max(0, Math.min(1, finiteOr(owner.share, 0))),
            doa: Math.max(0, Math.min(1, finiteOr(owner.doa, 0))),
            significant: owner.significant === true
          };
        })
      } : null;
    });
    var truck = raw.truckFactor;
    return {
      authors: authors,
      inactiveWindows: Math.max(1, finiteOr(raw.inactiveWindows, 3)),
      halfLifeWindows: Math.max(0, finiteOr(raw.halfLifeWindows, 3)),
      threshold: finiteOr(raw.threshold, 0.75),
      activeSince: Number.isFinite(Number(raw.activeSince)) && raw.activeSince !== null ? Number(raw.activeSince) : null,
      files: Math.max(0, finiteOr(raw.files, files.length)),
      orphaned: Math.max(0, finiteOr(raw.orphaned, 0)),
      singleOwner: Math.max(0, finiteOr(raw.singleOwner, 0)),
      truckFactor: {
        value: Math.max(0, finiteOr(truck.value, 0)),
        authors: (Array.isArray(truck.authors) ? truck.authors : []).filter(function (index) { return finiteIndex(index, authors.length) >= 0; }),
        orphanedShare: Math.max(0, Math.min(1, finiteOr(truck.orphanedShare, 0))),
        classic: { value: Math.max(0, finiteOr(truck.classic?.value, 0)) }
      }
    };
  }

  function ownerColor(index) {
    return index >= 0 && index < OWNER_PALETTE.length ? OWNER_PALETTE[index] : OWNER_OTHER;
  }

  function authorLabel(knowledge, index, showNames) {
    var author = knowledge?.authors?.[index];
    if (!author) { return '?'; }
    // #664: the scene font prints accented names as written; sceneText folds only what it lacks.
    return sceneText(showNames ? author.name : author.initials);
  }

  function listNames(names) {
    if (names.length <= 1) { return names.join(''); }
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  /** The banner's two lines (pure). */
  function truckFactorText(knowledge, showNames) {
    if (!knowledge) { return { title: '', detail: '' }; }
    var truck = knowledge.truckFactor;
    var share = percent(truck.orphanedShare);
    if (truck.value === 0) {
      return {
        title: 'Truck factor 0',
        detail: share + ' of files already have no active owner: nobody who knows them committed in the last ' + knowledge.inactiveWindows + ' windows.'
      };
    }
    var names = truck.authors.map(function (index) { return authorLabel(knowledge, index, showNames); });
    return {
      title: 'Truck factor ' + truck.value,
      detail: 'If ' + listNames(names) + ' left, ' + share + ' of files would have no active owner.'
    };
  }

  /** A building's colour in the Knowledge layer. */
  function knowledgeColor(file, focusAuthor) {
    var k = file.knowledge;
    if (!k) { return '#334155'; }
    var hex = ownerColor(k.main);
    if (k.orphaned) { hex = mixHex(hex, GHOST.tint, GHOST.tintMix); }
    if (focusAuthor !== null && focusAuthor !== undefined) {
      var knows = k.owners.some(function (owner) { return owner.author === focusAuthor && owner.significant; });
      if (!knows) { hex = mixHex(hex, DIM.color, DIM.mix); }
    }
    return hex;
  }

  /** The hover card of a file in the Knowledge layer (pure). */
  function knowledgeTooltipModel(file, knowledge, showNames) {
    if (!file) { return null; }
    var k = file.knowledge;
    if (!knowledge || !k) {
      return { title: String(file.path).split('/').pop(), subtitle: file.path, rows: [{ label: 'Owners', value: 'not known: recompute the forecast' }], accentColor: ACCENT };
    }
    var rows = [];
    k.owners.forEach(function (owner, i) {
      var author = knowledge.authors[owner.author];
      rows.push({
        label: i === 0 ? 'Owners' : '',
        value: authorLabel(knowledge, owner.author, showNames) + '   '
          + (owner.share <= 0 ? 'no recent commits' : (owner.share < 0.005 ? '<1%' : percent(owner.share)) + ' of recent commits')
          + (owner.significant ? ', owner' : '') + (author.active ? '' : ', inactive')
      });
    });
    var status = k.orphaned
      ? 'Orphaned: no owner committed in the last ' + knowledge.inactiveWindows + ' windows'
      : (k.activeOwners === 1 ? 'Only one active person knows this file' : k.activeOwners + ' active owners');
    rows.push({ label: 'Knowledge', value: status });
    rows.push({ label: 'Last 3 windows', value: (file.recent?.changes || 0) + ((file.recent?.changes || 0) === 1 ? ' commit by ' : ' commits by ') + (file.recent?.authors || 0) + ((file.recent?.authors || 0) === 1 ? ' author' : ' authors') });
    return {
      title: String(file.path).split('/').pop(),
      subtitle: file.path,
      rows: rows,
      accentColor: k.orphaned ? '#94a3b8' : ownerColor(k.main)
    };
  }

  /** The panel in the Knowledge layer: authors by files owned, the truck factor, the method (pure). */
  function knowledgePanelModel(dataset, showNames, focusAuthor) {
    var knowledge = dataset?.knowledge;
    if (!knowledge) {
      return {
        rows: [], metrics: [], backtestTitle: '', modelLine: '', trained: '',
        subtitle: dataset ? 'This forecast predates the Knowledge layer: press Recompute.' : ''
      };
    }
    var total = Math.max(1, knowledge.files);
    var rows = knowledge.authors.slice(0, TOP_LIST).map(function (author, index) {
      return {
        path: 'author:' + index,
        author: index,
        name: compact(authorLabel(knowledge, index, showNames) + (author.active ? '' : '  (inactive)'), 38),
        p: author.owned / total,
        value: String(author.owned),
        color: ownerColor(index),
        focused: focusAuthor === index
      };
    });
    var banner = truckFactorText(knowledge, showNames);
    var active = knowledge.authors.filter(function (author) { return author.active; }).length;
    var since = knowledge.activeSince ? new Date(knowledge.activeSince).toISOString().slice(0, 10) : null;
    return {
      rows: rows,
      metrics: [
        { label: 'Truck factor', value: String(knowledge.truckFactor.value) + '  (all-time ' + knowledge.truckFactor.classic.value + ')' },
        { label: 'Orphaned files', value: knowledge.orphaned + '  (' + percent(knowledge.orphaned / total) + ')' },
        { label: 'One active owner', value: knowledge.singleOwner + '  (' + percent(knowledge.singleOwner / total) + ')' },
        { label: 'Active authors', value: active + ' of ' + knowledge.authors.length },
        { label: 'Inactive after', value: knowledge.inactiveWindows + ' windows' },
        { label: 'Files', value: String(knowledge.files) }
      ],
      backtestTitle: banner.title + ': ' + banner.detail,
      modelLine: 'Degree of authorship (Fritz et al.), half-life ' + knowledge.halfLifeWindows + ' windows; owner above ' + percent(knowledge.threshold) + ' of the best.',
      trained: (since ? 'Active: committed since ' + since + '. ' : '') + 'Colour = main owner; grey ghosts = orphaned.',
      subtitle: 'Main owners by files owned (select one to highlight their files)'
    };
  }

  // ---- Scene --------------------------------------------------------------------

  function buildKnowledge(v) {
    var T = three();
    var orphans = [];
    v.files.forEach(function (file, index) { if (file.knowledge?.orphaned) { orphans.push(index); } });
    var box = trackResource(v, new T.BoxGeometry(1, 1, 1));
    box.translate(0, 0.5, 0);
    var material = trackResource(v, new T.MeshBasicMaterial({ color: GHOST.color, transparent: true, opacity: GHOST.opacity, depthWrite: false }));
    var ghosts = new T.InstancedMesh(box, material, Math.max(1, orphans.length));
    ghosts.count = orphans.length;
    ghosts.name = 'forecastGhosts';
    orphans.forEach(function (index, i) {
      var lot = v.lots[index];
      v.matrix.makeScale(lot.w * GHOST.grow, v.heights[index] + GHOST.lift * 2, lot.d * GHOST.grow);
      v.matrix.setPosition(lot.x, v.baseY[index] - GHOST.lift, lot.z);
      ghosts.setMatrixAt(i, v.matrix);
    });
    ghosts.instanceMatrix.needsUpdate = true;
    ghosts.visible = false;
    v.ghosts = ghosts;
    v.group.add(ghosts);
    buildBanner(v);
    buildKnowledgeLegend(v);
  }

  function buildBanner(v) {
    var home = { x: 0, y: BANNER.y, z: CITY.z - CITY.depth / 2 - 0.15 };
    var banner = entity('a-entity', { position: home.x + ' ' + home.y + ' ' + home.z, visible: 'false' });
    banner.appendChild(entity('a-plane', { width: BANNER.width, height: BANNER.height, material: 'color: #0b1220; opacity: 0.9; transparent: true; shader: flat' }));
    banner.appendChild(entity('a-plane', { position: (-BANNER.width / 2 + 0.012) + ' 0 0.001', width: 0.024, height: BANNER.height, material: 'color: ' + OWNER_PALETTE[0] + '; shader: flat' }));
    v.bannerTitle = text('', (-BANNER.width / 2 + 0.14) + ' 0.1 0.002', 2.6, '#f8fafc', 'left', 22);
    v.bannerDetail = text('', (-BANNER.width / 2 + 0.14) + ' -0.11 0.002', 4.2, '#cbd5e1', 'left', 66);
    banner.appendChild(v.bannerTitle);
    banner.appendChild(v.bannerDetail);
    refs.root.appendChild(banner);
    v.overlayEls.push(banner);
    v.banner = banner;
    // #651: placed first and never moved; the file card steps aside from it.
    // The banner is a fixed, wide plane, not one that turns to the viewer, so
    // the placer measures it on its own axis ('fixed'); it still reserves a
    // margin round itself for the text's own bounds.
    placeOverlay(v, 'banner', banner, {
      width: BANNER.width + BANNER.reserve, height: BANNER.height + BANNER.reserve, priority: OVERLAY_PRIORITY.banner, candidates: [[0, 0]], facing: 'fixed'
    }, home);
  }

  /** Owner swatches on the caption lectern, beside the weather legend it replaces. */
  function buildKnowledgeLegend(v) {
    var legend = entity('a-entity', { visible: 'false' });
    v.legendItems = [];
    for (var i = 0; i < LEGEND_OWNERS + 1; i += 1) {
      var x = -CAPTION.width / 2 + 0.16 + i * 0.74;
      var swatch = entity('a-circle', { position: x + ' -0.085 0.002', radius: 0.03, material: 'color: #ffffff; shader: flat' });
      var label = text('', (x + 0.06) + ' -0.085 0.002', 1.0, '#cbd5e1', 'left', 30);
      legend.appendChild(swatch);
      legend.appendChild(label);
      v.legendItems.push({ swatch: swatch, label: label });
    }
    v.caption.appendChild(legend);
    v.knowledgeLegend = legend;
  }

  function setWeatherVisible(v, visible) {
    [v.clouds, v.rain, v.glints, v.sun, v.flashLight].forEach(function (object) { if (object) { object.visible = visible; } });
    (v.weather?.cells || []).forEach(function (cell) { if (cell.bolt && !visible) { cell.bolt.visible = false; } });
    if (v.flashLight && !visible) { v.flashLight.intensity = 0; }
  }

  /** Shows the selected layer: weather, knowledge or climate (#988) objects, labels, caption, banner. */
  function applyLayer(v) {
    if (!v) { return; }
    var knowledge = state.layer === 'knowledge';
    var climate = state.layer === 'climate';
    var weather = state.layer === 'weather';
    setWeatherVisible(v, weather);
    if (weather && !state.motion) { settleWeather(v); }
    setClimateVisible(v, climate);
    if (climate && !state.motion) { settleClimate(v); }
    if (v.ghosts) { v.ghosts.visible = knowledge; }
    setNodeVisible(v.weatherLegend, weather);
    setNodeVisible(v.knowledgeLegend, knowledge);
    setNodeVisible(v.climateLegend, climate);
    // During a Briefing tour the banner stands down: the tour frames each stop
    // with its own caption card, which the banner would sit behind, and the
    // truck factor is one of the tour's stops anyway (#646 x #651).
    setNodeVisible(v.banner, knowledge && !!v.dataset.knowledge && !state.touring);
    // The banner appearing or going changes where the card may sit (#651).
    v.placer?.refresh();
    applyTeamLayer(v);
    paintCity(v);
    renderOverlays(v);
    var focus = state.focusPath ? v.files.findIndex(function (file) { return file.path === state.focusPath; }) : -1;
    if (v.hoverIndex >= 0 || focus >= 0) { showTooltip(v, v.hoverIndex >= 0 ? v.hoverIndex : focus); }
  }

  /** Caption and banner of the Knowledge layer. */
  function renderKnowledgeOverlays(v) {
    v.labels.forEach(function (label) { setNodeVisible(label.el, false); });
    if (!v.legendItems) { return; }
    var knowledge = v.dataset.knowledge;
    var banner = truckFactorText(knowledge, state.showNames);
    setText(v.bannerTitle, banner.title);
    setText(v.bannerDetail, banner.detail);
    setText(v.captionTitle, 'CODE FORECAST  -  Who knows each file');
    setText(v.captionSub, knowledge
      ? 'Colour: main owner by degree of authorship, recent commits weigh more. Grey ghosts: no owner active in the last ' + knowledge.inactiveWindows + ' windows.'
      : 'This forecast predates the Knowledge layer: recompute it to see who knows each file.');
    v.legendItems.forEach(function (item, i) {
      var owners = knowledge ? Math.min(LEGEND_OWNERS, knowledge.authors.length) : 0;
      var orphanItem = i === owners;
      var author = i < owners ? i : -1;
      var shown = !!knowledge && (author >= 0 || orphanItem);
      setNodeVisible(item.swatch, shown);
      setNodeVisible(item.label, shown);
      if (!shown) { return; }
      item.swatch.setAttribute('material', 'color', author >= 0 ? ownerColor(author) : GHOST.swatch);
      setText(item.label, author >= 0 ? compact(authorLabel(knowledge, author, state.showNames), 20) + (knowledge.authors[author].active ? '' : ' (inactive)') : 'Orphaned');
    });
  }

  function knowledgeSnapshot(v) {
    if (!v) { return null; }
    var shownLegend = (v.legendItems || []).filter(function (item) { return item.label.getAttribute('visible') !== 'false' && item.label.getAttribute('visible') !== false; });
    return {
      available: !!v.dataset.knowledge,
      ghosts: v.ghosts ? v.ghosts.count : 0,
      ghostsVisible: !!v.ghosts?.visible,
      weatherVisible: !!v.clouds?.visible,
      banner: v.banner?.getAttribute('visible') === 'false' || v.banner?.getAttribute('visible') === false ? '' : (v.bannerTitle?.getAttribute('value') + ' | ' + v.bannerDetail?.getAttribute('value')),
      legend: shownLegend.map(function (item) { return item.label.getAttribute('value'); })
    };
  }

  // ---- Controls -----------------------------------------------------------------

  function setLayer(layer) {
    if (LAYERS.indexOf(layer) < 0 || layer === state.layer) { return; }
    state.layer = layer;
    state.focusAuthor = null;
    state.focusDistrict = null;
    applyLayer(view);
    renderPanel();
  }

  function setShowNames(show) {
    state.showNames = !!show;
    if (view && state.layer !== 'weather') {
      renderOverlays(view);
      if (view.cardIndex >= 0) { showTooltip(view, view.cardIndex); }
    }
    // The ghosts' labels, the HUD's people and a running newcomer tour's card name people too (#1010).
    if (tour.active && tour.source === 'team' && view?.tourCard) {
      fillTourCard(view.tourCard, teamTourCardModel(tour.stops[tour.index], tour.index, tour.stops.length));
      renderTourHud();
    }
    renderTeamHud();
    renderPanel();
  }

  function focusAuthorRow(index) {
    var entry = refs.pageRows?.[index];
    if (!entry || entry.author === undefined) { return; }
    state.focusAuthor = state.focusAuthor === entry.author ? null : entry.author;
    if (view) { paintCity(view); }
    renderPanel();
  }

  function buildLayerControls(panel) {
    panel.appendChild(text('Layer', PANEL.left + ' ' + PANEL.layerY + ' 0.02', 1.6, '#94a3b8', 'left', 16));
    // Four layers since #988 and #1010: Weather / Knowledge / Climate / Team,
    // left of the Briefing tour button (#646, x 1.9..2.95).
    refs.layerWeather = panelButton('Weather', -1.66, PANEL.layerY, 0.98, function () { setLayer('weather'); });
    refs.layerKnowledge = panelButton('Knowledge', -0.54, PANEL.layerY, 1.12, function () { setLayer('knowledge'); });
    refs.layerClimate = panelButton('Climate', 0.58, PANEL.layerY, 0.98, function () { setLayer('climate'); });
    refs.names = panelButton('Show names', 0.2, PANEL.headerY, 1.9, function () { setShowNames(!state.showNames); });
    [refs.layerWeather, refs.layerKnowledge, refs.layerClimate, refs.names].forEach(function (button) { panel.appendChild(button.el); });
    buildTeamControls(panel);
  }

  /** A hidden button must not catch the pointer either. */
  function setButtonShown(button, shown) {
    setNodeVisible(button.el, shown);
    button.el.classList?.[shown ? 'add' : 'remove']?.(RAYCAST_CLASS);
  }

  function renderLayerControls() {
    if (!refs.layerWeather) { return; }
    var knowledge = state.layer === 'knowledge';
    var weather = state.layer === 'weather';
    refs.layerWeather.el.setAttribute('material', 'color', weather ? BUTTON_ACTIVE : BUTTON_IDLE);
    refs.layerKnowledge.el.setAttribute('material', 'color', knowledge ? BUTTON_ACTIVE : BUTTON_IDLE);
    refs.layerClimate.el.setAttribute('material', 'color', state.layer === 'climate' ? BUTTON_ACTIVE : BUTTON_IDLE);
    setButtonShown(refs.tabFix, weather);
    setButtonShown(refs.tabChange, weather);
    // Names on request, unless the host anonymised the history (pseudonyms only, #1009).
    setButtonShown(refs.names, knowledge || (state.layer === 'team' && team.data?.authorNames !== 'anonymous'));
    renderTeamControls();
    setText(refs.names.label, state.showNames ? 'Show initials' : 'Show names');
  }
