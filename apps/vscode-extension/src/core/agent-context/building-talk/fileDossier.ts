/**
 * The dossier of one file (#995, epic #994): everything Code-XR knows about
 * it, as numbered facts (F1, F2...) that every answer must cite. The facts
 * come from what the analysis already wrote (data.json, the forecast and its
 * knowledge layer, the dependency graph and its smells, the evolution
 * anomalies, through the same `assessFileRisk` as get_file_risk, #632) plus
 * the file's own Git story (fileHistory.ts).
 *
 * Each fact has an English `text` (what the AI prompt, the MCP tool and the
 * evidence lines show) and structured `data`, from which the local composer
 * (localAnswer.ts) writes its sentences in English or Spanish. File contents
 * are never read here: only metrics, names and Git metadata.
 *
 * Pure apart from `readFileDossier`. Shared by both hosts.
 */
import { isFeaturePaused } from '../../analysis/launch/pausedFeatures';
import * as path from 'path';
import { analysedFolderOf, normalize, type FileMetrics } from '../analysisFiles';
import { readAnalysisInputs } from './analysisInputs';
import type { FunctionRecord, FunctionsSnapshot } from '../analysisState';
import { numeric } from '../metricReports';
import { assessFileRisk, type FileRiskAssessment, type FileRiskInputs } from '../riskReports';
import { percent } from '../queryArgs';
import type { ForecastDataset, ForecastFile } from '../../forecast/forecastModels';
import { parseFunctionMetrics } from '../../metrics/functionMetrics';
import { emptyFileHistory, readFileHistory, type FileHistory, type FileHistoryGit } from './fileHistory';

export type DossierTopic =
    | 'size' | 'complexity' | 'functions' | 'maintainability'
    | 'history' | 'authors' | 'fixes' | 'recent' | 'renames'
    | 'knowledge' | 'forecast' | 'dependencies' | 'smell' | 'anomaly' | 'risk';

export interface DossierFact {
    /** "F1", "F2"... in the order of the dossier. */
    readonly id: string;
    readonly topic: DossierTopic;
    /** One English sentence; what the evidence lines and the AI prompt show. */
    readonly text: string;
    /** The values behind the sentence, for the local composer. */
    readonly data: Readonly<Record<string, unknown>>;
}

export interface FileDossier {
    /** Relative to the analysed folder, forward slashes. */
    readonly path: string;
    /** The file name ("parser.ts"): how the building introduces itself. */
    readonly name: string;
    readonly language: string | null;
    readonly facts: readonly DossierFact[];
    readonly risk: FileRiskAssessment | null;
    readonly history: FileHistory | null;
    /** What could not be read ("Git history: not a Git repository"). */
    readonly missing: readonly string[];
}

export interface DossierInputs extends Omit<FileRiskInputs, 'path'> {
    readonly path: string;
    readonly history: FileHistory | null;
}

type Draft = Omit<DossierFact, 'id'>;

const DAY_MS = 24 * 60 * 60 * 1000;

export function isoDay(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
}

function quote(text: string, max = 90): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    return `"${clean.length > max ? `${clean.slice(0, max - 1)}…` : clean}"`;
}

// ------------------------------------------------------------------ metrics

function sizeFact(record: FileMetrics | undefined): Draft | null {
    const lines = record ? numeric(record, 'totalLines') : null;
    if (!record || lines === null) {
        return null;
    }
    const data = { lines, code: numeric(record, 'codeLines'), functions: numeric(record, 'functionCount'), language: typeof record.language === 'string' ? record.language : null };
    const parts = [`${lines} lines`, data.code !== null ? `${data.code} of code` : '', data.functions !== null ? `${data.functions} functions` : ''].filter(Boolean);
    return { topic: 'size', text: `Size: ${parts.join(', ')}${data.language ? ` (${data.language})` : ''}.`, data };
}

