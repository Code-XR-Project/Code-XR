/**
 * What this side knows of a pty. The Rust core owns every one
 * (src-tauri/src/terminal.rs); src/sidecar/nativeTerminal.ts puts this
 * interface over the core's, so whoever runs a command does not care.
 */

/** A running pty: its output, its exit, and typing into it. */
export interface PtyProcess {
    readonly pid: number;
    onData(listener: (data: string) => void): unknown;
    onExit(listener: (event: { exitCode: number; signal?: number | undefined }) => void): unknown;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
}

export interface SpawnOptions {
    readonly name: string;
    readonly cols: number;
    readonly rows: number;
    readonly cwd: string;
    readonly env: Record<string, string>;
}

export type SpawnPty = (file: string, args: readonly string[], options: SpawnOptions) => PtyProcess | Promise<PtyProcess>;

export interface CommandHooks {
    onData?(data: string): void;
    onExit?(id: number, exitCode: number): void;
}

/** Variables the IDE's own process carries that a shell must not inherit. */
const STRIPPED_ENV = /^NODE_OPTIONS$/i;

/** The environment a shell starts with: the IDE's, minus NODE_OPTIONS, plus terminal capabilities. */
export function terminalEnvironment(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
        if (value !== undefined && !STRIPPED_ENV.test(key)) {
            result[key] = value;
        }
    }
    result['TERM'] = 'xterm-256color';
    result['COLORTERM'] = 'truecolor';
    result['TERM_PROGRAM'] = 'codexr';
    return result;
}
