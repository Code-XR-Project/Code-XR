// The links of a shared scene and the codes of who wants to enter it (#1199), easy
// to see and to copy (#1197): part of launcher.js's hooks module, so no Node here.
//
// The server prints each link to send on a line of its own. Here that line gets
// a colour, and in Claude Code's full-screen layout, the only one that gives a
// click to Claude Code, a click copies the link: all of it, also when the
// terminal is so narrow that it takes two lines. Elsewhere /code-xr share copy
// copies it. A Claude Code that cannot draw this prints the text as it came.

const COMMAND = 'code-xr:code-xr';
const LINK = /^https?:\/\/\S+$/;
/** The name is whatever the guest wrote: the code is only what ends the line. */
const CODE = /^(Waiting: .*, code )(\d{6})$/;
const COLOR = 'suggestion';

/** Who waits with a code: the row above the prompt. */
let waiting = [];

/** Puts `text` on the clipboard; whether it got there. */
export async function copyText($, text, surface) {
  try {
    return (await $.ui.copy({ text, ...(surface ? { surface } : {}) })).isCopied;
  } catch {
    // This version cannot copy.
    return false;
  }
}

/** Only the full-screen layout passes a terminal's clicks on. */
const takesClicks = (e) => e.surface !== 'terminal' || e.viewport?.isFullscreen === true;

/** `value` in a colour, copied with a click where there are clicks. */
function copyable($, e, { key, value, what }) {
  const { Button, Text } = $.ui.resolve(e);
  const shown = h(Text, { color: COLOR, bold: true, underline: true }, value);
  const onPress = async (press) => {
    const copied = await copyText($, value, press.surface);
    await $.ui.toast(copied ? `Code-XR: ${what} copied.` : `Code-XR: the ${what} could not be copied. Select it, all its lines.`);
  };
  return takesClicks(e) ? h(Button, { key, plain: true, label: value, onPress }, shown) : shown;
}

/** The row above the prompt with who waits and their codes; none when nobody does. */
export function showWaiting($, guests = []) {
  if (JSON.stringify(guests) === JSON.stringify(waiting)) {
    return;
  }
  waiting = guests;
  try {
    $.ui.invalidate('ui.render');
  } catch {
    // The status line says it too.
  }
}

export function registerLinks(on) {
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    if (!waiting.length || e.props.hasSurvey) {
      return next(e);
    }
    const { Box, Text } = $.ui.resolve(e);
    const how = takesClicks(e) ? 'Click the code to copy it.' : '/code-xr share copy code copies the last one.';
    return h(Box, { flexDirection: 'column' }, ...waiting.map(({ name, code }, index) => h(Box, { flexDirection: 'row', flexWrap: 'wrap', gap: 1 },
      h(Text, {}, `Code-XR: ${name} wants to enter. Their code:`),
      copyable($, e, { key: `code:${index}`, value: code, what: 'code' }),
      h(Text, { dimColor: true }, how))));
  }).catch((_$, e, next) => next(e));

  on('ui.render', { component: 'CommandOutput' }, ($, e, next) => {
    const { command, text, isErrored } = e.props;
    const lines = text.split('\n');
    if (command !== COMMAND || isErrored || !lines.some((line) => LINK.test(line) || CODE.test(line))) {
      return next(e);
    }
    const { Box, Text } = $.ui.resolve(e);
    const parts = [];
    let plain = [];
    const flush = () => {
      if (plain.length) {
        parts.push(h(Text, { dimColor: true }, plain.join('\n')));
        plain = [];
      }
    };
    lines.forEach((line, index) => {
      const [, before, code] = CODE.exec(line) ?? [];
      if (code) {
        flush();
        parts.push(h(Box, { flexDirection: 'row', flexWrap: 'wrap' }, h(Text, { dimColor: true }, before), copyable($, e, { key: `code:${index}`, value: code, what: 'code' })));
      } else if (LINK.test(line)) {
        flush();
        parts.push(copyable($, e, { key: `link:${index}`, value: line, what: 'link' }));
        if (takesClicks(e)) {
          parts.push(h(Text, { color: COLOR }, 'Click the link to copy it.'));
        }
      } else {
        plain.push(line);
      }
    });
    flush();
    return h(Box, { flexDirection: 'column', paddingLeft: 2 }, ...parts);
  }).catch((_$, e, next) => next(e));
}
