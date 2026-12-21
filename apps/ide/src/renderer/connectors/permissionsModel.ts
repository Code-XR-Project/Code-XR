import { getLocale, t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { RememberedDecision, ToolKind } from '../../shared/agentSession.ts';
import { monogram } from './connectorsModel.ts';

/**
 * #770: the pure side of the Permissions section of the Connectors page: the
 * remembered "always allow" / "always reject" answers grouped per agent, the
 * words for each tool kind and decision, and the agent cards' counts. No DOM.
 */

const TOOL_KIND_KEYS: Readonly<Record<ToolKind, MessageKey>> = {
    read: 'permissions.kind.read',
    edit: 'permissions.kind.edit',
    delete: 'permissions.kind.delete',
    move: 'permissions.kind.move',
    search: 'permissions.kind.search',
    execute: 'permissions.kind.execute',
    think: 'permissions.kind.think',
    fetch: 'permissions.kind.fetch',
    switch_mode: 'permissions.kind.switchMode',
    other: 'permissions.kind.other',
};

export function toolKindLabel(kind: ToolKind): string {
    return t(TOOL_KIND_KEYS[kind] ?? 'permissions.kind.other');
}

export function decisionLabel(decision: RememberedDecision['decision']): string {
    return decision === 'allow' ? t('permissions.decision.allow') : t('permissions.decision.reject');
}

/** When it was given, as a date in the display language; a line saying it is unknown for answers older than #770. */
export function rememberedWhen(at: string | null, locale: string = getLocale()): string {
    if (!at || Number.isNaN(Date.parse(at))) {
        return t('permissions.when.unknown');
    }
    return t('permissions.when.date', { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(at)) });
}

export interface AgentDecisions {
    readonly agentRef: string;
    readonly agentName: string;
    readonly monogram: string;
    readonly items: readonly RememberedDecision[];
}

/**
 * One group per agent, agents by name, each agent's answers in the order they came (newest first).
 * `monogramOf` gives the tile the agent's card shows (a preset's own mark); absent or null, it is made from the name.
 */
export function groupByAgent(list: readonly RememberedDecision[], monogramOf: (agentRef: string) => string | null = () => null): AgentDecisions[] {
    const groups = new Map<string, RememberedDecision[]>();
    for (const item of list) {
        const group = groups.get(item.agentRef) ?? [];
        group.push(item);
        groups.set(item.agentRef, group);
    }
    return [...groups.entries()]
        .map(([agentRef, items]) => ({ agentRef, agentName: items[0]?.agentName ?? agentRef, monogram: monogramOf(agentRef) ?? monogram(items[0]?.agentName ?? agentRef), items }))
        .sort((a, b) => a.agentName.localeCompare(b.agentName));
}

/** "1 permission remembered" / "N permissions remembered", or null for none (the card then says nothing). */
export function rememberedLabel(count: number): string | null {
    if (count <= 0) {
        return null;
    }
    return count === 1 ? t('permissions.rememberedOne') : t('permissions.rememberedMany', { count });
}
