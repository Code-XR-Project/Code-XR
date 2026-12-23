import { normalize } from '../artefacts/readings';
import type { FunctionsSnapshot } from './analysisState';
import {
    NO_EVOLUTION, NO_FORECAST, NO_GRAPH, readDependencyGraph, readEvolution, readEvolutionManifest, readForecast, readMetrics,
} from './analysisFiles';
import { dependenciesReport, evolutionReport, functionMetricOf, functionsReport, hotspotsReport, KEY_METRICS, metricsReport, NO_FUNCTION_METRICS } from './metricReports';
import { anomaliesReport, fileRiskReport, forecastReport, smellKindOf, smellsReport } from './riskReports';
import { knowledgeFilterOf, knowledgeReport } from './knowledgeReports';
import { healthTimelineReport } from './healthReports';
import { climateReport } from './climateReports';
import { clip, limitArg, numberArg, stringArg } from './queryArgs';
import { buildProjectBriefing } from '../briefing/projectBriefing';
import { briefingText } from '../briefing/briefingText';
import { briefingLocaleOf } from '../briefing/briefingLocale';
import { dossierText, readFileDossier } from './building-talk/fileDossier';
import { isFeaturePaused } from '../analysis/launch/pausedFeatures';
import { agentTurnsReport, readAgentFlowDataset, readSceneSelection, sceneSelectionReport } from './agentDataReports';

/**
 * Code-XR's analysis queries for AI agents (#632): one definition per query
 * (name, description, JSON Schema, run), shared by every surface that offers
 * them — the Code-XR MCP server the VS Code extension registers
 * (core/agent-context/codexrMcpServer.ts), and the IDE's built-in agent and
 * MCP server (apps/ide), which import this module as
 * `@codexr/core/agent-context/analysisQueries`. Each query only reads what an
 * analysis already wrote into its static folder; none starts an analysis or
 * opens a socket. One, get_file_story (#995), also reads one file's Git log
 * (read-only, bounded, offline).
 *
 * Paths in arguments are relative to the analysed folder; the MCP server
 * maps project-relative and absolute paths onto it before `run`.
 */

/** Where a query finds what is not in the analysis folder (IDE O22, #524). */
export interface QuerySources {
    /** The project's per-function metrics, or null while they are not measured. */
    functions?(): Promise<FunctionsSnapshot | null>;
}

export interface QueryParameter {
    readonly type: 'string' | 'integer';
    readonly description: string;
    readonly enum?: readonly string[];
}

/** One read-only analysis query: what a tool needs, minus how it finds the analysis folder. */
export interface AnalysisQuery {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    /** JSON Schema of the arguments: strings and integers only. */
    readonly parameters: {
        readonly type: 'object';
        readonly properties: Readonly<Record<string, QueryParameter>>;
        readonly required?: readonly string[];
    };
    /** #1215: the answer is about the scene or the chat, not the measurements: no analysis age before it. */
    readonly bare?: boolean;
    /** One line for a chat: what the call asks. */
    summary(args: Record<string, unknown>): string;
    /** The answer as text (clipped), from the analysis folder `root`; throws a readable Error. */
    run(args: Record<string, unknown>, root: string, sources?: QuerySources): Promise<string>;
}

const metricDescription = `Metric name, e.g. ${KEY_METRICS.slice(0, 7).join(', ')}.`;
const pathOf = (args: Record<string, unknown>): string => normalize(args['path'] as string | undefined);
const pathProperty = (description: string): QueryParameter => ({ type: 'string', description });
const limitProperty = (fallback: number, max: number): QueryParameter => ({ type: 'integer', description: `How many entries (default ${fallback}, max ${max}).` });

async function functionsOf(sources: QuerySources | undefined): Promise<FunctionsSnapshot | null> {
    return (await sources?.functions?.().catch(() => null)) ?? null;
}

