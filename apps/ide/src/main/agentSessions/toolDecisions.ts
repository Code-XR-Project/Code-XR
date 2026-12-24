import type { AgentSessionMessage, ToolKind, RememberedDecision } from '../../shared/agentSession.ts';
import type { AgentSessionServiceOptions } from './agentSessionPorts.ts';
import { requireString } from './agentCalls.ts';
import { decisionIn, listDecisions as listRememberedDecisions, withDecision, withoutDecision } from './rememberedDecisions.ts';

const DECISIONS_KEY = 'decisions';

/** #770: the "always" answers a person gave agents, kept and forgotten (the store's shape is in rememberedDecisions.ts). */
export class ToolDecisions {
    private readonly options: AgentSessionServiceOptions;
    private readonly broadcast: (message: AgentSessionMessage) => void;

    constructor(options: AgentSessionServiceOptions, broadcast: (message: AgentSessionMessage) => void) {
        this.options = options;
        this.broadcast = broadcast;
    }

    of(agentRef: string, toolKind: ToolKind): 'allow' | 'reject' | null {
        return decisionIn(this.options.decisions.get<unknown>(DECISIONS_KEY), agentRef, toolKind);
    }

    async remember(agentRef: string, toolKind: ToolKind, decision: 'allow' | 'reject'): Promise<void> {
        // #770: with agents.rememberDecisions off, "always" answers this request only.
        if (this.options.rememberDecisions && !(await this.options.rememberDecisions().catch(() => true))) {
            return;
        }
        await this.options.decisions.update(DECISIONS_KEY, withDecision(this.options.decisions.get<unknown>(DECISIONS_KEY), agentRef, toolKind, decision, new Date()));
        this.broadcast({ kind: 'decisions-changed' });
    }

    /** #770: every remembered "always" answer, newest first, with the agent's name. */
    async list(): Promise<RememberedDecision[]> {
        return listRememberedDecisions(this.options.decisions.get<unknown>(DECISIONS_KEY), (ref) => this.options.catalog.definition(ref)?.name ?? null);
    }

    /** #770: forgets one remembered answer: that agent asks again for that kind of tool. */
    async revoke(agentRef: unknown, toolKind: unknown): Promise<RememberedDecision[]> {
        const ref = requireString(agentRef, 'agent', 300);
        const kind = requireString(toolKind, 'tool kind', 40);
        const { store, removed } = withoutDecision(this.options.decisions.get<unknown>(DECISIONS_KEY), ref, kind);
        if (removed) {
            await this.options.decisions.update(DECISIONS_KEY, store);
            this.broadcast({ kind: 'decisions-changed' });
        }
        return this.list();
    }

    /** #770: forgets every remembered answer; answers how many there were. */
    async clear(): Promise<number> {
        const count = (await this.list()).length;
        await this.options.decisions.update(DECISIONS_KEY, {});
        if (count > 0) {
            this.broadcast({ kind: 'decisions-changed' });
        }
        return count;
    }
}
