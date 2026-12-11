import { t, type MessageKey } from '../../shared/i18n/i18n.ts';
import type { AgentView } from '../../shared/agentSession.ts';
import { el, icon } from '../dom.ts';
import { agentActions, type AgentSetupDeps } from './agentSetup.ts';
import { availabilityLabel } from './sessionsModel.ts';
import { guideAgent, isUsable, onboardingSteps, type OnboardingStep } from './agentSetupModel.ts';

/**
 * The first-run guide (AF13, #278): from an empty window to a first chat in
 * three steps (open a folder, pick an agent and install it or sign in, start
 * the chat), each drawn from the real state of the window and redrawn when it
 * changes. Shown in the editor area on the first run, skippable, and opened
 * again with "Chat: Show Getting Started".
 */

export interface GettingStartedDeps {
    readonly setup: AgentSetupDeps;
    hasFolder(): boolean;
    hasChat(): boolean;
    agents(): readonly AgentView[];
    openFolder(): void;
    /** Starts the first chat with an agent; the guide is done. */
    startChat(agentRef: string): Promise<void>;
    /** Skip: the guide does not open on its own again. */
    skip(): void;
    /** #532: "Don't show again": as Skip, and the guided tour does not start on its own either. */
    dismiss?(): void;
}

export interface GettingStartedView {
    readonly element: HTMLElement;
    /** Redraws from the current state (folder, agents, chats). */
    render(): void;
}

const MARK: Record<OnboardingStep['state'], MessageKey> = { done: 'guide.mark.done', current: 'guide.mark.next', todo: 'guide.mark.then' };
/** #720: the state badge of a step, from the shared badge styles. */
const MARK_BADGE: Record<OnboardingStep['state'], string> = { done: 'ui-badge is-ok', current: 'ui-badge is-accent', todo: 'ui-badge' };
/** #720: the availability badge of an agent row. */
const AVAILABILITY_BADGE: Record<AgentView['availability'], string> = { missing: 'ui-badge', available: 'ui-badge', ready: 'ui-badge is-ok', 'needs-login': 'ui-badge is-warn', error: 'ui-badge is-crit' };
const CHECK_PATH = 'M5 12.5l4.5 4.5L19 7.5';

