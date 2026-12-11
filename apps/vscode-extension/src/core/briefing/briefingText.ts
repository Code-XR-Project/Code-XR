import type { BriefingItem, ProjectBriefing } from './briefingModels';
import { briefingStrings, type BriefingStrings } from './briefingLocale';

/**
 * The Project briefing (#646) as text: the `get_project_briefing` answer
 * agents get, and the prompt a card's "Ask agent" drafts. Both hosts and the
 * MCP server print the same words the panel shows, in the briefing's own
 * locale (N29: English unless the briefing was built in another one).
 */

function itemLines(item: BriefingItem, t: BriefingStrings): string[] {
    const where = [item.path && item.kind !== 'file' ? t.text.open(item.path) : '', item.xrMode ? `XR: ${t.xrModes[item.xrMode]}` : ''].filter(Boolean).join('; ');
    return [
        t.text.itemLine(item, item.sources.map((source) => t.sources[source]).join(' + ')),
        ...item.reasons.map((reason) => `   - ${reason.text}.`),
        `   ${t.text.today}: ${item.advice}`,
        ...(item.related.length > 0 && item.kind !== 'file' ? [`   ${t.text.files(item.related.slice(0, 8), item.related.length - 8)}`] : []),
        ...(where ? [`   (${where})`] : []),
    ];
}

/** The whole briefing as text, the get_project_briefing answer. */
export function briefingText(briefing: ProjectBriefing): string {
    const t = briefingStrings(briefing.locale);
    return [
        t.text.header(briefing.projectName, briefing.head, briefing.headline.title),
        ...(briefing.headline.summary ? [briefing.headline.summary] : []),
        ...(briefing.headline.trend ? [t.text.trend(briefing.headline.trend)] : []),
        t.text.analysesHeader,
        ...briefing.analyses.map((line) => `- ${t.sources[line.source]}: ${line.text}.`),
        ...(briefing.items.length > 0
            ? [t.text.itemsHeader(briefing.items.length, briefing.candidates), ...briefing.items.flatMap((item) => itemLines(item, t))]
            : []),
        ...(briefing.missing.length > 0 ? [t.text.notAvailable(briefing.missing)] : []),
        t.text.footer,
    ].join('\n');
}

/** What the whole-briefing "Ask agent" adds under the text: the question to start from. */
export function briefingGoThrough(briefing: ProjectBriefing): string {
    return briefingStrings(briefing.locale).text.goThrough;
}

/** The prompt a card's "Ask agent" drafts: the item, its reasons, and what to do. */
export function briefingAgentPrompt(item: BriefingItem, briefing?: ProjectBriefing): string {
    const t = briefingStrings(briefing?.locale);
    return [
        t.text.promptHeader(item.rank, item.level, item.title),
        ...item.reasons.map((reason) => `- ${reason.text}.`),
        ...(item.related.length > 0 && item.kind !== 'file' ? [t.text.promptFiles(item.related.slice(0, 8))] : []),
        `${t.text.suggested}: ${item.advice}`,
        '',
        t.text.ask(item.kind, item.path, briefing?.projectName ?? ''),
    ].join('\n');
}