/** Every query, paused or not (#1113): the paused ones keep their code and their tests. */
export const ALL_ANALYSIS_QUERIES: readonly AnalysisQuery[] = [
    {
        name: 'get_analysis_status',
        title: 'Check what the analysis holds',
        description: 'What the Code-XR analysis of this project can answer right now: how many files it measured, and whether the dependency graph (with architecture smells), the Code Forecast, the project-evolution movie (with anomalies) and per-function metrics exist yet. Call it first to know which other tools will work.',
        parameters: { type: 'object', properties: {} },
        summary: () => 'what the analysis holds',
        async run(_args, root, sources) {
            return clip(await analysisStatusReport(root, sources));
        },
    },
    {
        name: 'get_project_briefing',
        title: 'Brief me on the whole project',
        description: 'The Code-XR project briefing, the morning "what to look at today" list: merges the Code Forecast (storm and rain files), its Knowledge layer (orphaned and single-owner files, truck factor), the architecture smells (dependency cycles, hubs) and recent unusual Git history events into one ranked list. A file several analyses point at is one item with every reason, ranked higher. Each item has a HIGH/MEDIUM/LOW level, its reasons and what to do today. Works with whatever analyses exist and says which are missing. Call it at the start of a session; then get_file_risk for one file in depth.',
        parameters: {
            type: 'object',
            properties: {
                limit: limitProperty(8, 30),
                locale: { type: 'string', description: 'Language of the briefing text: en (default) or es (Spanish). File paths and identifiers are never translated.', enum: ['en', 'es'] },
            },
        },
        summary: () => 'the project briefing',
        async run(args, root) {
            const [records, forecast, graph, movie] = await Promise.all([readMetrics(root), readForecast(root), readDependencyGraph(root), readEvolutionManifest(root)]);
            const locale = briefingLocaleOf(stringArg(args, 'locale', false));
            return clip(briefingText(buildProjectBriefing({ records, forecast, graph, movie }, { limit: limitArg(args, 8, 30), locale })));
        },
    },
    {
        name: 'get_file_risk',
        title: 'Brief me on one file before editing',
        description: 'A one-file risk briefing to read BEFORE editing a file: joins the Code Forecast (bug-fix and change probability with reasons, and who knows the file: orphaned files and files only one active person knows), the architecture smells (dependency cycles, hubs), the code metrics (complexity, size, maintainability) and unusual Git history events into a HIGH/MEDIUM/LOW level, "be careful because" reasons and concrete precautions.',
        parameters: { type: 'object', properties: { path: pathProperty('The file, relative to the project root (or absolute).') }, required: ['path'] },
        summary: (args) => `risk of ${pathOf(args)}`,
        async run(args, root, sources) {
            const file = stringArg(args, 'path', true) ?? '';
            const [records, forecast, graph, movie, functions] = await Promise.all([
                readMetrics(root), readForecast(root), readDependencyGraph(root), readEvolutionManifest(root), functionsOf(sources),
            ]);
            return clip(fileRiskReport({ path: file, records, forecast, graph, movie, functions }));
        },
    },
    {
        name: 'get_file_story',
        title: 'Tell me the story of one file',
        description: 'The story of one file as numbered facts (F1, F2...): its size and complexity, its Git history (created when and by whom, commits, last change, renames), its authors and their share, its bug-fix commits with subjects, its activity in the last 90 days, who knows it, its Code Forecast and dependencies, and its overall risk. The same evidence the XR scene uses when a person asks a building a question ("Talk to the buildings"). Use it to explain WHY a file is the way it is; cite the fact ids.',
        parameters: { type: 'object', properties: { path: pathProperty('The file, relative to the project root (or absolute).') }, required: ['path'] },
        summary: (args) => `story of ${pathOf(args)}`,
        async run(args, root, sources) {
            const file = stringArg(args, 'path', true) ?? '';
            return clip(dossierText(await readFileDossier(root, file, { functions: sources?.functions })));
        },
    },
    {
        name: 'get_forecast',
        title: 'Read the Code Forecast',
        description: 'Code-XR\'s Code Forecast, learned from the project\'s own Git history: the files most likely to need a bug fix (target "fix", default) or to change (target "change") in the next stretch of commits, each with its probability, weather (storm, rain, cloud, clear) and the history features that drive it, plus how well the model did in its back-test against a naive baseline.',
        parameters: {
            type: 'object',
            properties: {
                target: { type: 'string', description: 'fix (default): bug-fix probability; change: change probability.', enum: ['fix', 'change'] },
                path: pathProperty('Only files under this folder.'),
                limit: limitProperty(10, 50),
            },
        },
        summary: (args) => `forecast (${String(args['target'] ?? 'fix')})`,
        async run(args, root) {
            const target = stringArg(args, 'target', false) ?? 'fix';
            if (target !== 'fix' && target !== 'change') {
                throw new Error('Argument "target" must be "fix" or "change".');
            }
            const dataset = await readForecast(root);
            if (!dataset) {
                throw new Error(NO_FORECAST);
            }
            return clip(forecastReport(dataset, target, limitArg(args, 10, 50), stringArg(args, 'path', false)));
        },
    },
    {
        name: 'get_knowledge',
        title: 'Who knows the code',
        description: 'The Knowledge layer of Code-XR\'s Code Forecast, from the project\'s Git history: each file\'s owners by degree of authorship (recent commits weigh more), the project\'s truck factor (how many active people would have to leave before more than half of the files have no active owner), and the files nobody active knows (orphaned) or only one active person knows, busiest first. Use it to pick a reviewer or to know when a change touches code nobody remembers.',
        parameters: {
            type: 'object',
            properties: {
                filter: { type: 'string', description: 'all (default): orphaned and single-owner files; orphaned; single-owner.', enum: ['all', 'orphaned', 'single-owner'] },
                path: pathProperty('Only files under this folder.'),
                limit: limitProperty(15, 60),
            },
        },
        summary: (args) => `who knows ${args['path'] ? pathOf(args) : 'the code'}`,
        async run(args, root) {
            const filter = knowledgeFilterOf(stringArg(args, 'filter', false));
            const dataset = await readForecast(root);
            if (!dataset) {
                throw new Error(NO_FORECAST);
            }
            return clip(knowledgeReport(dataset, filter, limitArg(args, 15, 60), stringArg(args, 'path', false)));
        },
    },
    {
        name: 'get_city_climate',
        title: 'The weather over the code city',
        description: 'The city climate of Code-XR\'s Code Forecast (#988): one sky per folder, fused from three signals the code alone does not show. Storm = predicted failures concentrate there (Code Forecast\'s bug-fix risk, or a repo-trained predictor\'s .codexr/predictions/failure-risk.json when present); fog = the code is known by one active person or by nobody active; sun = good test evidence (a coverage report when there is one, otherwise test files named after or naming the code and co-changing with it). Without a path: the worst folders first (storm in fog, storm, fog). With a file or folder path: its sky and the reasons. Use it to decide where a change needs extra tests or a second reviewer.',
        parameters: {
            type: 'object',
            properties: {
                path: pathProperty('A file or folder, relative to the project root; omit for the whole city.'),
                limit: limitProperty(12, 60),
            },
        },
        summary: (args) => `the climate of ${args['path'] ? pathOf(args) : 'the code city'}`,
        async run(args, root) {
            const dataset = await readForecast(root);
            if (!dataset) {
                throw new Error(NO_FORECAST);
            }
            return clip(climateReport(dataset, stringArg(args, 'path', false), limitArg(args, 12, 60)));
        },
    },
    {
        name: 'get_health_timeline',
        title: 'How the project\'s health moved',
        description: 'The health timeline of Code-XR\'s Code Forecast (#654), replayed from the project\'s Git history window by window: the truck factor (active and all-time), the orphaned and single-owner files, and how many files were storms (likely bug-fix hot spots) for the model of that time, plus the unusual events of the project-evolution movie placed on the windows. Starts with the headline trend ("Truck factor went 3 -> 1 in the last 6 windows"). Use it to tell whether the project is getting riskier or healthier, not only where the risk is today.',
        parameters: { type: 'object', properties: { span: { type: 'integer', description: 'Windows the trends look back over (default 6, 1..20).' } } },
        summary: () => 'the health timeline',
        async run(args, root) {
            const [dataset, movie] = await Promise.all([readForecast(root), readEvolutionManifest(root)]);
            if (!dataset) {
                throw new Error(NO_FORECAST);
            }
            return clip(healthTimelineReport(dataset, movie, limitArg({ limit: args['span'] }, 6, 20)));
        },
    },
    {
        name: 'get_architecture_smells',
        title: 'Read the architecture smells',
        description: 'Architecture smells of the project\'s dependency graph: dependency cycles (with one concrete loop), hub modules many others depend on, and violations of the Stable Dependencies Principle (instability I = Ce / (Ca + Ce)), ranked by severity, optionally only those involving a file or folder.',
        parameters: {
            type: 'object',
            properties: {
                kind: { type: 'string', description: 'Only this kind: cycle, hub or sdp-violation.', enum: ['cycle', 'hub', 'sdp-violation'] },
                path: pathProperty('Only smells involving this file or folder.'),
                limit: limitProperty(15, 60),
            },
        },
        summary: (args) => `architecture smells${args['path'] ? ` of ${pathOf(args)}` : ''}`,
        async run(args, root) {
            const graph = await readDependencyGraph(root);
            if (!graph) {
                throw new Error(NO_GRAPH);
            }
            return clip(smellsReport(graph, smellKindOf(stringArg(args, 'kind', false)), stringArg(args, 'path', false), limitArg(args, 15, 60)));
        },
    },
    {
        name: 'get_evolution_anomalies',
        title: 'Read unusual history events',
        description: 'Unusual transitions in the project\'s Git history, detected over Code-XR\'s project-evolution movie with robust z-scores: churn bursts, complexity spikes, file growth, file-count jumps, mass deletes and renames, each with its commit, date, strength and the files responsible.',
        parameters: {
            type: 'object',
            properties: {
                path: pathProperty('Only events involving this file or folder.'),
                kind: { type: 'string', description: 'Only this kind.', enum: ['churn-burst', 'complexity-spike', 'file-growth', 'file-count-jump', 'mass-delete', 'mass-rename'] },
                limit: limitProperty(10, 24),
            },
        },
        summary: (args) => `history anomalies${args['path'] ? ` of ${pathOf(args)}` : ''}`,
        async run(args, root) {
            const [movie, records] = await Promise.all([readEvolutionManifest(root), readMetrics(root)]);
            if (!movie || movie.frames.length === 0) {
                throw new Error(NO_EVOLUTION);
            }
            return clip(anomaliesReport(movie, records, stringArg(args, 'path', false), stringArg(args, 'kind', false), limitArg(args, 10, 24)));
        },
    },
    {
        name: 'get_metrics',
        title: 'Read Code-XR metrics',
        description: 'Code-XR metrics (lines, functions, complexity, cognitive complexity, maintainability, parameters, nesting) for one file, or totals and averages for a folder or the whole project.',
        parameters: { type: 'object', properties: { path: pathProperty('A file or folder relative to the project root; omit for the whole project.') } },
        summary: (args) => `metrics of ${pathOf(args) || 'the project'}`,
        async run(args, root) {
            return clip(metricsReport(await readMetrics(root), stringArg(args, 'path', false)));
        },
    },
    {
        name: 'get_hotspots',
        title: 'Find complexity hot spots',
        description: 'The files that rank highest on a Code-XR metric (default maxComplexity), optionally under a folder: where to look first for risky code.',
        parameters: {
            type: 'object',
            properties: {
                metric: { type: 'string', description: metricDescription },
                limit: limitProperty(10, 50),
                path: pathProperty('Only files under this folder.'),
            },
        },
        summary: (args) => `top files by ${String(args['metric'] ?? 'maxComplexity')}`,
        async run(args, root) {
            const metric = stringArg(args, 'metric', false) ?? 'maxComplexity';
            return clip(hotspotsReport(await readMetrics(root), metric, limitArg(args, 10, 50), stringArg(args, 'path', false)));
        },
    },
    {
        name: 'get_dependencies',
        title: 'Read the dependency graph',
        description: 'From Code-XR\'s dependency graph: for a file, what it depends on and what uses it; without a file, the most connected files and any cycles.',
        parameters: {
            type: 'object',
            properties: {
                path: pathProperty('A file relative to the project root; omit for the overview.'),
                limit: limitProperty(20, 100),
            },
        },
        summary: (args) => `dependencies of ${pathOf(args) || 'the project'}`,
        async run(args, root) {
            const graph = await readDependencyGraph(root);
            if (!graph) {
                throw new Error(NO_GRAPH);
            }
            return clip(dependenciesReport(graph, stringArg(args, 'path', false), limitArg(args, 20, 100)));
        },
    },
    {
        name: 'get_evolution',
        title: 'Read the project\'s evolution',
        description: 'How metrics changed across the Git history snapshots of Code-XR\'s project-evolution movie: the whole project, or one metric for a file or folder.',
        parameters: {
            type: 'object',
            properties: {
                path: pathProperty('A file or folder; omit for project totals.'),
                metric: { type: 'string', description: `${metricDescription} Used with path; default codeLines.` },
            },
        },
        summary: (args) => `evolution of ${pathOf(args) || 'the project'}`,
        async run(args, root) {
            const frames = await readEvolution(root);
            if (!frames || frames.length === 0) {
                throw new Error(NO_EVOLUTION);
            }
            return clip(evolutionReport(frames, stringArg(args, 'path', false), stringArg(args, 'metric', false) ?? 'codeLines'));
        },
    },
    {
        name: 'get_functions',
        title: 'Read per-function metrics',
        description: 'Per-function Code-XR metrics (cyclomatic complexity CCN, lines of code NLOC, parameters, line range): every function of one file, or the top functions under a folder ranked by a metric. Only where the host measures them (the Code-XR IDE).',
        parameters: {
            type: 'object',
            properties: {
                path: pathProperty('A file (all its functions) or a folder (its top functions); omit for the whole project.'),
                metric: { type: 'string', description: 'Ranking for a folder: complexity (default), lines or parameters.' },
                limit: limitProperty(10, 100),
            },
        },
        summary: (args) => `functions of ${pathOf(args) || 'the project'}`,
        async run(args, _root, sources) {
            const metric = functionMetricOf(stringArg(args, 'metric', false));
            const snapshot = await functionsOf(sources);
            if (!snapshot) {
                throw new Error(NO_FUNCTION_METRICS);
            }
            return clip(functionsReport(snapshot, stringArg(args, 'path', false), metric, limitArg(args, 10, 100)));
        },
    },    {
        // #1215: what the person last clicked in the scene, so "this one" means the same to both.
        name: 'get_scene_selection',
        title: 'Read what the person selected in the scene',
        description: 'The building, function or record the person last clicked in the Code-XR scene (path relative to the project, line and function when there is one, which analysis, how long ago). Call it when they say "this file", "this one", "the one I selected" or "what I am looking at" and do not name it; not otherwise.',
        parameters: { type: 'object', properties: {} },
        bare: true,
        summary: () => 'what the person selected in the scene',
        async run(_args, root) {
            return sceneSelectionReport(await readSceneSelection(root));
        },
    },
    {
        // #1215: what each turn of this chat changed, from Agent Flow.
        name: 'get_agent_turns',
        title: 'Read what each turn of this chat changed',
        description: 'What your own last turns in this chat changed, as Code-XR\'s Agent Flow recorded them: per turn, the files created, edited, moved or deleted, lines added and removed, functions added, changed or removed, the change in complexity, and the result of the tests it ran. Use it when the person asks what you (or a turn, or "since my last message") changed, or which turn broke something. A starting point: read the changed code before concluding.',
        parameters: {
            type: 'object',
            properties: {
                limit: limitProperty(5, 30),
                turn: { type: 'integer', description: 'Only this turn (1 is the first of the chat).' },
            },
        },
        bare: true,
        summary: (args) => (args['turn'] ? `what turn ${String(args['turn'])} changed` : 'what the last turns changed'),
        async run(args, root) {
            return clip(agentTurnsReport(await readAgentFlowDataset(root), limitArg(args, 5, 30), numberArg(args, 'turn')));
        },
    },
];

