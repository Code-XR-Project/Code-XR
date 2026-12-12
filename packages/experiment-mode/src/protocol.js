// @ts-check
/**
 * Experiment mode: the study protocol a researcher writes (or takes from the
 * example) and its validation. A protocol says which conditions are compared
 * (for example "with the XR code city" and "without it"), which tasks the
 * participant answers, what counts as the right answer for each, which
 * questionnaires follow each block, and the consent text shown before
 * anything is recorded. It is plain JSON, so it can live in the study's own
 * repository and be cited in the thesis as it was run.
 *
 * Messages here are for the researcher (English); nothing is shown to
 * participants from this module. No imports, no host APIs.
 */

/** @typedef {import('./protocol').ExperimentProtocol} ExperimentProtocol */
/** @typedef {import('./protocol').ExperimentTask} ExperimentTask */
/** @typedef {import('./protocol').ProtocolValidation} ProtocolValidation */

export const PROTOCOL_SCHEMA = 'codexr-experiment-protocol';
export const PROTOCOL_SCHEMA_VERSION = 1;

export const ANSWER_TYPES = Object.freeze(/** @type {const} */ (['choice', 'number', 'text', 'list', 'open']));
export const DESIGNS = Object.freeze(/** @type {const} */ (['within', 'between']));
export const LANGUAGES = Object.freeze(/** @type {const} */ (['en', 'es']));
export const KNOWN_QUESTIONNAIRES = Object.freeze(/** @type {const} */ (['nasa-tlx', 'sus', 'preference']));
/** Features a condition can turn off; the host enforces them while that condition's block runs. */
export const CONDITION_FEATURES = Object.freeze(/** @type {const} */ (['scene', 'agent']));

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** @param {unknown} value */
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value */
function nonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

/** @param {unknown} value */
function stringList(value) {
    return Array.isArray(value) && value.every(nonEmptyString);
}

/**
 * @param {Record<string, unknown>} answer
 * @param {string} where
 * @param {string[]} errors
 */
function checkAnswer(answer, where, errors) {
    const type = answer.type;
    if (typeof type !== 'string' || !(/** @type {readonly string[]} */ (ANSWER_TYPES)).includes(type)) {
        errors.push(`${where}.answer.type must be one of ${ANSWER_TYPES.join(', ')}.`);
        return;
    }
    if (type === 'choice') {
        if (!stringList(answer.options) || /** @type {string[]} */ (answer.options).length < 2) {
            errors.push(`${where}.answer.options must list at least two choices.`);
        } else if (answer.correct !== undefined && !(/** @type {string[]} */ (answer.options)).includes(/** @type {string} */ (answer.correct))) {
            errors.push(`${where}.answer.correct must be one of its options.`);
        }
    } else if (type === 'number') {
        if (answer.correct !== undefined && typeof answer.correct !== 'number') {
            errors.push(`${where}.answer.correct must be a number.`);
        }
        if (answer.tolerance !== undefined && (typeof answer.tolerance !== 'number' || answer.tolerance < 0)) {
            errors.push(`${where}.answer.tolerance must be a number of at least 0.`);
        }
    } else if (type === 'text') {
        if (answer.correct !== undefined && !stringList(answer.correct)) {
            errors.push(`${where}.answer.correct must be a list of accepted answers.`);
        }
    } else if (type === 'list') {
        if (answer.correct !== undefined && !stringList(answer.correct)) {
            errors.push(`${where}.answer.correct must be a list of the expected items.`);
        }
    }
}

/**
 * @param {unknown} raw
 * @param {number} index
 * @param {Set<string>} setIds
 * @param {Set<string>} taskIds
 * @param {string[]} errors
 */
