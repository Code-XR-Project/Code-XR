import { findMatches, normalizeQuery, textMatches, type TextRange } from '@codexr/core/agent-transcript/transcriptSearch';
import type { ChatSearchHitView, ChatSearchResult, ProjectSessions } from '../../shared/agentSession.ts';
import { errorText } from '../../shared/errorText.ts';

/**
 * #538 (O35): the Chats view's search. Titles (and agent and project names)
 * filter at once in the page, with `core/agent-transcript`'s matching; the
 * transcripts are searched in main (`AgentSessionsApi.searchChats`), debounced,
 * and an answer that a newer query overtook is dropped. No DOM.
 */

/** What a chat row shows for the current query. */
export interface SessionMatch {
    readonly titleRanges: readonly TextRange[];
    readonly snippet: ChatSearchHitView['snippet'];
}

export interface SearchedProjects {
    readonly projects: ProjectSessions[];
    readonly matches: ReadonlyMap<string, SessionMatch>;
}

/**
 * The projects and chats a query keeps: a chat whose title, agent or
 * transcript (`hits`, from main) holds it, or every chat of a project whose
 * name holds it. An empty query keeps everything and highlights nothing.
 */
export function searchProjects(projects: readonly ProjectSessions[], query: string, hits: ReadonlyMap<string, ChatSearchHitView> | null): SearchedProjects {
    const matches = new Map<string, SessionMatch>();
    if (normalizeQuery(query) === '') {
        return { projects: [...projects], matches };
    }
    const result: ProjectSessions[] = [];
    for (const project of projects) {
        const wholeProject = textMatches(project.name, query);
        const sessions = project.sessions.filter((session) => {
            const titleRanges = findMatches(session.title, query);
            const hit = hits?.get(session.id) ?? null;
            const keep = wholeProject || titleRanges.length > 0 || hit !== null || textMatches(session.agentName, query);
            if (keep) {
                matches.set(session.id, { titleRanges, snippet: hit?.snippet ?? null });
            }
            return keep;
        });
        if (sessions.length > 0) {
            result.push({ ...project, sessions });
        }
    }
    return { projects: result, matches };
}

/** The search's state, as the view draws it. */
export interface ChatSearchState {
    readonly query: string;
    /** The transcript hits of `query`, or null while they are being read (or for an empty query). */
    readonly hits: ReadonlyMap<string, ChatSearchHitView> | null;
    readonly pending: boolean;
    readonly truncated: boolean;
    readonly error: string | null;
}

export interface ChatSearchController {
    /** The search box changed. */
    input(query: string): void;
    /** The chats changed: the same query is read again a little later, keeping the hits shown until then. */
    refresh(): void;
    state(): ChatSearchState;
    dispose(): void;
}

export interface ChatSearchOptions {
    readonly search: (query: string) => Promise<ChatSearchResult>;
    readonly onChange: (state: ChatSearchState) => void;
    /** Typing pause before the transcripts are searched. */
    readonly delayMs?: number;
    /** Pause before a refresh searches again (chats change often while an agent streams). */
    readonly refreshDelayMs?: number;
    readonly setTimer?: (run: () => void, ms: number) => number;
    readonly clearTimer?: (id: number) => void;
}

export const SEARCH_DELAY_MS = 250;
export const SEARCH_REFRESH_DELAY_MS = 1500;

export function createChatSearchController(options: ChatSearchOptions): ChatSearchController {
    // globalThis, not window: the unit tests load this module in Node (where a timer converts to its id).
    const setTimer = options.setTimer ?? ((run, ms) => Number(globalThis.setTimeout(run, ms)));
    const clearTimer = options.clearTimer ?? ((id) => globalThis.clearTimeout(id));
    let state: ChatSearchState = { query: '', hits: null, pending: false, truncated: false, error: null };
    let timer: number | null = null;
    /** Bumped by every search sent and every input: an answer carrying an older number is dropped. */
    let sequence = 0;

    const change = (next: Partial<ChatSearchState>): void => {
        state = { ...state, ...next };
        options.onChange(state);
    };
    const stopTimer = (): void => {
        if (timer !== null) {
            clearTimer(timer);
            timer = null;
        }
    };
    const run = (): void => {
        timer = null;
        sequence += 1;
        const mine = sequence;
        const query = state.query;
        options.search(query).then((result) => {
            if (mine !== sequence || result.cancelled) {
                return;
            }
            change({ hits: new Map(result.hits.map((hit) => [hit.sessionId, hit])), pending: false, truncated: result.truncated, error: null });
        }, (error: unknown) => {
            if (mine === sequence) {
                change({ pending: false, error: errorText(error) });
            }
        });
    };

    return {
        input(query: string): void {
            stopTimer();
            sequence += 1;
            if (normalizeQuery(query) === '') {
                change({ query, hits: null, pending: false, truncated: false, error: null });
                return;
            }
            change({ query, hits: null, pending: true, truncated: false, error: null });
            timer = setTimer(run, options.delayMs ?? SEARCH_DELAY_MS);
        },
        refresh(): void {
            if (normalizeQuery(state.query) === '' || timer !== null) {
                return;
            }
            timer = setTimer(run, options.refreshDelayMs ?? SEARCH_REFRESH_DELAY_MS);
        },
        state: () => state,
        dispose(): void {
            stopTimer();
            sequence += 1;
        },
    };
}

/** The search box's status line: empty without a query. */
export function searchStatus(state: ChatSearchState, shown: number): { readonly key: 'none' | 'searching' | 'failed' | 'truncated' | 'count'; readonly count: number; readonly error?: string } {
    if (normalizeQuery(state.query) === '') {
        return { key: 'none', count: 0 };
    }
    if (state.error !== null) {
        return { key: 'failed', count: shown, error: state.error };
    }
    if (state.pending) {
        return { key: 'searching', count: shown };
    }
    return { key: state.truncated ? 'truncated' : 'count', count: shown };
}
