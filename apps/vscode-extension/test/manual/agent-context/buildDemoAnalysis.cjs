'use strict';

/**
 * Builds a REAL Code-XR analysis folder without VS Code (#632), for trying
 * the Code-XR MCP server against a real project: data.json from the Python
 * backend's XR directory analysis, dependency-graph.json from its
 * dependencies mode with the architecture smells attached (as the extension
 * does), and forecast/forecast.json from the real ForecastService over the
 * Git history.
 *
 *   npm run compile-tests
 *   node test/manual/agent-context/buildDemoAnalysis.cjs --target <folder> --out <dir>
 *   # optional, the evolution movie with its anomalies, into the same folder:
 *   node test/manual/buildEvolutionAnomalyShowcase.cjs --repo <git dir> --out <dir>
 *
 * Then: node dist/codexr-mcp.js --root <project> --analysis <dir>
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const repoRoot = path.resolve(projectRoot, '..', '..');
const analyzer = path.join(repoRoot, 'backend', 'src', 'main.py');
const { computeArchitectureSmells } = require(path.join(projectRoot, 'out', 'core', 'dependencies', 'architectureSmells.js'));
const { ForecastService } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'forecastService.js'));

function argument(name, fallback) {
    const index = process.argv.indexOf(`--${name}`);
    return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function backend(mode, target) {
    const output = execFileSync('python3', [analyzer, '--mode', mode, '--type', 'directory', '--target', target, '--deep'], {
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    const start = output.indexOf('=== JSON_START ===');
    const end = output.indexOf('=== JSON_END ===');
    return JSON.parse(output.slice(start + '=== JSON_START ==='.length, end));
}

async function main() {
    const target = path.resolve(argument('target', path.join(projectRoot, 'src')));
    const out = path.resolve(argument('out', path.join(projectRoot, 'output', 'agent-context-demo')));
    fs.mkdirSync(out, { recursive: true });

    const rows = backend('xr', target);
    fs.writeFileSync(path.join(out, 'data.json'), JSON.stringify(rows));
    console.log(`[demo] data.json: ${rows.length} files`);

    const graph = backend('dependencies', target);
    graph.architectureSmells = computeArchitectureSmells(graph);
    fs.writeFileSync(path.join(out, 'dependency-graph.json'), JSON.stringify(graph));
    console.log(`[demo] dependency-graph.json: ${graph.nodes.length} nodes, ${graph.architectureSmells.summary.totalSmells} smells`);

    const service = new ForecastService({ root: target, staticRoot: out });
    const entity = await service.run();
    console.log(`[demo] forecast: ${entity.status}${entity.message ? ` (${entity.message})` : ''} -> ${path.join(out, 'forecast', 'forecast.json')}`);
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
