/**
 * Talk to the buildings (epic #994): one question to one file, answered from
 * its dossier. The single entry point every surface calls: the scene's room
 * handler (core/server/analysis/buildingTalkBridge.ts), the VS Code command
 * and the Code-XR IDE's command (#1005), so the same question gets the same
 * answer everywhere.
 *
 *   1. read the dossier (cached a minute per analysis and file: follow-ups
 *      do not run Git again; the analysis artefacts are parsed once per
 *      version, analysisInputs.ts, so the next building does not re-read them);
 *   2. answer locally (localAnswer.ts) and hand that to `onLocal` at once;
 *   3. when the person consented to the AI and the host has one, ask it
 *      (aiAnswer.ts) and return its checked answer; on any failure return
 *      the local answer with the reason.
 */
import type { HostAiAnswer, HostAiRequest } from '../../host/codeXRHost';
import type { FunctionsSnapshot } from '../analysisState';
import { clearAnalysisInputsCache } from './analysisInputs';
import { readFileDossier, type FileDossier } from './fileDossier';
import type { FileHistoryGit } from './fileHistory';
import { answerLocally, type BuildingAnswer } from './localAnswer';
import { BUILDING_AI_TIMEOUT_MS, BUILDING_TALK_SYSTEM_PROMPT, MAX_TURNS, buildBuildingAskPrompt, buildingAnswerSchema, parseBuildingAiAnswer, type TalkTurn } from './aiAnswer';
import type { TalkLang } from './questionIntent';

export const BUILDING_ASK_MESSAGE = 'building-ask';
export const BUILDING_ANSWER_MESSAGE = 'building-answer';
export const MAX_QUESTION_CHARS = 300;

export interface BuildingAskRequest {
    readonly requestId: string;
    /** The file, relative to the analysed folder (or absolute). */
    readonly path: string;
    readonly question: string;
    readonly lang: TalkLang;
    /** The person consented to the AI for building answers. */
    readonly ai: boolean;
    readonly turns: readonly TalkTurn[];
}

function text(value: unknown, max: number): string {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '';
}

/** A `building-ask` payload, checked and truncated; null when unusable. */
export function parseBuildingAskRequest(payload: unknown): BuildingAskRequest | null {
    if (!payload || typeof payload !== 'object') {
        return null;
    }
    const raw = payload as Record<string, unknown>;
    const requestId = text(raw['requestId'], 64);
    const filePath = text(raw['path'], 1024);
    const question = text(raw['question'], MAX_QUESTION_CHARS);
    if (!requestId || !filePath || !question || filePath.includes('\0') || /(^|[\\/])\.\.([\\/]|$)/.test(filePath)) {
        return null;
    }
    const turns = (Array.isArray(raw['turns']) ? raw['turns'] : []).slice(-MAX_TURNS)
        .map((turn) => (turn && typeof turn === 'object' ? { question: text((turn as Record<string, unknown>)['question'], MAX_QUESTION_CHARS), answer: text((turn as Record<string, unknown>)['answer'], 800) } : null))
        .filter((turn): turn is TalkTurn => !!turn && !!turn.question && !!turn.answer);
    return { requestId, path: filePath, question, lang: raw['lang'] === 'es' ? 'es' : 'en', ai: raw['ai'] === true, turns };
}

/** One evidence line as the scene and the editors show it. */
export interface TalkFact {
    readonly id: string;
    readonly topic: string;
    readonly text: string;
}

export type BuildingTalkResult =
    | {
        readonly ok: true;
        /** Relative to the analysed folder. */
        readonly path: string;
        readonly name: string;
        /** 'local' is the instant answer sent while the AI still works; 'final' is the last word. */
        readonly stage: 'local' | 'final';
        readonly answer: BuildingAnswer;
        readonly facts: readonly TalkFact[];
        readonly missing: readonly string[];
        /** True while an AI answer is on its way (stage 'local' only). */
        readonly pendingAi: boolean;
    }
    | { readonly ok: false; readonly reason: 'no-analysis' | 'unknown-file' | 'failed'; readonly detail: string };

