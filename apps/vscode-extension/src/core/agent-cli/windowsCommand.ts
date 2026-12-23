/**
 * Starting a command line tool on Windows. npx, npm, uvx, claude… are `.cmd`
 * scripts there, which Node only starts through cmd.exe, and Node's own
 * `shell: true` joins the command and its arguments with bare spaces: a path
 * or an argument with a space falls apart. Shared by the extension, the
 * Code-XR IDE and the agent processes it runs.
 */

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

export interface ProcessInvocation {
    readonly file: string;
    readonly args: readonly string[];
    /** For `windowsVerbatimArguments`: the arguments are already written for cmd.exe. */
    readonly verbatim: boolean;
}

/**
 * How to start `command` without a shell, except on Windows for anything but
 * an .exe, whose line is escaped for cmd.exe the way cross-spawn does.
 */
export function processInvocation(command: string, args: readonly string[], platform: NodeJS.Platform = process.platform): ProcessInvocation {
    if (platform !== 'win32' || /\.exe$/i.test(command)) {
        return { file: command, args, verbatim: false };
    }
    const line = [command.replace(CMD_META, '^$1'), ...args.map(quoteForCmd)].join(' ');
    return { file: process.env['ComSpec'] ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

/** One argument for cmd.exe: quoted for the C runtime, then every metacharacter (quotes included) caret-escaped for cmd. */
export function quoteForCmd(arg: string): string {
    const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
    return quoted.replace(CMD_META, '^$1');
}