function complexityFact(record: FileMetrics | undefined): Draft | null {
    const max = record ? numeric(record, 'maxComplexity') : null;
    if (!record || max === null) {
        return null;
    }
    const data = {
        max,
        average: numeric(record, 'cyclomaticComplexityNumber'),
        high: numeric(record, 'highComplexityFunctions') ?? 0,
        critical: numeric(record, 'criticalComplexityFunctions') ?? 0,
        cognitive: numeric(record, 'maxCognitiveComplexity'),
    };
    const detail = [
        data.average !== null ? `average ${data.average}` : '',
        `${data.high} high-complexity and ${data.critical} critical functions`,
        data.cognitive !== null ? `max cognitive complexity ${data.cognitive}` : '',
    ].filter(Boolean).join(', ');
    return { topic: 'complexity', text: `Complexity: the most complex function has cyclomatic complexity ${max} (${detail}).`, data };
}

function functionsFact(functions: FunctionsSnapshot | null, relative: string): Draft | null {
    const file = functions?.files.find((candidate) => normalize(candidate.path) === relative);
    const top = file ? file.functions.slice().sort((a, b) => b.complexity - a.complexity).slice(0, 3) : [];
    if (top.length === 0) {
        return null;
    }
    const format = (fn: FunctionRecord) => `${fn.name} (CCN ${fn.complexity}, ${fn.lineCount} lines, lines ${fn.lineStart}-${fn.lineEnd})`;
    return {
        topic: 'functions',
        text: `Most complex functions: ${top.map(format).join('; ')}.`,
        data: { top: top.map((fn) => ({ name: fn.name, complexity: fn.complexity, lines: fn.lineCount, start: fn.lineStart, end: fn.lineEnd })) },
    };
}

function maintainabilityFact(record: FileMetrics | undefined): Draft | null {
    const index = record ? numeric(record, 'averageMaintainabilityIndex') : null;
    if (index === null) {
        return null;
    }
    const band = index < 50 ? 'low' : index < 70 ? 'moderate' : 'good';
    return { topic: 'maintainability', text: `Maintainability index ${index} of 100 (${band}).`, data: { index, band } };
}

// ------------------------------------------------------------------ git

function historyFacts(history: FileHistory | null, now: number): Draft[] {
    if (!history || history.status !== 'ok' || !history.created || !history.lastChange) {
        return [];
    }
    const created = history.created;
    const last = history.lastChange;
    const ageDays = Math.max(0, Math.round((now - created.time) / DAY_MS));
    const idleDays = Math.max(0, Math.round((now - last.time) / DAY_MS));
    const facts: Draft[] = [{
        topic: 'history',
        text: `History: ${history.commits.length}${history.truncated ? '+' : ''} commits; ${history.truncated ? 'oldest read' : 'created'} ${isoDay(created.time)} by ${created.author}; last changed ${isoDay(last.time)} by ${last.author} (${quote(last.subject)}).`,
        data: {
            commits: history.commits.length, truncated: history.truncated,
            createdAt: created.time, createdBy: created.author, ageDays,
            lastAt: last.time, lastBy: last.author, lastSubject: last.subject, idleDays,
            biggest: history.biggest ? { subject: history.biggest.subject, at: history.biggest.time, by: history.biggest.author, lines: history.biggest.added + history.biggest.deleted } : null,
        },
    }];
    const total = history.commits.length;
    const authors = history.authors.slice(0, 4).map((author) => ({ name: author.name, commits: author.commits, share: author.commits / total, last: author.last }));
    facts.push({
        topic: 'authors',
        text: `Authors: ${history.authors.length} in total; ${authors.map((author) => `${author.name} ${author.commits} commits (${percent(author.share)})`).join(', ')}.`,
        data: { count: history.authors.length, top: authors },
    });
    const fixes = history.fixes.slice(0, 3).map((fix) => ({ subject: fix.subject, at: fix.time, by: fix.author }));
    facts.push({
        topic: 'fixes',
        text: history.fixes.length > 0
            ? `Bug fixes: ${history.fixes.length} of ${total} commits look like fixes (${percent(history.fixes.length / total)}); latest: ${fixes.map((fix) => `${isoDay(fix.at)} ${quote(fix.subject, 70)}`).join('; ')}.`
            : `Bug fixes: none of its ${total} commits looks like a fix.`,
        data: { count: history.fixes.length, share: history.fixes.length / total, latest: fixes },
    });
    const recent = history.recent;
    facts.push({
        topic: 'recent',
        text: `Last ${recent.days} days: ${recent.commits} commits, +${recent.added}/-${recent.deleted} lines, ${recent.fixes} fixes.`,
        data: { ...recent },
    });
    if (history.previousPaths.length > 0) {
        facts.push({ topic: 'renames', text: `Earlier names: ${history.previousPaths.slice(0, 3).join(', ')}.`, data: { previous: history.previousPaths.slice(0, 3) } });
    }
    return facts;
}

