// Talking to Claude from the Code-XR scene (#1159).
//
// Part of the plugin's hooks module: launcher.js imports it, because a plugin
// has one hooks module (no Node here, everything goes through `$`). While the session runs it keeps one call to the plugin's MCP tool
// `voice_listen` open, which makes this session a chat the scene can talk to
// (src/mcp/agentVoice.ts, core/voice/agentVoiceMailbox.ts): the scene shows its
// microphone only while some chat listens for its project. What the person
// says in the scene comes back from that call and is submitted here as the
// person's own prompt; while Claude's turn for it runs, what Claude writes
// between its tool calls goes to the scene too (#1164, so the person hears
// what it is doing), and when the turn ends its answer goes back, all with
// `voice_reply`.
//
// Nothing else reaches Claude: no analysis data (#1120), only the words, as
// if the person had typed them. (A plugin's own prompt.submit hook does not
// hear the prompts it submits, checked on 2.1.355, so its turn is recognised
// at turn.start by its text, and its answer at turn.complete by the turn id.) Claude Code versions without mods ignore this
// file, so no session listens there and the scene offers no microphone.

const TOOL_LISTEN = 'voice_listen';
const TOOL_REPLY = 'voice_reply';
const TOOL_LEAVE = 'voice_leave';
const LISTEN_MS = 20000;
const RETRY_MS = 5000;
const CONNECT_TRIES = 20;
const CONNECT_WAIT_MS = 500;
/** The sentence submitted, until its turn starts; then that turn, whose answer goes back to the scene. */
let pending = null;
let answering = null;
let ended = false;
/**
 * #1178 follow-up: the spoken conversation, after its answer. Claude may go on
 * by itself (background sub-agents report in later turns nobody typed, whose
 * prompt is `isMeta`); those turns go to the scene as well, until the person
 * types in the terminal or it has been quiet for FOLLOW_MS.
 */
let following = null;
const FOLLOW_MS = 15 * 60 * 1000;

async function connect($) {
  for (let tries = 0; tries < CONNECT_TRIES && !ended; tries++) {
    const connection = await $.mcp.connect('code-xr');
    if (connection.isConnected) {
      return connection.server ?? 'plugin:code-xr:code-xr';
    }
    await $.clock.sleep(CONNECT_WAIT_MS);
  }
  return null;
}

async function call($, server, tool, args) {
  const result = await $.mcp.call(server, tool, args, { asApp: true });
  if (result.isError) {
    throw new Error(result.content.map((block) => block.text ?? '').join(''));
  }
  return JSON.parse(result.content.map((block) => block.text ?? '').join('') || '{}');
}

/** Runs for the session's life: one open voice_listen at a time; a newer loop (a reload) supersedes this one. */
async function listen($) {
  const session = await $.session.id();
  let server = null;
  while (!ended) {
    try {
      server = server ?? await connect($);
      if (!server) {
        await $.clock.sleep(RETRY_MS);
        continue;
      }
      const answer = await call($, server, TOOL_LISTEN, { session, wait_ms: LISTEN_MS });
      if (answer.superseded) {
        return;
      }
      const utterance = answer.utterance;
      if (utterance && typeof utterance.text === 'string' && utterance.text) {
        pending = { id: utterance.id ?? null, text: utterance.text };
        // As if typed: it waits for Claude to be idle and never interrupts a turn.
        await $.prompt.submit({ text: utterance.text, asUser: true });
      }
    } catch (error) {
      $.ui.log(`Code-XR voice: ${error?.message ?? error}`, { to: 'debug' });
      server = null;
      await $.clock.sleep(RETRY_MS);
    }
  }
}

/**
 * Starts listening for the scene; launcher.js calls it from its session.start
 * hook (a hooks module may register each event once without a matcher, and
 * other parts of the plugin start there too).
 */
export function startVoice($) {
  ended = false;
  void listen($);
}

/** Sends one message of the answering turn to the scene, after the ones before it. */
function sendToScene($, turn, text, final) {
  turn.chain = turn.chain.then(async () => {
    const server = await connect($);
    if (server) {
      await call($, server, TOOL_REPLY, { session: await $.session.id(), utterance: turn.id ?? '', text, final });
    }
  }).catch((error) => {
    $.ui.log(`Code-XR voice: a message did not reach the scene (${error?.message ?? error})`, { to: 'debug' });
  });
  return turn.chain;
}

/** Adds the other voice hooks; launcher.js, the plugin's one hooks module, calls it from its own register. */
export const registerVoice = (on) => {
  // Something the person typed: the conversation is at the keyboard now, its turns are not read in the scene.
  on('prompt.submit', async ($, e, next) => {
    if (!e.isMeta && !e.command) {
      following = null;
    }
    return next(e);
  });

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && pending && e.text === pending.text) {
      answering = { ...pending, turnId: e.turnId, chain: Promise.resolve() };
      pending = null;
    } else if (e.agentId === undefined && !answering && following && Date.now() < following.until) {
      // A turn Claude started by itself after the spoken one (a sub-agent finished): the scene hears it too.
      answering = { id: following.id, text: '', turnId: e.turnId, chain: following.chain };
    }
    return next(e);
  });

  // #1164: what Claude writes before a tool call ("I'll look at the parser...") reaches the scene as it goes.
  // The last step, with no tool call, is the answer: turn.complete sends that one.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e);
    const turn = answering;
    if (e.agentId === undefined && turn && e.turnId === turn.turnId && result?.answer?.trim() && result.toolUses?.length) {
      void sendToScene($, turn, result.answer, false);
    }
    return result;
  });

  on('turn.complete', async ($, e, next) => {
    const result = await next(e);
    if (e.agentId !== undefined || !answering || e.turnId !== answering.turnId) {
      return result;
    }
    const spoken = answering;
    answering = null;
    following = { id: spoken.id, chain: spoken.chain, until: Date.now() + FOLLOW_MS };
    if (e.reason === 'answer' && result?.text) {
      await sendToScene($, spoken, result.text, true);
    }
    return result;
  });

  on('session.end', async ($, e, next) => {
    ended = true;
    try {
      const connection = await $.mcp.connect('code-xr');
      if (connection.isConnected) {
        await call($, connection.server ?? 'plugin:code-xr:code-xr', TOOL_LEAVE, { session: await $.session.id() });
      }
    } catch {
      // The server is already gone: the scene drops this chat within a minute anyway.
    }
    return next(e);
  });
};
