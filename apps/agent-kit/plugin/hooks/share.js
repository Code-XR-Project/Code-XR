// Who wants to enter a shared scene (#1166), told to the person while they do
// something else: part of launcher.js's hooks module, so no Node here.
//
// While the scene is shared, one call to the plugin's server stays open and
// comes back when somebody asks to enter, comes in or leaves. A notice and the
// status line show it; the six-digit code in them lets that person in, so
// nothing of this goes to Claude. Claude Code versions without mods do not run
// this file: there /code-xr share again lists who waits.

import { showWaiting } from './links.js';
import { connect, tellServer } from './server.js';

const WAIT_MS = 20000;
const RETRY_MS = 3000;
const MAX_ERRORS = 5;
/** Long enough to read a code out to somebody. */
const NOTICE_MS = 30000;

let watching = false;

async function news($, waitMs) {
  const { server } = await connect($);
  const result = server && await tellServer($, server, { event: 'share', wait_ms: waitMs });
  if (!result || result.isError) {
    throw new Error('no answer');
  }
  // An older server answers {}: nothing is shared.
  return JSON.parse(result.content.map((block) => block.text ?? '').join('') || '{}');
}

/** Follows a shared scene until it is not shared any more. Does nothing when none is. */
export async function watchShare($) {
  if (watching) {
    return;
  }
  watching = true;
  let shown = false;
  let errors = 0;
  // The first answer comes at once: is anything shared at all?
  let waitMs = 0;
  try {
    for (;;) {
      let answer;
      try {
        answer = await news($, waitMs);
        errors = 0;
      } catch {
        errors += 1;
        if (errors > MAX_ERRORS) {
          return;
        }
        await $.clock.sleep(RETRY_MS);
        continue;
      }
      if (answer.superseded) {
        // This module was loaded again: the new one shows the status now.
        shown = false;
        return;
      }
      for (const notice of answer.notices ?? []) {
        // No `key`: Claude Code drops a toast that has one, unless it is a line of the bar.
        await $.ui.toast(notice, { timeoutMs: NOTICE_MS });
      }
      if (!answer.active) {
        return;
      }
      await $.ui.status(answer.status);
      showWaiting($, answer.waiting);
      shown = true;
      waitMs = WAIT_MS;
    }
  } catch {
    // Nowhere to show it: /code-xr share tells the same.
  } finally {
    watching = false;
    if (shown) {
      showWaiting($, []);
      await $.ui.status(undefined);
    }
  }
}
