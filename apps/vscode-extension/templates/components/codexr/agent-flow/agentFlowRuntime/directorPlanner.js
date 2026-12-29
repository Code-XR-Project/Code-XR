// == agentFlowRuntime.js | directorPlanner (assembled per manifest.json; see COMPONENTS.md) ==
  // The Director camera's brain (#620, docs/agent-flow/director.md), pure: no
  // scene, no clock of its own. directorShotForStep turns the step at the
  // playhead into a shot (what to look at, how, and its name);
  // createDirectorPlanner decides WHEN to cut to it: a minimum hold per shot,
  // a short confirmation so a one-step blip never cuts, an interrupt for the
  // important moments (a failed run, an MCP call, a demolition), a return to
  // the shot it is on (A, B, A stays on A) and a wide shot when nothing
  // happens. directorPose places the camera for a shot in table-local metres.
  // The camera mover (directorCamera.js) only eases between those poses.

  var DIRECTOR = {
    // A shot is held at least this long before an ordinary cut.
    holdMs: 2600,
    // The opening wide shot is held a little longer.
    establishMs: 3200,
    // An urgent shot (priority >= urgent) may cut in after this much.
    interruptMs: 1100,
    urgent: 3,
    // A new candidate must stay wanted this long (hysteresis), unless the
    // current shot has been held twice its minimum.
    confirmMs: 350,
    // A lower-priority candidate may replace a waiting one only once the
    // waiting one is this old.
    staleMs: 1600,
    // No new step for this long: back to the wide shot.
    idleMs: 7000
  };

  // Where each kind of shot puts the camera, relative to its subject: `back`
  // metres towards the viewer's side of the table (+z, splayed outwards by
  // `splay` of the subject's x), `up` metres above it, aimed `aim` metres
  // above the subject.
  var DIRECTOR_FRAMING = {
    establishing: { back: 3.4, up: 2.2, aim: 0.05, splay: 0 },
    follow: { back: 1.5, up: 0.65, aim: -0.1, splay: 0.35 },
    closeup: { back: 0.95, up: 0.5, aim: -0.04, splay: 0.45 },
    demolition: { back: 1.25, up: 0.75, aim: 0, splay: 0.45 },
    hangar: { back: 1.6, up: 0.85, aim: 0.05, splay: 0.25 },
    tower: { back: 1.5, up: 0.65, aim: 0.02, splay: 0.25 },
    planet: { back: 0, up: 0, aim: 0, splay: 0 },
    // Another view of the table (sceneViews.js), seen whole from the front.
    view: { back: 3.7, up: 0.4, aim: 0.08, splay: 0 }
  };

  function directorFileName(files, index) {
    var path = String(files?.[index]?.path || '');
    var parts = path.split(/[\\/]/);
    return parts[parts.length - 1] || 'a file';
  }

  function directorWho(timeline, actor) {
    var lane = timeline?.actors?.[actor];
    if (!lane || lane.kind === 'main') { return 'main agent'; }
    return lane.label || 'sub-agent';
  }

  function establishingShot(reason) {
    return {
      key: 'city', kind: 'establishing', subject: { type: 'city', index: -1 }, priority: 0, reason: reason || 'start',
      label: reason === 'idle' ? 'Wide shot → the whole city' : 'Establishing shot → the whole city'
    };
  }

  function shot(key, kind, type, index, priority, label, extra) {
    return Object.assign({ key: key, kind: kind, subject: { type: type, index: index }, priority: priority, reason: 'step', label: label }, extra || {});
  }

  /** Where a file went: its new name, or its new folder when the name is the same. */
  function movedTo(files, move) {
    var name = directorFileName(files, move[1]);
    var folder = String(files?.[move[1]]?.path || '').split('/').slice(0, -1).pop();
    return name === directorFileName(files, move[0]) && folder ? folder + '/' : name;
  }

  /**
   * The shot for the step at `index`: { key, kind, subject: { type, index },
   * priority (0-3), label }. Shots with the same `key` look at the same thing,
   * so moving between them is a relabel, not a cut. `storms` (file index ->
   * forecast entry, forecastWeather.js) makes a write on a storm building a
   * risky edit: an urgent close-up (#633).
   */
  function directorShotForStep(timeline, index, files, mcpServers, storms) {
    var step = timeline?.steps?.[index];
    if (!step) { return establishingShot('start'); }
    var who = directorWho(timeline, step.actor);
    var follow = function (verb, priority) {
      return shot('worker:' + step.actor, 'follow', 'worker', step.actor, priority, 'Following ' + who + ' → ' + verb, { actor: step.actor });
    };
    var move = (step.moves || []).find(function (pair) { return pair?.[0] === step.deletes?.[0]; });
    if (move) {
      return shot('building:' + move[0], 'demolition', 'building', move[0], 3,
        'Move → ' + who + ' moves ' + directorFileName(files, move[0]) + ' to ' + movedTo(files, move), { actor: step.actor });
    }
    if (step.deletes?.length) {
      return shot('building:' + step.deletes[0], 'demolition', 'building', step.deletes[0], 3,
        'Demolition → ' + who + ' deletes ' + directorFileName(files, step.deletes[0]), { actor: step.actor });
    }
    if (step.kind === 'mcp') {
      var server = step.mcp !== null && step.mcp !== undefined ? mcpServers?.[step.mcp] : null;
      if (!server) { return follow('calling an MCP tool' + (step.mcpTool ? ' ' + step.mcpTool : ''), 1); }
      return shot('planet:' + step.mcp, 'planet', 'planet', step.mcp, 3,
        'MCP → ' + who + ' calls ' + (server.label || server.name) + (step.mcpTool ? ' · ' + step.mcpTool : ''), { actor: step.actor });
    }
    var lane = timeline.actors?.[step.actor];
    if (step.spawns !== null && step.spawns !== undefined) {
      return shot('hangar', 'hangar', 'pad', step.spawns, 2, 'Hangar → ' + who + ' sends ' + directorWho(timeline, step.spawns), { actor: step.actor });
    }
    if (lane && lane.kind !== 'main' && lane.firstIndex === step.index) {
      return shot('hangar', 'hangar', 'pad', step.actor, 2, 'Hangar → ' + who + ' takes off', { actor: step.actor });
    }
    if (step.kind === 'delegate') {
      return shot('hangar', 'hangar', 'hangar', -1, 2, 'Hangar → ' + who + ' delegates', { actor: step.actor });
    }
    if (step.kind === 'execute') {
      var command = step.command || step.title || 'a command';
      return shot('tower', 'tower', 'tower', -1, step.failed ? 3 : 1,
        'Test tower → ' + compact(command, 40) + (step.failed ? ' (failed)' : ''), { actor: step.actor });
    }
    var risky = step.kind === 'write' && storms ? step.files.find(function (index) { return !!storms[index]; }) : undefined;
    if (risky !== undefined) {
      return shot('building:' + risky, 'closeup', 'building', risky, 3,
        'Risky edit → ' + who + ' writing ' + directorFileName(files, risky) + ' (' + Math.round((Number(storms[risky].pFix) || 0) * 100) + '% bug-fix risk)', { actor: step.actor, risky: true });
    }
    if (step.kind === 'write' && step.files.length) {
      var file = step.files[0];
      var created = !!files?.[file]?.created && files[file].firstStep === step.seq;
      var lines = (Number(step.added) || 0) + (Number(step.removed) || 0);
      return shot('building:' + file, 'closeup', 'building', file, created || lines >= 40 ? 2 : 1,
        'Close-up → ' + who + (created ? ' creating ' : ' writing ') + directorFileName(files, file), { actor: step.actor });
    }
    if (step.kind === 'read' && step.files.length) { return follow('reading ' + directorFileName(files, step.files[0]), 1); }
    if (step.kind === 'search') { return follow('searching ' + step.files.length + ' file' + (step.files.length === 1 ? '' : 's'), 1); }
    if (step.kind === 'wait') { return follow('waiting for permission', 1); }
    return follow(compact(step.title || step.kind, 40), 0);
  }

  /**
   * The cut scheduler. observe(now, shot) is told every new playhead's shot;
   * update(now) answers { shot, changed } once per frame. Times are ms on any
   * monotonic clock.
   */
  function createDirectorPlanner(options) {
    var o = Object.assign({}, DIRECTOR, options || {});
    var p = { shot: null, since: 0, pending: null, pendingSince: 0, lastEvent: 0, cuts: 0 };

    function cut(nowMs, next) {
      p.shot = next;
      p.since = nowMs;
      p.pending = null;
      p.cuts += 1;
    }

    function reset(nowMs) {
      p.pending = null;
      p.lastEvent = nowMs;
      cut(nowMs, establishingShot('start'));
      return p.shot;
    }

    function observe(nowMs, candidate) {
      p.lastEvent = nowMs;
      if (!candidate) { return; }
      if (!p.shot) { reset(nowMs); }
      if (candidate.key === p.shot.key) {
        // Back on (or still on) the subject in frame: a new caption, no cut,
        // and whatever was waiting is dropped (A, B, A stays on A).
        p.shot = candidate;
        p.pending = null;
        return;
      }
      if (p.pending && candidate.key === p.pending.key) {
        p.pending = candidate;
        return;
      }
      if (p.pending && candidate.priority < p.pending.priority && nowMs - p.pendingSince < o.staleMs) { return; }
      p.pending = candidate;
      p.pendingSince = nowMs;
    }

    function update(nowMs) {
      if (!p.shot) { reset(nowMs); return { shot: p.shot, changed: true }; }
      var held = nowMs - p.since;
      if (!p.pending && p.shot.kind !== 'establishing' && nowMs - p.lastEvent >= o.idleMs && held >= o.holdMs) {
        p.pending = establishingShot('idle');
        p.pendingSince = nowMs - o.confirmMs;
      }
      if (p.pending) {
        var minHold = p.shot.kind === 'establishing' && p.shot.reason === 'start' ? o.establishMs : o.holdMs;
        var urgent = p.pending.priority >= o.urgent && p.pending.priority > p.shot.priority && held >= o.interruptMs;
        var settled = nowMs - p.pendingSince >= o.confirmMs || held >= minHold * 2;
        if (urgent || (held >= minHold && settled)) {
          cut(nowMs, p.pending);
          return { shot: p.shot, changed: true };
        }
      }
      return { shot: p.shot, changed: false };
    }

    function snapshot() {
      return { shot: p.shot, since: p.since, pending: p.pending, cuts: p.cuts };
    }

    return { reset: reset, observe: observe, update: update, snapshot: snapshot, options: o };
  }

  /**
   * Writes into `out` ({ px, py, pz, tx, ty, tz }, table-local metres) where
   * the camera stands (p) and what it looks at (t) for a shot of `kind` on a
   * subject at (sx, sy, sz). `drift` (radians) swings the wide shot slowly
   * around the city. Allocates nothing: it runs every frame.
   */
  function directorPose(kind, sx, sy, sz, drift, out) {
    if (kind === 'planet') {
      // Low in front of the city, tilted up at the planet behind it.
      out.tx = sx; out.ty = sy; out.tz = sz;
      out.px = sx * 0.55; out.py = Math.max(0.3, sy * 0.35); out.pz = 1.95;
      return out;
    }
    var f = DIRECTOR_FRAMING[kind] || DIRECTOR_FRAMING.follow;
    var dx = kind === 'establishing' ? Math.sin(drift || 0) : sx * f.splay;
    var dz = kind === 'establishing' ? Math.cos(drift || 0) : 1;
    var length = Math.sqrt(dx * dx + dz * dz) || 1;
    out.tx = sx; out.ty = sy + f.aim; out.tz = sz;
    out.px = sx + (dx / length) * f.back;
    out.py = Math.max(0.25, sy + f.up);
    out.pz = sz + (dz / length) * f.back;
    return out;
  }

  /** Smooth start and stop, 0..1 -> 0..1. */
  function directorEase(t) {
    var x = Math.max(0, Math.min(1, t));
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  /** How long the flight between two camera spots takes (ms): longer for farther, within bounds. */
  function directorFlightMs(distance) {
    return Math.max(900, Math.min(2400, 700 + Math.max(0, Number(distance) || 0) * 450));
  }
