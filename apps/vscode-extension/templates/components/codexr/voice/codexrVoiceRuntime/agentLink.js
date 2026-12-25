// == codexrVoiceRuntime.js | agentLink (assembled per manifest.json; see COMPONENTS.md) ==
  // #1159: the link to the AI chat the person has open. The scene asks its own
  // server, over the collaboration room, which chats on this computer can take
  // a sentence for this folder (`agent-voice-status`: a Claude Code session
  // with the Code-XR plugin, or a chat of the Code-XR IDE), sends what was said
  // to the chosen one (`agent-voice-send`) and, while waiting, polls for that
  // chat's answer. Host side: core/server/analysis/agentVoiceBridge.ts and the
  // mailbox in core/voice/agentVoiceMailbox.ts; the two must match.
  //
  // No chat, no microphone: registration.js hides it while `agents` is empty.
  // A test or an embedder may set window.CodeXRAgentVoiceHost = { status(request),
  // send(request) }, each returning (a promise of) the result payload.

  var AGENT_STATUS_MS = 4000;
  var AGENT_REPLY_POLL_MS = 1500;
  var AGENT_REPLY_WAIT_MS = 10 * 60 * 1000;
  var AGENT_REQUEST_TIMEOUT_MS = 8000;
  // A chat that drops out of the list while its answer is awaited is given this
  // long to come back: one lost or late status check (a slow disk, the room
  // reconnecting) must not throw the answer away.
  var AGENT_MISSING_GRACE_MS = 60 * 1000;
  // #1178 follow-up: after its answer the chat may go on by itself (background
  // sub-agents report later, in turns nobody typed). The scene keeps reading
  // what that chat writes for this long after its last message.
  var AGENT_FOLLOW_MS = 15 * 60 * 1000;

  var agentSequence = 0;
  function agentRequestId(prefix) { return prefix + '-' + (++agentSequence) + '-' + Date.now().toString(36); }

  /** { request(type, payload) → Promise<payload> } over the test hook or the collaboration room, or null without either. */
  function agentTransport(scope) {
    var hook = scope.CodeXRAgentVoiceHost;
    if (hook && typeof hook.status === 'function' && typeof hook.send === 'function') {
      return {
        request: function (type, payload) {
          return Promise.resolve(type === 'agent-voice-send' ? hook.send(payload) : hook.status(payload));
        }
      };
    }
    var client = scope.CodeXRCollaborationRuntime?.getClient?.(scope);
    if (typeof client?.sendMessage !== 'function' || typeof client?.onMessage !== 'function') { return null; }
    return {
      request: function (type, payload) {
        var resultType = type === 'agent-voice-send' ? 'agent-voice-sent' : 'agent-voice-status-result';
        return new Promise(function (resolve) {
          var done = false;
          var off = client.onMessage(resultType, function (message) {
            var body = message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
            if (done || body.requestId !== payload.requestId) { return; }
            done = true;
            off();
            scope.clearTimeout(timer);
            resolve(body);
          });
          var timer = scope.setTimeout(function () {
            if (done) { return; }
            done = true;
            off();
            resolve({ ok: false, reason: 'timeout', agents: [] });
          }, AGENT_REQUEST_TIMEOUT_MS);
          if (client.sendMessage(type, payload) === false && !done) {
            done = true;
            off();
            scope.clearTimeout(timer);
            resolve({ ok: false, reason: 'no-connection', agents: [] });
          }
        });
      }
    };
  }

  function cleanAgents(list) {
    return (Array.isArray(list) ? list : []).filter(function (agent) {
      return agent && typeof agent.id === 'string' && agent.id;
    }).map(function (agent) {
      return { id: agent.id, kind: agent.kind === 'ide-chat' ? 'ide-chat' : 'claude-code', label: String(agent.label || 'Claude Code').slice(0, 120) };
    });
  }

  /**
   * handlers: onAgents(agents, current), onHear(hears) on a guest's page (#1191: a chat is
   * open there and its voice may sound here), onProgress({ text, at, agent, quiet }) for
   * each message the chat writes while it works (#1164), onReply({ text, at, agent, quiet }).
   * Returns { start(), stop(), refresh(), agents(), current(), select(id), next(), send(text, lang), waiting(), askedElsewhere(agentId), readHereAgain(agentId), reads() }.
   */
  function createAgentLink(scope, handlers) {
    // #1164: chosenId is the chat this scene talks to. It is set once (the chat that opened the scene, or the only chat)
    // and changes only on the person's click: a sentence must never reach another chat on its own.
    var state = { agents: [], chosenId: null, ownerId: null, timer: null, running: false, waiting: null, following: null, inFlight: false, failures: 0 };

    function find(id) {
      return id ? state.agents.find(function (agent) { return agent.id === id; }) || null : null;
    }

    function current() {
      // The chosen chat; while it is away (closed, a late heartbeat), only the chat that opened the scene stands in.
      return find(state.chosenId) || find(state.ownerId);
    }

    function schedule() {
      if (!state.running) { return; }
      scope.clearTimeout(state.timer);
      state.timer = scope.setTimeout(refresh, state.waiting || state.following ? AGENT_REPLY_POLL_MS : AGENT_STATUS_MS);
    }

    function setAgents(list) {
      var before = state.agents.map(function (agent) { return agent.id + '|' + agent.label; }).join(',');
      var previous = current();
      state.agents = cleanAgents(list);
      if (!state.chosenId) {
        // Nothing chosen yet: the opener, or the one chat there is. Several and no opener: the person picks (the button under the shared screen).
        var first = find(state.ownerId) || (state.agents.length === 1 ? state.agents[0] : null);
        if (first) { state.chosenId = first.id; }
      }
      var after = state.agents.map(function (agent) { return agent.id + '|' + agent.label; }).join(',');
      if (before !== after || (previous && current() && previous.id !== current().id)) { handlers.onAgents?.(state.agents.slice(), current()); }
    }

    /** The chat's messages after `watch.since`, in order: what it said while working, and its answers (an older server sends only `reply`). */
    function newMessages(watch, result) {
      var messages = Array.isArray(result?.replies) ? result.replies : (result?.reply ? [Object.assign({ final: true }, result.reply)] : []);
      return messages.filter(function (message) {
        if (!message || typeof message.text !== 'string' || !message.text) { return false; }
        // Never the same message twice (an older server sends its last answer on every check).
        if (typeof message.at === 'number') {
          if (message.at <= watch.since) { return false; }
          watch.since = message.at;
        }
        return true;
      });
    }

    function deliver(message, agent, watch) {
      var payload = { text: message.text, at: message.at, agent: agent, quiet: !!watch.quiet };
      if (message.final === false) { handlers.onProgress?.(payload); } else { handlers.onReply?.(payload); }
    }

    /** Waiting for the answer to a sentence: its working messages, then the answer; then the chat is followed (#1178). */
    function awaitAnswer(waiting, result) {
      var agent = find(waiting.agentId) || waiting.agent;
      var messages = newMessages(waiting, result);
      var answer = messages.findIndex(function (message) { return message.final !== false; });
      if (answer >= 0) {
        state.waiting = null;
        state.following = { agentId: waiting.agentId, agent: agent, since: waiting.since, until: Date.now() + AGENT_FOLLOW_MS, quiet: waiting.quiet };
        // Everything up to and after the answer, in order: a later message of the same check is not lost.
        messages.forEach(function (message) { deliver(message, agent, waiting); });
        return;
      }
      messages.forEach(function (message) { deliver(message, agent, waiting); });
      if (Date.now() - waiting.startedAt > AGENT_REPLY_WAIT_MS) {
        state.waiting = null;
      } else if (result?.ok && !find(waiting.agentId)) {
        // Gone from a list that did arrive: the chat may have closed. Only a long absence ends the wait.
        waiting.missingSince = waiting.missingSince || Date.now();
        if (Date.now() - waiting.missingSince > AGENT_MISSING_GRACE_MS) { state.waiting = null; }
      } else if (result?.ok) {
        waiting.missingSince = 0;
      }
    }

    /** After the answer: what the chat goes on to write by itself (sub-agents finishing) is shown and read too. */
    function follow(following, result) {
      var agent = find(following.agentId) || following.agent;
      var messages = newMessages(following, result);
      if (messages.length) { following.until = Date.now() + AGENT_FOLLOW_MS; }
      messages.forEach(function (message) { deliver(message, agent, following); });
      if (Date.now() > following.until) { state.following = null; }
    }

    function refresh() {
      var transport = agentTransport(scope);
      if (!transport) { setAgents([]); schedule(); return Promise.resolve(state.agents.slice()); }
      if (state.inFlight) { schedule(); return Promise.resolve(state.agents.slice()); }
      state.inFlight = true;
      var waiting = state.waiting || state.following;
      var request = { requestId: agentRequestId('avs') };
      if (waiting) { request.agentId = waiting.agentId; request.since = waiting.since; }
      return transport.request('agent-voice-status', request).then(function (result) {
        state.inFlight = false;
        if (result?.reason === 'not-local') { handlers.onHear?.(result.hear === true); }
        // One failed check keeps the list it had; two in a row mean the chats (or the server) are gone.
        state.failures = result?.ok ? 0 : state.failures + 1;
        if (result?.ok && typeof result.owner === 'string' && result.owner && result.owner !== state.ownerId) {
          // Opened (again) from a chat with /code-xr: that is the person choosing it.
          state.ownerId = result.owner;
          state.chosenId = result.owner;
        }
        if (result?.ok || state.failures > 1) { setAgents(result?.ok ? result.agents : []); }
        if (waiting && waiting === state.waiting) { awaitAnswer(waiting, result); }
        else if (waiting && waiting === state.following) { follow(waiting, result); }
        schedule();
        return state.agents.slice();
      }, function () {
        state.inFlight = false;
        state.failures += 1;
        if (state.failures > 1) { setAgents([]); }
        schedule();
        return [];
      });
    }

    function setQuiet(agentId, quiet) {
      [state.waiting, state.following].forEach(function (watch) { if (watch && watch.agentId === agentId) { watch.quiet = quiet; } });
    }

    return {
      start: function () {
        if (state.running) { return; }
        state.running = true;
        refresh();
      },
      stop: function () { state.running = false; scope.clearTimeout(state.timer); },
      refresh: refresh,
      agents: function () { return state.agents.slice(); },
      current: current,
      select: function (id) {
        if (state.agents.some(function (agent) { return agent.id === id; })) { state.chosenId = id; handlers.onAgents?.(state.agents.slice(), current()); }
        return current();
      },
      /** The next chat in the list (the chat button under the shared screen). */
      next: function () {
        if (!current() && state.agents.length) {
          state.chosenId = state.agents[0].id;
          handlers.onAgents?.(state.agents.slice(), current());
          return current();
        }
        if (state.agents.length < 2) { return current(); }
        var index = state.agents.indexOf(current());
        state.chosenId = state.agents[(index + 1) % state.agents.length].id;
        handlers.onAgents?.(state.agents.slice(), current());
        return current();
      },
      waiting: function () { return !!state.waiting; },
      /** True while the chat is followed after its answer (#1178). */
      following: function () { return !!state.following; },
      /** The person asked this chat from another of their windows, which reads it now: here it is only shown (#1477). */
      askedElsewhere: function (agentId) { setQuiet(agentId, true); },
      /** That window has gone: this one, if it also asked that chat, reads what is to come (#1486). */
      readHereAgain: function (agentId) { setQuiet(agentId, false); },
      /** The chat whose answers this window reads aloud, or null. */
      reads: function () {
        var watch = state.waiting || state.following;
        return watch && !watch.quiet ? watch.agentId : null;
      },
      /** Sends one sentence to the chosen chat: { ok, agent, utteranceId } or { ok: false, reason }. */
      send: function (text, lang) {
        var transport = agentTransport(scope);
        var agent = current();
        if (!transport) { return Promise.resolve({ ok: false, reason: 'no-connection' }); }
        if (!agent) { return Promise.resolve({ ok: false, reason: 'no-agent' }); }
        return transport.request('agent-voice-send', { requestId: agentRequestId('avt'), text: String(text || ''), lang: lang === 'es' ? 'es' : 'en', agentId: agent.id }).then(function (result) {
          if (result?.ok) {
            var sent = result.agent && result.agent.id ? cleanAgents([result.agent])[0] : agent;
            // Answers are matched by time: the chat's next answer after this sentence.
            state.waiting = { agentId: sent.id, agent: sent, since: typeof result.at === 'number' ? result.at - 1 : Date.now() - 1000, startedAt: Date.now() };
            state.following = null;
            schedule();
            return { ok: true, agent: sent, utteranceId: result.utteranceId || null };
          }
          if (result?.reason === 'no-agent') { refresh(); }
          return { ok: false, reason: result?.reason || 'failed' };
        }, function (error) {
          return { ok: false, reason: 'failed', detail: String(error?.message || error) };
        });
      }
    };
  }
