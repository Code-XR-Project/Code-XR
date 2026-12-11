'use strict';

/**
 * Builds a REAL project-evolution movie, with its anomalies, from a Git
 * repository's history (#622) — without VS Code.
 *
 * For each sampled first-parent commit it extracts the target folder with
 * `git archive`, analyzes it with the real Python backend (`backend/src/main.py
 * --mode xr --type directory --deep`, the analyzer the extension runs), anchors
 * every filePath to one prefix (what buildBabiaStyleFilePath does for the real
 * movie) and hands the frames to the real `writeEvolutionRevision`, which runs
 * the anomaly detector and writes `dataN.json` + `manifest.json`.
 *
 *   node test/manual/buildEvolutionAnomalyShowcase.cjs --repo <git dir> --out <dir>
 *        [--target apps/vscode-extension/src] [--fallback-target src] [--frames 30]
 *
 * `--fallback-target` is used for commits where `--target` does not exist yet
 * (the extension lived in `src/` before the monorepo move), so one movie can
 * follow the same code across a relocation. Needs python3 on PATH; the XR
 * directory analysis has no third-party dependency.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');

const projectRoot = path.resolve(__dirname, '..', '..');
const repoRoot = path.resolve(projectRoot, '..', '..');
const analyzer = path.join(repoRoot, 'backend', 'src', 'main.py');

function argument(name, fallback) {
    const index = process.argv.indexOf(`--${name}`);
    return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function loadTs(file) {
    const previous = require.extensions['.ts'];
    require.extensions['.ts'] = function compile(module, filename) {
        module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
            fileName: filename,
        }).outputText, filename);
    };
    try {
        return require(file);
    } finally {
        if (previous) { require.extensions['.ts'] = previous; } else { delete require.extensions['.ts']; }
    }
}

function git(repo, args, options = {}) {
    return execFileSync('git', ['-C', repo, ...args], { maxBuffer: 1 << 28, ...options });
}

function pathExists(repo, sha, target) {
    try {
        return git(repo, ['ls-tree', '-d', '--name-only', sha, target]).toString().trim() === target;
    } catch {
        return false;
    }
}

function analyze(directory) {
    const output = execFileSync('python3', [analyzer, '--mode', 'xr', '--type', 'directory', '--target', directory, '--deep'], {
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    const start = output.indexOf('=== JSON_START ===');
    const end = output.indexOf('=== JSON_END ===');
    const rows = JSON.parse(output.slice(start + '=== JSON_START ==='.length, end));
    return Array.isArray(rows) ? rows : [];
}

async function main() {
    const repo = path.resolve(argument('repo', repoRoot));
    const out = path.resolve(argument('out', path.join(projectRoot, 'output', 'evolution-anomaly-showcase')));
    const target = argument('target', 'apps/vscode-extension/src');
    const fallbackTarget = argument('fallback-target', 'src');
    const frameCount = Math.max(5, Number(argument('frames', 30)) || 30);
    const anchor = `/Code-XR/${target}`;

    const commits = git(repo, ['rev-list', '--first-parent', '--reverse', 'HEAD']).toString().trim().split('\n');
    const picked = [];
    for (let index = 0; index < frameCount; index += 1) {
        const sha = commits[Math.round((index * (commits.length - 1)) / (frameCount - 1))];
        if (!picked.includes(sha)) { picked.push(sha); }
    }

    const { writeEvolutionRevision } = loadTs(path.join(projectRoot, 'src', 'core', 'history', 'projectEvolutionArtifacts.ts'));
    const valid = [];
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-evolution-showcase-'));
    try {
        for (const sha of picked) {
            const folder = pathExists(repo, sha, target) ? target : (pathExists(repo, sha, fallbackTarget) ? fallbackTarget : null);
            if (!folder) { continue; }
            const checkout = path.join(scratch, sha.slice(0, 12));
            fs.mkdirSync(checkout, { recursive: true });
            const archive = git(repo, ['archive', '--format=tar', sha, folder]);
            execFileSync('tar', ['-x', '-C', checkout], { input: archive, maxBuffer: 1 << 28 });
            const rows = analyze(path.join(checkout, folder)).map((row) => ({
                ...row,
                filePath: `${anchor}/${String(row.relativePath || row.fileName).replace(/^\/+/, '')}`,
            }));
            fs.rmSync(checkout, { recursive: true, force: true });
            const [date, subject] = git(repo, ['log', '-1', '--format=%cs%x00%s', sha]).toString().trim().split('\0');
            const timestamp = Number(git(repo, ['log', '-1', '--format=%ct', sha]).toString().trim());
            valid.push({
                payload: { payload: rows, missingTarget: false, warnings: [] },
                source: {
                    id: `commit:${sha}`, kind: 'gitRef', refType: 'commit', refName: sha, commitSha: sha,
                    label: sha.slice(0, 7), description: `${date} ${subject}`, date, timestamp,
                    live: false, revisionType: 'commit', parentCount: 1,
                },
            });
            console.log(`[showcase] ${sha.slice(0, 7)} ${date} ${folder}: ${rows.length} files`);
        }
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
    }

    const revisionDirectory = path.join(out, 'evolution', 'revision-1');
    const result = await writeEvolutionRevision(1, revisionDirectory, valid, []);
    console.log(`[showcase] ${result.frames.length} frames, ${result.anomalies.length} anomalies -> ${revisionDirectory}`);
    for (const anomaly of result.anomalies) {
        console.log(`  F${anomaly.frameIndex + 1} ${anomaly.kind} z=${anomaly.severity} ${anomaly.explanation}`);
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
