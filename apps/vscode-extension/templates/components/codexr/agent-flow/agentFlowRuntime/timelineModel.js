// == agentFlowRuntime.js | timelineModel (assembled per manifest.json; see COMPONENTS.md) ==
  // Pure model: dataset -> ordered timeline -> the city's state at any step.
  // Seeking is a recomputation (stateAt), never an undo log, so it is
  // idempotent; only a forward single step animates (see playbackMachine.js).
  // Step positions are timeline INDEXES (0..steps-1, -1 = before the first
  // step); a dataset's `seq` is kept on each entry for display and joins.

  function toNumber(value, fallback) {
    var number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function normalizeFile(file, index) {
    var touches = file?.touches || {};
    return {
      index: index,
      path: String(file?.path || ''),
      name: String(file?.name || String(file?.path || '').split('/').pop() || ''),
      dir: String(file?.dir || ''),
      language: file?.language || '',
      loc: Math.max(0, toNumber(file?.loc, 0)),
      complexity: toNumber(file?.complexity, 0),
      // How many functions it has now, and had when the session began; undefined when nobody counted them.
      functions: Number.isFinite(file?.functions) ? file.functions : undefined,
      baseFunctions: Number.isFinite(file?.baseFunctions) ? file.baseFunctions : undefined,
      x: toNumber(file?.x, 0),
      z: toNumber(file?.z, 0),
      w: Math.max(0.005, toNumber(file?.w, 0.05)),
      d: Math.max(0.005, toNumber(file?.d, 0.05)),
      h: Math.max(CITY.minHeight, toNumber(file?.h, CITY.minHeight)),
      baseY: Number.isFinite(Number(file?.baseY)) && file?.baseY !== null && file?.baseY !== undefined ? Number(file.baseY) : undefined,
      touches: {
        reads: toNumber(touches.reads, 0), writes: toNumber(touches.writes, 0),
        searches: toNumber(touches.searches, 0), executes: toNumber(touches.executes, 0)
      },
      firstStep: toNumber(file?.firstStep, -1),
      lastStep: toNumber(file?.lastStep, -1),
      turns: Array.isArray(file?.turns) ? file.turns.map(Number) : [],
      created: file?.created === true,
      deleted: file?.deleted === true,
      outside: typeof file?.outside === 'boolean' ? file.outside : null,
      // Did it exist before the session? Older datasets only know "created".
      existed: typeof file?.existed === 'boolean' ? file.existed : file?.created !== true,
      delta: file?.delta && typeof file.delta === 'object'
        ? { codeLines: toNumber(file.delta.codeLines, 0), complexity: toNumber(file.delta.complexity, 0) }
        : null,
      dependents: toNumber(file?.dependents, -1),
      floors: normalizeFloors(file?.floors)
    };
  }

  /**
   * A dataset built with taller buildings than the city allows (an older
   * server, or a saved export) is scaled down to CITY.maxHeight, keeping
   * the proportions between buildings, so the city always stays below the
   * UFO lane and the viewer's eye line.
   */
  function fitHeights(files) {
    var tallest = files.reduce(function (top, file) { return Math.max(top, file.h); }, 0);
    if (!(tallest > CITY.maxHeight)) { return; }
    var k = (CITY.maxHeight - CITY.minHeight) / Math.max(1e-6, tallest - CITY.minHeight);
    files.forEach(function (file) { file.h = CITY.minHeight + (file.h - CITY.minHeight) * k; });
  }

  /** Resolves a step's list of files (indexes or paths) to valid indexes. */
  function fileIndexesOf(list, files, validFile) {
    return list.map(function (entry) {
      if (typeof entry === 'number') { return entry; }
      var path = String(entry || '');
      var found = files.find(function (file) { return file.path === path || (path && path.endsWith('/' + file.path)); });
      return found ? found.index : -1;
    }).filter(validFile);
  }

  /**
   * The lifecycle of the files a step changes: which it brings into being and
   * which it removes. Datasets carry them per step (`created`, `deleted`);
   * older ones only flag the file, so a created file appears at its first
   * step and a deleted one goes at its last.
   */
  function createdFilesOf(step, seq, files, validFile, flagged) {
    return Array.isArray(step.created) ? fileIndexesOf(step.created, files, validFile) : (flagged.created[seq] || []).slice();
  }

  function deletedFilesOf(step, seq, files, validFile, flagged) {
    return Array.isArray(step.deleted) ? fileIndexesOf(step.deleted, files, validFile) : (flagged.deleted[seq] || []).slice();
  }

  /** The flagged files by the step that creates or removes them, read once: most steps change no file. */
  function flaggedFiles(files) {
    var flagged = { created: {}, deleted: {} };
    var add = function (list, seq, index) { (list[seq] = list[seq] || []).push(index); };
    files.forEach(function (file) {
      if (file.created) { add(flagged.created, file.firstStep, file.index); }
      if (file.deleted) { add(flagged.deleted, file.lastStep, file.index); }
    });
    return flagged;
  }

  /**
   * The workers on the table. actors[0] is always the main agent; a dataset
   * from before multi-agent tracing gets that one actor synthesized.
   */
  function normalizeActors(rawActors, steps, session) {
    var list = Array.isArray(rawActors) ? rawActors.filter(function (actor) { return actor && typeof actor === 'object'; }) : [];
    var actors = list.map(function (actor, order) {
      return {
        index: order,
        id: String(actor.id || (order === 0 ? 'main' : 'agent-' + order)),
        label: String(actor.label || (order === 0 ? session.agent || 'Agent' : 'Subagent ' + order)),
        kind: order === 0 ? 'main' : 'subagent',
        parent: order === 0 ? null : Math.max(0, Math.min(order - 1, Math.floor(toNumber(actor.parent, 0)))),
        spawnStep: actor.spawnStep === null || actor.spawnStep === undefined ? null : toNumber(actor.spawnStep, null),
        steps: Math.max(0, toNumber(actor.steps, 0))
      };
    });
    if (!actors.length) {
      actors.push({ index: 0, id: 'main', label: String(session.agent || 'Agent'), kind: 'main', parent: null, spawnStep: null, steps: 0 });
    }
    // Older traces flag a subagent step with `subagent: true` and no actor.
    return actors;
  }

  /** Defensive copy with every array present; null for something that is not a dataset. */
  function normalizeDataset(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.files)) { return null; }
    var files = raw.files.map(normalizeFile);
    fitHeights(files);
    var fileCount = files.length;
    var validFile = function (index) { return Number.isInteger(index) && index >= 0 && index < fileCount; };
    var flagged = flaggedFiles(files);
    var steps = (Array.isArray(raw.steps) ? raw.steps : [])
      .filter(function (step) { return step && typeof step === 'object'; })
      .map(function (step, order) {
        var seq = toNumber(step.seq, order);
        return Object.assign({}, step, {
          seq: seq,
          turn: Math.max(0, toNumber(step.turn, 0)),
          kind: String(step.kind || 'other'),
          status: String(step.status || 'done'),
          title: String(step.title || step.tool || step.kind || 'Step'),
          tool: String(step.tool || ''),
          files: (Array.isArray(step.files) ? step.files : []).map(Number).filter(validFile),
          actor: Math.max(0, Math.floor(toNumber(step.actor, 0))),
          spawns: step.spawns === undefined || step.spawns === null ? null : Math.floor(toNumber(step.spawns, -1)),
          creates: createdFilesOf(step, seq, files, validFile, flagged),
          deletes: deletedFilesOf(step, seq, files, validFile, flagged),
          floors: normalizeStepFloors(step.floors, files),
          mcp: step.mcp === undefined || step.mcp === null ? null : Math.floor(toNumber(step.mcp, -1)),
          mcpTool: step.mcpTool ? String(step.mcpTool) : ''
        });
      })
      .sort(function (a, b) { return a.seq - b.seq; });
    var session = Object.assign({ id: '', agent: 'Agent', label: '', live: false }, raw.session || {});
    var actors = normalizeActors(raw.actors, steps, session);
    steps.forEach(function (step) {
      if (step.actor >= actors.length) { step.actor = 0; }
      if (step.spawns !== null && !(step.spawns > 0 && step.spawns < actors.length)) { step.spawns = null; }
    });
    return {
      normalized: true,
      schemaVersion: toNumber(raw.schemaVersion, 1),
      revision: toNumber(raw.revision, 0),
      rootName: String(raw.rootName || ''),
      plateHeight: Number(raw.plateHeight) > 0 ? Number(raw.plateHeight) : (Number(raw.layout?.plateHeight) > 0 ? Number(raw.layout.plateHeight) : undefined),
      session: session,
      actors: actors,
      files: files,
      districts: (Array.isArray(raw.districts) ? raw.districts : []).map(function (district) {
        return {
          path: String(district?.path || ''), depth: Math.max(1, toNumber(district?.depth, 1)),
          x: toNumber(district?.x, 0), z: toNumber(district?.z, 0),
          w: Math.max(0, toNumber(district?.w, 0)), d: Math.max(0, toNumber(district?.d, 0)),
          y: district?.y === null || district?.y === undefined ? undefined : toNumber(district.y, undefined)
        };
      }),
      turns: Array.isArray(raw.turns) ? raw.turns.slice() : [],
      steps: steps,
      transitions: (Array.isArray(raw.transitions) ? raw.transitions : []).filter(function (move) {
        return validFile(Number(move?.from)) && validFile(Number(move?.to));
      }),
      metrics: Object.assign({}, raw.metrics || {}),
      blastRadius: (Array.isArray(raw.blastRadius) ? raw.blastRadius : []).filter(function (entry) {
        return validFile(Number(entry?.file));
      }).map(function (entry) {
        return { file: Number(entry.file), dependents: (entry.dependents || []).map(Number).filter(validFile) };
      }),
      mcpServers: normalizeMcpServers(raw.mcpServers, steps),
      // Code Forecast joined by the server (#633): checked by forecastWeather.js's normalizeForecast.
      forecast: raw.forecast && typeof raw.forecast === 'object' ? raw.forecast : null,
      warnings: Array.isArray(raw.warnings) ? raw.warnings.slice() : []
    };
  }

  /**
   * The MCP servers (planets), in dataset order; a step pointing at a server
   * that is not listed loses its link (it stays an MCP step, without a planet).
   */
  function normalizeMcpServers(raw, steps) {
    var servers = (Array.isArray(raw) ? raw : []).filter(function (server) { return server && typeof server === 'object'; })
      .map(function (server, order) {
        var name = String(server.name || 'server ' + (order + 1));
        return {
          index: order,
          name: name,
          label: String(server.label || name),
          since: Math.max(0, Math.floor(toNumber(server.since, 0))),
          calls: Math.max(0, Math.floor(toNumber(server.calls, 0))),
          tools: (Array.isArray(server.tools) ? server.tools : []).map(String)
        };
      });
    steps.forEach(function (step) {
      if (step.mcp !== null && !(step.mcp >= 0 && step.mcp < servers.length)) { step.mcp = null; }
    });
    return servers;
  }

  function isFailedStep(step) {
    if (step.status === 'failed') { return true; }
    return step.kind === 'execute' && step.exitCode !== undefined && step.exitCode !== null && Number(step.exitCode) !== 0;
  }

  function stepTarget(step) {
    if (step.kind === 'execute') { return { type: 'console', files: step.files.slice() }; }
    if (!step.files.length) { return { type: 'none', files: [] }; }
    if (step.kind === 'search') { return { type: 'files', files: step.files.slice() }; }
    return { type: 'file', files: step.files.slice(), primary: step.files[0] };
  }

  function emptyCounts() {
    return { read: 0, search: 0, write: 0, execute: 0, other: 0, failed: 0 };
  }

  function countKind(counts, step) {
    var key = Object.prototype.hasOwnProperty.call(counts, step.kind) && step.kind !== 'failed' ? step.kind : 'other';
    counts[key] += 1;
    if (step.failed) { counts.failed += 1; }
  }

  /**
   * Per file, the share of its net line change reached after each of its
   * writes: exact from the steps' added/removed when every write knows them,
   * otherwise spread evenly across the writes.
   */
  function buildWritePlan(steps, files) {
    var writes = {};
    var plan = {};
    var planning = {};
    steps.forEach(function (step) {
      if (step.kind !== 'write' || step.noEffect) { return; }
      step.files.forEach(function (fileIndex) {
        (writes[fileIndex] = writes[fileIndex] || []).push(step);
      });
    });
    /** Lines a file had just before `stepIndex`: what a move at that step carries to its new place. */
    var linesBefore = function (index, stepIndex) {
      var list = writes[index];
      if (!list || planning[index]) { return toNumber(files[index]?.loc, 0); }
      planFile(index);
      var last = list.filter(function (step) { return step.index < stepIndex; }).pop();
      return last ? writePlanLoc(plan[index], last.index) : plan[index].baseLoc;
    };
    var planFile = function (index) {
      if (plan[index]) { return; }
      planning[index] = true;
      var list = writes[index];
      // The lines that arrived with a move, by step: the file starts there with what its old place had.
      var arrived = list.map(function (step) {
        var move = (Array.isArray(step.moves) ? step.moves : []).find(function (pair) { return pair?.[1] === index; });
        return move && files[move[0]] ? linesBefore(move[0], step.index) || null : null;
      });
      planning[index] = false;
      var file = files[index];
      // One deleted and written again counts as created too, but it was there: it has a size to start from.
      var isNew = file.created && !file.existed;
      var deletes = function (step) { return Array.isArray(step.deletes) && step.deletes.indexOf(index) >= 0; };
      // A file gone at the end carries its last measured size (the base
      // analysis): its delta took it to zero, so that size is where it started.
      // Read as the end state, it doubled the building and its LOC before the delete.
      var goneAtEnd = !!file.deleted && deletes(list[list.length - 1]);
      var sizeDelta = file.delta ? file.delta.codeLines : null;
      var baseLoc = isNew ? 0 : Math.max(0, goneAtEnd ? toNumber(file.loc, 0) : file.loc - (sizeDelta === null ? 0 : sizeDelta));
      // A delete takes whatever is left down to zero; a write knows its own diff.
      var running = 0;
      var nets = list.map(function (step, order) {
        var net = deletes(step) ? -(baseLoc + running)
          : arrived[order] !== null ? arrived[order] - (baseLoc + running)
          : (step.added === undefined && step.removed === undefined ? null : toNumber(step.added, 0) - toNumber(step.removed, 0));
        running += net || 0;
        return net;
      });
      var exact = nets.every(function (net) { return net !== null; });
      var sumNet = exact ? nets.reduce(function (a, b) { return a + b; }, 0) : 0;
      // Gone at the end means zero lines at the end, whatever the delta says.
      var totalDelta = goneAtEnd && !isNew ? -baseLoc : (sizeDelta === null ? sumNet : sizeDelta);
      if (sizeDelta === null && !isNew && !goneAtEnd) { baseLoc = Math.max(0, file.loc - totalDelta); }
      running = 0;
      var shares = {};
      // Exact diffs give the size after every write; the measured delta, when
      // it differs, scales them. A file that ends where it began (created then
      // removed) has no net to share out, but its sizes are still known.
      var locs = exact ? {} : null;
      var scale = exact && sumNet !== 0 && !goneAtEnd ? totalDelta / sumNet : 1;
      list.forEach(function (step, order) {
        running += exact ? nets[order] : 0;
        shares[step.index] = exact && sumNet !== 0 ? running / sumNet : (order + 1) / list.length;
        if (locs) { locs[step.index] = Math.max(0, baseLoc + running * scale); }
      });
      if (!exact) { locs = locsAfterMove(arrived, goneAtEnd, sizeDelta === null ? toNumber(file.loc, 0) : baseLoc + totalDelta, list); }
      plan[index] = { shares: shares, locs: locs, totalDelta: totalDelta, baseLoc: baseLoc };
    };
    Object.keys(writes).forEach(function (key) { planFile(Number(key)); });
    return plan;
  }

  /** A moved file with later edits of unknown size: from the lines it arrived with, evenly to its last size. */
  function locsAfterMove(arrived, goneAtEnd, finalLoc, list) {
    var from = arrived.reduce(function (last, lines, order) { return lines === null ? last : order; }, -1);
    if (from < 0) { return null; }
    var locs = {};
    var later = list.length - 1 - from;
    for (var order = from; order < list.length; order += 1) {
      var share = later ? (order - from) / later : 0;
      locs[list[order].index] = goneAtEnd ? (order === list.length - 1 ? 0 : arrived[from]) : arrived[from] + (finalLoc - arrived[from]) * share;
    }
    return locs;
  }

  /** A file's lines of code right after its write at `stepIndex` (see buildWritePlan). */
  function writePlanLoc(entry, stepIndex) {
    if (entry.locs && entry.locs[stepIndex] !== undefined) { return entry.locs[stepIndex]; }
    return Math.max(0, entry.baseLoc + entry.totalDelta * toNumber(entry.shares[stepIndex], 1));
  }

  /** Ordered steps with turn boundaries and per-step targets. */
  function buildTimeline(dataset) {
    var data = dataset?.normalized ? dataset : normalizeDataset(dataset);
    if (!data) { return { steps: [], turns: [], turnStarts: [], count: 0, writePlan: {} }; }
    var steps = data.steps.map(function (step, index) {
      var entry = Object.assign({}, step, { index: index });
      entry.failed = isFailedStep(entry);
      entry.target = stepTarget(entry);
      return entry;
    });
    var actors = buildActorLanes(data, steps);
    var turnMap = {};
    (data.turns || []).forEach(function (turn, order) {
      var index = toNumber(turn?.index, order);
      turnMap[index] = { index: index, prompt: String(turn?.prompt || ''), endedAt: turn?.endedAt ?? null, start: -1, end: -1, counts: emptyCounts() };
    });
    steps.forEach(function (step) {
      var turn = turnMap[step.turn] || (turnMap[step.turn] = { index: step.turn, prompt: '', start: -1, end: -1, counts: emptyCounts() });
      if (turn.start < 0) { turn.start = step.index; }
      turn.end = step.index;
      countKind(turn.counts, step);
    });
    var turns = Object.keys(turnMap).map(function (key) { return turnMap[key]; })
      .sort(function (a, b) { return a.index - b.index; });
    turns.forEach(function (turn, order) {
      turn.order = order;
      turn.label = 'T' + (turn.index + 1);
      // Ended (turn-end seen) or followed by another turn: the turn summary may open (#1127).
      turn.closed = (turn.endedAt !== null && turn.endedAt !== undefined) || order < turns.length - 1;
    });
    return {
      steps: steps,
      turns: turns,
      turnStarts: turns.filter(function (turn) { return turn.start >= 0; }).map(function (turn) { return turn.start; }),
      count: steps.length,
      writePlan: buildWritePlan(steps, data.files),
      actors: actors,
      hangar: hangarPlan(actors)
    };
  }

  /**
   * Per actor: its steps in order, where it spawned and when it is done. Also
   * links every step to the previous/next step OF THE SAME ACTOR (actions of
   * different actors overlap; an action lasts until that actor moves on) and
   * marks blind writes (a write to a file no actor had read before).
   */
  function buildActorLanes(data, steps) {
    var actors = (data.actors || [{ index: 0, id: 'main', label: 'Agent', kind: 'main', parent: null, spawnStep: null }]).map(function (actor) {
      return {
        index: actor.index, id: actor.id, label: actor.label, kind: actor.kind, parent: actor.parent,
        color: actorColor(actor.index), steps: [], spawnIndex: -1, firstIndex: -1, lastIndex: -1
      };
    });
    var lastOf = {};
    var readFiles = {};
    steps.forEach(function (step) {
      var lane = actors[step.actor] || actors[0];
      step.actorPrev = lastOf[lane.index] === undefined ? null : lastOf[lane.index];
      step.actorNext = null;
      if (step.actorPrev !== null) { steps[step.actorPrev].actorNext = step.index; }
      lastOf[lane.index] = step.index;
      lane.steps.push(step.index);
      if (lane.firstIndex < 0) { lane.firstIndex = step.index; }
      lane.lastIndex = step.index;
      if (step.kind === 'delegate' && step.spawns !== null && actors[step.spawns] && actors[step.spawns].spawnIndex < 0) {
        actors[step.spawns].spawnIndex = step.index;
      }
      step.blind = [];
      if (step.kind === 'write' && !step.noEffect) {
        step.files.forEach(function (fileIndex) {
          var file = data.files[fileIndex];
          var creates = step.creates.indexOf(fileIndex) >= 0 || (file && !file.existed && file.firstStep === step.seq);
          if (!readFiles[fileIndex] && !creates && step.deletes.indexOf(fileIndex) < 0) { step.blind.push(fileIndex); }
        });
      }
      if (!step.noEffect && (step.kind === 'read' || step.kind === 'write')) {
        step.files.forEach(function (fileIndex) { readFiles[fileIndex] = true; });
      }
    });
    // A dataset's spawnStep (a seq) wins when no delegate step names the actor.
    actors.forEach(function (lane, order) {
      var spawnSeq = data.actors?.[order]?.spawnStep;
      if (lane.spawnIndex < 0 && spawnSeq !== null && spawnSeq !== undefined) {
        lane.spawnIndex = steps.findIndex(function (step) { return step.seq === spawnSeq; });
      }
      // Who it reports to: the actor of the step that spawned it (the main agent when unknown).
      lane.parentActor = lane.kind === 'main' ? null : (lane.spawnIndex >= 0 ? steps[lane.spawnIndex].actor : 0);
    });
    return actors;
  }

  /**
   * Hangar bays: each sub-agent gets the lowest bay free from its spawn (or
   * first step) to its last step, so two sub-agents out at the same time
   * never share one. Bays = most sub-agents out at once, 1 to HANGAR.maxBays;
   * past that they queue behind one another (row 1, 2...) in the same bays.
   * { bays, slots: { actor: { bay, row } } }; no sub-agents, no bays.
   */
  function hangarPlan(actors) {
    var lanes = (actors || []).filter(function (lane) { return lane.kind !== 'main' && lane.firstIndex >= 0; })
      .map(function (lane) {
        var from = lane.spawnIndex >= 0 ? Math.min(lane.spawnIndex, lane.firstIndex) : lane.firstIndex;
        return { actor: lane.index, from: from, to: lane.lastIndex };
      })
      .sort(function (a, b) { return a.from - b.from || a.actor - b.actor; });
    var busyUntil = [];
    var slots = {};
    lanes.forEach(function (lane) {
      var bay = 0;
      while (bay < busyUntil.length && busyUntil[bay] >= lane.from) { bay += 1; }
      busyUntil[bay] = lane.to;
      slots[lane.actor] = { bay: bay % HANGAR.maxBays, row: Math.floor(bay / HANGAR.maxBays) };
    });
    return { bays: lanes.length ? Math.max(1, Math.min(HANGAR.maxBays, busyUntil.length)) : 0, slots: slots };
  }

  /**
   * Where every worker is at the playhead. A worker is present (out flying)
   * from its first step (main: always) until its last step is over. Between
   * the delegate that spawns a sub-agent and its first step it is `docked`:
   * waiting in its hangar bay, never stacked on the main UFO (Adrián, demo
   * video). Its current action is its latest step at or before the playhead,
   * and that action is ongoing until the same worker's next step starts (or,
   * for its final step, while the playhead is on it or the step is still
   * running). A worker whose current step is a delegate and that has a
   * sub-agent docked or out is `controlling` them (the main agent does it
   * from the control tower). A worker that works on (reads, edits, runs)
   * while sub-agents it sent are still docked or out is `monitoring` them:
   * it flies to its own work and keeps watching them (Adrian, 6-dic).
   */
  function workersAt(timeline, index) {
    var at = Math.floor(toNumber(index, -1));
    var lanes = timeline?.actors || [];
    var infos = lanes.map(function (lane) {
      var current = -1;
      for (var i = lane.steps.length - 1; i >= 0; i -= 1) {
        if (lane.steps[i] <= at) { current = lane.steps[i]; break; }
      }
      var step = current >= 0 ? timeline.steps[current] : null;
      var start = lane.kind === 'main' ? -Infinity : lane.firstIndex;
      var ended = lane.kind !== 'main' && lane.lastIndex >= 0 && at > lane.lastIndex
        && timeline.steps[lane.lastIndex].status !== 'running';
      var present = timeline.count > 0 && (lane.kind === 'main' || (start >= 0 && at >= start && !ended));
      var docked = lane.kind !== 'main' && lane.spawnIndex >= 0 && lane.firstIndex >= 0 && at >= lane.spawnIndex && at < lane.firstIndex;
      var ongoing = !!step && (step.actorNext !== null ? at < step.actorNext : (at === current || step.status === 'running'));
      return {
        actor: lane.index,
        parent: lane.parentActor === undefined ? null : lane.parentActor,
        present: present,
        docked: docked,
        stepIndex: current,
        step: step,
        active: present && ongoing,
        finished: ended,
        controlling: false,
        monitoring: false
      };
    });
    infos.forEach(function (info) {
      if (!info.present || info.step?.kind !== 'delegate') { return; }
      info.controlling = infos.some(function (other) { return other.parent === info.actor && (other.present || other.docked); });
    });
    infos.forEach(function (info) {
      if (!info.present || info.controlling || info.stepIndex < 0) { return; }
      info.monitoring = infos.some(function (other) { return other.parent === info.actor && (other.present || other.docked); });
    });
    return infos;
  }

  /**
   * The airfield at the playhead (from workersAt): the hangar doors are open
   * while any sub-agent is docked or out; each bay is 'idle', 'ready' (a
   * sub-agent docked in it), 'out' (its sub-agent is away) or 'failed' (its
   * last sub-agent came back from a failed final step, until the bay is used
   * again); `controller` is the actor coordinating from the tower (the main
   * agent), or -1.
   */
  function airfieldAt(timeline, workers) {
    var plan = timeline?.hangar || { bays: 0, slots: {} };
    var bays = [];
    for (var b = 0; b < plan.bays; b += 1) { bays.push({ state: 'idle', actor: -1 }); }
    var open = false;
    var lanes = timeline?.actors || [];
    workers.forEach(function (info) {
      var slot = plan.slots[info.actor];
      if (!slot || !bays[slot.bay]) { return; }
      var bay = bays[slot.bay];
      var lane = lanes[info.actor];
      if (info.docked || info.present) {
        open = true;
        bay.state = info.docked ? 'ready' : 'out';
        bay.actor = info.actor;
      } else if (info.finished && bay.state !== 'ready' && bay.state !== 'out') {
        var last = lane ? timeline.steps[lane.lastIndex] : null;
        // The latest sub-agent to come back to the bay decides its light.
        if (bay.actor < 0 || (lanes[bay.actor]?.lastIndex ?? -1) <= lane.lastIndex) {
          bay.state = last?.failed ? 'failed' : 'idle';
          bay.actor = info.actor;
        }
      }
    });
    var controller = -1;
    workers.forEach(function (info) {
      if (controller < 0 && info.controlling && lanes[info.actor]?.kind === 'main') { controller = info.actor; }
    });
    return { doorsOpen: open, bays: bays, controller: controller };
  }

  /** Building height for a line count, on the builder's sqrt(loc) scale anchored at the file's final height. */
  function heightForLoc(file, loc) {
    var min = CITY.minHeight;
    if (!(loc > 0) || !(file.loc > 0)) { return min; }
    var height = min + (file.h - min) * Math.sqrt(loc / file.loc);
    return Math.max(min, Math.min(CITY.maxHeight * 1.25, height));
  }

  function initialFileState(file, plan) {
    var entry = plan[file.index];
    return {
      fileIndex: file.index,
      floors: initialFloorStates(file),
      touches: { reads: 0, writes: 0, searches: 0, executes: 0 },
      turns: [],
      // Lifecycle at the playhead: brought into being by a step of the session, removed by one.
      created: false,
      deleted: false,
      visible: file.existed,
      height: !file.existed ? 0 : (entry || file.heightBy ? heightAt(file, entry?.baseLoc, -Infinity) : file.h),
      // Lines of code at the playhead (the legend shows the history, not the end state).
      loc: !file.existed ? 0 : (entry ? entry.baseLoc : toNumber(file.loc, 0)),
      baseLoc: !file.existed ? 0 : (entry ? entry.baseLoc : toNumber(file.loc, 0)),
      lastIndex: -1,
      lastKind: null,
      blind: false
    };
  }

  var TOUCH_KEY = { read: 'reads', write: 'writes', search: 'searches', execute: 'executes' };

  function applyStepToFile(fileState, file, step, plan) {
    var key = TOUCH_KEY[step.kind];
    if (key) { fileState.touches[key] += 1; }
    if (fileState.turns.indexOf(step.turn) < 0) { fileState.turns.push(step.turn); }
    fileState.lastIndex = step.index;
    fileState.lastKind = step.kind;
    if (step.kind === 'write') {
      var entry = plan[file.index];
      var written = entry ? writePlanLoc(entry, step.index) : null;
      fileState.height = entry || file.heightBy ? heightAt(file, written, step.seq) : file.h;
      fileState.loc = entry ? Math.round(written) : toNumber(file.loc, 0);
      // Something written to exists: a write after a delete brings the file back.
      fileState.visible = true;
      fileState.deleted = false;
    }
    if (step.blind && step.blind.indexOf(file.index) >= 0) { fileState.blind = true; }
    applyStepToFloors(fileState, step);
  }

  /**
   * Creations and removals, after the step's touches: `mv a b` writes both,
   * then `a` is gone and `b` is new. Every change to which files exist goes
   * through here, so any position of the timeline shows the tree as it was.
   */
  function applyLifecycle(files, step) {
    step.creates.forEach(function (index) {
      var fileState = files[index];
      fileState.created = true;
      fileState.visible = true;
      fileState.deleted = false;
    });
    step.deletes.forEach(function (index) { files[index].deleted = true; });
  }

  /**
   * The city after the step at `stepIndex` (-1: before the session). Pure and
   * idempotent: per-file touches, turns, visible height and heat category.
   */
  function stateAt(dataset, stepIndex, timeline) {
    var data = dataset?.normalized ? dataset : normalizeDataset(dataset);
    var line = timeline || buildTimeline(data);
    var last = Math.max(-1, Math.min(line.count - 1, Math.floor(toNumber(stepIndex, -1))));
    var files = (data?.files || []).map(function (file) { return initialFileState(file, line.writePlan); });
    var counts = { reads: 0, writes: 0, searches: 0, executes: 0, failures: 0 };
    for (var index = 0; index <= last; index += 1) {
      var step = line.steps[index];
      var key = TOUCH_KEY[step.kind];
      if (key) { counts[key] += 1; }
      if (step.failed) { counts.failures += 1; }
      // A call that failed without doing anything (a rejected edit) leaves the city as it was.
      // So does one that touches nothing (a permission wait names the file it asks about).
      for (var f = 0; key && f < step.files.length && !step.noEffect; f += 1) {
        applyStepToFile(files[step.files[f]], data.files[step.files[f]], step, line.writePlan);
      }
      applyLifecycle(files, step);
    }
    files.forEach(function (fileState) { fileState.heat = heatCategory(fileState); });
    return {
      stepIndex: last,
      current: last >= 0 ? line.steps[last] : null,
      files: files,
      counts: counts,
      footprint: files.filter(function (fileState) { return fileState.lastIndex >= 0; }).length
    };
  }

  /**
   * A file the base analysis does not cover. Older datasets do not say it:
   * there, its centre is in no district of its own folder chain (which takes
   * the files of the root folder for outside ones too).
   */
  function isOutsideFile(file, districts) {
    if (typeof file?.outside === 'boolean') { return file.outside; }
    var dir = String(file?.dir || '');
    var chain = (districts || []).filter(function (district) {
      return district.path && (dir === district.path || dir.indexOf(district.path + '/') === 0);
    });
    return !chain.some(function (district) {
      return Math.abs(file.x - district.x) <= district.w / 2 + 1e-4 && Math.abs(file.z - district.z) <= district.d / 2 + 1e-4;
    });
  }

  /** Changes when the city must be rebuilt: file count, paths or footprints. */
  function layoutSignature(dataset) {
    var files = dataset?.files || [];
    var hash = 5381;
    var source = files.map(function (file) {
      return file.path + '|' + Math.round(file.x * 1000) + '|' + Math.round(file.z * 1000)
        + '|' + Math.round(file.w * 1000) + '|' + Math.round(file.d * 1000);
    }).join(';');
    for (var i = 0; i < source.length; i += 1) {
      hash = ((hash << 5) + hash + source.charCodeAt(i)) | 0;
    }
    return files.length + ':' + (hash >>> 0).toString(36);
  }

  /**
   * How a newer dataset revision lands. `index` is the current playhead.
   * Follow live at the end of a growing live session: keep the playhead on the
   * old last step and animate the new ones in order (animateFrom).
   */
  function planLiveUpdate(previous, next, index, options) {
    var nextCount = next?.steps?.length || 0;
    var previousCount = previous?.steps?.length || 0;
    var rebuild = !previous || layoutSignature(previous) !== layoutSignature(next);
    if (!previous) {
      return { rebuild: true, index: nextCount - 1, animateFrom: null };
    }
    var atEnd = index >= previousCount - 1;
    var place = sameStepIn(previous, next, Math.min(index, previousCount - 1));
    // The last steps can come together with the news that the session ended: they are played too.
    var followed = options?.followLive && (next?.session?.live || previous?.session?.live) && atEnd;
    if (followed && place < nextCount - 1) {
      return { rebuild: rebuild, index: place, animateFrom: place + 1 };
    }
    return { rebuild: rebuild, index: followed ? nextCount - 1 : place, animateFrom: null };
  }

  /**
   * Where step `index` of `previous` is in `next`. Steps are not only added at
   * the end: those of a sub-agent are read late and go where their time says.
   */
  function sameStepIn(previous, next, index) {
    var last = (next?.steps?.length || 0) - 1;
    var at = previous.steps[index]?.at;
    if (index < 0 || at === undefined || next.steps[index]?.at === at) { return Math.min(index, last); }
    var rank = 0;
    while (previous.steps[index - rank - 1]?.at === at) { rank += 1; }
    var first = next.steps.findIndex(function (step) { return step.at === at; });
    return first < 0 ? Math.min(index, last) : Math.min(first + rank, last);
  }

  function formatSigned(value) {
    var number = Math.round(Number(value) || 0);
    return number > 0 ? '+' + number : String(number);
  }

  /** The controller's metric rows (research.md section 4.5). ASCII only. */
  function metricsModel(dataset) {
    var m = dataset?.metrics || {};
    var count = function (value) { return String(Math.max(0, Math.round(Number(value) || 0))); };
    return [
      { label: 'Footprint', value: count(m.footprint) + ' files' },
      { label: 'Read / write / search / run', value: [m.reads, m.writes, m.searches, m.executes].map(count).join(' / ') },
      { label: 'Read/write ratio', value: m.readWriteRatio === null || m.readWriteRatio === undefined ? 'no writes' : Number(m.readWriteRatio).toFixed(2) },
      { label: 'Revisit rate', value: Math.round((Number(m.revisitRate) || 0) * 100) + '%' },
      { label: 'Blind writes', value: count(m.blindWrites) },
      { label: 'Unverified edits', value: count(m.unverifiedEdits) },
      { label: 'Unread dependents', value: Number(m.unreadDependents) < 0 ? 'unknown' : count(m.unreadDependents) },
      { label: 'Failures', value: count(m.failures) },
      { label: 'Delta code lines', value: m.delta ? formatSigned(m.delta.codeLines) : 'n/a' },
      { label: 'Delta complexity', value: m.delta ? formatSigned(m.delta.complexity) : 'n/a' }
    ];
  }

  /** One row of the timeline lectern: a second one would cover its header. */
  var STEP_LINE_MAX = 68;

  /** "Turn 2: Edit tooltipsAndSelection.js" */
  function stepLine(timeline, index) {
    var step = timeline?.steps?.[index];
    if (!step) {
      return timeline?.count ? 'Before the first step' : 'No steps yet';
    }
    var turn = 'Turn ' + (step.turn + 1) + ': ';
    var result = step.failed ? ' (failed)' : '';
    return turn + compact(step.title, Math.min(64, STEP_LINE_MAX - turn.length - result.length)) + result;
  }

  /** Short verb for the floating label over the current building. */
  function stepVerb(step, file) {
    if (!step) { return ''; }
    if (step.kind === 'write') {
      // rm, git rm and git mv are writes too (the builder classes them so): say what they did.
      if (step.deletes?.length) { return step.creates?.length ? 'Move' : 'Delete'; }
      var lines = step.added !== undefined || step.removed !== undefined
        ? ' +' + toNumber(step.added, 0) + ' -' + toNumber(step.removed, 0) : '';
      var created = file?.created && file.firstStep === step.seq;
      return (created ? 'Create' : (step.tool || 'Edit')) + lines;
    }
    if (step.kind === 'search') { return (step.tool || 'Search') + ': ' + step.files.length + ' match' + (step.files.length === 1 ? '' : 'es'); }
    if (step.kind === 'delegate') { return 'Delegate'; }
    if (step.kind === 'mcp') { return 'MCP call' + (step.mcpTool ? ': ' + step.mcpTool : ''); }
    if (step.kind === 'wait') {
      return step.status === 'failed' ? 'Permission rejected' : (step.status === 'running' ? 'Waiting for permission' : 'Permission granted');
    }
    if (step.deletes?.length) { return 'Delete'; }
    if (step.kind === 'execute') {
      return 'Run' + (step.exitCode !== undefined && step.exitCode !== null ? ' (exit ' + step.exitCode + ')' : '');
    }
    return step.tool || step.kind;
  }

  function relativeTime(timestamp, nowMs) {
    var seconds = Math.max(0, Math.round(((Number(nowMs) || Date.now()) - Number(timestamp || 0)) / 1000));
    if (!Number(timestamp)) { return ''; }
    if (seconds < 45) { return 'just now'; }
    if (seconds < 3600) { return Math.max(1, Math.round(seconds / 60)) + ' min ago'; }
    if (seconds < 86400) { return Math.round(seconds / 3600) + ' h ago'; }
    if (seconds < 86400 * 30) { return Math.round(seconds / 86400) + ' d ago'; }
    return new Date(Number(timestamp)).toISOString().slice(0, 10);
  }

  /** One page of the source picker: live sessions first, then newest first. */
  function sourcesPage(sources, page, size) {
    var list = (Array.isArray(sources) ? sources : []).slice().sort(function (a, b) {
      if (!!b.live !== !!a.live) { return b.live ? 1 : -1; }
      return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
    });
    var perPage = Math.max(1, Number(size) || SOURCE_PAGE_SIZE);
    var pages = Math.max(1, Math.ceil(list.length / perPage));
    var current = Math.max(0, Math.min(pages - 1, Math.floor(Number(page) || 0)));
    return { items: list.slice(current * perPage, (current + 1) * perPage), page: current, pages: pages, total: list.length };
  }
