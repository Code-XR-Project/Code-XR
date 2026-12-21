import type { BriefingHealth, BriefingItemKind, BriefingLevel, BriefingSource, BriefingXrMode } from './briefingModels';

/**
 * Every word of the Project briefing (#646) a person reads, in English and
 * Spanish (N29): the reasons, the advice, the headline and its trend, the
 * analysis tiles, the missing-analysis hints, the agent text and the panel.
 * The core builds a briefing in one locale (`BriefingOptions.locale`); the
 * panel picks it from VS Code's display language, the scene from the page's,
 * the IDE from its own. Agents get English unless they ask for `locale`.
 *
 * Rules for the copy: file paths, identifiers, tool names and numbers are
 * never translated; the Spanish is the Spanish a Spanish developer writes
 * ("Pronóstico", "Conocimiento", "Hoy:"), not a word-by-word rendering.
 * Both catalogues have exactly the same keys (a unit test walks them).
 * Erasable TypeScript only: the Code-XR IDE strips the types.
 */

export type BriefingLocale = 'en' | 'es';

export const BRIEFING_LOCALES: readonly BriefingLocale[] = ['en', 'es'];

/** 'es' for any Spanish tag ("es", "es-ES", "es-419"), else 'en'. */
export function briefingLocaleOf(value: unknown): BriefingLocale {
    return typeof value === 'string' && /^es(?:[-_]|$)/i.test(value.trim()) ? 'es' : 'en';
}

/** The stable id of a reason: what the ranking logic reads, whatever the locale says. */
export type BriefingReasonKey =
    | 'storm' | 'rain' | 'cloud' | 'orphaned' | 'one owner' | 'in a cycle' | 'hub' | 'unstable dependency'
    | 'recent burst' | 'unusual history' | 'complex' | 'hard to maintain' | 'large'
    | 'cycle' | 'busy members' | 'truck factor' | 'orphaned files' | 'extreme' | 'strong' | 'notable';

export type BriefingTrendDirection = 'better' | 'worse' | 'same';

/** One row of the briefing's Health-timeline trend (#654). */
export interface BriefingTrendParts {
    readonly metric: 'truckFactor' | 'orphaned' | 'singleOwner' | 'storms';
    readonly from: number;
    readonly to: number;
    readonly windows: number;
    readonly direction: BriefingTrendDirection;
}

