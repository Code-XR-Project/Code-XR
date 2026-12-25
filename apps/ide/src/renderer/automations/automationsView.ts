import { PROMPT_PLACEHOLDERS } from '@codexr/core/automations/promptTemplate';
import type { AgentSessionsApi, AgentView, SessionSummary } from '../../shared/agentSession.ts';
import type { AutomationItemView, AutomationsApi, AutomationsSnapshot, MetricKind } from '../../shared/automations.ts';
import { getLocale, t } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';
import {
    defaultPrompt, defaultThreshold, formValuesOf, inputOf, isDefaultPrompt, nextRunText, outcomeBadge, outcomeText, triggerText, whenText,
    type FormValues, type TriggerKind,
} from './automationsModel.ts';
import { errorText } from '../../shared/errorText.ts';
import './automations.css';
import { uiButton } from '../ui/buttons.ts';

/**
 * #950 (M10): the Automations view, an editor tab (`automations:project`)
 * beside the agent board. It lists the open project's automations (name,
 * trigger, agent, last and next run, Pause / Resume / Run now / Edit /
 * Delete, and the run log with a link to each run's chat) and edits them in
 * an inline form. Everything it shows comes from main's snapshot; nothing
 * runs here, and the view need not be open for automations to run.
 */

export interface AutomationsViewDeps {
    readonly api: AutomationsApi;
    readonly agents: Pick<AgentSessionsApi, 'listAgents' | 'listProjects'>;
    openChat(sessionId: string): void;
    confirm(message: string): Promise<boolean>;
    onStatus(message: string): void;
}

export interface AutomationsView {
    readonly element: HTMLElement;
    refresh(): Promise<void>;
    focus(): void;
    dispose(): void;
}

const ICONS = {
    bolt: 'M13 3L5 13h6l-1 8 8-10h-6z',
    play: 'M8 5l11 7-11 7z',
    pause: 'M8 5v14M16 5v14',
    edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
    plus: 'M12 5v14M5 12h14',
};

function option(value: string, label: string, selected: boolean): HTMLOptionElement {
    const node = el('option', { text: label, attrs: { value } }) as HTMLOptionElement;
    node.selected = selected;
    return node;
}

function field(label: string, control: HTMLElement, id: string, hint?: Node): HTMLElement {
    control.id = id;
    return el('div', { className: 'ui-field' }, [el('label', { text: label, attrs: { for: id } }), control, ...(hint ? [hint] : [])]);
}

const focusables = (item: Element | null | undefined): HTMLElement[] => [...item?.querySelectorAll<HTMLElement>('button, summary') ?? []];

