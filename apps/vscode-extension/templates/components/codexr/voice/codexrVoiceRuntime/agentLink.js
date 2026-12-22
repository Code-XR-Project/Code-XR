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
   * handlers: onAgents(agents, current), onProgress({ text, at, agent }) for
   * each message the chat writes while it works (#1164), onReply({ text, at, agent }).
   * Returns { start(), stop(), refresh(), agents(), current(), select(id), next(), send(text, lang), waiting() }.
   */
  function createAgentLink(scope, handlers) {
    // #1164: chosenId is the chat this scene talks to. It is set once (the chat that opened the scene, or the only chat)
    // and changes only on the person's click: a sentence must never reach another chat on its own.
    var state = { agents: [], chosenId: null, ownerId: null, timer: null, running: false, waiting: null, inFlight: false, failures: 0 };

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
      state.timer = scope.setTimeout(refresh, state.waiting ? AGENT_REPLY_POLL_MS : AGENT_STATUS_MS);
    }

    function setAgents(list) {
      var before = state.agents.map(function (agent) { return agent.id + '|' + agent.label; }).join(',');
      var previous = current();
      state.agents = cleanAgents(list);
      if (!state.chosenId) {
        // Nothing chosen yet: the opener, or the one chat there is. Several and no opener: the person picks (the chip).
        var first = find(state.ownerId) || (state.agents.length === 1 ? state.agents[0] : null);
        if (first) { state.chosenId = first.id; }
      }
      var after = state.agents.map(function (agent) { return agent.id + '|' + agent.label; }).join(',');
      if (before !== after || (previous && current() && previous.id !== current().id)) { handlers.onAgents?.(state.agents.slice(), current()); }
    }

    function refresh() {
      var transport = agentTransport(scope);
      if (!transport) { setAgents([]); schedule(); return Promise.resolve(state.agents.slice()); }
      if (state.inFlight) { schedule(); return Promise.resolve(state.agents.slice()); }
      state.inFlight = true;
      var waiting = state.waiting;
      var request = { requestId: agentRequestId('avs') };
      if (waiting) { request.agentId = waiting.agentId; request.since = waiting.since; }
      return transport.request('agent-voice-status', request).then(function (result) {
        state.inFlight = false;
        // One failed check keeps the list it had; two in a row mean the chats (or the server) are gone.
        state.failures = result?.ok ? 0 : state.failures + 1;
        if (result?.ok && typeof result.owner === 'string' && result.owner && result.owner !== state.ownerId) {
          // Opened (again) from a chat with /code-xr: that is the person choosing it.
          state.ownerId = result.owner;
          state.chosenId = result.owner;
        }
        if (result?.ok || state.failures > 1) { setAgents(result?.ok ? result.agents : []); }
        if (waiting && state.waiting === waiting) {
          var agent = state.agents.find(function (entry) { return entry.id === waiting.agentId; }) || waiting.agent;
          // #1164: what the chat said while working, in order, then its answer; an older server sends only `reply`.
          var messages = Array.isArray(result?.replies) ? result.replies : (result?.reply ? [Object.assign({ final: true }, result.reply)] : []);
          var answered = null;
          messages.forEach(function (message) {
            if (answered || !message || typeof message.text !== 'string' || !message.text) { return; }
            if (typeof message.at === 'number' && message.at > waiting.since) { waiting.since = message.at; }
            if (message.final === false) {
              handlers.onProgress?.({ text: message.text, at: message.at, agent: agent });
            } else {
              answered = message;
            }
          });
          if (answered) {
            state.waiting = null;
            handlers.onReply?.({ text: answered.text, at: answered.at, agent: agent });
          } else if (Date.now() - waiting.startedAt > AGENT_REPLY_WAIT_MS) {
            state.waiting = null;
          } else if (result?.ok && !state.agents.some(function (entry) { return entry.id === waiting.agentId; })) {
            // Gone from a list that did arrive: the chat may have closed. Only a long absence ends the wait.
            waiting.missingSince = waiting.missingSince || Date.now();
            if (Date.now() - waiting.missingSince > AGENT_MISSING_GRACE_MS) { state.waiting = null; }
          } else if (result?.ok) {
            waiting.missingSince = 0;
          }
        }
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
      /** The next chat in the list (the agent chip's click). */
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