function checkTask(raw, index, setIds, taskIds, errors) {
    const where = `tasks[${index}]`;
    if (!isObject(raw)) {
        errors.push(`${where} must be an object.`);
        return;
    }
    const task = /** @type {Record<string, unknown>} */ (raw);
    if (typeof task.id !== 'string' || !ID.test(task.id)) {
        errors.push(`${where}.id must be a short identifier (letters, digits, . _ -).`);
    } else if (taskIds.has(task.id)) {
        errors.push(`${where}.id "${task.id}" is used twice.`);
    } else {
        taskIds.add(task.id);
    }
    if (typeof task.set !== 'string' || !setIds.has(task.set)) {
        errors.push(`${where}.set must name one of the task sets.`);
    }
    if (!nonEmptyString(task.title) || !nonEmptyString(task.prompt)) {
        errors.push(`${where} needs a title and a prompt.`);
    }
    if (task.timeLimitSec !== undefined && (typeof task.timeLimitSec !== 'number' || task.timeLimitSec < 10)) {
        errors.push(`${where}.timeLimitSec must be a number of seconds, at least 10.`);
    }
    if (!isObject(task.answer)) {
        errors.push(`${where}.answer must be an object.`);
        return;
    }
    checkAnswer(/** @type {Record<string, unknown>} */ (task.answer), where, errors);
}

/**
 * @param {unknown} list
 * @param {string} name
 * @param {string[]} errors
 * @returns {Set<string>}
 */
function checkIdList(list, name, errors) {
    const ids = new Set();
    if (!Array.isArray(list) || list.length === 0) {
        errors.push(`${name} must be a non-empty list.`);
        return ids;
    }
    list.forEach((item, index) => {
        if (!isObject(item) || typeof item.id !== 'string' || !ID.test(item.id) || !nonEmptyString(item.title)) {
            errors.push(`${name}[${index}] needs an id and a title.`);
        } else if (ids.has(item.id)) {
            errors.push(`${name}[${index}].id "${item.id}" is used twice.`);
        } else {
            ids.add(item.id);
        }
    });
    return ids;
}

/**
 * @param {Record<string, unknown>} p
 * @param {string[]} errors
 */
function checkHeader(p, errors) {
    if (p.schema !== PROTOCOL_SCHEMA || p.schemaVersion !== PROTOCOL_SCHEMA_VERSION) {
        errors.push(`schema must be "${PROTOCOL_SCHEMA}" with schemaVersion ${PROTOCOL_SCHEMA_VERSION}.`);
    }
    if (typeof p.id !== 'string' || !ID.test(p.id)) {
        errors.push('id must be a short identifier (letters, digits, . _ -).');
    }
    if (!nonEmptyString(p.version) || !nonEmptyString(p.title)) {
        errors.push('version and title are required.');
    }
    if (typeof p.language !== 'string' || !(/** @type {readonly string[]} */ (LANGUAGES)).includes(p.language)) {
        errors.push(`language must be one of ${LANGUAGES.join(', ')}.`);
    }
    if (typeof p.design !== 'string' || !(/** @type {readonly string[]} */ (DESIGNS)).includes(p.design)) {
        errors.push(`design must be one of ${DESIGNS.join(', ')}.`);
    }
}

/**
 * @param {Record<string, unknown>} p
 * @param {string[]} errors
 */
function checkConsent(p, errors) {
    const consent = p.consent;
    if (!isObject(consent)) {
        errors.push('consent is required: nothing is recorded before the participant agrees to it.');
        return;
    }
    const c = /** @type {Record<string, unknown>} */ (consent);
    if (!nonEmptyString(c.title) || !stringList(c.paragraphs) || !stringList(c.statements) || /** @type {string[]} */ (c.statements).length === 0) {
        errors.push('consent needs a title, paragraphs and at least one statement the participant ticks.');
    }
}

/**
 * @param {Record<string, unknown>} p
 * @param {string[]} errors
 */
