import type { BriefingItem, ProjectBriefing } from './briefingModels';
import { SOURCE_LABELS, XR_MODE_LABELS } from './briefingShared';

/**
 * The Project briefing (#646) as text: the `get_project_briefing` answer
 * agents get, and the prompt a card's "Ask agent" drafts. Both hosts and the
 * MCP server print the same words the panel shows.
 */

function itemLines(item: BriefingItem): string[] {
    const where = [item.path && item.kind !== 'file' ? `open ${item.path}` : '', item.xrMode ? `XR: ${XR_MODE_LABELS[item.xrMode]}` : ''].filter(Boolean).join('; ');
    return [
        `${item.rank}. [${item.level}, score ${item.score}] ${item.title} (${item.kind}; ${item.sources.map((source) => SOURCE_LABELS[source]).join(' + ')})`,
        ...item.reasons.map((reason) => `   - ${reason.text}.`),
        `   Today: ${item.advice}`,
        ...(item.related.length > 0 && item.kind !== 'file' ? [`   Files: ${item.related.slice(0, 8).join(', ')}${item.related.length > 8 ? ` and ${item.related.length - 8} more` : ''}`] : []),
        ...(where ? [`   (${where})`] : []),
    ];
}

/** The whole briefing as text, the get_project_briefing answer. */
export function briefingText(briefing: ProjectBriefing): string {
    const name = briefing.projectName ? ` of ${briefing.projectName}` : '';
    const head = briefing.head ? ` at ${briefing.head}` : '';
    return [
        `Project briefing${name}${head}: ${briefing.headline.title}.`,
        ...(briefing.headline.summary ? [briefing.headline.summary] : []),
        ...(briefing.headline.trend ? [`Trend: ${briefing.headline.trend}.`] : []),
        'What the analyses say:',
        ...briefing.analyses.map((line) => `- ${SOURCE_LABELS[line.source]}: ${line.text}.`),
        ...(briefing.items.length > 0
            ? [`Ranked items (${briefing.items.length} of ${briefing.candidates} above the bar; a file several analyses point at is one item with every reason):`, ...briefing.items.flatMap(itemLines)]
            : []),
        ...(briefing.missing.length > 0 ? [`Not available yet: ${briefing.missing.join(', ')}.`] : []),
        'For one file in depth, call get_file_risk with its path.',
    ].join('\n');
}

/** The prompt a card's "Ask agent" drafts: the item, its reasons, and what to do. */
export function briefingAgentPrompt(item: BriefingItem, briefing?: ProjectBriefing): string {
    const project = briefing?.projectName ? ` in ${briefing.projectName}` : '';
    const ask = item.kind === 'file'
        ? `Look at ${item.path}${project} and tell me what is risky in it and what we should do about it today. Call get_file_risk for it first.`
        : item.kind === 'cycle'
            ? `Look at this dependency cycle${project} and propose the smallest change that breaks it (which import to invert or which type to move). Call get_architecture_smells kind="cycle" first.`
            : item.kind === 'author'
                ? `Help us spread the knowledge${project}: for the files below, summarise what each does and what a new reviewer must know. Call get_knowledge first.`
                : `Review this unusual change${project}: what happened in that commit, and do its files have tests? Call get_evolution_anomalies first.`;
    return [
        `Code-XR's project briefing ranks this #${item.rank} (${item.level}): ${item.title}.`,
        ...item.reasons.map((reason) => `- ${reason.text}.`),
        ...(item.related.length > 0 && item.kind !== 'file' ? [`Files: ${item.related.slice(0, 8).join(', ')}.`] : []),
        `Suggested: ${item.advice}`,
        '',
        ask,
    ].join('\n');
}
