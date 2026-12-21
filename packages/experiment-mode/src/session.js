// @ts-check
/**
 * Experiment mode: one participant's session as a pure reducer. The host
 * keeps the state (plain JSON), applies each action with the current time
 * and saves the result, so a crash or a reload loses nothing and a session
 * file always holds the whole truth: the protocol as it was run, the
 * participant's pseudonymous id and group, every task's timing, answer and
 * score, the questionnaires and a timestamped event log.
 *
 * Privacy rules enforced here, whatever the host sends:
 * - nothing is recorded before the participant accepts every consent
 *   statement (`isRecording`); a declined session never leaves memory;
 * - agent prompts are counted and measured, their text is never kept;
 * - environment events carry only the fields listed in ENV_FIELDS;
 * - withdrawing ends the session as `withdrawn`, which the host deletes.
 *
 * Times are host epoch milliseconds (`now`); the log stores them relative to
 * the moment consent was given, so a file shows no wall-clock time but its
 * date.
 */

import { conditionAllows, tasksOfSet } from './protocol.js';
import { seededShuffle } from './counterbalance.js';
import { questionnaireComplete, questionnaireDefinition, questionnaireScore } from './questionnaires.js';
import { scoreAnswer } from './scoring.js';

/** @typedef {import('./protocol').ExperimentProtocol} ExperimentProtocol */
/** @typedef {import('./protocol').QuestionnaireId} QuestionnaireId */
/** @typedef {import('./counterbalance').StudyGroup} StudyGroup */
/** @typedef {import('./session').SessionState} SessionState */
/** @typedef {import('./session').SessionAction} SessionAction */
/** @typedef {import('./session').TaskRecord} TaskRecord */
/** @typedef {import('./session').EnvKind} EnvKind */
/** @typedef {import('./session').TaskCounters} TaskCounters */

export const SESSION_FORMAT = 'codexr-experiment-session';
export const SESSION_FORMAT_VERSION = 1;

/** Environment events a host may report, and the only data fields each keeps. */
export const ENV_FIELDS = Object.freeze(/** @type {Record<EnvKind, readonly string[]>} */ ({
    'agent.prompt': ['chars'],
    'agent.turnEnd': ['failed'],
    'scene.opened': ['analysis'],
    'scene.shown': [],
    'scene.hidden': [],
    'xr.entered': [],
    'xr.exited': [],
    'file.opened': ['path'],
    'test.run': ['failed'],
    'condition.violation': ['feature'],
}));

/** @returns {TaskCounters} */
function zeroCounters() {
    return { agentPrompts: 0, agentPromptChars: 0, agentTurns: 0, sceneOpens: 0, sceneVisibleMs: 0, xrEntries: 0, fileOpens: 0, testRuns: 0, violations: 0 };
}

/**
 * A new session, in memory only until consent is accepted.
 * @param {{ id: string; protocol: ExperimentProtocol; participantId: string; group: StudyGroup; host: string; hostVersion?: string; now: number }} options
 * @returns {SessionState}
 */
export function createSession(options) {
    const { protocol, participantId, group, now } = options;
    const blocks = group.blocks.map((plan) => {
        const listed = plan.taskSetIds.flatMap((setId) => tasksOfSet(protocol, setId).map((task) => task.id));
        const taskIds = protocol.taskOrder === 'shuffled' ? seededShuffle(listed, `${protocol.id}:${participantId}:${plan.conditionId}`) : listed;
        return { conditionId: plan.conditionId, taskSetIds: [...plan.taskSetIds], taskIds, startedAt: null, endedAt: null, questionnaires: {} };
    });
    return {
        format: SESSION_FORMAT,
        formatVersion: SESSION_FORMAT_VERSION,
        id: options.id,
        protocol,
        participantId: participantId.trim(),
        group: { index: group.index, label: group.label },
        host: options.host,
        hostVersion: options.hostVersion ?? null,
        createdAt: new Date(now).toISOString().slice(0, 10),
        phase: 'consent',
        consent: null,
        clockStart: now,
        blocks,
        cursor: { block: 0, task: 0, questionnaire: 0 },
        tasks: {},
        sessionQuestionnaires: {},
        paused: null,
        pausedTotalMs: 0,
        sceneVisibleSince: null,
        aborted: false,
        events: [],
    };
}

/**
 * Whether the session is being recorded now (consent accepted, not finished).
 * @param {SessionState} state
 */
export function isRecording(state) {
    return state.consent?.accepted === true && state.phase !== 'done' && state.phase !== 'withdrawn' && state.phase !== 'declined';
}

