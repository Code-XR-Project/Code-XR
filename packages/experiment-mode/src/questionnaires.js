// @ts-check
/**
 * Experiment mode: the standard questionnaires and their scoring.
 *
 * - SUS, the System Usability Scale (Brooke, 1996): ten 5-point items,
 *   score 0-100. Free to use with the source acknowledged. The English
 *   wording is Brooke's; the Spanish one is a working translation, not a
 *   validated version (see the study protocol's open decisions).
 * - NASA-TLX (Hart & Staveland, 1988), raw ("RTLX", Hart 2006): six
 *   subscales rated 0-100 in steps of 5, workload = their mean. The paired
 *   weighting step is left out on purpose (raw TLX is the common choice
 *   and halves the time). Developed by NASA, freely available.
 * - Preference: after the session, which condition the participant
 *   preferred and an optional comment.
 */

/** @typedef {import('./questionnaires').QuestionnaireDefinition} QuestionnaireDefinition */
/** @typedef {import('./protocol').StudyLanguage} StudyLanguage */
/** @typedef {import('./protocol').ExperimentProtocol} ExperimentProtocol */

const SUS_EN = [
    'I think that I would like to use this system frequently.',
    'I found the system unnecessarily complex.',
    'I thought the system was easy to use.',
    'I think that I would need the support of a technical person to be able to use this system.',
    'I found the various functions in this system were well integrated.',
    'I thought there was too much inconsistency in this system.',
    'I would imagine that most people would learn to use this system very quickly.',
    'I found the system very cumbersome to use.',
    'I felt very confident using the system.',
    'I needed to learn a lot of things before I could get going with this system.',
];

const SUS_ES = [
    'Creo que me gustaría usar este sistema con frecuencia.',
    'El sistema me pareció innecesariamente complejo.',
    'El sistema me pareció fácil de usar.',
    'Creo que necesitaría la ayuda de una persona con conocimientos técnicos para poder usar este sistema.',
    'Las distintas funciones del sistema me parecieron bien integradas.',
    'El sistema me pareció demasiado incoherente.',
    'Imagino que la mayoría de la gente aprendería a usar este sistema muy rápido.',
    'El sistema me pareció muy engorroso de usar.',
    'Me sentí muy seguro/a usando el sistema.',
    'Tuve que aprender muchas cosas antes de poder empezar a usar este sistema.',
];

const TLX = /** @type {const} */ ([
    { id: 'mental', en: ['Mental demand', 'How mentally demanding was the task?', 'Very low', 'Very high'], es: ['Exigencia mental', '¿Cuánta exigencia mental requirió la tarea?', 'Muy baja', 'Muy alta'] },
    { id: 'physical', en: ['Physical demand', 'How physically demanding was the task?', 'Very low', 'Very high'], es: ['Exigencia física', '¿Cuánta exigencia física requirió la tarea?', 'Muy baja', 'Muy alta'] },
    { id: 'temporal', en: ['Temporal demand', 'How hurried or rushed was the pace of the task?', 'Very low', 'Very high'], es: ['Exigencia temporal', '¿Cuánta prisa o presión de tiempo sentiste durante la tarea?', 'Muy baja', 'Muy alta'] },
    { id: 'performance', en: ['Performance', 'How successful were you in accomplishing what you were asked to do?', 'Perfect', 'Failure'], es: ['Rendimiento', '¿Con cuánto éxito lograste lo que se te pidió?', 'Perfecto', 'Fracaso'] },
    { id: 'effort', en: ['Effort', 'How hard did you have to work to accomplish your level of performance?', 'Very low', 'Very high'], es: ['Esfuerzo', '¿Cuánto tuviste que esforzarte para lograr ese rendimiento?', 'Muy bajo', 'Muy alto'] },
    { id: 'frustration', en: ['Frustration', 'How insecure, discouraged, irritated, stressed, and annoyed were you?', 'Very low', 'Very high'], es: ['Frustración', '¿Cuánta inseguridad, desánimo, irritación, estrés o molestia sentiste?', 'Muy baja', 'Muy alta'] },
]);

/**
 * A questionnaire's items in the protocol's language.
 * @param {'sus' | 'nasa-tlx' | 'preference'} id
 * @param {ExperimentProtocol} protocol
 * @returns {QuestionnaireDefinition}
 */
