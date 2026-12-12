// @ts-check
/**
 * Experiment mode: what the experiment screens show, computed from the
 * session state (participant) or from the researcher's store (setup). Both
 * hosts send these plain objects to the shared view (view.js), the IDE
 * inside its renderer, the extension through a webview message.
 *
 * `key` changes only when the screen must be rebuilt (phase, position,
 * pause), so environment events that only move counters never wipe an
 * answer being typed. `place` is the key without the pause: a rebuild at
 * the same place (pause, resume) keeps what was already filled in.
 */

import { featureAllowed, currentQuestionnaire, currentTask, isRecording, remainingMs } from './session.js';
import { questionnaireDefinition } from './questionnaires.js';
import { studyGroups } from './counterbalance.js';

/** @typedef {import('./session').SessionState} SessionState */
/** @typedef {import('./protocol').ExperimentProtocol} ExperimentProtocol */
/** @typedef {import('./viewModel').ParticipantViewModel} ParticipantViewModel */
/** @typedef {import('./viewModel').SetupViewModel} SetupViewModel */
/** @typedef {import('./viewModel').SessionSummary} SessionSummary */

/**
 * @param {SessionState} state
 * @param {number} now
 * @returns {ParticipantViewModel}
 */
export function participantViewModel(state, now) {
    const { protocol, cursor } = state;
    const block = state.blocks[cursor.block];
    const condition = block ? protocol.conditions.find((c) => c.id === block.conditionId) : undefined;
    const record = currentTask(state);
    const task = record ? protocol.tasks.find((t) => t.id === record.taskId) : undefined;
    const questionnaireId = currentQuestionnaire(state);
    const place = `${state.id}|${state.phase}|${cursor.block}|${cursor.task}|${cursor.questionnaire}`;
    return {
        mode: 'session',
        key: `${place}|${state.paused ? 1 : 0}`,
        place,
        language: protocol.language,
        phase: state.phase,
        recording: isRecording(state),
        paused: state.paused !== null,
        aborted: state.aborted,
        participantId: state.participantId,
        title: protocol.title,
        consent: protocol.consent,
        introduction: protocol.introduction ?? null,
        sceneOff: !featureAllowed(state, 'scene'),
        block: block && condition ? { n: cursor.block + 1, total: state.blocks.length, title: condition.title, description: condition.description ?? null } : null,
        task: record && task && block ? {
            id: task.id,
            n: cursor.task + 1,
            total: block.taskIds.length,
            title: task.title,
            prompt: task.prompt,
            answer: task.answer.type === 'choice' ? { type: 'choice', options: task.answer.options } : task.answer.type === 'number' ? { type: 'number', unit: task.answer.unit ?? null } : { type: task.answer.type },
            askConfidence: task.askConfidence !== false,
            remainingMs: remainingMs(state, now),
        } : null,
        questionnaire: questionnaireId ? questionnaireDefinition(questionnaireId, protocol) : null,
    };
}

/**
 * A session as the researcher's list shows it.
 * @param {SessionState} state
 * @returns {SessionSummary}
 */
export function sessionSummary(state) {
    const tasks = Object.values(state.tasks);
    return {
        id: state.id,
        participantId: state.participantId,
        protocolId: state.protocol.id,
        protocolVersion: state.protocol.version,
        groupIndex: state.group.index,
        groupLabel: state.group.label,
        date: state.createdAt,
        status: state.phase === 'done' ? (state.aborted ? 'incomplete' : 'complete') : 'inProgress',
        tasksDone: tasks.filter((t) => t.status !== 'active').length,
        tasksTotal: state.blocks.reduce((a, b) => a + b.taskIds.length, 0),
    };
}

/**
 * The researcher's setup screen.
 * @param {{ language: 'en' | 'es'; protocol: ExperimentProtocol | null; protocolSource: string | null; protocolErrors: readonly string[]; sessions: readonly SessionSummary[]; suggestedId: string; nextGroupIndex: number | null; exampleLanguage: 'en' | 'es' }} input
 * @returns {SetupViewModel}
 */
