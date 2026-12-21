import { isFeaturePaused } from '../analysis/launch/pausedFeatures';
import type { ArchitectureSmell, ArchitectureSmellKind } from '../dependencies/architectureSmells';
import type { ForecastBacktest, ForecastDataset, ForecastFile, ForecastReason, ForecastTarget } from '../forecast/forecastModels';
import type { EvolutionAnomaly } from '../history/evolutionAnomalies';
import type { FunctionsSnapshot } from './analysisState';
import { frameWhen, inScope, nodePath, normalize, samePath, type DependencyGraph, type EvolutionMovie, type FileMetrics, type GraphNode } from './analysisFiles';
import { formatFunction, numeric } from './metricReports';
import { knowledgeFact, knowledgeFindings } from './knowledgeReports';
import { climateFact } from './climateReports';
import { percent, round } from './queryArgs';

/**
 * The prediction reports of the agent queries (#632): the Code Forecast
 * (#618), the architecture smells (#624), the evolution anomalies (#622) and
 * `get_file_risk`, the one-file briefing that joins them with the metrics
 * into "be careful because ..." text an agent can act on before an edit.
 * Pure text builders: the readers live in analysisFiles.ts.
 */

// ------------------------------------------------------------------ forecast

function reasonText(reason: ForecastReason): string {
    return `${reason.label}: ${round(reason.value, 1)}`;
}

export function backtestText(backtest: ForecastBacktest | null | undefined): string {
    if (!backtest) {
        return 'not back-tested (too little history)';
    }
    const auc = backtest.auc === null ? 'n/a' : round(backtest.auc);
    const baseAuc = backtest.baseline.auc === null ? 'n/a' : round(backtest.baseline.auc);
    return `precision@10 ${percent(backtest.precisionAt10)} vs ${percent(backtest.baseline.precisionAt10)} for the "${backtest.baseline.name}" baseline, `
        + `recall@10 ${percent(backtest.recallAt10)}, AUC ${auc} vs ${baseAuc}, over ${backtest.folds} held-out windows (base rate ${percent(backtest.baseRate)})`;
}

/** Whether the model beat its naive baseline in the back-test: what an agent should make of the ranking. */
export function backtestVerdict(backtest: ForecastBacktest | null | undefined): string {
    const auc = backtest?.auc;
    if (!backtest || typeof auc !== 'number') {
        return 'unverified: treat the ranking as a hint';
    }
    const baseline = backtest.baseline.auc ?? 0.5;
    if (auc >= baseline + 0.02 && backtest.precisionAt10 >= backtest.baseline.precisionAt10) {
        return 'beats the naive baseline: the ranking is informative';
    }
    if (auc >= 0.6) {
        return 'about as good as the naive baseline: use the ranking together with the reasons';
    }
    return 'weaker than the naive baseline on this history: treat the ranking as a weak hint and lean on the reasons';
}

function forecastHeader(dataset: ForecastDataset): string[] {
    const history = dataset.history;
    const header = [`Code Forecast of ${dataset.rootName}: learned from ${history.commits} commits (${history.fixCommits} bug fixes, ${history.authors} authors) in ${history.windows} windows of ${history.windowSize} commits.`];
    if (dataset.models) {
        header.push(`Back-test quality (bug-fix model): ${backtestText(dataset.models.fix.backtest)}; ${backtestVerdict(dataset.models.fix.backtest)}.`);
        header.push(`Back-test quality (change model): ${backtestText(dataset.models.change.backtest)}; ${backtestVerdict(dataset.models.change.backtest)}.`);
    }
    return header;
}

function probability(file: ForecastFile, target: ForecastTarget): number {
    return target === 'fix' ? file.pFix : file.pChange;
}

export function forecastFileLine(file: ForecastFile, target: ForecastTarget, total: number): string {
    const rank = target === 'fix' ? file.rankFix : file.rankChange;
    const reasons = file.reasons[target].slice(0, 3).map(reasonText).join('; ');
    return `${file.path}: ${target === 'fix' ? 'bug-fix' : 'change'} probability ${percent(probability(file, target))} (rank ${rank} of ${total}, ${file.weather})`
        + `${reasons ? ` because ${reasons}` : ''}`;
}

