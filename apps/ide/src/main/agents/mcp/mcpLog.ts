/**
 * The recent log of one MCP server (#710): what its process wrote to stderr
 * and the IDE's own notes (started, connected, failed, exited), bounded by
 * lines and by characters so a chatty server cannot grow the IDE's memory.
 * Kept in memory only, for the life of the IDE: a restart starts it afresh.
 */

export const MCP_LOG_MAX_LINES = 200;
export const MCP_LOG_MAX_CHARS = 32 * 1024;
/** A single line longer than this is cut (minified JSON on stderr...). */
const MAX_LINE_CHARS = 2000;

export class McpLog {
    private readonly lines: string[] = [];
    private chars = 0;
    private partial = '';
    private dropped = false;
    private readonly maxLines: number;
    private readonly maxChars: number;

    constructor(maxLines = MCP_LOG_MAX_LINES, maxChars = MCP_LOG_MAX_CHARS) {
        this.maxLines = maxLines;
        this.maxChars = maxChars;
    }

    /** Raw stderr output: split into lines, the last one kept open until its newline arrives. */
    write(chunk: string): void {
        const text = this.partial + chunk.replace(/\r\n?/g, '\n');
        const parts = text.split('\n');
        this.partial = (parts.pop() ?? '').slice(-MAX_LINE_CHARS);
        for (const line of parts) {
            this.push(line);
        }
    }

    /** One note from the IDE, time-stamped: "[12:04:31] Connected: 12 tools". */
    note(text: string, at: Date = new Date()): void {
        this.flushPartial();
        this.push(`[${at.toTimeString().slice(0, 8)}] ${text}`);
    }

    get truncated(): boolean {
        return this.dropped;
    }

    get lineCount(): number {
        return this.lines.length + (this.partial ? 1 : 0);
    }

    text(): string {
        return [...this.lines, ...(this.partial ? [this.partial] : [])].join('\n');
    }

    /** The last stderr lines (not the IDE's notes), for an error message. */
    tail(count: number): string[] {
        return [...this.lines, ...(this.partial ? [this.partial] : [])].filter((line) => !/^\[\d\d:\d\d:\d\d\] /.test(line) && line.trim()).slice(-count);
    }

    clear(): void {
        this.lines.length = 0;
        this.chars = 0;
        this.partial = '';
        this.dropped = false;
    }

    private flushPartial(): void {
        if (this.partial) {
            this.push(this.partial);
            this.partial = '';
        }
    }

    private push(raw: string): void {
        const line = raw.length > MAX_LINE_CHARS ? `${raw.slice(0, MAX_LINE_CHARS)} [cut]` : raw;
        this.lines.push(line);
        this.chars += line.length + 1;
        while (this.lines.length > this.maxLines || (this.chars > this.maxChars && this.lines.length > 1)) {
            this.chars -= (this.lines.shift() ?? '').length + 1;
            this.dropped = true;
        }
    }
}