/**
 * Whether the session should be on disk at all.
 * @param {SessionState} state
 */
export function shouldPersist(state) {
    return state.consent?.accepted === true && state.phase !== 'withdrawn';
}

/**
 * @param {SessionState} state
 * @returns {string | null}
 */
export function currentConditionId(state) {
    if (state.phase === 'block-intro' || state.phase === 'task' || state.phase === 'questionnaire') {
        return state.blocks[state.cursor.block]?.conditionId ?? null;
    }
    return null;
}

/**
 * Whether a feature may be used now (always outside a block).
 * @param {SessionState} state
 * @param {'scene' | 'agent'} feature
 */
export function featureAllowed(state, feature) {
    const condition = currentConditionId(state);
    return condition === null || conditionAllows(state.protocol, condition, feature);
}

/** @param {SessionState} state */
function currentTaskId(state) {
    return state.phase === 'task' ? state.blocks[state.cursor.block]?.taskIds[state.cursor.task] ?? null : null;
}

/**
 * The record of the task on screen, if any.
 * @param {SessionState} state
 * @returns {TaskRecord | null}
 */
export function currentTask(state) {
    const id = currentTaskId(state);
    return id === null ? null : state.tasks[id] ?? null;
}

/**
 * @param {SessionState} state
 * @param {number} now
 * @param {string} kind
 * @param {Record<string, unknown>} [data]
 * @returns {SessionState}
 */
function log(state, now, kind, data) {
    const event = {
        t: now - state.clockStart,
        kind,
        block: state.phase === 'consent' || state.phase === 'intro' || state.phase === 'done' ? null : state.cursor.block,
        task: currentTaskId(state),
        ...(data && Object.keys(data).length > 0 ? { data } : {}),
    };
    return { ...state, events: [...state.events, event] };
}

/**
 * @param {SessionState} state
 * @param {string} taskId
 * @param {(record: TaskRecord) => TaskRecord} change
 * @returns {SessionState}
 */
function updateTask(state, taskId, change) {
    const record = state.tasks[taskId];
    return record ? { ...state, tasks: { ...state.tasks, [taskId]: change(record) } } : state;
}

/**
 * Starts the task at the cursor.
 * @param {SessionState} state
 * @param {number} now
 * @returns {SessionState}
 */
function showTask(state, now) {
    const block = /** @type {SessionState['blocks'][number]} */ (state.blocks[state.cursor.block]);
    const taskId = /** @type {string} */ (block.taskIds[state.cursor.task]);
    const task = state.protocol.tasks.find((t) => t.id === taskId);
    /** @type {TaskRecord} */
    const record = {
        taskId,
        blockIndex: state.cursor.block,
        order: state.cursor.task + 1,
        conditionId: block.conditionId,
        set: task?.set ?? '',
        status: 'active',
        shownAt: now - state.clockStart,
        endedAt: null,
        durationMs: null,
        activeMs: null,
        pausedMs: 0,
        answer: null,
        confidence: null,
        correct: null,
        score: null,
        counters: zeroCounters(),
    };
    const next = { ...state, phase: /** @type {const} */ ('task'), tasks: { ...state.tasks, [taskId]: record } };
    return log(next, now, 'task.shown');
}

/**
 * Time the scene was visible during the task, up to now.
 * @param {SessionState} state
 * @param {TaskRecord} record
 * @param {number} now
 */
function visibleOverlap(state, record, now) {
    if (state.sceneVisibleSince === null) {
        return 0;
    }
    const from = Math.max(state.sceneVisibleSince, state.clockStart + record.shownAt);
    return Math.max(0, now - from);
}

/**
 * @param {import('./protocol').TaskAnswer} answer
 */
export function hasGroundTruth(answer) {
    return answer.type !== 'open' && answer.correct !== undefined;
}

/**
 * Closes the task on screen with an outcome and moves the cursor.
 * @param {SessionState} state
 * @param {number} now
 * @param {'answered' | 'skipped' | 'timeout'} status
 * @param {{ value?: string; confidence?: number | null }} [answer]
 * @returns {SessionState}
 */
function endTask(state, now, status, answer = {}) {
    return currentTask(state) ? advanceAfterTask(closeTask(state, now, status, answer), now) : state;
}

/**
 * Closes the task on screen (timings, answer, score) without moving on.
 * @param {SessionState} state
 * @param {number} now
 * @param {'answered' | 'skipped' | 'timeout' | 'aborted'} status
 * @param {{ value?: string; confidence?: number | null }} [answer]
 * @returns {SessionState}
 */