function checkQuestionnaires(p, errors) {
    const q = p.questionnaires;
    if (q === undefined) {
        return;
    }
    if (!isObject(q)) {
        errors.push('questionnaires must be an object with afterBlock and afterSession lists.');
        return;
    }
    for (const key of ['afterBlock', 'afterSession']) {
        const list = /** @type {Record<string, unknown>} */ (q)[key];
        if (list === undefined) {
            continue;
        }
        if (!Array.isArray(list) || !list.every((id) => (/** @type {readonly unknown[]} */ (KNOWN_QUESTIONNAIRES)).includes(id))) {
            errors.push(`questionnaires.${key} may only list ${KNOWN_QUESTIONNAIRES.join(', ')}.`);
        }
    }
}

/**
 * @param {Record<string, unknown>} p
 * @param {string[]} errors
 */
function checkConditionFeatures(p, errors) {
    /** @type {unknown[]} */ (p.conditions).forEach((condition, index) => {
        const features = isObject(condition) ? /** @type {Record<string, unknown>} */ (condition).features : undefined;
        if (features === undefined) {
            return;
        }
        if (!isObject(features) || !Object.entries(/** @type {object} */ (features)).every(([key, value]) => (/** @type {readonly string[]} */ (CONDITION_FEATURES)).includes(key) && typeof value === 'boolean')) {
            errors.push(`conditions[${index}].features may only set ${CONDITION_FEATURES.join(', ')} to true or false.`);
        }
    });
}

/**
 * Checks a protocol as parsed from JSON. Every problem is listed at once, so a
 * researcher fixes the file in one pass.
 * @param {unknown} raw
 * @returns {ProtocolValidation}
 */
export function validateProtocol(raw) {
    /** @type {string[]} */
    const errors = [];
    if (!isObject(raw)) {
        return { ok: false, errors: ['The protocol must be a JSON object.'] };
    }
    const p = /** @type {Record<string, unknown>} */ (raw);
    checkHeader(p, errors);
    const conditionIds = checkIdList(p.conditions, 'conditions', errors);
    const setIds = checkIdList(p.taskSets, 'taskSets', errors);
    if (Array.isArray(p.conditions)) {
        checkConditionFeatures(p, errors);
    }
    if (p.design === 'within' && conditionIds.size > 0 && setIds.size > 0 && conditionIds.size !== setIds.size) {
        errors.push('A within-subjects design needs one task set per condition, so no task is answered twice.');
    }
    const taskIds = new Set();
    if (!Array.isArray(p.tasks) || p.tasks.length === 0) {
        errors.push('tasks must be a non-empty list.');
    } else {
        p.tasks.forEach((task, index) => checkTask(task, index, setIds, taskIds, errors));
        for (const set of setIds) {
            if (!p.tasks.some((task) => isObject(task) && task.set === set)) {
                errors.push(`Task set "${set}" has no tasks.`);
            }
        }
    }
    if (p.taskOrder !== undefined && p.taskOrder !== 'fixed' && p.taskOrder !== 'shuffled') {
        errors.push('taskOrder must be "fixed" or "shuffled".');
    }
    checkConsent(p, errors);
    checkQuestionnaires(p, errors);
    return errors.length > 0 ? { ok: false, errors } : { ok: true, protocol: /** @type {ExperimentProtocol} */ (/** @type {unknown} */ (p)) };
}

/**
 * Parses and checks a protocol file's text.
 * @param {string} text
 * @returns {ProtocolValidation}
 */
export function parseProtocol(text) {
    let raw;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        return { ok: false, errors: [`The protocol is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
    }
    return validateProtocol(raw);
}

/**
 * The tasks of one set, in the protocol's order.
 * @param {ExperimentProtocol} protocol
 * @param {string} setId
 * @returns {ExperimentTask[]}
 */
export function tasksOfSet(protocol, setId) {
    return protocol.tasks.filter((task) => task.set === setId);
}

/**
 * Whether a feature is on in a condition (features are on unless the condition turns them off).
 * @param {ExperimentProtocol} protocol
 * @param {string} conditionId
 * @param {'scene' | 'agent'} feature
 */
export function conditionAllows(protocol, conditionId, feature) {
    const condition = protocol.conditions.find((c) => c.id === conditionId);
    return condition?.features?.[feature] !== false;
}
