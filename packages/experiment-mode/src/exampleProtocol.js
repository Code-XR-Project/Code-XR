// @ts-check
/**
 * Experiment mode: the example protocol, a within-subjects comparison of
 * program-comprehension tasks with and without the Code-XR city, over the
 * demo project the acceptance environment builds
 * (`node acceptance/fixtures/createDemoLab.mjs <folder>`). Its ground truth
 * was read from Code-XR's own analysis of that project (see each task's
 * `groundTruthSource`). It shows the shape of a study; the real tasks and
 * hypotheses are the researcher's and the tutor's to settle.
 */

/** @typedef {import('./protocol').ExperimentProtocol} ExperimentProtocol */
/** @typedef {import('./protocol').StudyLanguage} StudyLanguage */

const SOURCE = 'Code-XR XR directory analysis of the acceptance demo lab (createDemoLab.mjs, commit 2d2153f), 12 Dec 2026.';

const TEXT = {
    en: {
        title: 'Program comprehension with and without the Code-XR city (example)',
        xr: ['With the Code-XR city', 'You may open the Code-XR analysis of the project and use its city view (on screen or in the headset), as well as the editor and the AI agent.'],
        baseline: ['Without the Code-XR city', 'Use the editor, search and the AI agent only. The Code-XR analysis views are switched off for this part.'],
        sets: ['Task set A', 'Task set B'],
        intro: 'You will answer eight short questions about a small project, in two parts. Work as you normally would; there is no penalty for asking the AI agent. Answer as accurately and as quickly as you can.',
        consentTitle: 'Informed consent',
        paragraphs: [
            'This study is part of a master\'s thesis at Universidad Politécnica de Madrid about tools that give developers context about their code. You will answer questions about a demo project with two tool configurations. It takes about 40 minutes.',
            'What is recorded: your answers, how long each question takes, and how often you use the tools (for example how many questions you send to the AI agent, never their text). Nothing is recorded before you agree below, and nothing leaves this computer: the researcher exports the data afterwards.',
            'You are identified only by a participant code, never by your name. You may stop at any moment with "Withdraw", which deletes everything recorded in this session, with no consequence for you.',
        ],
        statements: [
            'I have read the information above and had the chance to ask questions.',
            'I take part voluntarily and know I can withdraw at any time without giving a reason.',
            'I agree that my pseudonymous data is used for this research and its publications.',
        ],
        contact: 'Researcher: [name, e-mail]. Supervisor: [name, e-mail].',
    },
    es: {
        title: 'Comprensión de programas con y sin la ciudad de Code-XR (ejemplo)',
        xr: ['Con la ciudad de Code-XR', 'Puedes abrir el análisis de Code-XR del proyecto y usar su vista de ciudad (en pantalla o con las gafas), además del editor y el agente de IA.'],
        baseline: ['Sin la ciudad de Code-XR', 'Usa solo el editor, la búsqueda y el agente de IA. Las vistas de análisis de Code-XR están desactivadas en esta parte.'],
        sets: ['Bloque de tareas A', 'Bloque de tareas B'],
        intro: 'Vas a responder ocho preguntas cortas sobre un proyecto pequeño, en dos partes. Trabaja como lo harías normalmente; preguntar al agente de IA no penaliza. Responde con la mayor precisión y rapidez que puedas.',
        consentTitle: 'Consentimiento informado',
        paragraphs: [
            'Este estudio forma parte de un trabajo fin de máster de la Universidad Politécnica de Madrid sobre herramientas que dan contexto a los desarrolladores sobre su código. Responderás preguntas sobre un proyecto de demostración con dos configuraciones de la herramienta. Dura unos 40 minutos.',
            'Qué se registra: tus respuestas, cuánto tardas en cada pregunta y cuánto usas las herramientas (por ejemplo, cuántas preguntas envías al agente de IA, nunca su texto). No se registra nada antes de que aceptes abajo y nada sale de este ordenador: el investigador exporta los datos después.',
            'Solo se te identifica con un código de participante, nunca con tu nombre. Puedes parar en cualquier momento con "Retirarme", que borra todo lo registrado en esta sesión, sin ninguna consecuencia para ti.',
        ],
        statements: [
            'He leído la información anterior y he podido hacer preguntas.',
            'Participo de forma voluntaria y sé que puedo retirarme en cualquier momento sin dar explicaciones.',
            'Acepto que mis datos seudonimizados se usen para esta investigación y sus publicaciones.',
        ],
        contact: 'Investigador: [nombre, correo]. Tutor: [nombre, correo].',
    },
};