function closeTask(state, now, status, answer = {}) {
    const record = currentTask(state);
    if (!record) {
        return state;
    }
    const definition = state.protocol.tasks.find((t) => t.id === record.taskId);
    const truth = definition ? hasGroundTruth(definition.answer) : false;
    // A skipped or timed-out task with ground truth counts as wrong (score 0); without it, unscored.
    // A task cut short because the researcher ended the session is unscored: nobody gave up on it.
    const scored = status === 'answered' && definition ? scoreAnswer(definition.answer, answer.value ?? '')
        : status === 'aborted' ? { correct: null, score: null }
            : { correct: truth ? false : null, score: truth ? 0 : null };
    const t = now - state.clockStart;
    const ongoingPause = state.paused ? now - state.paused.since : 0;
    const pausedMs = record.pausedMs + ongoingPause;
    const visible = visibleOverlap(state, record, now);
    let next = updateTask(state, record.taskId, (r) => ({
        ...r,
        status,
        endedAt: t,
        durationMs: t - r.shownAt,
        activeMs: t - r.shownAt - pausedMs,
        pausedMs,
        answer: status === 'answered' ? (answer.value ?? '') : null,
        confidence: answer.confidence ?? null,
        correct: scored.correct,
        score: scored.score,
        counters: { ...r.counters, sceneVisibleMs: r.counters.sceneVisibleMs + visible },
    }));
    next = log(next, now, `task.${status}`, status === 'answered' ? { correct: scored.correct } : {});
    return { ...next, paused: null, pausedTotalMs: next.pausedTotalMs + ongoingPause };
}

/**
 * Ends the session early: the task on screen is kept as "aborted" with its
 * timings, an open pause is closed, and a block in progress gets its end time.
 * @param {SessionState} state
 * @param {number} now
 * @returns {SessionState}
 */
function abortSession(state, now) {
    let next = state.phase === 'task' && currentTask(state) ? closeTask(state, now, 'aborted') : state;
    if (next.paused) {
        next = { ...next, paused: null, pausedTotalMs: next.pausedTotalMs + (now - next.paused.since) };
    }
    const t = now - next.clockStart;
    next = { ...next, blocks: next.blocks.map((b) => (b.startedAt !== null && b.endedAt === null ? { ...b, endedAt: t } : b)) };
    return finish({ ...next, aborted: true }, now);
}

/** @param {SessionState} state @returns {readonly QuestionnaireId[]} */
function afterBlock(state) {
    return state.protocol.questionnaires?.afterBlock ?? [];
}

/** @param {SessionState} state @returns {readonly QuestionnaireId[]} */
function afterSession(state) {
    return state.protocol.questionnaires?.afterSession ?? [];
}

/**
 * @param {SessionState} state
 * @param {number} now
 * @returns {SessionState}
 */
function advanceAfterTask(state, now) {
    const block = /** @type {SessionState['blocks'][number]} */ (state.blocks[state.cursor.block]);
    if (state.cursor.task + 1 < block.taskIds.length) {
        return showTask({ ...state, cursor: { ...state.cursor, task: state.cursor.task + 1 } }, now);
    }
    const ended = { ...state, blocks: state.blocks.map((b, i) => (i === state.cursor.block ? { ...b, endedAt: now - state.clockStart } : b)) };
    const logged = log(ended, now, 'block.ended');
    if (afterBlock(state).length > 0) {
        return { ...logged, phase: 'questionnaire', cursor: { ...logged.cursor, questionnaire: 0 } };
    }
    return nextBlock(logged, now);
}

/**
 * @param {SessionState} state
 * @param {number} now
 * @returns {SessionState}
 */
function nextBlock(state, now) {
    if (state.cursor.block + 1 < state.blocks.length) {
        return { ...state, phase: 'block-intro', cursor: { block: state.cursor.block + 1, task: 0, questionnaire: 0 } };
    }
    if (afterSession(state).length > 0) {
        return { ...state, phase: 'final-questionnaire', cursor: { ...state.cursor, questionnaire: 0 } };
    }
    return finish(state, now);
}

/**
 * @param {SessionState} state
 * @param {number} now
 * @returns {SessionState}
 */
function finish(state, now) {
    const closed = state.sceneVisibleSince === null ? state : { ...state, sceneVisibleSince: null };
    return log({ ...closed, phase: 'done' }, now, 'session.ended', { aborted: state.aborted });
}

