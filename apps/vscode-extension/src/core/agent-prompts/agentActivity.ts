/**
 * #523 (O21): what an agent chat reports about its spend and when it is worth
 * interrupting the person for. Two host-neutral pieces a chat UI needs:
 *
 * - the session cost an ACP agent reports in `usage_update.cost` (cumulative,
 *   `{ amount, currency }`), read defensively and formatted for the context
 *   meter ("$0.42"). An agent that reports no cost gets no figure at all: a
 *   subscription or a provider that does not tell is never shown as "$0.00";
 * - whether an agent event deserves an operating-system notification: only
 *   when the window is not focused, the person left the setting on, and the
 *   event is one they have to know about (finished, failed, needs approval).
 *
 * Pure: no `vscode`, no Node, no DOM and no runtime imports, so the Code-XR
 * IDE loads it in its sandboxed renderer and the VS Code extension's chat
 * (#214-#216) can reuse it as is.
 */

/** The cumulative cost of a session as the agent reported it. */
export interface AgentCost {
    readonly amount: number;
    /** An ISO 4217 code ("USD", "EUR") or another unit the agent names ("credits"). */
    readonly currency: string;
}

const MAX_CURRENCY_LENGTH = 32;

/** The cost of an ACP `usage_update`, or undefined when it carries none or a malformed one. */
export function parseAgentCost(value: unknown): AgentCost | undefined {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    const amount = record['amount'];
    const currency = typeof record['currency'] === 'string' ? record['currency'].trim() : '';
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || !currency || currency.length > MAX_CURRENCY_LENGTH) {
        return undefined;
    }
    return { amount, currency };
}

/** Whether `currency` is a three-letter ISO 4217 code Intl can format as money. */
function isCurrencyCode(currency: string): boolean {
    if (!/^[A-Za-z]{3}$/.test(currency)) {
        return false;
    }
    try {
        new Intl.NumberFormat('en', { style: 'currency', currency });
        return true;
    } catch {
        return false;
    }
}

/**
 * "$0.42", "0,42 €", "1,234 credits". Money keeps two decimals, and four below
 * one cent so a cheap turn does not read as free; other units keep up to two.
 * Undefined (nothing to show) when the agent reported no cost.
 */
export function formatAgentCost(cost: AgentCost | null | undefined, locale?: string): string | undefined {
    if (!cost) {
        return undefined;
    }
    const small = cost.amount > 0 && cost.amount < 0.01;
    if (isCurrencyCode(cost.currency)) {
        return new Intl.NumberFormat(locale, {
            style: 'currency',
            currency: cost.currency.toUpperCase(),
            minimumFractionDigits: small ? 4 : 2,
            maximumFractionDigits: small ? 4 : 2,
        }).format(cost.amount);
    }
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: small ? 4 : 2 }).format(cost.amount);
    return `${number} ${cost.currency}`;
}

/**
 * The part of a cumulative cost not counted yet, for a ledger of calls. A
 * figure lower than the last one means the agent started counting again (a
 * new process): all of it is new.
 */
export function newAgentCost(previous: number | undefined, current: number): number {
    if (previous === undefined || current < previous) {
        return current;
    }
    return current - previous;
}

/** An agent event as the decision reads it: its type and, for `turn-end`, why the turn stopped. */
export interface AgentNoticeEvent {
    readonly type: string;
    readonly stopReason?: string;
}

export type AgentNoticeKind = 'approval' | 'finished' | 'failed';

/** What an event means to the person, or null when it is nothing they need to hear about. */
export function agentNoticeKind(event: AgentNoticeEvent): AgentNoticeKind | null {
    if (event.type === 'permission') {
        return 'approval';
    }
    if (event.type === 'turn-end') {
        if (event.stopReason === 'cancelled') {
            // The person stopped it: they know.
            return null;
        }
        return event.stopReason === 'error' ? 'failed' : 'finished';
    }
    return null;
}

/**
 * Whether to send an operating-system notification for `event`: the setting is
 * on, the window does not have the focus (the in-app toast is enough when it
 * does), and the event is a finish, a failure or an approval request. Answers
 * the kind, which decides the text and whether the window also asks for the
 * person's attention (approvals), or null.
 */
export function shouldNotifySystem(event: AgentNoticeEvent, focused: boolean, enabled: boolean): AgentNoticeKind | null {
    if (!enabled || focused) {
        return null;
    }
    return agentNoticeKind(event);
}
