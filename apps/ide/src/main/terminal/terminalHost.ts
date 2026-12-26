import type { WebContents } from '../host/desktop.ts';
import type { TerminalCreated } from '../../shared/api.ts';
import type { CommandRunner } from '../agents/tools/commandTool.ts';
import type { CommandHooks } from './pty.ts';

/**
 * The terminals this side starts (#137): tasks, an agent's login program and
 * an agent's commands. The terminal panel itself talks to the Rust core
 * (#485), which owns every pty; src/sidecar/nativeTerminal.ts implements this.
 */
export interface TerminalHost {
    /** Types into a terminal of this window. */
    input(contents: WebContents, id: number, data: string): void;
    kill(contents: WebContents, id: number): void;
    killAll(): Promise<void>;
    /** #176: a terminal of this window that runs one command line in `cwd`, with the default profile's shell. */
    runCommand(contents: WebContents, command: string, cwd: string, cols: unknown, rows: unknown, hooks: CommandHooks): Promise<TerminalCreated>;
    /** #297: a terminal of this window that runs one program directly (no shell), with `env` as its whole environment. */
    runProgram(contents: WebContents, program: { readonly file: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly name: string }, cwd: string, cols: unknown, rows: unknown, hooks: CommandHooks): Promise<TerminalCreated>;
    /** The default profile's shell, which task command lines are quoted for. */
    defaultShellPath(): Promise<string>;
    /** Runs agents' commands (epic #189, A9) with the default profile's shell. */
    readonly commandRunner: CommandRunner;
}
