// == dependencyGraphRuntime.js | architectureSmells (assembled per manifest.json; see COMPONENTS.md) ==
  // Architecture smells overlay (#624, docs/dependency-graph/ARCHITECTURE_SMELLS.md).
  // The report is computed on the host (src/core/dependencies/architectureSmells.ts)
  // and travels inside the project dataset as `architectureSmells`; this part
  // only projects it onto what the table draws and paints it:
  //   cycles -> rose edges with pulses travelling toward each target + a ring
  //             on every module (or folder box) that sits in a cycle;
  //   hubs   -> a steel-blue ring around the node, sized by fan-in;
  //   SDP    -> amber edges with an arrow head;
  // plus a ranked list board beside the table (click to focus, hover to read).
  // The toggle is local to this device, like Detail.
  var SMELL_COLORS = { cycle: '#fb7185', hub: '#7dd3fc', sdp: '#f59e0b' };
  var SMELL_SEVERITY_COLORS = { high: '#fb7185', medium: '#fbbf24', low: '#94a3b8' };
  var SMELL_KIND_TAGS = { cycle: 'CYCLE', hub: 'HUB', 'sdp-violation': 'SDP' };
  // The board stands beside the table, clear of it: at x -3.95 its 2.7 m
  // width (turned 28 degrees) reached 0.5 m over the table's left edge (3.3)
  // and its lower half went through the table top, which hid the footer
  // that explains the hovered smell.
  var SMELL_BOARD = { x: -4.65, y: 1.38, z: 0.25, yaw: 28, width: 2.7, rowHeight: 0.27, rows: 8 };
  var SMELL_FALLBACK_LIMITS = { cycleEdges: 240, sdpEdges: 40, rings: 40, animate: true };
  var smellState = { enabled: false, focusId: null, hoverId: null, page: 0, pendingRevealId: null };

  function currentSmellReport() {
    var dataset = state.projectDataset || (state.dataset?.targetType === 'directory' ? state.dataset : null);
    var report = dataset?.architectureSmells;
    return report && Array.isArray(report.smells) ? report : null;
  }

  /**
   * Maps a project file id to the id the table draws it as under `scope`:
   * the file itself, the folder box that holds it, the '..' box, or the
   * render budget's "N more" node (the rules of projectDirectoryScope).
   */
  function smellProjector(dataset, scope, renderedIds) {
    var current = normalizeRelativePath(scope?.relativePath);
    var prefix = current ? current + '/' : '';
    var paths = {};
    (dataset?.nodes || []).forEach(function (node) {
      if (node.kind === 'file' && !node.external) {
        paths[node.id] = normalizeRelativePath(node.relativePath || node.label);
      }
    });
    function project(id) {
      if (renderedIds.has(id)) { return id; }
      var relative = paths[id];
      if (relative === undefined) { return null; }
      var candidate = null;
      if (directoryName(relative) !== current && relative.indexOf(prefix) === 0) {
        candidate = 'scope:directory:' + prefix + relative.slice(prefix.length).split('/')[0];
      } else if (current && relative.indexOf(prefix) !== 0) {
        candidate = 'scope:parent:' + current;
      }
      if (candidate && renderedIds.has(candidate)) { return candidate; }
      return renderedIds.has(BUDGET_REST_ID) ? BUDGET_REST_ID : null;
    }
    return { project: project, path: function (id) { return paths[id] || ''; } };
  }

  /**
   * What the overlay draws for `smells` on the current table: deduplicated
   * projected edges per layer, the rings, and which drawn node carries which
   * smells (for hover). Edges folded inside one box are dropped; the box
   * still gets the cycle ring.
   */
  function projectSmells(smells, projector, limits) {
    var model = { cycleEdges: [], sdpEdges: [], rings: [], byNode: {} };
    var seen = {};
    var ringIndex = {};
    function addEdge(layer, smell, edge) {
      var source = projector.project(edge.source);
      var target = projector.project(edge.target);
      if (!source || !target || source === target) { return; }
      var key = layer + '|' + source + '|' + target;
      if (seen[key]) { return; }
      seen[key] = true;
      model[layer].push({ source: source, target: target, smellId: smell.id });
    }
    function mark(nodeId, smell) {
      if (!nodeId) { return; }
      (model.byNode[nodeId] = model.byNode[nodeId] || []).indexOf(smell) < 0 && model.byNode[nodeId].push(smell);
    }
    function addRing(nodeId, kind, weight, smell) {
      if (!nodeId) { return; }
      var key = kind + '|' + nodeId;
      if (ringIndex[key] !== undefined) {
        model.rings[ringIndex[key]].weight = Math.max(model.rings[ringIndex[key]].weight, weight);
        return;
      }
      ringIndex[key] = model.rings.length;
      model.rings.push({ nodeId: nodeId, kind: kind, weight: weight, smellId: smell.id });
    }
    (smells || []).forEach(function (smell) {
      if (smell.kind === 'cycle') {
        (smell.edges || []).forEach(function (edge) { addEdge('cycleEdges', smell, edge); });
        (smell.nodeIds || []).forEach(function (id) {
          var drawn = projector.project(id);
          addRing(drawn, 'cycle', 0, smell);
          mark(drawn, smell);
        });
      } else if (smell.kind === 'hub') {
        var hub = projector.project(smell.nodeIds[0]);
        addRing(hub, 'hub', Number(smell.metrics?.fanIn || 0), smell);
        mark(hub, smell);
      } else if (smell.kind === 'sdp-violation') {
        (smell.edges || []).forEach(function (edge) {
          addEdge('sdpEdges', smell, edge);
          mark(projector.project(edge.source), smell);
          mark(projector.project(edge.target), smell);
        });
      }
    });
    // A two-way pair (a -> b and b -> a) is drawn as two parallel lanes, so
    // the loop reads as a loop instead of one line with pulses both ways.
    model.cycleEdges.forEach(function (edge) {
      edge.paired = !!seen['cycleEdges|' + edge.target + '|' + edge.source];
    });
    model.cycleEdges = model.cycleEdges.slice(0, limits.cycleEdges);
    model.sdpEdges = model.sdpEdges.slice(0, limits.sdpEdges);
    model.rings = model.rings.slice(0, limits.rings);
    return model;
  }

  /** The deepest folder holding every path ('' = project root). */
  function commonDirectory(paths) {
    var dirs = (paths || []).filter(Boolean).map(function (value) { return directoryName(value).split('/'); });
    if (!dirs.length) { return ''; }
    var common = dirs[0];
    dirs.slice(1).forEach(function (parts) {
      var length = 0;
      while (length < common.length && length < parts.length && common[length] === parts[length]) { length += 1; }
      common = common.slice(0, length);
    });
    return common.filter(Boolean).join('/');
  }

  /** The module a focus reveals: the hub, the SDP source, the cycle's anchor. */
  function smellPrimaryNode(smell) {
    if (smell?.kind === 'cycle' && smell.loop?.length) { return smell.loop[0]; }
    if (smell?.kind === 'sdp-violation') { return smell.edges?.[0]?.source || smell.nodeIds?.[0]; }
    return smell?.nodeIds?.[0] || null;
  }

  function smellModules(smell) {
    if (smell?.kind === 'cycle') { return (smell.loop || smell.nodeIds || []).slice(0, 12); }
    if (smell?.kind === 'sdp-violation') { return [smell.edges[0].source, smell.edges[0].target]; }
    return smell?.nodeIds || [];
  }

  function smellRowLabel(smell) {
    // The tag already names the kind: drop the title's own "Hub: " prefix.
    var title = String(smell.title || '').replace(/^(Hub|Unstable dependency): /, '');
    return (SMELL_KIND_TAGS[smell.kind] || 'SMELL') + '   ' + truncateText(title, 44);
  }

  function setSmellsEnabled(enabled) {
    smellState.enabled = !!enabled;
    smellState.focusId = null;
    smellState.hoverId = null;
    smellState.page = 0;
    refs.graph?.components?.[COMPONENT]?.smellOverlay?.rebuild?.();
    renderControls();
  }

  function graphComponent() {
    return refs.graph?.components?.[COMPONENT] || null;
  }

  function revealSmell(smell) {
    var component = graphComponent();
    if (!component) { return; }
    component.smellOverlay?.rebuild?.();
    var primary = smellPrimaryNode(smell);
    var projector = component.smellOverlay?.projector;
    var path = projector ? projector.path(primary) : '';
    if (!path) { return; }
    var cards = selectionItems();
    // The shared "Reveal in XR scene" marker when the table runtime is there;
    // the graph's own pin otherwise.
    if (root.CodeXRSceneReveal?.reveal) { root.CodeXRSceneReveal.reveal(path); } else { component.revealFile(path); }
    flyToSmell(component, smell, projector);
    // Only the person who chose it gets here: the card it opened is the room's too.
    sharedCards?.shareItemsSince(cards);
  }

  /**
   * #635: on a desktop screen the camera flies to frame every module of the
   * smell as drawn (a cycle's whole loop, both ends of an unstable
   * dependency), through the shared CodeXRCommonRuntime.flyCameraTo
   * (docs/xr/fly-to.md). In a headset it declines and the marker stays.
   */
  function flyToSmell(component, smell, projector) {
    var common = root.CodeXRCommonRuntime;
    if (typeof common?.flyCameraToObjects !== 'function') { return null; }
    var seen = {};
    var entities = [];
    smellModules(smell).forEach(function (id) {
      var shown = projector ? projector.project(id) : id;
      var el = component.nodes?.[shown]?.el;
      if (el?.object3D && !seen[shown]) {
        seen[shown] = true;
        entities.push(el);
      }
    });
    return entities.length ? common.flyCameraToObjects(entities, { label: String(smell.title || smell.id || '') }) : null;
  }

  /**
   * Click-to-focus: shows only this smell, and when the table folds its
   * modules into folder boxes, opens the folder that holds them first.
   */
  function focusSmell(smellId) {
    var report = currentSmellReport();
    var smell = report?.smells.find(function (candidate) { return candidate.id === smellId; });
    if (!smell) { return; }
    if (smellState.focusId === smellId) {
      smellState.focusId = null;
      graphComponent()?.smellOverlay?.rebuild?.();
      return;
    }
    smellState.focusId = smellId;
    var component = graphComponent();
    var projector = component?.smellOverlay?.projector;
    var modules = smellModules(smell);
    var folded = !projector || modules.some(function (id) { return projector.project(id) !== id; });
    var scope = state.snapshot?.scope || { kind: 'directory', relativePath: '' };
    var target = commonDirectory(modules.map(function (id) { return projector ? projector.path(id) : ''; }));
    if (folded && (scope.kind === 'file' || normalizeRelativePath(scope.relativePath) !== target)) {
      smellState.pendingRevealId = smellId;
      openDirectory(target);
      return;
    }
    revealSmell(smell);
  }

  function smellOverlayLimits(component) {
    return root.CodeXRDependencyVisualBudgetRuntime?.smellOverlayLimits?.(
      component.visualBudget?.effectiveProfile || 'balanced',
      component.flowQuality
    ) || SMELL_FALLBACK_LIMITS;
  }

  // The MediaQueryList, kept: its `matches` is live, and the smell overlay asks every tick.
  var reducedMotionQuery;

  function prefersReducedMotion() {
    // #934: the common runtime adds the host's Reduce motion to the OS query.
    var common = root.CodeXRCommonRuntime;
    if (typeof common?.prefersReducedMotion === 'function') { return common.prefersReducedMotion(); }
    if (reducedMotionQuery === undefined) {
      reducedMotionQuery = root.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
    }
    return !!reducedMotionQuery?.matches;
  }

  function cyclePulseMaterial(opacity, additive) {
    return new root.THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? root.THREE.AdditiveBlending : root.THREE.NormalBlending,
      uniforms: {
        color: { value: new root.THREE.Color(SMELL_COLORS.cycle) },
        time: { value: 0 },
        opacity: { value: opacity }
      },
      vertexShader: [
        'varying vec2 vUv;',
        'void main() {',
        '  vUv = uv;',
        '  vec4 local = vec4(position, 1.0);',
        '#ifdef USE_INSTANCING',
        '  local = instanceMatrix * local;',
        '#endif',
        '  gl_Position = projectionMatrix * modelViewMatrix * local;',
        '}'
      ].join('\n'),
      // Two pulses per edge, travelling from the source (v=0) to the target (v=1).
      fragmentShader: [
        'uniform vec3 color;',
        'uniform float time;',
        'uniform float opacity;',
        'varying vec2 vUv;',
        'void main() {',
        '  float phase = fract(vUv.y * 2.0 - time);',
        '  float pulse = smoothstep(0.0, 0.1, phase) * (1.0 - smoothstep(0.1, 0.32, phase));',
        '  vec3 tint = mix(color * 0.8, vec3(1.0), pulse * 0.5);',
        '  gl_FragColor = vec4(tint, opacity * (0.55 + 0.45 * pulse));',
        '}'
      ].join('\n')
    });
  }

  function instancedLayer(geometry, material, count) {
    var mesh = new root.THREE.InstancedMesh(geometry, material, Math.max(1, count));
    mesh.count = count;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage?.(root.THREE.DynamicDrawUsage);
    return mesh;
  }

  /**
   * One overlay per graph component. Instanced meshes are rebuilt only when
   * the table or the focus changes; a frame only advances the pulse clock
   * and, while nodes move, rewrites the instance matrices into reused temps.
   */
  function createSmellOverlay(component) {
    var THREE = root.THREE;
    var temp = THREE ? {
      object: new THREE.Object3D(),
      from: new THREE.Vector3(),
      to: new THREE.Vector3(),
      direction: new THREE.Vector3(),
      up: new THREE.Vector3(0, 1, 0),
      flat: new THREE.Euler(Math.PI / 2, 0, 0),
      side: new THREE.Vector3()
    } : null;
    var overlay = {
      model: null,
      projector: null,
      layers: [],
      clock: 0,
      board: null,
      footer: null,
      dirty: false,
      rebuild: rebuild,
      dispose: dispose,
      tick: tick,
      hoverNode: hoverNode
    };

    // The materials outlive a rebuild (#660): the render budget re-runs
    // refreshVisualBudget every few seconds, and a disposed ShaderMaterial
    // drops its shader-cache entry, so the next one linked a new program
    // while the graph was on screen (a stall per rebuild on a headset).
    var materials = null;

    function sharedMaterials() {
      materials = materials || {
        cycle: cyclePulseMaterial(0.95, false),
        glow: cyclePulseMaterial(0.16, true),
        sdp: new THREE.MeshBasicMaterial({ color: SMELL_COLORS.sdp, transparent: true, opacity: 0.92, depthWrite: false }),
        arrows: new THREE.MeshBasicMaterial({ color: SMELL_COLORS.sdp, transparent: true, opacity: 0.95, depthWrite: false }),
        rings: new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false })
      };
      return materials;
    }

    function dispose() {
      releaseLayers();
      Object.values(materials || {}).forEach(function (material) { material.dispose?.(); });
      materials = null;
    }

    function releaseLayers() {
      overlay.layers.forEach(function (mesh) {
        mesh.parent?.remove?.(mesh);
        mesh.geometry?.dispose?.();
      });
      overlay.layers = [];
      overlay.cycle = overlay.glow = overlay.sdp = overlay.arrows = overlay.rings = null;
      overlay.model = null;
      retireBoard(overlay.board);
      overlay.board = overlay.footer = null;
    }

    // The board is rebuilt with the overlay. Removed at once, its planes'
    // materials were the last users of their programs and the new board linked
    // them again (#668): hide it now, remove it once the new one has rendered.
    function retireBoard(board) {
      if (!board?.parentNode) { return; }
      if (board.object3D) { board.object3D.visible = false; }
      board.removeAttribute?.('data-codexr-smells-board');
      // Out of the pointer's reach while it waits: a hidden mesh still raycasts.
      board.querySelectorAll?.('.' + RAYCAST_CLASS).forEach(function (node) {
        node.classList.remove(RAYCAST_CLASS);
        node.removeAttribute('data-codexr-interactive');
        node.removeAttribute('data-smell-id');
      });
      root.setTimeout(function () { board.parentNode?.removeChild(board); }, 1000);
    }

    function add(mesh) {
      component.el.object3D.add(mesh);
      overlay.layers.push(mesh);
      return mesh;
    }

    function rebuild() {
      releaseLayers();
      component.el.setAttribute('data-codexr-smells', smellState.enabled ? 'on' : 'off');
      if (!smellState.enabled || !THREE) { return; }
      var report = currentSmellReport();
      var scope = component.view?.scope || state.snapshot?.scope || {};
      renderSmellBoard(overlay, report, scope);
      if (!report || scope.kind === 'file') { return; }
      var renderedIds = new Set(Object.keys(component.nodes || {}));
      overlay.projector = smellProjector(state.projectDataset || state.dataset, scope, renderedIds);
      var smells = smellState.focusId
        ? report.smells.filter(function (smell) { return smell.id === smellState.focusId; })
        : report.smells;
      var limits = smellOverlayLimits(component);
      overlay.limits = limits;
      overlay.model = projectSmells(smells, overlay.projector, limits);
      var model = overlay.model;
      var shared = sharedMaterials();
      overlay.cycle = add(instancedLayer(new THREE.CylinderGeometry(1, 1, 1, 8, 1, true), shared.cycle, model.cycleEdges.length));
      overlay.glow = add(instancedLayer(new THREE.CylinderGeometry(1, 1, 1, 8, 1, true), shared.glow, model.cycleEdges.length));
      overlay.sdp = add(instancedLayer(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true), shared.sdp, model.sdpEdges.length));
      overlay.arrows = add(instancedLayer(new THREE.ConeGeometry(0.03, 0.1, 8), shared.arrows, model.sdpEdges.length));
      overlay.rings = add(instancedLayer(new THREE.TorusGeometry(1, 0.045, 6, 40), shared.rings, model.rings.length));
      var ringColor = new THREE.Color();
      model.rings.forEach(function (ring, index) {
        overlay.rings.setColorAt(index, ringColor.set(ring.kind === 'hub' ? SMELL_COLORS.hub : SMELL_COLORS.cycle));
      });
      if (overlay.rings.instanceColor) { overlay.rings.instanceColor.needsUpdate = true; }
      overlay.dirty = true;
      writeMatrices();
    }

    function nodePosition(id, target) {
      var position = component.nodes?.[id]?.el?.object3D?.position;
      if (!position) { return false; }
      target.copy(position);
      return true;
    }

    function writeEdge(mesh, index, edge, width) {
      var object = temp.object;
      if (!nodePosition(edge.source, temp.from) || !nodePosition(edge.target, temp.to)) {
        object.scale.set(0, 0, 0);
      } else {
        temp.direction.copy(temp.to).sub(temp.from);
        var length = Math.max(0.001, temp.direction.length());
        temp.direction.multiplyScalar(1 / length);
        object.position.copy(temp.from).add(temp.to).multiplyScalar(0.5);
        if (edge.paired) {
          // direction x up flips with the direction: each lane takes its own side.
          temp.side.crossVectors(temp.direction, temp.up);
          if (temp.side.lengthSq() < 1e-6) { temp.side.set(1, 0, 0); }
          object.position.addScaledVector(temp.side.normalize(), 0.035);
        }
        object.quaternion.setFromUnitVectors(temp.up, temp.direction);
        object.scale.set(width, length, width);
      }
      object.updateMatrix();
      mesh.setMatrixAt(index, object.matrix);
    }

    function writeArrow(index, edge) {
      var object = temp.object;
      if (!nodePosition(edge.source, temp.from) || !nodePosition(edge.target, temp.to)) {
        object.scale.set(0, 0, 0);
      } else {
        temp.direction.copy(temp.to).sub(temp.from).normalize();
        var radius = Number(component.nodes[edge.target]?.radius || 0.1);
        object.position.copy(temp.to).addScaledVector(temp.direction, -(radius + 0.06));
        object.quaternion.setFromUnitVectors(temp.up, temp.direction);
        object.scale.set(1, 1, 1);
      }
      object.updateMatrix();
      overlay.arrows.setMatrixAt(index, object.matrix);
    }

    function writeRing(index, ring) {
      var object = temp.object;
      var record = component.nodes?.[ring.nodeId];
      if (!record || !nodePosition(ring.nodeId, temp.from)) {
        object.scale.set(0, 0, 0);
      } else {
        var base = Math.max(0.08, Number(record.radius || 0.1)) * (ring.kind === 'hub' ? 1.45 : 1.2);
        var radius = ring.kind === 'hub' ? Math.min(0.42, base + 0.012 * Math.sqrt(ring.weight)) : base;
        object.position.copy(temp.from);
        if (ring.kind === 'cycle') { object.position.y -= 0.02; }
        object.quaternion.setFromEuler(temp.flat);
        object.scale.set(radius, radius, ring.kind === 'hub' ? radius * 1.4 : radius);
      }
      object.updateMatrix();
      overlay.rings.setMatrixAt(index, object.matrix);
    }

    function writeMatrices() {
      var model = overlay.model;
      if (!model || !temp) { return; }
      model.cycleEdges.forEach(function (edge, index) {
        writeEdge(overlay.cycle, index, edge, 0.018);
        writeEdge(overlay.glow, index, edge, 0.04);
      });
      model.sdpEdges.forEach(function (edge, index) {
        writeEdge(overlay.sdp, index, edge, 0.018);
        writeArrow(index, edge);
      });
      model.rings.forEach(function (ring, index) { writeRing(index, ring); });
      [overlay.cycle, overlay.glow, overlay.sdp, overlay.arrows, overlay.rings].forEach(function (mesh) {
        if (mesh) { mesh.instanceMatrix.needsUpdate = true; }
      });
      overlay.dirty = false;
    }

    function tick(timeDelta) {
      if (!overlay.model) { return; }
      if (overlay.dirty || component.transition) { writeMatrices(); }
      if (!overlay.cycle || overlay.limits?.animate === false || prefersReducedMotion()) { return; }
      // Accumulated, never allocated: 0.45 pulse spacings per second.
      overlay.clock = (overlay.clock + Math.max(0, Number(timeDelta) || 16) / 1000 * 0.45) % 1;
      overlay.cycle.material.uniforms.time.value = overlay.clock;
      overlay.glow.material.uniforms.time.value = overlay.clock;
    }

    /** Hovering a drawn node: its worst smell's explanation in the board footer. */
    function hoverNode(nodeId) {
      var smells = nodeId && overlay.model ? overlay.model.byNode[nodeId] : null;
      smellState.hoverId = smells?.length ? smells.slice().sort(function (a, b) {
        return smellSeverityRank(a) - smellSeverityRank(b) || b.score - a.score;
      })[0].id : null;
      updateSmellFooter(overlay);
    }

    return overlay;
  }

  function smellSeverityRank(smell) {
    return { high: 0, medium: 1, low: 2 }[smell?.severity] ?? 3;
  }

  function smellById(id) {
    return currentSmellReport()?.smells.find(function (smell) { return smell.id === id; }) || null;
  }

  function updateSmellFooter(overlay) {
    if (!overlay.footer) { return; }
    var smell = smellById(smellState.hoverId) || smellById(smellState.focusId);
    overlay.footer.setAttribute('value', smell
      ? smell.explanation
      : 'Hover a row or a ringed node to read the smell. Click a row to focus it.');
    overlay.footer.setAttribute('color', smell ? SMELL_SEVERITY_COLORS[smell.severity] || '#e2e8f0' : '#94a3b8');
  }

  function smellSummaryLine(report) {
    var summary = report.summary || {};
    // "1 hubs", "1 cycles": each count agrees with its noun.
    var count = function (value, singular, plural) {
      var number = Number(value) || 0;
      return number + ' ' + (number === 1 ? singular : plural);
    };
    return count(summary.cycles, 'cycle', 'cycles') + ' · ' + count(summary.hubs, 'hub', 'hubs') + ' · '
      + count(summary.sdpViolations, 'SDP violation', 'SDP violations') + ' · ' + count(summary.modules, 'module', 'modules');
  }

  function smellBoardRow(overlay, smell, y) {
    var width = SMELL_BOARD.width - 0.16;
    var focused = smellState.focusId === smell.id;
    var row = entity('a-plane', {
      position: '0 ' + y + ' 0.01', width: width, height: SMELL_BOARD.rowHeight - 0.03,
      material: 'color: ' + (focused ? '#1e293b' : '#111827') + '; shader: flat; opacity: 0.98',
      class: RAYCAST_CLASS, 'data-codexr-interactive': 'true', 'data-smell-id': smell.id
    });
    row.appendChild(entity('a-plane', {
      position: (-width / 2 + 0.03) + ' 0 0.005', width: 0.05, height: SMELL_BOARD.rowHeight - 0.05,
      material: 'color: ' + (SMELL_SEVERITY_COLORS[smell.severity] || '#94a3b8') + '; shader: flat'
    }));
    row.appendChild(text(smellRowLabel(smell), (-width / 2 + 0.1) + ' 0 0.01', 2.5, focused ? '#f8fafc' : '#cbd5e1', 'left', 54));
    row.addEventListener('mouseenter', function () { smellState.hoverId = smell.id; updateSmellFooter(overlay); });
    row.addEventListener('mouseleave', function () {
      if (smellState.hoverId === smell.id) { smellState.hoverId = null; updateSmellFooter(overlay); }
    });
    row.addEventListener('click', function (event) {
      event?.stopPropagation?.();
      focusSmell(smell.id);
      shareSmells();
    });
    return row;
  }

  function renderSmellBoard(overlay, report, scope) {
    var height = 0.9 + SMELL_BOARD.rows * SMELL_BOARD.rowHeight + 0.75;
    var top = height / 2;
    var board = entity('a-entity', {
      position: SMELL_BOARD.x + ' ' + SMELL_BOARD.y + ' ' + SMELL_BOARD.z,
      rotation: '0 ' + SMELL_BOARD.yaw + ' 0',
      'data-codexr-smells-board': 'true'
    });
    board.appendChild(entity('a-plane', {
      width: SMELL_BOARD.width, height: height,
      material: 'color: #0b1220; shader: flat; opacity: 0.94; side: double'
    }));
    board.appendChild(entity('a-plane', {
      position: '0 ' + (top - 0.02) + ' 0.004', width: SMELL_BOARD.width, height: 0.04,
      material: 'color: #64748b; shader: flat'
    }));
    board.appendChild(text('Architecture smells', (-SMELL_BOARD.width / 2 + 0.12) + ' ' + (top - 0.2) + ' 0.01', 3.2, '#e2e8f0', 'left', 30));
    var message = !report
      ? 'This dataset has no smells report. Re-analyze to compute it.'
      : scope.kind === 'file'
        ? 'Smells are measured between files. Go back to a folder to see them.'
        : smellSummaryLine(report);
    board.appendChild(text(message, (-SMELL_BOARD.width / 2 + 0.12) + ' ' + (top - 0.45) + ' 0.01', 2.45, '#94a3b8', 'left', 58));
    var smells = report && scope.kind !== 'file' ? report.smells : [];
    var pages = Math.max(1, Math.ceil(smells.length / SMELL_BOARD.rows));
    smellState.page = Math.min(smellState.page, pages - 1);
    smells.slice(smellState.page * SMELL_BOARD.rows, (smellState.page + 1) * SMELL_BOARD.rows).forEach(function (smell, index) {
      board.appendChild(smellBoardRow(overlay, smell, top - 0.78 - index * SMELL_BOARD.rowHeight));
    });
    var bottom = -top;
    if (pages > 1) {
      board.appendChild(button('Page ' + (smellState.page + 1) + '/' + pages + '  >', (SMELL_BOARD.width / 2 - 0.55) + ' ' + (bottom + 0.62) + ' 0.01', 0.9, function (event) {
        event?.stopPropagation?.();
        smellState.page = (smellState.page + 1) % pages;
        shareSmells();
        graphComponent()?.smellOverlay?.rebuild?.();
      }, '#334155'));
    }
    if (smellState.focusId) {
      board.appendChild(button('Show all', (-SMELL_BOARD.width / 2 + 0.55) + ' ' + (bottom + 0.62) + ' 0.01', 0.9, function (event) {
        event?.stopPropagation?.();
        smellState.focusId = null;
        shareSmells();
        graphComponent()?.smellOverlay?.rebuild?.();
      }, '#334155'));
    }
    overlay.footer = text('', '0 ' + (bottom + 0.24) + ' 0.01', 2.45, '#94a3b8', 'center', 58);
    board.appendChild(overlay.footer);
    overlay.board = board;
    updateSmellFooter(overlay);
    var component = graphComponent();
    (component?.el || refs.graph)?.appendChild(board);
  }

  /** Called when a re-layout settles: a focus that had to open a folder lands now. */
  function settleSmellFocus() {
    var id = smellState.pendingRevealId;
    smellState.pendingRevealId = null;
    var smell = id ? smellById(id) : null;
    if (smell) { revealSmell(smell); }
  }
