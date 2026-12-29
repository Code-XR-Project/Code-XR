// == agentFlowRuntime.js | lecternControls (assembled per manifest.json; see COMPONENTS.md) ==
  // The playback buttons in front of the timeline (#1558), so that nobody has
  // to turn to the panel for every step. They do what the panel's own do, for
  // everybody in the room. A lip between the lectern and the table's edge: it
  // hangs from the lectern, so every view of the table keeps it.

  // The lip, in the root's frame: from the lectern's lower edge to the table's edge, almost flat.
  var LECTERN_LIP = { y: 0.03, z: 1.957, tilt: -78, height: 0.17, scale: 0.38 };
  var LECTERN_BUTTON = { width: 1.08, gap: 0.06, liveWidth: 0.86, viewWidth: 1.6 };

  /** A spot of the root's frame (x 0), and its tilt, in the lectern's own. */
  function onLectern(y, z, tilt) {
    var angle = TIMELINE.tilt * Math.PI / 180;
    var dy = y - TIMELINE.y;
    var dz = z - TIMELINE.z;
    return {
      position: '0 ' + (dy * Math.cos(angle) + dz * Math.sin(angle)).toFixed(4) + ' ' + (dz * Math.cos(angle) - dy * Math.sin(angle)).toFixed(4),
      rotation: (tilt - TIMELINE.tilt) + ' 0 0'
    };
  }

  /** The view that comes after the one on the table, of those this session can be shown with. */
  function nextSceneView(v) {
    var shown = sceneViews.indexOf(shownSceneView(v));
    for (var step = 1; step < sceneViews.length; step += 1) {
      var candidate = sceneViews[(shown + step) % sceneViews.length];
      if (!sceneViewUnavailable(v, candidate)) { return candidate; }
    }
    return null;
  }

  /** At the last step and going on with the agent. */
  function atThePresent(playback) { return playback.followLive && playback.index >= playback.count - 1; }

  /** To the last step, and on with the agent; pressed there, the table stays where it is while the agent goes on. */
  function goLive() {
    var playback = state.playback.getState();
    if (atThePresent(playback)) { playbackByPerson('setFollowLive', false); return; }
    state.playback.setFollowLive(true);
    playbackByPerson('seek', playback.count - 1);
  }

  function lecternButtonDefs(v) {
    var play = function (action) { return function () { playbackByPerson(action); }; };
    var size = LECTERN_BUTTON.width;
    return [
      { key: 'prevTurn', label: 'Prev turn', width: size, press: play('previousTurn') },
      { key: 'back', label: 'Back', width: size, press: play('stepBack') },
      { key: 'play', label: 'Play', width: size, press: play('toggle') },
      { key: 'next', label: 'Next', width: size, press: play('stepForward') },
      { key: 'nextTurn', label: 'Next turn', width: size, press: play('nextTurn') },
      { key: 'live', label: 'Live', width: LECTERN_BUTTON.liveWidth, press: goLive },
      { key: 'view', label: 'City', width: LECTERN_BUTTON.viewWidth, press: function () {
        var next = nextSceneView(v);
        if (next) { setSceneViewByPerson(next.id); }
      } }
    ];
  }

  function buildLecternControls(v) {
    var defs = lecternButtonDefs(v);
    var width = defs.reduce(function (sum, def) { return sum + def.width + LECTERN_BUTTON.gap; }, LECTERN_BUTTON.gap);
    var lip = entity('a-entity', Object.assign({ 'data-codexr-role': 'agent-flow playback' }, onLectern(LECTERN_LIP.y, LECTERN_LIP.z, LECTERN_LIP.tilt)));
    lip.appendChild(entity('a-plane', {
      width: width * LECTERN_LIP.scale + 0.04, height: LECTERN_LIP.height,
      material: 'color: #0b1220; shader: flat'
    }));
    var row = entity('a-entity', { position: '0 0 0.004', scale: LECTERN_LIP.scale + ' ' + LECTERN_LIP.scale + ' ' + LECTERN_LIP.scale });
    lip.appendChild(row);
    var left = -width / 2 + LECTERN_BUTTON.gap;
    v.lecternButtons = {};
    defs.forEach(function (def) {
      var button = panelButton(def.label, left + def.width / 2, 0, def.width, def.press);
      left += def.width + LECTERN_BUTTON.gap;
      row.appendChild(button.el);
      v.lecternButtons[def.key] = button;
    });
    v.lectern.el.appendChild(lip);
  }

  /** The same state as the panel's transport, from the same playback. */
  function renderLecternControls(v) {
    var buttons = v?.lecternButtons;
    var playback = state.playback?.getState();
    if (!buttons || !playback) { return; }
    var idle = playback.count > 0 ? BUTTON_IDLE : BUTTON_DISABLED;
    ['prevTurn', 'back', 'next', 'nextTurn'].forEach(function (key) { paintButton(buttons[key], idle); });
    setText(buttons.play.label, playback.playing ? 'Pause' : 'Play');
    paintButton(buttons.play, playback.count > 0 ? BUTTON_ACTIVE : BUTTON_DISABLED);
    setText(buttons.live.label, playback.live ? 'Live' : 'Last');
    paintButton(buttons.live, playback.count > 0 && atThePresent(playback) ? BUTTON_ACTIVE : idle);
    setText(buttons.view.label, 'View: ' + shownSceneView(v).label);
    paintButton(buttons.view, nextSceneView(v) ? BUTTON_IDLE : BUTTON_DISABLED);
  }
