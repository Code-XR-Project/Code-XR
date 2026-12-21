// #499 (load less JavaScript at start-up) and #500 (macOS editor start-up). What the page
// and the sidecar load first, measured on the built bundles; the IDE's own benchmark run
// here (scripts/bench.mjs, the page's start-up timeline per run); and CI's interleaved
// compare against the Electron baseline (ide-bench.yml), which holds the per-OS verdicts:
// warm readyMs ("Spawn to usable") within +50 % on macOS, no regression on Windows/Linux.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ideLayerUnavailable } from './ideSession.mjs';
import { scratchDir } from '../../lib/project.mjs';
import {
    IDE_ROOT, RELEASE_DIR, checkPluginGate, ghAvailable, isAncestor, latestBenchCompare, latestWorkflowJobs, runCommand, runIdeUnitTests, tail,
} from '../../lib/tauriHelpers.mjs';

const REPO_ROOT = path.resolve(IDE_ROOT, '..', '..');
const KB = (bytes) => Math.round(bytes / 1024);
/** The Electron -> Tauri change of warm readyMs on each OS before #499 (b8cae77e, docs/ide/tauri-migration.md section 19). */
const BEFORE_499 = { Windows: 10, Linux: 43, macOS: 217 };

/** Marks of a bench run's page timeline ("name@ms ...") as {name: ms} (the first of each). */
function marks(startup) {
    const out = {};
    for (const token of String(startup).split(/\s+/)) {
        const m = /^(.+)@(\d+)$/.exec(token);
        if (m && !(m[1] in out)) { out[m[1]] = Number(m[2]); }
    }
    return out;
}