export function questionnaireDefinition(id, protocol) {
    const es = protocol.language === 'es';
    if (id === 'sus') {
        const anchors = es ? ['Totalmente en desacuerdo', 'Totalmente de acuerdo'] : ['Strongly disagree', 'Strongly agree'];
        return {
            id,
            title: es ? 'Usabilidad (SUS)' : 'Usability (SUS)',
            intro: es ? 'Piensa en la herramienta tal como la acabas de usar en este bloque.' : 'Think of the tool as you have just used it in this block.',
            items: (es ? SUS_ES : SUS_EN).map((text, index) => ({ id: `sus${index + 1}`, kind: 'likert', text, min: 1, max: 5, step: 1, anchors: /** @type {[string, string]} */ (anchors) })),
        };
    }
    if (id === 'nasa-tlx') {
        return {
            id,
            title: es ? 'Carga de trabajo (NASA-TLX)' : 'Workload (NASA-TLX)',
            intro: es ? 'Valora las tareas de este bloque en cada escala.' : 'Rate the tasks of this block on each scale.',
            items: TLX.map((item) => {
                const [label, text, low, high] = es ? item.es : item.en;
                return { id: `tlx_${item.id}`, kind: 'slider', label, text, min: 0, max: 100, step: 5, anchors: /** @type {[string, string]} */ ([low, high]) };
            }),
        };
    }
    const options = [...protocol.conditions.map((c) => c.title), es ? 'Sin preferencia' : 'No preference'];
    return {
        id: 'preference',
        title: es ? 'Para terminar' : 'To finish',
        intro: es ? 'No escribas datos personales en el comentario.' : 'Please do not write personal data in the comment.',
        items: [
            { id: 'preferred', kind: 'choice', text: es ? '¿Con qué condición preferiste trabajar?' : 'Which condition did you prefer to work with?', options },
            { id: 'comment', kind: 'comment', text: es ? 'Comentario (opcional)' : 'Comment (optional)', optional: true },
        ],
    };
}

/**
 * SUS score 0-100 from the ten answers (1-5), or null if any is missing.
 * Odd items count (answer - 1), even items (5 - answer); the sum times 2.5.
 * @param {Readonly<Record<string, unknown>>} responses
 * @returns {number | null}
 */
export function susScore(responses) {
    let sum = 0;
    for (let i = 1; i <= 10; i += 1) {
        const value = responses[`sus${i}`];
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) {
            return null;
        }
        sum += i % 2 === 1 ? value - 1 : 5 - value;
    }
    return sum * 2.5;
}

/**
 * Raw NASA-TLX workload 0-100 (the mean of the six subscales), or null if any is missing.
 * @param {Readonly<Record<string, unknown>>} responses
 * @returns {number | null}
 */
export function rawTlxScore(responses) {
    let sum = 0;
    for (const item of TLX) {
        const value = responses[`tlx_${item.id}`];
        if (typeof value !== 'number' || value < 0 || value > 100) {
            return null;
        }
        sum += value;
    }
    return Math.round((sum / TLX.length) * 100) / 100;
}

/**
 * Whether the responses answer every required item with an allowed value.
 * @param {QuestionnaireDefinition} definition
 * @param {Readonly<Record<string, unknown>>} responses
 */
export function questionnaireComplete(definition, responses) {
    return definition.items.every((item) => {
        const value = responses[item.id];
        if (item.kind === 'comment') {
            return value === undefined || typeof value === 'string';
        }
        if (item.kind === 'choice') {
            return typeof value === 'string' && (item.options ?? []).includes(value);
        }
        return typeof value === 'number' && value >= /** @type {number} */ (item.min) && value <= /** @type {number} */ (item.max);
    });
}

/**
 * The summary score of a questionnaire, when it has one.
 * @param {'sus' | 'nasa-tlx' | 'preference'} id
 * @param {Readonly<Record<string, unknown>>} responses
 * @returns {number | null}
 */
export function questionnaireScore(id, responses) {
    if (id === 'sus') {
        return susScore(responses);
    }
    if (id === 'nasa-tlx') {
        return rawTlxScore(responses);
    }
    return null;
}
