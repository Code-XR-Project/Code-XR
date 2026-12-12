/**
 * #950 (M10): the pure half of the Automations view: words for triggers and
 * outcomes, the time labels, the form's defaults and the input the form
 * sends. The rules themselves are the shared core's. No DOM.
 */

import { DEFAULT_PROMPTS } from '@codexr/core/automations/promptTemplate';
import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AutomationInput, AutomationItemView, AutomationTrigger, MetricKind, RunOutcome } from '../../shared/automations.ts';

export type TriggerKind = AutomationTrigger['kind'];

/** The trigger as the list shows it, in the IDE's language. */
export function triggerText(trigger: AutomationTrigger): string {
    switch (trigger.kind) {
        case 'interval':
            return t('automations.describe.interval', { count: trigger.every, unit: t(trigger.unit === 'hours' ? 'automations.unit.hours' : 'automations.unit.minutes') });
        case 'daily':
            return t('automations.describe.daily', { time: trigger.time });
        case 'commit':
            return t('automations.describe.commit');
        case 'metric':
            switch (trigger.metric) {
                case 'complexity':
                    return t('automations.describe.complexity', { threshold: trigger.threshold });
                case 'file-lines':
                    return t('automations.describe.fileLines', { threshold: trigger.threshold });
                default:
                    return t('automations.describe.cycle');
            }
    }
}

const OUTCOME_KEYS: Readonly<Record<RunOutcome, MessageKey>> = {
    running: 'automations.outcome.running',
    done: 'automations.outcome.done',
    failed: 'automations.outcome.failed',
    cancelled: 'automations.outcome.cancelled',
    skipped: 'automations.outcome.skipped',
};

export function outcomeText(outcome: RunOutcome): string {
    return t(OUTCOME_KEYS[outcome]);
}

/** The `ui-badge` modifier of an outcome: status colours as soft fills. */
export function outcomeBadge(outcome: RunOutcome): string {
    switch (outcome) {
        case 'done': return 'is-ok';
        case 'failed': return 'is-crit';
        case 'skipped': return 'is-warn';
        case 'running': return 'is-accent';
        default: return '';
    }
}

/**
 * A moment as the list shows it: the time alone today, the weekday and
 * time within a week, else the date and time; in the IDE's language.
 */
export function whenText(at: number, now: number, locale: string): string {
    const date = new Date(at);
    const today = new Date(now);
    const sameDay = date.toDateString() === today.toDateString();
    const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    if (sameDay) {
        return time;
    }
    if (Math.abs(at - now) < 6 * 24 * 3600_000) {
        return `${date.toLocaleDateString(locale, { weekday: 'short' })} ${time}`;
    }
    return `${date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} ${time}`;
}

/** The "Next run" text of an automation: a time, "On the next commit", or none (paused). */
export function nextRunText(item: AutomationItemView, now: number, locale: string): string | null {
    if (item.automation.paused) {
        return null;
    }
    if (item.nextRunAt !== null) {
        return whenText(item.nextRunAt, now, locale);
    }
    return t('automations.onNextCommit');
}

/** The prompt a new automation starts with for a trigger kind. */
export function defaultPrompt(kind: TriggerKind): string {
    return kind === 'metric' ? DEFAULT_PROMPTS.metric : kind === 'commit' ? DEFAULT_PROMPTS.commit : DEFAULT_PROMPTS.schedule;
}

/** Whether the prompt is still one of the defaults (then a change of trigger swaps it). */
export function isDefaultPrompt(text: string): boolean {
    return Object.values(DEFAULT_PROMPTS).some((prompt) => prompt === text) || !text.trim();
}

/** The default threshold of a metric. */
export function defaultThreshold(metric: MetricKind): number {
    return metric === 'file-lines' ? 400 : metric === 'complexity' ? 10 : 0;
}

export interface FormValues {
    readonly name: string;
    readonly kind: TriggerKind;
    readonly every: string;
    readonly unit: 'minutes' | 'hours';
    readonly time: string;
    readonly metric: MetricKind;
    readonly threshold: string;
    readonly agentRef: string;
    /** `''` for a new chat each run, else a chat id. */
    readonly chatId: string;
    readonly prompt: string;
}

/** What the form sends; main checks it with the core (`parseAutomation`). */
export function inputOf(values: FormValues, paused = false): AutomationInput {
    const trigger = values.kind === 'interval'
        ? { kind: 'interval', every: Number(values.every), unit: values.unit }
        : values.kind === 'daily'
            ? { kind: 'daily', time: values.time }
            : values.kind === 'commit'
                ? { kind: 'commit' }
                : { kind: 'metric', metric: values.metric, threshold: values.metric === 'dependency-cycle' ? 0 : Number(values.threshold) };
    return {
        name: values.name.trim(),
        trigger,
        agentRef: values.agentRef,
        target: values.chatId ? { kind: 'chat', sessionId: values.chatId } : { kind: 'new-chat' },
        prompt: values.prompt,
        paused,
    };
}

/** The form's values for an automation (an edit) or a new one. */
export function formValuesOf(item: AutomationItemView | null, agentRef: string): FormValues {
    if (!item) {
        return { name: '', kind: 'commit', every: '30', unit: 'minutes', time: '09:00', metric: 'complexity', threshold: '10', agentRef, chatId: '', prompt: defaultPrompt('commit') };
    }
    const { automation } = item;
    const trigger = automation.trigger;
    return {
        name: automation.name,
        kind: trigger.kind,
        every: trigger.kind === 'interval' ? String(trigger.every) : '30',
        unit: trigger.kind === 'interval' ? trigger.unit : 'minutes',
        time: trigger.kind === 'daily' ? trigger.time : '09:00',
        metric: trigger.kind === 'metric' ? trigger.metric : 'complexity',
        threshold: trigger.kind === 'metric' && trigger.metric !== 'dependency-cycle' ? String(trigger.threshold) : '10',
        agentRef: automation.agentRef,
        chatId: automation.target.kind === 'chat' ? automation.target.sessionId : '',
        prompt: automation.prompt,
    };
}