export interface BriefingStrings {
    readonly locale: BriefingLocale;
    // -- words
    readonly sources: Readonly<Record<BriefingSource, string>>;
    readonly xrModes: Readonly<Record<BriefingXrMode, string>>;
    readonly reasonLabels: Readonly<Record<BriefingReasonKey, string>>;
    readonly severity: (severity: string) => string;
    readonly weather: (weather: string) => string;
    readonly anomalyKinds: Readonly<Record<string, string>>;
    readonly joinNames: (names: readonly string[]) => string;
    readonly unknownAuthor: string;
    readonly snapshot: (position: number) => string;
    readonly healthMetrics: Readonly<Record<BriefingTrendParts['metric'], string>>;
    // -- file reasons
    readonly storm: (pFix: string, rank: number, total: number) => string;
    readonly rain: (pChange: string, rank: number, total: number) => string;
    readonly cloud: (pChange: string) => string;
    readonly orphaned: (owners: readonly string[]) => string;
    readonly oneOwner: (owner: string, share: string) => string;
    readonly inCycle: (modules: number, severity: string) => string;
    readonly hub: (fanIn: number | null) => string;
    readonly sdp: string;
    readonly historyFile: (count: number, kind: string, when: string, z: number) => string;
    readonly complexHigh: (max: number) => string;
    readonly complexSome: (max: number) => string;
    readonly hardToMaintain: (index: number) => string;
    readonly large: (lines: number) => string;
    // -- advice
    readonly advice: {
        readonly storm: string; readonly orphaned: string; readonly cycle: string; readonly oneOwner: string;
        readonly hub: string; readonly churn: string; readonly fallback: string;
        readonly cycleHot: string; readonly cycleCold: string; readonly event: string;
        readonly truck: (busiest: readonly string[]) => string;
    };
    // -- project items
    readonly cycleTitle: (modules: number) => string;
    readonly cycleReason: (modules: number, severity: string, loop: string) => string;
    readonly busyMembers: (members: ReadonlyArray<{ readonly path: string; readonly weather: string }>, total: number) => string;
    readonly truckZero: (orphanedShare: string) => string;
    readonly truckReason: (value: number, names: readonly string[], orphanedShare: string) => string;
    readonly orphanedFiles: (orphaned: number, files: number, share: string) => string;
    readonly truckTitleZero: string;
    readonly truckTitle: (value: number, names: readonly string[]) => string;
    readonly eventTitle: (kind: string, when: string) => string;
    /** English keeps the analysis' own sentence; the other locales say it from the anomaly's fields. */
    readonly eventReason: (event: { readonly kind: string; readonly files: number; readonly z: number; readonly explanation: string; readonly subject: string }) => string;
    // -- analysis tiles and missing analyses
    readonly forecastMissing: (message: string | null) => string;
    readonly forecastLine: (storms: number, rain: number, files: number, commits: number, weak: boolean) => string;
    readonly knowledgeMissing: (forecastReady: boolean) => string;
    readonly knowledgeLine: (truckFactor: number, orphaned: number, singleOwner: number) => string;
    readonly smellsMissing: (hasGraph: boolean) => string;
    readonly smellsLine: (cycles: number, modulesInCycles: number, hubs: number, sdp: number) => string;
    readonly historyMissing: string;
    readonly historyLine: (events: number, frames: number, recent: number, recentFrames: number) => string;
    readonly missing: { readonly forecast: string; readonly graph: string; readonly movie: string };
    // -- headline
    readonly noAnalysisTitle: string;
    readonly noAnalysisSummary: string;
    /** #1113: the same, while Code Forecast is paused (no Forecast to open). */
    readonly noAnalysisSummaryNoForecast: string;
    readonly actTitle: (high: number) => string;
    readonly watchTitle: (count: number) => string;
    readonly calmTitle: string;
    readonly calmSummary: string;
    readonly lead: (title: string, labels: readonly string[]) => string;
    readonly more: (count: number) => string;
    readonly trend: (parts: BriefingTrendParts) => string;
    // -- agent text
    readonly text: {
        readonly header: (projectName: string, head: string | null, title: string) => string;
        readonly trend: (trend: string) => string;
        readonly analysesHeader: string;
        readonly itemsHeader: (shown: number, candidates: number) => string;
        /** `sources` is the item's sources already in words, joined. */
        readonly itemLine: (item: { readonly rank: number; readonly level: BriefingLevel; readonly score: number; readonly title: string; readonly kind: BriefingItemKind }, sources: string) => string;
        readonly today: string;
        readonly files: (shown: readonly string[], more: number) => string;
        readonly open: (path: string) => string;
        readonly notAvailable: (missing: readonly string[]) => string;
        readonly footer: string;
        readonly goThrough: string;
        readonly promptHeader: (rank: number, level: BriefingLevel, title: string) => string;
        readonly promptFiles: (files: readonly string[]) => string;
        readonly suggested: string;
        readonly ask: (kind: BriefingItemKind, path: string | null, projectName: string) => string;
    };
    // -- the panel page
    readonly page: {
        readonly title: string;
        readonly health: Readonly<Record<BriefingHealth, string>>;
        readonly kinds: Readonly<Record<BriefingItemKind, string>>;
        readonly levels: Readonly<Record<BriefingLevel, string>>;
        readonly score: (score: number) => string;
        readonly scoreTitle: string;
        readonly today: string;
        readonly trend: string;
        readonly lookAtToday: string;
        readonly tour: string; readonly tourTitle: string;
        readonly refresh: string;
        readonly copy: string; readonly copyTitle: string;
        readonly askBriefing: string;
        readonly openFile: string; readonly openFirstFile: string;
        readonly showInXr: string;
        readonly askAgent: string; readonly askAgentTitle: string;
        readonly more: (count: number) => string;
        readonly empty: string;
        readonly notAvailable: (missing: readonly string[]) => string;
        readonly footer: (shown: number, candidates: number) => string;
        readonly built: (when: string) => string;
    };
    // -- the VS Code panel's messages
    readonly panel: { readonly tabTitle: string; readonly noAnalysis: string; readonly copied: string };
}

