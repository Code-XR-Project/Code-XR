// Rolls scenario results up per issue and writes the reports:
//   <run>/summary.json, <run>/summary.md, <run>/issues/<n>.md (the body of the
//   issue comment, images linked relative to the run folder; publish.mjs
//   rewrites them to the evidence branch).
import fs from 'node:fs';
import path from 'node:path';
import { VERDICT } from './evidence.mjs';

const ICON = { [VERDICT.PASS]: '✅', [VERDICT.FAIL]: '❌', [VERDICT.HUMAN]: '🟡', [VERDICT.SKIP]: '⏭️' };

export function issueVerdict(verdicts) {
    if (verdicts.includes(VERDICT.FAIL)) { return VERDICT.FAIL; }
    if (verdicts.includes(VERDICT.HUMAN) || verdicts.length === 0) { return VERDICT.HUMAN; }
    return VERDICT.PASS;
}

function issueMarkdown(issue, verdict, results) {
    const lines = [];
    const headline = {
        [VERDICT.PASS]: 'every check passed',
        [VERDICT.FAIL]: 'a check failed',
        [VERDICT.HUMAN]: 'the automated checks cannot settle everything: a person must look at the items below',
    }[verdict];
    lines.push(`## Automated acceptance: ${ICON[verdict]} ${headline}`, '');
    lines.push(`Run with \`node acceptance/run.mjs --issue ${issue}\` (see \`docs/testing/acceptance-environment.md\`).`, '');
    for (const result of results) {
        const { scenario } = result;
        lines.push(`### ${scenario.title}`, '', `Scenario \`${scenario.id}\` (\`${scenario.file}\`, layer ${scenario.layer}), ${Math.round(result.durationMs / 1000)} s.`, '');
        if (result.error) { lines.push(`❌ **Aborted:** ${result.error}`, ''); }
        const checks = result.checks.filter((check) => check.issues.includes(issue));
        if (checks.length) {
            lines.push('| | Check |', '|---|---|');
            for (const check of checks) {
                const detail = check.detail ? `<br><sub>${check.detail.replace(/\|/g, '\\|').replace(/\n/g, '<br>')}</sub>` : '';
                lines.push(`| ${ICON[check.status]} | ${check.name.replace(/\|/g, '\\|')}${detail} |`);
            }
            lines.push('');
        }
        const human = result.needsHuman.filter((item) => item.issues.includes(issue));
        if (human.length) {
            lines.push('**For a person to check:**', '');
            for (const item of human) { lines.push(`- [ ] ${item.name}: ${item.why}`); }
            lines.push('');
        }
        const shots = result.screenshots.filter((shot) => shot.issues.includes(issue));
        for (const shot of shots) {
            lines.push(`<details open><summary>${shot.caption}</summary>`, '', `![${shot.caption}](${scenario.id}/${shot.file})`, '', '</details>', '');
        }
        for (const note of result.notes) { lines.push(note, ''); }
    }
    return lines.join('\n');
}

export function writeReports(out, results) {
    const byIssue = new Map();
    for (const result of results) {
        for (const issue of result.scenario.issues) {
            if (!byIssue.has(issue)) { byIssue.set(issue, []); }
            byIssue.get(issue).push(result);
        }
    }
    const issues = {};
    fs.mkdirSync(path.join(out, 'issues'), { recursive: true });
    for (const [issue, list] of [...byIssue.entries()].sort((a, b) => a[0] - b[0])) {
        const verdict = issueVerdict(list.map((result) => result.verdicts[issue]));
        issues[issue] = { verdict, scenarios: list.map((result) => result.scenario.id) };
        fs.writeFileSync(path.join(out, 'issues', `${issue}.md`), issueMarkdown(issue, verdict, list));
    }
    const summary = { createdAt: new Date().toISOString(), issues, scenarios: results.map((result) => ({ id: result.scenario.id, verdicts: result.verdicts, error: result.error })) };
    fs.writeFileSync(path.join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
    const md = ['# Acceptance run', '', '| Issue | Verdict | Scenarios |', '|---|---|---|',
        ...Object.entries(issues).map(([issue, value]) => `| #${issue} | ${ICON[value.verdict]} ${value.verdict} | ${value.scenarios.join(', ')} |`)];
    fs.writeFileSync(path.join(out, 'summary.md'), `${md.join('\n')}\n`);
    return summary;
}
