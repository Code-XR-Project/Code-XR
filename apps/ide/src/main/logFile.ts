import fs from 'node:fs';
import path from 'node:path';

/**
 * #506: the sidecar's log on disk, for an installed IDE that has no terminal
 * to print to. Lines go to `<dir>/sidecar.log`; once it would pass
 * `maxBytes`, it becomes `sidecar.1.log` (the one before is dropped) and a
 * new file starts, so the folder never holds more than `files` x `maxBytes`.
 * Writes are synchronous, so the last lines before a crash are on disk; any
 * error turns the file off for good (logging never fails the IDE).
 */
export const LOG_FILE_NAME = 'sidecar.log';
export const LOG_MAX_BYTES = 2 * 1024 * 1024;
export const LOG_FILES = 2;

export interface RotatingLogOptions {
    maxBytes?: number;
    /** How many files are kept, the current one included (at least 1). */
    files?: number;
}

/** `sidecar.log`, `sidecar.1.log`, `sidecar.2.log`… */
export function rotatedName(name: string, index: number): string {
    if (index === 0) {
        return name;
    }
    const extension = path.extname(name);
    return `${name.slice(0, name.length - extension.length)}.${index}${extension}`;
}

export class RotatingLogFile {
    readonly dir: string;
    readonly file: string;
    private readonly maxBytes: number;
    private readonly files: number;
    private fd: number | null = null;
    private size = 0;
    private failed = false;

    constructor(dir: string, name = LOG_FILE_NAME, options: RotatingLogOptions = {}) {
        this.dir = dir;
        this.file = path.join(dir, name);
        this.maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
        this.files = Math.max(1, options.files ?? LOG_FILES);
    }

    /** Appends one line (a newline is added); false once the file is off. */
    write(line: string): boolean {
        if (this.failed) {
            return false;
        }
        try {
            const bytes = Buffer.from(`${line}\n`, 'utf8');
            if (this.fd === null) {
                this.open();
            }
            if (this.size > 0 && this.size + bytes.length > this.maxBytes) {
                this.rotate();
            }
            fs.writeSync(this.fd as number, bytes);
            this.size += bytes.length;
            return true;
        } catch {
            this.failed = true;
            this.close();
            return false;
        }
    }

    close(): void {
        if (this.fd !== null) {
            try {
                fs.closeSync(this.fd);
            } catch {
                // Already gone.
            }
            this.fd = null;
        }
    }

    private open(): void {
        fs.mkdirSync(this.dir, { recursive: true });
        this.fd = fs.openSync(this.file, 'a');
        this.size = fs.fstatSync(this.fd).size;
    }

    private rotate(): void {
        this.close();
        const name = path.basename(this.file);
        // The oldest is dropped, each other moves one up (renaming over a file works on Windows too).
        fs.rmSync(path.join(this.dir, rotatedName(name, this.files - 1)), { force: true });
        for (let index = this.files - 2; index >= 0; index -= 1) {
            const from = path.join(this.dir, rotatedName(name, index));
            if (fs.existsSync(from)) {
                fs.renameSync(from, path.join(this.dir, rotatedName(name, index + 1)));
            }
        }
        this.open();
    }
}

/** One log line: time, level, channel, message. */
export function formatLogLine(time: Date, level: string, channel: string, message: string): string {
    return `${time.toISOString()} ${level.toUpperCase().padEnd(5)} [${channel}] ${message}`;
}
