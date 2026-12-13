/**
 * #1005: "Code-XR: Ask This File..." as it crosses the IPC boundary. The
 * answer is the shared core's (`@codexr/core/agent-context/building-talk`,
 * the same the XR scene's speech bubble and VS Code use), made in the main
 * process from the window's analysis and the file's Git log; the renderer
 * shows it in an "Ask" tab with follow-up questions.
 */

export type AskFileLang = 'en' | 'es';

export interface AskFileTurn {
    readonly question: string;
    readonly answer: string;
}

export interface AskFileRequest {
    readonly question: string;
    readonly lang: AskFileLang;
    /** The person turned on "Use my AI" in the tab (its own consent). */
    readonly ai: boolean;
    /** Up to three earlier questions to the same file, for follow-ups. */
    readonly turns: readonly AskFileTurn[];
}

export interface AskFileFact {
    readonly id: string;
    readonly topic: string;
    readonly text: string;
}

export type AskFileResult =
    | {
        readonly ok: true;
        /** The file, relative to the analysed folder. */
        readonly path: string;
        readonly name: string;
        readonly answer: string;
        readonly source: 'local' | 'ai';
        /** "Local answer, composed from the facts (no network)." / the AI and why it was not used. */
        readonly sourceLine: string;
        /** The facts the answer cites, then the rest. */
        readonly cited: readonly AskFileFact[];
        readonly otherFacts: readonly AskFileFact[];
        readonly missing: readonly string[];
        readonly suggestions: readonly string[];
    }
    | { readonly ok: false; readonly reason: 'no-analysis' | 'unknown-file' | 'failed'; readonly detail: string };

export const ASK_FILE_TAB_PREFIX = 'ask-file:';
export const MAX_ASK_QUESTION_CHARS = 300;

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');

/** Validates a request that came over IPC; null when it is not usable. */
export function toAskFileRequest(value: unknown): AskFileRequest | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const raw = value as Record<string, unknown>;
    const question = clip(raw['question'], MAX_ASK_QUESTION_CHARS);
    if (!question) {
        return null;
    }
    const turns = (Array.isArray(raw['turns']) ? raw['turns'] : []).slice(-3)
        .map((turn): AskFileTurn | null => (turn && typeof turn === 'object'
            ? { question: clip((turn as Record<string, unknown>)['question'], MAX_ASK_QUESTION_CHARS), answer: clip((turn as Record<string, unknown>)['answer'], 800) }
            : null))
        .filter((turn): turn is AskFileTurn => !!turn && !!turn.question && !!turn.answer);
    return { question, lang: raw['lang'] === 'es' ? 'es' : 'en', ai: raw['ai'] === true, turns };
}