/**
 * #1113: the queries that only read the Code Forecast (its dataset and the
 * Knowledge, Climate and Health layers drawn from it). While the forecast is
 * paused no analysis writes one, so they are not offered at all. The queries
 * that merge several analyses (briefing, file risk, file story) answer from
 * whatever exists; they have switches of their own (PAUSABLE_QUERIES).
 */
export const FORECAST_ONLY_QUERIES: ReadonlySet<string> = new Set(['get_forecast', 'get_knowledge', 'get_city_climate', 'get_health_timeline']);

/**
 * #1119: the query of each feature paused later (the briefing, the file risk
 * lens and "Ask This File", whose dossier get_file_story is).
 */
export const PAUSABLE_QUERIES: Readonly<Record<string, string>> = Object.freeze({
    get_project_briefing: 'briefing',
    get_file_risk: 'fileRisk',
    get_file_story: 'buildingTalk',
});

function queryPaused(name: string): boolean {
    return (isFeaturePaused('forecast') && FORECAST_ONLY_QUERIES.has(name))
        || (Object.prototype.hasOwnProperty.call(PAUSABLE_QUERIES, name) && isFeaturePaused(PAUSABLE_QUERIES[name]));
}

/** The queries every surface offers: all of them, minus those of a paused feature. */
export const ANALYSIS_QUERIES: readonly AnalysisQuery[] = ALL_ANALYSIS_QUERIES.filter((query) => !queryPaused(query.name));

