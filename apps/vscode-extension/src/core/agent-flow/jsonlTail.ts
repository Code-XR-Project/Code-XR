import * as fs from 'fs';
import { StringDecoder } from 'string_decoder';

/** What reads the lines of a transcript: events (Agent Flow) or messages (the chat panel). */
export interface LineReader<T> {
    pushLine(line: string): T[];
}

/** Adds what was read to the rest. A long chat has more than "push(...)" can take: each one is an argument. */
export function append<T>(all: T[], more: readonly T[]): void {
    for (const one of more) { all.push(one); }
}

/** How much one call reads: more would keep the process busy, and over 512 MB is not even a text for Node (#1266). */
const READ_BYTES = 8 * 1024 * 1024;

/**
 * Reads a JSONL file whole (or only its last `lastBytes`), then only what is
 * appended. A very long one takes several calls: `hasMore` says so.
 */
export class JsonlTail<T> {
    private offset = 0;
    private remainder = '';
    /** Holds the first bytes of a character the last read cut in two. */
    private decoder = new StringDecoder('utf8');
    private started = false;
    private readonly file: string;
    private readonly parser: LineReader<T>;
    private readonly lastBytes: number;
    private more = false;

    // Plain assignments (no parameter properties): the IDE loads core with Node's type stripping.
    constructor(file: string, parser: LineReader<T>, lastBytes = Number.POSITIVE_INFINITY) {
        this.file = file;
        this.parser = parser;
        this.lastBytes = lastBytes;
    }

    /** The last call left something to read. */
    public get hasMore(): boolean { return this.more; }

    /** The file is shorter than what was read of it: another one took its place. */
    public isRewritten(): boolean {
        try { return fs.statSync(this.file).size < this.offset; } catch { return false; }
    }

    public read(maxBytes = READ_BYTES): T[] {
        const read: T[] = [];
        this.more = false;
        try {
            const size = fs.statSync(this.file).size;
            if (size < this.offset) { this.offset = 0; this.remainder = ''; this.decoder = new StringDecoder('utf8'); } // truncated / rewritten
            if (size === this.offset) { return read; }
            const skipped = !this.started && size > this.lastBytes;
            if (skipped) { this.offset = size - this.lastBytes; }
            const fd = fs.openSync(this.file, 'r');
            try {
                const buffer = Buffer.alloc(Math.min(size - this.offset, maxBytes));
                const bytes = fs.readSync(fd, buffer, 0, buffer.length, this.offset);
                this.offset += bytes;
                this.more = bytes > 0 && this.offset < size;
                this.started = true;
                const lines = (this.remainder + this.decoder.write(buffer.subarray(0, bytes))).split('\n');
                this.remainder = lines.pop() ?? '';
                // It starts in the middle of a line.
                if (skipped) { lines.shift(); }
                for (const line of lines) { append(read, this.parser.pushLine(line)); }
            } finally {
                fs.closeSync(fd);
            }
        } catch {
            // The file vanished or is locked for a moment: try again on the next tick.
        }
        return read;
    }
}