export function createGettingStartedView(deps: GettingStartedDeps): GettingStartedView {
    let chosen: string | null = null;
    const steps = el('ol', { className: 'af-guide-steps' });
    const skip = el('button', { className: 'ui-button is-ghost is-sm af-guide-skip', text: t('guide.skip'), attrs: { type: 'button', title: t('guide.skipTitle'), 'data-testid': 'af-guide-skip' } });
    skip.addEventListener('click', () => deps.skip());
    const dismiss = el('button', { className: 'ui-button is-ghost is-sm af-guide-skip', text: t('guide.dontShow'), attrs: { type: 'button', title: t('guide.dontShowTitle'), 'data-testid': 'af-guide-dont-show' } });
    dismiss.addEventListener('click', () => deps.dismiss?.());
    dismiss.hidden = deps.dismiss === undefined;
    const element = el('section', { className: 'af-guide', attrs: { 'data-testid': 'af-guide', 'aria-labelledby': 'af-guide-title' } }, [
        el('header', { className: 'af-guide-head' }, [
            el('div', {}, [
                el('h2', { className: 'af-guide-title', text: t('guide.title'), attrs: { id: 'af-guide-title' } }),
                el('p', { className: 'muted af-guide-lead', text: t('guide.lead') }),
            ]),
            el('div', { className: 'af-guide-head-actions' }, [skip, dismiss]),
        ]),
        steps,
    ]);

    function folderBody(step: OnboardingStep): HTMLElement[] {
        if (step.state === 'done') {
            return [];
        }
        const open = el('button', { className: 'ui-button is-primary is-sm', text: t('menu.openFolder'), attrs: { type: 'button', 'data-testid': 'af-guide-open-folder' } });
        open.addEventListener('click', () => deps.openFolder());
        return [el('div', { className: 'af-guide-actions' }, [open])];
    }

    function agentBody(): HTMLElement[] {
        const agents = deps.agents().filter((agent) => agent.kind === 'acp' && agent.preset);
        if (agents.length === 0) {
            return [el('p', { className: 'muted', text: t('guide.lookingForAgents') })];
        }
        const selected = guideAgent({ agents: deps.agents(), chosen })?.ref ?? null;
        return [el('ul', { className: 'af-guide-agents' }, agents.map((agent) => {
            const radio = el('input', { attrs: { type: 'radio', name: 'af-guide-agent', value: agent.ref, 'aria-label': t('guide.useAgent', { name: agent.name }) } });
            radio.checked = agent.ref === selected;
            radio.disabled = !isUsable(agent);
            radio.addEventListener('change', () => {
                chosen = agent.ref;
                render();
            });
            // #720: one compact row per agent; the long explanation (how to install it by hand) is
            // the row's tooltip and is read by a screen reader with the radio, not a paragraph each.
            const detail = agent.detail && agent.availability !== 'available' && agent.availability !== 'ready' ? agent.detail : '';
            const detailId = `af-guide-agent-detail-${agent.ref.replace(/[^A-Za-z0-9_-]/g, '-')}`;
            if (detail) {
                radio.setAttribute('aria-describedby', detailId);
            }
            const row = el('li', { className: 'af-guide-agent', attrs: { 'data-availability': agent.availability, 'data-ref': agent.ref } }, [
                el('label', { className: 'af-guide-agent-main' }, [
                    radio,
                    el('span', { className: 'af-agent-name', text: agent.name }),
                    el('span', { className: `af-guide-availability ${AVAILABILITY_BADGE[agent.availability]}`, attrs: { 'data-availability': agent.availability }, text: availabilityLabel(agent) }),
                ]),
                ...(detail ? [el('p', { className: 'sr-only af-agent-detail', text: detail, attrs: { id: detailId } })] : []),
                agentActions(agent, deps.setup),
            ]);
            if (detail) {
                row.title = detail;
            }
            return row;
        }))];
    }

    function chatBody(step: OnboardingStep): HTMLElement[] {
        const agent = guideAgent({ agents: deps.agents(), chosen });
        const start = el('button', { className: 'ui-button is-primary is-sm', text: agent ? t('guide.startChatWith', { name: agent.name }) : t('guide.startChat'), attrs: { type: 'button', 'data-testid': 'af-guide-start' } });
        start.disabled = !agent || !deps.hasFolder();
        start.title = !deps.hasFolder() ? t('guide.openFolderFirst') : !agent ? t('guide.agentFirst') : '';
        start.addEventListener('click', () => {
            if (agent) {
                start.disabled = true;
                deps.startChat(agent.ref).finally(() => {
                    start.disabled = false;
                });
            }
        });
        return step.state === 'done' && deps.hasChat() ? [] : [el('div', { className: 'af-guide-actions' }, [start])];
    }

    function render(): void {
        const all = onboardingSteps({ hasFolder: deps.hasFolder(), agents: deps.agents(), chosen, hasChat: deps.hasChat() });
        steps.replaceChildren(...all.map((step, index) => el('li', { className: 'af-guide-step', attrs: { 'data-state': step.state, 'data-step': step.id } }, [
            el('span', { className: 'af-guide-number', attrs: { 'aria-hidden': 'true' } }, step.state === 'done' ? [icon(CHECK_PATH)] : [document.createTextNode(String(index + 1))]),
            el('div', { className: 'af-guide-body' }, [
                el('h3', { className: 'af-guide-step-title' }, [
                    el('span', { text: step.title }),
                    el('span', { className: `af-guide-state ${MARK_BADGE[step.state]}`, text: t(MARK[step.state]) }),
                ]),
                el('p', { className: 'muted af-guide-text', text: step.text }),
                ...(step.id === 'folder' ? folderBody(step) : step.id === 'agent' ? agentBody() : chatBody(step)),
            ]),
        ])));
    }

    render();
    return { element, render };
}