export default {
    id: 'ide-tauri-startup',
    title: 'IDE on Tauri: start-up loads less first; CI\'s per-OS compare against the Electron baseline',
    layer: 'ide',
    issues: [499, 500],
    manual: [
        { name: 'macOS on a real Mac: launch the Tauri build and the last Electron build (58adf3a0) a few times each; the editor of a restored file is usable about as fast', why: 'macOS only; CI\'s M1 runner is virtualised, and this container is Linux', issues: [500] },
        { name: 'Decision: JavaScriptCore bytecode caching for codexr:// responses (#499 asks to investigate it)', why: 'docs/ide/tauri-migration.md section 18 records it as "not available to the app (inferred, not measured)": confirm that is enough, or ask for a measurement', issues: [499] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const assets = path.join(IDE_ROOT, 'out', 'renderer', 'assets');
        const html = fs.readFileSync(path.join(IDE_ROOT, 'out', 'renderer', 'index.html'), 'utf8');
        const entryName = /src="\.\/assets\/(index-[^"]+\.js)"/.exec(html)[1];
        const entry = fs.readFileSync(path.join(assets, entryName), 'utf8');
        const size = (prefix) => { const f = fs.readdirSync(assets).find((n) => n.startsWith(prefix) && n.endsWith('.js')); return f ? KB(fs.statSync(path.join(assets, f)).size) : null; };
        await evidence.check('The page loads only its entry chunk and two small shared ones first; Monaco (editor.api, monaco), xterm.js and the viewers are dynamic imports', () => {
            const statics = [...entry.slice(0, 4000).matchAll(/from"\.\/([^"]+)"/g)].map((m) => m[1]);
            const dynamics = [...new Set([...entry.matchAll(/import\(`\.\/([^`]+)`\)/g)].map((m) => m[1].replace(/-[\w-]{8}\.js$/, '')))];
            assert.ok(statics.every((f) => /^(i18n|settings)-/.test(f)), JSON.stringify(statics));
            for (const lazy of ['monaco', 'xtermView', 'editorGroup', 'fileViewers']) { assert.ok(dynamics.includes(lazy), `${lazy} is a dynamic import: ${dynamics.join(', ')}`); }
            assert.ok(!statics.some((f) => /monaco|editor\.api|xterm/.test(f)));
            return {
                entryKB: KB(entry.length), staticImports: statics, lazyChunks: dynamics.length,
                sizesKB: { 'editor.api': size('editor.api-'), monaco: size('monaco-'), xtermView: size('xtermView-'), i18n: size('i18n-'), settings: size('settings-') },
            };
        }, { issues: [499] });
        await evidence.check('The sidecar\'s entry is small and loads its services (session chunk) after the window\'s policy is sent', () => {
            const sidecar = fs.readFileSync(path.join(IDE_ROOT, 'out', 'sidecar', 'index.cjs'), 'utf8');
            const lazySession = /await Promise\.resolve\(\)\.then\(\(\) => require\("\.\/assets\/session-[^"]+\.cjs"\)\)/.test(sidecar);
            assert.ok(lazySession, 'session chunk required lazily');
            assert.ok(sidecar.length < 300 * 1024, `${KB(sidecar.length)} KB`);
            const chunks = path.join(IDE_ROOT, 'out', 'sidecar', 'assets');
            const later = fs.readdirSync(chunks).reduce((sum, f) => sum + fs.statSync(path.join(chunks, f)).size, 0);
            return { entryKB: KB(sidecar.length), loadedAfterKB: KB(later), docsSaid: '173 KB entry (+ 2,992 KB after the policy) at the #499 round' };
        }, { issues: [499] });
        const binary = path.join(RELEASE_DIR, 'codexr-ide');
        evidence.note(`Release binary apps/ide/src-tauri/target/release/codexr-ide: ${(fs.statSync(binary).size / 1048576).toFixed(1)} MB. Renderer entry ${KB(entry.length)} KB (${entryName}).`);

        // The IDE's own benchmark, here: three launches, the page's timeline per run.
        const scratch = scratchDir('tauri-startup-bench');
        const out = path.join(scratch, 'bench.json');
        const env = { HOME: path.join(scratch, 'home'), XDG_DATA_HOME: path.join(scratch, 'data'), XDG_CONFIG_HOME: path.join(scratch, 'config'), XDG_CACHE_HOME: path.join(scratch, 'cache'), CODEXR_USER_DATA: path.join(scratch, 'profile'), WEBKIT_DISABLE_DMABUF_RENDERER: '1', CODEXR_NODE: process.execPath };
        fs.mkdirSync(env.HOME, { recursive: true });
        const bench = await runCommand('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', 'dbus-run-session', '--', process.execPath, path.join(IDE_ROOT, 'scripts', 'bench.mjs'), '--runs=3', '--idle-seconds=1', `--out=${out}`], { env, timeout: 200000 });
        await evidence.check('Linux here (Xvfb, software GL): three launches of the release build reach explorer, editor and terminal; in every run the explorer is drawn before Monaco\'s chunks are even asked for', () => {
            assert.equal(bench.code, 0, tail(bench.stdout + bench.stderr));
            const report = JSON.parse(fs.readFileSync(out, 'utf8'));
            const timelines = report.results.map((r) => marks(r.renderer.startup));
            for (const [i, t] of timelines.entries()) {
                assert.ok(t['explorer-shown'] < t['editor-requested'], `run ${i}: ${JSON.stringify(t)}`);
                assert.ok(t['editor-modules-loaded'] > t['explorer-shown'], `run ${i}`);
                assert.deepEqual(report.results[i].renderer.failures, []);
            }
            const pick = (t) => Object.fromEntries(['html-received', 'entry-start', 'main-done', 'explorer-shown', 'editor-requested', 'editor-modules-loaded', 'worker-created:editor', 'editor-first-view-line', 'terminal-requested'].map((k) => [k, t[k]]));
            return { median: report.median, first: report.first, warmTimeline: pick(timelines.at(-1)) };
        }, { issues: [499] });

        if (!ghAvailable()) {
            evidence.needsHuman('CI\'s interleaved compare (ide-bench.yml)', 'no GitHub access here: open the last ide-bench.yml run and read the compare tables per OS');
        } else {
            const ci = latestBenchCompare();
            const row = (os) => ci.tables[os]?.['Spawn to usable (ms)'];
            const pct = (os) => (row(os).tauri / row(os).electron - 1) * 100;
            evidence.note(`ide-bench.yml run ${ci.run.url} (${ci.run.sha.slice(0, 8)}, ${ci.run.createdAt}, ancestor of HEAD: ${isAncestor(ci.run.sha)}). Warm Spawn to usable (readyMs), Electron 58adf3a0 -> Tauri: ${['Windows', 'Linux', 'macOS'].map((os) => `${os} ${row(os).electron} -> ${row(os).tauri} ms (${row(os).change})`).join('; ')}.`);
            await evidence.check('CI compare (ide-bench.yml, interleaved on each runner) has the start-up table on Windows, Linux and macOS for a commit in this history', () => {
                assert.ok(isAncestor(ci.run.sha), `${ci.run.sha} is in HEAD's history`);
                for (const os of ['Windows', 'Linux', 'macOS']) { assert.ok(row(os)?.electron > 0 && row(os)?.tauri > 0, os); }
                return { run: ci.run.url, sha: ci.run.sha };
            }, { issues: [499, 500] });
            await evidence.check('No regression on Windows and Linux: warm readyMs is no further from Electron than before #499 (Windows +10 %, Linux +43 %)', () => {
                const now = { Windows: pct('Windows'), Linux: pct('Linux') };
                assert.ok(now.Windows <= BEFORE_499.Windows, `Windows ${now.Windows.toFixed(1)} %`);
                assert.ok(now.Linux <= BEFORE_499.Linux, `Linux ${now.Linux.toFixed(1)} %`);
                return Object.fromEntries(Object.entries(now).map(([os, v]) => [os, `${v >= 0 ? '+' : ''}${v.toFixed(1)} % (before #499: +${BEFORE_499[os]} %)`]));
            }, { issues: [499, 500] });
            await evidence.check('#500: on macOS, warm readyMs within +50 % of the Electron baseline', () => {
                const mac = row('macOS');
                const editor = ci.tables.macOS['Page: editor ready (ms)'];
                assert.ok(pct('macOS') <= 50, `macOS ${mac.electron} -> ${mac.tauri} ms (${mac.change}); the editor alone ${editor?.electron} -> ${editor?.tauri} ms (${editor?.change})`);
                return mac;
            }, { issues: [500] });
            await evidence.check('Smoke (ide-tauri.yml) green on the three OS', () => {
                const { jobs } = latestWorkflowJobs('ide-tauri.yml');
                for (const os of ['windows-latest', 'ubuntu-latest', 'macos-latest']) {
                    const job = jobs.find((j) => j.name === `tauri (${os})`);
                    assert.equal(job?.conclusion, 'success', os);
                    assert.ok(job.steps.some((s) => /^Smoke/.test(s.name) && s.conclusion === 'success'), `${os}: smoke step`);
                }
                return jobs.filter((j) => /^tauri \(/.test(j.name)).map((j) => `${j.name}: ${j.conclusion}`);
            }, { issues: [499, 500] });
        }
        await evidence.check('Findings and numbers are recorded in docs/ide/tauri-migration.md (section 18 for #499, section 20 for the editor worker of #500)', () => {
            const docs = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ide', 'tauri-migration.md'), 'utf8');
            assert.match(docs, /^## 18\. Start-up optimisation \(#499\)/m);
            assert.match(docs, /^## 20\. Monaco's editor worker early/m);
            assert.match(docs, /JavaScriptCore bytecode caching/);
            assert.match(docs, /#500/);
            return ['## 18. Start-up optimisation (#499)', '## 20. Monaco\'s editor worker early, and `editor.api` (O36 #539)'];
        }, { issues: [499, 500] });
        await evidence.check('Unit tests of the start-up work pass (lazy chunks, loading order, idle work, early editor worker, editor warm-up)', async () => {
            const tests = await runIdeUnitTests(['startupLazyChunks', 'startupLoading', 'startupWork', 'earlyWorker', 'editorWarmUp']);
            assert.equal(tests.code, 0, tests.out);
            return `${tests.pass}/${tests.tests}`;
        }, { issues: [499, 500] });
        await checkPluginGate(evidence, [499, 500]);
    },
};
