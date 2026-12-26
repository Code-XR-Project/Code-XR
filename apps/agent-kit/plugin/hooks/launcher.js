// /code-xr and its arguments without a model turn (#1144, #1148).
//
// A Claude Code hooks module (a "mod"; no Node here, everything goes through
// `$`). It answers the command itself, so commands/code-xr.md is never sent to
// Claude and the command costs no tokens. The work is done by the plugin's own
// MCP server, which owns the scene (src/mcp/launcherCommand.ts).
//
// Its settings are Claude Code's (`userConfig` in plugin.json, rows of /config;
// #1154): `options` holds them, this module is loaded again when one changes,
// and the server is told, because Claude Code gives it them only at its start.
//
// Claude Code versions without mods ignore this file: there the
// UserPromptExpansion hook in hooks.json answers instead.

import { completeAsTyped, startCompletion } from './completion.js';
import { copyText, registerLinks } from './links.js';
import { callServer, connect, tellServer, textOf } from './server.js';
import { watchShare } from './share.js';
import { registerVoice, startVoice } from './voice.js';

const PLUGIN_KEY = 'code-xr.';
/** What to print: the answer, never sent to Claude; the note, if any, goes with the person's next message. */
const print = (text, note) => ({ text, isTextDisplayOnly: true, ...(note ? { context: [note] } : {}) });

async function ask($, confirm) {
  // Enter picks the first option: never a deletion.
  const options = confirm.destructive ? ['Cancel', confirm.yes] : [confirm.yes, 'Cancel'];
  try {
    return (await $.ui.ask(confirm.question, { header: 'Code-XR', options })) === confirm.yes ? 'yes' : 'no';
  } catch {
    // Dismissed, or nobody to ask (`claude -p`).
    return 'unanswered';
  }
}

/** Stores what `/code-xr config` changed; answers why not, when Claude Code refuses. */
async function store($, set) {
  for (const [key, value] of Object.entries(set)) {
    const { deny } = await $.config.set({ key: PLUGIN_KEY + key, value });
    if (deny) {
      return `Claude Code did not store ${key}: ${deny}`;
    }
  }
  return '';
}

export const register = (on, options = {}) => {
  // The one session.start hook of the plugin: every part that starts with the session starts here.
  on('session.start', async ($, e, next) => {
    const started = await next(e);
    // #1158: the Tab completion table.
    startCompletion($, options);
    // #1159: the scene's microphone talks to this session (voice.js).
    startVoice($);
    // #1166: this module is loaded again when a setting changes, with a scene that may be shared.
    void watchShare($);
    return started;
  }).catch((_$, e, next) => next(e));
  registerVoice(on);

  // A change made in /config. A change of this module's own does not come here.
  on('config.set', { key: /^code-xr\./ }, async ($, e, next) => {
    const done = await next(e);
    if (!done?.deny) {
      const { server } = await connect($, 1);
      const settings = { ...options, [e.key.slice(PLUGIN_KEY.length)]: done?.value ?? e.value };
      if (server) {
        // An older server does not know the event; it takes the settings with the next command.
        await tellServer($, server, { event: 'settings', settings }).catch(() => undefined);
      }
    }
    return done;
  }).catch((_$, e, next) => next(e));

  completeAsTyped(on, options);
  registerLinks(on);

  on('command.run', { command: 'code-xr:code-xr' }, async ($, e, next) => {
    const { server, problem } = await connect($);
    if (!server) {
      return print(`The Code-XR server of this plugin is not connected${problem ? ` (${problem})` : ''}. It needs Node.js 20 or later, as "node" on your PATH. See /mcp.`);
    }
    const run = async (confirmed) => {
      const result = await callServer($, server, { args: e.args ?? '', session: await $.session.id(), confirmed, reply: 'answer', settings: { ...options } });
      const text = textOf(result);
      return result.isError ? { text: `Code-XR: ${text}` } : JSON.parse(text);
    };
    let answer;
    try {
      answer = await run(false);
    } catch {
      // Claude Code 2.1.352 and before give a mod no way to a tool kept from Claude:
      // beneath, the UserPromptExpansion hook answers, still without a model turn.
      return next(e);
    }
    if (answer.confirm) {
      const agreed = await ask($, answer.confirm);
      if (agreed !== 'yes') {
        return print(agreed === 'no' ? 'Cancelled: nothing was changed.' : `${answer.text}\nTo agree, type: ${answer.confirm.typed}`);
      }
      const { busy } = answer.confirm;
      if (busy) {
        await $.ui.status(busy);
      }
      try {
        answer = await run(true);
      } finally {
        if (busy) {
          await $.ui.status(undefined);
        }
      }
    }
    if (answer.shared) {
      void watchShare($);
    }
    if (answer.set) {
      const problem = await store($, answer.set);
      if (problem) {
        return print(`${answer.text}\n${problem}. It counts only in this chat.`);
      }
    }
    if (answer.copy && await copyText($, answer.copy.value)) {
      return print(answer.copy.done);
    }
    return print(answer.text, answer.note);
  }).catch((_$, _e, _next) => print('Code-XR could not run this command. See /mcp and claude --debug.'));
};