export function createAutomationsView(deps: AutomationsViewDeps): AutomationsView {
    let snapshot: AutomationsSnapshot | null = null;
    let agents: readonly AgentView[] = [];
    let chats: readonly SessionSummary[] = [];
    /** The automation being edited: an id, 'new', or null when the form is closed. */
    let editing: string | 'new' | null = null;
    const openLogs = new Set<string>();
    let disposed = false;
    let tick = 0;

    const notices = el('div', { className: 'ax-notices' });
    const formSlot = el('div', { className: 'ax-form-slot' });
    const list = el('ul', { className: 'ax-list', attrs: { 'data-testid': 'ax-list', 'aria-label': t('automations.title') } });
    const status = el('p', { className: 'muted ax-status', text: t('automations.loading'), attrs: { role: 'status' } });
    const newButton = uiButton(t('automations.new'), 'is-primary', 'ax-new', ICONS.plus);
    newButton.addEventListener('click', () => openForm('new'));
    const element = el('section', { className: 'ax-view', attrs: { 'aria-label': t('automations.title'), 'data-testid': 'ax-view', tabindex: '-1' } }, [
        el('header', { className: 'ax-head' }, [
            el('div', { className: 'ax-head-text' }, [
                el('h2', { className: 'ax-title', text: t('automations.title') }),
                el('p', { className: 'ax-subtitle', text: t('automations.subtitle') }),
            ]),
            newButton,
        ]),
        el('p', { className: 'ax-note', attrs: { 'data-testid': 'ax-while-open' } }, [icon('M12 8v4l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z'), el('span', { text: `${t('automations.whileOpen')} ${t('automations.permissions')}` })]),
        notices,
        formSlot,
        status,
        list,
    ]);

    const unsubscribe = deps.api.onDidChange((next) => apply(next));
    // The "Next run" times and the relative dates stay current.
    tick = window.setInterval(() => render(), 30_000);

    function apply(next: AutomationsSnapshot): void {
        snapshot = next;
        render();
    }

    async function refresh(): Promise<void> {
        try {
            const [next, agentList, projects] = await Promise.all([deps.api.list(), deps.agents.listAgents(), deps.agents.listProjects()]);
            if (disposed) {
                return;
            }
            agents = agentList.filter((agent) => agent.kind === 'acp' && agent.availability !== 'missing');
            chats = projects.find((project) => project.current)?.sessions ?? [];
            apply(next);
        } catch (error) {
            status.textContent = errorText(error);
            status.hidden = false;
        }
    }

    function agentName(ref: string): string {
        return agents.find((agent) => agent.ref === ref)?.name ?? chats.find((chat) => chat.agentRef === ref)?.agentName ?? ref.replace(/^acp:/, '');
    }

    function chatTitle(id: string): string {
        return chats.find((chat) => chat.id === id)?.title ?? id.slice(0, 8);
    }

    function render(): void {
        if (!snapshot) {
            return;
        }
        status.hidden = true;
        notices.replaceChildren();
        newButton.disabled = !snapshot.root;
        if (!snapshot.root) {
            list.replaceChildren();
            formSlot.replaceChildren();
            notices.append(el('div', { className: 'ui-empty' }, [el('p', { className: 'ui-empty-text', text: t('automations.noFolder') })]));
            return;
        }
        if (!snapshot.trusted) {
            notices.append(el('p', { className: 'ax-banner is-warn', text: t('automations.restricted'), attrs: { role: 'status', 'data-testid': 'ax-restricted' } }));
        }
        if (snapshot.trusted && !snapshot.git && snapshot.items.some((item) => item.automation.trigger.kind === 'commit' || item.automation.trigger.kind === 'metric')) {
            notices.append(el('p', { className: 'ax-banner', text: t('automations.noGit'), attrs: { role: 'status' } }));
        }
        if (snapshot.items.length === 0 && editing === null) {
            const start = uiButton(t('automations.new'), 'is-primary', 'ax-empty-new');
            start.addEventListener('click', () => openForm('new'));
            list.replaceChildren(el('li', { className: 'ui-empty' }, [
                el('div', { className: 'ui-empty-icon' }, [icon(ICONS.bolt)]),
                el('p', { className: 'ui-empty-title', text: t('automations.empty.title') }),
                el('p', { className: 'ui-empty-text', text: t('automations.empty.text') }),
                el('div', { className: 'ui-empty-actions' }, [start]),
            ]));
            return;
        }
        // Drawn again twice a minute and on every change: the keyboard stays on its button.
        const focused = list.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
        const from = focused?.closest<HTMLElement>('.ax-item')?.dataset['id'];
        const at = focused ? focusables(focused.closest('.ax-item')).indexOf(focused) : -1;
        list.replaceChildren(...snapshot.items.map((item) => row(item)));
        if (from !== undefined) {
            focusables([...list.children].find((item) => (item as HTMLElement).dataset['id'] === from))[at]?.focus();
        }
    }

    function row(item: AutomationItemView): HTMLElement {
        const { automation } = item;
        const now = Date.now();
        const locale = getLocale();
        const badges = el('span', { className: 'ax-badges' }, [
            ...(automation.paused ? [el('span', { className: 'ui-badge', text: t('automations.paused') })] : []),
            ...(item.running ? [el('span', { className: 'ui-badge is-accent', text: t('automations.running'), attrs: { 'data-testid': 'ax-running' } })] : []),
        ]);
        const target = automation.target.kind === 'chat' ? t('automations.appendTo', { title: chatTitle(automation.target.sessionId) }) : t('automations.newChatEachRun');
        const last = item.lastRun;
        const lastValue = last
            ? el('span', { className: 'ax-meta-value' }, [el('span', { className: `ui-badge ${outcomeBadge(last.outcome)}`, text: outcomeText(last.outcome) }), el('span', { text: whenText(Date.parse(last.startedAt), now, locale) })])
            : el('span', { className: 'ax-meta-value', text: t('automations.never') });
        const next = nextRunText(item, now, locale);
        const runNow = uiButton(t('automations.runNow'), 'is-ghost is-sm', 'ax-run-now', ICONS.play);
        runNow.disabled = item.running || !snapshot?.trusted;
        runNow.addEventListener('click', () => act(() => deps.api.runNow(automation.id), t('automations.started', { name: automation.name })));
        const pause = uiButton(automation.paused ? t('automations.resume') : t('automations.pause'), 'is-ghost is-sm', 'ax-pause', automation.paused ? ICONS.play : ICONS.pause);
        pause.addEventListener('click', () => act(() => deps.api.setPaused(automation.id, !automation.paused)));
        const edit = uiButton(t('automations.edit'), 'is-ghost is-sm', 'ax-edit', ICONS.edit);
        edit.addEventListener('click', () => openForm(automation.id));
        const remove = uiButton(t('automations.delete'), 'is-ghost is-sm', 'ax-delete', ICONS.trash);
        remove.addEventListener('click', () => {
            void deps.confirm(t('automations.deleteConfirm', { name: automation.name })).then((yes) => {
                if (yes) {
                    act(() => deps.api.remove(automation.id));
                }
            });
        });
        const log = el('details', { className: 'ax-log', attrs: { 'data-testid': 'ax-log' } }, [
            el('summary', { text: t('automations.runLog', { count: item.runs.length }) }),
            item.runs.length === 0
                ? el('p', { className: 'muted ax-log-empty', text: t('automations.runLogEmpty') })
                : el('ol', { className: 'ax-runs' }, item.runs.map((run) => {
                    const chat = run.chatId ? el('button', { className: 'link-button ax-open-chat', text: t('automations.openChat'), attrs: { type: 'button', 'data-testid': 'ax-open-chat' } }) : null;
                    const chatId = run.chatId;
                    chat?.addEventListener('click', () => chatId && deps.openChat(chatId));
                    return el('li', { className: 'ax-run', attrs: { 'data-outcome': run.outcome } }, [
                        el('span', { className: 'ax-run-time', text: whenText(Date.parse(run.startedAt), now, locale) }),
                        el('span', { className: `ui-badge ${outcomeBadge(run.outcome)}`, text: outcomeText(run.outcome) + (run.repeats ? ` ${t('automations.repeats', { count: run.repeats })}` : '') }),
                        el('span', { className: 'ax-run-reason', text: run.reason, attrs: { title: run.reason } }),
                        ...(run.detail ? [el('span', { className: 'ax-run-detail', text: run.detail })] : []),
                        ...(chat ? [chat] : []),
                    ]);
                })),
        ]) as HTMLDetailsElement;
        log.open = openLogs.has(automation.id);
        log.addEventListener('toggle', () => (log.open ? openLogs.add(automation.id) : openLogs.delete(automation.id)));
        return el('li', { className: 'ui-card ax-item', attrs: { 'data-testid': 'ax-item', 'data-id': automation.id, 'data-paused': String(automation.paused) } }, [
            el('div', { className: 'ax-item-head' }, [
                el('span', { className: 'ax-item-name', text: automation.name }),
                badges,
                el('span', { className: 'ax-actions' }, [runNow, pause, edit, remove]),
            ]),
            el('p', { className: 'ax-item-sub' }, [
                el('span', { text: triggerText(automation.trigger), attrs: { 'data-testid': 'ax-trigger' } }),
                el('span', { className: 'ax-sep', text: '·' }),
                el('span', { text: agentName(automation.agentRef) }),
                el('span', { className: 'ax-sep', text: '·' }),
                el('span', { text: target }),
            ]),
            el('dl', { className: 'ax-meta' }, [
                el('div', {}, [el('dt', { text: t('automations.lastRun') }), el('dd', {}, [lastValue])]),
                el('div', {}, [el('dt', { text: t('automations.nextRun') }), el('dd', { text: next ?? '–' })]),
            ]),
            log,
        ]);
    }

    function act(call: () => Promise<AutomationsSnapshot>, done?: string): void {
        call().then((next) => {
            apply(next);
            if (done) {
                deps.onStatus(done);
            }
        }, (error: unknown) => deps.onStatus(errorText(error)));
    }

    // ---- The form ------------------------------------------------------------

    function openForm(which: string | 'new'): void {
        editing = which;
        const item = which === 'new' ? null : snapshot?.items.find((entry) => entry.automation.id === which) ?? null;
        renderForm(formValuesOf(item, agents.find((agent) => agent.availability === 'ready')?.ref ?? agents[0]?.ref ?? ''), item?.automation.paused ?? false);
        render();
        formSlot.querySelector<HTMLInputElement>('input')?.focus();
    }

    function closeForm(): void {
        editing = null;
        formSlot.replaceChildren();
        render();
    }

    function renderForm(values: FormValues, paused: boolean): void {
        const name = el('input', { attrs: { type: 'text', maxlength: '80', placeholder: t('automations.field.namePlaceholder'), 'data-testid': 'ax-name' } }) as HTMLInputElement;
        name.value = values.name;
        const kind = el('select', { attrs: { 'data-testid': 'ax-kind' } }, (['interval', 'daily', 'commit', 'metric'] as const).map((value) => option(value, t(`automations.trigger.${value}`), values.kind === value))) as HTMLSelectElement;
        const every = el('input', { attrs: { type: 'number', min: '1', step: '1', 'data-testid': 'ax-every' } }) as HTMLInputElement;
        every.value = values.every;
        const unit = el('select', { attrs: { 'data-testid': 'ax-unit' } }, [option('minutes', t('automations.unit.minutes'), values.unit === 'minutes'), option('hours', t('automations.unit.hours'), values.unit === 'hours')]) as HTMLSelectElement;
        const time = el('input', { attrs: { type: 'time', 'data-testid': 'ax-time' } }) as HTMLInputElement;
        time.value = values.time;
        const metric = el('select', { attrs: { 'data-testid': 'ax-metric' } }, [
            option('complexity', t('automations.metric.complexity'), values.metric === 'complexity'),
            option('file-lines', t('automations.metric.fileLines'), values.metric === 'file-lines'),
            option('dependency-cycle', t('automations.metric.cycle'), values.metric === 'dependency-cycle'),
        ]) as HTMLSelectElement;
        const threshold = el('input', { attrs: { type: 'number', min: '1', step: '1', 'data-testid': 'ax-threshold' } }) as HTMLInputElement;
        threshold.value = values.threshold;
        const agent = el('select', { attrs: { 'data-testid': 'ax-agent' } }, agents.map((entry) => option(entry.ref, entry.name, entry.ref === values.agentRef))) as HTMLSelectElement;
        if (values.agentRef && !agents.some((entry) => entry.ref === values.agentRef)) {
            agent.append(option(values.agentRef, agentName(values.agentRef), true));
        }
        const target = el('select', { attrs: { 'data-testid': 'ax-target' } }) as HTMLSelectElement;
        const fillTargets = (): void => {
            const chosen = target.value || values.chatId;
            target.replaceChildren(option('', t('automations.target.new'), !chosen), ...chats.filter((chat) => chat.agentRef === agent.value).map((chat) => option(chat.id, t('automations.target.chat', { title: chat.title }), chat.id === chosen)));
        };
        fillTargets();
        agent.addEventListener('change', fillTargets);
        const prompt = el('textarea', { attrs: { rows: '6', 'data-testid': 'ax-prompt' } }) as HTMLTextAreaElement;
        prompt.value = values.prompt;
        const chips = el('span', { className: 'ax-chips' }, PROMPT_PLACEHOLDERS.map((name) => {
            const chip = el('button', { className: 'ui-kbd ax-chip', text: `{${name}}`, attrs: { type: 'button' } });
            chip.addEventListener('click', () => {
                prompt.setRangeText(`{${name}}`, prompt.selectionStart, prompt.selectionEnd, 'end');
                prompt.focus();
            });
            return chip;
        }));
        const everyRow = el('div', { className: 'ax-inline' }, [every, unit]);
        const everyField = field(t('automations.field.every'), everyRow, 'ax-every-row');
        const timeField = field(t('automations.field.time'), time, 'ax-time-field');
        const metricField = field(t('automations.field.metric'), metric, 'ax-metric-field');
        const thresholdField = field(t('automations.field.threshold'), threshold, 'ax-threshold-field');
        const sync = (): void => {
            const which = kind.value as TriggerKind;
            everyField.hidden = which !== 'interval';
            timeField.hidden = which !== 'daily';
            metricField.hidden = which !== 'metric';
            thresholdField.hidden = which !== 'metric' || metric.value === 'dependency-cycle';
        };
        kind.addEventListener('change', () => {
            if (isDefaultPrompt(prompt.value)) {
                prompt.value = defaultPrompt(kind.value as TriggerKind);
            }
            sync();
        });
        metric.addEventListener('change', () => {
            threshold.value = String(defaultThreshold(metric.value as MetricKind) || threshold.value);
            sync();
        });
        sync();
        const error = el('p', { className: 'ax-form-error', attrs: { role: 'alert', hidden: '' } });
        const save = uiButton(t('automations.save'), 'is-primary', 'ax-save');
        const cancel = uiButton(t('automations.cancel'), '', 'ax-cancel');
        cancel.addEventListener('click', closeForm);
        const form = el('form', { className: 'ui-card ax-form', attrs: { 'data-testid': 'ax-form', novalidate: '' } }, [
            el('div', { className: 'ax-grid' }, [
                field(t('automations.field.name'), name, 'ax-name-field'),
                field(t('automations.field.trigger'), kind, 'ax-kind-field'),
                everyField,
                timeField,
                metricField,
                thresholdField,
                field(t('automations.field.agent'), agent, 'ax-agent-field', agents.length === 0 ? el('p', { className: 'ui-field-hint', text: t('automations.noAgents') }) : undefined),
                field(t('automations.field.target'), target, 'ax-target-field'),
            ]),
            field(t('automations.field.prompt'), prompt, 'ax-prompt-field', el('p', { className: 'ui-field-hint' }, [el('span', { text: t('automations.field.promptHint') }), chips])),
            error,
            el('div', { className: 'ax-form-actions' }, [cancel, save]),
        ]);
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const input = inputOf({
                name: name.value, kind: kind.value as TriggerKind, every: every.value, unit: unit.value === 'hours' ? 'hours' : 'minutes', time: time.value,
                metric: metric.value as MetricKind, threshold: threshold.value, agentRef: agent.value, chatId: target.value, prompt: prompt.value,
            }, paused);
            save.disabled = true;
            deps.api.save(editing === 'new' || editing === null ? null : editing, input).then((next) => {
                editing = null;
                formSlot.replaceChildren();
                apply(next);
                deps.onStatus(t('automations.saved'));
            }, (failure: unknown) => {
                save.disabled = false;
                error.hidden = false;
                error.textContent = errorText(failure);
            });
        });
        form.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                closeForm();
            }
        });
        save.type = 'submit';
        formSlot.replaceChildren(form);
    }

    void refresh();

    return {
        element,
        refresh,
        focus: () => element.focus(),
        dispose() {
            disposed = true;
            unsubscribe();
            window.clearInterval(tick);
        },
    };
}
