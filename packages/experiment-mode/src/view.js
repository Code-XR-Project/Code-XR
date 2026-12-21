// @ts-check
/**
 * Experiment mode: the experiment screens, built with the DOM only, shared
 * by the Code-XR IDE (inside its renderer) and the VS Code extension (inside
 * a webview). The host gives it view models (viewModel.js) and receives
 * messages (`post`); the view holds no study state of its own beyond what
 * is being typed. Confirmations are inline (two steps), because neither a
 * webview nor the IDE's window may open `confirm()`.
 *
 * Styling goes through --xm-* custom properties the host maps to its own
 * tokens (EXPERIMENT_CSS reads them with neutral fallbacks).
 */

import { clockText, experimentText } from './strings.js';
import { participantIdProblem } from './counterbalance.js';

/** @typedef {import('./viewModel').ExperimentViewModel} ExperimentViewModel */
/** @typedef {import('./viewModel').ParticipantViewModel} ParticipantViewModel */
/** @typedef {import('./viewModel').SetupViewModel} SetupViewModel */
/** @typedef {import('./viewModel').ExperimentViewMessage} ExperimentViewMessage */
/** @typedef {import('./strings').ExperimentStrings} ExperimentStrings */

export const EXPERIMENT_CSS = `
.xm-root { --xm-gap: 12px; font: inherit; color: var(--xm-fg, inherit); background: var(--xm-bg, transparent); padding: 16px; box-sizing: border-box; max-width: 860px; margin: 0 auto; overflow-wrap: anywhere; }
.xm-root * { box-sizing: border-box; }
.xm-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--xm-border, #8884); border-radius: 6px; margin-bottom: 16px; }
.xm-rec { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
.xm-rec-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--xm-danger, #d33); flex: none; }
.xm-rec[data-paused="true"] .xm-rec-dot, .xm-rec[data-recording="false"] .xm-rec-dot { background: var(--xm-muted, #888); }
.xm-bar-spacer { flex: 1; }
.xm-muted { color: var(--xm-muted, #888); }
.xm-scroll { overflow-x: auto; }
.xm-title { font-size: 1.35em; font-weight: 600; margin: 0 0 8px; }
.xm-sub { font-size: 1.05em; font-weight: 600; margin: 16px 0 6px; }
.xm-prompt { font-size: 1.15em; line-height: 1.5; margin: 8px 0 16px; white-space: pre-wrap; }
.xm-card { border: 1px solid var(--xm-border, #8884); border-radius: 6px; padding: 16px; margin: 0 0 16px; background: var(--xm-card, transparent); }
.xm-notice { border-left: 3px solid var(--xm-accent, #38f); padding: 8px 12px; margin: 0 0 16px; background: var(--xm-card, transparent); }
.xm-error { color: var(--xm-danger, #d33); }
.xm-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.xm-btn { font: inherit; min-height: 32px; padding: 4px 14px; border-radius: 4px; border: 1px solid var(--xm-border, #8884); background: var(--xm-button-bg, transparent); color: var(--xm-button-fg, inherit); cursor: pointer; }
.xm-btn[data-primary="true"] { background: var(--xm-accent, #38f); color: var(--xm-on-accent, #fff); border-color: var(--xm-accent, #38f); }
.xm-btn[data-danger="true"] { color: var(--xm-danger, #d33); }
.xm-btn:disabled { opacity: .5; cursor: default; }
.xm-root .xm-field { display: flex; flex-direction: column; gap: 4px; margin: 0 0 12px; }
.xm-input { font: inherit; padding: 6px 8px; border-radius: 4px; border: 1px solid var(--xm-border, #8884); background: var(--xm-input-bg, transparent); color: inherit; width: 100%; }
textarea.xm-input { min-height: 96px; resize: vertical; }
.xm-check { display: flex; gap: 8px; align-items: flex-start; margin: 6px 0; }
.xm-choice { display: flex; gap: 8px; align-items: center; margin: 4px 0; }
.xm-scale { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.xm-scale > :nth-child(2) { flex: 1 1 160px; min-width: 0; }
.xm-scale input[type=range] { width: 100%; }
/* In a narrow panel the scale takes the whole line and its two anchors sit under its two ends. */
.xm-card { container-type: inline-size; }
@container (max-width: 520px) {
  .xm-scale { display: grid; grid-template-columns: 1fr 1fr; column-gap: 8px; row-gap: 2px; }
  .xm-scale > :nth-child(2) { grid-column: 1 / -1; grid-row: 1; }
  .xm-scale > :last-child { text-align: right; }
  .xm-scale > .xm-likert { justify-content: space-between; }
}
.xm-likert { display: flex; gap: 4px; flex-wrap: nowrap; }
.xm-likert label { display: inline-flex; flex-direction: column; align-items: center; min-width: 32px; }
/* Fieldsets carry the host's default groove border (WebKitGTK draws it black): one line between items only,
   and a floated legend so it sits under that line instead of cutting through it. */
.xm-root fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
.xm-root legend { float: left; width: 100%; padding: 0; margin-bottom: 6px; }
.xm-root legend + * { clear: both; }
.xm-root .xm-item { padding: 10px 0; border-top: 1px solid var(--xm-border, #8884); }
.xm-root .xm-item:first-child { border-top: none; }
.xm-scale input[type=range][data-untouched] { opacity: .45; }
.xm-root .xm-item[data-missing] { border-left: 3px solid var(--xm-danger, #d33); padding-left: 10px; }
.xm-confirm { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
.xm-table { width: 100%; border-collapse: collapse; }
.xm-table td, .xm-table th { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--xm-border, #8884); }
.xm-timer[data-low="true"] { color: var(--xm-danger, #d33); font-weight: 600; }
`;

