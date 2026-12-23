/**
 * Code-XR's analysis queries (A10, AF10), shared with the VS Code extension
 * (#641): the built-in agent's tools (analysisTools.ts), the IDE's Code-XR MCP
 * server (src/codexrMcp) and the prompt context read the same implementation
 * in `@codexr/core/agent-context`, so both hosts give agents the same metrics,
 * hot spots, dependencies, evolution, per-function metrics, Code Forecast,
 * architecture smells, evolution anomalies and file-risk briefing.
 *
 * This module only re-exports what the IDE imports, so its importers keep
 * one path; there is no query code left in apps/ide.
 */
export { ANALYSIS_QUERIES, analysisStatusReport, findQuery, type AnalysisQuery, type QueryParameter, type QuerySources } from '@codexr/core/agent-context/analysisQueries';
export { normalize } from '@codexr/core/artefacts/readings';
export { NO_ANALYSIS, readEvolution, readMetrics, type FileMetrics } from '@codexr/core/agent-context/analysisFiles';
export {
    dependenciesReport, evolutionReport, functionMetricOf, functionsReport, hotspotsReport, KEY_METRICS, metricsReport, NO_FUNCTION_METRICS, summarize,
    FUNCTION_METRICS, type FunctionMetricName,
} from '@codexr/core/agent-context/metricReports';
