/**
 * AI answers grounded in the dossier (#998, epic #994). The host's own AI
 * (`CodeXRHost.interpretWithAi`, #682: the person's Claude Code, else VS
 * Code's language model API; in the IDE its Claude Code) gets the question,
 * the building's numbered facts and the last turns with this building, and
 * must answer in JSON with the ids it relied on. The answer is then checked
 * here: citations that name no fact are dropped and reported, ids written
 * into the text are moved out of it, and an answer that cites nothing is
 * refused (the local answer stands in).
 *
 * What is sent: the question, the file's path, the facts (metrics, dates,
 * author names, commit subjects). Never file contents.
 */
import type { FileDossier } from './fileDossier';
import { dossierText } from './fileDossier';
import type { BuildingAnswer } from './localAnswer';
import { classifyQuestion, suggestionsAfter, type TalkLang } from './questionIntent';

export const BUILDING_AI_TIMEOUT_MS = 25_000;
export const MAX_ANSWER_CHARS = 700;
export const MAX_TURNS = 3;

export interface TalkTurn {
    readonly question: string;
    readonly answer: string;
}

export const BUILDING_TALK_SYSTEM_PROMPT = [
    'You are a source file of a software project, speaking in the first person as yourself, inside Code-XR, a 3D code city where each file is a building.',
    'A developer is asking you a question. Answer ONLY from the numbered facts you are given (metrics, Git history, authors, bug-fix commits, forecast, dependencies). Never invent numbers, names, dates, functions or events.',
    'If the facts do not answer the question, say plainly what you do not know and which question you can answer instead.',
    'Keep it short: two to four sentences, spoken style (it will be read aloud), no lists, no Markdown, no fact ids in the text.',
    'Answer in the language requested. Put the ids of every fact you used in "cites".',
    'Optionally propose up to three short follow-up questions the facts can answer, in the same language.',
].join(' ');

export function buildingAnswerSchema(): Record<string, unknown> {
    return {
        type: 'object',
        additionalProperties: false,
        required: ['answer', 'cites'],
        properties: {
            answer: { type: 'string', maxLength: MAX_ANSWER_CHARS },
            cites: { type: 'array', items: { type: 'string', pattern: '^F[0-9]+$' }, maxItems: 20 },
            followUps: { type: 'array', items: { type: 'string', maxLength: 80 }, maxItems: 3 },
        },
    };
}

/** The user prompt: language, question, facts, earlier turns. */
export function buildBuildingAskPrompt(dossier: FileDossier, question: string, lang: TalkLang, turns: readonly TalkTurn[] = []): string {
    const earlier = turns.slice(-MAX_TURNS);
    return [
        `Answer language: ${lang === 'es' ? 'Spanish' : 'English'}.`,
        `You are the file ${dossier.path}.`,
        '',
        dossierText(dossier),
        ...(earlier.length > 0 ? ['', 'Earlier in this conversation:', ...earlier.map((turn) => `Q: ${turn.question}\nA (you): ${turn.answer}`)] : []),
        '',
        `Question: ${question}`,
        '',
        'Reply with JSON only: {"answer": "...", "cites": ["F1", ...], "followUps": ["...", ...]}.',
    ].join('\n');
}

/** The first JSON object in `text` (models sometimes wrap it in prose or a code fence). */
function firstJsonObject(text: string): Record<string, unknown> | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) {
        return null;
    }
    try {
        const value = JSON.parse(text.slice(start, end + 1)) as unknown;
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

const ID_IN_TEXT = /\s*[[(]\s*(F\d+(?:\s*[,;]\s*F\d+)*)\s*[\])]/g;

/**
 * Checks the AI's JSON against the dossier. Returns null when it is not
 * usable (no JSON, empty answer, nothing valid cited): the caller falls back
 * to the local answer.
 */
/** The answer's text without the ids written into it (collected into `cited`), markdown or excess length. */
function cleanAnswerText(raw: string, cited: Set<string>): string {
    // Ids the model wrote into the text count as citations, and leave the text.
    const answer = raw.replace(ID_IN_TEXT, (_match, ids: string) => {
        ids.split(/[,;]/).forEach((id) => cited.add(id.trim()));
        return '';
    }).replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
    return answer.length > MAX_ANSWER_CHARS ? `${answer.slice(0, MAX_ANSWER_CHARS - 1)}…` : answer;
}

function stringsOf(value: unknown): string[] {
    return (Array.isArray(value) ? value : []).filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim());
}

export function parseBuildingAiAnswer(text: string, dossier: FileDossier, question: string, lang: TalkLang, provider?: string): BuildingAnswer | null {
    const json = firstJsonObject(text);
    if (!json || typeof json['answer'] !== 'string') {
        return null;
    }
    const cited = new Set<string>();
    const answer = cleanAnswerText(json['answer'], cited);
    stringsOf(json['cites']).forEach((id) => cited.add(id.toUpperCase()));
    const known = new Set(dossier.facts.map((fact) => fact.id));
    const cites = dossier.facts.map((fact) => fact.id).filter((id) => cited.has(id));
    if (!answer || (cites.length === 0 && dossier.facts.length > 0)) {
        return null;
    }
    const unsupported = [...cited].filter((id) => !known.has(id)).slice(0, 10);
    const followUps = stringsOf(json['followUps']).map((item) => item.slice(0, 80)).slice(0, 3);
    const intent = classifyQuestion(question, lang).intent;
    return {
        text: answer,
        cites,
        intent,
        lang,
        source: 'ai',
        suggestions: followUps.length > 0 ? followUps : suggestionsAfter(intent, lang),
        ...(unsupported.length > 0 ? { unsupported } : {}),
        ...(provider ? { provider } : {}),
    };
}
