// @ts-check
/**
 * Experiment mode: who does what, in which order. Within-subjects designs
 * cross a balanced Latin square of the conditions (Williams design: every
 * condition comes first equally often and follows every other equally often,
 * which balances first-order carry-over) with a cyclic Latin square of the
 * task sets (each set is done under each condition equally often). Group k
 * is taken by the k-th participant modulo the number of groups, so a study
 * balanced in full needs a multiple of that number of participants.
 *
 * Between-subjects designs have one group per condition and every task set.
 *
 * Participant ids are pseudonyms: the researcher keeps the key to names (if
 * any) outside the tool. An id must contain a digit, so a name typed by
 * mistake is refused.
 */

/** @typedef {import('./protocol').ExperimentProtocol} ExperimentProtocol */
/** @typedef {import('./counterbalance').StudyGroup} StudyGroup */

/**
 * Rows of a balanced Latin square of n items (n rows when n is even, 2n when odd).
 * @param {number} n
 * @returns {number[][]}
 */
export function balancedLatinSquare(n) {
    /** @type {number[][]} */
    const rows = [];
    for (let row = 0; row < n; row += 1) {
        /** @type {number[]} */
        const sequence = [];
        for (let j = 0; j < n; j += 1) {
            const base = j === 0 ? 0 : j % 2 === 1 ? (j + 1) / 2 : n - j / 2;
            sequence.push((base + row) % n);
        }
        rows.push(sequence);
    }
    if (n % 2 === 1) {
        for (let row = 0; row < n; row += 1) {
            rows.push([.../** @type {number[]} */ (rows[row])].reverse());
        }
    }
    return rows;
}

/**
 * Rows of a cyclic Latin square of n items.
 * @param {number} n
 * @returns {number[][]}
 */
export function cyclicLatinSquare(n) {
    return Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, column) => (row + column) % n));
}

/**
 * Every group of the protocol's design, in assignment order.
 * @param {ExperimentProtocol} protocol
 * @returns {StudyGroup[]}
 */
export function studyGroups(protocol) {
    const conditions = protocol.conditions.map((c) => c.id);
    const sets = protocol.taskSets.map((s) => s.id);
    if (protocol.design === 'between') {
        return conditions.map((conditionId, index) => ({
            index,
            label: `G${index + 1}: ${conditionId} (${sets.join('+')})`,
            blocks: [{ conditionId, taskSetIds: sets }],
        }));
    }
    /** @type {StudyGroup[]} */
    const groups = [];
    for (const conditionRow of balancedLatinSquare(conditions.length)) {
        for (const setRow of cyclicLatinSquare(sets.length)) {
            const blocks = conditionRow.map((c, position) => ({
                conditionId: /** @type {string} */ (conditions[c]),
                taskSetIds: [/** @type {string} */ (sets[/** @type {number} */ (setRow[position])])],
            }));
            const index = groups.length;
            groups.push({ index, label: `G${index + 1}: ${blocks.map((b) => `${b.conditionId}/${b.taskSetIds.join('+')}`).join(' → ')}`, blocks });
        }
    }
    return groups;
}

/**
 * The group of the participant who comes `ordinal`-th (0-based) to the study.
 * @param {ExperimentProtocol} protocol
 * @param {number} ordinal
 * @returns {StudyGroup}
 */
export function groupForOrdinal(protocol, ordinal) {
    const groups = studyGroups(protocol);
    const safe = Number.isInteger(ordinal) && ordinal >= 0 ? ordinal : 0;
    return /** @type {StudyGroup} */ (groups[safe % groups.length]);
}

/**
 * The next group to fill: the first among those with the fewest sessions
 * already recorded (withdrawn sessions are deleted, so they free their slot).
 * @param {ExperimentProtocol} protocol
 * @param {readonly number[]} usedGroupIndexes
 * @returns {StudyGroup}
 */
export function nextGroup(protocol, usedGroupIndexes) {
    const groups = studyGroups(protocol);
    const counts = groups.map((g) => usedGroupIndexes.filter((i) => i === g.index).length);
    const fewest = Math.min(...counts);
    return /** @type {StudyGroup} */ (groups[counts.indexOf(fewest)]);
}

/**
 * A 32-bit hash of a string (FNV-1a).
 * @param {string} text
 */
function hash(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/**
 * A repeatable shuffle (mulberry32 seeded by the text), so the order a
 * participant saw can be rebuilt from their id.
 * @template T
 * @param {readonly T[]} items
 * @param {string} seed
 * @returns {T[]}
 */
export function seededShuffle(items, seed) {
    let state = hash(seed);
    const random = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [result[i], result[j]] = [/** @type {T} */ (result[j]), /** @type {T} */ (result[i])];
    }
    return result;
}

const PARTICIPANT_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/;

/**
 * Why an id cannot be used, or null when it can.
 * @param {string} id
 * @param {readonly string[]} [existing]
 * @returns {'empty' | 'format' | 'needsDigit' | 'taken' | null}
 */
export function participantIdProblem(id, existing = []) {
    const trimmed = id.trim();
    if (trimmed.length === 0) {
        return 'empty';
    }
    if (!PARTICIPANT_ID.test(trimmed)) {
        return 'format';
    }
    if (!/\d/.test(trimmed)) {
        return 'needsDigit';
    }
    if (existing.some((other) => other.toLowerCase() === trimmed.toLowerCase())) {
        return 'taken';
    }
    return null;
}

/**
 * The next free id of the form P01, P02, ...
 * @param {readonly string[]} existing
 */
export function suggestParticipantId(existing) {
    const taken = new Set(existing.map((id) => id.toUpperCase()));
    for (let n = 1; ; n += 1) {
        const id = `P${String(n).padStart(2, '0')}`;
        if (!taken.has(id)) {
            return id;
        }
    }
}
