import { sideAnswerInsertion, MAX_SIDE_QUESTION } from '@codexr/core/agent-prompts/sideQuestion';
import type { SideQuestionEvent } from '../../shared/agentSession.ts';
import { t } from '../../shared/i18n/i18n.ts';
import { renderMarkdown } from '../agents/chatMarkdown.ts';
import { closeIcon, el } from '../dom.ts';

/**
 * #592 (D8): the side question box above a chat's composer. The person asks
 * something while the agent works; main forks the chat's session, asks the
 * copy read-only and streams the answer here, never into the transcript.
 * "Insert into chat" puts the question and the answer in the composer (it
 * sends nothing). The fork is closed by main when the answer ends; Stop or
 * closing the box while it answers stops it first.
 */

export interface SidePanelDeps {
    ask(question: string): Promise<{ readonly sideId: string }>;
    stop(sideId: string): Promise<void>;
    insert(text: string): void;
    copy(text: string): void;
    onStatus(message: string): void;
    /** The box closed: the focus goes back to the composer. */
    onClose(): void;
}

export interface SidePanel {
    readonly element: HTMLElement;
    /** Opens the box (empty, or with `question` ready to ask) and focuses its field. */
    open(question?: string): void;
    readonly isOpen: boolean;
    handle(sideId: string, event: SideQuestionEvent): void;
    dispose(): void;
}

type Phase = 'compose' | 'asking' | 'answering' | 'done' | 'failed';

export function createSidePanel(deps: SidePanelDeps): SidePanel {
    let phase: Phase = 'compose';
    let sideId: string | null = null;
    let question = '';
    let answer = '';
    let frame = 0;

    const input = el('textarea', { className: 'af-side-input', attrs: { rows: '2', maxlength: String(MAX_SIDE_QUESTION), placeholder: t('side.placeholder'), 'aria-label': t('side.question'), 'data-testid': 'af-side-input' } });
    const askButton = el('button', { className: 'ui-button is-primary is-sm', text: t('side.ask'), attrs: { type: 'button', 'data-testid': 'af-side-ask' } });
    const closeButton = el('button', { className: 'icon-button af-side-close', attrs: { type: 'button', 'aria-label': t('side.close'), title: t('side.close'), 'data-testid': 'af-side-close' } }, [closeIcon()]);
    const questionText = el('p', { className: 'af-side-question', attrs: { 'data-testid': 'af-side-question' } });
    const answerBox = el('div', { className: 'af-side-answer', attrs: { 'aria-live': 'polite', 'data-testid': 'af-side-answer' } });
    const activity = el('p', { className: 'af-side-activity muted', attrs: { 'data-testid': 'af-side-activity' } });
    const insertButton = el('button', { className: 'ui-button is-sm', text: t('side.insert'), attrs: { type: 'button', title: t('side.insertTitle'), 'data-testid': 'af-side-insert' } });
    const stopButton = el('button', { className: 'ui-button is-sm', text: t('side.stop'), attrs: { type: 'button', 'data-testid': 'af-side-stop' } });
    const againButton = el('button', { className: 'ui-button is-ghost is-sm', text: t('side.again'), attrs: { type: 'button', 'data-testid': 'af-side-again' } });
    const compose = el('div', { className: 'af-side-compose' }, [input, askButton]);
    const result = el('div', { className: 'af-side-result' }, [questionText, answerBox, activity]);
    const actions = el('div', { className: 'af-side-actions' }, [insertButton, againButton, stopButton]);
    const element = el('section', { className: 'af-side', attrs: { hidden: '', role: 'region', 'aria-label': t('side.title'), 'data-testid': 'af-side' } }, [
        el('div', { className: 'af-side-head' }, [
            el('span', { className: 'af-side-title', text: t('side.title') }),
            el('span', { className: 'ui-badge', text: t('side.readOnly'), attrs: { title: t('side.readOnlyTitle') } }),
            el('span', { className: 'af-side-hint muted', text: t('side.hint') }),
            closeButton,
        ]),
        compose,
        result,
        actions,
    ]);

    function sync(): void {
        element.dataset['phase'] = phase;
        compose.hidden = phase !== 'compose';
        result.hidden = phase === 'compose';
        actions.hidden = phase === 'compose';
        insertButton.hidden = phase !== 'done' || !answer.trim();
        againButton.hidden = phase !== 'done' && phase !== 'failed';
        stopButton.hidden = phase !== 'asking' && phase !== 'answering';
        askButton.disabled = !input.value.trim();
        if (phase === 'asking') {
            activity.textContent = t('side.forking');
        }
    }

    function drawAnswer(): void {
        if (frame) {
            return;
        }
        frame = requestAnimationFrame(() => {
            frame = 0;
            answerBox.replaceChildren(renderMarkdown(answer, { copy: deps.copy }));
        });
    }

    function submit(): void {
        const text = input.value.trim();
        if (!text || phase !== 'compose') {
            return;
        }
        question = text;
        answer = '';
        questionText.textContent = text;
        answerBox.replaceChildren();
        phase = 'asking';
        sync();
        deps.ask(text).then((started) => {
            if (phase === 'asking') {
                sideId = started.sideId;
                phase = 'answering';
                activity.textContent = t('side.thinking');
                sync();
            } else {
                // Closed while the fork was being made: stop it at once.
                void deps.stop(started.sideId).catch(() => undefined);
            }
        }, (error: unknown) => {
            phase = 'failed';
            activity.textContent = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
            sync();
        });
    }

    function stop(): void {
        if (sideId && phase === 'answering') {
            void deps.stop(sideId).catch((error: unknown) => deps.onStatus(String(error)));
        }
    }

    function reset(): void {
        stop();
        phase = 'compose';
        sideId = null;
        question = '';
        answer = '';
        input.value = '';
        activity.textContent = '';
        answerBox.replaceChildren();
        sync();
    }

    function close(): void {
        reset();
        element.hidden = true;
        deps.onClose();
    }

    input.addEventListener('input', sync);
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            submit();
        }
    });
    element.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        }
    });
    askButton.addEventListener('click', submit);
    closeButton.addEventListener('click', close);
    stopButton.addEventListener('click', stop);
    againButton.addEventListener('click', () => {
        reset();
        input.focus();
    });
    insertButton.addEventListener('click', () => {
        deps.insert(sideAnswerInsertion(question, answer));
        deps.onStatus(t('side.inserted'));
    });
    sync();

    return {
        element,
        get isOpen() {
            return !element.hidden;
        },
        open(text?: string): void {
            element.hidden = false;
            if (phase === 'compose' && text) {
                input.value = text;
                sync();
            }
            (phase === 'compose' ? input : element.querySelector<HTMLButtonElement>('button:not([hidden])') ?? input).focus();
        },
        handle(id: string, event: SideQuestionEvent): void {
            if (id !== sideId) {
                return;
            }
            switch (event.type) {
                case 'text':
                    answer += event.text;
                    activity.textContent = '';
                    drawAnswer();
                    break;
                case 'activity':
                    activity.textContent = t('side.activity', { what: event.text });
                    break;
                case 'refused':
                    activity.textContent = t('side.refused', { what: event.title });
                    break;
                case 'end':
                    sideId = null;
                    phase = event.error ? 'failed' : 'done';
                    activity.textContent = event.error
                        ? t('side.failed', { error: event.error })
                        : event.stopReason === 'cancelled' ? t('side.stopped') : answer.trim() ? '' : t('side.noAnswer');
                    drawAnswer();
                    break;
            }
            sync();
        },
        dispose(): void {
            stop();
            if (frame) {
                cancelAnimationFrame(frame);
            }
        },
    };
}
