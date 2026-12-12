// @ts-check
/**
 * Experiment mode: scoring a task answer against the protocol's ground truth.
 * `correct` is true/false when the task has ground truth and null when it has
 * none (open tasks, or a protocol without the expected answer yet);
 * `score` is 0-1 (partial credit only for list answers, by F1).
 */

/** @typedef {import('./protocol').TaskAnswer} TaskAnswer */
/** @typedef {import('./scoring').AnswerScore} AnswerScore */

/**
 * Case, surrounding and repeated spaces, Windows separators and a leading ./ ignored.
 * @param {string} text
 */
export function normalizeAnswer(text) {
    return text.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The items of a list answer: one per line (commas and semicolons also split), normalised, without repeats or blanks.
 * @param {string} text
 * @returns {string[]}
 */
export function listItems(text) {
    return [...new Set(text.split(/[\n,;]+/).map(normalizeAnswer).filter((item) => item.length > 0))];
}

/**
 * @param {readonly string[]} given
 * @param {readonly string[]} expected
 */
function f1(given, expected) {
    if (given.length === 0 && expected.length === 0) {
        return 1;
    }
    const expectedSet = new Set(expected);
    const hits = given.filter((item) => expectedSet.has(item)).length;
    if (hits === 0) {
        return 0;
    }
    const precision = hits / given.length;
    const recall = hits / expected.length;
    return Math.round(((2 * precision * recall) / (precision + recall)) * 1000) / 1000;
}

/**
 * @param {TaskAnswer} answer the task's answer definition
 * @param {string} given what the participant entered
 * @returns {AnswerScore}
 */
export function scoreAnswer(answer, given) {
    if (answer.type === 'open' || answer.correct === undefined) {
        return { correct: null, score: null };
    }
    if (answer.type === 'choice') {
        const right = given === answer.correct;
        return { correct: right, score: right ? 1 : 0 };
    }
    if (answer.type === 'number') {
        const value = Number(given.trim().replace(',', '.'));
        const right = given.trim() !== '' && Number.isFinite(value) && Math.abs(value - answer.correct) <= (answer.tolerance ?? 0);
        return { correct: right, score: right ? 1 : 0 };
    }
    if (answer.type === 'text') {
        const right = answer.correct.map(normalizeAnswer).includes(normalizeAnswer(given));
        return { correct: right, score: right ? 1 : 0 };
    }
    const expected = [...new Set(answer.correct.map(normalizeAnswer))];
    const score = f1(listItems(given), expected);
    return { correct: score === 1, score };
}
