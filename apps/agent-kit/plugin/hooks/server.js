// The plugin's own MCP server, which does the work of every command.

const SERVER = 'plugin:code-xr:code-xr';
const TOOL = 'run_command';
/** The server may still be starting when /code-xr is the first thing typed. */
const CONNECT_TRIES = 20;
const CONNECT_WAIT_MS = 500;

export async function connect($, tries = CONNECT_TRIES) {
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

export async function callServer($, server, input) {
  return $.mcp.call(server, TOOL, input, { asApp: true });
}
