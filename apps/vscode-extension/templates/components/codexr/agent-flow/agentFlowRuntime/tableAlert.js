// == agentFlowRuntime.js | tableAlert (assembled per manifest.json; see COMPONENTS.md) ==
  // The table warns (#1130): its edge turns amber, and a sign over the
  // timeline says why, while the agent waits for the person or the step on the
  // table is a failed test. It neither blinks nor sounds: it is seen from
  // anywhere in the room, and goes by itself.

  var ALERT_COLOR = '#f59e0b';
  // In the root's frame: over the lectern's upper edge, facing who stands at the table.
  var ALERT_SIGN = { y: 0.42, z: 1.43, tilt: -20, height: 0.15, charWidth: 0.052 };
  // What the agent waits for (AgentFlowEntity.waiting).
  var WAITING_TEXT = {
    permission: ' is waiting for your permission',
    answer: ' is waiting for your answer',
    person: ' is waiting for you'
  };

  /** What a live session waits for now, wherever the playhead is, or ''. */
  function waitingFor(entityState, timeline) {
    if (!entityState?.live) { return ''; }
    if (WAITING_TEXT[entityState.waiting]) { return entityState.waiting; }
    // A chat of the IDE says it in a step of its own.
    var turn = timeline.turns[timeline.turns.length - 1];
    var asks = !!turn && turn.start >= 0 && timeline.steps.slice(turn.start).some(function (step) { return step.kind === 'wait' && step.status === 'running'; });
    return asks ? 'permission' : '';
  }

  /** Whether the step under the playhead is a test run that failed. */
  function failedTest(dataset, step) {
    if (step?.kind !== 'execute') { return false; }
    return (dataset.turns || []).some(function (turn) {
      return (turn.summary?.tests || []).some(function (run) { return run.seq === step.seq && run.result === 'fail'; });
    });
  }

  /** The sign's words, '' without anything to warn of. */
  function tableAlertText(dataset, timeline, entityState, step) {
    var waiting = waitingFor(entityState, timeline);
    if (waiting) { return compact(dataset.session?.agent || 'The agent', 20) + WAITING_TEXT[waiting]; }
    return failedTest(dataset, step) ? 'A test failed' : '';
  }

  function buildTableAlert(v) {
    var sign = entity('a-entity', Object.assign({ visible: 'false', 'data-codexr-role': 'agent-flow alert' }, onLectern(ALERT_SIGN.y, ALERT_SIGN.z, ALERT_SIGN.tilt)));
    var plate = entity('a-plane', { width: 1, height: ALERT_SIGN.height, material: 'color: ' + ALERT_COLOR + '; shader: flat' });
    // A-Frame prints one character as width / (wrapCount + 0.5) metres.
    var label = text('', '0 0 0.012', ALERT_SIGN.charWidth * 60.5, '#111827', 'center', 60);
    sign.appendChild(plate);
    sign.appendChild(label);
    v.lectern.el.appendChild(sign);
    v.alert = { sign: sign, plate: plate, label: label, text: '' };
  }

  function paintTableEdge(color) {
    doc()?.getElementById?.('codexrAnalysisTable')?.components?.['codexr-analysis-table']?.setEdgeAlert?.(color);
  }

  function renderTableAlert(v) {
    if (!v?.alert) { return; }
    // A replay opened on this screen (#1128) is of another moment: nobody waits in it.
    var words = tableAlertText(v.dataset, v.timeline, state.localReplay ? null : state.entity, v.cityState?.current);
    if (words === v.alert.text) { return; }
    v.alert.text = words;
    if (words) {
      setText(v.alert.label, words);
      v.alert.plate.setAttribute('width', words.length * ALERT_SIGN.charWidth + 0.2);
    }
    setNodeVisible(v.alert.sign, !!words);
    paintTableEdge(words ? ALERT_COLOR : null);
  }

  /** The city goes: the table keeps no warning of a session that is not on it. */
  function clearTableAlert(v) {
    if (v.alert?.text) { paintTableEdge(null); }
    v.alert = null;
  }