// ------------------------------------------------------------------ forecast, knowledge, graph

function knowledgeFact(forecast: ForecastDataset | null, file: ForecastFile | undefined): Draft | null {
    const knowledge = forecast?.knowledge;
    const k = file?.knowledge;
    if (!knowledge || !k) {
        return null;
    }
    const owners = k.owners.map((owner) => {
        const author = knowledge.authors[owner.author];
        return { name: author?.name ?? 'unknown', share: owner.share, active: !!author?.active, significant: owner.significant };
    });
    const ownersText = owners.map((owner) => `${owner.name} ${percent(owner.share)} (${owner.active ? 'active' : 'inactive'}${owner.significant ? ', owner' : ''})`).join(', ');
    const state = k.orphaned ? 'nobody active knows it (orphaned)' : `${k.activeOwners} active owner${k.activeOwners === 1 ? '' : 's'}`;
    return {
        topic: 'knowledge',
        text: `Knowledge: ${state}; recent commits by ${ownersText}. Project truck factor ${knowledge.truckFactor.value}.`,
        data: { orphaned: k.orphaned, activeOwners: k.activeOwners, owners, truckFactor: knowledge.truckFactor.value },
    };
}

function forecastFact(forecast: ForecastDataset | null, file: ForecastFile | undefined): Draft | null {
    if (!forecast || forecast.status !== 'ready' || !file) {
        return null;
    }
    const total = forecast.files.length;
    const reasons = file.reasons.fix.slice(0, 3).map((reason) => reason.label);
    return {
        topic: 'forecast',
        text: `Code Forecast: ${file.weather}; ${percent(file.pFix)} chance of a bug fix (rank ${file.rankFix} of ${total}) and ${percent(file.pChange)} of a change (rank ${file.rankChange}) in the next window${reasons.length ? `, driven by ${reasons.join(', ')}` : ''}.`,
        data: { weather: file.weather, pFix: file.pFix, pChange: file.pChange, rankFix: file.rankFix, rankChange: file.rankChange, total, reasons },
    };
}

function dependencyFact(inputs: DossierInputs, relative: string): Draft | null {
    const node = inputs.graph?.nodes.find((candidate) => normalize(candidate.relativePath) === relative);
    if (!inputs.graph || !node) {
        return null;
    }
    const metric = (key: string): number => (typeof node.metrics?.[key] === 'number' ? node.metrics[key] as number : 0);
    const stability = inputs.graph.architectureSmells?.stability[node.id];
    const data = { fanIn: metric('fanIn'), fanOut: metric('fanOut'), instability: stability ? stability.instability : null };
    return {
        topic: 'dependencies',
        text: `Dependencies: ${data.fanIn} modules import it, it imports ${data.fanOut}${data.instability !== null ? `; instability ${data.instability}` : ''}.`,
        data,
    };
}

