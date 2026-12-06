#!/usr/bin/env node
// The acceptance runner: finds the scenarios under acceptance/scenarios/,
// runs the ones asked for, and writes the evidence (screenshots, checks, a
// report per issue) under output/acceptance/<run>/.
//
//   node acceptance/run.mjs                       every scenario
//   node acceptance/run.mjs --issue 457 --issue 412   the scenarios that cover these issues
//   node acceptance/run.mjs --scenario agent-flow-search-beacons
//   node acceptance/run.mjs --layer agent-flow    one layer (agent-flow, ide, backend)
//   node acceptance/run.mjs --list                list scenarios and the issues they cover
//   node acceptance/run.mjs --out <dir>           where the run goes
//
// Exit code 1 when a check failed; a "needs-human" verdict does not fail the run.
// See docs/testing/acceptance-environment.md.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

// The IDE and core modules load from their TypeScript sources: restart under the loader the IDE's tests use.
if (!process.execArgv.includes('--experimental-strip-types')) {
    const result = spawnSync(process.execPath, [
        '--import', pathToFileURL(path.join(REPO, 'apps', 'ide', 'scripts', 'testCoreAlias.mjs')).href,
        '--experimental-strip-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2),
    ], { stdio: 'inherit' });
    process.exit(result.status ?? 1);
}

const { Evidence, VERDICT } = await import('./lib/evidence.mjs');
const { writeReports } = await import('./lib/report.mjs');

function parseArgs(argv) {
    const args = { issues: [], scenarios: [], layers: [], list: false, out: null };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const next = () => argv[++i];
        if (arg === '--issue') { args.issues.push(Number(next())); } else if (arg === '--scenario') { args.scenarios.push(next()); } else if (arg === '--layer') { args.layers.push(next()); } else if (arg === '--list') { args.list = true; } else if (arg === '--out') { args.out = path.resolve(next()); } else { throw new Error(`unknown argument ${arg}`); }
    }
    return args;
}

function findScenarioFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { out.push(...findScenarioFiles(full)); } else if (entry.name.endsWith('.scenario.mjs')) { out.push(full); }
    }
    return out.sort();
}

async function loadScenarios() {
    const scenarios = [];
    for (const file of findScenarioFiles(path.join(HERE, 'scenarios'))) {
        const scenario = (await import(pathToFileURL(file).href)).default;
        for (const field of ['id', 'title', 'layer', 'issues', 'run']) {
            if (!scenario?.[field]) { throw new Error(`${path.relative(REPO, file)}: missing \`${field}\``); }
        }
        scenarios.push({ ...scenario, file: path.relative(REPO, file).replace(/\\/g, '/') });
    }
    const ids = new Set();
    for (const scenario of scenarios) {
        if (ids.has(scenario.id)) { throw new Error(`duplicate scenario id ${scenario.id}`); }
        ids.add(scenario.id);
    }
    return scenarios;
}

const args = parseArgs(process.argv.slice(2));
const all = await loadScenarios();
const selected = all.filter((scenario) => (args.issues.length === 0 || scenario.issues.some((issue) => args.issues.includes(issue)))
    && (args.scenarios.length === 0 || args.scenarios.includes(scenario.id))
    && (args.layers.length === 0 || args.layers.includes(scenario.layer)));

if (args.list) {
    for (const scenario of all) {
        console.log(`${scenario.id.padEnd(40)} ${scenario.layer.padEnd(11)} #${scenario.issues.join(' #')}  ${scenario.title}`);
    }
    process.exit(0);
}
if (selected.length === 0) {
    console.error('No scenario matches. Use --list.');
    process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = args.out ?? path.join(REPO, 'output', 'acceptance', stamp);
fs.mkdirSync(out, { recursive: true });

// Expensive set-ups (a replayed session, an open scene, the IDE window) are shared by the scenarios of one run.
const shared = new Map();
const closers = [];
const context = {
    repo: REPO,
    out,
    async shared(key, create) {
        if (!shared.has(key)) {
            shared.set(key, (async () => {
                const value = await create();
                if (value && typeof value.close === 'function') { closers.push(() => value.close()); }
                return value;
            })());
        }
        return shared.get(key);
    },
};

const results = [];
for (const scenario of selected) {
    console.log(`\n▶ ${scenario.id}: ${scenario.title} (#${scenario.issues.join(' #')})`);
    const evidence = new Evidence({ scenario: { id: scenario.id, title: scenario.title, issues: scenario.issues, layer: scenario.layer, file: scenario.file }, dir: path.join(out, scenario.id) });
    for (const item of scenario.manual ?? []) {
        evidence.needsHuman(item.name, item.why, item.issues ? { issues: item.issues } : {});
    }
    try {
        await scenario.run({ ...context, evidence, dir: evidence.dir });
    } catch (error) {
        evidence.fail(error);
        console.log(`  ✗ aborted: ${error?.message ?? error}`);
    }
    results.push(evidence.write());
}
for (const close of closers.reverse()) { await close().catch(() => {}); }

const summary = writeReports(out, results);
console.log(`\nEvidence in ${out}`);
for (const [issue, verdict] of Object.entries(summary.issues)) {
    console.log(`  #${issue}: ${verdict.verdict}`);
}
process.exitCode = results.some((result) => Object.values(result.verdicts).includes(VERDICT.FAIL)) ? 1 : 0;
