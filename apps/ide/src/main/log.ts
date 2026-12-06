import type { OutputChannelId } from '../shared/output.ts';
import { formatLogLine, RotatingLogFile } from './logFile.ts';

/**
 * Main-process logging. Lines go to the terminal that started the IDE, to a
 * rotating file in the app's log folder once the sidecar opened it (#506,
 * logFile.ts: an installed IDE has no terminal) and, once the Output panel's
 * service is up (#174), to its channels. No telemetry, ever.
 */
const PREFIX = '[code-xr-ide]';

export type LogLevel = 'info' | 'warn' | 'error';
export type LogSink = (channel: OutputChannelId, level: LogLevel, message: string) => void;

let sink: LogSink | null = null;
let logFile: RotatingLogFile | null = null;

/** #174: where every line also goes (the Output panel); null detaches it. */
export function setLogSink(next: LogSink | null): void {
    sink = next;
}

/** #506: every line also goes to `<dir>/sidecar.log` (rotated); returns its path. */
export function startLogFile(dir: string): string {
    logFile?.close();
    logFile = new RotatingLogFile(dir);
    logFile.write(formatLogLine(new Date(), 'info', 'ide', `Code-XR IDE sidecar started (pid ${process.pid}, Node ${process.version}, ${process.platform}).`));
    return logFile.file;
}

function toFile(channel: OutputChannelId, level: LogLevel, message: string): void {
    logFile?.write(formatLogLine(new Date(), level, channel, message));
}

function describe(error: unknown): string {
    if (error === undefined || error === '') {
        return '';
    }
    return error instanceof Error ? `\n${error.stack ?? error.message}` : `\n${String(error)}`;
}

export interface Logger {
    info(message: string): void;
    warn(message: string): void;
    error(message: string, error?: unknown): void;
}

/** A logger whose lines go to one Output channel. */
export function channelLog(channel: OutputChannelId): Logger {
    return {
        info(message: string): void {
            console.log(`${PREFIX} ${message}`);
            toFile(channel, 'info', message);
            sink?.(channel, 'info', message);
        },
        warn(message: string): void {
            console.warn(`${PREFIX} ${message}`);
            toFile(channel, 'warn', message);
            sink?.(channel, 'warn', message);
        },
        error(message: string, error?: unknown): void {
            console.error(`${PREFIX} ${message}`, error ?? '');
            toFile(channel, 'error', `${message}${describe(error)}`);
            sink?.(channel, 'error', `${message}${describe(error)}`);
        },
    };
}

/** The IDE's own channel. */
export const log = channelLog('ide');