export function setupViewModel(input) {
    const groups = input.protocol ? studyGroups(input.protocol).map((g) => ({ index: g.index, label: g.label })) : [];
    return {
        mode: 'setup',
        place: null,
        key: `setup|${input.protocol?.id ?? ''}|${input.protocol?.version ?? ''}|${input.protocolErrors.length}|${input.sessions.map((s) => `${s.id}:${s.status}`).join(',')}`,
        language: input.language,
        protocol: input.protocol ? { id: input.protocol.id, version: input.protocol.version, title: input.protocol.title, design: input.protocol.design, conditions: input.protocol.conditions.map((c) => c.title), tasks: input.protocol.tasks.length, language: input.protocol.language } : null,
        protocolSource: input.protocolSource,
        protocolErrors: input.protocolErrors,
        groups,
        nextGroupIndex: input.nextGroupIndex,
        suggestedId: input.suggestedId,
        sessions: input.sessions,
        existingIds: input.sessions.filter((s) => s.protocolId === input.protocol?.id).map((s) => s.participantId),
        exampleLanguage: input.exampleLanguage,
    };
}

const SIMPLE_ACTIONS = new Set(['continue', 'skip', 'timeout', 'pause', 'resume', 'withdraw', 'abort']);
const QUESTIONNAIRE_IDS = new Set(['nasa-tlx', 'sus', 'preference']);

/**
 * @param {unknown} raw
 * @returns {import('./session').SessionAction | null}
 */
function toAction(raw) {
    if (typeof raw !== 'object' || raw === null) {
        return null;
    }
    const a = /** @type {Record<string, unknown>} */ (raw);
    if (typeof a.type === 'string' && SIMPLE_ACTIONS.has(a.type)) {
        return /** @type {import('./session').SessionAction} */ ({ type: a.type });
    }
    if (a.type === 'consent' && typeof a.accepted === 'boolean' && typeof a.statementsAccepted === 'number') {
        return { type: 'consent', accepted: a.accepted, statementsAccepted: a.statementsAccepted };
    }
    if (a.type === 'answer' && typeof a.value === 'string' && a.value.length <= 10_000) {
        return { type: 'answer', value: a.value, confidence: typeof a.confidence === 'number' ? a.confidence : null };
    }
    if (a.type === 'questionnaire' && typeof a.id === 'string' && QUESTIONNAIRE_IDS.has(a.id) && typeof a.responses === 'object' && a.responses !== null) {
        const responses = Object.fromEntries(Object.entries(/** @type {Record<string, unknown>} */ (a.responses))
            .filter(([, v]) => typeof v === 'number' || (typeof v === 'string' && v.length <= 4000)));
        return { type: 'questionnaire', id: /** @type {import('./protocol').QuestionnaireId} */ (a.id), responses };
    }
    return null;
}

/**
 * A message from the view, checked field by field (the host never trusts the page). Environment events never come this way.
 * @param {unknown} raw
 * @returns {import('./viewModel').ExperimentViewMessage | null}
 */
export function toViewMessage(raw) {
    if (typeof raw !== 'object' || raw === null) {
        return null;
    }
    const m = /** @type {Record<string, unknown>} */ (raw);
    switch (m.type) {
        case 'action': {
            const action = toAction(m.action);
            return action ? { type: 'action', action } : null;
        }
        case 'start':
            return typeof m.participantId === 'string' && (m.groupIndex === null || (typeof m.groupIndex === 'number' && Number.isInteger(m.groupIndex) && m.groupIndex >= 0))
                ? { type: 'start', participantId: m.participantId.slice(0, 32), groupIndex: /** @type {number | null} */ (m.groupIndex) }
                : null;
        case 'useExample':
            return m.language === 'en' || m.language === 'es' ? { type: 'useExample', language: m.language } : null;
        case 'deleteSession':
            return typeof m.id === 'string' && /^[A-Za-z0-9._-]{1,160}$/.test(m.id) ? { type: 'deleteSession', id: m.id } : null;
        case 'loadProtocol':
        case 'saveProtocol':
        case 'export':
        case 'close':
            return { type: m.type };
        default:
            return null;
    }
}