export interface AskBuildingOptions {
    /** The analysis folder (with data.json). */
    readonly analysisRoot: string;
    /** The analysed folder, when known (Git runs there). */
    readonly folder?: string | null;
    readonly request: Pick<BuildingAskRequest, 'path' | 'question' | 'lang' | 'ai' | 'turns'>;
    /** The host's AI; absent when the host has none. */
    readonly interpretWithAi?: (request: HostAiRequest) => Promise<HostAiAnswer>;
    readonly functions?: () => Promise<FunctionsSnapshot | null>;
    /** Measures one file's functions when `functions` does not cover it (fileDossier.ts). */
    readonly measureFunctions?: (absolutePath: string, folder: string) => Promise<unknown>;
    readonly git?: FileHistoryGit;
    readonly now?: number;
    /** Called with the local answer before the AI is asked (only when it will be). */
    readonly onLocal?: (result: BuildingTalkResult) => void;
}

const CACHE_MS = 60_000;
const dossierCache = new Map<string, { at: number; dossier: Promise<FileDossier> }>();

function cachedDossier(options: AskBuildingOptions, now: number): Promise<FileDossier> {
    const key = `${options.analysisRoot}\u0000${options.request.path}`;
    const hit = dossierCache.get(key);
    if (hit && now - hit.at < CACHE_MS) {
        return hit.dossier;
    }
    const dossier = readFileDossier(options.analysisRoot, options.request.path, { functions: options.functions, measureFunctions: options.measureFunctions, git: options.git, now, folder: options.folder });
    dossierCache.set(key, { at: now, dossier });
    dossier.catch(() => dossierCache.delete(key));
    if (dossierCache.size > 50) {
        dossierCache.delete(dossierCache.keys().next().value as string);
    }
    return dossier;
}

/** Forgets every cached dossier (the analysis was refreshed, or tests). */
export function clearBuildingTalkCache(): void {
    dossierCache.clear();
    clearAnalysisInputsCache();
}

function resultOf(dossier: FileDossier, answer: BuildingAnswer, stage: 'local' | 'final', pendingAi: boolean): BuildingTalkResult {
    return {
        ok: true,
        path: dossier.path,
        name: dossier.name,
        stage,
        answer,
        facts: dossier.facts.map((fact) => ({ id: fact.id, topic: fact.topic, text: fact.text })),
        missing: dossier.missing,
        pendingAi,
    };
}

const FALLBACK_REASONS: Readonly<Record<string, Readonly<Record<TalkLang, string>>>> = {
    unavailable: { en: 'No AI is available in this editor', es: 'No hay IA disponible en este editor' },
    timeout: { en: 'The AI did not answer in time', es: 'La IA no respondió a tiempo' },
    failed: { en: 'The AI failed', es: 'La IA falló' },
    invalid: { en: 'The AI answer cited no fact, so it was not used', es: 'La respuesta de la IA no citaba ningún dato, así que no se usó' },
};

function fallbackReason(kind: string, lang: TalkLang, detail?: string): string {
    const base = (FALLBACK_REASONS[kind] ?? FALLBACK_REASONS['failed'])[lang];
    return detail ? `${base}: ${detail.slice(0, 160)}` : base;
}

function failureOf(error: unknown): BuildingTalkResult {
    const detail = error instanceof Error ? error.message : String(error);
    const reason = detail.includes('not in this analysis') ? 'unknown-file' : detail.includes('No Code-XR analysis') ? 'no-analysis' : 'failed';
    return { ok: false, reason, detail };
}