function findingFacts(risk: FileRiskAssessment | null): Draft[] {
    if (!risk) {
        return [];
    }
    const facts: Draft[] = risk.findings
        .filter((finding) => finding.kind === 'cycle' || finding.kind === 'hub' || finding.kind === 'sdp' || finding.kind === 'anomaly')
        .map((finding) => ({
            topic: finding.kind === 'anomaly' ? 'anomaly' as const : 'smell' as const,
            text: `${finding.kind === 'anomaly' ? 'History event' : 'Architecture'}: ${finding.why}.`,
            data: { kind: finding.kind, why: finding.why },
        }));
    facts.push({
        topic: 'risk',
        text: `Overall risk before editing: ${risk.level} (score ${risk.score}${risk.findings.length ? `; ${risk.findings.map((finding) => finding.kind).join(', ')}` : ''}).`,
        data: { level: risk.level, score: risk.score, kinds: risk.findings.map((finding) => finding.kind), advice: risk.advice.slice(0, 2) },
    });
    return facts;
}

// ------------------------------------------------------------------ assembly

function missingOf(inputs: DossierInputs, record: FileMetrics | undefined): string[] {
    const history = inputs.history;
    return [
        record ? '' : 'metrics (the file is not in this analysis)',
        !history ? 'Git history (not read)' : history.status === 'ok' ? '' : `Git history (${history.detail ?? history.status})`,
        inputs.forecast?.status === 'ready' || isFeaturePaused('forecast') ? '' : 'Code Forecast (open the Forecast mode once)', // #1113
        inputs.graph ? '' : 'dependency graph (still computing)',
    ].filter(Boolean);
}

/** The dossier from what was read; `now` decides ages and "recent". */
export function buildFileDossier(inputs: DossierInputs, now: number = Date.now()): FileDossier {
    const relative = normalize(inputs.path);
    const record = inputs.records.find((candidate) => candidate.relativePath === relative);
    const forecastFile = inputs.forecast?.files.find((file) => file.path === relative);
    let risk: FileRiskAssessment | null = null;
    try {
        risk = assessFileRisk({ ...inputs, path: relative });
    } catch {
        risk = null;
    }
    const drafts: Draft[] = [
        sizeFact(record),
        complexityFact(record),
        functionsFact(inputs.functions, relative),
        maintainabilityFact(record),
        ...historyFacts(inputs.history, now),
        knowledgeFact(inputs.forecast, forecastFile),
        forecastFact(inputs.forecast, forecastFile),
        dependencyFact(inputs, relative),
        ...findingFacts(risk),
    ].filter((fact): fact is Draft => fact !== null);
    return {
        path: relative,
        name: path.posix.basename(relative) || relative,
        language: record && typeof record.language === 'string' ? record.language : null,
        facts: drafts.map((fact, index) => ({ id: `F${index + 1}`, ...fact })),
        risk,
        history: inputs.history,
        missing: missingOf(inputs, record),
    };
}

/** The first fact on `topic`, or null. */
export function factOf(dossier: FileDossier, topic: DossierTopic): DossierFact | null {
    return dossier.facts.find((fact) => fact.topic === topic) ?? null;
}

/** The dossier as text: the get_file_story answer and the AI prompt's evidence. */
export function dossierText(dossier: FileDossier): string {
    return [
        `File story of ${dossier.path}${dossier.language ? ` (${dossier.language})` : ''}. Each fact has an id; cite the ids you rely on.`,
        ...dossier.facts.map((fact) => `${fact.id} [${fact.topic}] ${fact.text}`),
        ...(dossier.missing.length > 0 ? [`Not available: ${dossier.missing.join('; ')}.`] : []),
    ].join('\n');
}

export interface ReadDossierOptions {
    /** Per-function metrics, where the host measures them (the IDE). */
    readonly functions?: () => Promise<FunctionsSnapshot | null>;
    readonly git?: FileHistoryGit;
    readonly now?: number;
    /** False skips Git (tests, or a host without it). */
    readonly withHistory?: boolean;
    /** The analysed folder, when the caller knows it; data.json's records are used otherwise. */
    readonly folder?: string | null;
    /**
     * Measures one file's functions (the backend's functions mode on that file,
     * reported relative to `folder`), for a host whose snapshot does not cover
     * it. Runs beside Git; a failure or a slow run only leaves the names out.
     */
    readonly measureFunctions?: (absolutePath: string, folder: string) => Promise<unknown>;
}

