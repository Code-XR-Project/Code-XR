// @ts-check
/**
 * Experiment mode: the words of the experiment screens, in English and
 * Spanish. The participant's screens follow the protocol's language (a study
 * runs in one language whatever the IDE's), the researcher's setup screen
 * the host's. The protocol's own texts (consent, tasks) come from the
 * protocol.
 */

/** @typedef {import('./strings').ExperimentStrings} ExperimentStrings */

/** @type {Record<'en' | 'es', ExperimentStrings>} */
export const STRINGS = {
    en: {
        recording: 'Recording',
        recordingOf: 'Recording session of {participant}',
        notRecording: 'Not recording',
        paused: 'Paused',
        pause: 'Pause',
        resume: 'Resume',
        withdraw: 'Withdraw',
        withdrawConfirm: 'Withdraw from the study? Everything recorded in this session is deleted now.',
        endEarly: 'End session',
        endEarlyConfirm: 'End this session now? What was recorded is kept, marked as incomplete.',
        consentAgree: 'I agree, start',
        consentDecline: 'I do not agree',
        consentHint: 'Tick every statement to take part. Nothing has been recorded yet.',
        declined: 'Thank you. Nothing was recorded. You may close this view.',
        withdrawn: 'You have withdrawn. Everything recorded in this session has been deleted.',
        continue: 'Continue',
        startBlock: 'Start',
        blockOf: 'Part {n} of {total}',
        taskOf: 'Question {n} of {total}',
        timeLeft: 'Time left: {time}',
        answerLabel: 'Your answer',
        listHint: 'One item per line.',
        numberHint: 'A number.',
        confidence: 'How sure are you of this answer?',
        confidenceLow: 'Not at all',
        confidenceHigh: 'Completely',
        submit: 'Submit answer',
        skip: 'I give up on this one',
        skipConfirm: 'Skip this question? You cannot come back to it.',
        submitQuestionnaire: 'Submit',
        answerAll: 'Please answer every item.',
        done: 'All done. Thank you for taking part!',
        doneAborted: 'The session was ended. Thank you for your time.',
        pausedNotice: 'The session is paused: the clock is stopped.',
        featureOff: 'Code-XR views are switched off in this part of the study.',
        setupTitle: 'Experiment mode',
        setupIntro: 'Run a user study: show tasks, time them, score them against the protocol, and record how the tools are used. Data stays on this computer until you export it.',
        protocol: 'Protocol',
        loadProtocol: 'Open protocol file…',
        useExample: 'Use the example protocol',
        exampleLanguage: 'Example language',
        protocolErrors: 'The protocol has problems:',
        noProtocol: 'Open a protocol file or start from the example.',
        design: 'Design',
        groups: 'Counterbalancing groups',
        newSession: 'New session',
        participant: 'Participant code',
        participantHint: 'A pseudonym with a digit, e.g. P07. Never a name.',
        group: 'Group',
        groupAuto: 'Next balanced group ({group})',
        start: 'Start session',
        sessions: 'Recorded sessions',
        noSessions: 'No sessions yet.',
        export: 'Export data…',
        deleteSession: 'Delete',
        deleteConfirm: 'Delete the session of {participant}? This cannot be undone.',
        saveProtocol: 'Save protocol as…',
        idEmpty: 'Enter a participant code.',
        idFormat: 'Use letters, digits and hyphens only (up to 16).',
        idNeedsDigit: 'A participant code must contain a digit, so a name is never used.',
        idTaken: 'That code already has a session.',
        complete: 'complete',
        incomplete: 'incomplete',
        inProgress: 'in progress',
    },
    es: {
        recording: 'Grabando',
        recordingOf: 'Grabando la sesión de {participant}',
        notRecording: 'Sin grabar',
        paused: 'En pausa',
        pause: 'Pausar',
        resume: 'Reanudar',
        withdraw: 'Retirarme',
        withdrawConfirm: '¿Retirarte del estudio? Todo lo registrado en esta sesión se borra ahora.',
        endEarly: 'Terminar sesión',
        endEarlyConfirm: '¿Terminar esta sesión ahora? Lo registrado se conserva, marcado como incompleto.',
        consentAgree: 'Acepto, empezar',
        consentDecline: 'No acepto',
        consentHint: 'Marca todas las afirmaciones para participar. Todavía no se ha registrado nada.',
        declined: 'Gracias. No se ha registrado nada. Puedes cerrar esta vista.',
        withdrawn: 'Te has retirado. Se ha borrado todo lo registrado en esta sesión.',
        continue: 'Continuar',
        startBlock: 'Empezar',
        blockOf: 'Parte {n} de {total}',
        taskOf: 'Pregunta {n} de {total}',
        timeLeft: 'Tiempo restante: {time}',
        answerLabel: 'Tu respuesta',
        listHint: 'Un elemento por línea.',
        numberHint: 'Un número.',
        confidence: '¿Cómo de seguro/a estás de esta respuesta?',
        confidenceLow: 'Nada',
        confidenceHigh: 'Totalmente',
        submit: 'Enviar respuesta',
        skip: 'Me rindo con esta',
        skipConfirm: '¿Saltar esta pregunta? No podrás volver a ella.',
        submitQuestionnaire: 'Enviar',
        answerAll: 'Responde a todos los elementos, por favor.',
        done: '¡Terminado! Gracias por participar.',
        doneAborted: 'La sesión ha terminado. Gracias por tu tiempo.',
        pausedNotice: 'La sesión está en pausa: el reloj está parado.',
        featureOff: 'Las vistas de Code-XR están desactivadas en esta parte del estudio.',
        setupTitle: 'Modo experimento',
        setupIntro: 'Realiza un estudio con usuarios: muestra tareas, las cronometra, las puntúa según el protocolo y registra cómo se usan las herramientas. Los datos se quedan en este ordenador hasta que los exportes.',
        protocol: 'Protocolo',
        loadProtocol: 'Abrir fichero de protocolo…',
        useExample: 'Usar el protocolo de ejemplo',
        exampleLanguage: 'Idioma del ejemplo',
        protocolErrors: 'El protocolo tiene problemas:',
        noProtocol: 'Abre un fichero de protocolo o empieza con el de ejemplo.',
        design: 'Diseño',
        groups: 'Grupos de contrabalanceo',
        newSession: 'Nueva sesión',
        participant: 'Código de participante',
        participantHint: 'Un seudónimo con algún dígito, p. ej. P07. Nunca un nombre.',
        group: 'Grupo',
        groupAuto: 'Siguiente grupo equilibrado ({group})',
        start: 'Empezar sesión',
        sessions: 'Sesiones registradas',
        noSessions: 'Todavía no hay sesiones.',
        export: 'Exportar datos…',
        deleteSession: 'Borrar',
        deleteConfirm: '¿Borrar la sesión de {participant}? No se puede deshacer.',
        saveProtocol: 'Guardar protocolo como…',
        idEmpty: 'Escribe un código de participante.',
        idFormat: 'Usa solo letras, dígitos y guiones (hasta 16).',
        idNeedsDigit: 'El código debe contener algún dígito, para no usar nunca un nombre.',
        idTaken: 'Ese código ya tiene una sesión.',
        complete: 'completa',
        incomplete: 'incompleta',
        inProgress: 'en curso',
    },
};

/**
 * A string with its {placeholders} filled.
 * @param {'en' | 'es'} language
 * @param {keyof ExperimentStrings} key
 * @param {Readonly<Record<string, string | number>>} [values]
 */
export function experimentText(language, key, values = {}) {
    const template = (STRINGS[language] ?? STRINGS.en)[key];
    return template.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match));
}

/**
 * mm:ss for a countdown.
 * @param {number} ms
 */
export function clockText(ms) {
    const seconds = Math.ceil(Math.max(0, ms) / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