export function forecastReport(dataset: ForecastDataset, target: ForecastTarget, limit: number, scopeArg: string | undefined): string {
    if (dataset.status !== 'ready' || !dataset.models) {
        return `Code Forecast: ${dataset.message ?? 'not enough Git history to learn from.'}`;
    }
    const scope = normalize(scopeArg);
    const ranked = dataset.files
        .filter((file) => inScope(file.path, scope))
        .sort((a, b) => probability(b, target) - probability(a, target) || a.path.localeCompare(b.path))
        .slice(0, limit);
    const mean = dataset.files.reduce((sum, file) => sum + probability(file, target), 0) / Math.max(1, dataset.files.length);
    return [
        ...forecastHeader(dataset),
        `Average ${target === 'fix' ? 'bug-fix' : 'change'} probability for the next window: ${percent(mean)}. Weather: storm = top bug-fix risk, rain = top change risk, cloud = above average.`,
        `Top ${ranked.length} files by ${target === 'fix' ? 'bug-fix' : 'change'} probability${scope ? ` under ${scope}` : ''}:`,
        ...ranked.map((file, index) => `${index + 1}. ${forecastFileLine(file, target, dataset.files.length)}`),
    ].join('\n');
}

// ------------------------------------------------------------------ smells

const SMELL_KINDS: readonly ArchitectureSmellKind[] = ['cycle', 'hub', 'sdp-violation'];

export function smellKindOf(value: string | undefined): ArchitectureSmellKind | null {
    if (!value) {
        return null;
    }
    const kind = value === 'sdp' ? 'sdp-violation' : value.replace(/s$/, '');
    if (!SMELL_KINDS.includes(kind as ArchitectureSmellKind)) {
        throw new Error(`Unknown smell kind "${value}". Use cycle, hub or sdp-violation.`);
    }
    return kind as ArchitectureSmellKind;
}

/** A cycle's loop as paths, closed once ("a -> b -> a") whether or not the report repeats its start. */
export function loopText(graph: DependencyGraph, loop: readonly string[]): string {
    const closed = loop.length > 1 && loop[loop.length - 1] === loop[0] ? loop : [...loop, loop[0]];
    return closed.map((id) => nodePath(graph, id)).join(' -> ');
}

function involves(graph: DependencyGraph, smell: ArchitectureSmell, scope: string): boolean {
    return !scope || smell.nodeIds.some((id) => inScope(nodePath(graph, id), scope));
}

export function smellLines(graph: DependencyGraph, smell: ArchitectureSmell, moduleLimit = 12): string[] {
    const modules = smell.nodeIds.map((id) => nodePath(graph, id));
    const lines = [`[${smell.severity}] ${smell.kind}: ${smell.title}. ${smell.explanation}`];
    if (smell.loop && smell.loop.length > 0) {
        lines.push(`   loop: ${loopText(graph, smell.loop)}`);
    }
    lines.push(`   modules: ${modules.slice(0, moduleLimit).join(', ')}${modules.length > moduleLimit ? ` and ${modules.length - moduleLimit} more` : ''}`);
    return lines;
}

export function smellsReport(graph: DependencyGraph, kind: ArchitectureSmellKind | null, scopeArg: string | undefined, limit: number): string {
    const report = graph.architectureSmells;
    if (!report) {
        return 'The dependency graph carries no architecture smells (it is a single-file graph, or an analysis from before smells were computed).';
    }
    const scope = normalize(scopeArg);
    const { summary } = report;
    const picked = report.smells.filter((smell) => (!kind || smell.kind === kind) && involves(graph, smell, scope));
    return [
        `Architecture smells over ${summary.modules} modules and ${summary.dependencies} dependencies (${report.relationKinds.join(', ')}): `
            + `${summary.cycles} cycles (${summary.modulesInCycles} modules in them), ${summary.hubs} hubs (fan-in >= ${report.thresholds.hubFanIn}), ${summary.sdpViolations} Stable Dependencies Principle violations.`,
        picked.length === 0
            ? `No ${kind ?? 'smell'}${scope ? ` involving ${scope}` : ''}.`
            : `${Math.min(limit, picked.length)} of ${picked.length}${kind ? ` ${kind}` : ''} smells${scope ? ` involving ${scope}` : ''}, worst first:`,
        ...picked.slice(0, limit).flatMap((smell, index) => smellLines(graph, smell).map((line, row) => (row === 0 ? `${index + 1}. ${line}` : line))),
    ].join('\n');
}

