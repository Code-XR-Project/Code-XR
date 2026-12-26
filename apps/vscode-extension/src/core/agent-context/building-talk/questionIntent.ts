/**
 * What a question to a building asks (#996, epic #994): a small, pure
 * classifier over English and Spanish, so the common questions are answered
 * locally, offline and instantly. Anything it cannot place is `summary`
 * (with `confident: false`), which the AI layer may answer better (#998).
 *
 * The same table also gives the suggested questions the scene shows as
 * chips and the editor shows as quick picks, so a suggestion is always a
 * question the classifier recognises.
 */

import type { Lang } from '../../common/lang';

export type TalkIntent = 'complexity' | 'history' | 'authors' | 'bugs' | 'risk' | 'dependencies' | 'refactor' | 'size' | 'summary';
export type TalkLang = Lang;

export const TALK_INTENTS: readonly TalkIntent[] = ['summary', 'complexity', 'history', 'authors', 'bugs', 'risk', 'dependencies', 'refactor', 'size'];

export interface ClassifiedQuestion {
    readonly intent: TalkIntent;
    readonly lang: TalkLang;
    /** False when no cue matched and `summary` is a fallback. */
    readonly confident: boolean;
}

/** Lower case, accents and punctuation removed, spaces collapsed. */
export function normalizeQuestion(text: string): string {
    return String(text ?? '')
        .toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9ñ\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Cues per intent: stems matched at word starts, both languages. Weighted: a longer, more specific cue counts more. */
const CUES: Readonly<Record<Exclude<TalkIntent, 'summary'>, readonly string[]>> = {
    complexity: ['complex', 'complicat', 'complicad', 'complej', 'enrevesad', 'lio', 'messy', 'spaghetti', 'espagueti', 'hard to read', 'dificil de leer', 'cyclomatic', 'ciclomatic', 'cognitive', 'cognitiv', 'nested', 'anidad', 'confus'],
    history: ['history', 'historia', 'historial', 'changed', 'cambiad', 'cambiaste', 'cambios', 'evolv', 'evoluc', 'when were you', 'cuando te', 'cuando fuiste', 'how old', 'cuantos anos', 'edad', 'last change', 'ultimo cambio', 'commits', 'happened to you', 'te ha pasado', 'te paso', 'born', 'naciste', 'created', 'creado', 'creaste', 'recently', 'ultimamente', 'reciente'],
    authors: ['who wrote', 'who made', 'who created', 'who knows', 'who owns', 'who maintains', 'who works', 'author', 'autor', 'owner', 'dueno', 'propietari', 'te escribio', 'te hizo', 'te creo', 'quien escribio', 'quien conoce', 'quien mantiene', 'quien sabe', 'quienes', 'people', 'personas', 'team', 'equipo', 'bus factor', 'truck factor', 'knows you', 'te conoce', 'conoce'],
    bugs: ['bug', 'fallo', 'falla', 'fallas', 'error', 'fix', 'arregl', 'correg', 'break', 'broke', 'broken', 'rompe', 'roto', 'romp', 'crash', 'defect', 'defecto', 'regression', 'regresion', 'problem', 'problema'],
    risk: ['risk', 'riesgo', 'arriesg', 'safe', 'segur', 'danger', 'peligr', 'forecast', 'prediccion', 'predic', 'next', 'proxim', 'will you', 'vas a', 'should i touch', 'puedo tocar', 'careful', 'cuidado', 'storm', 'tormenta', 'weather', 'clima'],
    dependencies: ['depend', 'import', 'who uses', 'quien te usa', 'quien usa', 'uses you', 'te usan', 'cycle', 'ciclo', 'hub', 'coupl', 'acopl', 'ripple', 'relation', 'relacion', 'connected', 'conectad'],
    refactor: ['refactor', 'improve', 'mejor', 'clean', 'limpi', 'simplif', 'split', 'divid', 'partir', 'what should i do', 'que hago', 'que deberia', 'how do i fix you', 'como te arreglo', 'help you', 'ayudarte', 'reduce', 'reducir'],
    size: ['big', 'large', 'grande', 'tamano', 'size', 'long', 'largo', 'lines', 'lineas', 'how many functions', 'cuantas funciones', 'huge', 'enorme'],
};

/** "who knows you" beats "you"; questions about bugs that mention "fix you" stay refactor. */
const PRIORITY: readonly Exclude<TalkIntent, 'summary'>[] = ['refactor', 'authors', 'bugs', 'risk', 'dependencies', 'complexity', 'history', 'size'];

const SPANISH_MARKERS = /(?:^|\s)(por que|porque|que|quien|quienes|cuando|como|cuantos|cuantas|eres|estas|tienes|tu|te|ti|este|esta|fichero|archivo|fallas|fallos|hablame|cuentame|dime|sobre|tan|muy|mucho|el|la|los|las|de|del|un|una|y|pero)(?=\s|$)/g;
const ENGLISH_MARKERS = /(?:^|\s)(why|what|who|when|how|are|you|your|is|the|this|file|tell|me|about|so|very|much|do|does|did|have|has|of|and|but)(?=\s|$)/g;

/** The question's language from its words; `fallback` when it is too short to tell. */
export function questionLang(text: string, fallback: TalkLang = 'en'): TalkLang {
    if (/[¿¡ñ]/.test(text)) {
        return 'es';
    }
    const normalized = normalizeQuestion(text);
    const spanish = (normalized.match(SPANISH_MARKERS) ?? []).length;
    const english = (normalized.match(ENGLISH_MARKERS) ?? []).length;
    if (spanish === english) {
        return fallback;
    }
    return spanish > english ? 'es' : 'en';
}

function cueScore(normalized: string, cues: readonly string[]): number {
    let score = 0;
    const padded = ` ${normalized}`;
    for (const cue of cues) {
        if (padded.includes(` ${cue}`)) {
            score += cue.includes(' ') ? 2 : 1;
        }
    }
    return score;
}

/** The intent of a question; `lang` is the scene's chosen language, used when the words do not decide. */
export function classifyQuestion(text: string, lang: TalkLang = 'en'): ClassifiedQuestion {
    const normalized = normalizeQuestion(text);
    const detected = questionLang(text, lang);
    let best: TalkIntent = 'summary';
    let bestScore = 0;
    for (const intent of PRIORITY) {
        const score = cueScore(normalized, CUES[intent]);
        if (score > bestScore) {
            best = intent;
            bestScore = score;
        }
    }
    if (bestScore === 0 && /(?:^|\s)(who are you|tell me about|about yourself|introduce|quien eres|que eres|hablame de ti|cuentame|presentate|describe)/.test(normalized)) {
        return { intent: 'summary', lang: detected, confident: true };
    }
    return { intent: best, lang: detected, confident: bestScore > 0 };
}

/** The question each chip asks, per language: always recognised by classifyQuestion. */
export const SUGGESTED_QUESTIONS: Readonly<Record<TalkLang, Readonly<Record<TalkIntent, string>>>> = {
    en: {
        summary: 'Tell me about yourself',
        complexity: 'Why are you so complex?',
        history: 'How have you changed?',
        authors: 'Who knows you?',
        bugs: 'Do you have many bugs?',
        risk: 'Is it risky to change you?',
        dependencies: 'Who depends on you?',
        refactor: 'How should I refactor you?',
        size: 'Why are you so big?',
    },
    es: {
        summary: 'Háblame de ti',
        complexity: '¿Por qué eres tan complejo?',
        history: '¿Cómo has cambiado?',
        authors: '¿Quién te conoce?',
        bugs: '¿Tienes muchos fallos?',
        risk: '¿Es arriesgado cambiarte?',
        dependencies: '¿Quién depende de ti?',
        refactor: '¿Cómo te refactorizo?',
        size: '¿Por qué eres tan grande?',
    },
};

/** Up to `count` suggestions that are not `asked`, in the table's order. */
export function suggestionsAfter(asked: TalkIntent | null, lang: TalkLang, count = 3): string[] {
    return TALK_INTENTS.filter((intent) => intent !== asked && intent !== 'size').slice(0, count).map((intent) => SUGGESTED_QUESTIONS[lang][intent]);
}