const en: BriefingStrings = {
    locale: 'en',
    sources: { forecast: 'Forecast', knowledge: 'Knowledge', smells: 'Architecture', history: 'History', metrics: 'Metrics' },
    xrModes: { forecast: 'Code Forecast', 'dependency-graph': 'Dependency graph', evolution: 'Project evolution' },
    reasonLabels: {
        storm: 'storm', rain: 'rain', cloud: 'cloud', orphaned: 'orphaned', 'one owner': 'one owner', 'in a cycle': 'in a cycle', hub: 'hub',
        'unstable dependency': 'unstable dependency', 'recent burst': 'recent burst', 'unusual history': 'unusual history', complex: 'complex',
        'hard to maintain': 'hard to maintain', large: 'large', cycle: 'cycle', 'busy members': 'busy members', 'truck factor': 'truck factor',
        'orphaned files': 'orphaned files', extreme: 'extreme', strong: 'strong', notable: 'notable',
    },
    severity: (severity) => severity,
    weather: (weather) => weather,
    anomalyKinds: {
        'churn-burst': 'Churn burst', 'complexity-spike': 'Complexity spike', 'file-growth': 'File growth',
        'file-count-jump': 'File-count jump', 'mass-delete': 'Mass delete', 'mass-rename': 'Mass rename',
    },
    joinNames: (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`),
    unknownAuthor: 'an unknown author',
    snapshot: (position) => `snapshot ${position}`,
    healthMetrics: { truckFactor: 'Truck factor', orphaned: 'Orphaned files', singleOwner: 'Single-owner files', storms: 'Storms' },
    storm: (pFix, rank, total) => `Code Forecast storm: ${pFix} chance of a bug fix in the next window (rank ${rank} of ${total})`,
    rain: (pChange, rank, total) => `Code Forecast rain: ${pChange} chance of changing again soon (rank ${rank} of ${total})`,
    cloud: (pChange) => `Code Forecast cloud: above-average change probability (${pChange})`,
    orphaned: (owners) => `Nobody active knows it: its owner${owners.length > 1 ? 's' : ''} (${en.joinNames(owners)}) made no recent commit`,
    oneOwner: (owner, share) => `Only one active person knows it: ${owner}, ${share} of its recent commits`,
    inCycle: (modules, severity) => `Inside a dependency cycle of ${modules} modules (${severity})`,
    hub: (fanIn) => `An architecture hub${fanIn !== null ? `: ${fanIn} modules depend on it` : ''}, so a change ripples`,
    sdp: 'Part of a Stable Dependencies Principle violation',
    historyFile: (count, kind, when, z) => `Took part in ${count} ${count === 1 ? 'unusual history event' : 'unusual history events'} (strongest: ${kind.toLowerCase()} at ${when}, z=${z})`,
    complexHigh: (max) => `Its most complex function has cyclomatic complexity ${max}`,
    complexSome: (max) => `It has complex functions (max cyclomatic complexity ${max})`,
    hardToMaintain: (index) => `Its maintainability index is low (${index} of 100)`,
    large: (lines) => `It is large (${lines} lines)`,
    advice: {
        storm: 'It attracts bug fixes: read its recent fix commits and make sure its tests run before anyone edits it today.',
        orphaned: 'Nobody active knows it: have someone read it and its tests now, before a change forces it.',
        cycle: 'Do not add imports inside its cycle; look for the dependency to invert.',
        oneOwner: 'Only one person knows it: pair a second reviewer on its next change.',
        hub: 'Many modules depend on it: keep its exported API stable and review changes to it carefully.',
        churn: 'It keeps changing: keep diffs focused to avoid conflicts, and check the latest burst for regressions.',
        fallback: 'Have a look at it before it grows.',
        cycleHot: 'Its modules are changing anyway: this is a cheap week to break the loop (move the shared type out, or invert one import).',
        cycleCold: 'Do not add imports between its modules; break the loop when one of them next changes.',
        event: 'Recent bursts are where regressions hide: skim that commit\'s diff and check its files have tests.',
        truck: (busiest) => `Spread the knowledge where it matters: pair a second person on the busiest files they own${busiest.length > 0 ? ` (${busiest.join(', ')})` : ''}.`,
    },
    cycleTitle: (modules) => `Dependency cycle of ${modules} modules`,
    cycleReason: (modules, severity, loop) => `${modules} modules depend on each other in a loop (${severity}): ${loop}`,
    busyMembers: (members, total) => `${total} ${total === 1 ? 'of its modules is' : 'of its modules are'} in the forecast's storm or rain: ${members.map((member) => `${member.path} (${member.weather})`).join(', ')}`,
    truckZero: (share) => `Truck factor 0: ${share} of the files already have no active owner`,
    truckReason: (value, names, share) => `Truck factor ${value}: if ${en.joinNames(names)} left, ${share} of the files would have no active owner`,
    orphanedFiles: (orphaned, files, share) => `${orphaned} of ${files} files (${share}) already have no active owner`,
    truckTitleZero: 'Nobody active owns most files',
    truckTitle: (value, names) => `Truck factor ${value}: ${en.joinNames(names)}`,
    eventTitle: (kind, when) => `${kind} at ${when}`,
    eventReason: (event) => `${event.explanation} (z=${event.z})${event.subject ? `, in "${event.subject}"` : ''}`,
    forecastMissing: (message) => message ?? 'Not computed yet: open the Forecast mode in the XR scene once',
    forecastLine: (storms, rain, files, commits, weak) => `${storms} ${storms === 1 ? 'storm' : 'storms'} and ${rain} rain among ${files} files, learned from ${commits} commits${weak ? ' (the bug-fix model is weak on this history)' : ''}`,
    knowledgeMissing: (ready) => (ready ? 'The forecast predates the Knowledge layer: recompute it' : 'Comes with the Code Forecast'),
    knowledgeLine: (truck, orphaned, single) => `Truck factor ${truck}; ${orphaned} ${orphaned === 1 ? 'orphaned file' : 'orphaned files'}, ${single} with a single active owner`,
    smellsMissing: (hasGraph) => (hasGraph ? 'The dependency graph carries no smells' : 'The dependency graph is still computing'),
    smellsLine: (cycles, inCycles, hubs, sdp) => `${cycles} ${cycles === 1 ? 'cycle' : 'cycles'} (${inCycles} modules), ${hubs} ${hubs === 1 ? 'hub' : 'hubs'}, ${sdp} ${sdp === 1 ? 'SDP violation' : 'SDP violations'}`,
    historyMissing: 'The project-evolution movie is not made yet',
    historyLine: (events, frames, recent, recentFrames) => `${events} ${events === 1 ? 'unusual event' : 'unusual events'} over ${frames} snapshots, ${recent} in the last ${recentFrames}`,
    missing: {
        forecast: 'Code Forecast and Knowledge (open the Forecast mode once)',
        graph: 'architecture smells (dependency graph still computing)',
        movie: 'evolution anomalies (movie not made yet)',
    },
    noAnalysisTitle: 'No analysis to brief from yet',
    noAnalysisSummary: 'Only the metrics are there: open the Code Forecast, the Dependency graph or the Project evolution in the XR scene once.',
    noAnalysisSummaryNoForecast: 'Only the metrics are there: open the Dependency graph or the Project evolution in the XR scene once.',
    actTitle: (high) => `${high} ${high === 1 ? 'thing needs' : 'things need'} attention today`,
    watchTitle: (count) => `${count} ${count === 1 ? 'thing' : 'things'} to keep an eye on`,
    calmTitle: 'Nothing stands out today',
    calmSummary: 'No storm, cycle, knowledge gap or recent burst crosses the briefing\'s bar.',
    lead: (title, labels) => `Start with ${title}: ${labels.join(', ')}.`,
    more: (count) => ` ${count} more to keep an eye on.`,
    trend: (parts) => {
        const windows = `the last ${parts.windows} window${parts.windows === 1 ? '' : 's'}`;
        const label = en.healthMetrics[parts.metric];
        return parts.direction === 'same'
            ? `${label} held at ${parts.to} over ${windows}`
            : `${label} went ${parts.from} -> ${parts.to} in ${windows} (${parts.direction})`;
    },
    text: {
        header: (name, head, title) => `Project briefing${name ? ` of ${name}` : ''}${head ? ` at ${head}` : ''}: ${title}.`,
        trend: (trend) => `Trend: ${trend}.`,
        analysesHeader: 'What the analyses say:',
        itemsHeader: (shown, candidates) => `Ranked items (${shown} of ${candidates} above the bar; a file several analyses point at is one item with every reason):`,
        itemLine: (item, sources) => `${item.rank}. [${item.level}, score ${item.score}] ${item.title} (${item.kind}; ${sources})`,
        today: 'Today',
        files: (shown, more) => `Files: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
        open: (path) => `open ${path}`,
        notAvailable: (missing) => `Not available yet: ${missing.join(', ')}.`,
        footer: 'For one file in depth, call get_file_risk with its path.',
        goThrough: 'Go through this briefing with me: which item should we start with today, and what is the first concrete step?',
        promptHeader: (rank, level, title) => `Code-XR's project briefing ranks this #${rank} (${level}): ${title}.`,
        promptFiles: (files) => `Files: ${files.join(', ')}.`,
        suggested: 'Suggested',
        ask: (kind, path, name) => {
            const project = name ? ` in ${name}` : '';
            return kind === 'file'
                ? `Look at ${path}${project} and tell me what is risky in it and what we should do about it today. Call get_file_risk for it first.`
                : kind === 'cycle'
                    ? `Look at this dependency cycle${project} and propose the smallest change that breaks it (which import to invert or which type to move). Call get_architecture_smells kind="cycle" first.`
                    : kind === 'author'
                        ? `Help us spread the knowledge${project}: for the files below, summarise what each does and what a new reviewer must know. Call get_knowledge first.`
                        : `Review this unusual change${project}: what happened in that commit, and do its files have tests? Call get_evolution_anomalies first.`;
        },
    },
    page: {
        title: 'Project briefing',
        health: { act: 'Act today', watch: 'Keep an eye', calm: 'Calm' },
        kinds: { file: 'File', cycle: 'Cycle', author: 'People', event: 'History event' },
        levels: { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' },
        score: (score) => `score ${score}`,
        scoreTitle: 'Briefing score',
        today: 'Today:',
        trend: 'Trend:',
        lookAtToday: 'What to look at today',
        tour: 'Tour in XR',
        tourTitle: 'Opens the XR scene in the Code forecast and walks the camera through these items',
        refresh: 'Refresh',
        copy: 'Copy for an agent',
        copyTitle: 'The same text get_project_briefing returns',
        askBriefing: 'Ask agent about the briefing',
        openFile: 'Open file',
        openFirstFile: 'Open first file',
        showInXr: 'Show in XR',
        askAgent: 'Ask agent',
        askAgentTitle: 'Drafts a prompt with this item',
        more: (count) => `+${count} more`,
        empty: 'Nothing crosses the briefing\'s bar. The analyses below say what they looked at.',
        notAvailable: (missing) => `Not available yet: ${missing.join('; ')}.`,
        footer: (shown, candidates) => `${shown} of ${candidates} items above the bar. A file several analyses point at is one card with every reason; agents get the same list from <code>get_project_briefing</code>.`,
        built: (when) => ` Built ${when}.`,
    },
    panel: {
        tabTitle: 'Project Briefing',
        noAnalysis: 'Code-XR has nothing to brief from: run an XR analysis of the project folder (for example "Code-XR: Analyze Project (XR)") and keep it open. Open the Code Forecast in the scene once for the forecast and knowledge parts.',
        copied: 'Code-XR: project briefing copied',
    },
};

const ES_SEVERITY: Readonly<Record<string, string>> = { high: 'alta', medium: 'media', low: 'baja' };
const ES_WEATHER: Readonly<Record<string, string>> = { storm: 'tormenta', rain: 'lluvia', cloud: 'nubes', clear: 'despejado' };
const ES_KIND: Readonly<Record<BriefingItemKind, string>> = { file: 'archivo', cycle: 'ciclo', author: 'personas', event: 'evento' };
const ES_LEVEL: Readonly<Record<BriefingLevel, string>> = { HIGH: 'ALTO', MEDIUM: 'MEDIO', LOW: 'BAJO' };
const esCount = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const esJoin = (names: readonly string[]): string => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`);

const es: BriefingStrings = {
    locale: 'es',
    sources: { forecast: 'Pronóstico', knowledge: 'Conocimiento', smells: 'Arquitectura', history: 'Historial', metrics: 'Métricas' },
    xrModes: { forecast: 'Pronóstico de código', 'dependency-graph': 'Grafo de dependencias', evolution: 'Evolución del proyecto' },
    reasonLabels: {
        storm: 'tormenta', rain: 'lluvia', cloud: 'nubes', orphaned: 'huérfano', 'one owner': 'un solo dueño', 'in a cycle': 'en un ciclo',
        hub: 'nodo central', 'unstable dependency': 'dependencia inestable', 'recent burst': 'pico reciente', 'unusual history': 'historial inusual',
        complex: 'complejo', 'hard to maintain': 'difícil de mantener', large: 'grande', cycle: 'ciclo', 'busy members': 'módulos con riesgo',
        'truck factor': 'truck factor', 'orphaned files': 'archivos huérfanos', extreme: 'extremo', strong: 'fuerte', notable: 'notable',
    },
    severity: (severity) => ES_SEVERITY[severity] ?? severity,
    weather: (weather) => ES_WEATHER[weather] ?? weather,
    anomalyKinds: {
        'churn-burst': 'Pico de churn', 'complexity-spike': 'Pico de complejidad', 'file-growth': 'Crecimiento de un archivo',
        'file-count-jump': 'Salto en el número de archivos', 'mass-delete': 'Borrado masivo', 'mass-rename': 'Renombrado masivo',
    },
    joinNames: esJoin,
    unknownAuthor: 'un autor desconocido',
    snapshot: (position) => `instantánea ${position}`,
    healthMetrics: { truckFactor: 'Truck factor', orphaned: 'Archivos huérfanos', singleOwner: 'Archivos con un solo dueño', storms: 'Tormentas' },
    storm: (pFix, rank, total) => `Tormenta en el pronóstico: ${pFix} de probabilidad de necesitar un arreglo en la próxima ventana (puesto ${rank} de ${total})`,
    rain: (pChange, rank, total) => `Lluvia en el pronóstico: ${pChange} de probabilidad de volver a cambiar pronto (puesto ${rank} de ${total})`,
    cloud: (pChange) => `Nubes en el pronóstico: probabilidad de cambio por encima de la media (${pChange})`,
    orphaned: (owners) => `Nadie activo lo conoce: ${owners.length > 1 ? 'sus autores principales' : 'su autor principal'} (${esJoin(owners)}) no ${owners.length > 1 ? 'han' : 'ha'} hecho commits recientes`,
    oneOwner: (owner, share) => `Solo lo conoce una persona activa: ${owner}, con el ${share} de sus commits recientes`,
    inCycle: (modules, severity) => `Dentro de un ciclo de dependencias de ${modules} módulos (gravedad ${ES_SEVERITY[severity] ?? severity})`,
    hub: (fanIn) => `Un nodo central de la arquitectura${fanIn !== null ? `: ${esCount(fanIn, 'módulo depende', 'módulos dependen')} de él` : ''}, así que cualquier cambio se propaga`,
    sdp: 'Forma parte de una violación del principio de dependencias estables (SDP)',
    historyFile: (count, kind, when, z) => `Participó en ${esCount(count, 'evento inusual', 'eventos inusuales')} del historial de Git (el más fuerte: ${kind.toLowerCase()} del ${when}, z=${z})`,
    complexHigh: (max) => `Su función más compleja tiene complejidad ciclomática ${max}`,
    complexSome: (max) => `Tiene funciones complejas (complejidad ciclomática máxima ${max})`,
    hardToMaintain: (index) => `Su índice de mantenibilidad es bajo (${index} de 100)`,
    large: (lines) => `Es grande (${lines} líneas)`,
    advice: {
        storm: 'Atrae arreglos de bugs: revisa sus commits de arreglo recientes y asegúrate de que sus tests pasan antes de que nadie lo toque hoy.',
        orphaned: 'Nadie activo lo conoce: que alguien lea el código y sus tests ahora, antes de que un cambio obligue a hacerlo con prisa.',
        cycle: 'No añadas imports dentro de su ciclo; busca la dependencia que se puede invertir.',
        oneOwner: 'Solo lo conoce una persona: añade un segundo revisor en su próximo cambio.',
        hub: 'Muchos módulos dependen de él: mantén estable su API pública y revisa con cuidado cualquier cambio.',
        churn: 'No para de cambiar: haz diffs pequeños para evitar conflictos y revisa el último pico por si trajo regresiones.',
        fallback: 'Échale un vistazo antes de que crezca.',
        cycleHot: 'Sus módulos están cambiando de todas formas: es buena semana para romper el ciclo (saca el tipo compartido o invierte un import).',
        cycleCold: 'No añadas imports entre sus módulos; rompe el ciclo la próxima vez que cambie alguno.',
        event: 'Las regresiones suelen esconderse en los picos recientes: revisa el diff de ese commit y comprueba que sus archivos tienen tests.',
        truck: (busiest) => `Reparte el conocimiento donde más importa: pon a una segunda persona en los archivos más activos que controla${busiest.length > 0 ? ` (${busiest.join(', ')})` : ''}.`,
    },
    cycleTitle: (modules) => `Ciclo de dependencias de ${modules} módulos`,
    cycleReason: (modules, severity, loop) => `${modules} módulos dependen unos de otros en bucle (gravedad ${ES_SEVERITY[severity] ?? severity}): ${loop}`,
    busyMembers: (members, total) => `${total} de sus módulos ${total === 1 ? 'está' : 'están'} en tormenta o lluvia en el pronóstico: ${members.map((member) => `${member.path} (${ES_WEATHER[member.weather] ?? member.weather})`).join(', ')}`,
    truckZero: (share) => `Truck factor 0: el ${share} de los archivos ya no tiene ningún dueño activo`,
    truckReason: (value, names, share) => `Truck factor ${value}: si ${esJoin(names)} se ${names.length > 1 ? 'fueran' : 'fuera'}, el ${share} de los archivos se quedaría sin dueño activo`,
    orphanedFiles: (orphaned, files, share) => `${orphaned} de ${files} archivos (${share}) ya no ${orphaned === 1 ? 'tiene' : 'tienen'} dueño activo`,
    truckTitleZero: 'Nadie activo controla la mayoría de los archivos',
    truckTitle: (value, names) => `Truck factor ${value}: ${esJoin(names)}`,
    eventTitle: (kind, when) => `${kind} del ${when}`,
    eventReason: (event) => `${event.kind}: ${esCount(event.files, 'archivo', 'archivos')}, z=${event.z}${event.subject ? `, en el commit «${event.subject}»` : ''}`,
    forecastMissing: (message) => (message ? 'No hay pronóstico para esta carpeta (el motivo está en el panel del Pronóstico)' : 'Aún sin calcular: abre una vez el modo Pronóstico en la escena XR'),
    forecastLine: (storms, rain, files, commits, weak) => `${storms} en tormenta y ${rain} con lluvia de ${files} archivos, aprendido de ${commits} commits${weak ? ' (el modelo de arreglos es débil con este historial)' : ''}`,
    knowledgeMissing: (ready) => (ready ? 'El pronóstico es anterior a la capa Conocimiento: recalcúlalo' : 'Llega con el Pronóstico'),
    knowledgeLine: (truck, orphaned, single) => `Truck factor ${truck}; ${esCount(orphaned, 'archivo huérfano', 'archivos huérfanos')}, ${single} con un solo dueño activo`,
    smellsMissing: (hasGraph) => (hasGraph ? 'El grafo de dependencias no incluye problemas de arquitectura' : 'El grafo de dependencias aún se está calculando'),
    smellsLine: (cycles, inCycles, hubs, sdp) => `${esCount(cycles, 'ciclo', 'ciclos')} (${inCycles} módulos), ${esCount(hubs, 'nodo central', 'nodos centrales')}, ${esCount(sdp, 'violación SDP', 'violaciones SDP')}`,
    historyMissing: 'La película de evolución del proyecto aún no está hecha',
    historyLine: (events, frames, recent, recentFrames) => `${esCount(events, 'evento inusual', 'eventos inusuales')} en ${frames} instantáneas, ${recent} en las últimas ${recentFrames}`,
    missing: {
        forecast: 'Pronóstico y Conocimiento (abre una vez el modo Pronóstico)',
        graph: 'problemas de arquitectura (el grafo de dependencias aún se está calculando)',
        movie: 'anomalías de la evolución (la película aún no está hecha)',
    },
    noAnalysisTitle: 'Aún no hay análisis para el informe',
    noAnalysisSummary: 'Solo están las métricas: abre una vez el Pronóstico, el Grafo de dependencias o la Evolución del proyecto en la escena XR.',
    noAnalysisSummaryNoForecast: 'Solo están las métricas: abre una vez el Grafo de dependencias o la Evolución del proyecto en la escena XR.',
    actTitle: (high) => `${high} ${high === 1 ? 'cosa necesita' : 'cosas necesitan'} atención hoy`,
    watchTitle: (count) => `${count} ${count === 1 ? 'cosa que vigilar' : 'cosas que vigilar'}`,
    calmTitle: 'Hoy no destaca nada',
    calmSummary: 'Ninguna tormenta, ciclo, hueco de conocimiento ni pico reciente supera el umbral del informe.',
    lead: (title, labels) => `Empieza por ${title}: ${labels.join(', ')}.`,
    more: (count) => ` ${count} más que vigilar.`,
    trend: (parts) => {
        const windows = parts.windows === 1 ? 'la última ventana' : `las últimas ${parts.windows} ventanas`;
        const label = es.healthMetrics[parts.metric];
        return parts.direction === 'same'
            ? `${label}: se mantiene en ${parts.to} en ${windows}`
            : `${label}: de ${parts.from} a ${parts.to} en ${windows} (${parts.direction === 'worse' ? 'peor' : 'mejor'})`;
    },
    text: {
        header: (name, head, title) => `Informe del proyecto${name ? ` ${name}` : ''}${head ? ` en ${head}` : ''}: ${title}.`,
        trend: (trend) => `Tendencia: ${trend}.`,
        analysesHeader: 'Qué dicen los análisis:',
        itemsHeader: (shown, candidates) => `Elementos por orden (${shown} de ${candidates} por encima del umbral; un archivo señalado por varios análisis es un solo elemento con todos sus motivos):`,
        itemLine: (item, sources) => `${item.rank}. [${ES_LEVEL[item.level]}, puntuación ${item.score}] ${item.title} (${ES_KIND[item.kind]}; ${sources})`,
        today: 'Hoy',
        files: (shown, more) => `Archivos: ${shown.join(', ')}${more > 0 ? ` y ${more} más` : ''}`,
        open: (path) => `abre ${path}`,
        notAvailable: (missing) => `Aún no disponible: ${missing.join(', ')}.`,
        footer: 'Para ver un archivo en detalle, llama a get_file_risk con su ruta.',
        goThrough: 'Repasa conmigo este informe: ¿por qué elemento empezamos hoy y cuál es el primer paso concreto?',
        promptHeader: (rank, level, title) => `El informe del proyecto de Code-XR pone esto en el puesto ${rank} (${ES_LEVEL[level]}): ${title}.`,
        promptFiles: (files) => `Archivos: ${files.join(', ')}.`,
        suggested: 'Sugerencia',
        ask: (kind, path, name) => {
            const project = name ? ` en ${name}` : '';
            return kind === 'file'
                ? `Mira ${path}${project} y dime qué tiene de arriesgado y qué deberíamos hacer hoy. Llama antes a get_file_risk con ese archivo.`
                : kind === 'cycle'
                    ? `Mira este ciclo de dependencias${project} y propón el cambio más pequeño que lo rompa (qué import invertir o qué tipo mover). Llama antes a get_architecture_smells kind="cycle".`
                    : kind === 'author'
                        ? `Ayúdanos a repartir el conocimiento${project}: para los archivos de abajo, resume qué hace cada uno y qué debe saber un revisor nuevo. Llama antes a get_knowledge.`
                        : `Revisa este cambio inusual${project}: ¿qué pasó en ese commit y tienen tests sus archivos? Llama antes a get_evolution_anomalies.`;
        },
    },
    page: {
        title: 'Informe del proyecto',
        health: { act: 'Actúa hoy', watch: 'Vigilar', calm: 'En calma' },
        kinds: { file: 'Archivo', cycle: 'Ciclo', author: 'Personas', event: 'Evento del historial' },
        levels: { HIGH: 'Alto', MEDIUM: 'Medio', LOW: 'Bajo' },
        score: (score) => `puntuación ${score}`,
        scoreTitle: 'Puntuación en el informe',
        today: 'Hoy:',
        trend: 'Tendencia:',
        lookAtToday: 'Qué mirar hoy',
        tour: 'Recorrido en XR',
        tourTitle: 'Abre la escena XR en el Pronóstico de código y lleva la cámara por estos elementos',
        refresh: 'Actualizar',
        copy: 'Copiar para un agente',
        copyTitle: 'El mismo texto que devuelve get_project_briefing (en inglés, como lo reciben los agentes)',
        askBriefing: 'Preguntar al agente por el informe',
        openFile: 'Abrir archivo',
        openFirstFile: 'Abrir el primer archivo',
        showInXr: 'Ver en XR',
        askAgent: 'Preguntar al agente',
        askAgentTitle: 'Prepara un prompt con este elemento',
        more: (count) => `+${count} más`,
        empty: 'Nada supera el umbral del informe. Los análisis de abajo dicen qué han revisado.',
        notAvailable: (missing) => `Aún no disponible: ${missing.join('; ')}.`,
        footer: (shown, candidates) => `${shown} de ${candidates} elementos por encima del umbral. Un archivo señalado por varios análisis es una sola tarjeta con todos sus motivos; los agentes reciben la misma lista con <code>get_project_briefing</code>.`,
        built: (when) => ` Generado el ${when}.`,
    },
    panel: {
        tabTitle: 'Informe del proyecto',
        noAnalysis: 'Code-XR no tiene nada con qué preparar el informe: lanza un análisis XR de la carpeta del proyecto (por ejemplo "Code-XR: Analyze Project (XR)") y déjalo abierto. Abre una vez el Pronóstico de código en la escena para las partes de pronóstico y conocimiento.',
        copied: 'Code-XR: informe del proyecto copiado',
    },
};

export const BRIEFING_STRINGS: Readonly<Record<BriefingLocale, BriefingStrings>> = { en, es };

/** The catalogue of `locale` (English for anything unknown). */
export function briefingStrings(locale?: string | null): BriefingStrings {
    return BRIEFING_STRINGS[briefingLocaleOf(locale)];
}
