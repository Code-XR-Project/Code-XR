import type { RememberedDecision, ToolKind } from '../../shared/agentSession.ts';

/**
 * #770: the "always allow" / "always reject" answers a person gave agents,
 * kept by the main process in `permissions.json` under one key, per agent ref
 * and tool kind. Pure, unit-tested.
 *
 * Shape: `{ [agentRef]: { [toolKind]: Entry } }`. An entry written before
 * #770 is the bare decision string ('allow' | 'reject'); since then it is
 * `{ decision, at }` with the ISO time it was given. Both are read; anything
 * else is ignored (and dropped on the next write).
 */

export type DecisionStore = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

const TOOL_KINDS: readonly ToolKind[] = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'];

function isToolKind(value: string): value is ToolKind {
    return (TOOL_KINDS as readonly string[]).includes(value);
}

function entryOf(raw: unknown): { readonly decision: 'allow' | 'reject'; readonly at: string | null } | null {
    if (raw === 'allow' || raw === 'reject') {
        return { decision: raw, at: null };
    }
    if (typeof raw === 'object' && raw !== null) {
        const { decision, at } = raw as { decision?: unknown; at?: unknown };
        if (decision === 'allow' || decision === 'reject') {
            return { decision, at: typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : null };
        }
    }
    return null;
}

function storeOf(raw: unknown): DecisionStore {
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as DecisionStore : {};
}

/** The remembered decision for one agent and tool kind, or null. */
export function decisionIn(raw: unknown, agentRef: string, toolKind: ToolKind): 'allow' | 'reject' | null {
    const byKind = storeOf(raw)[agentRef];
    return byKind && typeof byKind === 'object' ? (entryOf(byKind[toolKind])?.decision ?? null) : null;
}

/** Every remembered decision, newest first (those without a time last), then by agent and tool kind. */
export function listDecisions(raw: unknown, nameOf: (agentRef: string) => string | null): RememberedDecision[] {
    const list: RememberedDecision[] = [];
    for (const [agentRef, byKind] of Object.entries(storeOf(raw))) {
        if (typeof byKind !== 'object' || byKind === null) {
            continue;
        }
        for (const [toolKind, value] of Object.entries(byKind)) {
            const entry = entryOf(value);
            if (!entry || !isToolKind(toolKind)) {
                continue;
            }
            list.push({ agentRef, agentName: nameOf(agentRef) ?? agentRef, toolKind, decision: entry.decision, rememberedAt: entry.at });
        }
    }
    return list.sort((a, b) => (b.rememberedAt ?? '').localeCompare(a.rememberedAt ?? '') || a.agentName.localeCompare(b.agentName) || a.toolKind.localeCompare(b.toolKind));
}

/** The store with one decision set (replacing any earlier one for that agent and kind). */
export function withDecision(raw: unknown, agentRef: string, toolKind: ToolKind, decision: 'allow' | 'reject', at: Date): DecisionStore {
    const all = storeOf(raw);
    return { ...all, [agentRef]: { ...(all[agentRef] ?? {}), [toolKind]: { decision, at: at.toISOString() } } };
}

/** The store without one decision; an agent left with none disappears. `removed` says whether there was one. */
export function withoutDecision(raw: unknown, agentRef: string, toolKind: string): { readonly store: DecisionStore; readonly removed: boolean } {
    const all = storeOf(raw);
    const byKind = all[agentRef];
    if (!byKind || typeof byKind !== 'object' || !Object.hasOwn(byKind, toolKind)) {
        return { store: all, removed: false };
    }
    const rest = Object.fromEntries(Object.entries(byKind).filter(([kind]) => kind !== toolKind));
    const store = Object.fromEntries(Object.entries(all).filter(([ref]) => ref !== agentRef));
    return { store: Object.keys(rest).length > 0 ? { ...store, [agentRef]: rest } : store, removed: true };
}
