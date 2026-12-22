// The rest of a /code-xr command while it is typed, dim after the cursor, and
// Tab to take it (#1158). Part of launcher.js's hooks module: no Node here.
//
// What can be typed comes from the plugin's MCP server
// (src/mcp/launcherCompletion.ts), asked once per command typed. Three ways
// draw it, because Claude Code has no single one:
// - the dim text is a decoration of the prompt box, never part of the draft;
// - the menu above the box holds every match, and Claude Code's own Tab takes
//   its first row;
// - with no word begun Claude Code shows no menu, so Tab is answered here.

import { tellServer, connect } from './server.js';

const DRAFT = /^\/code-xr(?::code-xr)?(?=\s|$)/;
const TYPED = /^\/code-xr(?::code-xr)?\s+([^]*)$/;
const MAX_ROWS = 12;

const starts = (word, typed) => word.toLowerCase().startsWith(typed.toLowerCase());

function fileRows(files, typed) {
  const wanted = typed.replace(/^@/, '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const ranked = [[], [], []];
  for (const file of files) {
    const at = file.toLowerCase();
    const name = file.slice(file.lastIndexOf('/') + 1);
    if (at.startsWith(wanted)) {
      ranked[0].push({ text: file, dim: file.slice(wanted.length) });
    } else if (starts(name, wanted)) {
      ranked[1].push({ text: file, dim: name.slice(wanted.length), description: file.slice(0, -name.length - 1) });
    } else if (at.includes(wanted)) {
      ranked[2].push({ text: file, dim: `  ${file}` });
    }
  }
  return ranked.flat();
}

/** What can take the place of the word at the end of `text`, best first, and what to show when no word is begun. */
export function complete(text, table) {
  const typed = TYPED.exec(text)?.[1];
  if (typed === undefined || !table) {
    return { token: '', rows: [], hint: '' };
  }
  const words = typed.split(/\s+/);
  const token = words.pop();
  const [name = '', key = ''] = words.map((word) => word.toLowerCase());
  const command = table.commands.find((entry) => entry.name === name);
  const setting = name === 'config' && table.settings.find((entry) => entry.name.toLowerCase() === key);
  const from = (entries) => entries.filter((entry) => starts(entry.name, token))
    .map((entry) => ({ text: entry.name, dim: entry.name.slice(token.length), description: entry.does, takes: entry.takes }));

  let rows = [];
  let hint = '';
  if (words.length === 0) {
    rows = from(table.commands);
  } else if (words.length === 1 && command?.takes === '<file>') {
    // Without a letter there is no telling which file.
    rows = token ? fileRows(table.files, token) : [];
    hint = command.takes;
  } else if (words.length === 1 && name === 'config') {
    rows = from(table.settings);
  } else if (command?.words) {
    // `share kick <name>`: each word may have its own after it.
    let at = command;
    for (const word of words.slice(1)) {
      at = at?.words?.find((entry) => entry.name.toLowerCase() === word.toLowerCase());
    }
    rows = from(at?.words ?? []);
    hint = words.length > 1 ? at?.takes ?? '' : '';
  } else if (words.length === 1) {
    hint = command?.takes ?? '';
  } else if (words.length === 2 && setting) {
    rows = from(setting.values.map((value) => ({ name: value, does: value === setting.now ? 'now' : '' })));
    hint = setting.takes ?? '';
  }
  // A word typed whole is not completed again; what comes after it is shown.
  const whole = rows.find((row) => row.dim === '');
  return { token, rows: whole ? [] : rows.slice(0, token ? MAX_ROWS : undefined), hint: whole ? (whole.takes ? ` ${whole.takes}` : '') : token ? '' : hint };
}

/** The dim text after the cursor. */
export function dimText({ token, rows, hint }) {
  if (!rows.length) {
    return hint;
  }
  // No word begun: Tab takes the first, and the others are there to be seen.
  return token ? rows[0].dim : `${rows[0].text}${rows.length > 1 ? `   ${rows.slice(1).map((row) => row.text).join(' | ')}` : ''}`;
}

let table;
let asking = false;
let draft = false;
/** What shows the dim text now: the answer to the person's last edit, or `paint`. */
let edited = false;
let painted = false;

/** Asks the server what can be typed; keeps what it knew while the server is not ready. */
async function refresh($, settings) {
  if (asking) {
    return;
  }
  asking = true;
  try {
    const { server } = await connect($);
    const result = server && await tellServer($, server, { event: 'complete', settings });
    const loaded = result && !result.isError ? JSON.parse(result.content.map((block) => block.text ?? '').join('')) : undefined;
    // A server older than this file, under a chat that was open during an update, has no table to give (#1162).
    if (loaded?.commands) {
      const first = !table;
      table = loaded;
      if (first) {
        $.ui.invalidate('command.describe');
      }
    }
  } finally {
    asking = false;
  }
}

function decorations({ text, cursor }) {
  const dim = cursor === text.length ? dimText(complete(text, table)) : '';
  return dim ? [{ start: text.length, end: text.length, virtualText: dim, dimColor: true }] : [];
}

/** Where no edit of the person's carries the dim text. */
async function paint($, box) {
  const list = decorations(box);
  if (list.length || painted) {
    painted = list.length > 0;
    await $.prompt.paint(painted ? { text: box.text, decorations: list } : { decorations: [] });
  }
}

async function refreshAndPaint($, settings) {
  try {
    await refresh($, settings);
    if (!edited) {
      await paint($, await $.prompt.read());
    }
  } catch {
    // Nothing is shown dim; the command works the same.
  }
}

/** Once per command typed: files and settings may have changed since the last one. */
function begins(text) {
  const was = draft;
  draft = DRAFT.test(text);
  return draft && !was;
}

/** Called from launcher.js's session.start hook (the plugin registers that event once). */
export function startCompletion($, options) {
  void refreshAndPaint($, { ...options });
}

export function completeAsTyped(on, options) {
  // `text` is the draft before the edit, and fast keys come as one edit.
  on('prompt.edit', { text: /^(\/|$)/ }, async ($, e, next) => {
    const box = await next(e);
    if (begins(box.text)) {
      void refreshAndPaint($, { ...options });
    }
    if (painted) {
      // It would stay beside the new one.
      painted = false;
      await $.prompt.paint({ decorations: [] });
    }
    const list = decorations(box);
    edited = list.length > 0;
    return { ...box, decorations: list };
  }).catch((_$, e, next) => next(e));

  // A completion taken, a command recalled with the up arrow, or the box cleared.
  on('prompt.change', async ($, e, next) => {
    const done = await next(e);
    edited = false;
    if (begins(e.text)) {
      void refreshAndPaint($, { ...options });
    }
    await paint($, e);
    return done;
  }).catch((_$, e, next) => next(e));

  on('prompt.autocomplete', { text: DRAFT }, async (_$, e, next) => {
    const { suggestions } = await next(e);
    const { rows } = e.cursor === e.text.length ? complete(e.text, table) : { rows: [] };
    return { suggestions: [...suggestions, ...rows.map(({ text, description }) => ({ text, label: text, ...(description ? { description } : {}) }))] };
  }).catch((_$, e, next) => next(e));

  on('ui.key', { component: 'Prompt', key: 'tab' }, async ($, e, next) => {
    const box = await $.prompt.read();
    if (e.shift || !DRAFT.test(box.text) || box.cursor !== box.text.length) {
      return next(e);
    }
    const { token, rows } = complete(box.text, table);
    if (!rows.length) {
      return next(e);
    }
    await $.prompt.fill({ text: `${box.text.slice(0, box.text.length - token.length)}${rows[0].text} ` });
    return {};
  }).catch((_$, e, next) => next(e));

  // The dim text above says it better, and the two would run together.
  on('command.describe', { command: 'code-xr:code-xr' }, async (_$, e, next) => {
    const described = await next(e);
    return table ? { ...described, argumentHint: undefined } : described;
  }).catch((_$, e, next) => next(e));
}