/**
 * @param {Document} doc
 * @param {string} tag
 * @param {{ className?: string; text?: string; attrs?: Record<string, string> }} [props]
 * @param {(Node | null | undefined | false)[]} [children]
 * @returns {HTMLElement}
 */
function h(doc, tag, props = {}, children = []) {
    const node = doc.createElement(tag);
    if (props.className) {
        node.className = props.className;
    }
    if (props.text !== undefined) {
        node.textContent = props.text;
    }
    for (const [name, value] of Object.entries(props.attrs ?? {})) {
        node.setAttribute(name, value);
    }
    for (const child of children) {
        if (child) {
            node.append(child);
        }
    }
    return node;
}

/**
 * Mounts the experiment view in `root`.
 * @param {HTMLElement} root
 * @param {{ post(message: ExperimentViewMessage): void }} host
 */
export function mountExperimentView(root, host) {
    const doc = root.ownerDocument;
    /** @type {string | null} */
    let renderedKey = null;
    /** @type {string | null} */
    let renderedPlace = null;
    /** @type {ReturnType<typeof setInterval> | null} */
    let timer = null;
    root.classList.add('xm-root');

    const stopTimer = () => {
        if (timer !== null) {
            clearInterval(timer);
            timer = null;
        }
    };

    /**
     * @param {'en' | 'es'} lang
     * @param {keyof ExperimentStrings} key
     * @param {Record<string, string | number>} [values]
     */
    const tx = (lang, key, values) => experimentText(lang, key, values);

    /**
     * @param {string} label
     * @param {() => void} onClick
     * @param {{ primary?: boolean; danger?: boolean; testId?: string }} [options]
     */
    const button = (label, onClick, options = {}) => {
        const node = /** @type {HTMLButtonElement} */ (h(doc, 'button', { className: 'xm-btn', text: label, attrs: { type: 'button', ...(options.primary ? { 'data-primary': 'true' } : {}), ...(options.danger ? { 'data-danger': 'true' } : {}), ...(options.testId ? { 'data-testid': options.testId } : {}) } }));
        node.addEventListener('click', onClick);
        return node;
    };

    /**
     * A button that asks inline before it acts.
     * @param {'en' | 'es'} lang
     * @param {string} label
     * @param {string} question
     * @param {() => void} onConfirm
     * @param {{ danger?: boolean; testId?: string }} [options]
     */
    const confirmButton = (lang, label, question, onConfirm, options = {}) => {
        const wrap = h(doc, 'span');
        const ask = button(label, () => {
            const row = h(doc, 'span', { className: 'xm-confirm', attrs: { role: 'alert' } }, [
                h(doc, 'span', { text: question }),
                button(lang === 'es' ? 'Sí' : 'Yes', onConfirm, { danger: options.danger, ...(options.testId ? { testId: `${options.testId}-yes` } : {}) }),
                button(lang === 'es' ? 'No' : 'No', () => row.replaceWith(ask)),
            ]);
            ask.replaceWith(row);
        }, options);
        wrap.append(ask);
        return wrap;
    };

    /** @param {ParticipantViewModel} m */
    const recordingBar = (m) => {
        const lang = m.language;
        const rec = h(doc, 'span', { className: 'xm-rec', attrs: { 'data-testid': 'experiment-recording', 'data-paused': String(m.paused), 'data-recording': String(m.recording), role: 'status' } }, [
            h(doc, 'span', { className: 'xm-rec-dot', attrs: { 'aria-hidden': 'true' } }),
            h(doc, 'span', { text: m.recording ? `${tx(lang, m.paused ? 'paused' : 'recording')} · ${m.participantId}` : tx(lang, 'notRecording') }),
        ]);
        // The position means nothing once the session is over (ended early it would read "Part 2 of 2").
        const over = m.phase === 'done' || m.phase === 'withdrawn' || m.phase === 'declined';
        const progress = m.block && !over ? h(doc, 'span', { className: 'xm-muted', text: `${tx(lang, 'blockOf', { n: m.block.n, total: m.block.total })}${m.task ? ` · ${tx(lang, 'taskOf', { n: m.task.n, total: m.task.total })}` : ''}` }) : null;
        const controls = m.recording ? [
            button(tx(lang, m.paused ? 'resume' : 'pause'), () => host.post({ type: 'action', action: { type: m.paused ? 'resume' : 'pause' } }), { testId: 'experiment-pause' }),
            confirmButton(lang, tx(lang, 'endEarly'), tx(lang, 'endEarlyConfirm'), () => host.post({ type: 'action', action: { type: 'abort' } }), { testId: 'experiment-end' }),
            confirmButton(lang, tx(lang, 'withdraw'), tx(lang, 'withdrawConfirm'), () => host.post({ type: 'action', action: { type: 'withdraw' } }), { danger: true, testId: 'experiment-withdraw' }),
        ] : [];
        return h(doc, 'div', { className: 'xm-bar' }, [rec, progress, h(doc, 'span', { className: 'xm-bar-spacer' }), ...controls]);
    };

    /** @param {ParticipantViewModel} m */
    const consentScreen = (m) => {
        const lang = m.language;
        const boxes = m.consent.statements.map((statement, index) => {
            const id = `xm-consent-${index}`;
            const box = /** @type {HTMLInputElement} */ (h(doc, 'input', { attrs: { type: 'checkbox', id, 'data-testid': `experiment-consent-${index}` } }));
            return { box, row: h(doc, 'label', { className: 'xm-check', attrs: { for: id } }, [box, h(doc, 'span', { text: statement })]) };
        });
        const agree = button(tx(lang, 'consentAgree'), () => host.post({ type: 'action', action: { type: 'consent', accepted: true, statementsAccepted: boxes.filter((b) => b.box.checked).length } }), { primary: true, testId: 'experiment-consent-agree' });
        agree.disabled = true;
        for (const { box } of boxes) {
            box.addEventListener('change', () => { agree.disabled = !boxes.every((b) => b.box.checked); });
        }
        return h(doc, 'div', { className: 'xm-card' }, [
            h(doc, 'h1', { className: 'xm-title', text: m.consent.title }),
            h(doc, 'p', { className: 'xm-muted', text: m.title }),
            ...m.consent.paragraphs.map((p) => h(doc, 'p', { text: p })),
            ...boxes.map((b) => b.row),
            m.consent.contact ? h(doc, 'p', { className: 'xm-muted', text: m.consent.contact }) : null,
            h(doc, 'p', { className: 'xm-muted', text: tx(lang, 'consentHint') }),
            h(doc, 'div', { className: 'xm-actions' }, [agree, button(tx(lang, 'consentDecline'), () => host.post({ type: 'action', action: { type: 'consent', accepted: false, statementsAccepted: 0 } }), { testId: 'experiment-consent-decline' })]),
        ]);
    };

    /**
     * @param {ParticipantViewModel} m
     * @param {string} text
     * @param {string} label
     */
    const messageScreen = (m, text, label) => h(doc, 'div', { className: 'xm-card' }, [
        h(doc, 'p', { className: 'xm-prompt', text }),
        h(doc, 'div', { className: 'xm-actions' }, [button(label, () => host.post({ type: 'action', action: { type: 'continue' } }), { primary: true, testId: 'experiment-continue' })]),
    ]);

    /** @param {ParticipantViewModel} m */
    const blockIntro = (m) => {
        const block = /** @type {NonNullable<ParticipantViewModel['block']>} */ (m.block);
        return h(doc, 'div', { className: 'xm-card' }, [
            h(doc, 'p', { className: 'xm-muted', text: tx(m.language, 'blockOf', { n: block.n, total: block.total }) }),
            h(doc, 'h1', { className: 'xm-title', text: block.title }),
            block.description ? h(doc, 'p', { className: 'xm-prompt', text: block.description }) : null,
            h(doc, 'div', { className: 'xm-actions' }, [button(tx(m.language, 'startBlock'), () => host.post({ type: 'action', action: { type: 'continue' } }), { primary: true, testId: 'experiment-continue' })]),
        ]);
    };

    /**
     * @param {'en' | 'es'} lang
     * @returns {{ node: HTMLElement; value(): number | null }}
     */
    const confidenceInput = (lang) => {
        const radios = [1, 2, 3, 4, 5].map((v) => /** @type {HTMLInputElement} */ (h(doc, 'input', { attrs: { type: 'radio', name: 'xm-confidence', value: String(v), 'data-testid': `experiment-confidence-${v}` } })));
        const node = h(doc, 'fieldset', { className: 'xm-field' }, [
            h(doc, 'legend', { text: tx(lang, 'confidence') }),
            h(doc, 'div', { className: 'xm-scale' }, [
                h(doc, 'span', { className: 'xm-muted', text: tx(lang, 'confidenceLow') }),
                h(doc, 'div', { className: 'xm-likert' }, radios.map((r) => h(doc, 'label', {}, [r, h(doc, 'span', { text: r.value })]))),
                h(doc, 'span', { className: 'xm-muted', text: tx(lang, 'confidenceHigh') }),
            ]),
        ]);
        return { node, value: () => { const picked = radios.find((r) => r.checked); return picked ? Number(picked.value) : null; } };
    };

    /**
     * @param {NonNullable<ParticipantViewModel['task']>} task
     * @param {'en' | 'es'} lang
     * @returns {{ node: HTMLElement; value(): string; onInput(listener: () => void): void }}
     */
    const answerInput = (task, lang) => {
        if (task.answer.type === 'choice') {
            const radios = task.answer.options.map((option, index) => /** @type {HTMLInputElement} */ (h(doc, 'input', { attrs: { type: 'radio', name: 'xm-answer', value: option, id: `xm-answer-${index}`, 'data-testid': `experiment-answer-${index}` } })));
            const node = h(doc, 'fieldset', { className: 'xm-field' }, [h(doc, 'legend', { text: tx(lang, 'answerLabel') }), ...radios.map((r, i) => h(doc, 'label', { className: 'xm-choice', attrs: { for: `xm-answer-${i}` } }, [r, h(doc, 'span', { text: r.value })]))]);
            return { node, value: () => radios.find((r) => r.checked)?.value ?? '', onInput: (l) => radios.forEach((r) => r.addEventListener('change', l)) };
        }
        const multi = task.answer.type === 'list' || task.answer.type === 'open';
        const input = /** @type {HTMLInputElement | HTMLTextAreaElement} */ (h(doc, multi ? 'textarea' : 'input', { className: 'xm-input', attrs: { id: 'xm-answer', 'data-testid': 'experiment-answer', ...(multi ? {} : { type: 'text', inputmode: task.answer.type === 'number' ? 'decimal' : 'text', autocomplete: 'off' }) } }));
        const hint = task.answer.type === 'list' ? tx(lang, 'listHint') : task.answer.type === 'number' ? `${tx(lang, 'numberHint')}${task.answer.unit ? ` (${task.answer.unit})` : ''}` : null;
        const node = h(doc, 'div', { className: 'xm-field' }, [h(doc, 'label', { text: tx(lang, 'answerLabel'), attrs: { for: 'xm-answer' } }), input, hint ? h(doc, 'span', { className: 'xm-muted', text: hint }) : null]);
        return { node, value: () => input.value, onInput: (l) => input.addEventListener('input', l) };
    };

    /** @param {ParticipantViewModel} m */
    const taskScreen = (m) => {
        const task = /** @type {NonNullable<ParticipantViewModel['task']>} */ (m.task);
        const lang = m.language;
        const answer = answerInput(task, lang);
        const confidence = task.askConfidence ? confidenceInput(lang) : null;
        const submit = button(tx(lang, 'submit'), () => host.post({ type: 'action', action: { type: 'answer', value: answer.value(), confidence: confidence?.value() ?? null } }), { primary: true, testId: 'experiment-submit' });
        const refresh = () => { submit.disabled = m.paused || answer.value().trim() === ''; };
        answer.onInput(refresh);
        refresh();
        // Enter in a one-line answer submits it, as in any form; lists and open answers keep Enter for new lines.
        const field = answer.node.querySelector('input.xm-input');
        field?.addEventListener('keydown', (event) => {
            if (/** @type {KeyboardEvent} */ (event).key === 'Enter' && !submit.disabled) {
                event.preventDefault();
                submit.click();
            }
        });
        const timerNode = task.remainingMs === null ? null : h(doc, 'span', { className: 'xm-timer', attrs: { 'data-testid': 'experiment-timer' } });
        if (timerNode && task.remainingMs !== null) {
            const deadline = Date.now() + task.remainingMs;
            let fired = false;
            const tick = () => {
                const left = deadline - Date.now();
                timerNode.textContent = tx(lang, 'timeLeft', { time: clockText(left) });
                timerNode.setAttribute('data-low', String(left < 30000));
                if (left <= 0 && !fired && !m.paused) {
                    fired = true;
                    host.post({ type: 'action', action: { type: 'timeout' } });
                }
            };
            tick();
            if (!m.paused) {
                timer = setInterval(tick, 500);
            }
        }
        return h(doc, 'div', {}, [
            m.sceneOff ? h(doc, 'div', { className: 'xm-notice', text: tx(lang, 'featureOff') }) : null,
            m.paused ? h(doc, 'div', { className: 'xm-notice', text: tx(lang, 'pausedNotice') }) : null,
            h(doc, 'div', { className: 'xm-card', attrs: { 'data-testid': `experiment-task-${task.id}` } }, [
                h(doc, 'div', { className: 'xm-bar-row' }, [h(doc, 'span', { className: 'xm-muted', text: `${task.title}` }), timerNode ? h(doc, 'span', { text: ' · ' }) : null, timerNode]),
                h(doc, 'p', { className: 'xm-prompt', text: task.prompt }),
                answer.node,
                confidence?.node,
                h(doc, 'div', { className: 'xm-actions' }, [
                    submit,
                    confirmButton(lang, tx(lang, 'skip'), tx(lang, 'skipConfirm'), () => host.post({ type: 'action', action: { type: 'skip' } }), { testId: 'experiment-skip' }),
                ]),
            ]),
        ]);
    };

    /**
     * @param {import('./questionnaires').QuestionnaireItem} item
     * @param {Record<string, unknown>} responses
     */
    const questionnaireItem = (item, responses) => {
        const name = `xm-q-${item.id}`;
        if (item.kind === 'likert' || item.kind === 'choice') {
            const values = item.kind === 'likert' ? Array.from({ length: /** @type {number} */ (item.max) - /** @type {number} */ (item.min) + 1 }, (_, i) => String(/** @type {number} */ (item.min) + i)) : [...(item.options ?? [])];
            const radios = values.map((v) => {
                const radio = /** @type {HTMLInputElement} */ (h(doc, 'input', { attrs: { type: 'radio', name, value: v, 'data-testid': `${name}-${v}` } }));
                radio.addEventListener('change', () => { responses[item.id] = item.kind === 'likert' ? Number(v) : v; });
                return radio;
            });
            const scale = item.kind === 'likert'
                ? h(doc, 'div', { className: 'xm-scale' }, [h(doc, 'span', { className: 'xm-muted', text: item.anchors?.[0] ?? '' }), h(doc, 'div', { className: 'xm-likert' }, radios.map((r) => h(doc, 'label', {}, [r, h(doc, 'span', { text: r.value })]))), h(doc, 'span', { className: 'xm-muted', text: item.anchors?.[1] ?? '' })])
                : h(doc, 'div', {}, radios.map((r) => h(doc, 'label', { className: 'xm-choice' }, [r, h(doc, 'span', { text: r.value })])));
            return h(doc, 'fieldset', { className: 'xm-item' }, [h(doc, 'legend', { text: item.text }), scale]);
        }
        if (item.kind === 'slider') {
            const range = /** @type {HTMLInputElement} */ (h(doc, 'input', { attrs: { type: 'range', min: String(item.min), max: String(item.max), step: String(item.step), value: '50', 'data-untouched': '', 'aria-label': item.label ?? item.text, 'data-testid': name } }));
            const shown = h(doc, 'output', { text: '—' });
            const record = () => { responses[item.id] = Number(range.value); shown.textContent = range.value; range.removeAttribute('data-untouched'); };
            range.addEventListener('input', record);
            // A click on the thumb where it already is (the middle) is an answer too; untouched, the item stays unanswered.
            range.addEventListener('pointerup', record);
            return h(doc, 'div', { className: 'xm-item' }, [
                h(doc, 'div', {}, [h(doc, 'strong', { text: item.label ?? '' }), h(doc, 'span', { text: ` · ${item.text}` })]),
                h(doc, 'div', { className: 'xm-scale' }, [h(doc, 'span', { className: 'xm-muted', text: item.anchors?.[0] ?? '' }), range, h(doc, 'span', { className: 'xm-muted', text: item.anchors?.[1] ?? '' })]),
                h(doc, 'div', { className: 'xm-muted' }, [shown]),
            ]);
        }
        const area = /** @type {HTMLTextAreaElement} */ (h(doc, 'textarea', { className: 'xm-input', attrs: { 'data-testid': name, 'aria-label': item.text } }));
        area.addEventListener('input', () => { responses[item.id] = area.value; });
        return h(doc, 'div', { className: 'xm-item' }, [h(doc, 'label', { text: item.text }), area]);
    };

    /** @param {ParticipantViewModel} m */
    const questionnaireScreen = (m) => {
        const q = /** @type {NonNullable<ParticipantViewModel['questionnaire']>} */ (m.questionnaire);
        /** @type {Record<string, unknown>} */
        const responses = {};
        /** @type {Map<string, HTMLElement>} */
        const itemNodes = new Map();
        const error = h(doc, 'p', { className: 'xm-error', attrs: { role: 'alert' } });
        const submit = button(tx(m.language, 'submitQuestionnaire'), () => {
            const missing = q.items.filter((item) => !item.optional && responses[item.id] === undefined);
            for (const item of q.items) {
                const node = itemNodes.get(item.id);
                if (node) {
                    node.toggleAttribute('data-missing', missing.includes(item));
                    if (missing.includes(item)) { node.setAttribute('aria-invalid', 'true'); } else { node.removeAttribute('aria-invalid'); }
                }
            }
            if (missing.length > 0) {
                error.textContent = tx(m.language, 'answerAll');
                /** @type {HTMLElement | undefined} */ (itemNodes.get(/** @type {typeof missing[number]} */ (missing[0]).id)?.querySelector('input, textarea'))?.focus();
                return;
            }
            host.post({ type: 'action', action: { type: 'questionnaire', id: q.id, responses: { ...responses } } });
        }, { primary: true, testId: 'experiment-questionnaire-submit' });
        return h(doc, 'div', { className: 'xm-card', attrs: { 'data-testid': `experiment-questionnaire-${q.id}` } }, [
            m.block && m.phase === 'questionnaire' ? h(doc, 'p', { className: 'xm-muted', text: `${tx(m.language, 'blockOf', { n: m.block.n, total: m.block.total })} · ${m.block.title}` }) : null,
            h(doc, 'h1', { className: 'xm-title', text: q.title }),
            h(doc, 'p', { className: 'xm-muted', text: q.intro }),
            ...q.items.map((item) => { const node = questionnaireItem(item, responses); itemNodes.set(item.id, node); return node; }),
            error,
            h(doc, 'div', { className: 'xm-actions' }, [submit]),
        ]);
    };

    /** @param {ParticipantViewModel} m */
    const sessionScreen = (m) => {
        const lang = m.language;
        switch (m.phase) {
            case 'consent': return consentScreen(m);
            case 'declined': return h(doc, 'div', { className: 'xm-card' }, [h(doc, 'p', { className: 'xm-prompt', text: tx(lang, 'declined') }), h(doc, 'div', { className: 'xm-actions' }, [button(lang === 'es' ? 'Cerrar' : 'Close', () => host.post({ type: 'close' }), { testId: 'experiment-close' })])]);
            case 'withdrawn': return h(doc, 'div', { className: 'xm-card' }, [h(doc, 'p', { className: 'xm-prompt', text: tx(lang, 'withdrawn') }), h(doc, 'div', { className: 'xm-actions' }, [button(lang === 'es' ? 'Cerrar' : 'Close', () => host.post({ type: 'close' }), { testId: 'experiment-close' })])]);
            case 'intro': return messageScreen(m, m.introduction ?? '', tx(lang, 'continue'));
            case 'block-intro': return blockIntro(m);
            case 'task': return taskScreen(m);
            case 'questionnaire':
            case 'final-questionnaire': return questionnaireScreen(m);
            default: return h(doc, 'div', { className: 'xm-card', attrs: { 'data-testid': 'experiment-done' } }, [h(doc, 'p', { className: 'xm-prompt', text: tx(lang, m.aborted ? 'doneAborted' : 'done') }), h(doc, 'div', { className: 'xm-actions' }, [button(lang === 'es' ? 'Cerrar' : 'Close', () => host.post({ type: 'close' }), { testId: 'experiment-close' })])]);
        }
    };

    /** @param {SetupViewModel} m */
    const setupScreen = (m) => {
        const lang = m.language;
        const protocolCard = h(doc, 'div', { className: 'xm-card' }, [
            h(doc, 'h2', { className: 'xm-sub', text: tx(lang, 'protocol') }),
            m.protocol ? h(doc, 'p', { attrs: { 'data-testid': 'experiment-protocol' } }, [h(doc, 'strong', { text: m.protocol.title }), h(doc, 'span', { className: 'xm-muted', text: ` · ${m.protocol.id} ${m.protocol.version} · ${tx(lang, 'design')}: ${m.protocol.design} · ${m.protocol.conditions.join(' / ')} · ${m.protocol.tasks} tasks · ${m.protocol.language}` })]) : h(doc, 'p', { className: 'xm-muted', text: tx(lang, 'noProtocol') }),
            m.protocolSource ? h(doc, 'p', { className: 'xm-muted', text: m.protocolSource }) : null,
            m.protocolErrors.length > 0 ? h(doc, 'div', { className: 'xm-error', attrs: { role: 'alert', 'data-testid': 'experiment-protocol-errors' } }, [h(doc, 'p', { text: tx(lang, 'protocolErrors') }), h(doc, 'ul', {}, m.protocolErrors.map((e) => h(doc, 'li', { text: e })))]) : null,
            h(doc, 'div', { className: 'xm-actions' }, [
                button(tx(lang, 'loadProtocol'), () => host.post({ type: 'loadProtocol' }), { testId: 'experiment-load-protocol' }),
                button(`${tx(lang, 'useExample')} (EN)`, () => host.post({ type: 'useExample', language: 'en' }), { testId: 'experiment-example-en' }),
                button(`${tx(lang, 'useExample')} (ES)`, () => host.post({ type: 'useExample', language: 'es' }), { testId: 'experiment-example-es' }),
                m.protocol ? button(tx(lang, 'saveProtocol'), () => host.post({ type: 'saveProtocol' }), { testId: 'experiment-save-protocol' }) : null,
            ].filter((n) => n !== null)),
        ]);
        const idInput = /** @type {HTMLInputElement} */ (h(doc, 'input', { className: 'xm-input', attrs: { id: 'xm-participant', value: m.suggestedId, autocomplete: 'off', spellcheck: 'false', 'data-testid': 'experiment-participant' } }));
        const groupSelect = /** @type {HTMLSelectElement} */ (h(doc, 'select', { className: 'xm-input', attrs: { id: 'xm-group', 'data-testid': 'experiment-group' } }, [
            h(doc, 'option', { text: tx(lang, 'groupAuto', { group: m.nextGroupIndex === null ? '-' : `G${m.nextGroupIndex + 1}` }), attrs: { value: '' } }),
            ...m.groups.map((g) => h(doc, 'option', { text: g.label, attrs: { value: String(g.index) } })),
        ]));
        const idError = h(doc, 'p', { className: 'xm-error', attrs: { role: 'alert', 'data-testid': 'experiment-participant-error' } });
        // A shown problem follows the typing, so a fixed code does not keep a stale error under it.
        idInput.addEventListener('input', () => {
            if (idError.textContent) {
                const problem = participantProblem(idInput.value, m.existingIds);
                idError.textContent = problem ? tx(lang, problem) : '';
            }
        });
        const start = button(tx(lang, 'start'), () => {
            const problem = participantProblem(idInput.value, m.existingIds);
            if (problem) {
                idError.textContent = tx(lang, problem);
                return;
            }
            host.post({ type: 'start', participantId: idInput.value.trim(), groupIndex: groupSelect.value === '' ? null : Number(groupSelect.value) });
        }, { primary: true, testId: 'experiment-start' });
        start.disabled = m.protocol === null || m.protocolErrors.length > 0;
        const startCard = h(doc, 'div', { className: 'xm-card' }, [
            h(doc, 'h2', { className: 'xm-sub', text: tx(lang, 'newSession') }),
            h(doc, 'div', { className: 'xm-field' }, [h(doc, 'label', { text: tx(lang, 'participant'), attrs: { for: 'xm-participant' } }), idInput, h(doc, 'span', { className: 'xm-muted', text: tx(lang, 'participantHint') })]),
            h(doc, 'div', { className: 'xm-field' }, [h(doc, 'label', { text: tx(lang, 'group'), attrs: { for: 'xm-group' } }), groupSelect]),
            idError,
            h(doc, 'div', { className: 'xm-actions' }, [start]),
        ]);
        const rows = m.sessions.map((s) => h(doc, 'tr', { attrs: { 'data-testid': `experiment-session-${s.participantId}` } }, [
            h(doc, 'td', { text: s.participantId }),
            h(doc, 'td', { text: `G${s.groupIndex + 1}` }),
            h(doc, 'td', { text: s.date }),
            h(doc, 'td', { text: `${tx(lang, s.status)} (${s.tasksDone}/${s.tasksTotal})` }),
            h(doc, 'td', { className: 'xm-muted', text: `${s.protocolId} ${s.protocolVersion}` }),
            h(doc, 'td', {}, [confirmButton(lang, tx(lang, 'deleteSession'), tx(lang, 'deleteConfirm', { participant: s.participantId }), () => host.post({ type: 'deleteSession', id: s.id }), { danger: true, testId: `experiment-delete-${s.participantId}` })]),
        ]));
        const sessionsCard = h(doc, 'div', { className: 'xm-card' }, [
            h(doc, 'h2', { className: 'xm-sub', text: tx(lang, 'sessions') }),
            m.sessions.length === 0 ? h(doc, 'p', { className: 'xm-muted', text: tx(lang, 'noSessions') }) : h(doc, 'div', { className: 'xm-scroll' }, [h(doc, 'table', { className: 'xm-table' }, [h(doc, 'tbody', {}, rows)])]),
            h(doc, 'div', { className: 'xm-actions' }, [(() => { const b = button(tx(lang, 'export'), () => host.post({ type: 'export' }), { testId: 'experiment-export' }); b.disabled = m.sessions.length === 0; return b; })()]),
        ]);
        return h(doc, 'div', { attrs: { 'data-testid': 'experiment-setup' } }, [
            h(doc, 'h1', { className: 'xm-title', text: tx(lang, 'setupTitle') }),
            h(doc, 'p', { className: 'xm-muted', text: tx(lang, 'setupIntro') }),
            protocolCard,
            startCard,
            sessionsCard,
        ]);
    };

    return {
        /** @param {ExperimentViewModel} model */
        update(model) {
            if (model.key === renderedKey) {
                return;
            }
            renderedKey = model.key;
            // #1050: pausing and resuming rebuild the screen; what was filled in at this place survives it.
            const kept = model.place !== null && model.place === renderedPlace ? snapshotForm(root) : null;
            renderedPlace = model.place;
            stopTimer();
            root.replaceChildren(...(model.mode === 'setup' ? [setupScreen(model)] : [recordingBar(model), sessionScreen(model)]));
            if (kept) {
                restoreForm(root, kept);
            }
            const again = kept?.focused ? /** @type {HTMLElement | null} */ (root.querySelector(`[data-testid="${kept.focused}"]`)) : null;
            // Keyboard and screen-reader users land on the new screen's first control, else on its heading.
            const first = again ?? /** @type {HTMLElement | null} */ (root.querySelector('[data-testid="experiment-answer"], [data-testid="experiment-answer-0"], [data-testid="experiment-continue"], [data-testid="experiment-consent-0"], .xm-item input, [data-testid="experiment-close"]'));
            if (first) {
                first.focus();
            } else if (model.mode !== 'setup') {
                const heading = /** @type {HTMLElement | null} */ (root.querySelector('.xm-title, .xm-prompt'));
                heading?.setAttribute('tabindex', '-1');
                heading?.focus();
            }
        },
        dispose() {
            stopTimer();
            root.replaceChildren();
        },
    };
}

