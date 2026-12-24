import * as fs from 'fs';
import { StringDecoder } from 'string_decoder';

/** What reads the lines of a transcript: events (Agent Flow) or messages (the chat panel). */
export interface LineReader<T> {
    pushLine(line: string): T[];
}

/** Reads a JSONL file whole (or only its last `lastBytes`), then only what is appended. */
export class JsonlTail<T> {
    private offset = 0;
    private remainder = '';
    /** Holds the first bytes of a character the last read cut in two. */
    private decoder = new StringDecoder('utf8');
    private started = false;
    private readonly file: string;
    private readonly parser: LineReader<T>;
    private readonly lastBytes: number;

    // Plain assignments (no parameter properties): the IDE loads core with Node's type stripping.
    constructor(file: string, parser: LineReader<T>, lastBytes = Number.POSITIVE_INFINITY) {
        this.file = file;
        this.parser = parser;
        this.lastBytes = lastBytes;
    }

    public read(): T[] {
        const read: T[] = [];
        try {
            const size = fs.statSync(this.file).size;
            if (size < this.offset) { this.offset = 0; this.remainder = ''; this.decoder = new StringDecoder('utf8'); } // truncated / rewritten
            if (size === this.offset) { return read; }
            const skipped = !this.started && size > this.lastBytes;
            if (skipped) { this.offset = size - this.lastBytes; }
            const fd = fs.openSync(this.file, 'r');
            try {
                const buffer = Buffer.alloc(size - this.offset);
                fs.readSync(fd, buffer, 0, buffer.length, this.offset);
                this.offset = size;
                this.started = true;
                const lines = (this.remainder + this.decoder.write(buffer)).split('\n');
                this.remainder = lines.pop() ?? '';
                // It starts in the middle of a line.
                if (skipped) { lines.shift(); }
                for (const line of lines) { read.push(...this.parser.pushLine(line)); }
            } finally {
                fs.closeSync(fd);
            }
        } catch {
            // The file vanished or is locked for a moment: try again on the next tick.
        }
        return read;
    }
}
