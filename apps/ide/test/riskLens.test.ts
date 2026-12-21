import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RiskLensService, riskLensInfo } from '../src/main/analysis/riskLensService.ts';
import { isRiskLensInfo, toRevealOptions, type RiskLensInfo } from '../src/shared/riskLens.ts';
import { ASK_AGENT_ID, riskPickItems, runRiskAction, SHOW_IN_XR_ID, withoutCodicons, type RiskPickDeps } from '../src/renderer/riskLensPick.ts';
import { AgentProfiles, READ_TOOLS, withNewAnalysisTools } from '../src/main/agents/agentProfiles.ts';
import { JsonKeyValueStore } from '../src/main/core/jsonStore.ts';
import { ANALYSIS_QUERIES } from '../src/main/agents/tools/analysisQueries.ts';
import type { AgentProfile } from '../src/shared/agents.ts';

/** #641: the risk lens (#637) in the IDE, and the shared agent context's tools reaching its agents. */

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-risk-lens-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const project = path.join(base, 'project');

/** An analysis folder as an XR analysis of `project` leaves it: data.json (absolute filePath) and a graph with a cycle. */
function analysisFolder(): string {
    const dir = fs.mkdtempSync(path.join(base, 'analysis-'));
    const record = (relativePath: string, maxComplexity: number, codeLines: number) => ({
        relativePath, filePath: path.join(project, relativePath), language: 'Python', codeLines, maxComplexity, functionCount: 4, cyclomaticComplexityNumber: maxComplexity,
    });
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify([record('pkg/billing.py', 31, 840), record('pkg/loans.py', 4, 120), record('pkg/util.py', 1, 10)]));
    fs.writeFileSync(path.join(dir, 'dependency-graph.json'), JSON.stringify({
        nodes: [
            { id: 'a', kind: 'file', label: 'billing.py', relativePath: 'pkg/billing.py', external: false, metrics: { fanIn: 1, fanOut: 1, cycleSize: 2 } },
            { id: 'b', kind: 'file', label: 'loans.py', relativePath: 'pkg/loans.py', external: false, metrics: { fanIn: 1, fanOut: 1, cycleSize: 2 } },
        ],
        edges: [{ source: 'a', target: 'b', kind: 'import' }, { source: 'b', target: 'a', kind: 'import' }],
        architectureSmells: {
            version: 1, relationKinds: ['import'], thresholds: { hubFanIn: 10, sdpMinimumGap: 0.2 },
            summary: { modules: 2, dependencies: 2, cycles: 1, modulesInCycles: 2, hubs: 0, sdpViolations: 0, totalSmells: 1 },
            smells: [{ id: 'cycle:1', kind: 'cycle', severity: 'high', score: 2, title: 'Cycle of 2 modules', explanation: 'They depend on each other.', nodeIds: ['a', 'b'], edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }], loop: ['a', 'b', 'a'], metrics: {} }],
            stability: { a: { ca: 1, ce: 1, instability: 0.5 }, b: { ca: 1, ce: 1, instability: 0.5 } },
        },
    }));
    return dir;
}

