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
  // They see that a building has one (its marker), never what it says.
  // Files that carry a note not sent yet get a small marker over their
  // building, for everyone in the room: the host keeps the entity
  // `scene-note-markers` ({ paths } relative to the analysed folder). The shape of a note is defined once, in
  // core/agent-prompts/sceneNotes.ts (runtimes never import host code).
  var NOTE_MESSAGE = 'scene-note';
  var NOTE_MARKERS_KIND = 'scene-note-markers';
  var NOTE_MAX_TEXT = 2000;
  var NOTE_MAX_METRICS = 8;
  var NOTE_EDITOR_ID = 'codexr-scene-note-editor';
  var NOTE_MARKER_ROOT_ID = 'codexr-scene-note-markers';
  var NOTE_MARKER_CAP = 40;
  var NOTE_WATCH_MS = 1000;
  var NOTE_COLORS = { marker: '#d6a74a', stem: '#94a3b8' };
  var noteState = { paths: [], signature: '', watch: null, registered: false };

  function canAddNote(target) {
    return !!target && (target.type === 'file' || target.type === 'folder') && !!common()?.hostRoute?.('addSceneNote');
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
    // The newest thing said: an error of before would stay over it.
    state.lastError = '';
    state.notice = String(message || '');
    state.noticeAt = now();
    renderBar();
    root.setTimeout?.(renderBar, 4100);
  }

  function sendNote(target, metrics, textValue) {
    var payload = notePayload(target, metrics, textValue);
    if (!common()?.askHost?.('addSceneNote', NOTE_MESSAGE, payload)) {
      showError('Not connected to the Code-XR server yet. Try again in a moment.');
      return false;
    }
    showNotice('Note added on ' + compactMiddle(payload.path === '.' ? (state.entity?.rootLabel || 'the project') : payload.path, 40) + '.');
    return true;
  }

  function closeNoteEditor() { common()?.closeTextBox?.(NOTE_EDITOR_ID); }

  /** The desktop note box: the node, a text area, Add note and Cancel. Ctrl/Cmd+Enter adds, Escape cancels. */
  function openNoteEditor(target, metrics) {
    return common()?.openTextBox?.({
      id: NOTE_EDITOR_ID,
      name: 'Add a note for the agent',
      title: 'Note on ' + (target.type === 'folder' ? 'folder ' : '') + (target.relativePath || target.label || target.path),
      detail: 'Sent to the agent with your next message, with this node\'s metrics.',
      label: 'Note',
      placeholder: 'What should the agent look at here?',
      lines: 3,
      maxLength: NOTE_MAX_TEXT,
      hint: (/Mac/.test(String(root.navigator?.platform || '')) ? 'Cmd' : 'Ctrl') + '+Enter to add',
      cancel: 'Cancel',
      submit: 'Add note',
      onSubmit: function (value) { return sendNote(target, metrics, value); }
    }) || null;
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

  /**
   * Whether a chart row's path is the noted file `wanted` (relative to the
   * project). Only an absolute path may have a folder before it: the note on
   * `package.json` is not one on `apps/web/package.json`.
   */
  function notePathMatches(candidate, wanted) {
    var value = String(candidate == null ? '' : candidate).replace(/\\/g, '/').toLowerCase();
    var target = wanted.toLowerCase();
    if (!value) { return false; }
    if (value === target || value.replace(/^\/+/, '') === target) { return true; }
    return /^(\/|[a-z]:)/.test(value) && value.slice(-(target.length + 1)) === '/' + target;
  }

  /** The buildings of the noted files on the classic or the drilled chart, with their tops. */
  function noteMarkerTargets() {
    if (!noteState.paths.length || !isNavigableMode()) { return []; }
    var targets = [];
    var context = viewContext();
    tableCharts().forEach(function (tableChart) {
      var chart = doc()?.getElementById?.(tableChart.id);
      if (!chart?.querySelectorAll || chart.object3D?.visible === false) { return; }
      var elements = chart.querySelectorAll('*');
      for (var index = 0; index < elements.length && targets.length < NOTE_MARKER_CAP; index++) {
        var raw = elements[index].babiaRawData;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw.children) || raw.functionName !== undefined) { continue; }
        var picked = targetFromRaw(raw, context);
        // The path in the project says it all; the others are for a chart that does not know its project.
        var candidates = picked?.relativePath ? [picked.relativePath] : [raw.relativePath, raw.filePath];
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

  function registerNoteMessages(connection) {
    if (noteState.registered || !connection?.onMessage) { return; }
    noteState.registered = true;
    connection.registerEntityRuntime?.({
      entityKind: NOTE_MARKERS_KIND,
      entityId: 'main',
      applySharedState: function (entity) { setNoteMarkers(entity.paths); }
    });
    state.disposables.push(connection.onMessage('scene-note-refused', function () {
      showError('The note was not added: only a scene on this computer can add one, for a file or folder of the open project.');
    }));
    state.disposables.push(function () { noteState.registered = false; });
  }
