// A Claude Code chat in the IDE that calls MCP servers (#601, #604, #609, #611):
// the IDE seeds the chat with its own `code-xr` server (AF10); `github` and
// `claude-in-chrome` are the person's own servers, seen first when the agent
// calls them. A background sub-agent reads the same file as the main agent
// at the same time (two UFOs over one roof, #609) and calls a server of its own.
import * as acp from './acpWire.mjs';

export const SEEDED = ['code-xr'];

/**
 * @param {import('../../lib/project.mjs').DemoProject} project
 */
export function mcpSession(project) {
    const abs = (rel) => project.abs(rel);
    const api = project.read('web/src/api.ts');
    const reports = project.read('backend/services/reports.py');
    // An existing function gets an empty-input check: the building opens as an accordion (#412).
    const fnHead = 'def report_section_3(rows, options):\n    """Section 3 of the monthly report."""\n';
    const line = reports.slice(0, reports.indexOf(fnHead)).split('\n').length;
    const entries = [
        ...acp.user('Look at issue 12 on GitHub, check the web client in the browser and open a PR with the fix.'),
        ...acp.mcp('mcp-status', 'code-xr', 'get_analysis_status', {}, '{"ready":true,"modes":["classic","functions"]}'),
        ...acp.mcp('mcp-issue', 'github', 'get_issue', { owner: 'demo', repo: 'library', issue_number: 12 }, '#12 The book list does not refresh after a loan'),
        ...acp.read('read-reports', abs('backend/services/reports.py'), project.read('backend/services/reports.py')),
        ...acp.agentStart('agent-web', 'Check the web client', 'Open the web client in the browser and read web/src/api.ts.', { background: true }),
        ...acp.read('web-read-api', abs('web/src/api.ts'), api, { parent: 'agent-web' }),
        ...acp.read('read-api', abs('web/src/api.ts'), api),
        ...acp.mcp('web-navigate', 'claude-in-chrome', 'navigate', { url: 'http://localhost:5173' }, 'Navigated to http://localhost:5173', { parent: 'agent-web' }),
        ...acp.mcp('mcp-hotspots', 'code-xr', 'get_hotspots', { limit: 5 }, '[{"path":"backend/services/reports.py"}]'),
        // The sub-agent looks at reports.py while the main agent edits a function in it (#609 over an open accordion).
        ...acp.read('web-read-reports', abs('backend/services/reports.py'), reports, { parent: 'agent-web' }),
        ...acp.edit('edit-reports-fn', abs('backend/services/reports.py'), 'backend/services/reports.py', fnHead, `${fnHead}    if not rows:\n        return []\n`, line),
        // The sub-agent still has work after it (it stays out, over reports.py, during the edit).
        ...acp.glob('web-glob', 'web/**/*.ts', [abs('web/src/api.ts'), abs('web/src/board.ts')], { parent: 'agent-web' }),
        ...acp.agentEnd('agent-web', 'The list is fetched once; there is no refresh after a loan.'),
        ...acp.mcp('mcp-pr', 'github', 'create_pull_request', { title: 'Refresh the book list after a loan' }, 'Created pull request #13'),
        ...acp.message('Opened PR #13.'),
        ...acp.turnEnd(),
    ];
    return {
        entries,
        // What a person expects, from the calls above: servers in first-seen order, calls per server.
        expected: {
            servers: ['code-xr', 'github', 'claude-in-chrome'],
            calls: { 'code-xr': 2, github: 2, 'claude-in-chrome': 1 },
            firstCall: { 'code-xr': null, github: 'mcp-issue', 'claude-in-chrome': 'web-navigate' },
        },
    };
}