describe('the risk lens service (main)', () => {
    it('reads one file of the window\'s analysis as lens data, and null for a file the analysis does not know', async () => {
        const dir = analysisFolder();
        const service = new RiskLensService({ analysisDir: () => dir, workspaceRoot: () => project, notify: () => undefined });
        const risk = await service.riskOf(1, path.join(project, 'pkg', 'billing.py'));
        assert.ok(risk && isRiskLensInfo(risk));
        assert.equal(risk.path, 'pkg/billing.py');
        assert.match(risk.title, /risk · .*in a dependency cycle.* · why\?$/); // #1113: no "no forecast yet" while the forecast is paused
        assert.doesNotMatch(risk.title, /forecast/);
        assert.ok(risk.findings.some((finding) => /dependency cycle/i.test(finding.label)), JSON.stringify(risk.findings));
        assert.match(risk.prompt, /I am about to edit `pkg\/billing\.py`/);
        assert.match(risk.markdown, /## Be careful because/);
        assert.equal(await service.riskOf(1, path.join(project, 'pkg', 'missing.py')), null);
        assert.equal(await service.riskOf(1, path.join(base, 'elsewhere.py')), null, 'outside the analysed folder');
        service.dispose();
    });
    it('answers null without an analysis, and tells the window when the analysis files change', async () => {
        const dir = analysisFolder();
        let current: string | null = null;
        const notified: number[] = [];
        const service = new RiskLensService({ analysisDir: () => current, workspaceRoot: () => project, notify: (key) => notified.push(key), debounceMs: 20 });
        assert.equal(await service.riskOf(7, path.join(project, 'pkg', 'loans.py')), null);
        current = dir;
        assert.ok(await service.riskOf(7, path.join(project, 'pkg', 'loans.py')));
        fs.mkdirSync(path.join(dir, 'forecast'));
        fs.writeFileSync(path.join(dir, 'forecast', 'forecast.json'), '{}');
        const deadline = Date.now() + 3000;
        while (!notified.includes(7) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.ok(notified.includes(7), 'the forecast appearing refreshes the lens');
        service.dispose();
    });
    it('is the shared assessment, not a copy', () => {
        assert.equal(riskLensInfo({ records: [], forecast: null, graph: null, movie: null, functions: null }, 'nope.py'), null);
    });
});

const RISK: RiskLensInfo = {
    path: 'pkg/billing.py', level: 'HIGH', title: '$(zap) High risk · Storm: 41% bug-fix · why?', tooltip: 't',
    findings: [{ label: '$(sync) In a dependency cycle', why: 'it is in a cycle of 2 modules' }], advice: ['Run the tests before and after.'],
    missing: [], prompt: 'PROMPT', markdown: '# md',
};

describe('the risk lens quick pick (renderer)', () => {
    it('lists the reasons, the precautions, Show in XR and Ask agent, without codicon syntax', () => {
        const items = riskPickItems(RISK);
        assert.deepEqual(items.map((item) => item.id), ['finding:0', 'advice:0', SHOW_IN_XR_ID, ASK_AGENT_ID]);
        assert.match(items[0]!.label, /: In a dependency cycle$/);
        assert.equal(items[0]!.description, 'it is in a cycle of 2 modules');
        assert.equal(withoutCodicons(RISK.title), 'High risk · Storm: 41% bug-fix · why?');
    });
    it('Show in XR reveals the file in the forecast; Ask agent drafts the briefing, never sends it', async () => {
        const calls: string[] = [];
        const deps: RiskPickDeps = {
            openQuickInput: () => undefined,
            revealInForecast: async (file) => { calls.push(`reveal ${file}`); return true; },
            draft: async (text) => { calls.push(`draft ${text}`); return true; },
            onStatus: (message) => calls.push(`status ${message}`),
        };
        await runRiskAction(deps, SHOW_IN_XR_ID, 'project/pkg/billing.py', RISK);
        await runRiskAction(deps, ASK_AGENT_ID, 'project/pkg/billing.py', RISK);
        assert.deepEqual(calls.filter((call) => !call.startsWith('status')), ['reveal project/pkg/billing.py', 'draft PROMPT']);
        assert.equal(calls.filter((call) => call.startsWith('status')).length, 2);
    });
    it('accepts only the analysis modes a reveal may open (forecast, dependency graph, evolution) from the renderer', () => {
        // #1113: Code Forecast is paused: a forecast reveal (and its tour and team options) shows the file in the open analysis.
        assert.deepEqual(toRevealOptions({ mode: 'forecast' }), {});
        assert.deepEqual(toRevealOptions({ mode: 'agent-flow' }), {});
        // #646: the briefing's cycle items and history events open those analyses first.
        assert.deepEqual(toRevealOptions({ mode: 'dependency-graph' }), { mode: 'dependency-graph' });
        assert.deepEqual(toRevealOptions({ mode: 'evolution' }), { mode: 'evolution' });
        assert.deepEqual(toRevealOptions('forecast'), {});
        // #646: "Tour in XR" passes `tour` through, with the forecast only.
        assert.deepEqual(toRevealOptions({ mode: 'forecast', tour: true }), {});
        assert.deepEqual(toRevealOptions({ mode: 'forecast', tour: 'yes' }), {});
        assert.deepEqual(toRevealOptions({ mode: 'evolution', tour: true }), { mode: 'evolution' });
        assert.deepEqual(toRevealOptions({ tour: true }), {});
        // #1013: the team commands (Show the Team Ghosts, Replay the Team History, Newcomer Tour), forecast only.
        assert.deepEqual(toRevealOptions({ mode: 'forecast', team: 'replay' }), {});
        assert.deepEqual(toRevealOptions({ mode: 'forecast', team: 'tour', tour: true }), {});
        assert.deepEqual(toRevealOptions({ mode: 'forecast', team: 'dance' }), {});
        assert.deepEqual(toRevealOptions({ mode: 'evolution', team: 'show' }), { mode: 'evolution' });
    });
});

describe('the shared analysis tools reach the built-in agents (#641)', () => {
    it('the starters get every shared query, the four new ones included', () => {
        for (const query of ANALYSIS_QUERIES) {
            assert.ok(READ_TOOLS.includes(query.name), query.name);
        }
        for (const name of ['get_architecture_smells', 'get_evolution_anomalies']) {
            assert.ok(READ_TOOLS.includes(name), name);
        }
        for (const name of ['get_forecast', 'get_file_risk', 'get_project_briefing']) {
            assert.equal(READ_TOOLS.includes(name), false, `#1113/#1119: ${name} is paused`);
        }
    });
    it('a stored profile that uses the analysis tools gets the new ones once; one that does not is left alone', async () => {
        const old = ['list_directory', 'get_metrics', 'get_hotspots'];
        const profile = (name: string, tools: string[]): AgentProfile => ({ id: name, name, providerId: '', model: '', instructions: '', tools });
        const upgraded = withNewAnalysisTools([profile('a', old), profile('b', ['read_file'])], ['get_metrics', 'get_hotspots', 'get_dependencies', 'get_evolution', 'get_functions', 'get_analysis_status']);
        assert.ok(upgraded[0]!.tools.includes('get_architecture_smells'));
        assert.equal(upgraded[0]!.tools.includes('get_file_risk'), false, '#1119: paused, not given');
        assert.ok(!upgraded[0]!.tools.includes('get_dependencies'), 'a tool the person removed is not given back');
        assert.deepEqual(upgraded[1]!.tools, ['read_file']);

        const file = path.join(base, 'store', 'agents.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ 'agents.profiles': [profile('a', old)] }));
        const profiles = new AgentProfiles(new JsonKeyValueStore(file));
        const listed = await profiles.list();
        assert.ok(listed[0]!.tools.includes('get_evolution_anomalies'));
        // Removing a new tool afterwards sticks: it was already offered.
        await profiles.save({ ...listed[0]!, tools: listed[0]!.tools.filter((name) => name !== 'get_evolution_anomalies') }, 'a');
        assert.ok(!(await new AgentProfiles(new JsonKeyValueStore(file)).list())[0]!.tools.includes('get_evolution_anomalies'));
    });
});