/** How long a building waits for its functions to be measured before answering without their names. */
export const MEASURE_FUNCTIONS_TIMEOUT_MS = 8_000;

function covers(snapshot: FunctionsSnapshot | null, relative: string): boolean {
    return !!snapshot?.files.some((file) => normalize(file.path) === relative);
}

/** Function names: the host's snapshot when it covers the file, else one measuring run (beside Git). */
function measuredUnlessCovered(functions: FunctionsSnapshot | null, measure: ReadDossierOptions['measureFunctions'], folder: string | null, relative: string): Promise<FunctionsSnapshot | null> {
    return !covers(functions, relative) && measure && folder ? measureFileFunctions(measure, folder, relative) : Promise.resolve(null);
}

/** The functions of `relative` measured on demand, as a one-file snapshot; null on failure or timeout. */
export async function measureFileFunctions(measure: (absolutePath: string, folder: string) => Promise<unknown>, folder: string, relative: string, timeoutMs = MEASURE_FUNCTIONS_TIMEOUT_MS): Promise<FunctionsSnapshot | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
    });
    try {
        const payload = await Promise.race([measure(path.join(folder, relative), folder).catch(() => null), late]);
        const files = parseFunctionMetrics(payload);
        // A run on one file reports that file alone, whatever root it was measured against.
        const file = files.find((entry) => normalize(entry.path) === relative) ?? (files.length === 1 ? files[0] : undefined);
        return file ? { files: [{ path: relative, functions: file.functions }] } : null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Reads the analysis in `analysisRoot` (the folder with data.json) and the
 * file's Git story from the analysed folder recorded there. Throws a
 * readable Error when there is no analysis or the file is not in it.
 */
export async function readFileDossier(analysisRoot: string, file: string, options: ReadDossierOptions = {}): Promise<FileDossier> {
    // Parsed once per version of the artefacts, not once per question (analysisInputs.ts).
    const [{ records, forecast, graph, movie }, functions] = await Promise.all([
        readAnalysisInputs(analysisRoot),
        options.functions ? options.functions().catch(() => null) : Promise.resolve(null),
    ]);
    const folder = analysedFolderOf(records) ?? options.folder ?? null;
    const relative = relativeToFolder(file, folder);
    if (!records.some((record) => record.relativePath === relative)) {
        throw new Error(`"${relative}" is not in this analysis. Ask about a file of the analysed folder.`);
    }
    const now = options.now ?? Date.now();
    const readHistory = async (): Promise<FileHistory | null> => {
        if (options.withHistory === false) {
            return null;
        }
        return folder
            ? readFileHistory(folder, relative, { git: options.git, now })
            : emptyFileHistory('no-git', 'The analysed folder is not recorded in this analysis.');
    };
    const [history, oneFile] = await Promise.all([readHistory(), measuredUnlessCovered(functions, options.measureFunctions, folder, relative)]);
    return buildFileDossier({ path: relative, records, forecast, graph, movie, functions: oneFile ?? functions, history }, now);
}

/** A path as a person or a scene spells it (relative, anchored, absolute) made relative to the analysed folder. */
export function relativeToFolder(file: string, folder: string | null): string {
    const spelled = file.replace(/\\/g, '/');
    if (folder) {
        // Scenes drop the drive letter ("/Users/a/p" for "C:/Users/a/p") and Windows and macOS fold case.
        const fold = (value: string): string => value.replace(/^[a-zA-Z]:/, '').toLowerCase();
        const base = folder.replace(/\\/g, '/').replace(/\/+$/, '');
        if (fold(spelled) === fold(base)) {
            return '';
        }
        if (fold(spelled).startsWith(`${fold(base)}/`)) {
            return normalize(spelled.slice(spelled.length - (fold(spelled).length - fold(base).length - 1)));
        }
    }
    return normalize(spelled);
}
