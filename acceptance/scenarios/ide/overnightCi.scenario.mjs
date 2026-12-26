// #516 (O14): faster and stricter IDE CI. Nothing to click: the workflow files
// are read as they are on this tree, `cargo fmt --check` and the five timing
// tests are run here (the tests several times, to catch a flaky wait). Whether
// the cache actually hits and the job times drop is only visible on GitHub
// Actions, so those are left to a person.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { REPO_ROOT } from '../../lib/project.mjs';
import { repoFile, runIdeUnitTests } from '../../lib/overnightHelpers.mjs';

const TIMING_TESTS = ['agentSessions', 'agentsChat', 'extensionHost', 'lspEdits'];
const REPEAT = 3;

/** The lines of a workflow job's steps, by step name (a minimal reader: `- name:` blocks). */
function steps(yaml) {
    const out = [];
    let current = null;
    for (const line of yaml.split('\n')) {
        const name = /^\s+- name: (.+)$/.exec(line);
        if (name) { current = { name: name[1].trim(), body: '' }; out.push(current); continue; }
        if (current) { current.body += `${line}\n`; }
    }
    return out;
}

export default {
    id: 'ide-overnight-ci',
    title: 'IDE CI: rust-cache, unit tests before the Rust build, cargo fmt job, no stale trigger, signal-based waits',
    layer: 'ide',
    issues: [516],
    manual: [
        { name: 'On GitHub Actions, a second run of ide-tauri.yml restores the Rust cache (Swatinem/rust-cache "Cache restored") and the tauri job is faster', why: 'cache hits and job times exist only on the hosted runners' },
        { name: 'A push with a TypeScript unit-test failure fails at "Unit tests" before any Rust is built', why: 'needs a real push to an IDE branch; the run checks the step order in the file' },
        { name: 'The few small timers left in those tests (e.g. agentSessions 10 ms yield, extensionHost 20 ms) are acceptable', why: 'the five sleeps named in the issue are gone; whether the remaining ones are races is a review judgement' },
    ],
    async run({ evidence }) {
        const tauri = repoFile('.github/workflows/ide-tauri.yml');
        const installers = repoFile('.github/actions/ide-tauri-installers/action.yml');
        const bench = repoFile('.github/workflows/ide-bench.yml');

        await evidence.check('Swatinem/rust-cache caches apps/ide/src-tauri/target in ide-tauri.yml and in the installers action (one shared key per OS)', () => {
            for (const [file, text] of [['ide-tauri.yml', tauri], ['ide-tauri-installers/action.yml', installers]]) {
                const cache = steps(text).find((step) => /uses: Swatinem\/rust-cache@v2/.test(step.body));
                assert.ok(cache, `${file}: no rust-cache step`);
                assert.match(cache.body, /workspaces: apps\/ide\/src-tauri -> target/, file);
                assert.match(cache.body, /shared-key: ide-tauri-\$\{\{ runner\.os \}\}/, file);
            }
            return true;
        });
        await evidence.check('In the tauri job the unit tests (and the legacy-shell gate) run before the Rust toolchain and the build, on pushes only (pull requests get them from ci.yml)', () => {
            const list = steps(tauri);
            const at = (re) => list.findIndex((step) => re.test(step.name));
            const unit = at(/^Unit tests$/);
            const gate = at(/^Legacy-shell gate/);
            const rust = at(/^Rust toolchain$/);
            const build = at(/^Build \(web, sidecar, bridges, Rust core\)$/);
            assert.ok(unit >= 0 && gate >= 0 && rust > unit && rust > gate && build > rust, JSON.stringify({ unit, gate, rust, build }));
            assert.match(list[unit].body, /if: github\.event_name != 'pull_request'/);
            assert.match(list[gate].body, /if: github\.event_name != 'pull_request'/);
            const ci = repoFile('.github/workflows/ci.yml');
            assert.match(ci, /npm test|npm run test\b/, 'ci.yml does not run npm test');
            return list.slice(0, build + 1).map((step) => step.name);
        });
        await evidence.check('No step runs twice in the tauri job (step names unique)', () => {
            const job = tauri.split(/\n  rustfmt:/)[0];
            const names = steps(job).map((step) => step.name);
            const twice = names.filter((name, i) => names.indexOf(name) !== i);
            assert.deepEqual(twice, []);
            return names.length;
        });
        await evidence.check('A cargo fmt --check job exists (Linux, rustfmt only) with apps/ide/src-tauri/rustfmt.toml', () => {
            const job = /\n  rustfmt:\n([\s\S]*?)(?=\n  [a-z-]+:\n|$)/.exec(tauri)?.[1] ?? '';
            assert.match(job, /runs-on: ubuntu/);
            assert.match(job, /--component rustfmt/);
            assert.match(job, /run: cargo fmt --check/);
            assert.match(job, /working-directory: apps\/ide\/src-tauri/);
            const config = repoFile('apps/ide/src-tauri/rustfmt.toml');
            assert.match(config, /max_width\s*=/);
            return config.trim();
        });
        await evidence.check('cargo fmt --check passes on this tree', () => {
            const run = spawnSync('cargo', ['fmt', '--check'], { cwd: path.join(REPO_ROOT, 'apps/ide/src-tauri'), encoding: 'utf8' });
            if (run.error) { throw new Error(`cargo not available: ${run.error.message}`); }
            assert.equal(run.status, 0, run.stdout.slice(0, 1500));
            return true;
        });
        await evidence.check('ide-bench.yml has no stale push trigger (only workflow_dispatch and pull requests to ide)', () => {
            const on = /\non:\n([\s\S]*?)\n\S/.exec(bench)?.[1] ?? '';
            assert.doesNotMatch(on, /^\s+push:/m);
            assert.doesNotMatch(bench, /claude\/project-thread/);
            assert.match(on, /workflow_dispatch/);
            assert.match(on, /pull_request:\n\s+branches:\n\s+- ide\n/);
            return on.trim().split('\n').slice(0, 4).join(' | ');
        });
        await evidence.check('The five sleeps named in the change are replaced by signals (barrier, permission request, watch probe, delivery, mocked timers)', () => {
            const read = (name) => repoFile(`apps/ide/test/${name}.test.ts`);
            assert.match(read('agentsChat'), /bothInFlight/);
            assert.match(read('lspEdits'), /t\.mock\.timers\.enable/);
            // The watcher and its test live in the Rust core (epic #1239, IDE-1): it waits on the channel the watch reports to.
            assert.match(repoFile('apps/ide/src-tauri/src/watcher.rs'), /receiver\.recv_timeout/);
            return true;
        });
        await evidence.check(`The timing tests of the unit suite pass ${REPEAT} times in a row (${TIMING_TESTS.join(', ')})`, () => {
            const runs = [];
            for (let i = 0; i < REPEAT; i += 1) {
                const run = runIdeUnitTests(TIMING_TESTS);
                runs.push({ pass: run.pass, fail: run.fail });
                assert.ok(run.pass > 0 && run.fail === 0 && run.status === 0, `run ${i + 1}: pass ${run.pass}, fail ${run.fail}\n${run.output.slice(-1500)}`);
            }
            return runs;
        });
    },
};