const TASKS = {
    en: [
        ['A1', 'A', 'Most functions', 'Which file contains the most functions?'],
        ['A2', 'A', 'Complex functions', 'List every file that contains at least one function with a cyclomatic complexity above 10 (one path per line).'],
        ['A3', 'A', 'The hub', 'Which module is imported by every backend service and by the API routes? Give its path.'],
        ['A4', 'A', 'TypeScript files', 'How many TypeScript source files does the project have?'],
        ['B1', 'B', 'Second largest', 'Which file has the second largest number of lines of code?'],
        ['B2', 'B', 'Routes complexity', 'What is the highest cyclomatic complexity of a function in backend/api/routes.py?'],
        ['B3', 'B', 'Classes and interfaces', 'List every file that defines a class or an interface (one path per line).'],
        ['B4', 'B', 'Busy services', 'How many files under backend/services/ define more than two functions?'],
    ],
    es: [
        ['A1', 'A', 'Más funciones', '¿Qué fichero contiene más funciones?'],
        ['A2', 'A', 'Funciones complejas', 'Enumera todos los ficheros que tienen al menos una función con complejidad ciclomática mayor que 10 (una ruta por línea).'],
        ['A3', 'A', 'El módulo central', '¿Qué módulo importan todos los servicios del backend y las rutas de la API? Indica su ruta.'],
        ['A4', 'A', 'Ficheros TypeScript', '¿Cuántos ficheros fuente en TypeScript tiene el proyecto?'],
        ['B1', 'B', 'El segundo más grande', '¿Qué fichero tiene el segundo mayor número de líneas de código?'],
        ['B2', 'B', 'Complejidad de las rutas', '¿Cuál es la mayor complejidad ciclomática de una función en backend/api/routes.py?'],
        ['B3', 'B', 'Clases e interfaces', 'Enumera todos los ficheros que definen una clase o una interfaz (una ruta por línea).'],
        ['B4', 'B', 'Servicios cargados', '¿Cuántos ficheros de backend/services/ definen más de dos funciones?'],
    ],
};

/** @type {Record<string, import('./protocol').TaskAnswer>} */
const ANSWERS = {
    A1: { type: 'choice', options: ['backend/services/reports.py', 'backend/utils/validation.py', 'web/src/board.ts', 'backend/services/catalog.py'], correct: 'backend/services/reports.py' },
    A2: { type: 'list', correct: ['backend/services/loans.py', 'backend/services/reports.py'] },
    A3: { type: 'text', correct: ['backend/utils/validation.py', 'utils/validation.py', 'validation.py'] },
    A4: { type: 'number', correct: 2, tolerance: 0 },
    B1: { type: 'choice', options: ['backend/services/reports.py', 'backend/services/loans.py', 'backend/utils/validation.py', 'backend/services/catalog.py'], correct: 'backend/services/loans.py' },
    B2: { type: 'number', correct: 9, tolerance: 0 },
    B3: { type: 'list', correct: ['backend/models/book.py', 'backend/models/member.py', 'legacy/Isbn.java', 'tests/test_demo_failure.py', 'tests/test_validation.py', 'web/src/board.ts'] },
    B4: { type: 'number', correct: 3, tolerance: 0 },
};

/**
 * The example protocol in a language.
 * @param {StudyLanguage} [language]
 * @returns {ExperimentProtocol}
 */
export function exampleProtocol(language = 'en') {
    const text = TEXT[language];
    return {
        schema: 'codexr-experiment-protocol',
        schemaVersion: 1,
        id: 'codexr-demo-lab-comprehension',
        version: '0.1-example',
        title: text.title,
        language,
        design: 'within',
        conditions: [
            { id: 'xr', title: text.xr[0], description: text.xr[1], features: { scene: true, agent: true } },
            { id: 'baseline', title: text.baseline[0], description: text.baseline[1], features: { scene: false, agent: true } },
        ],
        taskSets: [{ id: 'A', title: text.sets[0] }, { id: 'B', title: text.sets[1] }],
        tasks: TASKS[language].map(([id, set, title, prompt]) => ({
            id: /** @type {string} */ (id), set: /** @type {string} */ (set), title: /** @type {string} */ (title), prompt: /** @type {string} */ (prompt),
            answer: /** @type {import('./protocol').TaskAnswer} */ (ANSWERS[/** @type {string} */ (id)]),
            timeLimitSec: 300,
            askConfidence: true,
            groundTruthSource: SOURCE,
        })),
        taskOrder: 'fixed',
        questionnaires: { afterBlock: ['nasa-tlx', 'sus'], afterSession: ['preference'] },
        consent: { title: text.consentTitle, paragraphs: text.paragraphs, statements: text.statements, contact: text.contact },
        introduction: text.intro,
        notes: 'Example only. H1 (time), H2 (correctness), H3 (agent questions), H4 (workload) and the real tasks are open decisions for the researcher and the tutor: see docs/experiment-mode/study-protocol.md.',
    };
}