// ------------------------------------------------------------------ anomalies

/** An anomaly's files as paths of the analysis (the movie anchors them; data.json does not). */
export function anomalyFiles(anomaly: EvolutionAnomaly, records: readonly FileMetrics[]): string[] {
    return anomaly.files.map((file) => records.find((record) => samePath(file, record.relativePath))?.relativePath ?? normalize(file));
}

export function anomalyLine(movie: EvolutionMovie, anomaly: EvolutionAnomaly, records: readonly FileMetrics[]): string {
    const frame = movie.frames[anomaly.frameIndex];
    const description = (frame?.source?.description ?? '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '');
    const subject = description ? ` "${description}"` : '';
    const files = anomalyFiles(anomaly, records);
    return `${frameWhen(frame)}${subject} [${anomaly.level}, z=${anomaly.severity}] ${anomaly.kind}: ${anomaly.explanation}`
        + `${files.length ? `\n   files: ${files.slice(0, 8).join(', ')}` : ''}`;
}

export function anomaliesReport(movie: EvolutionMovie, records: readonly FileMetrics[], scopeArg: string | undefined, kind: string | undefined, limit: number): string {
    const scope = normalize(scopeArg);
    const picked = movie.anomalies
        .filter((anomaly) => !kind || anomaly.kind === kind)
        .filter((anomaly) => !scope || anomalyFiles(anomaly, records).some((file) => inScope(file, scope)))
        .slice()
        .sort((a, b) => b.severity - a.severity || a.frameIndex - b.frameIndex);
    if (picked.length === 0) {
        return `No unusual transition${kind ? ` of kind ${kind}` : ''}${scope ? ` involving ${scope}` : ''} across the ${movie.frames.length} snapshots of the project-evolution movie.`;
    }
    return [
        `${picked.length} unusual transitions across ${movie.frames.length} Git snapshots (robust z-score against the movie's typical transition), strongest first${scope ? `, involving ${scope}` : ''}:`,
        ...picked.slice(0, limit).map((anomaly, index) => `${index + 1}. ${anomalyLine(movie, anomaly, records)}`),
    ].join('\n');
}

// ------------------------------------------------------------------ one file

/** What get_file_risk joins; each part is null when the analysis does not have it yet. */
export interface FileRiskInputs {
    readonly path: string;
    readonly records: readonly FileMetrics[];
    readonly forecast: ForecastDataset | null;
    readonly graph: DependencyGraph | null;
    readonly movie: EvolutionMovie | null;
    readonly functions: FunctionsSnapshot | null;
}

/** What a finding is about: the editor's risk lens (#637) names each kind in a word. */
export type RiskFindingKind = 'forecast' | 'cycle' | 'hub' | 'sdp' | 'complexity' | 'maintainability' | 'size' | 'anomaly' | 'knowledge';

export interface RiskFinding {
    readonly kind: RiskFindingKind;
    readonly weight: number;
    readonly why: string;
    readonly advice?: string;
}

type Finding = RiskFinding;

function complexityFinding(record: FileMetrics): Finding | null {
    const maxComplexity = numeric(record, 'maxComplexity') ?? 0;
    const critical = numeric(record, 'criticalComplexityFunctions') ?? 0;
    const high = numeric(record, 'highComplexityFunctions') ?? 0;
    if (maxComplexity >= 20 || critical > 0) {
        const detail = critical ? ` (${critical} critical, ${high} high-complexity functions)` : '';
        return { kind: 'complexity', weight: 2, why: `its most complex function has cyclomatic complexity ${maxComplexity}${detail}`, advice: 'Keep the edit local and small inside the complex functions; add a test for each branch you touch.' };
    }
    if (maxComplexity >= 10 || high > 0) {
        return { kind: 'complexity', weight: 1, why: `it has complex functions (max cyclomatic complexity ${maxComplexity}${high ? `, ${high} high-complexity` : ''})` };
    }
    return null;
}

function metricFindings(record: FileMetrics | undefined): Finding[] {
    if (!record) {
        return [];
    }
    const maintainability = numeric(record, 'averageMaintainabilityIndex') ?? 100;
    const lines = numeric(record, 'totalLines') ?? 0;
    return [
        complexityFinding(record),
        maintainability < 50 ? { kind: 'maintainability', weight: 1, why: `its maintainability index is low (${maintainability} of 100)` } : null,
        lines > 600 ? { kind: 'size', weight: 1, why: `it is large (${lines} lines)` } : null,
    ].filter((finding): finding is Finding => finding !== null);
}

function forecastFindings(dataset: ForecastDataset | null, file: ForecastFile | undefined): Finding[] {
    if (!dataset || !file || dataset.status !== 'ready') {
        return [];
    }
    const total = dataset.files.length;
    // A model that lost to its naive baseline in the back-test still names the busy files, but counts for less.
    const weakFix = backtestVerdict(dataset.models?.fix.backtest).startsWith('weaker');
    const driven = (target: ForecastTarget): string => {
        const reasons = file.reasons[target].slice(0, 3).map(reasonText).join('; ');
        return reasons ? `, driven by ${reasons}` : '';
    };
    const byWeather: Partial<Record<ForecastFile['weather'], () => Finding>> = {
        storm: () => ({ kind: 'forecast', weight: weakFix ? 2 : 3, why: `Code Forecast storm: ${percent(file.pFix)} chance of needing a bug fix in the next window (rank ${file.rankFix} of ${total})${driven('fix')}${weakFix ? ' (the bug-fix model is weak on this history, so this weighs less)' : ''}`, advice: 'This file attracts bug fixes: run its tests before and after the edit, and check the recent fix commits (git log) for the failure modes it already had.' }),
        rain: () => ({ kind: 'forecast', weight: 2, why: `Code Forecast rain: ${percent(file.pChange)} chance of changing again soon (rank ${file.rankChange} of ${total})${driven('change')}`, advice: 'It is a busy file: expect concurrent edits and keep the diff focused to avoid merge conflicts.' }),
        cloud: () => ({ kind: 'forecast', weight: 1, why: `Code Forecast cloud: above-average change probability (${percent(file.pChange)})` }),
    };
    const finding = byWeather[file.weather];
    return finding ? [finding()] : [];
}

function numericMetric(node: GraphNode, key: string): number {
    const value = node.metrics?.[key];
    return typeof value === 'number' ? value : 0;
}

function cycleFinding(graph: DependencyGraph, smells: readonly ArchitectureSmell[]): Finding | null {
    const cycle = smells.find((smell) => smell.kind === 'cycle');
    if (!cycle) {
        return null;
    }
    const loop = cycle.loop && cycle.loop.length > 0 ? `: ${loopText(graph, cycle.loop)}` : '';
    return { kind: 'cycle', weight: cycle.severity === 'high' ? 3 : 2, why: `it is inside a dependency cycle of ${cycle.nodeIds.length} modules (${cycle.severity})${loop}`, advice: 'Do not add imports between the modules of the cycle; prefer breaking it (move the shared type out, or invert one dependency).' };
}

function hubFinding(node: GraphNode, smells: readonly ArchitectureSmell[], relative: string): Finding | null {
    const fanIn = numericMetric(node, 'fanIn');
    const hub = smells.some((smell) => smell.kind === 'hub');
    if (!hub && fanIn < 10) {
        return null;
    }
    return { kind: 'hub', weight: 2, why: `${fanIn} modules depend on it${hub ? ' (an architecture hub)' : ''}, so a change ripples`, advice: `Keep its exported API stable, or update every dependent: list them with get_dependencies path="${relative}".` };
}

function sdpFinding(graph: DependencyGraph, node: GraphNode, smells: readonly ArchitectureSmell[]): Finding | null {
    const sdp = smells.filter((smell) => smell.kind === 'sdp-violation');
    if (sdp.length === 0) {
        return null;
    }
    const others = sdp.map((smell) => smell.nodeIds.filter((id) => id !== node.id).map((id) => nodePath(graph, id)).join(', ')).filter(Boolean);
    return { kind: 'sdp', weight: 1, why: `it is part of ${sdp.length} Stable Dependencies Principle violation${sdp.length > 1 ? 's' : ''} (with ${others.slice(0, 3).join('; ')})`, advice: 'Avoid deepening dependencies from stable modules onto less stable ones.' };
}

function smellFindings(graph: DependencyGraph, node: GraphNode, relative: string): Finding[] {
    const smells = (graph.architectureSmells?.smells ?? []).filter((smell) => smell.nodeIds.includes(node.id));
    return [cycleFinding(graph, smells), hubFinding(node, smells, relative), sdpFinding(graph, node, smells)].filter((finding): finding is Finding => finding !== null);
}

function dependencyFindings(graph: DependencyGraph | null, relative: string): { findings: Finding[]; facts: string[] } {
    const node = graph?.nodes.find((candidate) => normalize(candidate.relativePath) === relative);
    if (!graph || !node) {
        return { findings: [], facts: [] };
    }
    const stability = graph.architectureSmells?.stability[node.id];
    const fact = `Dependencies: fanIn=${numericMetric(node, 'fanIn')}, fanOut=${numericMetric(node, 'fanOut')}${stability ? `, instability I=${stability.instability} (Ca=${stability.ca}, Ce=${stability.ce})` : ''}.`;
    return { findings: smellFindings(graph, node, relative), facts: [fact] };
}

function anomalyFindings(movie: EvolutionMovie | null, records: readonly FileMetrics[], relative: string): Finding[] {
    if (!movie) {
        return [];
    }
    const hits = movie.anomalies.filter((anomaly) => anomalyFiles(anomaly, records).includes(relative));
    if (hits.length === 0) {
        return [];
    }
    const strongest = hits.slice().sort((a, b) => b.severity - a.severity)[0];
    const when = frameWhen(movie.frames[strongest.frameIndex]);
    return [{
        kind: 'anomaly',
        weight: hits.some((anomaly) => anomaly.level !== 'notable') ? 2 : 1,
        why: `it took part in ${hits.length} unusual history event${hits.length > 1 ? 's' : ''} (strongest: ${strongest.kind} at ${when}, ${strongest.explanation})`,
        advice: 'Recent bursts of churn or complexity are where regressions hide: read the commit around that snapshot before changing the same code.',
    }];
}

export type RiskLevel = 'HIGH' | 'MEDIUM' | 'LOW';

function riskLevel(score: number): RiskLevel {
    return score >= 6 ? 'HIGH' : score >= 3 ? 'MEDIUM' : 'LOW';
}

function riskFacts(inputs: FileRiskInputs, relative: string, record: FileMetrics | undefined, forecastFile: ForecastFile | undefined): string[] {
    const facts: string[] = [];
    if (record) {
        facts.push(`Metrics: ${['totalLines', 'codeLines', 'functionCount', 'maxComplexity', 'highComplexityFunctions', 'maxCognitiveComplexity', 'averageMaintainabilityIndex']
            .map((metric) => [metric, numeric(record, metric)] as const).filter(([, value]) => value !== null).map(([metric, value]) => `${metric}=${value}`).join(', ')}.`);
    }
    if (forecastFile && inputs.forecast) {
        facts.push(`Forecast: bug-fix ${percent(forecastFile.pFix)} (rank ${forecastFile.rankFix}), change ${percent(forecastFile.pChange)} (rank ${forecastFile.rankChange}) of ${inputs.forecast.files.length} files; ${forecastFile.recent.changes} recent changes, ${forecastFile.recent.fixes} recent fixes, ${forecastFile.recent.authors} authors. Bug-fix model back-test: ${backtestVerdict(inputs.forecast.models?.fix.backtest)} (${backtestText(inputs.forecast.models?.fix.backtest)}).`);
    }
    const knowledge = knowledgeFact(inputs.forecast, forecastFile);
    if (knowledge) {
        facts.push(knowledge);
    }
    const climate = climateFact(inputs.forecast, forecastFile);
    if (climate) {
        facts.push(climate);
    }
    const file = inputs.functions?.files.find((candidate) => normalize(candidate.path) === relative);
    const riskiest = file ? file.functions.slice().sort((a, b) => b.complexity - a.complexity).slice(0, 3) : [];
    if (riskiest.length > 0) {
        facts.push(`Most complex functions: ${riskiest.map(formatFunction).join('; ')}.`);
    }
    return facts;
}

function missingParts(inputs: FileRiskInputs): string[] {
    return [
        // #1113: a paused forecast is not "missing": there is no Forecast mode to open.
        inputs.forecast || isFeaturePaused('forecast') ? '' : 'forecast (open the Forecast mode once)',
        inputs.graph ? '' : 'dependency graph (still computing)',
        inputs.movie ? '' : 'evolution anomalies (movie not made yet)',
    ].filter(Boolean);
}

/** A file's forecast as the risk lens shows it, or null when the forecast does not cover the file. */
export interface FileRiskForecast {
    readonly weather: ForecastFile['weather'];
    readonly pFix: number;
    readonly pChange: number;
    readonly rankFix: number;
    readonly rankChange: number;
    readonly total: number;
}

/**
 * The structured get_file_risk briefing (#632, #637): what fileRiskReport
 * writes as text for agents, and what the editors' risk lens summarises on
 * line 1. One assessment, so the editor and the agents never disagree.
 */
export interface FileRiskAssessment {
    readonly path: string;
    readonly level: RiskLevel;
    readonly score: number;
    /** Heaviest first. */
    readonly findings: readonly RiskFinding[];
    /** The "before editing" precautions, without repeats. */
    readonly advice: readonly string[];
    readonly facts: readonly string[];
    /** What the analysis does not have yet ("forecast (open the Forecast mode once)"). */
    readonly missing: readonly string[];
    readonly forecast: FileRiskForecast | null;
    /** Whether the forecast exists at all (ready or not): a file it does not cover reads differently from no forecast. */
    readonly hasForecast: boolean;
}

/** The assessment of one file; throws when the analysis does not know the file. */
export function assessFileRisk(inputs: FileRiskInputs): FileRiskAssessment {
    const relative = normalize(inputs.path);
    const record = inputs.records.find((candidate) => candidate.relativePath === relative);
    const forecastFile = inputs.forecast?.files.find((file) => file.path === relative);
    const dependencies = dependencyFindings(inputs.graph, relative);
    if (!record && !forecastFile && dependencies.facts.length === 0) {
        throw new Error(`"${relative}" is not in this analysis. Pass a file path relative to the analysed folder (get_hotspots lists some).`);
    }
    const findings = [
        ...forecastFindings(inputs.forecast, forecastFile),
        ...knowledgeFindings(inputs.forecast, forecastFile),
        ...dependencies.findings,
        ...metricFindings(record),
        ...anomalyFindings(inputs.movie, inputs.records, relative),
    ].sort((a, b) => b.weight - a.weight);
    const score = findings.reduce((sum, finding) => sum + finding.weight, 0);
    const facts = riskFacts(inputs, relative, record, forecastFile);
    facts.splice(record ? 1 : 0, 0, ...dependencies.facts);
    const ready = inputs.forecast?.status === 'ready';
    return {
        path: relative,
        level: riskLevel(score),
        score,
        findings,
        advice: [...new Set(findings.map((finding) => finding.advice).filter((text): text is string => !!text))],
        facts,
        missing: missingParts(inputs),
        forecast: forecastFile && ready && inputs.forecast
            ? { weather: forecastFile.weather, pFix: forecastFile.pFix, pChange: forecastFile.pChange, rankFix: forecastFile.rankFix, rankChange: forecastFile.rankChange, total: inputs.forecast.files.length }
            : null,
        hasForecast: ready,
    };
}

/** The briefing as text, the get_file_risk answer. */
export function fileRiskText(risk: FileRiskAssessment): string {
    return [
        `Risk briefing for ${risk.path}: ${risk.level} (score ${risk.score}).`,
        risk.findings.length > 0 ? 'Be careful because:' : 'Nothing in the analysis flags this file: no forecast storm, smell, complexity outlier or unusual history.',
        ...risk.findings.map((finding) => `- ${finding.why}.`),
        ...(risk.advice.length > 0 ? ['Before editing:', ...risk.advice.map((text) => `- ${text}`)] : []),
        'Facts:',
        ...risk.facts.map((fact) => `- ${fact}`),
        ...(risk.missing.length > 0 ? [`Not available yet: ${risk.missing.join(', ')}.`] : []),
    ].join('\n');
}

export function fileRiskReport(inputs: FileRiskInputs): string {
    return fileRiskText(assessFileRisk(inputs));
}
