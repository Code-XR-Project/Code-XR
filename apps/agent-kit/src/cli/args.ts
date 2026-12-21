import * as path from 'node:path';

/**
 * The `codexr` command line (#1102). Pure: `parseCommandLine` turns argv
 * into a command and its options, or an error to print with the usage.
 */

export type CommandName = 'analyze' | 'serve' | 'setup' | 'status' | 'open' | 'stop' | 'export' | 'clean-chats' | 'mcp' | 'help' | 'version';

export interface CommandLine {
    readonly command: CommandName;
    /** The project folder (absolute). */
    readonly root: string;
    /** The folder to analyse inside it (absolute); the project when not given. */
    readonly target: string | null;
    readonly depth: 'deep' | 'quick';
    readonly open: boolean;
    readonly yes: boolean;
    readonly lan: boolean;
    readonly json: boolean;
    readonly verbose: boolean;
    /** `codexr mcp --read-only`: only the read tools and the city, no action tools. */
    readonly readOnly: boolean;
    /** `codexr mcp --launcher`: also the tool the Claude Code plugin's hooks answer /code-xr with (#1144). */
    readonly launcher: boolean;
    /** `--agent-flow` (or `--follow`): open the scene in Agent Flow (#1124). */
    readonly agentFlow: boolean;
    /** `--follow <session>`: which agent session Agent Flow follows; null means the current one. */
    readonly follow: string | null;
    /** `codexr stop --hook`: run as a Claude Code SessionEnd hook (reads the hook's JSON on stdin; stops only that session's scene). */
    readonly hook: boolean;
    /** `codexr export --out <folder>`: where the exported scene goes (absolute); null for a dated folder in `~/codexr-exports`. */
    readonly out: string | null;
}

export const USAGE = `Code-XR Agent Kit: the Code-XR analysis from a terminal or an AI agent, without VS Code or the IDE.

Usage:
  codexr analyze [folder]   Analyse the project (or one folder), serve its XR city and open it in the browser.
                            Keeps serving until Ctrl+C. Options: --quick, --no-open, --lan, --yes
                            --agent-flow opens it in Agent Flow, following the current agent session live
                            (in Claude Code its own session; else the newest live one of the project);
                            --follow <session> follows another: claude-code, codex, newest, or a session id.
  codexr serve [folder]     Same as analyze --no-open (for .claude/launch.json and other preview panes).
  codexr setup              Create the Code-XR Python environment (asks first; --yes to agree in advance).
  codexr status             Python environment and the scene served for this project, if any. --json
  codexr open               Open the scene another codexr process serves for this project.
  codexr stop               Stop the scene another codexr process serves for this project (its servers too).
                            --hook: as a Claude Code SessionEnd hook, only the ending session's scene.
  codexr export [folder]    Analyse the project (or one folder) and save its scene as a folder that opens without
                            Code-XR (city and dependency graph). --out <folder> says where; default ~/codexr-exports.
  codexr clean-chats        Delete this project's Claude Code chats (their transcripts), except live ones and
                            the chat running it. Says how many and asks first; --yes to agree in advance.
  codexr mcp                MCP server over stdio for agents (Claude Code, Claude Desktop, Codex, Gemini…).
                            --read-only leaves out the tools that start analyses and open the browser.

Common options:
  --root <folder>   The project (default: CLAUDE_PROJECT_DIR, else the current folder).
  --verbose         Print the core's log on stderr (it always goes to codexr.log in the project storage).

Environment: CODEXR_HOME (storage, default ~/.codexr), CODEXR_INSTALL_ROOT, CODEXR_NO_BROWSER=1.`;

const isInside = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

const COMMANDS: readonly CommandName[] = ['analyze', 'serve', 'setup', 'status', 'open', 'stop', 'export', 'clean-chats', 'mcp', 'help', 'version'];

export function parseCommandLine(argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv = {}): CommandLine | { error: string } {
    const args = [...argv];
    let command: CommandName = 'help';
    if (args[0] === '--help' || args[0] === '-h') {
        args.shift();
    } else if (args[0] === '--version' || args[0] === '-v') {
        args.shift();
        command = 'version';
    } else if (args[0] !== undefined) {
        const first = args.shift() as string;
        if (!(COMMANDS as readonly string[]).includes(first)) {
            return { error: `Unknown command: ${first}` };
        }
        command = first as CommandName;
    }
    let root: string | null = null;
    let target: string | null = null;
    let follow: string | null = null;
    let out: string | null = null;
    const flags = new Set<string>();
    while (args.length) {
        const arg = args.shift() as string;
        if (arg === '--root') {
            const value = args.shift();
            if (!value) {
                return { error: '--root needs a folder.' };
            }
            root = path.resolve(cwd, value);
        } else if (arg === '--out') {
            const value = args.shift();
            if (!value || value.startsWith('--')) {
                return { error: '--out needs a folder.' };
            }
            out = path.resolve(cwd, value);
        } else if (arg === '--follow') {
            const value = args.shift();
            if (!value || value.startsWith('--')) {
                return { error: '--follow needs a session: current, claude-code, codex, newest or a session id.' };
            }
            follow = value;
        } else if (arg.startsWith('--')) {
            const known = ['--quick', '--deep', '--no-open', '--yes', '--lan', '--json', '--verbose', '--read-only', '--launcher', '--agent-flow', '--hook'];
            if (!known.includes(arg)) {
                return { error: `Unknown option: ${arg}` };
            }
            flags.add(arg);
        } else if (target === null && (command === 'analyze' || command === 'serve' || command === 'export')) {
            target = path.resolve(cwd, arg);
        } else {
            return { error: `Unexpected argument: ${arg}` };
        }
    }
    if (flags.has('--hook') && command !== 'stop') {
        return { error: '--hook goes with stop.' };
    }
    if (out !== null && command !== 'export') {
        return { error: '--out goes with export.' };
    }
    if (flags.has('--launcher') && command !== 'mcp') {
        return { error: '--launcher goes with mcp.' };
    }
    if ((flags.has('--agent-flow') || follow !== null) && command !== 'analyze' && command !== 'serve') {
        return { error: '--agent-flow and --follow go with analyze or serve.' };
    }
    const defaultRoot = env['CLAUDE_PROJECT_DIR'] ? path.resolve(env['CLAUDE_PROJECT_DIR']) : path.resolve(cwd);
    // A folder outside the default project is a project of its own (`codexr analyze ~/other`).
    const projectRoot = root ?? (target && !isInside(defaultRoot, target) ? target : defaultRoot);
    return {
        command,
        root: projectRoot,
        target,
        depth: flags.has('--quick') ? 'quick' : 'deep',
        open: command === 'analyze' && !flags.has('--no-open') && env['CODEXR_NO_BROWSER'] !== '1',
        yes: flags.has('--yes'),
        lan: flags.has('--lan'),
        json: flags.has('--json'),
        verbose: flags.has('--verbose'),
        readOnly: flags.has('--read-only'),
        launcher: flags.has('--launcher'),
        agentFlow: flags.has('--agent-flow') || follow !== null,
        follow,
        hook: flags.has('--hook'),
        out,
    };
}