/**
 * @typedef {{ fields: Map<string, { value: string; checked: boolean; touched: boolean }>; focused: string | null }} FormSnapshot
 */

/** @param {Element} node */
const fieldKey = (node) => {
    const input = /** @type {HTMLInputElement} */ (node);
    const choice = input.type === 'radio' || input.type === 'checkbox';
    return `${input.getAttribute('data-testid') ?? ''}|${input.id}|${input.name}|${choice ? input.value : ''}`;
};

/**
 * What is filled in on the screen, by field.
 * @param {HTMLElement} root
 * @returns {FormSnapshot}
 */
function snapshotForm(root) {
    /** @type {FormSnapshot['fields']} */
    const fields = new Map();
    for (const node of root.querySelectorAll('input, textarea, select')) {
        const input = /** @type {HTMLInputElement} */ (node);
        fields.set(fieldKey(input), { value: input.value, checked: input.checked, touched: !input.hasAttribute('data-untouched') });
    }
    const active = root.ownerDocument.activeElement;
    return { fields, focused: active && root.contains(active) ? active.getAttribute('data-testid') : null };
}

/**
 * Puts the snapshot back, firing the events the screen listens to so its own state follows.
 * @param {HTMLElement} root
 * @param {FormSnapshot} snapshot
 */
function restoreForm(root, snapshot) {
    const EventCtor = root.ownerDocument.defaultView?.Event ?? Event;
    for (const node of root.querySelectorAll('input, textarea, select')) {
        const input = /** @type {HTMLInputElement} */ (node);
        const saved = snapshot.fields.get(fieldKey(input));
        if (!saved) {
            continue;
        }
        const choice = input.type === 'radio' || input.type === 'checkbox';
        if (choice ? !saved.checked : (input.type === 'range' ? !saved.touched : saved.value === input.value)) {
            continue;
        }
        if (choice) {
            input.checked = true;
        } else {
            input.value = saved.value;
        }
        input.dispatchEvent(new EventCtor('input', { bubbles: true }));
        input.dispatchEvent(new EventCtor('change', { bubbles: true }));
    }
}

const ID_PROBLEM_TEXT = /** @type {const} */ ({ empty: 'idEmpty', format: 'idFormat', needsDigit: 'idNeedsDigit', taken: 'idTaken' });

/**
 * @param {string} id
 * @param {readonly string[]} existing
 * @returns {'idEmpty' | 'idFormat' | 'idNeedsDigit' | 'idTaken' | null}
 */
function participantProblem(id, existing) {
    const problem = participantIdProblem(id, existing);
    return problem === null ? null : ID_PROBLEM_TEXT[problem];
}
