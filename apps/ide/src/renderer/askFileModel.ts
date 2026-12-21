import { SUGGESTED_QUESTIONS, TALK_INTENTS } from '@codexr/core/agent-context/building-talk/questionIntent';
import { ASK_FILE_TAB_PREFIX, type AskFileLang, type AskFileResult, type AskFileTurn } from '../shared/askFile.ts';

/**
 * #1005: the "Ask" tab's model, without DOM (unit-tested in Node): the tab id
 * of a file, the suggested questions, the conversation and the follow-up
 * context sent with the next question, and the tab's own AI consent.
 */

/** Where the tab's "Use my AI" consent is remembered (the renderer's localStorage); the XR scene keeps its own. */
export const ASK_FILE_AI_KEY = 'codexr:askFile:ai';

export const askFileTabId = (path: string): string => `${ASK_FILE_TAB_PREFIX}${path}`;

/** The workspace path of an "Ask" tab id, or null for any other tab. */
export function pathOfAskFileTab(id: string): string | null {
    return id.startsWith(ASK_FILE_TAB_PREFIX) && id.length > ASK_FILE_TAB_PREFIX.length ? id.slice(ASK_FILE_TAB_PREFIX.length) : null;
}

/** The answers' language: Spanish when the IDE speaks Spanish, else English. */
export const askFileLang = (locale: string): AskFileLang => (/^es\b/i.test(locale) ? 'es' : 'en');

/** The questions offered before the first answer (every intent but size, in the core's order). */
export function askFileSuggestions(lang: AskFileLang): string[] {
    return TALK_INTENTS.filter((intent) => intent !== 'size').map((intent) => SUGGESTED_QUESTIONS[lang][intent]);
}

export interface AskFileEntry {
    readonly question: string;
    /** Null while the answer is on its way. */
    readonly result: AskFileResult | null;
}

/** One file's conversation in its tab. */
export class AskFileConversation {
    private readonly list: AskFileEntry[] = [];

    entries(): readonly AskFileEntry[] {
        return this.list;
    }

    /** Starts a question; returns its index. */
    ask(question: string): number {
        this.list.push({ question, result: null });
        return this.list.length - 1;
    }

    answer(index: number, result: AskFileResult): void {
        const entry = this.list[index];
        if (entry) {
            this.list[index] = { question: entry.question, result };
        }
    }

    pending(): boolean {
        return this.list.some((entry) => entry.result === null);
    }

    /** The last three answered questions, the follow-up context of the next one. */
    turns(): AskFileTurn[] {
        return this.list
            .flatMap((entry) => (entry.result?.ok ? [{ question: entry.question, answer: entry.result.answer }] : []))
            .slice(-3);
    }

    /** What to offer next: the last answer's suggestions, else the starting set. */
    suggestions(lang: AskFileLang): string[] {
        for (let index = this.list.length - 1; index >= 0; index -= 1) {
            const result = this.list[index]?.result;
            if (result?.ok && result.suggestions.length > 0) {
                return [...result.suggestions];
            }
        }
        return askFileSuggestions(lang).slice(0, 4);
    }
}
