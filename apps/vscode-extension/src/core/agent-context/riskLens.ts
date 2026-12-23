import { percent } from '../artefacts/readings';
import { readDependencyGraph, readEvolutionManifest, readForecast, readMetrics } from './analysisFiles';
import { isFeaturePaused } from '../analysis/launch/pausedFeatures';
import type { FileRiskInputs, FileRiskAssessment, RiskFinding, RiskFindingKind } from './riskReports';
import { assessFileRisk, fileRiskText } from './riskReports';

/**
 * The risk lens (#637): the get_file_risk briefing (#632) as an editor shows
 * it, on line 1 of an analysed file. Pure text and data, shared by every
 * editor host: the VS Code extension (features/ai-agents/services/riskLens.ts)
 * and the Code-XR IDE's Monaco adapter (`@codexr/core/agent-context/riskLens`).
 * Titles use codicon syntax (`$(zap)`), which both VS Code and Monaco render
 * in a CodeLens; the extension's sources must not carry emoji (uiPolicy).
 */

/** What the lens reads from an analysis folder: get_file_risk's inputs minus the path (and the per-function metrics, facts only). */
export type RiskSources = Omit<FileRiskInputs, 'path'>;

/** Reads the analysis in `root` once for every file's lens; rejects when there is no data.json. */
export async function readRiskSources(root: string): Promise<RiskSources> {
    const [records, forecast, graph, movie] = await Promise.all([readMetrics(root), readForecast(root), readDependencyGraph(root), readEvolutionManifest(root)]);
    return { records, forecast, graph, movie, functions: null };
}

/** The assessment of `relativePath`, or null when the analysis does not know the file (no lens). */
export function fileRiskOrNull(sources: RiskSources, relativePath: string): FileRiskAssessment | null {
    try {
        return assessFileRisk({ ...sources, path: relativePath });
    } catch {
        return null;
    }
}

const WEATHER_ICONS: Readonly<Record<string, string>> = { storm: '$(zap)', rain: '$(sync)', cloud: '$(cloud)' };
const LEVEL_ICONS: Readonly<Record<string, string>> = { HIGH: '$(warning)', MEDIUM: '$(info)', LOW: '$(pass)' };
const LEVEL_WORDS: Readonly<Record<string, string>> = { HIGH: 'High risk', MEDIUM: 'Medium risk', LOW: 'Low risk' };

/** Each finding kind in a few words, for the lens title and the quick pick labels. */
export const FINDING_LABELS: Readonly<Record<RiskFindingKind, string>> = {
    forecast: 'Code Forecast',
    cycle: 'in a dependency cycle',
    hub: 'hub',
    sdp: 'unstable dependency',
    complexity: 'complex functions',
    maintainability: 'low maintainability',
    size: 'large file',
    anomaly: 'unusual history',
    knowledge: 'few people know it',
};

const FINDING_ICONS: Readonly<Record<RiskFindingKind, string>> = {
    forecast: '$(cloud)',
    cycle: '$(sync)',
    hub: '$(type-hierarchy)',
    sdp: '$(arrow-swap)',
    complexity: '$(symbol-method)',
    maintainability: '$(tools)',
    size: '$(file-code)',
    anomaly: '$(pulse)',
    knowledge: '$(person)',
};

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "Storm: 41% bug-fix" / "Rain: 30% change" / "Clear: 3% bug-fix" / "no forecast yet". */
export function weatherText(risk: FileRiskAssessment): string {
    const forecast = risk.forecast;
    if (!forecast) {
        return risk.hasForecast ? 'not in the forecast' : 'no forecast yet';
    }
    const changeLed = forecast.weather === 'rain' || forecast.weather === 'cloud';
    return `${capitalize(forecast.weather)}: ${changeLed ? `${percent(forecast.pChange)} change` : `${percent(forecast.pFix)} bug-fix`}`;
}

/** The lens icon: the forecast weather when it warns (storm, rain, cloud), else the level (a clear sky over a cycle is no "pass"). */
export function lensIcon(risk: FileRiskAssessment): string {
    const weather = risk.forecast?.weather;
    return weather && weather !== 'clear' ? WEATHER_ICONS[weather] : LEVEL_ICONS[risk.level];
}

