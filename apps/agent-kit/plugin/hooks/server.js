// The plugin's own MCP server, which does the work of every command.

const SERVER = 'plugin:code-xr:code-xr';
const TOOL = 'run_command';
/** For what nobody typed: a server older than this file must fail on it, not open the scene (#1162). */
const EVENT_TOOL = 'plugin_event';
/** The server may still be starting when /code-xr is the first thing typed. */
const CONNECT_TRIES = 20;
const CONNECT_WAIT_MS = 500;

/** `isOver` stops waiting for a session that ended meanwhile. */
export async function connect($, tries = CONNECT_TRIES, isOver = () => false) {
  let problem = '';
  for (let left = tries; left > 0 && !isOver(); left--) {
    const connection = await $.mcp.connect('code-xr');
    if (connection.isConnected) {
      return { server: connection.server ?? SERVER };
    }
    problem = connection.message ?? connection.reason ?? '';
    if (left > 1) {
      await $.clock.sleep(CONNECT_WAIT_MS);
    }
  }
  return { problem };
}

/** The text of what a tool answered. */
export const textOf = (result) => result.content.map((block) => block.text ?? '').join('');

/** Runs what the person typed after /code-xr. */
export async function callServer($, server, input) {
  return $.mcp.call(server, TOOL, input, { asApp: true });
}

/** Tells or asks the server something nobody typed (`event`): never run_command. */
export async function tellServer($, server, input) {
  return $.mcp.call(server, EVENT_TOOL, input, { asApp: true });
}
