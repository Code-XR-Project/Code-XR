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

import { registerVoice, startVoice } from './voice.js';

const SERVER = 'plugin:code-xr:code-xr';
const TOOL = 'run_command';
/** For what nobody typed: a server older than this file must fail on it, not open the scene (#1162). */
const EVENT_TOOL = 'plugin_event';
const PLUGIN_KEY = 'code-xr.';
/** The server may still be starting when /code-xr is the first thing typed. */
const CONNECT_TRIES = 20;
const CONNECT_WAIT_MS = 500;

async function connect($, tries = CONNECT_TRIES) {
  let problem = '';
  for (let left = tries; left > 0; left--) {
    const connection = await $.mcp.connect('code-xr');
    if (connection.isConnected) {
      return { server: connection.server ?? SERVER };
    }
    problem = connection.message ?? connection.reason ?? '';
    await $.clock.sleep(CONNECT_WAIT_MS);
  }
  return { problem };
}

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
    // #1159: the scene's microphone talks to this session (voice.js).
    startVoice($);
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
        await $.mcp.call(server, EVENT_TOOL, { event: 'settings', settings }, { asApp: true }).catch(() => undefined);
      }
    }
    return done;
  }).catch((_$, e, next) => next(e));

  on('command.run', { command: 'code-xr:code-xr' }, async ($, e) => {
    const { server, problem } = await connect($);
    if (!server) {
      return print(`The Code-XR server of this plugin is not connected${problem ? ` (${problem})` : ''}. See /mcp.`);
    }
    const run = async (confirmed) => {
      const result = await $.mcp.call(server, TOOL, { args: e.args ?? '', session: await $.session.id(), confirmed, reply: 'answer', settings: { ...options } }, { asApp: true });
      const text = result.content.map((block) => block.text ?? '').join('');
      return result.isError ? { text: `Code-XR: ${text}` } : JSON.parse(text);
    };
    let answer = await run(false);
    if (answer.confirm) {
      const agreed = await ask($, answer.confirm);
      if (agreed !== 'yes') {
        return print(agreed === 'no' ? 'Cancelled: nothing was changed.' : `${answer.text}\nTo agree, type: ${answer.confirm.typed}`);
      }
      answer = await run(true);
    }
    if (answer.set) {
      const problem = await store($, answer.set);
      if (problem) {
        return print(`${answer.text}\n${problem}. It counts only in this chat.`);
      }
    }
    return print(answer.text, answer.note);
  }).catch((_$, _e, _next) => print('Code-XR could not run this command. See /mcp and claude --debug.'));
};