/** The non-forecast findings that make the title, at most three, heaviest first, one word each. */
function titleFlags(risk: FileRiskAssessment): string[] {
    const kinds = [...new Set(risk.findings.filter((finding) => finding.kind !== 'forecast').map((finding) => finding.kind))];
    return kinds.slice(0, 3).map((kind) => FINDING_LABELS[kind]);
}

/**
 * The line-1 lens title, e.g.
 * "$(zap) High risk · Storm: 41% bug-fix · in a dependency cycle · hub · why?".
 */
export function riskLensTitle(risk: FileRiskAssessment): string {
    // #1113: with Code Forecast paused there is never a forecast, so "no forecast yet" would only be noise.
    const weather = !risk.forecast && isFeaturePaused('forecast') ? [] : [weatherText(risk)];
    const parts = [`${lensIcon(risk)} ${LEVEL_WORDS[risk.level]}`, ...weather, ...titleFlags(risk)];
    parts.push(risk.findings.length > 0 ? 'why?' : 'details');
    return parts.join(' · ');
}

/** The lens tooltip (plain text: VS Code shows a CodeLens tooltip as a string). */
export function riskLensTooltip(risk: FileRiskAssessment): string {
    const head = `Code-XR risk of ${risk.path}: ${risk.level} (score ${risk.score}). Click for the reasons, the precautions and "Show in XR".`;
    return [head, ...risk.findings.slice(0, 4).map((finding) => `- ${finding.why}`)].join('\n');
}

/** A finding's short label for a list: "Code Forecast storm", "In a dependency cycle (high)". */
export function findingLabel(finding: RiskFinding): string {
    if (finding.kind === 'forecast') {
        const weather = /^Code Forecast (\w+)/.exec(finding.why)?.[1] ?? '';
        return `${WEATHER_ICONS[weather] ?? FINDING_ICONS.forecast} ${finding.why.split(':')[0]}`;
    }
    return `${FINDING_ICONS[finding.kind]} ${capitalize(FINDING_LABELS[finding.kind])}`;
}

/** The briefing in Markdown, for a preview or a hover. */
export function riskBriefingMarkdown(risk: FileRiskAssessment): string {
    return [
        `# Code-XR risk: \`${risk.path}\``,
        '',
        `**${LEVEL_WORDS[risk.level]}** (score ${risk.score}) · ${weatherText(risk)}`,
        '',
        ...(risk.findings.length > 0
            ? ['## Be careful because', '', ...risk.findings.map((finding) => `- ${capitalize(finding.why)}.`), '']
            : ['Nothing in the analysis flags this file: no forecast storm, smell, complexity outlier or unusual history.', '']),
        ...(risk.advice.length > 0 ? ['## Before editing', '', ...risk.advice.map((text) => `- ${text}`), ''] : []),
        '## Facts',
        '',
        ...risk.facts.map((fact) => `- ${fact}`),
        ...(risk.missing.length > 0 ? ['', `_Not available yet: ${risk.missing.join(', ')}._`] : []),
        '',
        '_The same briefing AI agents get from the Code-XR MCP tool `get_file_risk`._',
        '',
    ].join('\n');
}

/** "Ask agent about this risk": a prompt for any agent, the briefing included so it needs no tool call. */
export function riskAgentPrompt(risk: FileRiskAssessment): string {
    return [
        `I am about to edit \`${risk.path}\`. Code-XR rates its risk ${risk.level} (score ${risk.score}).`,
        '',
        'Here is its Code-XR risk briefing (the same one the Code-XR MCP tool `get_file_risk` returns):',
        '',
        '```text',
        fileRiskText(risk),
        '```',
        '',
        'Before changing anything: explain what makes this file risky, list what could break when I edit it, and propose a safe plan for the change '
            + '(the tests to run or add first, the dependents to check, how to keep the diff small). Do not edit files yet.',
        '',
    ].join('\n');
}
