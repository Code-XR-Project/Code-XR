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
    if (known && size >= known.offset) { return known; }
    const state: PeekState = { offset: 0, remainder: '', decoder: new StringDecoder('utf8'), parser: createParser(), prompt: '' };
    if (peeks.size >= MAX_PEEKS) { peeks.delete(peeks.keys().next().value as string); }
    peeks.set(file, state);
    return state;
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
    return { cwd: parser.cwd, prompt };
}
