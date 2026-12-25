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

import { connect, textOf } from './server.js';

const TOOL_LISTEN = 'voice_listen';
const TOOL_REPLY = 'voice_reply';
const TOOL_LEAVE = 'voice_leave';
const LISTEN_MS = 20000;
const RETRY_MS = 5000;
const NEW_ID_MS = 200;
const NEW_ID_TRIES = 50;
/** Said in the scene and not submitted yet: Claude takes a prompt only between turns, one at a time. */
let said = [];
let submitting = false;
/** The sentences submitted, until the turn of each starts; then that turn, whose answer goes back to the scene. */
let pending = [];
let answering = null;
let ended = false;
/** The session `/clear` or `/resume` left: Claude Code goes on under another id, and starts no session for it (#1296). */
let left = null;
/**
 * #1178 follow-up: the spoken conversation, after its answer. Claude may go on
 * by itself (background sub-agents report in later turns nobody typed, whose
 * prompt is `isMeta`); those turns go to the scene as well, until the person
 * types in the terminal or it has been quiet for FOLLOW_MS.
 */
let following = null;
const FOLLOW_MS = 15 * 60 * 1000;

/** The plugin's server, waited for while the session runs; undefined when it does not come. */
// A declaration, not a constant: Claude Code follows `$` into nothing else and would not load the plugin's hooks.
async function connectWhileOpen($) {
  return (await connect($, undefined, () => ended)).server;
}

async function call($, server, tool, args) {
  const result = await $.mcp.call(server, tool, args, { asApp: true });
  if (result.isError) {
    throw new Error(textOf(result));
  }
  return JSON.parse(textOf(result) || '{}');
}

/** Why a sentence got no answer, for the scene to say instead of waiting. */
const NO_ANSWER = {
  notTaken: { en: 'The chat did not take it.', es: 'El chat no lo ha recibido.' },
  aborted: { en: 'The answer was stopped in the chat.', es: 'La respuesta se ha detenido en el chat.' },
  failed: { en: 'Claude could not answer.', es: 'Claude no ha podido responder.' },
  silent: { en: 'Done, with nothing to add.', es: 'Hecho, sin nada que añadir.' },
};
const noAnswer = (why, lang) => NO_ANSWER[why][lang === 'es' ? 'es' : 'en'];

/** Submits what was said, one sentence after another, while `listen` goes on: a submit waits for the running turn to end (#1297). */
async function submitSaid($) {
  if (submitting) {
    return;
  }
  submitting = true;
  try {
    for (let next = said.shift(); next; next = said.shift()) {
      const sentence = next;
      pending.push(sentence);
      let taken = false;
      try {
        // As if typed: it waits for Claude to be idle and never interrupts a turn.
        taken = (await $.prompt.submit({ text: sentence.text, asUser: true }))?.drop === undefined;
      } catch (error) {
        $.ui.log(`Code-XR voice: ${error?.message ?? error}`, { to: 'debug' });
      }
      if (!taken && pending.includes(sentence)) {
        pending = pending.filter((entry) => entry !== sentence);
        await sendToScene($, { id: sentence.id, chain: Promise.resolve() }, noAnswer('notTaken', sentence.lang), true);
      }
    }
  } finally {
    submitting = false;
  }
}

/** Runs for the session's life: one open voice_listen at a time; a newer loop (a reload) supersedes this one. */
async function listen($) {
  let server = null;
  let before = null;
  let tries = 0;
  while (!ended) {
    const session = await $.session.id();
    if (session === left && tries < NEW_ID_TRIES) {
      tries += 1;
      await $.clock.sleep(NEW_ID_MS);
      continue;
    }
    tries = 0;
    left = null;
    try {
      server = server ?? await connectWhileOpen($);
      if (!server) {
        await $.clock.sleep(RETRY_MS);
        continue;
      }
      // `after`: the session this window had before /clear; the scene goes on with this one.
      const answer = await call($, server, TOOL_LISTEN, { session, wait_ms: LISTEN_MS, ...(before && before !== session ? { after: before } : {}) });
      if (answer.superseded) {
        if (left === session) {
          before = session;
          continue;
        }
        return;
      }
      before = session;
      const utterance = answer.utterance;
      if (utterance && typeof utterance.text === 'string' && utterance.text) {
        said.push({ id: utterance.id ?? null, text: utterance.text, lang: utterance.lang });
        void submitSaid($);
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
  left = null;
  void listen($);
}

/** Sends one message of the answering turn to the scene, after the ones before it. */
function sendToScene($, turn, text, final) {
  turn.chain = turn.chain.then(async () => {
    const server = await connectWhileOpen($);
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
    const spoken = e.agentId === undefined ? pending.find((entry) => entry.text === e.text) : undefined;
    if (spoken) {
      answering = { ...spoken, turnId: e.turnId, chain: Promise.resolve() };
      pending = pending.filter((entry) => entry !== spoken);
    } else if (e.agentId === undefined && !answering && following && Date.now() < following.until) {
      // A turn Claude started by itself after the spoken one (a sub-agent finished): the scene hears it too.
      answering = { id: following.id, text: '', turnId: e.turnId, chain: following.chain, byItself: true };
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
    } else if (!spoken.byItself) {
      // The scene waits for an answer: it is told there is none.
      const why = { answer: 'silent', aborted: 'aborted' }[e.reason] ?? 'failed';
      await sendToScene($, spoken, noAnswer(why, spoken.lang), true);
    }
    return result;
  });

  on('session.end', async ($, e, next) => {
    const session = e.sessionId ?? await $.session.id();
    // #1296: after /clear or /resume the window goes on under another id: `listen` waits for it.
    const goesOn = e.reason === 'clear' || e.reason === 'resume';
    ended = !goesOn;
    left = goesOn ? session : null;
    const stopped = answering?.byItself ? null : answering;
    const unanswered = [
      ...(stopped ? [{ ...stopped, why: 'aborted' }] : []),
      ...[...pending, ...said].map((sentence) => ({ ...sentence, why: 'notTaken' })),
    ];
    said = [];
    pending = [];
    answering = null;
    following = null;
    try {
      const { server } = await connect($, 1);
      if (server) {
        // The scene waits for an answer to each sentence: it is told there is none (#1336).
        await stopped?.chain;
        for (const { id, lang, why } of unanswered) {
          // One that cannot be told does not stop the others.
          await call($, server, TOOL_REPLY, { session, utterance: id ?? '', text: noAnswer(why, lang), final: true }).catch(() => undefined);
        }
        await call($, server, TOOL_LEAVE, { session });
      }
    } catch {
      // The server is already gone: the scene drops this chat within a minute anyway.
    }
    return next(e);
  });
};
