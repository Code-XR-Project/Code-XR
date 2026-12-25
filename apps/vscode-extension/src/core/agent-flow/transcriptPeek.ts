/**
 * Peeking at agent transcripts for the session listings: each one's working
 * directory and title prompt, read incrementally. Plain Node (fs).
 */
import * as fs from 'fs';
import { StringDecoder } from 'string_decoder';
import { ClaudeCodeTranscriptParser } from './claudeCodeTranscript';
import type { CodexRolloutParser } from './codexRollout';

/** Bytes of a transcript read per listing to find its cwd / first prompt. */
const PEEK_BYTES = 64 * 1024;
/** A Claude Code transcript can hold its first typed prompt deeper (see peekTranscript): read up to this much per listing. */
export const CLAUDE_PEEK_BYTES = 2 * 1024 * 1024;

interface PeekState {
    offset: number;
    remainder: string;
    /** Holds the first bytes of a character the last read cut in two. */
    decoder: StringDecoder;
    parser: ClaudeCodeTranscriptParser | CodexRolloutParser;
    prompt: string;
}

/**
 * What the listing has read of each transcript so far. The title can sit far
 * from the top (a chat opened with a slash command whose tool results run to
 * megabytes before the first typed prompt), so each listing reads on from
 * where the last one stopped instead of from the start.
 */
const peeks = new Map<string, PeekState>();
const MAX_PEEKS = 200;
/** The working directories of the transcripts that are of other projects: all a listing needs of them (#1267). */
const elsewhere = new Map<string, string>();
const MAX_ELSEWHERE = 20_000;

/** What was used last stays: dropping the oldest one first would drop, with one file too many, each just before its turn. */
function remember<T>(cache: Map<string, T>, max: number, file: string, value: T): void {
    cache.delete(file);
    if (cache.size >= max) { cache.delete(cache.keys().next().value as string); }
    cache.set(file, value);
}

function isWholeJson(text: string): boolean {
    if (!text.trim()) { return false; }
    try { JSON.parse(text); return true; } catch { return false; }
}

function peekSettled(state: PeekState): boolean {
    return state.parser instanceof ClaudeCodeTranscriptParser ? state.parser.firstPrompt !== null : state.prompt !== '';
}

/** Reads the next bytes of a transcript into its peek state. */
function readPeekChunk(file: string, state: PeekState, size: number, maxBytes: number): string[] {
    const fd = fs.openSync(file, 'r');
    try {
        const buffer = Buffer.alloc(Math.min(maxBytes, size - state.offset));
        const read = fs.readSync(fd, buffer, 0, buffer.length, state.offset);
        state.offset += read;
        const lines = (state.remainder + state.decoder.write(buffer.subarray(0, read))).split('\n');
        state.remainder = lines.pop() ?? '';
        // A last line without its newline is read now if it is whole (it is JSON), else on the next listing.
        if (state.offset >= size && isWholeJson(state.remainder)) { lines.push(state.remainder); state.remainder = ''; }
        return lines;
    } finally {
        fs.closeSync(fd);
    }
}

function peekLines(state: PeekState, lines: string[]): void {
    for (const line of lines) {
        const start = state.parser.pushLine(line).find((event) => event.type === 'turn-start' && !!event.prompt);
        if (!state.prompt && start?.type === 'turn-start' && start.prompt) { state.prompt = start.prompt; }
        if (peekSettled(state)) { return; }
    }
}

/** The file's peek state; a fresh one when it is new or was truncated. */
function peekState(file: string, size: number, createParser: () => ClaudeCodeTranscriptParser | CodexRolloutParser): PeekState {
    const known = peeks.get(file);
    if (known && size >= known.offset) {
        remember(peeks, MAX_PEEKS, file, known);
        return known;
    }
    const state: PeekState = { offset: 0, remainder: '', decoder: new StringDecoder('utf8'), parser: createParser(), prompt: '' };
    remember(peeks, MAX_PEEKS, file, state);
    return state;
}

/** The folder a transcript is listed under; '' for a sub-agent's, which is no chat of any project. */
function chatFolder(parser: PeekState['parser']): string | null {
    return !(parser instanceof ClaudeCodeTranscriptParser) && parser.isSubagent ? '' : parser.cwd;
}

/** Peeks a transcript: its cwd and title prompt (the first typed prompt, else the first slash command). */
export function peekTranscript(file: string, createParser: () => ClaudeCodeTranscriptParser | CodexRolloutParser, maxBytes = PEEK_BYTES): { cwd: string | null; prompt: string } {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* vanished: whatever was read stays */ }
    const state = peekState(file, size, createParser);
    if (!peekSettled(state) && size > state.offset) {
        try {
            peekLines(state, readPeekChunk(file, state, size, maxBytes));
        } catch {
            // Locked or vanished for a moment: the next listing reads on.
        }
    }
    const parser = state.parser;
    const prompt = parser instanceof ClaudeCodeTranscriptParser ? (parser.firstPrompt ?? parser.firstCommand ?? '') : state.prompt;
    return { cwd: chatFolder(parser), prompt };
}

/** Codex puts its instructions in the first line, before the cwd: that line is read to its end. */
function peekToCwd(file: string, createParser: () => ClaudeCodeTranscriptParser | CodexRolloutParser): { cwd: string | null; prompt: string } {
    let peek = peekTranscript(file, createParser);
    for (let read = PEEK_BYTES; peek.cwd === null && read < CLAUDE_PEEK_BYTES && peeks.get(file)?.remainder; read *= 2) {
        peek = peekTranscript(file, createParser, read);
    }
    return peek;
}

/**
 * The same for a listing of one project: null when the transcript is of
 * another one (`accepts` says so of its cwd). Those are read no further than
 * their cwd, once, so any number of them can be asked about.
 */
export function peekOwnTranscript(
    file: string, createParser: () => ClaudeCodeTranscriptParser | CodexRolloutParser, accepts: (cwd: string | null) => boolean, maxBytes = PEEK_BYTES,
): { cwd: string | null; prompt: string } | null {
    const other = elsewhere.get(file);
    if (other !== undefined && !accepts(other)) { return null; }
    const peek = peekToCwd(file, createParser);
    if (!accepts(peek.cwd)) {
        if (peek.cwd !== null) {
            peeks.delete(file);
            remember(elsewhere, MAX_ELSEWHERE, file, peek.cwd);
        }
        return null;
    }
    return maxBytes > PEEK_BYTES ? peekTranscript(file, createParser, maxBytes) : peek;
}