/**
 * @param {SessionState} state
 * @param {number} now
 * @param {QuestionnaireId} id
 * @param {Readonly<Record<string, unknown>>} responses
 * @returns {SessionState}
 */
function submitQuestionnaire(state, now, id, responses) {
    const final = state.phase === 'final-questionnaire';
    const expected = (final ? afterSession(state) : afterBlock(state))[state.cursor.questionnaire];
    if (expected !== id || !questionnaireComplete(questionnaireDefinition(id, state.protocol), responses)) {
        return state;
    }
    const entry = { responses: { ...responses }, score: questionnaireScore(id, responses), at: now - state.clockStart };
    let next = final
        ? { ...state, sessionQuestionnaires: { ...state.sessionQuestionnaires, [id]: entry } }
        : { ...state, blocks: state.blocks.map((b, i) => (i === state.cursor.block ? { ...b, questionnaires: { ...b.questionnaires, [id]: entry } } : b)) };
    next = log(next, now, 'questionnaire.submitted', { questionnaire: id });
    const list = final ? afterSession(state) : afterBlock(state);
    if (state.cursor.questionnaire + 1 < list.length) {
        return { ...next, cursor: { ...next.cursor, questionnaire: next.cursor.questionnaire + 1 } };
    }
    return final ? finish(next, now) : nextBlock(next, now);
}

/**
 * Keeps only the allowed fields of an environment event, with bounded values.
 * @param {EnvKind} kind
 * @param {Readonly<Record<string, unknown>> | undefined} data
 * @returns {Record<string, unknown>}
 */
function cleanEnvData(kind, data) {
    /** @type {Record<string, unknown>} */
    const clean = {};
    for (const field of ENV_FIELDS[kind]) {
        const value = data?.[field];
        if (typeof value === 'number' && Number.isFinite(value)) {
            clean[field] = Math.max(0, Math.round(value));
        } else if (typeof value === 'boolean') {
            clean[field] = value;
        } else if (typeof value === 'string' && value.length > 0) {
            clean[field] = value.slice(0, 240);
        }
    }
    return clean;
}

/**
 * @param {TaskCounters} counters
 * @param {EnvKind} kind
 * @param {Record<string, unknown>} data
 * @returns {TaskCounters}
 */
function countEnv(counters, kind, data) {
    switch (kind) {
        case 'agent.prompt':
            return { ...counters, agentPrompts: counters.agentPrompts + 1, agentPromptChars: counters.agentPromptChars + (typeof data.chars === 'number' ? data.chars : 0) };
        case 'agent.turnEnd':
            return { ...counters, agentTurns: counters.agentTurns + 1 };
        case 'scene.opened':
            return { ...counters, sceneOpens: counters.sceneOpens + 1 };
        case 'xr.entered':
            return { ...counters, xrEntries: counters.xrEntries + 1 };
        case 'file.opened':
            return { ...counters, fileOpens: counters.fileOpens + 1 };
        case 'test.run':
            return { ...counters, testRuns: counters.testRuns + 1 };
        case 'condition.violation':
            return { ...counters, violations: counters.violations + 1 };
        default:
            return counters;
    }
}

/**
 * @param {SessionState} state
 * @param {number} now
 * @param {EnvKind} kind
 * @param {Readonly<Record<string, unknown>> | undefined} rawData
 * @returns {SessionState}
 */
function recordEnv(state, now, kind, rawData) {
    if (!isRecording(state) || !(kind in ENV_FIELDS)) {
        return state;
    }
    const data = cleanEnvData(kind, rawData);
    const record = currentTask(state);
    let next = state;
    if (kind === 'scene.shown' && state.sceneVisibleSince === null) {
        next = { ...next, sceneVisibleSince: now };
    } else if (kind === 'scene.hidden' && state.sceneVisibleSince !== null) {
        const visible = record ? visibleOverlap(state, record, now) : 0;
        next = { ...next, sceneVisibleSince: null };
        if (record) {
            next = updateTask(next, record.taskId, (r) => ({ ...r, counters: { ...r.counters, sceneVisibleMs: r.counters.sceneVisibleMs + visible } }));
        }
    } else if (kind === 'scene.shown' || kind === 'scene.hidden') {
        return state;
    }
    if (record) {
        next = updateTask(next, record.taskId, (r) => ({ ...r, counters: countEnv(r.counters, kind, data) }));
    }
    next = log(next, now, kind, data);
    const feature = kind === 'agent.prompt' ? 'agent' : kind === 'scene.opened' || kind === 'xr.entered' ? 'scene' : null;
    if (feature && !featureAllowed(state, feature)) {
        return recordEnv(next, now, 'condition.violation', { feature });
    }
    return next;
}