function graphStatus(graph: Awaited<ReturnType<typeof readDependencyGraph>>): string {
    if (!graph) {
        return `Dependency graph and architecture smells: ${NO_GRAPH}`;
    }
    const smells = graph.architectureSmells ? `${graph.architectureSmells.summary.totalSmells} found` : 'none computed';
    return `Dependency graph (get_dependencies): ${graph.nodes.length} nodes. Architecture smells (get_architecture_smells): ${smells}.`;
}

function forecastStatus(forecast: Awaited<ReturnType<typeof readForecast>>): string {
    if (isFeaturePaused('forecast')) {
        return 'Code Forecast: paused for now (Code-XR is focusing on Agent Flow); its tools are not offered.';
    }
    if (!forecast) {
        return `Code Forecast: ${NO_FORECAST}`;
    }
    const detail = forecast.status === 'ready' ? `${forecast.files.length} files forecast from ${forecast.history.commits} commits` : forecast.message ?? 'not enough history';
    const knowledge = forecast.knowledge
        ? ` Knowledge (get_knowledge): truck factor ${forecast.knowledge.truckFactor.value}, ${forecast.knowledge.orphaned} orphaned files.`
        : '';
    const health = forecast.health ? ` Health timeline (get_health_timeline): ${forecast.health.windows.length} windows.` : '';
    const climate = forecast.climate
        ? ` City climate (get_city_climate): ${forecast.climate.folders.filter((folder) => folder.condition === 'storm' || folder.condition === 'storm-fog').length} stormy folders.`
        : '';
    return `Code Forecast (get_forecast): ${detail}.${knowledge}${health}${climate}`;
}

