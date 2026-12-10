/**
 * The Knowledge layer of Code Forecast (#640): who knows each file, which
 * files nobody active knows any more, and the project's truck factor
 * (docs/forecast/README.md, "Knowledge layer").
 *
 * It reads the per-file change log the forecast miner already keeps (the
 * same `git log` pass, renames followed, bulk commits skipped), so there is
 * no second walk over the history.
 *
 *   authorship   the degree-of-authorship model of Fritz et al. (2014), as
 *                Avelino et al. (2016) use it for the truck factor:
 *                DOA = 3.293 + 1.098 FA + 0.164 DL - 0.321 ln(1 + AC)
 *                (FA: created the file, DL: the author's changes, AC: the
 *                others' changes), with DL and AC weighted by recency
 *                (half-life `halfLifeWindows` windows). An author whose DOA
 *                is above `threshold` of the file's best is significant.
 *   orphaned     no significant author committed anything in the last
 *                `inactiveWindows` windows.
 *   truck factor Avelino's greedy algorithm: remove the authors of the most
 *                files, one by one, until more than half of the files have
 *                no significant author left. Inactive authors count as gone
 *                already; the classic value (everyone present) is kept too.
 *
 * Pure: vscode-free, shared by both hosts.
 */
import type {
    ForecastAuthor, ForecastCommit, ForecastFileKnowledge, ForecastFileOwner, ForecastKnowledge, ForecastTruckFactor,
} from './forecastModels';
import { authorIdentity, type ForecastFileState } from './forecastMiner';

export const KNOWLEDGE_DEFAULTS = Object.freeze({
    inactiveWindows: 3,
    halfLifeWindows: 3,
    threshold: 0.75,
});

/** Fritz et al.'s coefficients (the ones Avelino et al. use). */
export const DOA_COEFFICIENTS = Object.freeze({ base: 3.293, firstAuthorship: 1.098, deliveries: 0.164, acceptances: 0.321 });

/** Owners listed per file (significant authors beyond this are still counted). */
const OWNERS_SHOWN = 4;
const SIGNIFICANT_SHOWN = 6;

export interface KnowledgeOptions {
    inactiveWindows?: number;
    halfLifeWindows?: number;
    threshold?: number;
}

/** The degree of authorship of one author over one file. */
export function degreeOfAuthorship(firstAuthor: boolean, deliveries: number, acceptances: number): number {
    const c = DOA_COEFFICIENTS;
    return c.base + (firstAuthor ? c.firstAuthorship : 0) + c.deliveries * deliveries - c.acceptances * Math.log1p(Math.max(0, acceptances));
}

// ------------------------------------------------------------------ identities

/** Shared or robot addresses: they never prove two names are one person. */
const GENERIC_LOCAL_PART = /^(no-?reply|do-?not-?reply|bot|git|root|admin|unknown|nobody)$/i;

function isPersonalEmail(email: string): boolean {
    const local = email.slice(0, Math.max(0, email.indexOf('@')));
    return !!email && !!local && !GENERIC_LOCAL_PART.test(local) && !/\[bot\]/i.test(email);
}