/**
 * @param {SessionState} state
 * @param {SessionAction} action
 * @param {number} now
 * @returns {SessionState}
 */
function reduceFlow(state, action, now) {
    switch (action.type) {
        case 'consent': {
            if (state.phase !== 'consent') {
                return state;
            }
            const all = action.accepted && action.statementsAccepted === state.protocol.consent.statements.length;
            if (!all) {
                return { ...state, phase: 'declined', consent: { accepted: false, statements: state.protocol.consent.statements.length } };
            }
            const started = { ...state, clockStart: now, consent: { accepted: true, statements: state.protocol.consent.statements.length } };
            return log({ ...started, phase: state.protocol.introduction ? 'intro' : 'block-intro' }, now, 'consent.accepted');
        }
        case 'continue':
            if (state.phase === 'intro') {
                return { ...state, phase: 'block-intro' };
            }
            if (state.phase === 'block-intro') {
                const blocks = state.blocks.map((b, i) => (i === state.cursor.block ? { ...b, startedAt: now - state.clockStart } : b));
                return showTask(log({ ...state, blocks }, now, 'block.started', { condition: state.blocks[state.cursor.block]?.conditionId ?? '' }), now);
            }
            return state;
        case 'answer':
            return state.phase === 'task' && !state.paused ? endTask(state, now, 'answered', { value: action.value, confidence: validConfidence(action.confidence) }) : state;
        case 'skip':
            return state.phase === 'task' ? endTask(state, now, 'skipped') : state;
        case 'timeout':
            return state.phase === 'task' && !state.paused && remainingMs(state, now) === 0 ? endTask(state, now, 'timeout') : state;
        case 'questionnaire':
            return state.phase === 'questionnaire' || state.phase === 'final-questionnaire' ? submitQuestionnaire(state, now, action.id, action.responses) : state;
        default:
            return state;
    }
}

/** @param {unknown} value */
function validConfidence(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
}

/**
 * Applies an action at time `now` (host epoch ms). Invalid actions leave the state as it was.
 * @param {SessionState} state
 * @param {SessionAction} action
 * @param {number} now
 * @returns {SessionState}
 */
export function reduceSession(state, action, now) {
    if (state.phase === 'done' || state.phase === 'withdrawn' || state.phase === 'declined') {
        return state;
    }
    switch (action.type) {
        case 'env':
            return recordEnv(state, now, action.kind, action.data);
        case 'pause':
            return isRecording(state) && !state.paused ? log({ ...state, paused: { since: now } }, now, 'session.paused') : state;
        case 'resume': {
            if (!state.paused) {
                return state;
            }
            const pausedFor = now - state.paused.since;
            const record = currentTask(state);
            const next = record ? updateTask(state, record.taskId, (r) => ({ ...r, pausedMs: r.pausedMs + pausedFor })) : state;
            return log({ ...next, paused: null, pausedTotalMs: next.pausedTotalMs + pausedFor }, now, 'session.resumed');
        }
        case 'withdraw':
            return { ...state, phase: 'withdrawn' };
        case 'abort':
            return isRecording(state) ? abortSession(state, now) : { ...state, phase: 'declined' };
        default:
            return reduceFlow(state, action, now);
    }
}

/**
 * Milliseconds left on the task on screen, or null without a limit. Pauses stop the clock.
 * @param {SessionState} state
 * @param {number} now
 * @returns {number | null}
 */
export function remainingMs(state, now) {
    const record = currentTask(state);
    const limit = record ? state.protocol.tasks.find((t) => t.id === record.taskId)?.timeLimitSec : undefined;
    if (!record || limit === undefined) {
        return null;
    }
    const at = state.paused ? state.paused.since : now;
    const elapsed = at - state.clockStart - record.shownAt - record.pausedMs;
    return Math.max(0, limit * 1000 - elapsed);
}

/**
 * The questionnaire on screen, if any.
 * @param {SessionState} state
 * @returns {QuestionnaireId | null}
 */
export function currentQuestionnaire(state) {
    if (state.phase === 'questionnaire') {
        return afterBlock(state)[state.cursor.questionnaire] ?? null;
    }
    if (state.phase === 'final-questionnaire') {
        return afterSession(state)[state.cursor.questionnaire] ?? null;
    }
    return null;
}
