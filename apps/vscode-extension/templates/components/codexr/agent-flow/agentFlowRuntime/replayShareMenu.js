// == agentFlowRuntime.js | replayShareMenu (assembled per manifest.json; see COMPONENTS.md) ==
  // ---- the DOM ------------------------------------------------------------------

  // Director HUD tokens (directorControls.js): the same panel, buttons and greens.
  var SHARE_CSS = [
    '.cxaf-share{position:fixed;right:' + SHARE_GAP_PX + 'px;top:' + SHARE_GAP_PX + 'px;z-index:30;display:none;flex-direction:column;align-items:flex-end;gap:6px;',
    'max-width:calc(100vw - ' + (2 * SHARE_GAP_PX) + 'px);font:600 12px/1.25 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e2e8f0;pointer-events:none}',
    '.cxaf-share>*{pointer-events:auto}',
    '.cxaf-share [hidden]{display:none!important}',
    '.cxaf-bar{display:flex;align-items:center;gap:4px;padding:6px;border-radius:12px;background:rgba(8,15,30,.86);border:1px solid rgba(148,163,184,.35)}',
    '.cxaf-btn{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:4px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.35);',
    'background:#334155;color:#f8fafc;font:inherit;cursor:pointer;white-space:nowrap}',
    '.cxaf-btn:hover:not(:disabled){background:#475569}',
    '.cxaf-btn:focus-visible,.cxaf-check input:focus-visible{outline:2px solid #6ee7b7;outline-offset:2px}',
    '.cxaf-btn:disabled{opacity:.6;cursor:default}',
    '.cxaf-primary{background:#047857;border-color:rgba(110,231,183,.45)}',
    '.cxaf-primary:hover:not(:disabled){background:#059669}',
    '.cxaf-stop{background:#b91c1c;border-color:rgba(252,165,165,.5)}',
    '.cxaf-stop:hover:not(:disabled){background:#dc2626}',
    '.cxaf-dot{width:9px;height:9px;border-radius:50%;background:#f87171;flex:none}',
    '.cxaf-square{width:9px;height:9px;border-radius:2px;background:#fef2f2;flex:none}',
    '.cxaf-rec{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:8px;background:#450a0a;color:#fecaca;font-variant-numeric:tabular-nums}',
    '.cxaf-rec .cxaf-dot{background:#ef4444}',
    '.cxaf-chevron{width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid currentColor;transition:transform .15s}',
    '.cxaf-btn[aria-expanded="true"] .cxaf-chevron{transform:rotate(180deg)}',
    '.cxaf-menu{width:min(300px,calc(100vw - ' + (2 * SHARE_GAP_PX) + 'px));box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:10px;',
    'border-radius:12px;background:rgba(8,15,30,.94);border:1px solid rgba(148,163,184,.35);max-height:calc(100vh - 80px);overflow:auto}',
    '.cxaf-section{margin:4px 0 0;color:#a7f3d0;font-size:11px;letter-spacing:.04em;text-transform:uppercase}',
    '.cxaf-section:first-child{margin-top:0}',
    '.cxaf-menu .cxaf-btn{justify-content:flex-start;width:100%}',
    '.cxaf-hint{color:#94a3b8;font-weight:500;font-size:11px}',
    '.cxaf-check{display:flex;align-items:center;gap:8px;min-height:28px;color:#cbd5e1;font-weight:500;cursor:pointer}',
    '.cxaf-check input{width:16px;height:16px;margin:0;accent-color:#10b981;cursor:pointer}',
    '.cxaf-chip,.cxaf-status{display:flex;align-items:center;gap:8px;max-width:min(420px,100%);box-sizing:border-box;',
    'padding:6px 6px 6px 10px;border-radius:10px;background:rgba(8,15,30,.9);border:1px solid rgba(148,163,184,.35);font-weight:500}',
    '.cxaf-chip span,.cxaf-status span{overflow-wrap:anywhere}',
    '.cxaf-status[data-kind="success"]{border-color:rgba(16,185,129,.7);color:#d1fae5}',
    '.cxaf-status[data-kind="error"]{border-color:rgba(248,113,113,.75);color:#fecaca}',
    '.cxaf-status[data-kind="progress"]{color:#fde68a}',
    '.cxaf-x{min-height:28px;min-width:28px;padding:0 8px;justify-content:center;background:transparent}',
    '.cxaf-chip .cxaf-btn{min-height:28px}'
  ].join('');

  function shareEl(tag, className, textValue) {
    var node = doc().createElement(tag);
    if (className) { node.className = className; }
    if (textValue) { node.textContent = textValue; }
    return node;
  }

  function shareButton(label, className, onClick, testId) {
    var button = shareEl('button', 'cxaf-btn' + (className ? ' ' + className : ''));
    button.type = 'button';
    var labelEl = shareEl('span', '', label);
    button.appendChild(labelEl);
    button.labelEl = labelEl;
    if (testId) { button.setAttribute('data-testid', testId); }
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      onClick(event);
    });
    return button;
  }

  function shareOption(key, label, hint) {
    var wrap = shareEl('label', 'cxaf-check');
    var box = shareEl('input');
    box.type = 'checkbox';
    box.checked = !!share.options[key];
    box.dataset.option = key;
    box.addEventListener('change', function () { share.options[key] = !!box.checked; });
    wrap.appendChild(box);
    var caption = shareEl('span', '', label);
    if (hint) { wrap.title = hint; }
    wrap.appendChild(caption);
    return wrap;
  }

  function ensureShareStyle() {
    if (doc().getElementById?.(SHARE_STYLE_ID)) { return; }
    var style = shareEl('style');
    style.id = SHARE_STYLE_ID;
    style.textContent = SHARE_CSS;
    (doc().head || doc().body).appendChild(style);
  }

  function ensureShareGroup() {
    if (share.root || !doc()?.body) { return share.root; }
    ensureShareStyle();
    var group = shareEl('div', 'cxaf-share');
    group.setAttribute('data-testid', 'agent-flow-share');
    group.setAttribute('role', 'region');
    group.setAttribute('aria-label', 'Record and share this session');

    var bar = shareEl('div', 'cxaf-bar');
    var rec = shareEl('span', 'cxaf-rec');
    rec.setAttribute('data-testid', 'agent-flow-recording');
    rec.hidden = true;
    rec.appendChild(shareEl('span', 'cxaf-dot'));
    var recText = shareEl('span', '', 'REC 0:00');
    rec.appendChild(recText);
    var record = shareButton('Record video', 'cxaf-primary', function () {
      if (isRecording()) { stopRecording('user'); } else { startRecording(); }
      renderShareControls(true);
    }, 'agent-flow-record');
    var recordIcon = shareEl('span', 'cxaf-dot');
    recordIcon.setAttribute('aria-hidden', 'true');
    record.insertBefore(recordIcon, record.firstChild);
    var menuButton = shareButton('Share', '', function () { setShareMenu(!share.menuOpen, true); }, 'agent-flow-share-menu-button');
    menuButton.setAttribute('aria-haspopup', 'true');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-controls', SHARE_MENU_ID);
    var chevron = shareEl('span', 'cxaf-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    menuButton.appendChild(chevron);
    [rec, record, menuButton].forEach(function (node) { bar.appendChild(node); });

    var menu = shareEl('div', 'cxaf-menu');
    menu.id = SHARE_MENU_ID;
    menu.setAttribute('data-testid', 'agent-flow-share-menu');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Share options');
    menu.hidden = true;
    var videoSection = shareEl('div', 'cxaf-section', 'Video');
    var replaySection = shareEl('div', 'cxaf-section', 'Replay file');
    var exportReplayButton = shareButton('Export replay', '', function () { void exportReplay(); }, 'agent-flow-export-replay');
    var openReplayButton = shareButton('Open replay...', '', openReplayPicker, 'agent-flow-open-replay');
    var metricsSection = shareEl('div', 'cxaf-section', 'Process metrics');
    var metricsButton = shareButton('Export metrics (.zip)', '', exportMetricsFromShare, 'agent-flow-share-export-metrics');
    var openHint = shareEl('div', 'cxaf-hint', 'Opens on this screen only; the shared session is untouched.');
    var fromStartOption = shareOption('fromStart', 'Start from the first step', 'Rewind, then play the whole session while recording');
    var directorOption = shareOption('director', 'Film with the Director camera', 'The Director picks the shots; your camera comes back after');
    var privacyOption = shareOption('privacy', 'Hide prompts and paths', 'Leave out your prompts, the session title and absolute paths');
    [videoSection, fromStartOption, directorOption, replaySection, exportReplayButton, privacyOption,
      openReplayButton, openHint, metricsSection, metricsButton
    ].forEach(function (node) { menu.appendChild(node); });

    var chip = shareEl('div', 'cxaf-chip');
    chip.setAttribute('data-testid', 'agent-flow-replay-chip');
    chip.hidden = true;
    var chipText = shareEl('span');
    var closeReplay = shareButton('Close replay', '', function () { closeSession(); }, 'agent-flow-close-replay');
    chip.appendChild(chipText);
    chip.appendChild(closeReplay);

    var status = shareEl('div', 'cxaf-status');
    status.setAttribute('data-testid', 'agent-flow-share-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    var statusText = shareEl('span');
    var dismiss = shareButton('', 'cxaf-x', function () { clearShareNotice(); }, 'agent-flow-share-dismiss');
    dismiss.labelEl.textContent = '\u00d7';
    dismiss.setAttribute('aria-label', 'Dismiss');
    status.appendChild(statusText);
    status.appendChild(dismiss);

    var fileInput = shareEl('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    fileInput.setAttribute('data-testid', 'agent-flow-replay-file');
    fileInput.addEventListener('change', function () { void openReplayFile(fileInput.files && fileInput.files[0]); });

    [bar, menu, chip, status, fileInput].forEach(function (node) { group.appendChild(node); });
    doc().body.appendChild(group);
    share.root = group;
    share.els = {
      bar: bar, rec: rec, recText: recText, record: record, recordIcon: recordIcon, menuButton: menuButton, menu: menu,
      videoSection: videoSection, fromStartOption: fromStartOption, directorOption: directorOption, replaySection: replaySection,
      privacyOption: privacyOption, exportReplay: exportReplayButton, openReplay: openReplayButton, openHint: openHint,
      metricsSection: metricsSection, exportMetrics: metricsButton, chip: chip, chipText: chipText, closeReplay: closeReplay,
      status: status, statusText: statusText, dismiss: dismiss, fileInput: fileInput
    };
    bindShareDocument();
    state.disposables.push(disposeShare);
    return group;
  }

  /** Escape closes the menu (focus back on its button), a click elsewhere too; the window size moves the group. */
  function bindShareDocument() {
    var page = doc();
    var onKey = function (event) {
      if (share.menuOpen && event.key === 'Escape') {
        event.stopPropagation();
        setShareMenu(false);
        share.els?.menuButton.focus?.();
      }
    };
    var onPointer = function (event) {
      if (share.menuOpen && share.root && !share.root.contains(event.target)) { setShareMenu(false); }
    };
    var onResize = function () { placeShareGroup(); };
    // A hidden tab draws nothing: its video waits instead of filming a still picture.
    var onVisibility = function () { share.recorder?.hold(!!page.hidden && !isImmersiveScene()); };
    page.addEventListener?.('visibilitychange', onVisibility);
    page.addEventListener?.('keydown', onKey, true);
    page.addEventListener?.('pointerdown', onPointer, true);
    root.addEventListener?.('resize', onResize);
    share.unbind = [function () {
      page.removeEventListener?.('keydown', onKey, true);
      page.removeEventListener?.('pointerdown', onPointer, true);
      root.removeEventListener?.('resize', onResize);
      page.removeEventListener?.('visibilitychange', onVisibility);
    }];
  }

  function setShareMenu(open, focusFirst) {
    var want = !!open && !!share.els && !isRecording();
    if (share.menuOpen === want) { return; }
    share.menuOpen = want;
    if (!share.els) { return; }
    share.els.menu.hidden = !want;
    share.els.menuButton.setAttribute('aria-expanded', want ? 'true' : 'false');
    if (want) {
      renderShareControls(true);
      if (focusFirst) { firstShareControl()?.focus?.(); }
    }
  }

  /** The menu's first control that is showing (keyboard focus lands there when it opens). */
  function firstShareControl() {
    var controls = share.els?.menu.querySelectorAll?.('input,button') || [];
    for (var i = 0; i < controls.length; i += 1) {
      var node = controls[i];
      var hidden = false;
      for (var up = node; up && up !== share.els.menu; up = up.parentNode) { if (up.hidden) { hidden = true; } }
      if (!hidden) { return node; }
    }
    return null;
  }

  function bindShareScene() {
    var scene = sceneEl();
    if (share.sceneBound || !scene?.addEventListener) { return; }
    share.sceneBound = true;
    var refresh = function () {
      if (isImmersiveScene() && isRecording()) { stopRecording('immersive'); }
      renderShareControls(true);
    };
    scene.addEventListener('enter-vr', refresh);
    scene.addEventListener('exit-vr', refresh);
  }

  /**
   * Beside the Director's HUD while the bar (and an open menu) fit between it
   * and the window's edge, the status line wrapping to that room; below the
   * HUD when they do not (a narrow window). Without the HUD: the top right.
   */
  function placeShareGroup() {
    var group = share.root;
    if (!group || group.style.display === 'none' || typeof group.getBoundingClientRect !== 'function') { return; }
    var top = SHARE_GAP_PX;
    var maxWidth = '';
    var hud = directorHud.root;
    var hudBox = hud && typeof hud.getBoundingClientRect === 'function' ? hud.getBoundingClientRect() : null;
    if (hudBox && hudBox.height > 0 && hudBox.width > 0) {
      var right = (root.innerWidth || doc().documentElement?.clientWidth || 0) - SHARE_GAP_PX;
      var room = right - (hudBox.right + 8);
      var needed = Math.max(share.els.bar.getBoundingClientRect().width, share.menuOpen ? share.els.menu.getBoundingClientRect().width : 0);
      if (needed > room) { top = Math.round(hudBox.bottom + 8); } else { maxWidth = Math.floor(room) + 'px'; }
    }
    if (top !== share.placedTop) {
      share.placedTop = top;
      group.style.top = top + 'px';
    }
    if (group.style.maxWidth !== maxWidth) { group.style.maxWidth = maxWidth; }
  }

  function setShown(node, shown) {
    if (node && node.hidden === !!shown) { node.hidden = !shown; }
  }

  /** Repaints the group; `force` skips the unchanged-state shortcut. Called from renderPanel. */
  function renderShareControls(force) {
    var recording = isRecording();
    var visible = state.active && !isImmersiveScene() && !!doc()?.body;
    if (!visible && recording) { stopRecording(state.active ? 'immersive' : 'closed'); recording = false; }
    if (!visible) {
      if (share.root && share.root.style.display !== 'none') { share.root.style.display = 'none'; }
      setShareMenu(false);
      share.signature = '';
      return;
    }
    if (!ensureShareGroup()) { return; }
    bindShareScene();
    var recordable = !!view && canRecord();
    var stateNow = recording ? share.recorder.getState() : null;
    var stopping = !!stateNow && stateNow.status === 'stopping';
    var exportable = !!exportableDataset();
    var local = isLocalViewer();
    var metrics = canExportMetrics();
    var signature = [recordable, recording, stopping, stateNow ? formatElapsed(stateNow.elapsedMs) : '', share.saving, exportable, local, metrics,
      share.menuOpen, share.noticeVersion, state.localReplay ? state.localReplay.name : ''].join('|');
    if (!force && signature === share.signature) { placeShareGroup(); return; }
    share.signature = signature;
    var els = share.els;
    if (share.root.style.display !== 'flex') { share.root.style.display = 'flex'; }
    if (recording) { setShareMenu(false); }
    // The primary action: Record video, or Stop while recording, or Saving... after.
    setShown(els.record, recordable || recording || share.saving);
    var busy = stopping || share.saving;
    els.record.disabled = busy;
    els.record.labelEl.textContent = busy ? 'Saving...' : (recording ? 'Stop' : 'Record video');
    els.record.className = 'cxaf-btn ' + (recording && !busy ? 'cxaf-stop' : 'cxaf-primary');
    els.recordIcon.className = recording && !busy ? 'cxaf-square' : 'cxaf-dot';
    els.recordIcon.hidden = busy;
    els.record.setAttribute('aria-label', busy ? 'Saving the video' : (recording ? 'Stop recording and save the video' : 'Record the scene as a video'));
    els.record.title = recording ? 'Stop and save the video now' : 'Record the scene as a video file on this computer';
    setShown(els.rec, recording && !stopping);
    els.recText.textContent = recording ? 'REC ' + formatElapsed(stateNow.elapsedMs) : '';
    // The menu: hidden while recording or saving, its items only when they can work.
    setShown(els.menuButton, !recording && !share.saving && (exportable || local || metrics || recordable));
    [els.videoSection, els.fromStartOption, els.directorOption].forEach(function (node) { setShown(node, recordable); });
    setShown(els.replaySection, exportable || local);
    setShown(els.exportReplay, exportable);
    setShown(els.privacyOption, exportable);
    setShown(els.openReplay, local);
    setShown(els.openHint, local);
    setShown(els.metricsSection, metrics);
    setShown(els.exportMetrics, metrics);
    // A replay file opened here.
    setShown(els.chip, !!state.localReplay);
    if (state.localReplay) {
      els.chipText.textContent = 'Replay: ' + compact(state.localReplay.name, 40) + ' (this screen only)';
    }
    // The status line.
    var notice = share.notice;
    setShown(els.status, !!notice);
    if (notice) {
      els.status.setAttribute('data-kind', notice.kind);
      if (els.statusText.textContent !== notice.text) { els.statusText.textContent = notice.text; }
    }
    placeShareGroup();
  }

  function disposeShare() {
    if (isRecording()) { stopRecording('closed'); }
    clearShareTimers();
    if (share.noticeTimer !== null) { root.clearTimeout?.(share.noticeTimer); share.noticeTimer = null; }
    share.unbind.forEach(function (off) { off(); });
    share.unbind = [];
    share.root?.parentNode?.removeChild?.(share.root);
    share.root = null;
    share.els = null;
    share.menuOpen = false;
    share.notice = null;
    share.signature = '';
    share.placedTop = SHARE_GAP_PX;
  }

  function shareSnapshot() {
    var els = share.els;
    return {
      visible: !!share.root && share.root.style.display !== 'none',
      recording: share.recorder ? share.recorder.getState() : { status: 'idle', elapsedMs: 0 },
      saving: share.saving,
      localReplay: state.localReplay ? Object.assign({}, state.localReplay) : null,
      options: Object.assign({}, share.options),
      lastSaved: share.lastSaved,
      menuOpen: share.menuOpen,
      notice: share.notice ? Object.assign({}, share.notice) : null,
      top: share.placedTop,
      buttons: els ? {
        record: els.record.hidden ? '' : els.record.labelEl.textContent,
        menu: !els.menuButton.hidden,
        exportReplay: !els.exportReplay.hidden,
        openReplay: !els.openReplay.hidden,
        exportMetrics: !els.exportMetrics.hidden,
        rec: els.rec.hidden ? '' : els.recText.textContent
      } : null
    };
  }

  var shareApi = {
    REPLAY: REPLAY,
    redactAbsolutePaths: redactAbsolutePaths,
    isAbsolutePathLike: isAbsolutePathLike,
    replayIdTag: replayIdTag,
    sanitizeReplayDataset: sanitizeReplayDataset,
    buildReplayFile: buildReplayFile,
    validateReplayFile: validateReplayFile,
    parseReplayText: parseReplayText,
    replayFileStem: replayFileStem,
    recordingFormat: recordingFormat,
    createReplayRecorder: createReplayRecorder,
    formatElapsed: formatElapsed,
    formatBytes: formatBytes,
    withWebmDuration: withWebmDuration,
    isLocalViewer: isLocalViewer,
    startRecording: startRecording,
    stopRecording: stopRecording,
    exportReplay: exportReplay,
    exportMetrics: exportMetricsFromShare,
    openReplayFile: openReplayFile,
    loadLocalReplay: loadLocalReplay,
    leaveLocalReplay: leaveLocalReplay,
    notice: shareNotice,
    snapshot: shareSnapshot,
    options: share.options
  };