function normaliseName(name: string): string {
    return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export interface AuthorIdentities {
    /** Group of a raw identity (`authorIdentity`). */
    groupOf(identity: string): number;
    /** Display name of each group. */
    names: string[];
}

/** A union-find over string nodes (alias merging). */
class AliasSets {
    private readonly parent = new Map<string, string>();

    public add(node: string): void {
        if (!this.parent.has(node)) { this.parent.set(node, node); }
    }

    public find(node: string): string {
        let current = node;
        while (this.parent.get(current) !== current) { current = this.parent.get(current)!; }
        this.parent.set(node, current);
        return current;
    }

    public union(a: string, b: string): void {
        this.add(a);
        this.add(b);
        this.parent.set(this.find(a), this.find(b));
    }
}

/** The alias nodes of one identity: its normalised name, and its email when personal (or when there is no name). */
function aliasNodes(commit: ForecastCommit, name: string): string[] {
    const nodes: string[] = [];
    if (name) { nodes.push(`n:${normaliseName(name)}`); }
    if (isPersonalEmail(commit.author) || !name) { nodes.push(`e:${commit.author}`); }
    return nodes;
}

/** A full name ("Ann Lee") reads better than a handle; then the most used spelling. */
function displayName(counts: ReadonlyMap<string, number>): string {
    const spaced = (name: string): number => Number(/\s/.test(name));
    return [...counts.entries()]
        .sort((a, b) => (spaced(b[0]) - spaced(a[0])) || (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? '?';
}

/**
 * Merges the aliases of one person: two identities are one author when they
 * share a name, or a personal email (a `noreply@` address shared by a bot and
 * a human proves nothing).
 */
export function resolveAuthorIdentities(commits: ReadonlyArray<ForecastCommit>): AuthorIdentities {
    const sets = new AliasSets();
    const nodesOf = new Map<string, string[]>();
    const nameCounts = new Map<string, Map<string, number>>();
    for (const commit of commits) {
        const identity = authorIdentity(commit);
        const name = (commit.name ?? '').trim() || commit.author;
        if (!nodesOf.has(identity)) {
            const nodes = aliasNodes(commit, (commit.name ?? '').trim());
            nodes.forEach((node) => sets.union(nodes[0], node));
            nodesOf.set(identity, nodes);
        }
        const counts = nameCounts.get(identity) ?? new Map<string, number>();
        counts.set(name, (counts.get(name) ?? 0) + 1);
        nameCounts.set(identity, counts);
    }
    const groups = new Map<string, number>();
    const groupNames: Array<Map<string, number>> = [];
    const identityGroup = new Map<string, number>();
    for (const [identity, nodes] of nodesOf) {
        const rootNode = sets.find(nodes[0]);
        if (!groups.has(rootNode)) {
            groups.set(rootNode, groupNames.length);
            groupNames.push(new Map());
        }
        const group = groups.get(rootNode)!;
        identityGroup.set(identity, group);
        nameCounts.get(identity)?.forEach((count, name) => { groupNames[group].set(name, (groupNames[group].get(name) ?? 0) + count); });
    }
    return { groupOf: (identity) => identityGroup.get(identity) ?? -1, names: groupNames.map(displayName) };
}

/** Initials for a name: "Ann Lee" -> "A.L.", "aMonteSl" -> "A.M.", "ann@x.org" -> "A.". */
export function initialsOf(name: string): string {
    const base = name.includes('@') ? name.slice(0, name.indexOf('@')) : name;
    let words = base.split(/[\s._+-]+/).filter((word) => /\p{L}/u.test(word));
    if (words.length === 1) {
        words = words[0].split(/(?=\p{Lu})/u).filter((word) => /\p{L}/u.test(word));
    }
    const letters = words.slice(0, 2).map((word) => (word.match(/\p{L}/u)?.[0] ?? '').toUpperCase()).filter(Boolean);
    return letters.length ? `${letters.join('.')}.` : '?';
}

/** Unique initials: a second "A.M." becomes "A.M.2". */
function uniqueInitials(names: readonly string[]): string[] {
    const seen = new Map<string, number>();
    return names.map((name) => {
        const initials = initialsOf(name);
        const count = (seen.get(initials) ?? 0) + 1;
        seen.set(initials, count);
        return count === 1 ? initials : `${initials}${count}`;
    });
}

// ------------------------------------------------------------------ authorship

interface AuthorScore {
    group: number;
    doa: number;
    normalised: number;
    share: number;
    significant: boolean;
}

/** Every author's DOA over one file, best first. `weight(i)` is the recency weight of commit i. */
export function fileAuthorship(
    state: Pick<ForecastFileState, 'creator' | 'touchIndex' | 'touchWho'>,
    groupOf: (identity: string) => number,
    weight: (index: number) => number,
    threshold: number,
): AuthorScore[] {
    const deliveries = new Map<number, number>();
    const creator = groupOf(state.creator);
    if (creator >= 0) { deliveries.set(creator, 0); }
    let total = 0;
    state.touchIndex.forEach((index, k) => {
        const group = groupOf(state.touchWho[k]);
        if (group < 0) { return; }
        const w = weight(index);
        deliveries.set(group, (deliveries.get(group) ?? 0) + w);
        total += w;
    });
    const scores = [...deliveries.entries()].map(([group, dl]) => ({
        group,
        doa: degreeOfAuthorship(group === creator, dl, total - dl),
        share: total > 0 ? dl / total : (group === creator ? 1 : 0),
        normalised: 0,
        significant: false,
    })).sort((a, b) => (b.doa - a.doa) || (b.share - a.share) || (a.group - b.group));
    const best = scores[0]?.doa ?? 0;
    scores.forEach((score, i) => {
        // A history so contested that every DOA is negative still has one owner: the best.
        score.normalised = best > 0 ? Math.max(0, score.doa / best) : (i === 0 ? 1 : 0);
        score.significant = i === 0 || score.normalised > threshold;
    });
    return scores;
}

// ------------------------------------------------------------------ truck factor

/**
 * Avelino et al.'s greedy truck factor: remove `candidates` in order (already
 * ranked by files authored) until more than half of the files have no author
 * left. `gone` are removed before counting (inactive authors).
 */
export function computeTruckFactor(
    fileAuthors: ReadonlyArray<ReadonlyArray<number>>,
    candidates: ReadonlyArray<number>,
    gone: ReadonlySet<number> = new Set(),
): { value: number; authors: number[]; orphanedShare: number } {
    const removed = new Set(gone);
    const share = (): number => (fileAuthors.length
        ? fileAuthors.filter((authors) => authors.every((author) => removed.has(author))).length / fileAuthors.length
        : 0);
    const chosen: number[] = [];
    let orphanedShare = share();
    for (const candidate of candidates) {
        if (orphanedShare > 0.5 || !fileAuthors.length) { break; }
        if (removed.has(candidate)) { continue; }
        removed.add(candidate);
        chosen.push(candidate);
        orphanedShare = share();
    }
    return { value: chosen.length, authors: chosen, orphanedShare };
}

// ------------------------------------------------------------------ the layer

/** Commits per author group, and the index of each group's last commit (-1: none). */
function authorActivity(commits: ReadonlyArray<ForecastCommit>, identities: AuthorIdentities): { commitCount: number[]; lastIndex: number[] } {
    const commitCount = new Array<number>(identities.names.length).fill(0);
    const lastIndex = new Array<number>(identities.names.length).fill(-1);
    commits.forEach((commit, index) => {
        const group = identities.groupOf(authorIdentity(commit));
        if (group < 0) { return; }
        commitCount[group] += 1;
        lastIndex[group] = index;
    });
    return { commitCount, lastIndex };
}

/** Both truck factors, authors as indices into the dataset's author list. */
function projectTruckFactor(
    significant: ReadonlyArray<ReadonlyArray<number>>, candidates: ReadonlyArray<number>,
    active: (group: number) => boolean, indexOf: ReadonlyMap<number, number>,
): ForecastTruckFactor {
    const inactive = new Set(candidates.filter((group) => !active(group)));
    const truck = computeTruckFactor(significant, candidates.filter(active), inactive);
    const classic = computeTruckFactor(significant, candidates);
    const toIndex = (groups: number[]): number[] => groups.map((group) => indexOf.get(group) ?? -1);
    return {
        value: truck.value,
        authors: toIndex(truck.authors),
        orphanedShare: round3(truck.orphanedShare),
        classic: { value: classic.value, authors: toIndex(classic.authors) },
    };
}

export interface KnowledgeInput {
    commits: ReadonlyArray<ForecastCommit>;
    /** The miner's window plan. */
    plan: { windows: number; windowSize: number; warmup: number };
    /** The city's files (the forecast's present rows), in dataset order. */
    files: ReadonlyArray<Pick<ForecastFileState, 'creator' | 'touchIndex' | 'touchWho'>>;
    options?: KnowledgeOptions;
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** The Knowledge layer of a forecast: the dataset block and one entry per file (same order). */
export function buildForecastKnowledge(input: KnowledgeInput): { knowledge: ForecastKnowledge; files: ForecastFileKnowledge[] } {
    const inactiveWindows = Math.max(1, Math.floor(input.options?.inactiveWindows ?? KNOWLEDGE_DEFAULTS.inactiveWindows));
    const halfLifeWindows = Math.max(0.25, input.options?.halfLifeWindows ?? KNOWLEDGE_DEFAULTS.halfLifeWindows);
    const threshold = input.options?.threshold ?? KNOWLEDGE_DEFAULTS.threshold;
    const { commits, plan } = input;
    const identities = resolveAuthorIdentities(commits);
    const end = commits.length - 1;
    const halfLife = Math.max(1, halfLifeWindows * Math.max(1, plan.windowSize));
    const weight = (index: number): number => Math.pow(2, -(end - index) / halfLife);
    const activeStart = plan.warmup + Math.max(0, plan.windows - inactiveWindows) * plan.windowSize;

    const groupCount = identities.names.length;
    const { commitCount, lastIndex } = authorActivity(commits, identities);
    const active = (group: number): boolean => lastIndex[group] >= activeStart;

    const scores = input.files.map((state) => fileAuthorship(state, identities.groupOf, weight, threshold));
    const significant = scores.map((list) => list.filter((score) => score.significant).map((score) => score.group));
    const authoredFiles = new Array<number>(groupCount).fill(0);
    const ownedFiles = new Array<number>(groupCount).fill(0);
    significant.forEach((groups) => groups.forEach((group) => { authoredFiles[group] += 1; }));
    scores.forEach((list) => { if (list[0]) { ownedFiles[list[0].group] += 1; } });

    // Authors who appear in the city, by files owned: the palette follows this order.
    const referenced = new Set<number>();
    scores.forEach((list) => list.slice(0, Math.max(OWNERS_SHOWN, SIGNIFICANT_SHOWN)).forEach((score) => referenced.add(score.group)));
    const byWeight = (a: number, b: number): number => (authoredFiles[b] - authoredFiles[a]) || (commitCount[b] - commitCount[a])
        || (identities.names[a] < identities.names[b] ? -1 : identities.names[a] > identities.names[b] ? 1 : a - b);
    const order = [...referenced].sort((a, b) => (ownedFiles[b] - ownedFiles[a]) || byWeight(a, b));
    const indexOf = new Map(order.map((group, index) => [group, index]));
    const initials = uniqueInitials(order.map((group) => identities.names[group]));
    const authors: ForecastAuthor[] = order.map((group, index) => ({
        name: identities.names[group],
        initials: initials[index],
        commits: commitCount[group],
        lastCommitAt: lastIndex[group] >= 0 ? commits[lastIndex[group]].time * 1000 : null,
        active: active(group),
        files: authoredFiles[group],
        owned: ownedFiles[group],
    }));

    const files = scores.map((list): ForecastFileKnowledge => {
        const significantList = list.filter((score) => score.significant).slice(0, SIGNIFICANT_SHOWN);
        const others = list.filter((score) => !score.significant).slice(0, Math.max(0, OWNERS_SHOWN - significantList.length));
        const owners: ForecastFileOwner[] = [...significantList, ...others].map((score) => ({
            author: indexOf.get(score.group) ?? -1,
            share: round3(score.share),
            doa: round3(score.normalised),
            significant: score.significant,
        }));
        const activeOwners = list.filter((score) => score.significant && active(score.group)).length;
        return { owners, main: owners[0]?.author ?? -1, orphaned: activeOwners === 0, activeOwners };
    });

    const truckFactor = projectTruckFactor(significant, [...referenced].sort(byWeight), active, indexOf);
    return {
        knowledge: {
            model: 'doa-recency',
            inactiveWindows,
            halfLifeWindows,
            threshold,
            activeSince: commits[activeStart] ? commits[activeStart].time * 1000 : null,
            authors,
            files: files.length,
            orphaned: files.filter((file) => file.orphaned).length,
            singleOwner: files.filter((file) => file.activeOwners === 1).length,
            truckFactor,
        },
        files,
    };
}