/** The AI's answer, checked; the local one (with why) when the AI fails or cites nothing. */
async function refineWithAi(options: AskBuildingOptions, interpret: NonNullable<AskBuildingOptions['interpretWithAi']>, dossier: FileDossier, local: BuildingAnswer): Promise<BuildingAnswer> {
    const { question, turns } = options.request;
    let answer: HostAiAnswer;
    try {
        answer = await interpret({
            system: BUILDING_TALK_SYSTEM_PROMPT,
            prompt: buildBuildingAskPrompt(dossier, question, local.lang, turns),
            schema: buildingAnswerSchema(),
            timeoutMs: BUILDING_AI_TIMEOUT_MS,
        });
    } catch (error) {
        return { ...local, fallbackReason: fallbackReason('failed', local.lang, error instanceof Error ? error.message : String(error)) };
    }
    if (!answer.ok) {
        return { ...local, fallbackReason: fallbackReason(answer.reason, local.lang, answer.reason === 'unavailable' ? undefined : answer.detail) };
    }
    return parseBuildingAiAnswer(answer.text, dossier, question, local.lang, answer.provider)
        ?? { ...local, fallbackReason: fallbackReason('invalid', local.lang) };
}

/** Answers one question to one building. Never throws. */
export async function askBuilding(options: AskBuildingOptions): Promise<BuildingTalkResult> {
    let dossier: FileDossier;
    try {
        dossier = await cachedDossier(options, options.now ?? Date.now());
    } catch (error) {
        return failureOf(error);
    }
    const local = answerLocally(dossier, options.request.question, options.request.lang);
    if (!options.request.ai) {
        return resultOf(dossier, local, 'final', false);
    }
    if (!options.interpretWithAi) {
        return resultOf(dossier, { ...local, fallbackReason: fallbackReason('unavailable', local.lang) }, 'final', false);
    }
    options.onLocal?.(resultOf(dossier, local, 'local', true));
    return resultOf(dossier, await refineWithAi(options, options.interpretWithAi, dossier, local), 'final', false);
}

/** How an answer was made (local or AI, and why an AI answer was not used), in its language. */
export function answerSourceLine(answer: BuildingAnswer): string {
    const es = answer.lang === 'es';
    const source = answer.source === 'ai'
        ? (es ? `Respuesta de la IA (${answer.provider ?? 'IA'}), comprobada contra los datos.` : `AI answer (${answer.provider ?? 'AI'}), checked against the facts.`)
        : (es ? 'Respuesta local, compuesta a partir de los datos (sin red).' : 'Local answer, composed from the facts (no network).');
    const fallback = answer.fallbackReason ? ` ${answer.fallbackReason}.` : '';
    const dropped = answer.unsupported?.length ? ` ${es ? 'Citas sin dato, descartadas' : 'Citations with no fact, dropped'}: ${answer.unsupported.join(', ')}.` : '';
    return `${source}${fallback}${dropped}`;
}

/** The answer as Markdown, for the editors (#1005): the answer, then the facts it cites, then the rest. */
export function buildingTalkMarkdown(result: BuildingTalkResult, question: string): string {
    if (!result.ok) {
        return `**${question}**\n\n${result.detail}`;
    }
    const cited = new Set(result.answer.cites);
    const line = (fact: TalkFact) => `- **${fact.id}** ${fact.text.replace(/([*_`])/g, '\\$1')}`;
    const es = result.answer.lang === 'es';
    return [
        `# ${result.name}`,
        '',
        `> ${question}`,
        '',
        result.answer.text,
        '',
        `_${answerSourceLine(result.answer)}_`,
        '',
        `## ${es ? 'En qué se basa' : 'Based on'}`,
        ...result.facts.filter((fact) => cited.has(fact.id)).map(line),
        '',
        `## ${es ? 'Todo lo que sé de mí' : 'Everything I know about myself'}`,
        ...result.facts.filter((fact) => !cited.has(fact.id)).map(line),
        ...(result.missing.length > 0 ? ['', `_${es ? 'No disponible' : 'Not available'}: ${result.missing.join('; ')}._`] : []),
        '',
        `${es ? 'Puedes preguntar' : 'You can ask'}: ${result.answer.suggestions.join(' · ')}`,
    ].join('\n');
}
