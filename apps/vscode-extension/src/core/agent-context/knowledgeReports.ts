import { normalize, percent } from '../artefacts/readings';
import type { ForecastDataset, ForecastFile, ForecastKnowledge } from '../forecast/forecastModels';
import { inScope } from './analysisFiles';

/**
 * The Knowledge layer of Code Forecast for agents (#640): who knows a file,
 * which files nobody active knows any more, and the project's truck factor.
 * `get_knowledge` reports it; `get_file_risk` adds the per-file findings
 * (`knowledgeFindings`). Pure text builders over the forecast dataset.
 *
 * Authors appear by name and initials: the answer goes to the user's own
 * agent, and "ask Ann Lee to review" is the useful advice.
 */

export const NO_KNOWLEDGE = 'The Code Forecast was computed before the Knowledge layer existed: recompute it (Recompute in the Forecast panel) to learn who knows each file.';

/** A file-level finding, in the shape fileRiskReport sorts and prints. */
export interface KnowledgeFinding {
    readonly kind: 'knowledge';
    readonly weight: number;
    readonly why: string;
    readonly advice?: string;
}

function authorName(knowledge: ForecastKnowledge, index: number): string {
    const author = knowledge.authors[index];
    return author ? `${author.name} (${author.initials})` : 'an unknown author';
}

function joinNames(names: readonly string[]): string {
    return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function truckFactorSentence(knowledge: ForecastKnowledge): string {
    const truck = knowledge.truckFactor;
    if (truck.value === 0) {
        return `Truck factor 0: ${percent(truck.orphanedShare)} of the files already have no active owner (nobody who knows them committed in the last ${knowledge.inactiveWindows} windows).`;
    }
    const names = truck.authors.map((index) => authorName(knowledge, index));
    return `Truck factor ${truck.value} (all-time ${truck.classic.value}): if ${joinNames(names)} left, ${percent(truck.orphanedShare)} of the files would have no active owner.`;
}

/** "A.L. 72% (active, owner)" for each owner of a file. */
export function ownersText(knowledge: ForecastKnowledge, file: ForecastFile): string {
    return (file.knowledge?.owners ?? []).map((owner) => {
        const author = knowledge.authors[owner.author];
        const tags = [author?.active ? 'active' : 'inactive', owner.significant ? 'owner' : 'contributor'].join(', ');
        return `${authorName(knowledge, owner.author)} ${percent(owner.share)} of recent commits (${tags})`;
    }).join('; ');
}

/** The knowledge findings of one file for get_file_risk. */
export function knowledgeFindings(dataset: ForecastDataset | null, file: ForecastFile | undefined): KnowledgeFinding[] {
    const knowledge = dataset?.knowledge;
    const k = file?.knowledge;
    if (!knowledge || !k || !file) {
        return [];
    }
    if (k.orphaned) {
        const owners = k.owners.filter((owner) => owner.significant).map((owner) => authorName(knowledge, owner.author));
        return [{
            kind: 'knowledge',
            weight: 2,
            why: `nobody active knows it: its owner${owners.length > 1 ? 's' : ''} (${joinNames(owners)}) made no commit in the last ${knowledge.inactiveWindows} windows`,
            advice: 'Nobody who wrote this file is around: read its history (git log -p) and its tests before changing behaviour, and keep the change small and well explained.',
        }];
    }
    if (k.activeOwners === 1) {
        const owner = k.owners.find((candidate) => candidate.significant && knowledge.authors[candidate.author]?.active) ?? k.owners[0];
        const name = authorName(knowledge, owner.author);
        return [{
            kind: 'knowledge',
            weight: 1,
            why: `only one active person knows it: ${name}, ${percent(owner.share)} of its recent commits`,
            advice: `Only ${name} knows this file well: ask them to review the change.`,
        }];
    }
    return [];
}

/** One fact line for get_file_risk. */
export function knowledgeFact(dataset: ForecastDataset | null, file: ForecastFile | undefined): string | null {
    const knowledge = dataset?.knowledge;
    if (!knowledge || !file?.knowledge) {
        return null;
    }
    return `Knowledge: ${ownersText(knowledge, file)}; ${file.knowledge.activeOwners} active owner${file.knowledge.activeOwners === 1 ? '' : 's'}. Project ${truckFactorSentence(knowledge).replace(/^Truck/, 'truck')}`;
}

export type KnowledgeFilter = 'all' | 'orphaned' | 'single-owner';

export function knowledgeFilterOf(value: string | undefined): KnowledgeFilter {
    if (value === undefined || value === 'all' || value === 'orphaned' || value === 'single-owner') {
        return value ?? 'all';
    }
    throw new Error('Argument "filter" must be "all", "orphaned" or "single-owner".');
}

/** get_knowledge: the truck factor, the authors, and the files at risk of losing their knowledge, busiest first. */
export function knowledgeReport(dataset: ForecastDataset, filter: KnowledgeFilter, limit: number, scopeArg: string | undefined): string {
    const knowledge = dataset.knowledge;
    if (dataset.status !== 'ready') {
        return `Code Forecast: ${dataset.message ?? 'not enough Git history to learn from.'}`;
    }
    if (!knowledge) {
        return NO_KNOWLEDGE;
    }
    const scope = normalize(scopeArg);
    const total = Math.max(1, knowledge.files);
    const authors = knowledge.authors.slice(0, 12).map((author) => `- ${author.name} (${author.initials}): main owner of ${author.owned} files, owner of ${author.files}, ${author.commits} commits, ${author.active ? 'active' : 'inactive'}${author.lastCommitAt ? ` (last commit ${new Date(author.lastCommitAt).toISOString().slice(0, 10)})` : ''}.`);
    const files = dataset.files
        .filter((file) => file.knowledge && inScope(file.path, scope))
        .filter((file) => (filter === 'orphaned' ? file.knowledge!.orphaned
            : filter === 'single-owner' ? file.knowledge!.activeOwners === 1
                : file.knowledge!.orphaned || file.knowledge!.activeOwners === 1))
        // The busiest at-risk files first: lost knowledge hurts most where the code keeps changing.
        .sort((a, b) => (b.pChange - a.pChange) || a.path.localeCompare(b.path))
        .slice(0, limit);
    const what = filter === 'orphaned' ? 'orphaned files (no active owner)' : filter === 'single-owner' ? 'files only one active person knows' : 'files with no or a single active owner';
    return [
        `Knowledge of ${dataset.rootName} (degree of authorship over the Git history, recent commits weigh more; inactive = no commit in the last ${knowledge.inactiveWindows} windows):`,
        truckFactorSentence(knowledge),
        `${knowledge.orphaned} of ${knowledge.files} files (${percent(knowledge.orphaned / total)}) are orphaned; ${knowledge.singleOwner} (${percent(knowledge.singleOwner / total)}) have exactly one active owner.`,
        'Authors:',
        ...authors,
        `Top ${files.length} ${what}${scope ? ` under ${scope}` : ''}, most likely to change first:`,
        ...files.map((file, index) => `${index + 1}. ${file.path}: ${file.knowledge!.orphaned ? 'ORPHANED' : 'one active owner'}; change probability ${percent(file.pChange)}; ${ownersText(knowledge, file)}.`),
    ].join('\n');
}