function evolutionStatus(movie: Awaited<ReturnType<typeof readEvolutionManifest>>): string {
    return movie && movie.frames.length > 0
        ? `Project evolution (get_evolution): ${movie.frames.length} snapshots; anomalies (get_evolution_anomalies): ${movie.anomalies.length}.`
        : `Project evolution and anomalies: ${NO_EVOLUTION}`;
}

/** One line per part of the analysis, so an agent knows which tool can answer before calling it. */
export async function analysisStatusReport(root: string, sources?: QuerySources): Promise<string> {
    const records = await readMetrics(root);
    const languages = [...new Set(records.map((record) => record.language).filter((language): language is string => typeof language === 'string' && !!language))].sort();
    const [graph, forecast, movie, functions] = await Promise.all([
        readDependencyGraph(root), readForecast(root), readEvolutionManifest(root), functionsOf(sources),
    ]);
    return [
        `Metrics (${['get_metrics', 'get_hotspots', 'get_file_risk', 'get_project_briefing'].filter((name) => !queryPaused(name)).join(', ')}): ${records.length} files${languages.length ? ` in ${languages.join(', ')}` : ''}.`,
        graphStatus(graph),
        forecastStatus(forecast),
        evolutionStatus(movie),
        functions ? 'Per-function metrics (get_functions): available.' : 'Per-function metrics (get_functions): not measured by this host.',
    ].join('\n');
}

/** The query called `name`, or undefined. */
export function findQuery(name: string): AnalysisQuery | undefined {
    return ANALYSIS_QUERIES.find((query) => query.name === name);
}
