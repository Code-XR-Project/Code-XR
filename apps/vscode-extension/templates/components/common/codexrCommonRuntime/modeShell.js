// == codexrCommonRuntime.js | modeShell (assembled per manifest.json; see COMPONENTS.md) ==
  // What the analysis modes do around their own scene: waiting for the
  // controller panel, and (createAnalysisModeShell) everything a mode with a
  // dataset of its own repeats.

  /**
   * True when a view can be registered in the controller panel now. When the
   * panel is still being built, `retry` runs once as soon as it exists
   * (event-driven; asked for once per `refs`).
   */
  function controllerPanelReady(refs, retry) {
    const mapping = root.CodeXRMappingUiRuntime;
    if (!mapping.isPanelReady || mapping.isPanelReady()) { return true; }
    if (!refs.panelMountQueued) {
      refs.panelMountQueued = true;
      mapping.whenPanelReady?.(function () {
        refs.panelMountQueued = false;
        retry();
      });
    }
    return false;
  }

  /**
   * Fetches the dataset the room's entity points at and hands it to
   * `spec.apply(dataset, raw)`. Resolves true when applied, false when it was
   * aborted, overtaken (a newer load, leaving the mode: `state.loadGeneration`)
   * or failed; a failure also calls `spec.fail(message)` and is rethrown with
   * `options.rethrow`, which is how an activation learns of it.
   * `spec`: { normalize(raw), wanted?(), httpError, invalid, apply, fail }.
   */
  async function loadModeDataset(state, shared, options, spec) {
    const generation = ++state.loadGeneration;
    const signal = options?.signal || null;
    try {
      const url = shared.datasetUrl + (shared.datasetUrl.indexOf('?') >= 0 ? '&' : '?') + 'revision=' + shared.revision;
      const response = await root.fetch(url, signal ? { cache: 'no-store', signal: signal } : { cache: 'no-store' });
      if (!response.ok) { throw new Error(spec.httpError + ' (HTTP ' + response.status + ').'); }
      const raw = await response.json();
      if (generation !== state.loadGeneration || (spec.wanted && !spec.wanted())) { return false; }
      const dataset = spec.normalize(raw);
      if (!dataset) { throw new Error(spec.invalid); }
      spec.apply(dataset, raw);
      return true;
    } catch (error) {
      // Overtaken: its failure is not one of what is shown now.
      if (signal?.aborted || generation !== state.loadGeneration) { return false; }
      spec.fail(error && typeof error.message === 'string' ? error.message : String(error));
      if (options?.rethrow) { throw error; }
      return false;
    }
  }

  /**
   * The part of an analysis mode that is not its scene: its root on the
   * table, its option in the switcher, its lifecycle, its room entity and
   * messages, mounting with retries, and tearing it all down. It works on the
   * runtime's own `state` and `refs`, so the runtime reads them as before.
   *
   * `spec`:
   * - mode, label, color, logName; capability (key in the session info's
   *   capabilities, its reason under `<capability>Reason`), unavailable and
   *   unchecked (the two reasons a person can read);
   * - rootId, component, position: the root entity; buildHint(root) and
   *   disposeView(); mountEveryTime: call mountRoot on every ensureRoot, not
   *   only for a root with no parent (see ensureRoot);
   * - lifecycle: what the switcher calls (activate, deactivate, captureState,
   *   restoreState, activateTimeoutMs);
   * - entityKind, entityId, applySharedState, removedEntity (the state applied
   *   when the room removes the entity), messages (type -> handler), and
   *   onConnection(connection) for anything else the runtime listens to;
   * - buildPanel (true once registered) and setStatus.
   */
  function createAnalysisModeShell(state, refs, spec) {
    const modes = function () { return root.CodeXRAnalysisModeRuntime; };
    const surface = function () { return root.CodeXRAnalysisSurfaceRuntime; };
    const client = function () { return root.CodeXRCollaborationRuntime?.getClient?.(root) || null; };

    function parkOriginal() { surface()?.setNormalVisible?.(false); }

    /** The classic chart comes back only when the switcher is going back to it. */
    function restoreOriginal() {
      if (surface()?.setNormalVisible && modes()?.getState?.().mode === 'single') { surface().setNormalVisible(true); }
    }

    /** The mode's root at the table anchor, mounted on the analysis surface; null without a page. */
    function ensureRoot() {
      if (!root.document) { return null; }
      if (refs.root && refs.root.isConnected === false) {
        // The selection sweep removed it: the scene inside went with it.
        spec.disposeView();
        refs.root = null;
        refs.hint = null;
      }
      if (!refs.root) {
        refs.root = createEntity('a-entity', {
          id: spec.rootId,
          position: spec.position.x + ' ' + spec.position.y + ' ' + spec.position.z,
          'data-codexr-analysis-root': 'true',
          'data-codexr-analysis-mode': spec.mode
        });
        refs.root.setAttribute(spec.component, '');
        refs.hint = spec.buildHint(refs.root);
        setNodeVisible(refs.hint.el, false);
      }
      if (surface()?.mountRoot) {
        // Mounting again re-shows parts of the tree the runtime hid on purpose
        // (weather, unlit bolts, hidden cards), so most modes mount a root once.
        if (spec.mountEveryTime || !refs.root.parentNode) { surface().mountRoot(spec.mode, refs.root); }
      } else {
        const scene = root.document.querySelector?.('a-scene') || null;
        if (refs.root.parentNode !== scene) { scene?.appendChild(refs.root); }
      }
      setNodeVisible(refs.root, true);
      return refs.root;
    }

    function removeRoot() {
      spec.disposeView();
      refs.root?.parentNode?.removeChild?.(refs.root);
      refs.root = null;
      refs.hint = null;
    }

    /** A person picked this mode: tell the room, then change this view. */
    function selectMode() {
      if (state.availability !== 'enabled') {
        spec.setStatus(state.unavailableReason || spec.unavailable, true);
        return;
      }
      if (!client()?.isOfflineExport?.()) {
        client()?.sendMessage?.('analysis-mode-activate', { mode: spec.mode });
      }
      void modes()?.changeAnalysis?.(spec.mode, { reason: 'local-' + spec.mode + '-mode-option', panelViewId: spec.mode });
    }

    function registerModeOption() {
      state.unregisterMode?.();
      state.unregisterMode = modes()?.registerModeOption?.({
        id: spec.mode,
        label: spec.label,
        color: spec.color,
        disabled: state.availability !== 'enabled',
        disabledReason: state.unavailableReason || spec.unavailable,
        onSelect: selectMode
      }) || null;
    }

    async function configureAvailability() {
      try {
        const info = await client()?.getSessionInfoAsync?.();
        state.availability = info?.capabilities?.[spec.capability] === true ? 'enabled' : 'disabled';
        state.unavailableReason = info?.capabilities?.[spec.capability + 'Reason'] || spec.unavailable;
      } catch {
        state.availability = 'disabled';
        state.unavailableReason = spec.unchecked;
      }
      registerModeOption();
    }

    function registerLifecycle() {
      if (state.unregisterLifecycle || !modes()?.register) { return !!state.unregisterLifecycle; }
      state.unregisterLifecycle = modes().register(spec.mode, Object.assign({
        mappingContextId: null,
        resolveControllerView: function () { return spec.mode; }
      }, spec.lifecycle)) || null;
      return !!state.unregisterLifecycle;
    }

    function registerCollaboration() {
      const connection = client();
      if (!connection || state.collaborationRegistered) { return !!state.collaborationRegistered; }
      state.collaborationRegistered = true;
      Object.keys(spec.messages).forEach(function (type) {
        state.disposables.push(connection.onMessage?.(type, spec.messages[type]));
      });
      spec.onConnection?.(connection);
      connection.registerEntityRuntime?.({
        entityKind: spec.entityKind,
        entityId: spec.entityId,
        applySharedState: spec.applySharedState,
        publishInitialSharedState: function () {},
        handleCollaborationMessage: function (message) {
          if (message?.type === 'entity-removed') { void spec.applySharedState(Object.assign({}, spec.removedEntity)); }
        }
      });
      return true;
    }

    /** Registers with whatever is there and retries for the rest, 30 times 100 ms apart. */
    function mount(attempt) {
      const ready = [registerLifecycle(), spec.buildPanel(), registerCollaboration()].every(Boolean);
      if (!state.unregisterMode && modes()?.registerModeOption) { registerModeOption(); }
      if (ready && state.unregisterMode) { return; }
      if (attempt < 30) {
        root.setTimeout?.(function () { mount(attempt + 1); }, 100);
      } else {
        root.console?.warn?.('[CodeXR][' + spec.logName + '] Gave up mounting after 3 s: '
          + [!state.unregisterLifecycle && 'mode lifecycle', !refs.panel && 'controller panel',
            !state.collaborationRegistered && 'collaboration client', !state.unregisterMode && 'mode option']
            .filter(Boolean).join(', ') + ' not available.');
      }
    }

    /** Leaves nothing registered, so autoInit can start again. */
    function destroy() {
      state.disposables.forEach(function (dispose) { if (typeof dispose === 'function') { dispose(); } });
      state.disposables = [];
      state.unsubscribeBudget?.();
      state.unsubscribeBudget = null;
      state.unregisterMode?.();
      state.unregisterPanel?.();
      state.unregisterLifecycle?.();
      state.unregisterMode = null;
      state.unregisterPanel = null;
      state.unregisterLifecycle = null;
      state.collaborationRegistered = false;
      removeRoot();
      refs.panel = null;
      state.initialized = false;
    }

    return {
      parkOriginal: parkOriginal,
      restoreOriginal: restoreOriginal,
      ensureRoot: ensureRoot,
      removeRoot: removeRoot,
      selectMode: selectMode,
      mount: mount,
      configureAvailability: configureAvailability,
      destroy: destroy
    };
  }
