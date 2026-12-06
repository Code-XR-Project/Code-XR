#!/usr/bin/env node
// Publishes an acceptance run on GitHub, following the closing protocol of
// docs/testing/acceptance-environment.md:
//
//   node acceptance/publish.mjs <run folder> [--issue N ...] [--apply] [--dry-run]
//
// 1. Copies the run's screenshots and reports to the orphan branch
//    `acceptance-evidence` (runs/<run>/...), so issue comments can show them.
// 2. Posts issues/<n>.md as a comment on each issue, images pointing there.
// 3. With --apply, acts on the verdict:
//      pass        -> label `verified: automated`, close the issue
//      needs-human -> label `needs: human review` (the comment lists what to check)
//      fail        -> label `needs: human review`, issue left open (the comment shows the failure)
//
// Uses `gh api` (GitHub CLI) and git; needs push rights on the repository.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GH_REPO = process.env.CODEXR_ACCEPTANCE_REPO || 'Code-XR-Project/Code-XR';
const BRANCH = 'acceptance-evidence';
const LABEL_PASS = 'verified: automated';
const LABEL_HUMAN = 'needs: human review';

const argv = process.argv.slice(2);
const runDir = path.resolve(argv.find((arg) => !arg.startsWith('--') && !/^\d+$/.test(arg)) || '');
const only = argv.flatMap((arg, i) => (arg === '--issue' ? [Number(argv[i + 1])] : []));
const apply = argv.includes('--apply');
const dryRun = argv.includes('--dry-run');
if (!fs.existsSync(path.join(runDir, 'summary.json'))) {
    console.error('usage: node acceptance/publish.mjs <run folder> [--issue N ...] [--apply] [--dry-run]');
    process.exit(2);
}
const summary = JSON.parse(fs.readFileSync(path.join(runDir, 'summary.json'), 'utf8'));
const issues = Object.entries(summary.issues).map(([n, value]) => ({ number: Number(n), ...value }))
    .filter((issue) => only.length === 0 || only.includes(issue.number));
const runName = path.basename(runDir);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gh = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });

function issueState(number) {
    return JSON.parse(gh(`repos/${GH_REPO}/issues/${number}`)).state;
}

/** Pushes the evidence of `scenarioIds` to the evidence branch; returns the raw URL prefix of the run. */
function pushEvidence(scenarioIds) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-evidence-'));
    const remote = git(REPO_ROOT, 'remote', 'get-url', 'origin');
    let exists = true;
    try { git(REPO_ROOT, 'ls-remote', '--exit-code', '--heads', 'origin', BRANCH); } catch { exists = false; }
    if (exists) {
        git(work, 'clone', '--quiet', '--depth', '1', '--branch', BRANCH, remote, '.');
    } else {
        git(work, 'init', '--quiet', '-b', BRANCH);
        git(work, 'remote', 'add', 'origin', remote);
        fs.writeFileSync(path.join(work, 'README.md'), '# Acceptance evidence\n\nScreenshots and reports of the automated acceptance runs (`acceptance/` on the working branches), linked from issue comments. Orphan branch: never merged.\n');
    }
    const target = path.join(work, 'runs', runName);
    for (const id of scenarioIds) {
        fs.cpSync(path.join(runDir, id), path.join(target, id), { recursive: true });
    }
    fs.cpSync(path.join(runDir, 'issues'), path.join(target, 'issues'), { recursive: true });
    fs.copyFileSync(path.join(runDir, 'summary.md'), path.join(target, 'summary.md'));
    git(work, 'add', '-A');
    if (git(work, 'status', '--porcelain')) {
        git(work, '-c', 'user.name=Code-XR acceptance', '-c', 'user.email=acceptance@code-xr.invalid', 'commit', '--quiet', '-m', `Evidence of acceptance run ${runName}`);
        if (!dryRun) {
            for (let attempt = 1; attempt <= 4; attempt += 1) {
                try { git(work, 'push', '--quiet', 'origin', `HEAD:${BRANCH}`); break; } catch (error) {
                    if (attempt === 4) { throw error; }
                    git(work, 'pull', '--quiet', '--rebase', 'origin', BRANCH);
                }
            }
        }
    }
    return `https://raw.githubusercontent.com/${GH_REPO}/${BRANCH}/runs/${encodeURIComponent(runName)}`;
}

const scenarioIds = [...new Set(issues.flatMap((issue) => issue.scenarios))];
const base = pushEvidence(scenarioIds);
for (const issue of issues) {
    const state = issueState(issue.number);
    let body = fs.readFileSync(path.join(runDir, 'issues', `${issue.number}.md`), 'utf8');
    body = body.replace(/\]\(([^)\s]+\.png)\)/g, (_, rel) => `](${base}/${rel})`);
    body += `\n\n<sub>Evidence: [runs/${runName}](https://github.com/${GH_REPO}/tree/${BRANCH}/runs/${encodeURIComponent(runName)})</sub>\n`;
    const action = !apply ? 'comment' : issue.verdict === 'pass' ? 'close' : 'label for human review';
    console.log(`#${issue.number} (${state}): ${issue.verdict} -> ${action}`);
    if (dryRun) { continue; }
    gh('-X', 'POST', `repos/${GH_REPO}/issues/${issue.number}/comments`, '-f', `body=${body}`);
    if (!apply) { continue; }
    if (issue.verdict === 'pass') {
        gh('-X', 'POST', `repos/${GH_REPO}/issues/${issue.number}/labels`, '-f', `labels[]=${LABEL_PASS}`);
        try { gh('-X', 'DELETE', `repos/${GH_REPO}/issues/${issue.number}/labels/${encodeURIComponent(LABEL_HUMAN)}`); } catch { /* not labelled */ }
        if (state === 'open') { gh('-X', 'PATCH', `repos/${GH_REPO}/issues/${issue.number}`, '-f', 'state=closed', '-f', 'state_reason=completed'); }
    } else {
        gh('-X', 'POST', `repos/${GH_REPO}/issues/${issue.number}/labels`, '-f', `labels[]=${LABEL_HUMAN}`);
    }
}
