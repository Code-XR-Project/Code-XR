import type { EnvKind } from '../../../../../packages/experiment-mode/src/session.js';
import { discoverClaudeCodeSessions, discoverCodexSessions, type AgentTraceSource } from '../agent-flow/agentTraceSources';
import type { AgentTraceEvent } from '../agent-flow/agentFlowModels';

/**
 * #1050: VS Code has no chat of its own, so experiment mode counts the
 * prompts a participant sends to an external agent (Claude Code, Codex)
 * from the transcripts those agents write on this computer, through the
 * same parsers as Agent Flow. Only the count, the length and the turn ends
 * are recorded; the text is never kept. Prompts written before recording
 * started are ignored. The parsers cut a prompt at 160 characters, so a
 * longer prompt counts as 160.
 */

export interface ExternalPromptWatchOptions {
    readonly roots: readonly string[];
    /** Epoch ms: events before this are history. */
    readonly since: number;
    record(kind: EnvKind, data?: Readonly<Record<string, unknown>>): void;
    /** Defaults to the Claude Code and Codex transcripts of each root. */
    readonly discover?: (root: string) => AgentTraceSource[];
    readonly intervalMs?: number;
}

const defaultDiscover = (root: string): AgentTraceSource[] => [...discoverClaudeCodeSessions(root), ...discoverCodexSessions(root)];

/** The prompt and turn-end events of one batch that happened after `since`, as experiment events. */
export function promptEvents(events: readonly AgentTraceEvent[], since: number): Array<{ kind: EnvKind; data?: Record<string, unknown> }> {
    const out: Array<{ kind: EnvKind; data?: Record<string, unknown> }> = [];
    for (const event of events) {
        if (event.at < since) { continue; }
        if (event.type === 'turn-start') {
            out.push({ kind: 'agent.prompt', data: { chars: (event.prompt ?? '').length } });
        } else if (event.type === 'turn-end') {
            out.push({ kind: 'agent.turnEnd', data: { failed: event.stopReason === 'error' } });
        }
    }
    return out;
}

/** Follows every agent session of the roots that is written after `since`; returns the stop function. */
export function watchExternalAgentPrompts(options: ExternalPromptWatchOptions): () => void {
    const discover = options.discover ?? defaultDiscover;
    const followed = new Map<string, () => void>();
    let stopped = false;
    const scan = () => {
        if (stopped) { return; }
        for (const root of options.roots) {
            let sources: AgentTraceSource[] = [];
            try { sources = discover(root); } catch { sources = []; }
            for (const source of sources) {
                if (followed.has(source.id) || source.updatedAt() < options.since) { continue; }
                let counted = options.since;
                let since = options.since;
                followed.set(source.id, source.follow((events) => {
                    if (stopped) { return; }
                    for (const { kind, data } of promptEvents(events, since)) { options.record(kind, data); }
                    counted = events.reduce((last, event) => Math.max(last, event.at + 1), counted);
                    // Written again, it comes whole: only what is newer was not counted yet.
                }, () => { since = counted; }));
            }
        }
    };
    scan();
    const timer = setInterval(scan, options.intervalMs ?? 3000);
    timer.unref?.();
    return () => {
        stopped = true;
        clearInterval(timer);
        for (const stop of followed.values()) { stop(); }
        followed.clear();
    };
}
