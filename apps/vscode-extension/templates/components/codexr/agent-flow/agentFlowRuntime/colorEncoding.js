// == agentFlowRuntime.js | colorEncoding (assembled per manifest.json; see COMPONENTS.md) ==
  // Pure colour functions: every hex the scene paints is chosen here, so the
  // encodings (verb hues, heat, turn ramp, delta caps) are unit-testable. Mixing
  // is the shared city's (city/codexrCityRuntime/cityColors.js).

  /** The colour of a step kind on ticks, pulses and the probe halo. */
  function kindColor(kind, failed) {
    if (failed) { return COLORS.failed; }
    if (kind === 'read') { return COLORS.read; }
    if (kind === 'search') { return COLORS.search; }
    if (kind === 'write') { return COLORS.write; }
    if (kind === 'execute') { return COLORS.executeOk; }
    if (kind === 'wait') { return COLORS.unread; }
    if (kind === 'delegate') { return '#e2e8f0'; }
    if (kind === 'mcp') { return COLORS.mcp; }
    return COLORS.think;
  }

  /** A worker's colour: emerald for the main agent, then a fixed cycle. */
  function actorColor(actorIndex) {
    var index = Math.max(0, Math.floor(Number(actorIndex) || 0));
    return index === 0 ? ACCENT : ACTOR_PALETTE[(index - 1) % ACTOR_PALETTE.length];
  }

  /** Turn ring colour: a sequential ramp, the first turn coolest. */
  function turnColor(turnIndex, turnCount) {
    var count = Math.max(1, Number(turnCount) || 1);
    return rampColor(TURN_RAMP, count === 1 ? 0.5 : Math.max(0, Number(turnIndex) || 0) / (count - 1));
  }

  /**
   * What happened to a file so far, one word: the Heat view's category.
   * 'deleted' beats 'created' beats 'written' beats 'read' beats 'searched'.
   */
  function heatCategory(fileState) {
    if (!fileState) { return 'untouched'; }
    if (fileState.deleted) { return 'deleted'; }
    if (fileState.touches.writes > 0) { return fileState.created ? 'created' : 'written'; }
    if (fileState.touches.reads > 0) { return 'read'; }
    if (fileState.touches.searches > 0) { return 'searched'; }
    return 'untouched';
  }

  function baseColor(outside) {
    return outside ? COLORS.outside : COLORS.base;
  }

  /** Heat view: the end-of-session (or playhead) footprint. */
  function heatColor(fileState, outside) {
    var category = heatCategory(fileState);
    if (category === 'created') { return COLORS.created; }
    if (category === 'written') { return COLORS.write; }
    if (category === 'read') { return COLORS.heatRead; }
    if (category === 'searched') { return mixHex(baseColor(outside), COLORS.heatSearch, 0.45); }
    if (category === 'deleted') { return COLORS.baseDark; }
    return mixHex(baseColor(outside), COLORS.baseDark, 0.35);
  }

  /**
   * Replay view: untouched files stay neutral slate; a touched file keeps a
   * soft tint of what was done to it; the file under the probe glows in the
   * full verb colour (focus + context, research.md section 3.3).
   */
  function replayColor(fileState, outside, focusKind) {
    var neutral = baseColor(outside);
    if (focusKind === 'delete') { return COLORS.deltaUp; }
    if (focusKind) {
      return focusKind === 'write' && fileState?.created ? COLORS.created : kindColor(focusKind, false);
    }
    var category = heatCategory(fileState);
    if (category === 'created') { return mixHex(neutral, COLORS.created, 0.42); }
    if (category === 'written') { return mixHex(neutral, COLORS.write, 0.42); }
    if (category === 'read') { return mixHex(neutral, COLORS.read, 0.34); }
    if (category === 'searched') { return mixHex(neutral, COLORS.search, 0.16); }
    return neutral;
  }

  /** Delta cap on a written building: diverging hue by sign, thickness by magnitude. */
  function deltaCapStyle(codeLines, maxAbs) {
    var value = Number(codeLines) || 0;
    var magnitude = Math.min(1, Math.abs(value) / Math.max(1, Number(maxAbs) || 1));
    return {
      color: value < 0 ? COLORS.deltaDown : COLORS.deltaUp,
      thickness: 0.008 + magnitude * 0.034,
      sign: value < 0 ? -1 : (value > 0 ? 1 : 0)
    };
  }
