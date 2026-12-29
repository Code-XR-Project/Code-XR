// == agentFlowRuntime.js | directorControls (assembled per manifest.json; see COMPONENTS.md) ==
  // The Director's on-screen controls (#681) and its clear shot (#680),
  // docs/agent-flow/director.md.
  //
  // While the Director drives the camera, the in-scene controller panel is
  // often behind the viewer, or ducked out of the shot (below), so the same
  // controls come to the screen: a compact bar at the top centre under the
  // Director badge, with the transport, the pace, the view toggles and the
  // way out. Every button calls exactly what the panel's button calls. The
  // bar is DOM outside the scene element, so pressing it is never camera
  // input and never hands the camera back.
  //
  // The clear shot: a few times a second the Director asks the shared panel
  // ducker (CodeXRCommonRuntime.createPanelDucker) to take every floating
  // panel that stands between the camera and the shot's subject (or across
  // the middle of the view) out of the picture, neither drawn nor clickable.
  // They stay out until the Director is turned off, so a follow shot never
  // makes a panel blink in and out.

  var DIRECTOR_HUD_REFRESH_MS = 250;
  var DIRECTOR_DUCK_MS = 200;
  var HUD_IDLE = '#334155';
  var HUD_ACTIVE = '#047857';
  var HUD_DISABLED = '#1e293b';
  var ALL_HUD_TOGGLES = [['trail', 'Trail'], ['heat', 'Heat'], ['blast', 'Blast radius'], ['rings', 'Turn rings'], ['seeThrough', 'See-through'], ['forecast', 'Forecast']];

  /** The HUD's switches; #1113: no Forecast switch while Code Forecast is paused. */
  function hudToggles() {
    var paused = root.CodeXRAnalysisModeRuntime?.isModePaused?.('forecast') === true;
    return ALL_HUD_TOGGLES.filter(function (def) { return def[0] !== 'forecast' || !paused; });
  }

  var directorHud = {
    root: null,
    bar: null,
    buttons: null,
    signature: '',
    refreshedAt: 0,
    ducker: null,
    duckedAt: 0,
    eye: null,
    aim: null,
    forward: null
  };

  /** The badge's home: a column at the top centre, the badge over the control bar. */
  function ensureDirectorHudRoot() {
    if (directorHud.root || !doc()?.body) { return directorHud.root; }
    var hudRoot = doc().createElement('div');
    hudRoot.setAttribute('data-testid', 'agent-flow-director-hud');
    hudRoot.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:30;pointer-events:none;'
      + 'display:flex;flex-direction:column;align-items:center;gap:6px;max-width:min(96vw,1000px)';
    doc().body.appendChild(hudRoot);
    directorHud.root = hudRoot;
    return hudRoot;
  }

  function hudButton(label, title, onClick) {
    var button = doc().createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title || label;
    button.setAttribute('aria-label', title || label);
    button.style.cssText = 'min-height:32px;min-width:32px;padding:4px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.35);'
      + 'background:' + HUD_IDLE + ';color:#f8fafc;font:600 12px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer;white-space:nowrap';
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      onClick();
      renderDirectorControls(true);
    });
    return button;
  }

  function hudDivider() {
    var divider = doc().createElement('span');
    divider.setAttribute('aria-hidden', 'true');
    divider.style.cssText = 'width:1px;align-self:stretch;margin:2px 4px;background:rgba(148,163,184,.35)';
    return divider;
  }

  function ensureDirectorBar() {
    if (directorHud.bar || !ensureDirectorHudRoot()) { return directorHud.bar; }
    var bar = doc().createElement('div');
    bar.setAttribute('data-testid', 'agent-flow-director-controls');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Agent flow controls');
    bar.style.cssText = 'pointer-events:auto;display:none;flex-wrap:wrap;justify-content:center;align-items:center;gap:4px;padding:6px;'
      + 'border-radius:12px;background:rgba(8,15,30,.86);border:1px solid rgba(148,163,184,.35)';
    var b = {
      prevTurn: hudButton('Prev turn', 'Previous turn', function () { playbackByPerson('previousTurn'); }),
      back: hudButton('Back', 'Step back', function () { playbackByPerson('stepBack'); }),
      play: hudButton('Play', 'Play or pause', function () { playbackByPerson('toggle'); }),
      next: hudButton('Next', 'Step forward', function () { playbackByPerson('stepForward'); }),
      nextTurn: hudButton('Next turn', 'Next turn', function () { playbackByPerson('nextTurn'); }),
      realTime: hudButton('Real time', 'Real time pace', function () {
        playbackByPerson('setRealTime', !state.playback.getState().realTime);
      }),
      speeds: SPEED_PRESETS.map(function (speed) {
        var button = hudButton(speed + 'x', 'Speed ' + speed + 'x', function () { playbackByPerson('setSpeed', speed); });
        button.dataset.speed = String(speed);
        return button;
      }),
      toggles: hudToggles().map(function (def) {
        var button = hudButton(def[1], def[1], function () { setToggleByPerson(def[0], !state.toggles[def[0]]); });
        button.dataset.toggle = def[0];
        return button;
      }),
      exit: hudButton('Exit Director (C)', 'Turn the Director off and fly back to your view', function () { setDirector(false, 'user'); })
    };
    b.exit.style.background = '#7f1d1d';
    [b.prevTurn, b.back, b.play, b.next, b.nextTurn, hudDivider(), b.realTime].concat(b.speeds, [hudDivider()], b.toggles, [hudDivider(), b.exit])
      .forEach(function (node) { bar.appendChild(node); });
    directorHud.root.appendChild(bar);
    directorHud.bar = bar;
    directorHud.buttons = b;
    return bar;
  }

  function paintHudButton(button, color, pressed) {
    button.style.background = color;
    button.disabled = color === HUD_DISABLED;
    button.style.cursor = button.disabled ? 'default' : 'pointer';
    button.style.opacity = button.disabled ? '0.6' : '1';
    if (typeof pressed === 'boolean') { button.setAttribute('aria-pressed', pressed ? 'true' : 'false'); }
  }

  /** Repaints the bar from the playback and toggles; `force` skips the throttle. Shown only while the Director is on. */
  function renderDirectorControls(force) {
    if (!director.enabled) {
      if (directorHud.bar && directorHud.bar.style.display !== 'none') { directorHud.bar.style.display = 'none'; }
      directorHud.signature = '';
      return;
    }
    var clock = now();
    if (!force && clock - directorHud.refreshedAt < DIRECTOR_HUD_REFRESH_MS) { return; }
    directorHud.refreshedAt = clock;
    if (!ensureDirectorBar()) { return; }
    var playback = state.playback?.getState() || { playing: false, speed: 1, realTime: true, count: 0 };
    var forecastReady = view?.forecastWeather?.forecast?.status === 'ready';
    var enabled = !!view && playback.count > 0;
    var signature = [enabled, playback.playing, playback.speed, playback.realTime, forecastReady, view?.sceneView]
      .concat(hudToggles().map(function (def) { return !!state.toggles[def[0]]; })).join('|');
    directorHud.bar.style.display = 'flex';
    if (signature === directorHud.signature) { return; }
    directorHud.signature = signature;
    var b = directorHud.buttons;
    b.play.textContent = playback.playing ? 'Pause' : 'Play';
    [b.prevTurn, b.back, b.next, b.nextTurn].forEach(function (button) { paintHudButton(button, enabled ? HUD_IDLE : HUD_DISABLED); });
    paintHudButton(b.play, enabled ? HUD_ACTIVE : HUD_DISABLED, enabled ? playback.playing : undefined);
    paintHudButton(b.realTime, playback.realTime ? HUD_ACTIVE : HUD_IDLE, !!playback.realTime);
    b.speeds.forEach(function (button) {
      var on = Number(button.dataset.speed) === playback.speed;
      paintHudButton(button, on ? HUD_ACTIVE : HUD_IDLE, on);
    });
    b.toggles.forEach(function (button) {
      var key = button.dataset.toggle;
      var works = toggleApplies(view, key) && (key !== 'forecast' || forecastReady);
      var on = works && !!state.toggles[key];
      paintHudButton(button, !works ? HUD_DISABLED : on ? HUD_ACTIVE : HUD_IDLE, on);
    });
  }

  // ---- the clear shot (#680) ---------------------------------------------

  function directorDucker() {
    var common = root.CodeXRCommonRuntime;
    if (!directorHud.ducker && typeof common?.createPanelDucker === 'function') {
      directorHud.ducker = common.createPanelDucker();
    }
    return directorHud.ducker;
  }

  /** A few times a second: ducks the panels between the camera and the shot's subject (table-local in director.subject). */
  function clearDirectorShot(v) {
    var clock = now();
    if (clock - directorHud.duckedAt < DIRECTOR_DUCK_MS) { return; }
    directorHud.duckedAt = clock;
    var ducker = directorDucker();
    var camera = sceneEl()?.camera;
    var T = root.AFRAME?.THREE;
    if (!ducker || !camera || !T?.Vector3 || !v?.group) { return; }
    if (!directorHud.eye) {
      directorHud.eye = new T.Vector3();
      directorHud.aim = new T.Vector3();
      directorHud.forward = new T.Vector3();
    }
    camera.updateMatrixWorld?.(true);
    camera.getWorldPosition(directorHud.eye);
    // A THREE camera's getWorldDirection is where it looks.
    camera.getWorldDirection(directorHud.forward);
    directorHud.aim.set(director.subject.x, director.subject.y, director.subject.z);
    v.group.updateMatrixWorld?.(true);
    v.group.localToWorld(directorHud.aim);
    ducker.update(directorHud.eye, directorHud.aim, directorHud.forward);
  }

  /** Every ducked panel back, as its own runtime last left it. */
  function restoreDirectorShot() {
    directorHud.ducker?.restore();
    directorHud.duckedAt = 0;
  }

  function disposeDirectorHud() {
    restoreDirectorShot();
    directorHud.root?.parentNode?.removeChild?.(directorHud.root);
    directorHud.root = null;
    directorHud.bar = null;
    directorHud.buttons = null;
    directorHud.signature = '';
  }

  function directorHudSnapshot() {
    var bar = directorHud.bar;
    return {
      controls: !!bar && bar.style.display !== 'none',
      ducked: directorHud.ducker ? directorHud.ducker.count() : 0,
      duckedIds: directorHud.ducker ? directorHud.ducker.ids() : []
    };
  }
