// == dependencyGraphRuntime.js | componentCore (assembled per manifest.json; see COMPONENTS.md) ==
  function registerComponent() {
    if (!AFRAME?.registerComponent || AFRAME.components[COMPONENT]) { return; }
    AFRAME.registerComponent(COMPONENT, {
      init: function () {
        // A worker made before init (a setGraph that raced A-Frame) is ended,
        // not overwritten: one leaked thread per entry (DEPGRAPH-6).
        this.worker?.terminate?.();
        this.worker = null;
        this.nodes = {};
        this.edges = [];
        this.edgeObjects = [];
        this.edgeRecords = {};
        this.edgeBatches = {};
        this.edgeBatchObjects = [];
        this.edgeTransform = root.THREE ? new root.THREE.Object3D() : null;
        this.flowPoints = null;
        this.flowGeometry = null;
        this.flowPositions = null;
        this.flowColors = null;
        this.flowClock = 0;
        this.flowQuality = root.CodeXRRenderBudgetRuntime?.getSnapshot?.().quality || 'full';
        this.visualBudget = root.CodeXRDependencyVisualBudgetRuntime?.getSnapshot?.() || {
          profile: 'sparse',
          effectiveProfile: 'sparse',
          override: 'auto',
          widths: FALLBACK_INTENSITY_WIDTHS,
          flowLimit: 300,
          arrowsForAll: true
        };
        this.focusEdgeObjects = [];
        this.focusEdgeIds = new Set();
        this.lastFlowCount = 0;
        this.visibleArrowCount = 0;
        this.selectionHalos = {};
        this.selectionStartedAt = 0;
        this.axisObjects = [];
        this.axesRoot = null;
        this.legendCards = {};
        this.legendBoard = null;
        this.legendBoardYaw = null;
        this.scopeLabelRoot = null;
        this.scopeLabelChip = null;
        this.scopeLabelDockedState = false;
        this.scopeLabelDockPhase = 0;
        this.pinnedSelections = [];
        this.hoveredSelection = null;
        this.graphTopY = GRAPH_BASE_Y;
        this.layoutGeneration = 0;
        this.pendingGraph = null;
        this.transition = null;
        this.transitionFrame = null;
        this.smellOverlay = createSmellOverlay(this);
        this.ensureWorker();
        var self = this;
        this.disposeRenderBudget = root.CodeXRRenderBudgetRuntime?.subscribe?.(function (budget) {
          var qualityChanged = self.flowQuality !== budget.quality;
          self.flowQuality = budget.quality;
          self.refreshVisualBudget();
          if (qualityChanged) { renderControls(); }
        }) || null;
      },
      tick: function (time, timeDelta) {
        // Legends follow the user: the board (all cards, rigid group) and the
        // scope breadcrumb yaw-billboard toward the camera. Rotating the group
        // as one keeps the cards' relative layout fixed — they can never rotate
        // into overlapping each other.
        this.updateLegendBoard();
        if (this.scopeLabelRoot?.object3D) {
          root.CodeXRCommonRuntime?.faceCameraYaw?.(this.scopeLabelRoot, this.el.sceneEl);
        }
        this.updateHighlightTransition();
        this.updateSelectionHalo(time || 0);
        this.updateFocusEdges();
        this.updateFlow(timeDelta);
        this.smellOverlay?.tick(timeDelta);
        this.updateScopeLabelDock(timeDelta);
      },
      remove: function () {
        this.disposeView();
        this.disposeRenderBudget?.();
        this.disposeRenderBudget = null;
        this.worker?.terminate?.();
        this.worker = null;
      },
      ensureWorker: function () {
        if (this.worker) {
          return this.worker;
        }
        this.worker = createLayoutWorker();
        this.worker.onmessage = this.applyPositions.bind(this);
        var self = this;
        // A throw inside the layout used to leave the old graph frozen with no word.
        this.worker.onerror = function (event) {
          event?.preventDefault?.();
          self.pendingGraph = null;
          self.worker?.terminate?.();
          self.worker = null;
          setStatus('The dependency layout failed' + (event?.message ? ' (' + event.message + ')' : '') + '. Try another layout.', true);
        };
        return this.worker;
      },
      disposeView: function () {
        this.layoutGeneration += 1;
        this.pendingGraph = null;
        this.transition = null;
        if (this.transitionFrame !== null) {
          this.transitionFrame();
          this.transitionFrame = null;
        }
        this.clear();
      },
      resetView: function () {
        this.hideAllLegends();
        this.clear(false);
        if (this.currentDataset && this.currentView) {
          this.setGraph(this.currentDataset, this.currentView);
        }
      },
      clear: function (preserveSelection) {
        this.smellOverlay?.dispose();
        (this.edgeObjects || []).forEach(function (line) {
          line.parent?.remove?.(line);
          line.geometry?.dispose?.();
          retireMaterial(line.material);
        }, this);
        this.disposeEdgeBatches();
        this.disposeFlowLayer();
        this.disposeFocusEdges();
        this.disposeSelectionHalos();
        (this.axisObjects || []).forEach(function (object) {
          object.parent?.remove?.(object);
          object.geometry?.dispose?.();
          retireMaterial(object.material);
        });
        while (this.el.firstChild) { this.el.removeChild(this.el.firstChild); }
        this.nodes = {};
        this.edges = [];
        this.edgeObjects = [];
        this.edgeRecords = {};
        this.edgeBatches = {};
        this.edgeBatchObjects = [];
        this.axisObjects = [];
        this.axesRoot = null;
        // The legend board (cards + connectors inside it) was a child of this.el
        // and is gone with the firstChild sweep above; drop the stale references.
        this.legendCards = {};
        this.legendBoard = null;
        this.legendBoardYaw = null;
        this.scopeLabel = null;
        this.scopeLabelRoot = null;
        this.scopeLabelChip = null;
        this.scopeLabelDockedState = false;
        this.scopeLabelDockPhase = 0;
        this.hoveredSelection = null;
        this.lastFlowCount = 0;
        this.visibleArrowCount = 0;
        this.graphTopY = GRAPH_BASE_Y;
        if (!preserveSelection) { this.pinnedSelections = []; }
      },
      setGraph: function (dataset, view) {
        dataset = dataset || { nodes: [], edges: [] };
        dataset.nodes = Array.isArray(dataset.nodes) ? dataset.nodes : [];
        dataset.edges = Array.isArray(dataset.edges) ? dataset.edges : [];
        var renderableIds = new Set(dataset.nodes.map(function (node) { return node.id; }));
        dataset = Object.assign({}, dataset, {
          nodes: dataset.nodes.slice(),
          edges: dataset.edges.filter(function (edge) {
            return renderableIds.has(edge.source) && renderableIds.has(edge.target);
          })
        });
        this.currentDataset = dataset;
        this.currentView = view;
        var notice = renderBudgetNotice(dataset.budget) || emptyScopeNotice(dataset, view);
        if (notice || state.renderBudgetNotice) { setStatus(notice, false); }
        state.renderBudgetNotice = notice;
        // Drop any breadcrumb that isn't the tracked one before (re)building —
        // kills a residue left at the old position by a prior mount/re-render,
        // however it got orphaned, so two can never stack.
        if (this.el.querySelectorAll) {
          var trackedRoot = this.scopeLabelRoot;
          this.el.querySelectorAll('.codexr-scope-breadcrumb').forEach(function (breadcrumb) {
            if (breadcrumb !== trackedRoot) {
              breadcrumb.parentNode && breadcrumb.parentNode.removeChild(breadcrumb);
            }
          });
        }
        if (!this.scopeLabelRoot?.isConnected) {
          this.scopeLabelRoot = entity('a-entity', {
            position: SCOPE_LABEL_HOME,
            class: 'codexr-scope-breadcrumb'
          });
          // Dark, opaque contrast chip behind the breadcrumb so the path stays
          // legible over the graph and the white table. It is depth-tested like
          // every panel: depthTest:false let farther surfaces paint over it.
          this.scopeLabelChip = entity('a-plane', {
            position: '0 0 -0.01',
            width: 3, height: 0.34,
            material: 'color: #0b1220; shader: flat; side: double'
          });
          this.scopeLabel = text('', '0 0 0.02', 5.4, '#67e8f9');
          this.scopeLabel.setAttribute('side', 'double');
          this.scopeLabelRoot.appendChild(this.scopeLabelChip);
          this.scopeLabelRoot.appendChild(this.scopeLabel);
          this.el.appendChild(this.scopeLabelRoot);
          this.scopeLabelDockedState = false;
          this.scopeLabelDockPhase = 0;
        }
        var scopeText = (view.scope?.kind === 'file' ? 'File: ' : 'Folder: ')
          + (normalizeRelativePath(view.scope?.relativePath) || '(project root)');
        this.scopeLabel.setAttribute('value', scopeText);
        // Snug the chip to the text (~0.129 per char at this label width/wrap).
        this.scopeLabelChip.setAttribute(
          'width',
          Math.max(1.5, Math.min(5.4, scopeText.length * 0.129 + 0.35))
        );
        var layoutNodes = dataset.nodes.filter(function (node) { return !node.syntheticExternal; });
        var metricScales = buildMetricScales(layoutNodes, view.mapping);
        var maxMetric = Math.max.apply(Math, layoutNodes.filter(function (node) {
          return !isScaleNeutralNode(node);
        }).map(function (node) {
          return Number(node.metrics?.[view.mapping?.size || 'degree'] || 0);
        }).concat([1]));
        var visuals = {};
        dataset.nodes.forEach(function (node) {
          var metric = Number(node.metrics?.[view.mapping?.size || 'degree'] || 0);
          var radius = 0.055 + Math.sqrt(metric / maxMetric) * 0.14;
          var colorMetric = view.mapping?.color || 'language';
          var numericColor = Number(node.metrics?.[colorMetric]);
          var color = colorMetric === 'language'
            ? (COLORS[node.language] || COLORS[node.external ? 'external' : 'TypeScript'])
            : numericGradient(numericColor, maxMetric);
          var semanticVisual = symbolVisual(node, view.layout);
          if (semanticVisual) {
            color = semanticVisual.color;
          }
          if (node.syntheticExternal || node.syntheticKind) {
            radius = .16;
          }
          visuals[node.id] = {
            radius: radius,
            color: color,
            shape: semanticVisual?.shape || (node.kind === 'group' ? 'box' : 'sphere')
          };
        });
        var visualBudget = root.CodeXRDependencyVisualBudgetRuntime?.update?.(
          graphDensityStats(dataset),
          this.flowQuality
        ) || this.visualBudget;
        var generation = ++this.layoutGeneration;
        this.pendingGraph = {
          generation: generation,
          dataset: dataset,
          view: view,
          metricScales: metricScales,
          visuals: visuals,
          edges: dataset.edges,
          visualBudget: visualBudget
        };
        this.ensureWorker().postMessage({
          generation: generation,
          nodes: layoutNodes,
          edges: this.pendingGraph.edges,
          layout: view.layout,
          mapping: view.mapping,
          scales: metricScales,
          width: GRAPH_WIDTH,
          depth: GRAPH_DEPTH
        });
      },
      // While a detail card is visible the scope breadcrumb dodges out of the
      // card's band (HOME -> DOCKED) and returns when the card hides. This only
      // records the target; the move is tweened deterministically in tick() so
      // it never depends on the A-Frame animation component re-firing.
      setScopeLabelDocked: function (docked) {
        this.scopeLabelDockedState = !!docked;
      },
      updateScopeLabelDock: function (timeDelta) {
        var group = this.scopeLabelRoot;
        if (!group || !group.object3D) { return; }
        var target = this.scopeLabelDockedState ? 1 : 0;
        if (this.scopeLabelDockPhase === undefined) { this.scopeLabelDockPhase = target; }
        if (this.scopeLabelDockPhase === target) { return; }
        var step = Math.min(1, Math.max(0, (Number(timeDelta) || 16) / 220));
        this.scopeLabelDockPhase = target > this.scopeLabelDockPhase
          ? Math.min(target, this.scopeLabelDockPhase + step)
          : Math.max(target, this.scopeLabelDockPhase - step);
        var t = this.scopeLabelDockPhase;
        var eased = t * t * (3 - 2 * t);
        group.object3D.position.set(
          SCOPE_LABEL_HOME_VEC.x + (SCOPE_LABEL_DOCKED_VEC.x - SCOPE_LABEL_HOME_VEC.x) * eased,
          SCOPE_LABEL_HOME_VEC.y + (SCOPE_LABEL_DOCKED_VEC.y - SCOPE_LABEL_HOME_VEC.y) * eased,
          SCOPE_LABEL_HOME_VEC.z + (SCOPE_LABEL_DOCKED_VEC.z - SCOPE_LABEL_HOME_VEC.z) * eased
        );
      },
      applyPositions: function (event) {
        var response = event.data || {};
        if (!this.pendingGraph || response.generation !== this.pendingGraph.generation) { return; }
        var positions = response.positions || {};
        var pending = this.pendingGraph;
        var summary = pending.dataset.nodes.find(function (node) { return node.syntheticExternal; });
        if (summary) {
          positions[summary.id] = pending.view.layout === 'force-3d'
            ? { x: GRAPH_WIDTH * .38, y: GRAPH_HEIGHT * .72, z: -GRAPH_DEPTH * .36 }
            : { x: GRAPH_WIDTH * .39, y: GRAPH_HEIGHT * .62, z: GRAPH_DEPTH * .34 };
        }
        this.pendingGraph = null;
        this.beginTransition(pending, positions);
      },
      createNodeRecord: function (node, visual, startPosition) {
        var self = this;
        var nodeEl = entity('a-entity', {
          geometry: nodeGeometry(visual.shape, visual.radius),
          material: 'color: ' + visual.color + '; shader: flat; transparent: true; opacity: 0',
          class: RAYCAST_CLASS,
          'data-node-id': node.id,
          'data-codexr-interactive': 'true'
        });
        nodeEl.object3D.position.copy(startPosition);
        nodeEl.object3D.scale.setScalar(0);
        nodeEl.addEventListener('mouseenter', function () {
          self.showTransientSelection({ type: 'node', id: node.id });
        });
        nodeEl.addEventListener('mouseleave', function () {
          self.hideTransientSelection({ type: 'node', id: node.id });
        });
        nodeEl.addEventListener('click', function (clickEvent) {
          clickEvent.stopPropagation?.();
          self.togglePinnedSelection({ type: 'node', id: node.id });
        });
        this.el.appendChild(nodeEl);
        return {
          el: nodeEl,
          data: node,
          radius: visual.radius,
          shape: visual.shape,
          highlightTarget: 1,
          highlightColor: false,
          baseColor: visual.color
        };
      },
      beginTransition: function (pending, positions) {
        if (!root.THREE) { return; }
        var self = this;
        var heightMetric = pending.view.mapping?.height || 'fanIn';
        var heightMaximum = Math.max(1, Number(pending.metricScales?.y?.maximum || 1));
        var targetIds = new Set();
        var nodeTransitions = [];
        Object.keys(positions).forEach(function (id) {
          var node = pending.dataset.nodes.find(function (candidate) { return candidate.id === id; });
          var visual = pending.visuals[id];
          if (!node || !visual) { return; }
          targetIds.add(id);
          var p = positions[id];
          // Clamped: a scale-neutral portal may exceed the axis it does not size.
          var mappedHeight = Math.min(1, Math.max(0, Number(node.metrics?.[heightMetric] || 0)) / heightMaximum) * GRAPH_HEIGHT;
          var targetPosition = new root.THREE.Vector3(p.x, p.y + mappedHeight, p.z);
          var record = self.nodes[id];
          if (!record) {
            var connected = pending.edges.find(function (edge) {
              return edge.source === id && self.nodes[edge.target]
                || edge.target === id && self.nodes[edge.source];
            });
            var neighborId = connected
              ? (connected.source === id ? connected.target : connected.source)
              : null;
            var startPosition = neighborId && self.nodes[neighborId]
              ? self.nodes[neighborId].el.object3D.position.clone()
              : new root.THREE.Vector3(0, GRAPH_BASE_Y, 0);
            record = self.createNodeRecord(node, visual, startPosition);
            self.nodes[id] = record;
          }
          var material = record.el.getAttribute('material') || {};
          var previousRadius = Math.max(.0001, Number(record.radius || visual.radius));
          nodeTransitions.push({
            id: id,
            record: record,
            remove: false,
            fromPosition: record.el.object3D.position.clone(),
            toPosition: targetPosition,
            fromScale: Number(record.el.object3D.scale.x || 0),
            toScale: visual.radius / previousRadius,
            fromOpacity: Number(material.opacity ?? 1),
            toOpacity: 1,
            fromColor: new root.THREE.Color(material.color || visual.color),
            toColor: new root.THREE.Color(visual.color)
          });
          record.data = node;
          record.targetRadius = visual.radius;
          record.shape = visual.shape;
          record.baseColor = visual.color;
        });
        Object.keys(this.nodes).forEach(function (id) {
          if (targetIds.has(id)) { return; }
          var record = self.nodes[id];
          var material = record.el.getAttribute('material') || {};
          nodeTransitions.push({
            id: id,
            record: record,
            remove: true,
            fromPosition: record.el.object3D.position.clone(),
            toPosition: record.el.object3D.position.clone(),
            fromScale: Number(record.el.object3D.scale.x || 1),
            toScale: 0,
            fromOpacity: Number(material.opacity ?? 1),
            toOpacity: 0,
            fromColor: new root.THREE.Color(material.color || '#64748b'),
            toColor: new root.THREE.Color(material.color || '#64748b')
          });
        });
        this.visualBudget = pending.visualBudget || this.visualBudget;
        this.reconcileEdges(pending.edges, pending.view);
        this.dataset = pending.dataset;
        this.edges = pending.edges;
        this.view = pending.view;
        this.metricScales = pending.metricScales;
        this.transition = {
          startedAt: null,
          duration: this.transitionDuration(),
          nodes: nodeTransitions,
          edgeIds: new Set(pending.edges.map(function (edge) { return edge.id; }))
        };
        // Write every edge's geometry + encoding colour immediately: the batches
        // were just recreated with seeded (white) instance colours, and the real
        // colours must not depend on the transition loop getting its first frame.
        this.refreshEdgeColors(this.hasActiveSelection());
        this.smellOverlay?.rebuild();
        this.scheduleTransitionFrame();
      },
      refreshVisualBudget: function () {
        if (!this.edges?.length) {
          this.visualBudget = root.CodeXRDependencyVisualBudgetRuntime?.update?.(
            { nodeCount: Object.keys(this.nodes || {}).length, edgeCount: 0, maxDegree: 0 },
            this.flowQuality
          ) || this.visualBudget;
          return;
        }
        this.visualBudget = root.CodeXRDependencyVisualBudgetRuntime?.update?.(
          graphDensityStats({ nodes: Object.values(this.nodes).map(function (record) { return record.data; }), edges: this.edges }),
          this.flowQuality
        ) || this.visualBudget;
        this.reconcileEdges(this.edges, this.view || {});
        Object.keys(this.edgeRecords).forEach(function (edgeId) {
          var record = this.edgeRecords[edgeId];
          if (!record.remove) { this.updateEdgeGeometry(record); }
        }, this);
        this.refreshEdgeColors(this.hasActiveSelection());
        this.rebuildFocusEdges();
        this.updateFlowVisibility();
        this.smellOverlay?.rebuild();
      },
      /** 600 ms, or none under reduced motion (#934: the host's preference or the OS, asked at each transition). */
      transitionDuration: function () {
        var common = root.CodeXRCommonRuntime;
        var reduced = typeof common?.prefersReducedMotion === 'function'
          ? common.prefersReducedMotion()
          : !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        return reduced ? 0 : 600;
      },
      scheduleTransitionFrame: function () {
        if (!this.transition) { return; }
        var requestSceneFrame = root.CodeXRCommonRuntime?.requestSceneFrame;
        if (this.transition.duration === 0 || typeof requestSceneFrame !== 'function') {
          this.updateTransition(root.performance?.now?.() || Date.now(), true);
          return;
        }
        if (this.transitionFrame !== null) {
          this.transitionFrame();
        }
        var self = this;
        // The scene's frame, not the window's: a headset stops firing
        // window.requestAnimationFrame while presenting, which left every
        // node of a new layout at scale 0 in VR. transitionFrame holds the
        // cancel function.
        this.transitionFrame = requestSceneFrame(this.el.sceneEl, function (time) {
          self.transitionFrame = null;
          self.updateTransition(time, false);
        });
      },