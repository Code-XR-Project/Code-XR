// == drillDownRuntime.js | sceneNotes (assembled per manifest.json; see COMPONENTS.md) ==
  // #591 (D7): notes on scene nodes. A pinned card of a building (file) or a
  // district (folder) offers "Add note": on a desktop a small box asks for the
  // note; inside an immersive session, which has no keyboard, the note is
  // added without text (the person can still write their message beside it).
  // The note goes to the host with the node's path and the metrics its card
  // shows:
  //   - the Code-XR IDE's own scene view: CodeXRHostBridge.addSceneNote(note),
  //     and the note becomes a chip in the active agent chat's composer;
  //   - anywhere else, a page on this machine sends the room message
  //     `scene-note` (core/server/analysis/sceneNotes.ts), and VS Code keeps
  //     it for "Code-XR: Copy Scene Notes as Prompt".
  // Guests (tunnel, LAN) are never offered it: a note becomes part of a prompt.
  // Files that carry a note not sent yet get a small marker over their
  // building: the host sends `scene-note-markers` ({ paths } relative to the
  // analysed folder) after every change, which replaces the list this page
  // keeps from its own notes. The shape of a note is defined once, in
  // core/agent-prompts/sceneNotes.ts (runtimes never import host code).
  var NOTE_MESSAGE = 'scene-note';
  var NOTE_MARKERS_MESSAGE = 'scene-note-markers';
  var NOTE_MAX_TEXT = 2000;
  var NOTE_MAX_METRICS = 8;
  var NOTE_EDITOR_ID = 'codexr-scene-note-editor';
  var NOTE_MARKER_ROOT_ID = 'codexr-scene-note-markers';
  var NOTE_MARKER_CAP = 40;
  var NOTE_WATCH_MS = 1000;
  var NOTE_COLORS = { marker: '#d6a74a', stem: '#94a3b8' };
  var noteState = { paths: [], signature: '', watch: null, registered: false };

  function isLocalScenePage() {
    var host = String(root.location?.hostname || '');
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  }

  /** Where a note goes from this page: the IDE's bridge, the room (this machine only), or nowhere. */
  function noteSink() {
    if (typeof root.CodeXRHostBridge?.addSceneNote === 'function') { return 'bridge'; }
    var connection = client();
    if (isLocalScenePage() && typeof connection?.sendMessage === 'function' && !connection.isOfflineExport?.()) { return 'room'; }
    return null;
  }

  function canAddNote(target) {
    return !!target && (target.type === 'file' || target.type === 'folder') && noteSink() !== null;
  }

  /** How many files a district holds (its tree, walked). */
  function countFiles(raw) {
    if (!raw || !Array.isArray(raw.children)) { return raw ? 1 : 0; }
    return raw.children.reduce(function (total, child) { return total + countFiles(child); }, 0);
  }

  /** The metrics a note carries: the card's lines for a building, the file count for a district. */
  function noteMetrics(target, metrics, raw) {
    var lines = Array.isArray(metrics) ? metrics.slice() : [];
    if (target.type === 'folder' && raw && Array.isArray(raw.children)) {
      var files = countFiles(raw);
      lines.unshift('files: ' + files);
    }
    return lines.slice(0, NOTE_MAX_METRICS);
  }

  /** The note as hosts check it: kind, path (relative to the analysed folder when known), metrics, text. */
  function notePayload(target, metrics, textValue) {
    var relative = target.relativePath;
    return {
      kind: target.type === 'folder' ? 'folder' : 'file',
      path: relative === null || relative === undefined ? target.path : (relative || '.'),
      metrics: metrics.map(function (line) { return String(line); }),
      text: String(textValue || '').slice(0, NOTE_MAX_TEXT)
    };
  }

  function isImmersive() {
    var scene = sceneEl();
    return !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
  }

  function showNotice(message) {
    state.notice = String(message || '');
    state.noticeAt = now();
    renderBar();
    root.setTimeout?.(renderBar, 4100);
  }

  function sendNote(target, metrics, textValue) {
    var payload = notePayload(target, metrics, textValue);
    var sink = noteSink();
    if (sink === 'bridge') {
      root.CodeXRHostBridge.addSceneNote(payload);
    } else if (sink === 'room') {
      if (client().sendMessage(NOTE_MESSAGE, payload) === false) {
        showError('Not connected to the Code-XR server yet. Try again in a moment.');
        return false;
      }
    } else {
      return false;
    }
    if (payload.kind === 'file' && target.relativePath) {
      setNoteMarkers(noteState.paths.concat([target.relativePath]));
    }
    var hadPins = (refs.pinned || []).length > 0;
    closeCard();
    if (hadPins) { sharedPins?.shareItems({}); }
    showNotice('Note added on ' + compactMiddle(payload.path === '.' ? (state.entity?.rootLabel || 'the project') : payload.path, 40) + '.');
    return true;
  }

  function closeNoteEditor() {
    var editor = doc()?.getElementById?.(NOTE_EDITOR_ID);
    editor?.parentNode?.removeChild?.(editor);
  }

  /** The desktop note box: the node, a text area, Add note and Cancel. Ctrl/Cmd+Enter adds, Escape cancels. */
  function openNoteEditor(target, metrics) {
    var page = doc();
    if (!page?.body) { return null; }
    closeNoteEditor();
    var box = page.createElement('div');
    box.id = NOTE_EDITOR_ID;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Add a note for the agent');
    box.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:24px', 'transform:translateX(-50%)', 'z-index:2147483646',
      'width:min(420px,calc(100vw - 32px))', 'box-sizing:border-box', 'display:flex', 'flex-direction:column', 'gap:8px',
      'padding:12px', 'border-radius:8px', 'border:1px solid #334155', 'background:rgba(15,23,42,0.96)', 'color:#e2e8f0',
      'font:13px system-ui,sans-serif', 'box-shadow:0 4px 16px rgba(0,0,0,0.35)'
    ].join(';');
    var title = page.createElement('div');
    title.style.cssText = 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    title.textContent = 'Note on ' + (target.type === 'folder' ? 'folder ' : '') + (target.relativePath || target.label || target.path);
    var detail = page.createElement('div');
    detail.style.cssText = 'color:#94a3b8;font-size:12px';
    detail.textContent = 'Sent to the agent with your next message, with this node\'s metrics.';
    var area = page.createElement('textarea');
    area.setAttribute('aria-label', 'Note');
    area.setAttribute('maxlength', String(NOTE_MAX_TEXT));
    area.rows = 3;
    area.placeholder = 'What should the agent look at here?';
    area.style.cssText = 'resize:vertical;min-height:56px;font:13px system-ui,sans-serif;padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0b1220;color:#e2e8f0';
    var row = page.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;align-items:center';
    var hint = page.createElement('span');
    hint.style.cssText = 'color:#94a3b8;font-size:12px;margin-right:auto';
    hint.textContent = (/Mac/.test(String(root.navigator?.platform || '')) ? 'Cmd' : 'Ctrl') + '+Enter to add';
    var cancel = page.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.style.cssText = 'font:13px system-ui,sans-serif;padding:6px 12px;border:1px solid #475569;border-radius:6px;background:transparent;color:#e2e8f0;cursor:pointer';
    var add = page.createElement('button');
    add.type = 'button';
    add.textContent = 'Add note';
    add.style.cssText = 'font:600 13px system-ui,sans-serif;padding:6px 12px;border:0;border-radius:6px;background:#3b5b7a;color:#fff;cursor:pointer';
    var submit = function () {
      if (sendNote(target, metrics, area.value)) { closeNoteEditor(); }
    };
    add.addEventListener('click', submit);
    cancel.addEventListener('click', closeNoteEditor);
    box.addEventListener('keydown', function (event) {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); closeNoteEditor(); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
    });
    row.append(hint, cancel, add);
    box.append(title, detail, area, row);
    page.body.appendChild(box);
    area.focus?.();
    return box;
  }

  /** "Add note" on a card: the box on a desktop, straight to the host inside a headset. */
  function beginNote(target, metrics) {
    if (isImmersive()) { return sendNote(target, metrics, ''); }
    return !!openNoteEditor(target, metrics);
  }

  // ── Markers ───────────────────────────────────────────────────────
  function cleanNotePath(value) {
    var normalized = String(value == null ? '' : value).replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
    return normalized && normalized.split('/').indexOf('..') === -1 ? normalized : '';
  }

  function setNoteMarkers(paths) {
    var seen = {};
    noteState.paths = (Array.isArray(paths) ? paths : []).map(cleanNotePath).filter(function (path) {
      if (!path || seen[path]) { return false; }
      seen[path] = true;
      return true;
    }).slice(0, NOTE_MARKER_CAP);
    noteState.signature = '';
    drawNoteMarkers();
    ensureNoteWatch();
  }

  /** Whether a chart row's path (relative or absolute) is the noted file `wanted`. */
  function notePathMatches(candidate, wanted) {
    var value = String(candidate == null ? '' : candidate).replace(/\\/g, '/').toLowerCase();
    var target = wanted.toLowerCase();
    if (!value) { return false; }
    if (value === target || value.replace(/^\/+/, '') === target) { return true; }
    return value.slice(-(target.length + 1)) === '/' + target;
  }

  /** The buildings of the noted files on the classic or the drilled chart, with their tops. */
  function noteMarkerTargets() {
    if (!noteState.paths.length || !isNavigableMode() || !isLocalScenePage()) { return []; }
    var targets = [];
    var context = viewContext();
    PICKABLE_CHART_IDS.forEach(function (id) {
      var chart = doc()?.getElementById?.(id);
      if (!chart?.querySelectorAll || chart.object3D?.visible === false) { return; }
      var elements = chart.querySelectorAll('*');
      for (var index = 0; index < elements.length && targets.length < NOTE_MARKER_CAP; index++) {
        var raw = elements[index].babiaRawData;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw.children) || raw.functionName !== undefined) { continue; }
        var picked = targetFromRaw(raw, context);
        var candidates = [picked?.relativePath, raw.relativePath, raw.filePath];
        var noted = noteState.paths.some(function (path) {
          return candidates.some(function (candidate) { return notePathMatches(candidate, path); });
        });
        var anchor = noted ? anchorOf(elements[index]) : null;
        if (anchor) { targets.push(anchor); }
      }
    });
    return targets;
  }

  function removeNoteMarkers() {
    var group = doc()?.getElementById?.(NOTE_MARKER_ROOT_ID);
    group?.parentNode?.removeChild?.(group);
  }

  /** A thin stem and a small square tag over each noted building; flat, no glow. */
  function drawNoteMarkers() {
    var targets = noteMarkerTargets();
    var signature = targets.map(function (point) { return [point.x, point.y, point.z].map(function (n) { return n.toFixed(3); }).join(':'); }).join('|');
    if (signature === noteState.signature && (signature === '' || doc()?.getElementById?.(NOTE_MARKER_ROOT_ID))) { return targets.length; }
    noteState.signature = signature;
    removeNoteMarkers();
    var scene = sceneEl();
    if (!scene || !targets.length) { return 0; }
    var group = entity('a-entity', { id: NOTE_MARKER_ROOT_ID, 'data-codexr-role': 'scene-note markers' });
    targets.forEach(function (point) {
      var marker = entity('a-entity', { 'data-codexr-role': 'scene-note marker', position: point.x.toFixed(3) + ' ' + point.y.toFixed(3) + ' ' + point.z.toFixed(3) });
      marker.appendChild(entity('a-entity', { line: 'start: 0 0 0; end: 0 0.42 0; color: ' + NOTE_COLORS.stem }));
      var tag = entity('a-plane', { position: '0 0.55 0', width: 0.26, height: 0.26, material: 'color: ' + NOTE_COLORS.marker + '; shader: flat; side: double' });
      if (ensureFaceViewerComponent()) { tag.setAttribute(FACE_VIEWER, ''); }
      marker.appendChild(tag);
      group.appendChild(marker);
    });
    scene.appendChild(group);
    return targets.length;
  }

  /** While notes are marked, a once-a-second check redraws them when the city moved or the view changed. */
  function ensureNoteWatch() {
    if (!noteState.paths.length) {
      if (noteState.watch) { root.clearInterval?.(noteState.watch); noteState.watch = null; }
      removeNoteMarkers();
      noteState.signature = '';
      return;
    }
    if (noteState.watch || typeof root.setInterval !== 'function') { return; }
    noteState.watch = root.setInterval(drawNoteMarkers, NOTE_WATCH_MS);
    state.disposables.push(function () {
      if (noteState.watch) { root.clearInterval?.(noteState.watch); noteState.watch = null; }
      removeNoteMarkers();
    });
  }

  function handleNoteMarkers(message) {
    var payload = message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
    if (!isLocalScenePage()) { return; }
    setNoteMarkers(Array.isArray(payload.paths) ? payload.paths : []);
  }

  function registerNoteMessages(connection) {
    if (noteState.registered || !connection?.onMessage) { return; }
    noteState.registered = true;
    state.disposables.push(connection.onMessage(NOTE_MARKERS_MESSAGE, handleNoteMarkers));
    state.disposables.push(connection.onMessage('scene-note-refused', function () {
      showError('The note was not added: only a scene on this computer can add one, for a file or folder of the open project.');
    }));
    state.disposables.push(function () { noteState.registered = false; });
  }
