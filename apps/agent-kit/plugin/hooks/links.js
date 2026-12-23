// The links of a scene, easy to see and to copy (#1197): part of launcher.js's
// hooks module, so no Node here.
//
// The server prints each link to send on a line of its own. Here that line gets
// a colour, and in Claude Code's full-screen layout, the only one that gives a
// click to Claude Code, a click copies the link: all of it, also when the
// terminal is so narrow that it takes two lines. Elsewhere /code-xr share copy
// copies it. A Claude Code that cannot draw this prints the text as it came.

const COMMAND = 'code-xr:code-xr';
const LINK = /^https?:\/\/\S+$/;
const COLOR = 'suggestion';

/** Puts `url` on the clipboard; whether it got there. */
export async function copyLink($, url, surface) {
  try {
    return (await $.ui.copy({ text: url, ...(surface ? { surface } : {}) })).isCopied;
  } catch {
    // This version cannot copy.
    return false;
  }
}

async function copyClicked($, url, surface) {
  const copied = await copyLink($, url, surface);
  await $.ui.toast(copied ? 'Code-XR: link copied.' : 'Code-XR: the link could not be copied. Select it, and copy both lines if it takes two.');
}

export function registerLinks(on) {
  on('ui.render', { component: 'CommandOutput' }, ($, e, next) => {
    const { command, text, isErrored } = e.props;
    const lines = text.split('\n');
    if (command !== COMMAND || isErrored || !lines.some((line) => LINK.test(line))) {
      return next(e);
    }
    const { Box, Button, Text } = $.ui.resolve(e);
    const clicks = e.surface !== 'terminal' || e.viewport?.isFullscreen === true;
    const parts = [];
    let plain = [];
    const flush = () => {
      if (plain.length) {
        parts.push(h(Text, { dimColor: true }, plain.join('\n')));
        plain = [];
      }
    };
    lines.forEach((line, index) => {
      if (!LINK.test(line)) {
        plain.push(line);
        return;
      }
      flush();
      const shown = h(Text, { color: COLOR, bold: true, underline: true }, line);
      parts.push(clicks
        ? h(Button, { key: `link:${index}`, plain: true, label: line, onPress: (press) => copyClicked($, line, press.surface) }, shown)
        : shown);
      if (clicks) {
        parts.push(h(Text, { color: COLOR }, 'Click the link to copy it.'));
      }
    });
    flush();
    return h(Box, { flexDirection: 'column', paddingLeft: 2 }, ...parts);
  }).catch((_$, e, next) => next(e));
}
