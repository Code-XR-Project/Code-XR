// #606 and #610: what an agent learns about the open analysis through the
// Code-XR MCP server the IDE gives every chat, and whether the dependency
// graph and the project-evolution movie are ready without the person ever
// opening those XR modes. The MCP server is started with the exact command
// the IDE hands Claude Code (codexrMcpSpec.ts), on the IDE's own analysis
// folder and live state file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable, ideOnDemoLab } from './ideSession.mjs';
import { McpStdioClient } from '../../lib/mcpClient.mjs';
import { REPO_ROOT } from '../../lib/project.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MCP_ENTRY = path.join(REPO_ROOT, 'apps', 'ide', 'out', 'codexrMcp', 'index.cjs');

function findFile(dir, name) {
    if (!fs.existsSync(dir)) { return null; }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name === name) { return full; }
        if (entry.isDirectory() && entry.name !== 'python-env') {
            const found = findFile(full, name);
            if (found) { return found; }
        }
    }
    return null;
}

async function waitUntil(fn, timeoutMs, intervalMs = 2000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
        const value = await fn();
        if (value || Date.now() > end) { return value; }
        await sleep(intervalMs);
    }
}

export default {
    id: 'ide-analysis-ready-for-agents',
    title: 'IDE: agents learn what the open analysis can answer (get_analysis_status); dependency graph and evolution are ready without opening their modes',
    layer: 'ide',
    issues: [606, 610],
    manual: [
        { name: 'The same background dependency graph and evolution movie in the VS Code extension', why: 'this run drives the IDE; the extension shares the core (analysisFeatureHost) but is not launched here', issues: [610] },
    ],
    async run({ evidence, ...context }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide, project } = await ideOnDemoLab(context, { key: 'ide:analysis-ready' });
        const opened = Date.now();
        await ide.waitFor(() => /Analysis ready/.test(document.body.innerText), { timeout: 180000, what: '"Analysis ready"' });
        const stateDir = path.join(ide.userData, 'agent-sessions', 'mcp-state');
        const stateFile = await waitUntil(() => fs.existsSync(stateDir) && fs.readdirSync(stateDir).filter((name) => /^[0-9a-f]+\.json$/.test(name)).map((name) => path.join(stateDir, name))[0], 30000);
        const analysisDir = stateFile ? JSON.parse(fs.readFileSync(stateFile, 'utf8')).analysisDir : null;
        await evidence.check('The IDE writes the live state file the MCP server reads, pointing at the scene\'s analysis folder', () => {
            assert.ok(stateFile, 'no state file under agent-sessions/mcp-state');
            assert.ok(analysisDir && fs.existsSync(path.join(analysisDir, 'data.json')), `analysisDir ${analysisDir}`);
            return { stateFile: path.relative(ide.userData, stateFile), analysisDir: path.relative(ide.userData, analysisDir) };
        }, { issues: [606] });
        if (!analysisDir) { return; }
        // The command the IDE hands every chat: node out/codexrMcp/index.cjs --root --analysis --state.
        const mcp = await McpStdioClient.start(process.execPath, [MCP_ENTRY, '--root', project.root, '--analysis', analysisDir, '--state', stateFile]);
        try {
            const tools = await mcp.tools();
            await evidence.check('get_analysis_status is listed with the other analysis tools', () => {
                assert.ok(tools.includes('get_analysis_status'), tools.join(', '));
                for (const tool of ['get_metrics', 'get_hotspots', 'get_dependencies', 'get_evolution', 'get_functions']) { assert.ok(tools.includes(tool), tool); }
                return tools;
            }, { issues: [606] });
            const early = await mcp.call('get_analysis_status');
            const files = project.analyse().length;
            await evidence.check('Right after opening, get_analysis_status names the files measured and their languages, and says what is still being prepared in the background instead of asking the person to open a mode', () => {
                assert.match(early, new RegExp(`${files} files in `));
                assert.match(early, /Dependency graph \(get_dependencies\): /);
                assert.match(early, /Project evolution \(get_evolution\): /);
                assert.match(early, /Per-function metrics \(get_functions\): /);
                assert.doesNotMatch(early, /open (the )?(Dependency graph|Project evolution) mode/i);
                return early;
            }, { issues: [606, 610] });

            // Evolution: one movie in the background, about 30 s after the analysis opens.
            const manifest = await waitUntil(() => findFile(analysisDir, 'manifest.json'), 150000, 3000);
            await evidence.check('A project-evolution movie appears in the analysis folder in the background, without opening Project evolution', () => {
                assert.ok(manifest, 'no evolution/revision-N/manifest.json after 150 s');
                return { file: path.relative(analysisDir, manifest), afterSeconds: Math.round((Date.now() - opened) / 1000) };
            }, { issues: [610] });
            const evolution = await mcp.call('get_evolution');
            await evidence.check('get_evolution then answers with the snapshots of the demo lab\'s history', () => {
                assert.match(evolution, /Project evolution, \d+ snapshots/);
                return evolution.split('\n').slice(0, 4).join('\n');
            }, { issues: [610] });

            // Dependency graph: seeded when the analysis opens.
            const seeded = await waitUntil(() => fs.existsSync(path.join(analysisDir, 'dependency-graph.json')), 30000);
            await evidence.check('The dependency graph is seeded when the analysis opens (dependency-graph.json in the analysis folder) without opening the Dependency graph mode', () => {
                assert.ok(seeded, `no dependency-graph.json ${Math.round((Date.now() - opened) / 1000)} s after the analysis opened (the evolution movie was already there)`);
                return true;
            }, { issues: [610] });
            if (!seeded) {
                const waiting = await mcp.call('get_dependencies');
                evidence.note(`Seed missing: ${Math.round((Date.now() - opened) / 1000)} s after opening, get_dependencies answered: "${waiting.trim()}"`);
            }
            // A source change: the background refresh keeps the graph up to date.
            fs.appendFileSync(project.abs('backend/services/reports.py'), '\n# touched by the acceptance run\n');
            const refreshed = await waitUntil(() => fs.existsSync(path.join(analysisDir, 'dependency-graph.json')), 90000);
            const deps = await mcp.call('get_dependencies');
            await evidence.check('After a source change the background refresh writes the graph and get_dependencies answers with it', () => {
                assert.ok(refreshed, 'no dependency-graph.json 90 s after a source change');
                assert.doesNotMatch(deps, /not ready yet/);
                return deps.split('\n').slice(0, 4).join('\n');
            }, { issues: [610] });
            const late = await mcp.call('get_analysis_status');
            await evidence.check('get_analysis_status then reports both as available', () => {
                assert.doesNotMatch(late, /not ready yet/);
                return late;
            }, { issues: [606, 610] });
        } finally {
            mcp.close();
        }
    },
};
